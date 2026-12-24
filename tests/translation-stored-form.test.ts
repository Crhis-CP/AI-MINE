// TASK-1092. A release that changes how the parser library writes HTML must leave stored translations alone. The rows
// here are as the release before the parser upgrade (TASK-0050) stored them: tests/fixtures/translation-stored-form.json,
// written by that release's own code and dependencies. Before the fix, publishing such a selected article again queued
// a translation, which asked the model for the affected block once more and then replaced the complete translation
// with a partial one; and the same article collected again, in the parser's new written form, was refused.
import { completeMaterialGrouping } from "../packages/backend/src/content/grouping.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { scopeVersion, scopeOutput, scopeReceipt } from "./scope-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { sourcePolicyExample } from "./permission-fixture.ts";
import { tag, stub } from "./setup.ts";
import { translationAnswer } from "./translation-stub.ts";
import assert from "node:assert/strict";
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
const provider = await stub(async (_hit, req) => {
  asked += 1;
  const content = translationAnswer(req.body, (text) => answers.get(text) ?? "");
  return { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
});
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "synthetic-stored-form-fixture";

const scope = { hosts: ["example.com"], path_prefixes: ["/"], document_types: [], excluded_content: [] };
let n = 0;
const material = (url: string, sample: Sample, bodyHtml: string) =>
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
async function article(kind: string, sample: Sample, beforePublishing: (articleId: string) => Promise<unknown> = async () => {}) {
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
