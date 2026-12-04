// Rules-first grouping (TASK-0741): with the settings key events.engine at "rules", a report the event rules tie to an
// existing fact without needing any model call is attached by the new pipeline, written as the live engine writes a
// model-free attach; every other report goes to the live engine as before. The model is a stub that fails the test's
// assertion on any call: no receipt, no network.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { groupArticle } from "@amp/backend/events/engine";
import { stopBoss } from "@amp/backend/jobs/queue";
import { groupByRules, planByRules, rulesFirstEnabled, rulesFirstRefusal, writeRulesPlan } from "../packages/backend/src/pipeline/events/rules-first.ts";
import type { EventDecision } from "../packages/backend/src/pipeline/events/rules.ts";
import { body, fact, hoursAgo, report, shadowSource, unique, WIRE } from "./event-shadow-fixture.ts";
import { stub } from "./setup.ts";

const provider = await stub(() => ({ error: "rules-first grouping must not call a model" }));
process.env.DEEPSEEK_API_KEY = "synthetic-test";
process.env.DEEPSEEK_BASE_URL = provider.url;

async function engine(value: string | null) {
  if (value === null) await sql`DELETE FROM settings WHERE key='events.engine'`;
  else
    await sql`INSERT INTO settings(key,value,updated_by) VALUES('events.engine',${sql.json(value)},'test')
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
}

before(async () => {
  await engine("rules");
});
after(async () => {
  await engine(null);
  await provider.close();
  await stopBoss();
  await closeDb();
});

/** A wire story already grouped into its own fact, and a copy of it from another site waiting for its grouping. */
async function wireCopy(opts: { firstParty?: boolean } = {}) {
  const words = unique(10);
  const original = await report({ source: await shadowSource(), titleZh: `${words}三期选厂完成带料试车`, body: WIRE, publishedAt: hoursAgo(5) });
  const target = await fact("合成试车", [original], hoursAgo(5));
  const source = await shadowSource();
  if (opts.firstParty) await sql`UPDATE sources SET first_party=true WHERE id=${source}`;
  const copy = await report({
    source,
    titleZh: `紫金矿业${words}三期选厂带料试车`,
    body: `【来源：某财经网】${WIRE}（本文转载自公司公告）`,
    publishedAt: hoursAgo(2),
    unconfirmed: true,
  });
  return { original, target, copy };
}

test('the switch is off unless events.engine holds exactly "rules"', async () => {
  await engine(null);
  assert.equal(await rulesFirstEnabled(0), false);
  await engine("on");
  assert.equal(await rulesFirstEnabled(0), false);
  await engine("rules");
  assert.equal(await rulesFirstEnabled(0), true);
});

test("a wire copy from another site joins the fact it copies without a model call, written as the live engine writes an attach", async () => {
  const hits = provider.hits();
  const { target, copy } = await wireCopy();
  const result = await groupArticle(copy);
  assert.deepEqual(result, { verdict: "same-fact", factId: target.factId, storyId: target.storyId });
  assert.equal(provider.hits(), hits, "no model call");

  const [member] = await sql<{ fact_id: number; role: string; input_revision: number }[]>`
    SELECT fact_id,role,input_revision FROM fact_articles WHERE article_id=${copy}`;
  assert.deepEqual({ ...member }, { fact_id: target.factId, role: "report", input_revision: 1 });
  const [signal] = await sql<{ story_id: number; kind: string }[]>`SELECT story_id,kind FROM story_signals WHERE article_id=${copy}`;
  assert.deepEqual({ ...signal }, { story_id: target.storyId, kind: "editorial" }, "the copy adds to its story's heat as any report does");
  const [decision] = await sql<{ verdict: string; fact_id: number; receipt_id: number | null; input_manifest: Record<string, unknown> }[]>`
    SELECT verdict,fact_id,receipt_id,input_manifest FROM grouping_decisions WHERE article_id=${copy} ORDER BY id DESC LIMIT 1`;
  assert.equal(decision!.verdict, "same-fact");
  assert.equal(decision!.receipt_id, null);
  assert.equal(decision!.input_manifest.engine, "rules");
  assert.equal(decision!.input_manifest.rule, "fingerprint");
  const [state] = await sql<{ grouping_status: string; grouping_input_revision: number; selection_value_reason: string }[]>`
    SELECT grouping_status,grouping_input_revision,selection_value_reason FROM articles WHERE id=${copy}`;
  assert.deepEqual({ ...state }, { grouping_status: "complete", grouping_input_revision: 1, selection_value_reason: "没有已公开精选的相关报道" });
  const [publication] = await sql<{ fact_id: number | null }[]>`SELECT fact_id FROM publications WHERE article_id=${copy}`;
  assert.equal(publication!.fact_id, target.factId, "the public projection shows the copy under its fact");

  assert.deepEqual(await groupArticle(copy), { verdict: "kept", factId: target.factId, storyId: target.storyId }, "a re-delivery is the live engine's");
});

test("a first-party copy becomes the fact's primary report and names it, as the live engine does", async () => {
  const { target, copy } = await wireCopy({ firstParty: true });
  await groupArticle(copy);
  const [member] = await sql<{ role: string }[]>`SELECT role FROM fact_articles WHERE article_id=${copy}`;
  assert.equal(member!.role, "primary");
  const [named] = await sql<{ title: string }[]>`SELECT title FROM facts WHERE id=${target.factId}`;
  assert.match(named!.title, /三期选厂带料试车$/);
});

test("the same page collected again under a new address joins by its stored hash", async () => {
  const source = await shadowSource(),
    title = `${unique(10)}扩建冶炼厂项目获批`,
    text = body();
  const first = await report({ source, titleZh: title, body: text, publishedAt: hoursAgo(30) });
  const earlier = await fact(title, [first], hoursAgo(30));
  const again = await report({ source, titleZh: title, body: text, publishedAt: hoursAgo(30), discoveredAt: hoursAgo(1), unconfirmed: true });
  const result = await groupByRules(again);
  assert.deepEqual(result, { verdict: "same-fact", factId: earlier.factId, storyId: earlier.storyId, rule: "content_hash" });
});

test("a report the rules cannot settle without a call goes to the live engine: here one with nothing like it", async () => {
  const hits = provider.hits();
  const alone = await report({ source: await shadowSource(), titleZh: `${unique(12)}独立消息`, body: body(), publishedAt: hoursAgo(1), unconfirmed: true });
  assert.equal(await groupByRules(alone), null);
  const result = await groupArticle(alone);
  assert.equal(result.verdict, "new-story", "the live engine founds its story, without a call as before");
  assert.equal(provider.hits(), hits);
  const [decision] = await sql<{ engine: string | null }[]>`
    SELECT input_manifest->>'engine' AS engine FROM grouping_decisions WHERE article_id=${alone} ORDER BY id DESC LIMIT 1`;
  assert.equal(decision!.engine, null);
});

test("a visible pick in the copied fact leaves the value question to the live engine", async () => {
  const { original, copy } = await wireCopy();
  await sql`UPDATE publications SET selected=true,eligible=true,visibility='public',visible_after=now()-interval '1 hour' WHERE article_id=${original}`;
  try {
    assert.equal(await groupByRules(copy), null);
    assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id=${copy}`).length, 0, "nothing written");
  } finally {
    // The pick's wording is the shared wire text: left selected, it would be the reading background of later copies.
    await sql`UPDATE publications SET selected=false WHERE article_id=${original}`;
  }
});

test("a person's decision, a regroup request or an existing membership leave the report to the live engine", async () => {
  const kept = await wireCopy();
  await sql`INSERT INTO grouping_overrides(article_id,reason,actor) VALUES(${kept.copy},'合成：保持独立','test')`;
  assert.equal(await groupByRules(kept.copy), null, "keep standalone");

  const regroup = await wireCopy();
  await sql`INSERT INTO regroup_pending(article_id) VALUES(${regroup.copy})`;
  assert.equal(await groupByRules(regroup.copy), null, "an editor's regroup");

  const placed = await wireCopy();
  const other = await fact("合成：别处", []);
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision,manual) VALUES(${other.factId},${placed.copy},'report',1,true)`;
  assert.equal(await groupByRules(placed.copy), null, "a manual placement");
});

test("a target fact whose story was merged away is not written to", async () => {
  const { target, copy } = await wireCopy();
  const into = await fact("合成：合并去处", []);
  await sql`UPDATE stories SET merged_into=${into.storyId} WHERE id=${target.storyId}`;
  assert.equal(await groupByRules(copy), null);
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id=${copy}`).length, 0);
});

test("a date correction made after the rules judged the report hands it back and writes nothing", async () => {
  const { copy } = await wireCopy();
  const plan = await planByRules(copy);
  assert.ok(plan, "the rules settle the copy");
  // An editor corrects the publication date between the judgement and the write: the source-date version moves, the
  // material revision does not (content/date-correction.ts).
  await sql`UPDATE articles SET source_date_version=source_date_version+1 WHERE id=${copy}`;
  assert.equal(await writeRulesPlan(plan), null);
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id=${copy}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id=${copy}`).length, 0);
  const [state] = await sql<{ grouping_status: string }[]>`SELECT grouping_status FROM articles WHERE id=${copy}`;
  assert.notEqual(state!.grouping_status, "complete");
});

/** Nothing of the rules' write: no membership, no heat signal, no decision row, the grouping not completed. */
async function untouched(articleId: string) {
  assert.equal((await sql`SELECT 1 FROM fact_articles WHERE article_id=${articleId}`).length, 0, "no membership");
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id=${articleId}`).length, 0, "no heat signal");
  assert.equal((await sql`SELECT 1 FROM grouping_decisions WHERE article_id=${articleId}`).length, 0, "no decision");
  const [state] = await sql<{ grouping_status: string }[]>`SELECT grouping_status FROM articles WHERE id=${articleId}`;
  assert.notEqual(state!.grouping_status, "complete");
}

test("a source taken off editorial while the write waits for the lock hands the report back", async () => {
  const { copy } = await wireCopy();
  const plan = await planByRules(copy);
  assert.ok(plan);
  await sql`UPDATE sources SET participation_mode='hot_signal' WHERE id=${plan.sourceId}`;
  assert.equal(await writeRulesPlan(plan), null);
  await untouched(copy);
});

test("a first-party mark set after the judgement hands the report back", async () => {
  const { copy } = await wireCopy();
  const plan = await planByRules(copy);
  assert.ok(plan && !plan.firstParty);
  await sql`UPDATE sources SET first_party=true WHERE id=${plan.sourceId}`;
  assert.equal(await writeRulesPlan(plan), null);
  await untouched(copy);
});

test("a related pick made public after the judgement costs the value call again: the live engine takes the report", async () => {
  const words = unique(10);
  const original = await report({ source: await shadowSource(), titleZh: `${words}锡矿复产`, body: WIRE, publishedAt: hoursAgo(5) });
  await fact("合成锡矿", [original], hoursAgo(5));
  const pick = await report({ source: await shadowSource(), titleZh: `${words}锡矿复产在即`, body: body(), publishedAt: hoursAgo(30) });
  const copy = await report({
    source: await shadowSource(),
    titleZh: `转载：${words}锡矿复产`,
    body: `【转载】${WIRE}`,
    publishedAt: hoursAgo(2),
    unconfirmed: true,
  });
  const plan = await planByRules(copy);
  assert.ok(plan, "no pick yet: the rules settle it without a call");
  await sql`UPDATE publications SET selected=true,eligible=true,visibility='public',visible_after=now()-interval '1 hour' WHERE article_id=${pick}`;
  try {
    assert.equal(await writeRulesPlan(plan), null);
    await untouched(copy);
  } finally {
    await sql`UPDATE publications SET selected=false WHERE article_id=${pick}`;
  }
});

test("a same-address twin placed in another fact while the write waits ties the report there: the live engine takes it", async () => {
  const { copy } = await wireCopy();
  const plan = await planByRules(copy);
  assert.ok(plan);
  const [{ url }] = await sql<{ url: string }[]>`SELECT url FROM articles WHERE id=${copy}`;
  const twin = await report({ source: await shadowSource(), url, titleZh: `${unique(6)}同址稿`, body: body(), publishedAt: hoursAgo(3) });
  await fact("合成同址事实", [twin], hoursAgo(3));
  assert.equal(await writeRulesPlan(plan), null);
  await untouched(copy);
});

test("turning the switch off holds back a plan already made", async () => {
  const { copy } = await wireCopy();
  const plan = await planByRules(copy);
  assert.ok(plan);
  await engine(null);
  try {
    assert.equal(await writeRulesPlan(plan), null);
    await untouched(copy);
  } finally {
    await engine("rules");
  }
});

test("only a same-fact decision by hash, fingerprint or a certain duplicate that needs no call is acted on", () => {
  const base: EventDecision = {
    ruleset: "r",
    verdict: "same_fact",
    rule: "fingerprint",
    targetFactId: 1,
    targetStoryId: 2,
    similarity: 1,
    candidates: [],
    wouldCall: 0,
  };
  assert.equal(rulesFirstRefusal(base), null);
  assert.equal(rulesFirstRefusal({ ...base, rule: "content_hash" }), null);
  assert.equal(rulesFirstRefusal({ ...base, rule: "certain_duplicate" }), null);
  assert.equal(rulesFirstRefusal({ ...base, rule: "same_url" }), "rule", "the live engine attaches a same-address twin without a call itself");
  assert.equal(rulesFirstRefusal({ ...base, wouldCall: 1 }), "needs_call");
  assert.equal(rulesFirstRefusal({ ...base, verdict: "new_event", rule: "no_candidate" }), "not_same_fact");
  assert.equal(rulesFirstRefusal({ ...base, verdict: "undecided", rule: "similar_unsure" }), "not_same_fact");
  assert.equal(rulesFirstRefusal({ ...base, targetFactId: null }), "no_target");
});
