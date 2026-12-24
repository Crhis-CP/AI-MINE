// Pure preparation only. Real source/translate queue activation keeps its separate recorded red case.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as cheerio from "cheerio";
import { z } from "zod";
import { sanitizeBody } from "@amp/backend/content/sanitize";
import {
  completeTranslationManifest,
  readableTranslation,
  isChineseOriginal,
  assembleTranslation,
  assemblePartialTranslation,
  readablePartialTranslation,
  restoreTranslationText,
  shield,
  unshield,
  TRANSLATION_MANIFEST_FORMAT,
  TranslationTextSchema,
  translationHtml,
  translationSourceManifest,
  translationLeaves,
  translationReplacement,
  translationTextIssue,
  type TranslationCheckpoint,
  type StoredTranslation,
} from "../packages/backend/src/editorial/translation-readiness.ts";

test("DR-35 model segments use exact text envelopes; old batch arrays and extra keys are rejected", () => {
  const result = { text: '<strong>合成中文译文</strong>，保留 <a id="L0">原链接</a> 和 ⟦0⟧。' };
  assert.deepEqual(TranslationTextSchema.parse(result), result);
  for (const invalid of [{ t: [result.text] }, { text: result.text, language: "zh" }, { text: [result.text] }, result.text, null, {}]) {
    assert.equal(TranslationTextSchema.safeParse(invalid).success, false);
  }
  assert.equal(z.globalRegistry.has(TranslationTextSchema), false);
});

test("a one-token original name is kept, while an echoed sentence is still rejected", () => {
  assert.equal(translationTextIssue("Sarfartoq"), "no_han");
  assert.equal(restoreTranslationText("Sarfartoq", { text: "Sarfartoq" }), "Sarfartoq");
  assert.equal(restoreTranslationText("Skaergaard", { text: "Skaergaard" }), "Skaergaard");
  assert.equal(restoreTranslationText("Only the original English text", { text: "Only the original English text" }), null);
  assert.equal(restoreTranslationText("Sarfartoq", { text: "Sarfartoq", note: "extra" }), null);
});

test("DR-35 six bad-segment conditions reject independently, including invisible Han and URL decoys", () => {
  const bad = [
    ["Only the original English text", "no_han"],
    ['译文：{"language":"zh","section_index":1,"sections_total":2}', "echoed_envelope"],
    [`译${"a".repeat(241)}`, "latin_excess"],
    ["文".repeat(20_001), "too_long"],
    ["中文\0", "nul"],
    ["中文\uFFFD", "replacement"],
    ["中文 &#65533;", "replacement"],
    ["中文 &#0;", "replacement"],
    ["<script>中文</script><p>English remains</p>", "no_han"],
    ["English https://example.invalid/中文", "no_han"],
  ] as const;
  for (const [text, reason] of bad) {
    assert.equal(translationTextIssue(text), reason);
    assert.equal(TranslationTextSchema.safeParse({ text }).success, false, reason);
  }
});

test("DR-35 boundary values and URLs do not create false excess or envelope counts", () => {
  for (const text of [
    `译${"a".repeat(240)}`,
    "译".repeat(100) + "a".repeat(300),
    "文".repeat(20_000),
    `中文 https://example.invalid/${"a".repeat(1000)}`,
    "中文 language:zh language:zh language:zh",
    "中文 language:zh source:example",
  ])
    assert.equal(translationTextIssue(text), null);
  assert.equal(translationTextIssue("译".repeat(100) + "a".repeat(301)), "latin_excess");
});

test("DR-34 manifest follows leaf order, covers Unicode scripts and hashes original bytes without I/O", () => {
  const html =
    '<h2>Heading</h2><div><p>Persian فارسی <a href="https://example.invalid/one">link</a></p><ul><li>Ελληνικά</li><li>中文</li></ul></div><p>123</p><pre>code</pre><p>https://example.invalid/url</p><table><tr><td>हिन्दी</td></tr></table>';
  const source = translationSourceManifest(html);
  assert.equal(source.format, TRANSLATION_MANIFEST_FORMAT);
  assert.equal(source.sourceHash, createHash("sha256").update(html).digest("hex"));
  assert.deepEqual(
    source.segments.map((s) => s.index),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    source.segments.map((s) => s.html),
    ["Heading", 'Persian فارسی <a href="https://example.invalid/one">link</a>', "Ελληνικά", "中文", "<td>हिन्दी</td>"],
  );
  for (const s of source.segments) assert.equal(s.sourceHash, createHash("sha256").update(s.html).digest("hex"));
  const changed = translationSourceManifest(html.replace("/one", "/two"));
  assert.notEqual(changed.sourceHash, source.sourceHash);
  assert.notEqual(changed.segments[1]!.sourceHash, source.segments[1]!.sourceHash);
  assert.equal(changed.segments[2]!.sourceHash, source.segments[2]!.sourceHash);
});

test("DR-34 only full ordered checkpoints of the current revision and recipe yield a manifest", () => {
  const html = "<p>First paragraph.</p><p>Second paragraph.</p>";
  const source = translationSourceManifest(html),
    current = { revision: 2, recipe: "translate-body@synthetic-v2" };
  const checkpoints: TranslationCheckpoint[] = source.segments.map(({ index, sourceHash }) => ({
    index,
    sourceHash,
    ...current,
    state: "complete",
    text: `合成译文第${index + 1}段。`,
  }));
  const original = structuredClone(checkpoints);
  const complete = completeTranslationManifest(html, current, checkpoints)!;
  assert.equal(complete.sourceHash, source.sourceHash);
  assert.deepEqual(
    complete.segments.map((s) => s.textHash),
    checkpoints.map((s) => createHash("sha256").update(s.text).digest("hex")),
  );
  for (const altered of [
    checkpoints.slice(0, 1),
    [...checkpoints, checkpoints[0]!],
    [...checkpoints].reverse(),
    [{ ...checkpoints[0]!, revision: 1 }, checkpoints[1]!],
    [{ ...checkpoints[0]!, recipe: "old" }, checkpoints[1]!],
    [{ ...checkpoints[0]!, sourceHash: "wrong" }, checkpoints[1]!],
    [checkpoints[0]!, { ...checkpoints[1]!, index: 0 }],
    [checkpoints[0]!, { ...checkpoints[1]!, text: "untranslated" }],
  ])
    assert.equal(completeTranslationManifest(html, current, altered), null);
  for (const state of ["pending", "failed", "unknown"] as const) {
    assert.equal(completeTranslationManifest(html, current, [checkpoints[0]!, { ...checkpoints[1]!, state }]), null);
  }
  assert.equal(completeTranslationManifest(html.replace("Second", "Changed"), current, checkpoints), null);
  assert.equal(completeTranslationManifest("<p>123</p>", current, []), null);
  assert.equal(completeTranslationManifest(html, { ...current, recipe: "" }, checkpoints), null);
  assert.equal(completeTranslationManifest(html, { ...current, revision: 0 }, checkpoints), null);
  assert.deepEqual(checkpoints, original, "checking does not repair, sort or rewrite checkpoints");
});

test("DR-34 plain HTML and text outside paragraph blocks cannot disappear from coverage", () => {
  assert.deepEqual(
    translationSourceManifest("Plain source text").segments.map((s) => [s.kind, s.html]),
    [["inline", "Plain source text"]],
  );
  const html = "<div>Before <span>inline</span><p>Paragraph</p> after.</div>";
  const source = translationSourceManifest(html);
  assert.deepEqual(
    source.segments.map((s) => [s.kind, s.html]),
    [
      ["inline", "Before <span>inline</span>"],
      ["element", "Paragraph"],
      ["inline", " after."],
    ],
  );
  const onlyParagraph: TranslationCheckpoint = {
    index: 0,
    sourceHash: source.segments[1]!.sourceHash,
    revision: 1,
    recipe: "current",
    state: "complete",
    text: "段落译文",
  };
  assert.equal(completeTranslationManifest(html, { revision: 1, recipe: "current" }, [onlyParagraph]), null);
});

test("DR-34 protected-only blocks do not demand fabricated translated prose", () => {
  for (const html of [
    "<p><code>return x</code></p>",
    '<p><img src="https://example.invalid/p.png" alt="English"></p>',
    "<p><video>fallback</video> https://example.invalid/only</p>",
  ]) {
    assert.equal(translationSourceManifest(html).segments.length, 0);
  }
  const source = translationSourceManifest("<p>Read <code>return x</code> before continuing.</p>");
  assert.equal(source.segments.length, 1);
  assert.equal(source.segments[0]!.html, "Read <code>return x</code> before continuing.");
  assert.equal(TranslationTextSchema.safeParse({ text: "阅读 ⟦0⟧ 后再继续。" }).success, true);
});

test("DR-34 contiguous inline negation and links remain one unit, with h1/h6 boundaries", () => {
  const sentence = "The project is <strong>not</strong> approved.";
  assert.deepEqual(
    translationSourceManifest(sentence).segments.map((s) => s.html),
    [sentence],
  );
  assert.deepEqual(
    translationSourceManifest(`<h1>Heading one</h1>${sentence}<h6>Heading six</h6>After.`).segments.map((s) => s.html),
    ["Heading one", sentence, "Heading six", "After."],
  );
  assert.deepEqual(
    translationSourceManifest(`<p>${sentence} Read <a href="https://example.invalid/a">the conditions</a>.</p>`).segments.map((s) => s.html),
    [`${sentence} Read <a href="https://example.invalid/a">the conditions</a>.`],
  );
});

test("DR-35 raw unassembled HTML length cannot be hidden in attributes; URL bytes are excluded", () => {
  assert.equal(translationTextIssue(`<span title="${"x".repeat(20001)}">中文</span>`), "too_long");
  assert.equal(TranslationTextSchema.safeParse({ text: `<span title="${"x".repeat(20001)}">中文</span>` }).success, false);
  assert.equal(translationTextIssue(`<a href="https://example.invalid/${"x".repeat(20001)}">中文</a>`), null);
});

test("DR-35 validated raw text restores only matching source code/media, with separate output identity", () => {
  const code = "a".repeat(241),
    source = `<p>Read <code>${code}</code> and <img src="https://example.invalid/figure.png">.</p>`;
  const html = translationSourceManifest(source).segments[0]!.html;
  const raw = "阅读 ⟦0⟧ 和配图 ⟦1⟧。";
  const restored = restoreTranslationText(html, { text: raw });
  assert.equal(restored, `阅读 <code>${code}</code> 和配图 <img src="https://example.invalid/figure.png">。`);
  assert.equal(translationTextIssue(restored!), "latin_excess", "restored original code must not be reclassified as a raw model answer");
  const current = { revision: 1, recipe: "current" };
  const manifest = completeTranslationManifest(source, current, [
    { index: 0, sourceHash: translationSourceManifest(source).segments[0]!.sourceHash, ...current, state: "complete", text: raw },
  ])!;
  assert.equal(manifest.segments[0]!.responseHash, createHash("sha256").update(raw).digest("hex"));
  assert.equal(manifest.segments[0]!.textHash, createHash("sha256").update(restored!).digest("hex"));
  for (const text of ["中文译文<code>" + code + "</code>", "中文译文<code>x</code>", "阅读 ⟦0⟧。", "阅读 ⟦0⟧ ⟦0⟧ ⟦1⟧。", "阅读 ⟦0⟧ ⟦1⟧ ⟦2⟧。"])
    assert.equal(restoreTranslationText(html, { text }), null);
  assert.equal(restoreTranslationText("The project is <strong>not</strong> approved.", { text: "项目未获批准。" }), null);
  const link = 'Read <a href="https://example.invalid/a">the conditions</a>.';
  assert.equal(restoreTranslationText(link, { text: '阅读 <a id="L0">所列条件</a>。' }), '阅读 <a href="https://example.invalid/a">所列条件</a>。');
  assert.equal(restoreTranslationText(link, { text: '阅读 <a id="L1">其他条件</a>。' }), null);
  assert.equal(
    unshield('阅读 <a id="L0">条件</a>。', shield(link)),
    '阅读 <a href="https://example.invalid/a">条件</a>。',
    "existing public protection functions remain usable",
  );
});

test("ordered assembly keeps contiguous inline meaning and protected source nodes", () => {
  const html = "Before <strong>not</strong> approved.<p>Tail.</p>";
  const source = translationSourceManifest(html),
    current = { revision: 1, recipe: "assembly" };
  const checkpoints: TranslationCheckpoint[] = source.segments.map((s) => ({
    ...current,
    index: s.index,
    sourceHash: s.sourceHash,
    state: "complete",
    text: s.index ? "尾段条件。" : "事项<strong>未</strong>获批。",
  }));
  const assembled = assembleTranslation(html, current, checkpoints)!;
  assert.equal(assembled.html, "事项<strong>未</strong>获批。<p>尾段条件。</p>");
  assert.equal(assembled.manifest.bodyHash, createHash("sha256").update(assembled.html).digest("hex"));
  assert.equal(assembleTranslation(html, current, checkpoints.slice(0, 1)), null);
});

test("public reading rechecks current manifest, ordered protected nodes and six bad-text conditions", () => {
  const source = "<p>Read <code>" + "a".repeat(241) + '</code> and <a href="https://example.invalid/x">conditions</a>.</p>';
  const current = { revision: 2, recipe: "current-reading" },
    original = translationSourceManifest(source);
  const assembled = assembleTranslation(source, current, [
    { ...current, ...original.segments[0]!, state: "complete", text: '阅读 ⟦0⟧ 与<a id="L0">条件</a>。' },
  ])!;
  const stored = { ...current, body_html: assembled.html, complete: true, origin: "model", source_hash: original.sourceHash, manifest: assembled.manifest };
  assert.equal(readableTranslation(source, current, stored), assembled.html, "protected source code is not reclassified as bad model prose");
  // TASK-0711: the current prompt does not decide visibility; a translation made under an earlier prompt still reads.
  assert.equal(readableTranslation(source, { ...current, recipe: "a-later-prompt" }, stored), assembled.html, "a prompt change keeps the stored translation");
  assert.equal(readableTranslation(source, { revision: 2 }, stored), assembled.html);
  for (const changed of [
    { ...stored, manifest: null },
    { ...stored, complete: false },
    { ...stored, revision: 1 },
    // The stored recipe must still be the one its own manifest records.
    { ...stored, recipe: "old" },
    { ...stored, recipe: null },
    { ...stored, manifest: { ...assembled.manifest, format: "strict-text-context-v1" } },
    { ...stored, body_html: assembled.html + "<p>多出的段落。</p>" },
    { ...stored, manifest: { ...assembled.manifest, segments: [] } },
    { ...stored, manifest: { ...assembled.manifest, bodyHash: "0".repeat(64) } },
  ])
    assert.equal(readableTranslation(source, current, changed), null);
  assert.equal(readableTranslation(source.replace("conditions", "changed conditions"), current, stored), null);
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  for (const bad of ["English only", "中文 language:zh section_index:0 sections_total:1", "译" + "a".repeat(241), "文".repeat(20001), "中文\0", "中文\uFFFD"]) {
    const html = `<p>${bad}</p>`;
    const manifest = {
      ...assembled.manifest,
      sourceHash: hash("<p>Original.</p>"),
      bodyHash: hash(html),
      segments: [
        {
          index: 0,
          unitIndex: 0,
          sourceHash: hash("Original."),
          referenceHash: hash(""),
          responseHash: hash(bad),
          textHash: hash(bad),
          textLength: bad.length,
        },
      ],
    };
    assert.equal(
      readableTranslation("<p>Original.</p>", current, { ...stored, source_hash: manifest.sourceHash, body_html: html, manifest }),
      null,
      "even matching stored hashes cannot bypass bad-text rejection",
    );
  }
  const official = { ...stored, origin: "source", recipe: null, source_hash: null, manifest: null, body_html: "<p>来源提供的完整中文。</p>" };
  assert.equal(readableTranslation(source, current, official), null, "a source label alone does not prove completeness");
  assert.equal(readableTranslation(source, current, { ...stored, origin: "source" }), null, "source editions cannot impersonate model proofs");
  assert.equal(readableTranslation(source, current, { ...official, body_html: "<p>English only</p>" }), null);
  assert.equal(isChineseOriginal("es", "中文名称 with Spanish source text"), false);
  assert.equal(isChineseOriginal("zh", "中文原文"), true);
  assert.equal(isChineseOriginal("zh-Hant-TW", "繁體原文"), true);
  for (const text of ["An English copper project named 铜.", "La empresa 铜 confirma el proyecto.", "銅鉱山の計画は未承認です。"]) {
    assert.equal(isChineseOriginal(null, text), false);
    assert.equal(isChineseOriginal("und", text), false);
  }
});

test("long units keep exact safe boundaries and 4000 UTF-8 bytes; table rows and clauses stay atomic", () => {
  const lines = Array.from({ length: 18 }, (_, i) => `Line ${i}. ${"矿é".repeat(55)} <strong>not</strong> approved.`);
  const source = translationSourceManifest(`<p>${lines.join("\n")}</p><table><tr><td>One cell.</td><td>Two cells.</td></tr></table>`);
  assert.deepEqual(source.capacity, []);
  const chunks = source.segments.filter((s) => s.unitIndex === 0);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.map((s) => s.html + s.after).join(""), lines.join("\n"));
  assert.ok(source.segments.every((s) => Buffer.byteLength(shield(s.html).html, "utf8") <= 4000));
  assert.equal(source.segments.at(-1)!.html, "<td>One cell.</td><td>Two cells.</td>");
  assert.equal(source.segments.at(-1)!.atomic, true);
  for (const html of [
    `<p>${"unbreakable ".repeat(450)}</p>`,
    `<p><span>${lines.join("\n")}</span></p>`,
    `<table><tr><td>${lines.join("\n")}</td></tr></table>`,
    `<ol><li>${lines.join("\n")}</li></ol>`,
  ])
    assert.deepEqual(translationSourceManifest(html).capacity, [0]);
  const reference = translationSourceManifest("<p>First. Second sentence. Third sentence.</p><p>Next.</p>");
  assert.equal(reference.segments[0]!.reference, "");
  assert.equal(reference.segments[1]!.reference, "Second sentence. Third sentence.");
});

test("one replacement restores ordered coverage and public proof rejects changed boundaries or recursion", () => {
  const html = "<p>First source sentence.\nSecond source sentence.</p><p>Following paragraph.</p>";
  const source = translationSourceManifest(html),
    current = { revision: 1, recipe: "context-halves" };
  const split = translationReplacement(source.segments[0]!, source.segments.length)!;
  assert.equal(split.map((s) => s.html + s.after).join(""), source.segments[0]!.html);
  assert.equal(split[1]!.reference, "First source sentence.");
  assert.equal(translationReplacement(split[0]!, source.segments.length), null);
  assert.equal(translationReplacement(source.segments[1]!, source.segments.length), null);
  const leaves = translationLeaves(source, [0])!;
  assert.deepEqual(
    leaves.map((s) => s.index),
    [2, 3, 1],
  );
  const checkpoints = leaves.map((s) => ({ ...current, index: s.index, sourceHash: s.sourceHash, state: "complete" as const, text: `合成译文${s.index}。` }));
  const assembled = assembleTranslation(html, current, checkpoints, [0])!;
  assert.equal(assembled.html, "<p>合成译文2。\n合成译文3。</p><p>合成译文1。</p>");
  const stored = { ...current, body_html: assembled.html, complete: true, origin: "model", source_hash: source.sourceHash, manifest: assembled.manifest };
  assert.equal(readableTranslation(html, current, stored), assembled.html);
  for (const replacements of [[0, 0], [2], [-1]]) assert.equal(translationLeaves(source, replacements), null);
  for (const key of ["textLength", "unitIndex"] as const) {
    const manifest = structuredClone(assembled.manifest);
    manifest.segments[0]![key]++;
    assert.equal(readableTranslation(html, current, { ...stored, manifest }), null);
  }
  assert.equal(assembleTranslation(html, current, checkpoints.slice(1), [0]), null);
  assert.equal(assembleTranslation(html, current, [...checkpoints].reverse(), [0]), null);
});

test("public validation checks each unassembled answer, not the larger combined unit", () => {
  const html = `<p>${"Source words. ".repeat(170)}\n${"Following words. ".repeat(160)}</p>`;
  const source = translationSourceManifest(html),
    current = { revision: 1, recipe: "large-output-unit" };
  assert.equal(source.segments.length, 2);
  const checkpoints = source.segments.map((s) => ({
    ...current,
    index: s.index,
    sourceHash: s.sourceHash,
    state: "complete" as const,
    text: "文".repeat(13_000),
  }));
  const assembled = assembleTranslation(html, current, checkpoints)!;
  assert.ok(assembled.html.length > 20_000);
  assert.equal(
    readableTranslation(html, current, {
      ...current,
      body_html: assembled.html,
      complete: true,
      origin: "model",
      source_hash: source.sourceHash,
      manifest: assembled.manifest,
    }),
    assembled.html,
  );
});

test("partial renditions retain original blocks and cannot satisfy the complete or stale read gates", () => {
  const source = "<p>First sentence.</p><p>Second sentence.</p>";
  const identity = { revision: 1, recipe: "partial-fixture" };
  const plan = translationSourceManifest(source);
  const partial = assemblePartialTranslation(source, identity, [
    { ...identity, index: 0, sourceHash: plan.segments[0]!.sourceHash, state: "complete", text: "第一句译文。" },
  ])!;
  assert.match(partial.html, /第一句译文/);
  assert.match(partial.html, /Second sentence/);
  const stored = { ...identity, origin: "model", complete: false, body_html: partial.html, source_hash: plan.sourceHash, manifest: partial.manifest };
  assert.equal(readableTranslation(source, identity, stored), null);
  assert.equal(readablePartialTranslation(source, identity, stored), partial.html);
  assert.equal(readablePartialTranslation(source, { ...identity, revision: 2 }, stored), null);
  // TASK-0711: a later prompt keeps a stored partial readable; a row whose recipe disagrees with its manifest does not read.
  assert.equal(readablePartialTranslation(source, { ...identity, recipe: "other" }, stored), partial.html);
  assert.equal(readablePartialTranslation(source, identity, { ...stored, recipe: "other" }), null);
  assert.equal(readablePartialTranslation(source, identity, { ...stored, source_hash: "0".repeat(64) }), null);
  assert.equal(readablePartialTranslation(source + "<p>Changed.</p>", identity, stored), null);
  assert.equal(readablePartialTranslation(source, identity, { ...stored, body_html: "<p>替换内容。</p>" }), null);
  assert.equal(readablePartialTranslation(source, identity, { ...stored, complete: true }), null);
});

// TASK-1092. Translations as the release before the parser upgrade (TASK-0050) stored them, written by that release's
// own code with its own dependencies; the fixture names both. `raw` is the page, `source` the body that release kept,
// `answers` the model's text for each block, `stored` the translation row.
const storedForm = JSON.parse(readFileSync(new URL("./fixtures/translation-stored-form.json", import.meta.url), "utf8")) as {
  cases: { name: string; raw: string; source: string; answers: string[]; stored: StoredTranslation & { body_html: string; recipe: string } }[];
};
const angleInAttribute = /="[^"]*[<>][^"]*"/;
const written = (source: string, sample: (typeof storedForm.cases)[number]) => {
  const identity = { revision: 1, recipe: sample.stored.recipe };
  return assembleTranslation(
    source,
    identity,
    translationSourceManifest(source).segments.map((s, i) => ({
      ...identity,
      index: s.index,
      sourceHash: s.sourceHash,
      state: "complete",
      text: sample.answers[i]!,
    })),
  )!;
};

test("a translation stored before the parser upgrade reads as it was stored, and is written the same way now", () => {
  assert.ok(storedForm.cases.filter((sample) => angleInAttribute.test(sample.stored.body_html)).length >= 6, "the samples hold what is under test");
  for (const sample of storedForm.cases) {
    assert.equal(readableTranslation(sample.source, { revision: 1 }, sample.stored), sample.stored.body_html, sample.name);
    // Written now from the same answers: the same body and the same proof, so the earlier release reads it too.
    const now = written(sample.source, sample);
    assert.equal(now.html, sample.stored.body_html, sample.name);
    assert.deepEqual(now.manifest, sample.stored.manifest, sample.name);
  }
});

test("the same page cleaned by the current parser gets the same translation bytes, which read and can be stored", () => {
  let moved = 0;
  for (const sample of storedForm.cases) {
    // The current parser writes the kept body with &lt; and &gt; in attribute values; the earlier one left them as typed.
    const source = sanitizeBody(sample.raw);
    if (source !== sample.source) moved++;
    const now = written(source, sample);
    assert.equal(now.html, sample.stored.body_html, sample.name);
    assert.deepEqual(
      now.manifest.segments,
      (sample.stored.manifest as { segments: unknown[] }).segments,
      `${sample.name}: every block's proof is the one the earlier release stored`,
    );
    const stored = { ...sample.stored, source_hash: now.manifest.sourceHash, manifest: now.manifest };
    assert.equal(readableTranslation(source, { revision: 1 }, stored), now.html, sample.name);
    // What the store keeps is the sanitised body in the translation's own written form: the proved bytes.
    assert.equal(translationHtml(cheerio.load(sanitizeBody(now.html), null, false)), now.html, sample.name);
  }
  assert.ok(moved >= 6, "the current parser does write these bodies differently, or the test proves nothing");
});

test("the translation's written form leaves < and > in attribute values, whatever else the fragment holds", () => {
  const html = '<p title="a < b > c &amp; &quot;d&quot;&nbsp;e">5 &lt; 6 &gt; 4 &amp; \ue000 text<img alt="<>"><!-- <i title="x>y"> --></p>';
  const $ = cheerio.load(html, null, false);
  assert.equal(translationHtml($), html);
  assert.equal(translationHtml($, $("img").toArray()), '<img alt="<>">');
  assert.equal($("p").attr("title"), 'a < b > c & "d"\u00a0e', "the tree is left as it was");
  assert.equal(translationHtml(cheerio.load("<p>plain</p>", null, false)), "<p>plain</p>");
});
