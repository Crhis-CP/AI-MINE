import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { validateGeography } from "../packages/backend/src/editorial/geography.ts";
import { scopeVersion, scopeOutput, scopeReceipt } from "./scope-fixture.ts";
// Live news before history, and discussion posts that come before the first report: a discussion post
// skips the analysis queue; history (a backfill that was already old when found) waits behind live
// work and founds no event; a post that found no story is grouped again when a report founds a fact
// close to it.
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { groupArticle, detachArticleFromFactTx } from "@amp/backend/events/group";
import { queueProcessing, settleNonEditorial } from "@amp/backend/jobs/content";
import { OFF_PEAK_WAIT } from "@amp/backend/providers/peak-hours";
import { stopBoss } from "@amp/backend/jobs/queue";
import { publishArticle } from "@amp/backend/publication/publish";

const T = tag();
const EDITORIAL = `test-sig-ed-${T}`;
const SIGNAL = `test-sig-hs-${T}`;
const TOPIC = `WL${T}`;
const ORIGINAL = `Argentina Alpha project announced a mining acquisition ${TOPIC}.`;
process.env.EMBEDDINGS_ENABLED = "false";

// Embeddings: texts about the topic point one way, everything else another. The judge calls the first
// candidate the same occurrence.
let beforeAnswer: (() => Promise<void>) | null = null;
const provider = await stub(async (_hit, req) => {
  await beforeAnswer?.();
  const body = JSON.parse(req.body) as { input?: string[]; messages?: Array<{ content: string }> };
  if (body.input) {
    // The topic's axis is this run's own, so stored vectors of earlier runs never match it.
    const axis = 2 + (parseInt(T.slice(-4), 36) % 1000);
    return {
      data: body.input.map((text, index) => ({
        index,
        embedding: Array.from({ length: 1024 }, (_v, i) => (i === (text.includes(TOPIC) ? axis : 1) ? 1 : 0)),
      })),
    };
  }
  const answer = {
    query: "收购",
    queryScope: "single",
    selection: { addsValue: true, reason: "合成夹具的新信息" },
    decisions: [
      {
        id: "C1",
        relation: "SAME_OCCURRENCE",
        confidence: 0.95,
        note: "",
        evidence: {
          queryQuote: ORIGINAL,
          candidateQuote: ORIGINAL,
          anchor: "Alpha project",
          queryAction: "announced",
          candidateAction: "announced",
          queryStage: "other",
          candidateStage: "other",
          change: "",
        },
      },
    ],
  };
  const labels = [...(body.messages?.at(-1)?.content ?? "").matchAll(/【候选 (C\d+)】/g)].map((match) => match[1]);
  answer.decisions = labels.map((id) => ({ ...answer.decisions[0]!, id: id! }));
  return { id: "stub", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
});
for (const name of ["DASHSCOPE_BASE_URL", "DEEPSEEK_BASE_URL"]) process.env[name] = `${provider.url}/v1`;
for (const name of ["DASHSCOPE_API_KEY", "DEEPSEEK_API_KEY"]) process.env[name] = "test-key";

async function job(articleId: string) {
  const [j] = await sql<{ name: string; priority: number; data: { signalOnly?: boolean } }[]>`
    SELECT name, priority, data FROM pgboss.job WHERE singleton_key = ${articleId} ORDER BY created_on DESC LIMIT 1`;
  return j ?? null;
}

async function report(suffix: string, opts: { title: string; backfill?: string; publishedAt?: Date }) {
  const { articleId } = await upsertMaterial({
    sourceId: EDITORIAL,
    language: "en",
    url: `https://example.com/sig-${T}-${suffix}`,
    title: opts.title,
    bodyText: ORIGINAL,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: opts.publishedAt ?? new Date(),
    backfill: opts.backfill ?? null,
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, prompt_version, receipt_ids, output)
            VALUES (${articleId}, 1, 'rule', 'pass', 'ai-models', ${opts.title}, '摘要', 80, false, ${scopeVersion}, ${[await scopeReceipt(articleId)]}, ${sql.json({ ...scopeOutput, fact: { title: opts.title }, geography: validateGeography({ status: "identified", primary: "AR", assignments: [{ code: "AR", role: "event_location", mention: "Argentina", segment: "body_head", quote: ORIGINAL }], reason: "synthetic original evidence" }, { title: opts.title, bodyText: ORIGINAL, excerpt: null, bodyStatus: "ok" }) })})`;
  await publishArticle(articleId);
  return articleId;
}

before(async () => {
  await installUsageFixtureForModel("deepseek-flash");
  await sql`UPDATE budgets SET per_minute = 1000, per_hour = 10000, per_day = 100000 WHERE service IN ('dashscope', 'deepseek')`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
            (${EDITORIAL}, 'Test editorial', 'rss', 'T1', 'editorial', '2100-01-01'),
            (${SIGNAL}, 'Test signal', 'rss', 'T2', 'hot_signal', '2100-01-01')`;
  await ensureModelSourceFixture(EDITORIAL, ["https://example.com/source"]);
  await ensureModelSourceFixture(SIGNAL, ["https://example.com/source"]);
});
after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("a discussion post that came before any report is grouped again when a report founds its fact", async () => {
  const { articleId: postId } = await upsertMaterial({
    sourceId: SIGNAL,
    language: "en",
    url: `https://example.com/sig-${T}-post`,
    title: `甲矿业公司公布项目收购 ${TOPIC}`,
    bodyText: ORIGINAL,
    via: "fetch",
    publishedAt: new Date(),
  });
  await queueProcessing(postId);
  const queued = await job(postId);
  assert.deepEqual([queued?.name, queued?.priority, queued?.data.signalOnly], ["events.group", -1, true], "straight to grouping, behind reports");

  assert.deepEqual(await settleNonEditorial(postId), { group: true });
  // Explicitly verified signal geography: missing geography must remain unmatched under BR-EVT-02.
  await sql`INSERT INTO publication.news_geography(article_id,article_revision,recipe,state,jurisdictions,primary_jurisdiction)
    VALUES(${postId},1,'synthetic-verified-signal','identified',ARRAY['AR'],'AR') ON CONFLICT(article_id) DO UPDATE SET state='identified',jurisdictions=ARRAY['AR'],primary_jurisdiction='AR'`;
  assert.equal((await groupArticle(postId, { signalOnly: true })).verdict, "signal-unmatched");
  const [decided] = await sql<{ verdict: string }[]>`SELECT verdict FROM grouping_decisions WHERE article_id = ${postId}`;
  assert.equal(decided?.verdict, "signal-unmatched", "a post that found nothing is recorded as such");

  const reportId = await report("first", { title: `甲矿业公司公布项目收购 ${TOPIC}` });
  const founded = await groupArticle(reportId);
  assert.equal(founded.verdict, "new-story");
  assert.equal(founded.rematched, 1);
  assert.deepEqual([(await job(postId))?.name, (await job(postId))?.data.signalOnly], ["events.group", true]);

  // The worker takes the job; here the test decides it.
  const again = await groupArticle(postId, { signalOnly: true });
  assert.equal(again.verdict, "signal");
  assert.equal(again.storyId, founded.storyId);
});

test("history waits behind live work and founds no event; a new source's post from today is news", async () => {
  const old = await report("old", { title: `旧闻 ${T}`, backfill: "first-import", publishedAt: new Date(Date.now() - 30 * 86_400_000) });
  // Saturday noon UTC (off-peak): history is queued at once, behind live work.
  await queueProcessing(old, { step: "analyze", now: new Date("2026-11-07T12:00:00Z") });
  assert.deepEqual([(await job(old))?.name, (await job(old))?.priority], ["content.analyze", -2]);
  // At the provider's peak hours (Monday 02:30 UTC) history waits for the next off-peak start; the sweep waits too.
  const older = await report("older", { title: `更旧的闻 ${T}`, backfill: "first-import", publishedAt: new Date(Date.now() - 40 * 86_400_000) });
  await queueProcessing(older, { step: "analyze", now: new Date("2026-11-02T02:30:00Z") });
  const [waiting] = await sql<{ start_after: Date }[]>`SELECT start_after FROM pgboss.job WHERE name='content.analyze' AND singleton_key=${older}`;
  assert.equal(waiting?.start_after.toISOString(), "2026-11-02T04:00:00.000Z");
  const [held] = await sql<
    { processing_retry_at: Date; processing_error: string }[]
  >`SELECT processing_retry_at, processing_error FROM articles WHERE id=${older}`;
  assert.equal(held?.processing_retry_at.toISOString(), "2026-11-02T04:00:00.000Z");
  assert.equal(held?.processing_error, OFF_PEAK_WAIT);
  assert.equal((await groupArticle(old)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${old}`).length, 0);

  const fresh = await report("fresh", { title: `新闻 ${T}`, backfill: "first-import", publishedAt: new Date(Date.now() - 3_600_000) });
  await queueProcessing(fresh, { step: "analyze" });
  assert.equal((await job(fresh))?.priority, 0);
  assert.notEqual((await groupArticle(fresh)).verdict, "historical");
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id = ${fresh}`).length, 1);
});

test("a human standalone decision made while a signal response is pending wins over the late answer", async () => {
  const { articleId } = await upsertMaterial({
    sourceId: SIGNAL,
    language: "en",
    url: `https://example.com/sig-${T}-manual`,
    title: `甲矿业公司公布项目收购 ${TOPIC}`,
    bodyText: ORIGINAL,
    via: "fetch",
    publishedAt: new Date(),
  });
  await settleNonEditorial(articleId);
  beforeAnswer = () => sql.begin((tx) => detachArticleFromFactTx(tx, articleId, "合成编辑确认单独保留", "synthetic-owner")).then(() => undefined);
  try {
    assert.equal((await groupArticle(articleId, { signalOnly: true })).verdict, "manual");
    assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id=${articleId}`).length, 0);
    assert.equal((await sql`SELECT 1 FROM grouping_overrides WHERE article_id=${articleId}`).length, 1);
  } finally {
    beforeAnswer = null;
  }
});
