// A named document keeps one identity however late and however often it is reposted: a repost weeks
// later meets the original fact through the document key, a late-discovered repost attaches to it
// without heat or a pick and never founds an event, and a local implementing measure with a similar
// name stays apart. Recent facts left with one report get a bounded pairwise re-merge, and near-identical
// story roots of one day merge without the second review call.
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { scopeOutput, scopeReceipt, scopeVersion } from "./scope-fixture.ts";
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { mergeStories } from "@amp/backend/admin/content";
import { consolidate, groupArticle, remergeSingleReportFacts } from "@amp/backend/events/group";
import { stopBoss } from "@amp/backend/jobs/queue";
import { publishArticle } from "@amp/backend/publication/publish";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { itemFeed } from "@amp/backend/publication/feeds";
import { undoStoryMerge } from "../packages/backend/src/pipeline/events/story-merges.ts";

/** Saturday noon UTC: off-peak, so the re-merge pass may call the judge. */
const offPeak = new Date("2026-11-07T12:00:00Z");

const T = tag();
process.env.EMBEDDINGS_ENABLED = "false";

/** content: judge by the fixture's subject; apart: every pair unrelated; same: every pair the same occurrence. */
let mode: "content" | "apart" | "same" = "content";
const LAW = "生态环境法典";
const SELECTED_PROJECT = "北岭铜矿项目";

function relationOf(query: string, candidate: string): { relation: string; confidence: number } {
  if (mode === "apart") return { relation: "UNRELATED", confidence: 0.95 };
  if (mode === "same") return { relation: "SAME_OCCURRENCE", confidence: 0.95 };
  if (query.includes(SELECTED_PROJECT) && candidate.includes(SELECTED_PROJECT)) return { relation: "SAME_OCCURRENCE", confidence: 0.95 };
  if (query.includes("实施办法") || candidate.includes("实施办法")) return { relation: "UNRELATED", confidence: 0.9 };
  if (query.includes(LAW) && candidate.includes(LAW))
    // Entry into force is a development; a repost is the adoption itself, answered below the old 0.8 bar.
    return query.includes("施行") || candidate.includes("施行")
      ? { relation: "SAME_STORY", confidence: 0.9 }
      : { relation: "SAME_OCCURRENCE", confidence: 0.75 };
  return { relation: "UNRELATED", confidence: 0.9 };
}

/** Something that happens once, while the judge is asked about a pair of reports one of which says `about`. */
let whileJudging: { about: string; run: () => Promise<void> } | null = null;

const provider = await stub(async (_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ content: string }> };
  const user = body.messages[1]!.content;
  const pair = user.includes("【报道 A】");
  let answer: unknown;
  if (pair) {
    if (whileJudging && user.includes(whileJudging.about)) {
      const { run } = whileJudging;
      whileJudging = null;
      await run();
    }
    const [, a = "", b = ""] = user.split(/【报道 [AB]】/);
    // No evidence object: omitting quotes does not weaken the relation.
    answer = { a: "甲", b: "乙", difference: "", ...relationOf(a, b) };
  } else {
    const blocks = user.split(/【候选 (C\d+)】/);
    const query = blocks[0] ?? "";
    const decisions = [];
    for (let i = 1; i < blocks.length; i += 2) decisions.push({ id: blocks[i], note: "", ...relationOf(query, blocks[i + 1] ?? "") });
    answer = { query: "文书", queryScope: "single", decisions, selection: { addsValue: true, reason: "合成阅读价值判断" } };
  }
  return { id: "stub", choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } };
});
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "test-key";
process.env.GROUP_REVIEW_MODEL = "deepseek-flash";

after(async () => {
  await provider.close();
  await stopBoss();
  await closeDb();
});

const DAY = 86400_000;
let sequence = 0;
async function article(input: { name: string; title: string; summary: string; publishedAt: Date; discoveredAt?: Date; selected?: boolean }) {
  const key = `${++sequence}`;
  const sourceId = `doc-${T}-${key}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, first_party, next_fetch_at)
    VALUES (${sourceId}, ${input.name}, 'rss', 'T2', 'editorial', false, '2100-01-01')`;
  const url = `https://example.com/doc-${T}-${key}`;
  await ensureModelSourceFixture(sourceId, [url]);
  await installUsageFixtureForModel("deepseek-flash");
  const { articleId } = await upsertMaterial({
    sourceId,
    language: "zh",
    url,
    title: input.title,
    bodyText: `${input.title}。${input.summary}`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: input.publishedAt,
    ...(input.discoveredAt ? { discoveredAt: input.discoveredAt } : {}),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, prompt_version, receipt_ids, output)
    VALUES (${articleId}, 1, 'rule', 'pass', 'policy', ${input.title}, ${input.summary}, 70, ${input.selected ?? true}, ${scopeVersion}, ${[await scopeReceipt(articleId)]},
      ${sql.json({ ...scopeOutput, scope: "single", fact: { title: input.title, subject: input.name, action: "发布", object: input.title } })})`;
  await publishArticle(articleId);
  return articleId;
}

const factOf = async (id: string) =>
  (await sql<{ fact_id: number; role: string }[]>`SELECT fact_id, role FROM fact_articles WHERE article_id = ${id} AND role IN ('primary','report')`).map(
    (row) => Number(row.fact_id),
  );
const randomText = () => Array.from({ length: 12 }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20000))).join("");

let lawFact = 0;

test("a repost of a law weeks later attaches to the original fact, and a late-discovered repost joins without heat or a pick", async () => {
  const adopted = new Date(Date.now() - 40 * DAY);
  const original = await article({
    name: "全国人大网",
    title: `全国人大常委会表决通过《中华人民共和国${LAW}》`,
    summary: "法典共十编，自公布之日起向社会公开全文。",
    publishedAt: adopted,
    discoveredAt: new Date(adopted.getTime() + 600_000),
  });
  const founded = await groupArticle(original);
  assert.equal(founded.verdict, "new-story");
  lawFact = founded.factId!;

  // Outside the 14-day similarity window: only the document key brings the original fact back.
  const repost = await article({
    name: "河南省水利厅",
    title: `河南省水利厅转载《${LAW}》全文`,
    summary: "转载全文，供干部职工学习。",
    publishedAt: new Date(),
  });
  const joined = await groupArticle(repost);
  assert.equal(joined.verdict, "same-fact", "a 0.75 same-occurrence answer joins once the review agrees");
  assert.equal(joined.factId, lawFact);

  const [storyBefore] = await sql<{ latest_at: Date }[]>`SELECT latest_at FROM stories WHERE id = ${founded.storyId!}`;
  const hits = provider.hits();
  const late = await article({
    name: "某省司法厅",
    title: `普法宣传：《中华人民共和国${LAW}》（全文）`,
    summary: "学习宣传法典全文。",
    publishedAt: new Date(Date.now() - 20 * DAY),
    selected: false,
  });
  const attached = await groupArticle(late);
  assert.equal(attached.verdict, "historical-attached");
  assert.equal(attached.factId, lawFact);
  assert.ok(provider.hits() > hits, "the attachment was judged by the model");
  assert.deepEqual(await factOf(late), [lawFact]);
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id = ${late}`).length, 0, "history adds no heat");
  const [storyAfter] = await sql<{ latest_at: Date }[]>`SELECT latest_at FROM stories WHERE id = ${founded.storyId!}`;
  assert.equal(storyAfter!.latest_at.getTime(), storyBefore!.latest_at.getTime(), "history does not move the story's time");
  const [state] = await sql<{ selection_adds_value: boolean }[]>`SELECT selection_adds_value FROM articles WHERE id = ${late}`;
  assert.equal(state!.selection_adds_value, false, "an attached archive is never a new pick");
  const [pub] = await sql<
    { selected: boolean; backfill: boolean; fact_id: number | null }[]
  >`SELECT selected, backfill, fact_id FROM publications WHERE article_id = ${late}`;
  assert.deepEqual({ ...pub, fact_id: Number(pub!.fact_id) }, { selected: false, backfill: true, fact_id: lawFact }, "a backfill stays out of report windows");
  const [decision] = await sql<
    { verdict: string; fact_id: number }[]
  >`SELECT verdict, fact_id FROM grouping_decisions WHERE article_id = ${late} ORDER BY id DESC LIMIT 1`;
  assert.equal(decision!.verdict, "historical-attached");
});

test("a local implementing measure with a similar name and a later development never attach, and history never founds a fact", async () => {
  assert.ok(lawFact, "runs after the repost test");
  const hits = provider.hits();
  const measure = await article({
    name: "河南省人民政府",
    title: `河南省人民政府印发《河南省${LAW}实施办法》`,
    summary: "本省结合实际制定实施办法。",
    publishedAt: new Date(Date.now() - 10 * DAY),
    selected: false,
  });
  const archived = await groupArticle(measure);
  assert.equal(archived.verdict, "historical");
  assert.equal(provider.hits(), hits, "its own document key recalls nothing and nothing is near-identical: no model call");
  assert.deepEqual(await factOf(measure), []);

  const liveMeasure = await article({
    name: "河南省生态环境厅",
    title: `河南省生态环境厅解读《河南省${LAW}实施办法》`,
    summary: "解读本省实施办法的裁量基准。",
    publishedAt: new Date(),
  });
  const own = await groupArticle(liveMeasure);
  assert.equal(own.verdict, "new-story");
  assert.notEqual(own.factId, lawFact);

  const development = await article({
    name: "某市生态环境局",
    title: `《${LAW}》将于2027年1月1日起施行`,
    summary: "法典明年起施行。",
    publishedAt: new Date(Date.now() - 5 * DAY),
    selected: false,
  });
  const kept = await groupArticle(development);
  assert.equal(kept.verdict, "historical", "a development of the law is no repost: history founds nothing");
  assert.deepEqual(await factOf(development), []);
  assert.equal((await sql`SELECT 1 FROM story_signals WHERE article_id = ${development}`).length, 0);

  const unknown = await article({
    name: "某县自然资源局",
    title: `转发《矿业权出让收益征收办法${randomText()}》全文`,
    summary: "转发全文。",
    publishedAt: new Date(Date.now() - 9 * DAY),
    selected: false,
  });
  assert.equal((await groupArticle(unknown)).verdict, "historical");
  assert.deepEqual(await factOf(unknown), [], "a document no fact carries yet is archived, not founded");
});

test("the re-merge pass joins two single-report facts of one occurrence and respects its call bound", async () => {
  const at = new Date(Date.now() - 3600_000);
  const pair = async () => {
    const title = `某矿业公司宣布${randomText()}铜矿投产`;
    const summary = `${randomText()}，年产铜精矿五万吨。`;
    // Titles differ a little, so the duplicate rule does not apply and the judge is asked.
    return [
      await article({ name: "甲媒体", title, summary, publishedAt: at }),
      await article({ name: "乙媒体", title: `${title}，年产五万吨`, summary, publishedAt: at }),
    ] as const;
  };
  mode = "apart";
  const [y1, y2] = await pair();
  const [z1, z2] = await pair();
  for (const id of [y1, y2, z1, z2]) assert.equal((await groupArticle(id)).verdict, "new-story", "the live judgement kept them apart");
  const ours = new Set([y1, y2, z1, z2]);

  mode = "same";
  // Peak hours (Monday 02:00 UTC): judged pairs wait for an off-peak run.
  const peak = await remergeSingleReportFacts({ now: new Date("2026-11-02T02:00:00Z") });
  assert.equal(peak.calls, 0);
  assert.equal(peak.merged.filter((m) => ours.has(m.articleId)).length, 0);
  const first = await remergeSingleReportFacts({ maxCalls: 1, now: offPeak });
  assert.equal(first.calls, 1);
  assert.equal(first.stopped, "call-limit");
  assert.equal(first.merged.filter((m) => ours.has(m.articleId)).length, 1);
  const second = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(second.merged.filter((m) => ours.has(m.articleId)).length, 1, "the other pair merges on the next run");
  assert.ok(second.calls <= 1, "the merged pair is not judged again");

  for (const [early, later] of [
    [y1, y2],
    [z1, z2],
  ] as const) {
    const [earlyFact] = await factOf(early);
    assert.deepEqual(await factOf(later), [earlyFact], "the later single report moved into the earlier fact");
    const rows = await sql<{ story_id: number }[]>`SELECT story_id FROM publications WHERE article_id IN ${sql([early, later])}`;
    assert.equal(new Set(rows.map((r) => Number(r.story_id))).size, 1);
    const [decision] = await sql<{ verdict: string }[]>`SELECT verdict FROM grouping_decisions WHERE article_id = ${later} ORDER BY id DESC LIMIT 1`;
    assert.equal(decision!.verdict, "remerge");
    const [signal] = await sql<{ story_id: number }[]>`SELECT story_id FROM story_signals WHERE article_id = ${later}`;
    assert.equal(Number(signal!.story_id), Number(rows[0]!.story_id), "the heat evidence moved with the report");
  }
  const third = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(third.merged.filter((m) => ours.has(m.articleId)).length, 0);
  assert.equal(third.calls, 0, "nothing left to pay for");
  mode = "content";
});

test("same-day copies with one title merge by rule in the re-merge pass, with no model call", async () => {
  const at = new Date(Date.now() - 3600_000);
  const title = `某矿业公司宣布${randomText()}锂矿投产`;
  const summary = `${randomText()}，年产碳酸锂两万吨。`;
  mode = "apart";
  const a1 = await article({ name: "丙媒体", title, summary, publishedAt: at });
  const a2 = await article({ name: "丁媒体", title, summary, publishedAt: at });
  for (const id of [a1, a2]) assert.equal((await groupArticle(id)).verdict, "new-story");
  const result = await remergeSingleReportFacts({ maxCalls: 0, now: new Date("2026-11-02T02:00:00Z") });
  assert.ok(
    result.merged.some((m) => m.articleId === a2),
    "merged although no call was allowed",
  );
  assert.equal(result.calls, 0);
  assert.ok((result.ruled ?? 0) >= 1);
  const [decision] = await sql<{ verdict: string; receipt_id: number | null; input_manifest: { remerge?: { rule?: string } } }[]>`
    SELECT verdict, receipt_id, input_manifest FROM grouping_decisions WHERE article_id = ${a2} ORDER BY id DESC LIMIT 1`;
  assert.equal(decision!.verdict, "remerge");
  assert.equal(decision!.receipt_id, null);
  assert.equal(decision!.input_manifest.remerge?.rule, "certain-duplicate");
  mode = "content";
});

test("the re-merge pass leaves two stories a person took apart where they are, by rule and by the judge, without a call", async () => {
  const at = new Date(Date.now() - 3600_000);
  // Two reports that differ only by `suffix`, each founding a story of its own; mostly random text, so no other pair forms.
  const pair = async (suffix: string) => {
    const title = `${randomText()}${randomText()}矿投产`;
    const summary = `${randomText()}${randomText()}。`;
    const ids = [
      await article({ name: "戊媒体", title, summary, publishedAt: at }),
      await article({ name: "己媒体", title: `${title}${suffix}`, summary, publishedAt: at }),
    ] as const;
    const stories: number[] = [];
    for (const id of ids) {
      const grouped = await groupArticle(id);
      assert.equal(grouped.verdict, "new-story");
      stories.push(grouped.storyId!);
    }
    return { ids, stories };
  };
  mode = "apart";
  // One title: the duplicate rule would move the later report. A longer title: the judge would be asked.
  const ruled = await pair("");
  const judged = await pair("，年产八万吨");
  // An editor merged each pair of stories and took it apart again: to a person these are two events.
  for (const { stories } of [ruled, judged]) {
    const merged = await mergeStories(stories[1]!, stories[0]!, "合成：同一件事", "admin:7");
    await undoStoryMerge({ mergeId: merged.mergeId, reason: "合成：是两件事", actor: "admin:7" });
  }
  const ours = [...ruled.ids, ...judged.ids];
  const facts = async () => Promise.all(ours.map((id) => factOf(id)));
  const before = await facts();
  assert.equal(new Set(before.flat()).size, 4);

  mode = "same";
  const hits = provider.hits();
  const run = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(run.merged.filter((m) => ours.includes(m.articleId)).length, 0);
  assert.equal(provider.hits(), hits, "the judge is not asked about a pair a person took apart");
  assert.deepEqual(await facts(), before);
  const live = await sql<{ id: number }[]>`SELECT id FROM stories WHERE id IN ${sql([...ruled.stories, ...judged.stories])} AND merged_into IS NULL`;
  assert.equal(live.length, 4);

  // The same reports in stories nobody took apart do merge: an editor merging the pair again lifts the bar.
  const relapsed = await mergeStories(judged.stories[1]!, judged.stories[0]!, "合成：还是同一件事", "admin:7");
  const again = await remergeSingleReportFacts({ now: offPeak });
  assert.deepEqual(
    again.merged.filter((m) => ours.includes(m.articleId)).map((m) => m.articleId),
    [judged.ids[1]],
  );
  // While the two were one story the pass moved the later report into the earlier one's fact. Taking the stories apart
  // once more puts it back in the fact it came with, and the pass leaves it there.
  assert.deepEqual(await factOf(judged.ids[1]), before[2]);
  const undone = await undoStoryMerge({ mergeId: relapsed.mergeId, reason: "合成：还是两件事", actor: "admin:7" });
  assert.deepEqual([undone.moved, undone.astray], [[{ article: judged.ids[1], from: before[2]![0], to: before[3]![0] }], []]);
  assert.deepEqual(await facts(), before);
  const published = await sql<
    { article_id: string; story_id: number }[]
  >`SELECT article_id, story_id FROM publications WHERE article_id IN ${sql([...judged.ids])}`;
  assert.deepEqual(Object.fromEntries(published.map((row) => [row.article_id, Number(row.story_id)])), {
    [judged.ids[0]]: judged.stories[0],
    [judged.ids[1]]: judged.stories[1],
  });
  const asked = provider.hits();
  const last = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(last.merged.filter((m) => ours.includes(m.articleId)).length, 0);
  assert.equal(provider.hits(), asked, "taken apart again, the pair is not put to the judge");
  assert.deepEqual(await facts(), before);
  mode = "content";
});

test("the re-merge pass does not bring two stories a person took apart together through a third story within one run", async () => {
  const at = new Date(Date.now() - 3600_000);
  // Three reports of one text, each founding a story. The first is the earliest fact: each later one would move into
  // it. An editor merged the two later stories and took them apart again.
  const trio = async (suffixes: readonly [string, string]) => {
    const title = `${randomText()}${randomText()}矿复产`;
    const summary = `${randomText()}${randomText()}。`;
    const ids = [
      await article({ name: "庚媒体", title, summary, publishedAt: at }),
      await article({ name: "辛媒体", title: `${title}${suffixes[0]}`, summary, publishedAt: at }),
      await article({ name: "壬媒体", title: `${title}${suffixes[1]}`, summary, publishedAt: at }),
    ] as const;
    const stories: number[] = [];
    for (const id of ids) {
      const grouped = await groupArticle(id);
      assert.equal(grouped.verdict, "new-story");
      stories.push(grouped.storyId!);
    }
    const merged = await mergeStories(stories[2]!, stories[1]!, "合成：同一件事", "admin:7");
    await undoStoryMerge({ mergeId: merged.mergeId, reason: "合成：是两件事", actor: "admin:7" });
    return { ids, stories };
  };
  mode = "apart";
  // One title: the duplicate rule moves a report without a call. Longer titles: the judge is asked.
  const ruled = await trio(["", ""]);
  const judged = await trio(["，年产八万吨", "，年产九万吨"]);
  const ours = [...ruled.ids, ...judged.ids] as string[];

  mode = "same";
  const hits = provider.hits();
  const run = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(run.merged.filter((m) => ours.includes(m.articleId)).length, 2, "one report of each trio moved");
  assert.equal(provider.hits(), hits + 1, "the judge is asked about the one pair that may merge, not about the other once it may not");
  for (const { ids, stories } of [ruled, judged]) {
    const [first] = await factOf(ids[0]);
    const places = [await factOf(ids[1]), await factOf(ids[2])];
    assert.equal(places.filter((place) => place[0] === first).length, 1, "one of the two joined the first fact; the other stays in its own");
    const rows = await sql<{ merged_into: number | null }[]>`SELECT merged_into FROM stories WHERE id IN ${sql([stories[1]!, stories[2]!])}`;
    assert.equal(rows.filter((row) => row.merged_into === null).length, 1, "its story stands on its own");
    assert.equal(rows.filter((row) => row.merged_into !== null && Number(row.merged_into) === stories[0]).length, 1);
  }
  // The next run sees the pair under the address it lives at now, and leaves it.
  const asked = provider.hits();
  const next = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(next.merged.filter((m) => ours.includes(m.articleId)).length, 0);
  assert.equal(provider.hits(), asked);
  mode = "content";
});

test("a merge that arrives while the judge is asked is seen before the report moves", async () => {
  const at = new Date(Date.now() - 3600_000);
  const title = `${randomText()}${randomText()}矿扩产`;
  const summary = `${randomText()}${randomText()}。`;
  mode = "apart";
  // c is the earlier fact; q is like it and would move into it; p is unlike both.
  const c = await article({ name: "癸媒体", title, summary, publishedAt: at });
  const q = await article({ name: "子媒体", title: `${title}，年产八万吨`, summary, publishedAt: at });
  const p = await article({ name: "丑媒体", title: `${randomText()}${randomText()}矿停产`, summary: `${randomText()}${randomText()}。`, publishedAt: at });
  const stories: number[] = [];
  for (const id of [c, q, p]) {
    const grouped = await groupArticle(id);
    assert.equal(grouped.verdict, "new-story");
    stories.push(grouped.storyId!);
  }
  const [storyC, storyQ, storyP] = stories as [number, number, number];
  // An editor merged p's and q's stories and took them apart again: to a person these are two events.
  const merged = await mergeStories(storyP, storyQ, "合成：同一件事", "admin:7");
  await undoStoryMerge({ mergeId: merged.mergeId, reason: "合成：是两件事", actor: "admin:7" });
  const before = await factOf(q);

  mode = "same";
  // While the judge is asked about q and c, an editor merges p's story into c's: from then on q's story and c's are kept apart.
  let arrived = false;
  whileJudging = {
    about: title,
    run: async () => {
      await mergeStories(storyP, storyC, "合成：同一件事", "admin:7");
      arrived = true;
    },
  };
  const run = await remergeSingleReportFacts({ now: offPeak });
  assert.equal(arrived, true, "the judge was asked about the pair");
  assert.equal(run.merged.filter((m) => m.articleId === q).length, 0);
  assert.deepEqual(await factOf(q), before);
  const [story] = await sql<{ merged_into: number | null }[]>`SELECT merged_into FROM stories WHERE id = ${storyQ}`;
  assert.equal(story!.merged_into, null);
  mode = "content";
});

test("of three stories merged into one and fused by the re-merge pass, undoing the first merge takes out its own report only", async () => {
  const at = new Date(Date.now() - 3600_000);
  const title = `${randomText()}${randomText()}矿并购`;
  const summary = `${randomText()}${randomText()}。`;
  mode = "apart";
  const ids = [
    await article({ name: "寅媒体", title, summary, publishedAt: at }),
    await article({ name: "卯媒体", title, summary, publishedAt: at }),
    await article({ name: "辰媒体", title, summary, publishedAt: at }),
  ] as const;
  const stories: number[] = [];
  for (const id of ids) {
    const grouped = await groupArticle(id);
    assert.equal(grouped.verdict, "new-story");
    stories.push(grouped.storyId!);
  }
  const places = () => Promise.all(ids.map((id) => factOf(id)));
  const shown = async () => {
    const rows = await sql<{ article_id: string; story_id: number }[]>`SELECT article_id, story_id FROM publications WHERE article_id IN ${sql([...ids])}`;
    return ids.map((id) => Number(rows.find((row) => row.article_id === id)!.story_id));
  };
  const own = await places();
  assert.equal(new Set(own.flat()).size, 3);
  // An editor merges the first and the third story into the second; the pass then puts the three reports in the earliest fact.
  const first = await mergeStories(stories[0]!, stories[1]!, "合成：同一件事", "admin:7");
  const second = await mergeStories(stories[2]!, stories[1]!, "合成：同一件事", "admin:7");
  mode = "same";
  await remergeSingleReportFacts({ now: offPeak });
  assert.deepEqual(await places(), [own[0], own[0], own[0]]);

  // The first merge is undone while the second stands: the first story takes back its own report, and only that one.
  const undone = await undoStoryMerge({ mergeId: first.mergeId, reason: "合成：第一件是另一件事", actor: "admin:7" });
  assert.deepEqual(
    [undone.moved.map((m) => [m.article, m.from, m.to]).sort(), undone.astray],
    [
      [
        [ids[1], own[0]![0], own[1]![0]],
        [ids[2], own[0]![0], own[2]![0]],
      ].sort(),
      [],
    ],
  );
  assert.deepEqual(await places(), own);
  assert.deepEqual(await shown(), [stories[0], stories[1], stories[1]]);
  // The second merge undone after it: each story holds its own report again.
  const last = await undoStoryMerge({ mergeId: second.mergeId, reason: "合成：第三件也是另一件事", actor: "admin:7" });
  assert.deepEqual([last.facts, last.moved, last.astray], [own[2], [], []]);
  assert.deepEqual([await places(), await shown()], [own, stories]);
  // A person took the first and the third out of the second, and said nothing about the first and the third: the pass
  // may bring those two together, and leaves the second alone.
  const again = await remergeSingleReportFacts({ now: offPeak });
  assert.deepEqual(
    again.merged.filter((m) => (ids as readonly string[]).includes(m.articleId)).map((m) => [m.articleId, m.intoFactId]),
    [[ids[2], own[0]![0]]],
  );
  assert.deepEqual([await factOf(ids[1]), (await shown())[1]], [own[1], stories[1]]);
  mode = "content";
});

test("a report the pass moved into a third story that was then merged into the same story goes back when its own merge is undone", async () => {
  const at = new Date(Date.now() - 3600_000);
  const title = `${randomText()}${randomText()}矿并购`;
  const summary = `${randomText()}${randomText()}。`;
  mode = "apart";
  // The third story is the earliest and tells the first story's news in the same words; the second is another matter.
  const ids = [
    await article({ name: "巳媒体", title, summary, publishedAt: at }),
    await article({ name: "午媒体", title, summary, publishedAt: at }),
    await article({ name: "未媒体", title: `${randomText()}${randomText()}矿并购`, summary: `${randomText()}${randomText()}。`, publishedAt: at }),
  ] as const;
  const [third, first, second] = ids;
  const story: Record<string, number> = {};
  for (const id of ids) {
    const grouped = await groupArticle(id);
    assert.equal(grouped.verdict, "new-story");
    story[id] = grouped.storyId!;
  }
  const places = () => Promise.all(ids.map((id) => factOf(id)));
  const shown = async () => {
    const rows = await sql<{ article_id: string; story_id: number }[]>`SELECT article_id, story_id FROM publications WHERE article_id IN ${sql([...ids])}`;
    return ids.map((id) => Number(rows.find((row) => row.article_id === id)!.story_id));
  };
  const own = await places();
  // An editor merges the first story into the second. The pass then moves the first story's report out of it, into the
  // third story's fact (the same words); the editor merges the third story into the second as well.
  const older = await mergeStories(story[first]!, story[second]!, "合成：同一件事", "admin:7");
  mode = "same";
  const run = await remergeSingleReportFacts({ now: offPeak });
  mode = "apart";
  assert.deepEqual(
    run.merged.filter((m) => (ids as readonly string[]).includes(m.articleId)).map((m) => [m.articleId, m.intoFactId]),
    [[first, own[0]![0]]],
  );
  assert.deepEqual(await shown(), [story[third], story[third], story[second]]);
  const newer = await mergeStories(story[third]!, story[second]!, "合成：同一件事", "admin:7");

  // Both merges' rows name the report. The older merge is the one being undone, and its row says the report was the
  // first story's: it goes back there, named, and the story is restored.
  const undone = await undoStoryMerge({ mergeId: older.mergeId, reason: "合成：第一件是另一件事", actor: "admin:7" });
  assert.deepEqual([undone.moved, undone.astray], [[{ article: first, from: own[0]![0], to: own[1]![0] }], []]);
  assert.deepEqual([await places(), await shown()], [own, [story[second], story[first], story[second]]]);
  const last = await undoStoryMerge({ mergeId: newer.mergeId, reason: "合成：第三件也是另一件事", actor: "admin:7" });
  assert.deepEqual([last.facts, last.moved, last.astray], [own[0], [], []]);
  assert.deepEqual([await places(), await shown()], [own, [story[third], story[first], story[second]]]);
  mode = "content";
});

test("near-identical story roots of one Beijing day merge without the second review call", async () => {
  const at = new Date(Date.now() - 1800_000);
  const title = `某公司${randomText()}锂矿项目获批`;
  const summary = `${randomText()}，获批年产能二万吨。`;
  mode = "apart";
  const x1 = await article({ name: "丙媒体", title, summary, publishedAt: at });
  const x2 = await article({ name: "丁媒体", title, summary, publishedAt: at });
  const s1 = (await groupArticle(x1)).storyId!;
  const s2 = (await groupArticle(x2)).storyId!;
  assert.notEqual(s1, s2);
  mode = "same";
  const hits = provider.hits();
  const [result] = await consolidate([s1, s2]);
  assert.equal(result!.merge, true);
  assert.equal(result!.second, null, "no review call");
  assert.equal(provider.hits(), hits + 1, "one judgement, no second call");
  const [merged] = await sql<{ merged_into: number | null }[]>`SELECT merged_into FROM stories WHERE id = ${Math.max(s1, s2)}`;
  assert.equal(Number(merged!.merged_into), Math.min(s1, s2));
  mode = "content";
});

test("reports naming the same party and amount in different words are judged together, live and in the re-merge pass", async () => {
  const at = new Date(Date.now() - 3600_000);
  const party = `Tarn${Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("")}`;
  const report = async (name: string, title: string) => article({ name, title, summary: `${randomText()}${randomText()}。`, publishedAt: at });
  // Different wording, the same party and amount: too far apart for the similarity recall (TASK-0578).
  mode = "apart";
  const k1 = await report("戊媒体", `${party}批准1.44亿美元推进${randomText()}`);
  const k2 = await report("己媒体", `${randomText()}：${party}拨款1.44亿美元用于${randomText()}`);
  const other = await report("庚媒体", `${party}批准2.5亿美元推进${randomText()}`);
  for (const id of [k1, k2, other]) assert.equal((await groupArticle(id)).verdict, "new-story");

  mode = "same";
  // The live judgement sees the key-fact match: a third wording joins the first fact.
  const k3 = await report("辛媒体", `${randomText()}，${party}确认1.44亿美元${randomText()}`);
  const live = await groupArticle(k3);
  assert.equal(live.verdict, "same-fact");
  assert.ok((await factOf(k1)).concat(await factOf(k2)).includes(live.factId!), "joined a fact with the same party and amount");

  // The hourly pass judges the remaining single with the same party and amount; a different amount is never paired.
  const result = await remergeSingleReportFacts({ now: offPeak });
  const [f1] = await factOf(k1);
  assert.deepEqual(await factOf(k2), [f1], "the paraphrased duplicate moved into the earlier fact");
  assert.ok(!result.merged.some((m) => m.articleId === other), "a different amount stays apart");
  assert.notDeepEqual(await factOf(other), [f1]);
  mode = "content";
});

test("three selected reports of one fact are one 精选 entry; the per-article selected flag stays on each", async () => {
  const at = new Date(Date.now() - 3600_000);
  // Same company, amount and wording keep another project in the recall pool.
  const projectTitle = (project: string) => `力拓批准1.44亿美元投资推进${project}`;
  const previous = await article({ name: "另一个项目的媒体", title: projectTitle("南谷铜矿项目"), summary: "南谷露天矿扩建。", publishedAt: at });
  assert.equal((await groupArticle(previous)).verdict, "new-story");
  const ids: string[] = [];
  for (const [i, name] of ["壬媒体", "癸媒体", "子媒体"].entries()) {
    const id = await article({ name, title: `${projectTitle(SELECTED_PROJECT)}${"甲乙丙"[i]}`, summary: "北岭新建选矿厂。", publishedAt: at });
    assert.equal((await groupArticle(id)).verdict, i === 0 ? "new-story" : "same-fact");
    ids.push(id);
  }
  assert.notDeepEqual(await factOf(ids[0]!), await factOf(previous), "the other project keeps its own fact");
  const rows = await sql<{ article_id: string; fact_id: number; selected: boolean; seat: boolean }[]>`
    SELECT article_id, fact_id, selected, seat FROM publications WHERE article_id IN ${sql(ids)}`;
  assert.equal(new Set(rows.map((r) => Number(r.fact_id))).size, 1, "all three in one fact");
  // A raw "WHERE selected" query (Codex S3) lists all three: selected is per article by design; seat picks one.
  assert.ok(rows.every((r) => r.selected));
  assert.equal(rows.filter((r) => r.seat).length, 1);
  const seat = rows.find((r) => r.seat)!.article_id;

  const query = { readingGroups: "reports-v1" as const, scope: "selected" as const, channel: "all", category: null, tag: null, limit: 40 };
  const ours = (cards: Array<{ item: { id: string }; group?: { memberIds?: string[] } | null }>) =>
    cards.filter((c) => ids.includes(c.item.id) || c.group?.memberIds?.some((m) => ids.includes(m)));
  const home = ours((await loadTimeline(query as never)).cards as never);
  assert.equal(home.length, 1, "home 精选 shows the fact once");
  assert.equal(home[0]!.item.id, seat, "the card is the representative");
  assert.deepEqual([...(home[0]!.group?.memberIds ?? [])].sort(), [...ids].sort(), "the other reports are inside the event card");
  const legacy = ours((await loadTimeline({ ...query, readingGroups: undefined } as never)).cards as never);
  assert.equal(legacy.length, 1, "the ungrouped timeline folds by fact too");
  const rss = [...(await itemFeed("selected", null)).matchAll(/<amp:content-id>([^<]+)<\/amp:content-id>/g)].map((m) => m[1]);
  assert.deepEqual(
    rss.filter((id) => ids.includes(id!)),
    [seat],
    "the 精选 feed carries only the seat",
  );
});
