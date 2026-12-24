// TASK-1092. A release that changes how the parser library writes HTML must leave stored translations alone. The rows
// here are as the release before the parser upgrade (TASK-0050) stored them: tests/fixtures/translation-stored-form.json,
// written by that release's own code and dependencies. Before the fix, publishing such a selected article again queued
// a translation, which asked the model for the affected block once more and then replaced the complete translation
// with a partial one; and the same article collected again, in the parser's new written form, was refused.
//
// TASK-1093, the two faults that turned that into damage, whatever their cause may be next time: a run met stored
// blocks that were not of the blocks the body had, and bought over them; and an unfinished run could replace a whole
// translation with a partial one. The last two tests hold both shut.
import { completeMaterialGrouping } from "../packages/backend/src/content/grouping.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { scopeVersion, scopeOutput, scopeReceipt } from "./scope-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { sourcePolicyExample } from "./permission-fixture.ts";
import { tag, stub } from "./setup.ts";
import { translationAnswer } from "./translation-stub.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { closeDb, sql } from "@amp/backend/db";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { sanitizeBody } from "@amp/backend/content/sanitize";
import { upsertMaterial } from "@amp/backend/content/materials";
import { runTranslationJob } from "@amp/backend/jobs/content";
import { ensureQueue, QUEUES, stopBoss } from "@amp/backend/jobs/queue";
import { publishArticle } from "@amp/backend/publication/publish";
import { loadItemDetail } from "../packages/backend/src/publication/detail.ts";
import { readableTranslation, shield, translationSourceManifest, type StoredTranslation } from "../packages/backend/src/editorial/translation-readiness.ts";
import { SOURCE_PURPOSES } from "@amp/contracts/source-policy";

type Sample = { name: string; raw: string; source: string; answers: string[]; stored: StoredTranslation & { body_html: string; recipe: string } };
const samples = (JSON.parse(readFileSync(new URL("./fixtures/translation-stored-form.json", import.meta.url), "utf8")) as { cases: Sample[] }).cases;
type Manifest = { sourceHash: string; bodyHash: string; segments: unknown[] };

const T = tag();
const SOURCE = `stored-form-${T}`;
// The model answers each block as it did for the fixture; a block the fixture does not hold fails the request.
const answers = new Map(
  samples.flatMap((sample) => translationSourceManifest(sample.source).segments.map((s, i) => [shield(s.html).html, sample.answers[i]!] as const)),
);
let asked = 0;
// TASK-1093's bodies are this file's own (OWN), so no stored answer to a sample can stand in for the model; with
// `unusable` set the model returns nothing a block can be restored from.
const OWN = `OWN-${T}`;
let unusable = false;
const ownAnswer = (text: string) =>
  text
    .split(/(<[^>]+>|⟦\d+⟧)/g)
    .map((part) => (!part.trim() || /^(<|⟦)/.test(part) ? part : "自编中文译文。"))
    .join("");
const provider = await stub(async (_hit, req) => {
  asked += 1;
  const content = translationAnswer(req.body, (text) => (unusable ? "" : (answers.get(text) ?? (text.includes(OWN) ? ownAnswer(text) : ""))));
  return { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
});
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "synthetic-stored-form-fixture";

const scope = { hosts: ["example.com"], path_prefixes: ["/"], document_types: [], excluded_content: [] };
let n = 0;
type Body = Pick<Sample, "name" | "source">;
const material = (url: string, sample: Body, bodyHtml: string) =>
  upsertMaterial({
    sourceId: SOURCE,
    url,
    title: `Copper ${sample.name}`,
    bodyText: cheerio.load(sample.source, null, false).root().text(),
    bodyHtml,
    language: "en",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date(Date.now() - 60_000),
  });
/** A selected, public article holding the body the earlier release kept; `beforePublishing` runs once it exists. */
async function article(kind: string, sample: Body, beforePublishing: (articleId: string) => Promise<unknown> = async () => {}) {
  n += 1;
  const url = `https://example.com/${T}-${kind}-${n}`;
  const { articleId } = await material(url, sample, sample.source);
  await beforePublishing(articleId);
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, prompt_version, receipt_ids, output)
    VALUES (${articleId}, 1, 'rule', 'pass', 'project_development', ${`铜矿标题${n}-${T}`}, ${`合成导读 ${n}-${T}`}, '理由', 90, true,
      ${scopeVersion}, ${[await scopeReceipt(articleId)]}, ${sql.json(scopeOutput)})`;
  await completeMaterialGrouping(articleId, 1, { addsValue: true, reason: "合成归组" }, null);
  await publishArticle(articleId, { releasedAt: new Date(Date.now() - 60_000) });
  return { articleId, url };
}
const waiting = async (articleId: string) =>
  (
    await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pgboss.job WHERE name=${QUEUES.translate} AND data->>'articleId'=${articleId}
      AND data->>'english' IS NULL AND state IN ('created','retry','active')`
  )[0]!.n;
const row = async (articleId: string) =>
  (
    await sql<
      (StoredTranslation & { manifest: Manifest })[]
    >`SELECT revision,body_html,complete,origin,recipe,source_hash,manifest FROM translations WHERE article_id=${articleId} AND lang='zh'`
  )[0]!;
async function reads(articleId: string) {
  const found = await loadItemDetail(articleId);
  assert.equal(found.kind, "found");
  return found.kind === "found" ? [found.detail.readingState, found.detail.body?.zhKind, found.detail.body?.complete] : [];
}

before(async () => {
  await installUsageFixtureForModel("deepseek-flash");
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at, lane)
    VALUES (${SOURCE}, ${`合成来源 ${SOURCE}`}, 'rss', 'T1', 'editorial', true, false, '2100-01-01', 'news')`;
  await saveSourcePolicy(
    SOURCE,
    {
      policy: {
        ...structuredClone(sourcePolicyExample),
        source_id: SOURCE,
        scope,
        evidence: sourcePolicyExample.evidence.map((e) => ({ ...e, scope })),
        permissions: Object.fromEntries(SOURCE_PURPOSES.map((p) => [p, "allow"])),
      },
      expectedVersion: null,
      reason: "synthetic intake policy",
    },
    "test",
  );
  await ensureModelSourceFixture(SOURCE, ["https://example.com/source"]);
  await ensureQueue(QUEUES.translate);
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("a selected article's translation from the earlier release stays whole: nothing is queued, asked or rewritten", async () => {
  for (const sample of samples) {
    const { articleId } = await article(
      "kept",
      sample,
      (id) =>
        sql`INSERT INTO translations(article_id,lang,revision,complete,origin,recipe,source_hash,manifest,body_html,body_text)
        VALUES(${id},'zh',1,true,'model',${sample.stored.recipe},${sample.stored.source_hash},${sql.json(sample.stored.manifest as never)},
          ${sample.stored.body_html},${cheerio.load(sample.stored.body_html, null, false).root().text()})`,
    );
    const before = asked;
    assert.deepEqual(await reads(articleId), ["available", "translation", true], `${sample.name}: the reader gets the whole translation`);
    assert.equal(await waiting(articleId), 0, `${sample.name}: publishing queued no translation`);
    await publishArticle(articleId);
    assert.equal(await waiting(articleId), 0, `${sample.name}: publishing again queued none either`);
    // A job that arrives all the same (a repair, a retry from before the release) finds nothing to do.
    assert.deepEqual(await runTranslationJob({ articleId }), { state: "not-needed-or-not-permitted" }, sample.name);
    assert.equal(asked, before, `${sample.name}: the model was not asked`);
    const kept = await row(articleId);
    assert.equal(kept.complete, true, sample.name);
    assert.equal(kept.body_html, sample.stored.body_html, sample.name);
    assert.deepEqual(kept.manifest, sample.stored.manifest, sample.name);
  }
});

test("translated now, the rows are the earlier release's bytes; the same article in the parser's new written form keeps them", async () => {
  let rewritten = 0;
  for (const sample of samples) {
    const { articleId, url } = await article("again", sample);
    assert.equal(((await runTranslationJob({ articleId })) as { status?: string }).status, "translated", sample.name);
    const first = await row(articleId),
      proved = sample.stored.manifest as Manifest;
    assert.equal(first.body_html, sample.stored.body_html, `${sample.name}: the stored body is what the earlier release stored`);
    assert.deepEqual(
      [first.source_hash, first.manifest.bodyHash, first.manifest.segments],
      [proved.sourceHash, proved.bodyHash, proved.segments],
      `${sample.name}: so is its proof`,
    );
    // Collected again: the text is the same, the current parser writes the kept body with &lt; and &gt; in attributes.
    const next = sanitizeBody(sample.raw);
    if (next !== sample.source) rewritten++;
    const before = asked;
    await sql`DELETE FROM pgboss.job WHERE name=${QUEUES.translate} AND data->>'articleId'=${articleId}`;
    const collected = await material(url, sample, next);
    assert.equal(collected.articleId, articleId);
    assert.equal(collected.revised, false, `${sample.name}: the same text is no new revision`);
    assert.equal(
      (await sql<{ body_html: string }[]>`SELECT body_html FROM articles WHERE id=${articleId}`)[0]!.body_html,
      next,
      `${sample.name}: the body is the new form`,
    );
    const kept = await row(articleId);
    assert.equal(kept.complete, true, sample.name);
    assert.equal(kept.body_html, sample.stored.body_html, `${sample.name}: the translation is the same bytes`);
    assert.equal(readableTranslation(next, { revision: 1 }, kept), sample.stored.body_html, sample.name);
    assert.deepEqual(await reads(articleId), ["available", "translation", true], sample.name);
    await publishArticle(articleId);
    assert.equal(await waiting(articleId), 0, `${sample.name}: nothing is queued for it`);
    assert.equal(asked, before, `${sample.name}: the model was not asked again`);
  }
  assert.ok(rewritten >= 6, "the current parser does write these bodies differently, or the test proves nothing");
});

// TASK-1093. A two-block body of this file's own, translated by the job, then one of the two faults is put in by hand.
const own = (label: string): Body => ({
  name: label,
  source: sanitizeBody(
    `<p>The ${label} ${OWN} mine raised its copper output.</p><p>Its <a href="https://example.com/${label}" title="grade >1%">second block ${label} ${OWN}</a> is stored whole.</p>`,
  ),
});
const blocks = (articleId: string) =>
  sql`SELECT segment_index,segment_hash,state,response_text,restored_html FROM enrichment.translation_segments WHERE article_id=${articleId} ORDER BY segment_index`;
const otherHash = createHash("sha256").update("the first block as other code would cut or write it").digest("hex");
/** The stored proof names another fingerprint for the first block, so the stored translation no longer reads. */
const proofOfAnotherBlock = (articleId: string) =>
  sql`UPDATE translations SET manifest=jsonb_set(manifest,'{segments,0,sourceHash}',to_jsonb(${otherHash}::text)) WHERE article_id=${articleId} AND lang='zh'`;

test("stored blocks that are not of the body's blocks stop the run: the model is not asked and nothing stored is rewritten", async () => {
  const sample = own("fits");
  const { articleId } = await article("fits", sample);
  assert.equal(((await runTranslationJob({ articleId })) as { status?: string }).status, "translated");
  const whole = await row(articleId),
    stored = await blocks(articleId);
  assert.equal(stored.length, 2);
  assert.deepEqual(await reads(articleId), ["available", "translation", true]);
  // The fault: the first block and the proof were stored for a block that the code now cuts or writes differently.
  await sql`UPDATE enrichment.translation_segments SET segment_hash=${otherHash} WHERE article_id=${articleId} AND segment_index=0`;
  await proofOfAnotherBlock(articleId);
  const faulty = await row(articleId),
    faultyBlocks = await blocks(articleId);
  assert.equal(readableTranslation(sample.source, { revision: 1 }, faulty), null, "the stored translation no longer reads");
  await publishArticle(articleId);
  const before = asked;
  await assert.rejects(runTranslationJob({ articleId }), /stored_blocks_mismatch/);
  assert.equal(asked, before, "the model was not asked");
  assert.deepEqual(await row(articleId), faulty, "the stored translation was left as it was");
  assert.deepEqual(await blocks(articleId), faultyBlocks, "and so were its blocks");
  const [attempt] = await sql`SELECT outcome,reason FROM translation_attempts WHERE article_id=${articleId}`;
  assert.deepEqual({ ...attempt }, { outcome: "partial", reason: "stored_blocks_mismatch" });
  // With the fault repaired (here: undone) the reader has the whole translation back, the same bytes, nothing bought.
  await sql`UPDATE enrichment.translation_segments SET segment_hash=${stored[0]!.segment_hash} WHERE article_id=${articleId} AND segment_index=0`;
  await sql`UPDATE translations SET manifest=${sql.json(whole.manifest as never)} WHERE article_id=${articleId} AND lang='zh'`;
  assert.deepEqual(await reads(articleId), ["available", "translation", true]);
  assert.deepEqual(await row(articleId), whole);
  assert.equal(asked, before);
});

test("a run that cannot finish leaves a whole translation of the same revision as it is", async () => {
  const { articleId } = await article("whole", own("whole"));
  assert.equal(((await runTranslationJob({ articleId })) as { status?: string }).status, "translated");
  // The stored translation no longer reads and the first block's answer is gone, so a run has that block to ask for.
  await proofOfAnotherBlock(articleId);
  await sql`DELETE FROM enrichment.translation_segments WHERE article_id=${articleId} AND segment_index=0`;
  const kept = await row(articleId);
  assert.equal(kept.complete, true);
  const before = asked;
  unusable = true;
  try {
    await assert.rejects(runTranslationJob({ articleId }), /translation remains incomplete/);
  } finally {
    unusable = false;
  }
  assert.ok(asked > before, "the run did ask the model for the missing block");
  assert.deepEqual(await row(articleId), kept, "the whole translation was not replaced by a partial one");
});
