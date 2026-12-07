// The weekly accuracy sample (TASK-0787, scripts/accuracy-sample.ts): which articles and events each error kind draws
// from, the system's own answer on each case, stratum sizes, a draw that is fixed per week and fair per stratum, and
// nothing written.
import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import {
  type ArticleRow,
  allocate,
  countedEvents,
  drawSample,
  E4_EVENTS,
  eventUnits,
  isoWeek,
  publishWeek,
  readUnits,
  type Unit,
  weekStart,
} from "../scripts/accuracy-sample.ts";

after(closeDb);

const now = new Date("2026-12-07T16:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

async function article(id: string, at: Date) {
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,body_text,raw)
    VALUES(${id},'as-src',${`k-${id}`},${`https://example.invalid/${id}`},${`原题-${id}`},${at},${at},'正文','{}'::jsonb)`;
}
async function verdict(id: string, label: string, at: Date) {
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,selected,output,created_at)
    VALUES(${id},1,'model',${label === "BLOCK" ? "block" : "pass"},false,${sql.json({ prefilter: { label, reason: `理由-${id}` } })},${at})`;
}
async function published(
  id: string,
  at: Date,
  opts: { score: number | null; featured?: boolean; story?: number | null; eligible?: boolean; shown?: Date | null; picked?: Date },
) {
  const featured = opts.featured ?? false;
  const shown = opts.shown === undefined ? at : opts.shown;
  // A pick taken back keeps its first release time: pass `picked` without `featured`.
  const picked = featured ? (opts.picked ?? at) : (opts.picked ?? null);
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,selection_candidate,score,
      visible_after,story_id,search_text,first_public_at,first_publication_observed,first_selected_at)
    VALUES(${id},${`标题-${id}`},'as-src','news',${`https://example.invalid/${id}`},${at},${at},${at},'public',${opts.eligible ?? true},${featured},${featured},${opts.score},
      ${picked ?? hoursAgo(200)},${opts.story ?? null},'',${shown},${shown !== null},${picked})`;
}

test("each kind draws from its own population, with the system's answer and stratum sizes, writing nothing", async () => {
  await sql`INSERT INTO sources(id,name,kind) VALUES('as-src','合成有色网 · 资讯','rss')`;
  const [{ id: story } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成铜矿扩建') RETURNING id`;
  // E1: blocked in the window; one passed, one blocked before the window, one blocked and later passed.
  for (const id of ["b1", "b2", "p1", "old", "flip"]) await article(id, hoursAgo(30));
  await verdict("b1", "BLOCK", hoursAgo(20));
  await verdict("b2", "BLOCK", hoursAgo(21));
  await verdict("p1", "PASS", hoursAgo(22));
  await verdict("old", "BLOCK", hoursAgo(24 * 9));
  await verdict("flip", "BLOCK", hoursAgo(25));
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,selected,output,created_at)
    VALUES('flip',2,'model','pass',false,${sql.json({ prefilter: { label: "PASS" } })},${hoursAgo(2)})`;
  // 全部 and events: a featured story of two articles, an unfeatured story scored 60, an unfeatured lone article scored
  // 50, one scored 30, one below the browse floor, one outside the window, one not eligible.
  const rows: [string, number | null, boolean, number | null, Date, boolean][] = [
    ["s1a", 70, true, story, hoursAgo(10), true],
    ["s1b", 58, false, story, hoursAgo(11), true],
    ["lone50", 50, false, null, hoursAgo(12), true],
    ["lone30", 30, false, null, hoursAgo(13), true],
    ["floor", 10, false, null, hoursAgo(14), true],
    ["late", 80, false, null, hoursAgo(24 * 10), true],
    ["hidden", 90, false, null, hoursAgo(15), false],
  ];
  for (const [id, score, featured, s, at, eligible] of rows) {
    await article(id, at);
    await published(id, at, { score, featured, story: s, eligible });
  }
  const [{ id: other } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成锂矿停产') RETURNING id`;
  await article("s2a", hoursAgo(16));
  await published("s2a", hoursAgo(16), { score: 60, story: other });

  // An event featured before the window with an unpicked follow-up inside it: neither a pick this week nor a miss.
  const [{ id: earlier } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成镍矿协议') RETURNING id`;
  await article("e-old", hoursAgo(24 * 12));
  await published("e-old", hoursAgo(24 * 12), { score: 75, featured: true, story: earlier });
  await article("e-new", hoursAgo(17));
  await published("e-new", hoursAgo(17), { score: 52, story: earlier });

  // Across the week line: archived before the window but first picked inside it (a pick of this week); shown only after
  // the window ends (no part of it); and an old row with no observed first public time (counted, never sampled).
  await article("cross-pick", hoursAgo(24 * 8));
  await published("cross-pick", hoursAgo(24 * 8), { score: 66, featured: true, shown: hoursAgo(24 * 8), picked: hoursAgo(3) });
  await article("shown-late", hoursAgo(5));
  await published("shown-late", hoursAgo(5), { score: 70, shown: new Date(now.getTime() + 3_600_000) });
  await article("unseen-time", hoursAgo(6));
  await published("unseen-time", hoursAgo(6), { score: 49, shown: null });

  const before = await sql`SELECT (SELECT count(*) FROM analyses)::int AS a, (SELECT count(*) FROM publications)::int AS p`;
  const units = await readUnits(sql, hoursAgo(24 * 7), now);
  assert.deepEqual(await sql`SELECT (SELECT count(*) FROM analyses)::int AS a, (SELECT count(*) FROM publications)::int AS p`, before);

  const ids = (us: Unit[]) => us.map((u) => u.id).sort();
  assert.deepEqual(ids(units.E1), ["b1", "b2"]);
  assert.ok(units.E1.every((u) => u.system_answer === false && u.system_reason?.startsWith("理由-")));
  assert.deepEqual(ids(units.E2), ["e-new", "lone30", "lone50", "s1a", "s1b", "s2a"], "全部 as readers see it: no floor-capped, late or ineligible article");
  assert.ok(units.E2.every((u) => u.system_answer === true));
  assert.deepEqual(ids(units.E3), ["article-cross-pick", `story-${story}`]);
  assert.equal(units.unobserved, 1);
  assert.deepEqual(
    units.E3.find((u) => u.id === `story-${story}`)!.articles.map((a) => a.article_id),
    ["s1a", "s1b"],
    "the event's strongest report first",
  );
  assert.ok(units.E3.every((u) => u.system_answer === true));
  assert.deepEqual(ids(units.E4), ["article-lone50", `story-${other}`]);
  assert.deepEqual(Object.fromEntries(units.E4.map((u) => [u.id, u.stratum])), { "article-lone50": "score-45-55", [`story-${other}`]: "score-55-up" });
  assert.ok(units.E4.every((u) => u.system_answer === false));
});

// A sample is drawn right after its week ends from the database as it is then, so these tests change the rows between
// the two runs the way the week in between would have.
async function pick(id: string, at: Date) {
  await sql`UPDATE publications SET selected = true, selection_candidate = true, visible_after = ${at},
    first_selected_at = coalesce(first_selected_at, ${at}) WHERE article_id = ${id}`;
}
async function takeBack(id: string, opts: { ineligible?: boolean } = {}) {
  await sql`UPDATE publications SET selected = false, selection_candidate = false, eligible = eligible AND NOT ${opts.ineligible ?? false}
    WHERE article_id = ${id}`;
}

test("adjacent weeks: an event counts once, and a report picked the next week was plain 全部 at the first week's end", async () => {
  const w1 = new Date("2026-11-02T16:00:00Z");
  const w2 = new Date("2026-11-09T16:00:00Z");
  const w3 = new Date("2026-11-16T16:00:00Z");
  const day = (from: Date, d: number) => new Date(from.getTime() + d * 86_400_000);
  const ids = (us: Unit[]) => us.map((u) => u.id).sort();
  const [{ id: x } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成铁矿罢工') RETURNING id`;
  // Week 1: one report of story x, and an ordinary report u.
  await article("x1", day(w1, 2));
  await published("x1", day(w1, 2), { score: 50, story: x });
  await article("u", day(w1, 3));
  await published("u", day(w1, 3), { score: 58 });
  const first = await readUnits(sql, w1, w2);
  assert.deepEqual(ids(first.E2), ["u", "x1"]);
  assert.deepEqual(ids(first.E4), ["article-u", `story-${x}`]);
  assert.equal(first.E4.find((u) => u.id === `story-${x}`)!.articles.length, 1, "only what readers had seen by then");
  assert.deepEqual(ids(first.E3), []);

  // Week 2: a follow-up of story x, and u picked.
  await article("x2", day(w2, 2));
  await published("x2", day(w2, 2), { score: 60, story: x });
  await pick("u", day(w2, 1));
  const second = await readUnits(sql, w2, w3);
  assert.deepEqual(ids(second.E2), ["x2"]);
  assert.deepEqual(ids(second.E3), ["article-u"]);
  assert.deepEqual(ids(second.E4), [], "story x was counted in week 1, its first week");
});

test("week edges: first browsable report, picks taken back, and a pick released exactly at the week's end", async () => {
  const w1 = new Date("2026-10-04T16:00:00Z");
  const w2 = new Date("2026-10-11T16:00:00Z");
  const w3 = new Date("2026-10-18T16:00:00Z");
  const day = (from: Date, d: number) => new Date(from.getTime() + d * 86_400_000);
  const ids = (us: Unit[]) => us.map((u) => u.id).sort();
  const story = async (title: string) =>
    (await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},${title}) RETURNING id`)[0]!.id;
  const low = await story("合成锌矿低分");
  const gone = await story("合成钴矿出口");
  const again = await story("合成锡矿复产");
  // Week 1. low: only a report under the browse floor, which readers browsing 全部 never see. gone and again: picked.
  // edge: an ordinary report.
  await article("lo1", day(w1, 1));
  await published("lo1", day(w1, 1), { score: 10, story: low });
  await article("gn1", day(w1, 2));
  await published("gn1", day(w1, 2), { score: 70, featured: true, story: gone });
  await article("ag1", day(w1, 2));
  await published("ag1", day(w1, 2), { score: 68, featured: true, story: again });
  await article("edge", day(w1, 3));
  await published("edge", day(w1, 3), { score: 56 });
  const first = await readUnits(sql, w1, w2);
  assert.deepEqual(ids(first.E2), ["ag1", "edge", "gn1"], "the report under the floor is not in 全部");
  assert.deepEqual(ids(first.E3), [`story-${again}`, `story-${gone}`].sort());
  assert.deepEqual(ids(first.E4), ["article-edge"]);

  // Week 2. low: a report scored 51. gone: its pick taken back and no longer eligible, then an ordinary follow-up
  // scored 50. again: its pick taken back, another report picked. edge: picked exactly at the line between the weeks.
  // wd: scored 10, picked and taken back within the week.
  await article("lo2", day(w2, 1));
  await published("lo2", day(w2, 1), { score: 51, story: low });
  await takeBack("gn1", { ineligible: true });
  await article("gn2", day(w2, 2));
  await published("gn2", day(w2, 2), { score: 50, story: gone });
  await takeBack("ag1");
  await article("ag2", day(w2, 2));
  await published("ag2", day(w2, 2), { score: 72, featured: true, story: again });
  await pick("edge", w2);
  await article("wd", day(w2, 3));
  await published("wd", day(w2, 3), { score: 10, featured: true, picked: day(w2, 3) });
  await takeBack("wd");
  const second = await readUnits(sql, w2, w3);
  assert.deepEqual(ids(second.E2), ["ag2", "gn2", "lo2"], "a pick taken back under the floor leaves 全部, as it does for readers");
  assert.deepEqual(ids(second.E3), ["article-edge"], "events picked in week 1 are not picked twice, nor do they become misses");
  assert.deepEqual(ids(second.E4), [`story-${low}`], "first browsable in week 2, so it counts there");
  assert.deepEqual(
    second.E4[0]!.articles.map((a) => a.article_id),
    ["lo2"],
    "the judges see what readers can browse",
  );
});

test("readers' view at the run, and a candidate miss counted in one week even after its report is withdrawn", async () => {
  const w1 = new Date("2026-09-06T16:00:00Z");
  const w2 = new Date("2026-09-13T16:00:00Z");
  const w3 = new Date("2026-09-20T16:00:00Z");
  const day = (from: Date, d: number) => new Date(from.getTime() + d * 86_400_000);
  const minutes = (from: Date, m: number) => new Date(from.getTime() + m * 60_000);
  const ids = (us: Unit[]) => us.map((u) => u.id).sort();
  const [{ id: m } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成钼矿并购') RETURNING id`;
  // Week 1: a report of story m scored 61; an ordinary report shown on Sunday and picked a minute after the week ends.
  await article("m1", day(w1, 2));
  await published("m1", day(w1, 2), { score: 61, story: m });
  await article("sun", day(w1, 6));
  await published("sun", day(w1, 6), { score: 60 });
  await pick("sun", minutes(w2, 1));
  const first = await readUnits(sql, w1, w2, minutes(w2, 15));
  assert.deepEqual(ids(first.E2), ["m1", "sun"], "readers see the pick at the run, as they saw the report before it");
  assert.deepEqual(ids(first.E4), ["article-sun", `story-${m}`]);

  // Week 2: m1 withdrawn, and an ordinary follow-up of story m scored 65.
  await takeBack("m1", { ineligible: true });
  await article("m2", day(w2, 2));
  await published("m2", day(w2, 2), { score: 65, story: m });
  const second = await readUnits(sql, w2, w3, minutes(w3, 15));
  assert.deepEqual(ids(second.E2), ["m2"]);
  assert.deepEqual(ids(second.E3), ["article-sun"]);
  assert.deepEqual(ids(second.E4), [], "story m was a candidate miss in week 1, and its withdrawn report still says so");
});

test("a revised score does not make an event a candidate miss again: earlier weeks' E4 events are read back", async () => {
  const w1 = new Date("2026-08-30T16:00:00Z");
  const w2 = new Date("2026-09-06T16:00:00Z");
  const w3 = new Date("2026-09-13T16:00:00Z");
  const day = (from: Date, d: number) => new Date(from.getTime() + d * 86_400_000);
  const ids = (us: Unit[]) => us.map((u) => u.id).sort();
  const [{ id: r } = { id: 0 }] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},'合成铀矿许可') RETURNING id`;
  await article("r1", day(w1, 2));
  await published("r1", day(w1, 2), { score: 61, story: r });
  const first = await readUnits(sql, w1, w2);
  assert.deepEqual(ids(first.E4), [`story-${r}`]);

  // Week 2: the first report rescored to 30 (still public), and a follow-up scored 65.
  await sql`UPDATE publications SET score = 30 WHERE article_id = 'r1'`;
  await article("r2", day(w2, 2));
  await published("r2", day(w2, 2), { score: 65, story: r });
  assert.deepEqual(ids((await readUnits(sql, w2, w3)).E4), [`story-${r}`], "from scores alone, the event moves to week 2");

  const root = mkdtempSync(path.join(tmpdir(), "accuracy-counted-"));
  publishWeek(path.join(root, "samples", isoWeek(new Date(w2.getTime() - 1))), {
    [E4_EVENTS]: ids(first.E4)
      .map((id) => `${id}\n`)
      .join(""),
  });
  const counted = countedEvents(root, isoWeek(new Date(w3.getTime() - 1)));
  assert.deepEqual(counted, { events: new Set([`story-${r}`]), weeks: 1 });
  assert.deepEqual(ids((await readUnits(sql, w2, w3, w3, counted.events)).E4), [], "week 1 already counted it");
  assert.deepEqual(countedEvents(root, isoWeek(new Date(w2.getTime() - 1))).weeks, 0, "a week never reads its own or later weeks");
  mkdirSync(path.join(root, "samples", "2026W30"));
  assert.throws(() => countedEvents(root, isoWeek(new Date(w3.getTime() - 1))), /has no E4-events\.txt/, "a drawn week without its list stops the run");
});

test("the draw is fixed per week, independent of row order, proportional by stratum and never empties a stratum", () => {
  const unit = (id: string, stratum: string): Unit => ({ id, stratum, system_answer: false, system_reason: null, articles: [] });
  const units = [...Array.from({ length: 900 }, (_, i) => unit(`a${i}`, "big")), ...Array.from({ length: 10 }, (_, i) => unit(`s${i}`, "small"))];
  const one = drawSample("E1", units, 80, "2026W50");
  const again = drawSample("E1", [...units].reverse(), 80, "2026W50");
  assert.deepEqual(
    again.cases.map((c) => c.id),
    one.cases.map((c) => c.id),
  );
  assert.deepEqual(one.strata, [
    { name: "big", population: 900, drawn: 79 },
    { name: "small", population: 10, drawn: 1 },
  ]);
  assert.equal(one.cases[0]!.case, "E1-2026W50-0001");
  assert.ok(one.cases.every((c) => c.population === (c.stratum === "big" ? 900 : 10)));
  const nextWeek = drawSample("E1", units, 80, "2026W51");
  assert.notDeepEqual(
    nextWeek.cases.map((c) => c.id),
    one.cases.map((c) => c.id),
  );
  // A stratum smaller than its share is taken whole.
  assert.equal(drawSample("E1", units.slice(0, 5), 80, "2026W50").cases.length, 5);
});

test("the cases asked for are shared out exactly, every stratum with units getting at least one", () => {
  assert.deepEqual(allocate([999, 1], 80), [79, 1]);
  assert.deepEqual(allocate([5, 5], 3), [2, 1]);
  assert.deepEqual(allocate([10, 0, 10], 4), [2, 0, 2]);
  // Fewer cases than strata: one each. More cases than units: all of them.
  assert.deepEqual(allocate([7, 7, 7], 2), [1, 1, 1]);
  assert.deepEqual(allocate([2, 3], 80), [2, 3]);
  for (const [sizes, cases] of [
    [[900, 10], 80],
    [[333, 333, 334], 80],
    [[1, 1, 998], 80],
  ] as const)
    assert.equal(
      allocate(sizes, cases).reduce((a, b) => a + b, 0),
      cases,
    );
});

test("an event's articles and reason do not depend on the order rows come in", () => {
  const row = (id: string, score: number | null, reason: string): ArticleRow & { event: string } => ({
    id,
    stratum: "",
    reason,
    source: "源",
    title: id,
    excerpt: null,
    url: `https://example.invalid/${id}`,
    score: score === null ? null : String(score),
    event: "story-1",
  });
  const rows = [row("low", 40, "低分理由"), row("top", 80, "代表稿理由"), row("none", null, "无分理由"), row("tie", 80, "并列理由")];
  const forward = eventUnits(rows, true, () => "featured")[0]!;
  const backward = eventUnits([...rows].reverse(), true, () => "featured")[0]!;
  assert.deepEqual(backward, forward);
  assert.deepEqual(
    forward.articles.map((a) => a.article_id),
    ["tie", "top", "low", "none"],
  );
  assert.equal(forward.system_reason, "并列理由", "the reason of the first report shown");
});

test("weeks are ISO weeks, and the default window ends at Monday 00:00 Beijing", () => {
  assert.equal(weekStart(new Date("2026-12-09T03:00:00Z")).toISOString(), "2026-12-06T16:00:00.000Z");
  assert.equal(weekStart(new Date("2026-12-06T16:00:00Z")).toISOString(), "2026-12-06T16:00:00.000Z");
  assert.equal(weekStart(new Date("2026-12-06T15:59:59Z")).toISOString(), "2026-11-29T16:00:00.000Z");
  assert.equal(isoWeek(new Date(weekStart(new Date("2026-12-09T03:00:00Z")).getTime() - 1)), "2026W49");
  assert.equal(isoWeek(new Date("2026-12-07T15:59:59Z")), "2026W50");
  assert.equal(isoWeek(new Date("2026-12-06T12:00:00Z")), "2026W49");
  assert.equal(isoWeek(new Date("2027-01-01T00:00:00Z")), "2026W53");
});

test("a week is published whole or not at all, once", () => {
  const root = mkdtempSync(path.join(tmpdir(), "accuracy-sample-"));
  const dir = path.join(root, "samples", "2026W49");
  const files = { "E1.jsonl": "a\n", "E2.jsonl": "b\n", "E3.jsonl": "", "E4.jsonl": "d\n" };
  // A run stopped half way left a partial directory beside the week: it does not block the next run.
  mkdirSync(path.join(root, "samples"), { recursive: true });
  const stale = mkdtempSync(`${dir}.partial-`);
  writeFileSync(path.join(stale, "E1.jsonl"), "old\n");
  publishWeek(dir, files);
  assert.deepEqual(readdirSync(dir).sort(), ["E1.jsonl", "E2.jsonl", "E3.jsonl", "E4.jsonl"]);
  assert.equal(readFileSync(path.join(dir, "E2.jsonl"), "utf8"), "b\n");
  // A whole week is never replaced, and the refused run leaves nothing behind.
  assert.throws(() => publishWeek(dir, { ...files, "E1.jsonl": "other\n" }), /drawn once/);
  assert.equal(readFileSync(path.join(dir, "E1.jsonl"), "utf8"), "a\n");
  assert.deepEqual(
    readdirSync(path.join(root, "samples")).filter((n) => n.includes(".partial-") && n !== path.basename(stale)),
    [],
  );
  // A run that lost the race (the week appeared after its check) is refused by the rename itself: renaming a directory
  // onto one that holds files fails, so the first whole week stays.
  const raced = path.join(root, "samples", "2026W50");
  mkdirSync(raced);
  writeFileSync(path.join(raced, "E1.jsonl"), "first\n");
  const late = mkdtempSync(`${raced}.partial-`);
  writeFileSync(path.join(late, "E1.jsonl"), "second\n");
  assert.throws(() => renameSync(late, raced), { code: "ENOTEMPTY" });
  assert.equal(readFileSync(path.join(raced, "E1.jsonl"), "utf8"), "first\n");
  assert.throws(() => publishWeek(raced, files), /drawn once/);
});
