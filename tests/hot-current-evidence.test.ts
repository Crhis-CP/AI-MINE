import "./setup.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql, closeDb } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { computeHotRanking } from "@amp/backend/events/hot";
import { stopBoss } from "@amp/backend/jobs/queue";
import { confirmGroupingFixture } from "./grouping-fixture.ts";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";

after(async () => {
  await stopBoss();
  await closeDb();
});
const now = new Date("2026-10-16T01:00:00Z");
// `base` is the fixture's clock: the fixed test time, or the real time for exits that validate against the present.
async function fixture(base = now, reports = 2) {
  const [story] = await sql`INSERT INTO stories(public_id,title,first_report_at,latest_at) VALUES(${randomUUID()},'合成矿山扩建',${base},${base}) RETURNING id`;
  const [fact] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES(${randomUUID()},${story!.id},'合成扩建获批') RETURNING id`;
  const ids = [];
  for (let i = 0; i < reports; i++) {
    const source = randomUUID(),
      at = new Date(base.getTime() - 3600000),
      url = `https://example.invalid/${source}`;
    await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,created_at,last_ok_at) VALUES(${source},${`合成来源${i}`},'rss','T2','editorial','2020-01-01',${base})`;
    const { articleId } = await upsertMaterial({
      sourceId: source,
      url,
      title: "合成扩建公告",
      bodyText: "合成数据用来验证同一事件的当前有效热度。",
      language: "zh",
      publishedAt: at,
      discoveredAt: at,
      via: "fetch",
    });
    await confirmGroupingFixture(articleId);
    await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${fact!.id},${articleId},'report',1)`;
    await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,published_at,timeline_at,sort_at,visible_after,selected,eligible,fact_id,story_id)
      VALUES(${articleId},'合成扩建获批','合成公开摘要',${source},'news',${url},${at},${at},${at},${at},${at},false,true,${fact!.id},${story!.id})`;
    await sql`INSERT INTO story_signals(story_id,article_id,participant_key,source_id,kind,observed_at) VALUES(${story!.id},${articleId},${`source:${source}`},${source},'editorial',${at})`;
    ids.push({ articleId, source });
  }
  return { storyId: Number(story!.id), factId: Number(fact!.id), ids };
}
async function ranking(storyId: number) {
  const result = await computeHotRanking(now);
  const [row] = await sql`SELECT entries FROM hot_rankings WHERE id=${result.id}`;
  return (row!.entries as Array<{ storyId: number; participantCount: number; reportCount: number; trend: string; representativeItemId: string }>).find(
    (entry) => entry.storyId === storyId,
  );
}
test("a ranking computed for a time long past is kept: history is trimmed on the ranking's own clock, not today's", async () => {
  const past = new Date("2025-01-01T01:00:00Z");
  const result = await computeHotRanking(past);
  const [row] = await sql`SELECT computed_at FROM hot_rankings WHERE id=${result.id}`;
  assert.ok(row, "the ranking just written is still there");
  await sql`INSERT INTO hot_rankings(computed_at,rule_version,entries,evidence,published) VALUES(${new Date(past.getTime() - 31 * 86400000)},'old','[]','{}',true)`;
  await computeHotRanking(past);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM hot_rankings WHERE rule_version='old'`;
  assert.equal(n, 0, "a ranking 31 days older than this one is trimmed");
});
for (const change of ["withdrawal", "isolated", "regroup-pending", "standalone"] as const)
  test(`hot ranking drops ${change} evidence before counting independent participants`, async () => {
    const f = await fixture(),
      item = f.ids[1]!;
    assert.equal((await ranking(f.storyId))!.participantCount, 2);
    if (change === "withdrawal") await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${item.articleId}`;
    if (change === "isolated") await sql`UPDATE sources SET participation_mode='isolated' WHERE id=${item.source}`;
    if (change === "regroup-pending") await sql`UPDATE articles SET grouping_status='pending' WHERE id=${item.articleId}`;
    if (change === "standalone") await sql`INSERT INTO grouping_overrides(article_id) VALUES(${item.articleId})`;
    assert.equal(await ranking(f.storyId), undefined, "one remaining independent participant must not keep an event on the hot list");
  });

async function addReport(storyId: number, factId: number, hoursAgo: number, tier = "T2", base = now) {
  const source = randomUUID(),
    at = new Date(base.getTime() - hoursAgo * 3600000),
    url = `https://example.invalid/${source}`;
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,created_at,last_ok_at) VALUES(${source},'合成比较来源','rss',${tier},'editorial','2020-01-01',${base})`;
  const { articleId } = await upsertMaterial({
    sourceId: source,
    url,
    title: "合成比较报道",
    bodyText: "合成对照新闻。",
    language: "zh",
    publishedAt: at,
    discoveredAt: at,
    via: "fetch",
  });
  await confirmGroupingFixture(articleId);
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${factId},${articleId},'report',1)`;
  await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,published_at,timeline_at,sort_at,visible_after,selected,eligible,fact_id,story_id,representative_priority)
    VALUES(${articleId},'合成比较报道','合成公开摘要',${source},'news',${url},${at},${at},${at},${at},${at},false,true,${factId},${storyId},${tier === "T1" ? 0 : 3})`;
  await sql`INSERT INTO story_signals(story_id,article_id,participant_key,source_id,kind,observed_at) VALUES(${storyId},${articleId},${`source:${source}`},${source},'editorial',${at})`;
  return articleId;
}
// The window is 72 hours every day (TASK-0642); the comparison six hours earlier reaches 72 to 78 hours back.
test("trend comparison includes attention 72 to 78 hours ago instead of incorrectly calling the event new", async () => {
  const f = await fixture();
  await addReport(f.storyId, f.factId, 74);
  const row = await ranking(f.storyId);
  assert.equal(row!.participantCount, 2);
  assert.equal(row!.trend, "up");
});
// TASK-0931: six quiet hours take 16% off any heat (24-hour half-life). That is time passing, not a story cooling: on
// 2026-12-08, 30 of 44 listed events read "down 16%" and nothing else. The trend is now measured net of that decay.
test("the trend is net of time's own decay: quiet for hours is steady, quiet for a day is cooling, a new source is a rise", async () => {
  const story = async (hoursAgo: number) => {
    const f = await fixture(new Date(now.getTime() - (hoursAgo - 1) * 3600000));
    await sql`UPDATE sources SET last_ok_at=${now} WHERE id=ANY(${f.ids.map((item) => item.source)}::text[])`;
    return f;
  };
  const quiet = await story(10),
    cold = await story(30),
    joined = await story(10);
  await addReport(joined.storyId, joined.factId, 1);
  const result = await computeHotRanking(now);
  const [row] = await sql`SELECT entries FROM hot_rankings WHERE id=${result.id}`;
  const entry = (id: number) => (row!.entries as Array<{ storyId: number; trend: string; trendPct: number | null }>).find((e) => e.storyId === id)!;
  assert.equal(entry(quiet.storyId).trend, "flat", "no report in the last ten hours: steady, not down 16%");
  assert.ok(Math.abs(entry(quiet.storyId).trendPct!) < 1);
  assert.equal(entry(cold.storyId).trend, "down", "no report for more than a day: cooling");
  assert.equal(entry(joined.storyId).trend, "up", "a new source joined in the last six hours");
});
// TASK-0931: on 2026-12-08 No. 9 was a company's own release plus PR Newswire carrying it: one voice counted as two.
test("a press-release wire counts as the issuer, wires together count once, and the board needs an independent source", async () => {
  const wire = (id: string, name: string) => sql`UPDATE sources SET name=${name} WHERE id=${id}`;
  const issuer = (id: string) => sql`UPDATE sources SET first_party=true WHERE id=${id}`;
  const release = await fixture();
  await issuer(release.ids[0]!.source);
  await wire(release.ids[1]!.source, "PR Newswire · 矿业");
  assert.equal(await ranking(release.storyId), undefined, "the issuer and its wire alone do not make an event hot");

  const covered = await fixture();
  await issuer(covered.ids[0]!.source);
  await wire(covered.ids[1]!.source, "GlobeNewswire");
  await addReport(covered.storyId, covered.factId, 2);
  const row = await ranking(covered.storyId);
  assert.equal(row!.participantCount, 2, "issuer and wire are one participant, the trade paper another");

  const wires = await fixture(now, 3);
  await wire(wires.ids[0]!.source, "PR Newswire · 矿业");
  await wire(wires.ids[1]!.source, "Business Wire");
  assert.equal((await ranking(wires.storyId))!.participantCount, 2, "two wires with no issuer source count once");
});
test("a single authoritative follow-up cannot replace the most widely reported fact in the hot link", async () => {
  const f = await fixture();
  const [followup] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES(${randomUUID()},${f.storyId},'合成后续说明') RETURNING id`;
  const one = await addReport(f.storyId, Number(followup!.id), 0.5, "T1");
  const row = await ranking(f.storyId);
  assert.notEqual(row!.representativeItemId, one);
  assert.ok(f.ids.some((item) => item.articleId === row!.representativeItemId));
});

// TASK-0642: the page lists every qualified event; the public API and MCP keep the top ten. The public exits check a
// ranking against the present, so this case runs on the real clock, where the fixed-date fixtures above are out of window.
test("eleven qualified events: the page shows all eleven, the machine exit stops at ten", async () => {
  const { loadHot, v1HotTopics, V1_HOT_LIMIT } = await import("@amp/backend/publication/stories");
  const real = new Date();
  const made = [];
  for (let i = 0; i < 11; i++) made.push((await fixture(real)).storyId);
  await computeHotRanking(real);
  const identities = await sql`SELECT public_id::text AS id FROM stories WHERE id = ANY(${made})`;
  const page = await loadHot();
  assert.deepEqual(
    page.entries.map((entry) => entry.story.publicId).sort(),
    identities.map((row) => row.id as string).sort(),
    "none of the eleven is cut from the page",
  );
  assert.deepEqual(
    page.entries.map((entry) => entry.rank),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    "ranks run on past ten",
  );
  assert.equal(page.windowHours, 72);
  const v1 = await v1HotTopics();
  assert.equal(V1_HOT_LIMIT, 10);
  assert.equal(v1.items.length, 10);
  assert.equal(v1.count, 10);
});

test("event details share the published participation snapshot and a withdrawn member invalidates the old board immediately", async () => {
  const { loadStoryDetail, loadHot } = await import("@amp/backend/publication/stories");
  const f = await fixture();
  await computeHotRanking(now);
  assert.equal((await loadStoryDetail(f.storyId, now))!.whyHot.participants48h, 2);
  await sql`UPDATE publications SET visibility='withdrawn',revision=revision+1 WHERE article_id=${f.ids[1]!.articleId}`;
  const [identity] = await sql`SELECT public_id::text AS id FROM stories WHERE id=${f.storyId}`;
  assert.ok(!(await loadHot()).entries.some((entry) => entry.story.publicId === identity!.id));
  const invalid = (await loadStoryDetail(f.storyId, now))!;
  assert.equal(invalid.whyHot.participants48h, 1);
  assert.equal(invalid.whyHot.observationComplete, true);
  assert.equal(invalid.whyHot.rank, null);
  await computeHotRanking(now);
  assert.equal((await loadStoryDetail(f.storyId, now))!.whyHot.participants48h, 1);
});

test("explicit withdrawal of a discussion signal hides its old participation immediately even without a public article page", async () => {
  const { setVisibility } = await import("@amp/backend/admin/content");
  const { loadHot } = await import("@amp/backend/publication/stories");
  const { ensureQueue } = await import("@amp/backend/jobs/queue");
  await ensureQueue("events.hot-refresh");
  const f = await fixture(),
    source = randomUUID(),
    url = `https://example.invalid/${source}`;
  await sql`INSERT INTO sources(id,name,kind,participation_mode,last_ok_at,created_at) VALUES(${source},'合成讨论来源','rss','hot_signal',${now},'2020-01-01')`;
  const { articleId } = await upsertMaterial({
    sourceId: source,
    url,
    title: "合成讨论线索",
    bodyText: "合成讨论线索的原文，不生成公开详情页。",
    language: "zh",
    publishedAt: new Date(now.getTime() - 3600000),
    discoveredAt: new Date(now.getTime() - 3600000),
    via: "fetch",
  });
  await confirmGroupingFixture(articleId);
  await sql`INSERT INTO story_signals(story_id,article_id,participant_key,source_id,kind,observed_at) VALUES(${f.storyId},${articleId},${`source:${source}`},${source},'signal',${new Date(now.getTime() - 3600000)})`;
  assert.equal((await ranking(f.storyId))!.participantCount, 3);
  await setVisibility(articleId, { visibility: "withdrawn", reason: "PRIVATE_SIGNAL_REASON", version: 0 }, "synthetic");
  const [projected] = await sql`SELECT operator_withdrawn FROM publications WHERE article_id=${articleId}`;
  assert.equal(projected!.operator_withdrawn, true);
  const [identity] = await sql`SELECT public_id::text AS id FROM stories WHERE id=${f.storyId}`;
  const view = await loadHot();
  assert.ok(!view.entries.some((entry) => entry.story.publicId === identity!.id));
  assert.ok(!JSON.stringify(view).includes("PRIVATE_SIGNAL_REASON"));
  assert.equal((await ranking(f.storyId))!.participantCount, 2);
});

test("unchanged evidence does not rewrite every observation and charts exclude withdrawn or newly added participants", async () => {
  const { snapshotHeat } = await import("@amp/backend/events/hot");
  const { publicHeatSeries, comparableHeatSeries } = await import("../packages/backend/src/events/participation-read.ts");
  const f = await fixture();
  await computeHotRanking(now);
  const before = await sql`SELECT article_id,qualified_at,xmin::text FROM story_signals WHERE story_id=${f.storyId} ORDER BY article_id`;
  await computeHotRanking(now);
  assert.deepEqual(await sql`SELECT article_id,qualified_at,xmin::text FROM story_signals WHERE story_id=${f.storyId} ORDER BY article_id`, before);
  await snapshotHeat(now);
  const first = await publicHeatSeries(f.storyId, now);
  assert.ok(first.length);
  await sql`UPDATE publications SET visibility='withdrawn',revision=revision+1 WHERE article_id=${f.ids[1]!.articleId}`;
  const reduced = await publicHeatSeries(f.storyId, now);
  assert.equal(reduced.at(-1)!.participants, 1);
  assert.ok(reduced.at(-1)!.heat < first.at(-1)!.heat);
  const hours = [new Date(now.getTime() - 2 * 3600000), new Date(now.getTime() - 3600000), now];
  const base = {
    story_id: f.storyId,
    article_id: "synthetic",
    source_id: "old",
    kind: "editorial" as const,
    qualified_fact_id: f.factId,
    material_revision: 1,
    source_date_version: "0",
    publication_revision: 1,
  };
  const old = { ...base, participant_key: "old", source_since: new Date("2020-01-01"), observed_at: new Date(now.getTime() - 3 * 3600000) };
  const added = { ...base, participant_key: "added", source_since: new Date(now.getTime() - 86400000), observed_at: new Date(now.getTime() - 3600000) };
  assert.deepEqual(
    comparableHeatSeries(hours, [old, added]),
    comparableHeatSeries(hours, [old]),
    "an expanded source set does not masquerade as a rise in the comparable chart",
  );
});

// TASK-0930: the hourly snapshot only begins once a story exists, so a story formed after its first reports used to be
// charted from mid-air, or only for its last few hours. The charts now read every hour from the evidence, on the board's
// 72-hour rule; an hour the snapshot marked incomplete stays a gap. The public board checks against the present: real clock.
test("heat charts are drawn from the evidence on the board's own rule, from before the first snapshot, with incomplete hours as gaps", async () => {
  const { loadHot } = await import("@amp/backend/publication/stories");
  const { publicHeatSeries } = await import("../packages/backend/src/events/participation-read.ts");
  const real = new Date(),
    hour = (t: number) => Math.floor(t / 3600000) * 3600000;
  const f = await fixture(real);
  await addReport(f.storyId, f.factId, 60.5, "T2", real);
  await computeHotRanking(real);
  const [snapshots] = await sql`SELECT count(*)::int AS n FROM story_heat_hourly WHERE story_id=${f.storyId}`;
  assert.equal(snapshots!.n, 0, "no hourly snapshot was ever taken of this story");

  const series = await publicHeatSeries(f.storyId, real);
  assert.equal(series[0]!.hour.getTime(), hour(real.getTime() - 60.5 * 3600000), "the story page line starts the hour before the first report");
  assert.equal(series[0]!.heat, 0);
  assert.equal(series.at(-1)!.hour.getTime(), hour(real.getTime()));
  assert.equal(series.at(-1)!.participants, 3, "a report 60 hours old still counts, as on the 72-hour board");
  assert.equal(series.length, Math.round((hour(real.getTime()) - series[0]!.hour.getTime()) / 3600000) + 1, "one point for every hour");

  const [identity] = await sql`SELECT public_id::text AS id FROM stories WHERE id=${f.storyId}`;
  const entry = (await loadHot()).entries.find((e) => e.story.publicId === identity!.id)!;
  assert.equal(entry.spark.length, 25);
  assert.ok(
    entry.spark.every((v) => v !== null && v > 0),
    "the board's line covers the whole day, including the hour 24 hours before",
  );
  assert.equal(entry.spark.at(-1), series.at(-1)!.heat, "the board's line ends at the story page's value for the same hour");

  const gap = new Date(hour(real.getTime()) - 2 * 3600000);
  await sql`INSERT INTO story_heat_hourly(story_id,hour,heat,participants,complete) VALUES(${f.storyId},${gap},1,1,false)`;
  const gapped = await publicHeatSeries(f.storyId, real);
  assert.equal(gapped.length, series.length - 1);
  assert.ok(!gapped.some((point) => point.hour.getTime() === gap.getTime()), "an incomplete hour is left out, not drawn");
});

test("an hour is marked while a participant's source is behind, and the mark goes once that source has caught up", async () => {
  const { snapshotHeat } = await import("@amp/backend/events/hot");
  const f = await fixture(),
    healthy = await fixture();
  const marks = (storyId: number) => sql`SELECT hour,complete FROM story_heat_hourly WHERE story_id=${storyId} ORDER BY hour`;
  const [late] = await sql`SELECT source_id FROM articles WHERE id=${f.ids[0]!.articleId}`;
  const fetched = (at: Date) => sql`UPDATE sources SET last_ok_at=${at} WHERE id=${late!.source_id}`;
  const later = (hours: number) => new Date(now.getTime() + hours * 3600000);

  await fetched(later(-3));
  await snapshotHeat(now);
  await snapshotHeat(now);
  assert.deepEqual([...(await marks(f.storyId))], [{ hour: now, complete: false }]);
  assert.equal((await marks(healthy.storyId)).length, 0, "a story whose sources all answer gets no mark");

  await fetched(now);
  await snapshotHeat(now);
  assert.deepEqual([...(await marks(f.storyId))], [{ hour: now, complete: true }], "a second look in the same hour lifts the mark");

  await fetched(later(-3));
  await snapshotHeat(now);
  await snapshotHeat(later(2));
  assert.deepEqual(
    (await marks(f.storyId)).map((row) => row.complete),
    [false, false],
    "no fetch after the first hour: it stays marked",
  );
  await sql`UPDATE sources SET last_ok_at=${later(1)} WHERE id IN (SELECT source_id FROM story_signals WHERE story_id=${f.storyId})`;
  await snapshotHeat(later(2));
  assert.deepEqual(
    (await marks(f.storyId)).map((row) => row.complete),
    [true, true],
    "fetches after the first hour complete it, and one an hour ago is recent enough for the present",
  );
});

// TASK-0932: a date-only report is stored at its day's first moment (00:00 Beijing). For heat it counts from when it was
// first seen, within that day; the public board re-checks the same clock, so the ranking stays shown. The case sits on the
// window's edge: stored 73 hours back, first seen 71 hours back, it is in the 72-hour window on both sides.
test("a date-only report counts for heat from when it was first seen, and the public board agrees, even across the window's edge", async () => {
  const { loadHot } = await import("@amp/backend/publication/stories");
  const real = new Date();
  const f = await fixture(real);
  const stored = new Date(real.getTime() - 73 * 3600000),
    seen = new Date(stored.getTime() + 2 * 3600000),
    day = stored.toISOString().slice(0, 10);
  const time = normalizeSourceTime(
    {
      meaning: "published",
      raw: day,
      local_date: day,
      local_time: null,
      timezone: null,
      utc: null,
      precision: "date",
      basis: "合成原文日期",
      condition_text: null,
    },
    { instantBasis: null, timezoneEvidence: null },
  );
  const dated = f.ids[0]!.articleId;
  await sql`UPDATE story_signals SET observed_at=${stored} WHERE article_id=${dated}`;
  await sql`UPDATE publications SET source_time=${sql.json(time as never)},discovered_at=${seen} WHERE article_id=${dated}`;
  await computeHotRanking(real);
  const [identity] = await sql`SELECT public_id::text AS id FROM stories WHERE id=${f.storyId}`;
  const entry = (await loadHot()).entries.find((e) => e.story.publicId === identity!.id);
  assert.ok(entry, "the public board's check uses the same clock as the ranking, so the entry is shown");
  assert.equal(entry!.participantCount, 2, "the date-only report still counts: it was first seen 71 hours back");
  const expected = Math.round((0.5 ** (71 / 24) + 0.5 ** (1 / 24)) * 100) / 10;
  assert.equal(entry!.heat, expected, "it counts from when it was first seen, not from its day's first moment");
});
test("publication pause stops a new ranking and resuming allows the same evidence to be processed", async () => {
  const { changeSystemLaneControl, RuntimeControlPaused } = await import("../packages/backend/src/operations/lane-controls.ts");
  const control = { lane: "news" as const, switches: ["publication" as const], reason: "Synthetic publication hold", actor: "synthetic" };
  const [before] = await sql`SELECT count(*)::int AS n FROM hot_rankings`;
  await changeSystemLaneControl({ ...control, action: "pause", expected: { publication: 0 }, expiresAt: new Date(Date.now() + 3600000).toISOString() });
  await assert.rejects(computeHotRanking(now), RuntimeControlPaused);
  assert.equal((await sql`SELECT count(*)::int AS n FROM hot_rankings`)[0]!.n, before!.n);
  await changeSystemLaneControl({ ...control, action: "resume", expected: { publication: 1 } });
  assert.ok((await computeHotRanking(now)).id);
});

test("a weekend ranking's evidence hash covers its whole 72-hour window, so withdrawing a 60-hour-old report invalidates it (TASK-0599)", async () => {
  const { publicParticipation, participationHash } = await import("../packages/backend/src/events/participation-read.ts");
  const { rankingWindowHours } = await import("../packages/backend/src/events/hot-read.ts");
  const f = await fixture();
  const old = await addReport(f.storyId, f.factId, 60);
  // 2026-10-18 01:00 UTC is Sunday 09:00 in Beijing: the window is 72 hours.
  const weekend = new Date("2026-10-18T01:00:00Z");
  const offset = weekend.getTime() - now.getTime();
  await sql`UPDATE story_signals SET observed_at=observed_at + ${`${offset} milliseconds`}::interval WHERE story_id=${f.storyId}`;
  const result = await computeHotRanking(weekend);
  const [row] = await sql<{ entries: Array<{ storyId: number; evidenceHash: string; participantCount: number }>; evidence: Record<string, unknown> }[]>`
    SELECT entries, evidence FROM hot_rankings WHERE id=${result.id}`;
  const entry = row!.entries.find((value) => value.storyId === f.storyId)!;
  assert.equal(entry.participantCount, 3, "the 60-hour-old report counts on a weekend");
  const windowHours = rankingWindowHours(row!.evidence);
  assert.equal(windowHours, 72);
  const hashAt = async () => participationHash(await publicParticipation([f.storyId], weekend, new Date(weekend.getTime() - windowHours * 3600000)));
  assert.equal(await hashAt(), entry.evidenceHash, "read and write use the same window");
  await sql`UPDATE publications SET visibility='withdrawn',revision=revision+1 WHERE article_id=${old}`;
  assert.notEqual(await hashAt(), entry.evidenceHash, "the withdrawal inside 48–72 hours changes the hash");
  assert.equal(rankingWindowHours(null), 48, "rankings stored before TASK-0599 keep 48 hours");
});

// TASK-0765: a story with a single public report gets no digest. On the board and on its page it shows that report's
// own summary, read with the report's current public state, and loses it the moment the report is withdrawn.
test("a single-report story without a digest shows its report's summary on the board and page, and not after withdrawal", async () => {
  const { loadHot, loadStoryDetail } = await import("@amp/backend/publication/stories");
  const { composeStoryDigest } = await import("@amp/backend/events/digest");
  const real = new Date();
  const f = await fixture(real, 1),
    report = f.ids[0]!.articleId,
    text = `合成单篇导读 ${randomUUID()}`;
  await sql`UPDATE publications SET summary=${text} WHERE article_id=${report}`;
  // A discussion signal is the second participant: the story qualifies for the board with one public report.
  const source = randomUUID(),
    at = new Date(real.getTime() - 3600000);
  await sql`INSERT INTO sources(id,name,kind,participation_mode,last_ok_at,created_at) VALUES(${source},'合成讨论来源','rss','hot_signal',${real},'2020-01-01')`;
  const { articleId: signal } = await upsertMaterial({
    sourceId: source,
    url: `https://example.invalid/${source}`,
    title: "合成讨论线索",
    bodyText: "合成讨论线索的原文。",
    language: "zh",
    publishedAt: at,
    discoveredAt: at,
    via: "fetch",
  });
  await confirmGroupingFixture(signal);
  await sql`INSERT INTO story_signals(story_id,article_id,participant_key,source_id,kind,observed_at) VALUES(${f.storyId},${signal},${`source:${source}`},${source},'signal',${at})`;
  assert.deepEqual(await composeStoryDigest(f.storyId), { updated: false }, "one report: no digest and no model request");
  await computeHotRanking(real);
  const [identity] = await sql`SELECT public_id::text AS id, digest, summary FROM stories WHERE id=${f.storyId}`;
  assert.equal(identity!.digest, null);
  assert.equal(identity!.summary, null);
  const entry = (await loadHot()).entries.find((e) => e.story.publicId === identity!.id);
  assert.ok(entry, "the story is on the board");
  assert.equal(entry.summary, text);
  assert.equal((await loadStoryDetail(f.storyId, real))!.excerpt?.text, text);
  await sql`UPDATE publications SET visibility='withdrawn',operator_withdrawn=true,revision=revision+1 WHERE article_id=${report}`;
  assert.ok(!JSON.stringify(await loadHot()).includes(text), "a withdrawn report's summary leaves the board at once");
  assert.ok(!JSON.stringify(await loadStoryDetail(f.storyId, real)).includes(text), "and the page");
});
