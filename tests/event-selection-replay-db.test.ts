// The event-level 精选 replay (TASK-0788, scripts/event-selection-replay.ts) on a seeded database: which events it
// reads and how it groups them, what the system picked, the labels it takes from the private evaluation repository,
// the tallies per rule, and that nothing is written and the public summary carries no title.
import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { EVENT_RULE_START } from "../packages/backend/src/pipeline/selection/event-score.ts";
import {
  CONTROLS,
  caseLines,
  drawCases,
  drawnEvents,
  type Label,
  labelHolds,
  type ReplayEvent,
  readEvents,
  readLabels,
  renderReport,
  replay,
  summaryLines,
  tally,
} from "../scripts/event-selection-replay.ts";

after(closeDb);

const now = new Date("2026-12-04T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

async function report(id: string, sourceId: string, at: Date, opts: { score: number | null; story?: number | null; picked?: Date | null; observed?: boolean }) {
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,body_text,raw)
    VALUES(${id},${sourceId},${`k-${id}`},${`https://example.invalid/${id}`},${`原题-${id}`},${at},${at},'正文','{}'::jsonb)`;
  const picked = opts.picked ?? null;
  const observed = opts.observed ?? true;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,selection_candidate,score,
      visible_after,story_id,search_text,first_public_at,first_publication_observed,first_selected_at)
    VALUES(${id},${`标题-${id}`},${sourceId},'news',${`https://example.invalid/${id}`},${at},${at},${at},'public',true,${picked !== null},${picked !== null},${opts.score},
      ${picked ?? at},${opts.story ?? null},'',${observed ? at : null},${observed},${picked})`;
}
const story = async (title: string) => (await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${randomUUID()},${title}) RETURNING id`)[0]!.id;

test("events in the window with all their reports, what the system picked, and nothing written", async () => {
  for (const [id, name] of [
    ["ev-a", "合成媒体甲"],
    ["ev-b", "合成媒体乙"],
    ["ev-c", "合成媒体丙"],
  ])
    await sql`INSERT INTO sources(id,name,kind) VALUES(${id},${name},'rss')`;
  // Two feeds of one organisation: one participant, so they count once for coverage.
  for (const [id, name] of [
    ["ev-d", "合成集团中文"],
    ["ev-e", "合成集团英文"],
  ])
    await sql`INSERT INTO sources(id,name,kind,owner_entity_id) VALUES(${id},${name},'rss','synthetic-group')`;
  // Three media reports just short of their line, never picked: the rule picks the event.
  const lithium = await story("合成锂期货上市");
  await report("li1", "ev-a", hoursAgo(30), { score: 57.3, story: lithium });
  await report("li2", "ev-b", hoursAgo(27), { score: 63, story: lithium });
  await report("li3", "ev-c", hoursAgo(10), { score: 64, story: lithium });
  // Picked by the system, scored 70: both agree.
  await report("pk", "ev-a", hoursAgo(20), { score: 70, picked: hoursAgo(19) });
  // Picked by the system at 59 (under an earlier line): the rule leaves it out.
  await report("lo", "ev-b", hoursAgo(15), { score: 59, picked: hoursAgo(14) });
  // A story begun before the window, with a follow-up inside it: not an event of this window.
  const old = await story("合成旧事件");
  await report("old1", "ev-a", hoursAgo(24 * 20), { score: 80, story: old });
  await report("old2", "ev-b", hoursAgo(5), { score: 75, story: old });
  // Unscored only: nothing to decide. A report never observed: the event is counted, not replayed.
  await report("un", "ev-c", hoursAgo(8), { score: null });
  const legacy = await story("合成旧稿事件");
  await report("lg1", "ev-a", hoursAgo(9), { score: 60, story: legacy, observed: false });
  await report("lg2", "ev-b", hoursAgo(9), { score: 66, story: legacy });

  // Withdrawn reports: one high-scored report of an event no longer public, and a whole event left with only a report
  // that lost its eligibility. Neither scores; the first still dates its event.
  const pulled = await story("合成下架事件");
  await report("pl1", "ev-a", hoursAgo(12), { score: 90, story: pulled });
  await report("pl2", "ev-b", hoursAgo(11), { score: 50, story: pulled });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = 'pl1'`;
  await report("gone", "ev-c", hoursAgo(13), { score: 88 });
  await sql`UPDATE publications SET eligible = false WHERE article_id = 'gone'`;
  // A pick withdrawn since, with an unscored report still up: the system picked the event, the rule has nothing to score.
  const withdrawnPick = await story("合成撤下的精选");
  await report("wp1", "ev-a", hoursAgo(16), { score: 70, story: withdrawnPick, picked: hoursAgo(15) });
  await report("wp2", "ev-b", hoursAgo(14), { score: null, story: withdrawnPick });
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE article_id = 'wp1'`;
  // Three feeds, two organisations: no coverage bonus, so 61.5 stays under the line of 62.
  const owned = await story("合成同集团多入口");
  await report("ow1", "ev-a", hoursAgo(7), { score: 60, story: owned });
  await report("ow2", "ev-d", hoursAgo(6), { score: 61, story: owned });
  await report("ow3", "ev-e", hoursAgo(5), { score: 61.5, story: owned });
  const before = await sql`SELECT count(*)::int AS n FROM publications`;
  const { events, unobserved } = await readEvents(sql, hoursAgo(24 * 14), now);
  assert.deepEqual(await sql`SELECT count(*)::int AS n FROM publications`, before);
  assert.deepEqual(
    events.map((e) => [e.id, e.current, e.reports.map((r) => r.articleId)]),
    (
      [
        ["article-lo", true, ["lo"]],
        ["article-pk", true, ["pk"]],
        [`story-${lithium}`, false, ["li3", "li2", "li1"]],
        [`story-${owned}`, false, ["ow3", "ow2", "ow1"]],
        [`story-${pulled}`, false, ["pl2"]],
        [`story-${withdrawnPick}`, true, ["wp2"]],
      ] as [string, boolean, string[]][]
    ).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
  assert.equal(unobserved, 1);

  assert.deepEqual(
    events.find((e) => e.id === "article-pk")!.reports.map((r) => [r.title, r.url]),
    [["标题-pk", "https://example.invalid/pk"]],
    "the judges' material: the title and the link",
  );
  const ow = events.find((e) => e.id === `story-${owned}`)!;
  assert.deepEqual(
    ow.reports.map((r) => r.participant),
    ["owner:synthetic-group", "owner:synthetic-group", "source:ev-a"],
  );

  // Labels as given: the pulled event was judged with a report since withdrawn, so its label no longer speaks for it.
  const label = (answer: boolean, articles: string[]): Label => ({ answer, windowEnd: now, articles });
  const labels = new Map([
    [`story-${lithium}`, label(true, ["li1", "li2", "li3"])],
    ["article-lo", label(false, ["lo"])],
    [`story-${withdrawnPick}`, label(true, ["wp2"])],
    [`story-${pulled}`, label(false, ["pl1", "pl2"])],
  ]);
  const r = replay(events, labels, EVENT_RULE_START, { generatedAt: now.toISOString(), windowDays: 14, unobserved });
  assert.equal(r.labels, 3);
  assert.equal(r.labelsChanged, 1);
  assert.deepEqual(r.system, { selected: 3, both: 3, ruleOnly: 0, systemOnly: 0, labelled: 3, falseSelect: 1, miss: 1 });
  const focus = r.grid.find((g) => g.aggregate === "best" && g.threshold === 62 && g.bonus === 2)!;
  assert.deepEqual(
    { ...focus },
    { aggregate: "best", threshold: 62, bonus: 2, selected: 2, both: 1, ruleOnly: 1, systemOnly: 2, labelled: 3, falseSelect: 0, miss: 1 },
  );
  assert.deepEqual(
    r.flips.map((f) => [f.id, f.current, f.rule, f.label]),
    [
      [`story-${lithium}`, false, true, true],
      ["article-lo", true, false, false],
      [`story-${withdrawnPick}`, true, false, true],
    ],
  );
  const summary = summaryLines(r).join("\n");
  assert.ok(!summary.includes("标题") && !summary.includes("原题"), "counts only on the public board");
  assert.match(renderReport(r), /内部材料/);
  assert.match(renderReport(r), /63 · 合成媒体乙 · 标题-li2/);
  assert.match(summaryLines(r).join("\n"), /另有 1 件判过之后报道有变/);

  // Had the two feeds belonged to different organisations, three participants would earn the bonus: 63.5, picked.
  await sql`UPDATE sources SET owner_entity_id = NULL WHERE id = 'ev-e'`;
  const apart = (await readEvents(sql, hoursAgo(24 * 14), now)).events.find((e) => e.id === `story-${owned}`)!;
  assert.deepEqual(
    replay([apart], new Map(), EVENT_RULE_START, { generatedAt: now.toISOString(), windowDays: 14, unobserved: 0 }).flips.map((f) => [f.score, f.sources]),
    [[63.5, 3]],
  );
});

test("labels are the answers both judges agree on, by each judge's last line, and an event labelled both ways is dropped", () => {
  const root = mkdtempSync(path.join(tmpdir(), "event-labels-"));
  const write = (file: string, rows: object[]) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  };
  const w49 = "2026-12-06T16:00:00.000Z";
  const shown = (...ids: string[]) => ids.map((article_id) => ({ article_id, title: "合成标题" }));
  write("samples/2026W49/E3.jsonl", [
    { case: "E3-2026W49-0001", id: "story-1", window_end: w49, articles: shown("a1", "a2") },
    { case: "E3-2026W49-0002", id: "story-2", window_end: w49, articles: shown("b1") },
    { case: "E3-2026W49-0003", id: "story-3", window_end: w49, articles: shown("c1") },
  ]);
  write("samples/2026W49/E4.jsonl", [{ case: "E4-2026W49-0001", id: "story-4", window_end: w49, articles: shown("d1") }]);
  write("samples/2026W50/E4.jsonl", [{ case: "E4-2026W50-0001", id: "story-4", window_end: "2026-12-13T16:00:00.000Z", articles: shown("d1") }]);
  write("judgements/2026W49/E3.claude.jsonl", [
    { case: "E3-2026W49-0001", answer: true },
    { case: "E3-2026W49-0002", answer: true },
    { case: "E3-2026W49-0003", answer: false },
    { case: "E3-2026W49-0003", answer: true, supersedes: "判错了" },
  ]);
  write("judgements/2026W49/E3.codex.jsonl", [
    { case: "E3-2026W49-0001", answer: true },
    { case: "E3-2026W49-0002", answer: false },
    { case: "E3-2026W49-0003", answer: true },
  ]);
  write("judgements/2026W49/E4.claude.jsonl", [{ case: "E4-2026W49-0001", answer: true }]);
  write("judgements/2026W49/E4.codex.jsonl", [{ case: "E4-2026W49-0001", answer: true }]);
  write("judgements/2026W50/E4.claude.jsonl", [{ case: "E4-2026W50-0001", answer: false }]);
  write("judgements/2026W50/E4.codex.jsonl", [{ case: "E4-2026W50-0001", answer: false }]);
  assert.deepEqual(
    readLabels(root),
    new Map([
      ["story-1", { answer: true, windowEnd: new Date(w49), articles: ["a1", "a2"] }],
      ["story-3", { answer: true, windowEnd: new Date(w49), articles: ["c1"] }],
    ]),
  );
  assert.deepEqual(readLabels(path.join(root, "nothing-here")), new Map());

  // A judging set drawn from a replay: its agreed answers are labels too, read from its own directories; on the same
  // event the later material stands, and a set answered both ways against a week drops the event.
  write("rule-samples/R20261210/cases.jsonl", [
    { case: "R20261210-0001", id: "story-1", window_end: "2026-12-10T04:00:00.000Z", articles: shown("a1", "a2", "a3") },
    { case: "R20261210-0002", id: "story-3", window_end: "2026-12-10T04:00:00.000Z", articles: shown("c1") },
    { case: "R20261210-0003", id: "story-9", window_end: "2026-12-10T04:00:00.000Z", articles: shown("z1") },
  ]);
  write("rule-judgements/R20261210/cases.claude.jsonl", [
    { case: "R20261210-0001", answer: true },
    { case: "R20261210-0002", answer: false },
    { case: "R20261210-0003", answer: false },
  ]);
  write("rule-judgements/R20261210/cases.codex.jsonl", [
    { case: "R20261210-0001", answer: true },
    { case: "R20261210-0002", answer: false },
    { case: "R20261210-0003", answer: false },
  ]);
  write("rule-samples/not-a-set/cases.jsonl", [{ case: "X-0001", id: "story-8", window_end: w49, articles: [] }]);
  write("rule-judgements/not-a-set/cases.claude.jsonl", [{ case: "X-0001", answer: true }]);
  write("rule-judgements/not-a-set/cases.codex.jsonl", [{ case: "X-0001", answer: true }]);
  assert.deepEqual(
    readLabels(root),
    new Map([
      ["story-1", { answer: true, windowEnd: new Date("2026-12-10T04:00:00.000Z"), articles: ["a1", "a2", "a3"] }],
      ["story-9", { answer: false, windowEnd: new Date("2026-12-10T04:00:00.000Z"), articles: ["z1"] }],
    ]),
  );
});

test("the judging set takes every contested event and a few unanimous ones, blind and repeatable", () => {
  const at = new Date("2026-12-06T04:00:00Z");
  const ev = (id: string, current: boolean, ...scores: number[]): ReplayEvent => ({
    id,
    current,
    reports: scores.map((score, i) => ({
      articleId: `${id}-${i}`,
      participant: `source:${id}-${i}`,
      source: "合成媒体",
      tier: "T2",
      title: `合成标题-${id}-${i}`,
      excerpt: "摘要",
      url: `https://example.invalid/${id}/${i}`,
      score,
      firstPublicAt: new Date(at.getTime() - 3_600_000 * (i + 1)),
    })),
  });
  const events = [
    ev("e-63", false, 63), // picked at a line of 62 or 63, not above
    ev("e-sys", true, 61), // picked by the system, by no rule in the band
    ...Array.from({ length: 20 }, (_, i) => ev(`p-${i}`, true, 80)),
    ...Array.from({ length: 20 }, (_, i) => ev(`l-${i}`, false, 56)),
    ev("weak", false, 40), // too weak to be a control
  ];
  const { cases, key } = drawCases(events, "R20261206", at);
  assert.deepEqual(drawCases([...events].reverse(), "R20261206", at), { cases, key }, "repeatable, whatever the order");
  assert.deepEqual(
    key.map((k) => k.case),
    cases.map((c) => c.case),
  );
  const idOf = new Map(cases.map((c) => [c.case, c.id]));
  const by = (stratum: string) => key.filter((k) => k.stratum === stratum);
  assert.deepEqual(
    by("contested")
      .map((k) => idOf.get(k.case))
      .sort(),
    ["e-63", "e-sys"],
  );
  assert.equal(by("agreed-picked").length, CONTROLS);
  assert.equal(by("agreed-left").length, CONTROLS);
  assert.ok(by("agreed-picked").every((k) => k.population === 20) && by("agreed-left").every((k) => k.population === 20));
  assert.ok(!cases.some((c) => c.id === "weak"));
  assert.deepEqual(
    cases.map((c) => c.case),
    cases.map((_, i) => `R20261206-${String(i + 1).padStart(4, "0")}`),
  );
  assert.notDeepEqual(
    key.map((k) => k.stratum),
    [...key.map((k) => k.stratum)].sort(),
    "strata are shuffled together",
  );
  // Blind: a case carries the event and its reports, nothing else.
  for (const c of cases) assert.deepEqual(Object.keys(c).sort(), ["articles", "case", "id", "snapshot_at", "window_end"]);
  assert.deepEqual(Object.keys(cases[0]!.articles[0]!).sort(), ["article_id", "excerpt", "source", "title", "url"]);
  const blind = JSON.stringify(cases);
  for (const word of ["agreed", "contested", "population", "stratum", "score", "current", "system", "tier"])
    assert.ok(!blind.includes(word), `no ${word} for the judges`);
  assert.equal(cases[0]!.window_end, at.toISOString());
  assert.match(caseLines(key).join(""), /判定集 32 件：规则之间或与现行判得不一样 2\/2，都选的抽 15\/20，都不选的抽 15\/20/);
  assert.ok(!caseLines(key).join("").includes("合成标题"), "counts only on the public board");

  // More controls, from lower down: the weak event becomes a control, and each side takes up to the number asked.
  const wide = drawCases(events, "R20261206", at, undefined, new Set(), { perSide: 30, floor: 40 });
  assert.equal(wide.key.filter((k) => k.stratum === "agreed-picked").length, 20);
  assert.deepEqual(
    wide.key.filter((k) => k.stratum === "agreed-left").map((k) => k.population),
    Array(21).fill(21),
  );
  assert.ok(wide.cases.some((c) => c.id === "weak"));

  // Events drawn into an earlier set are not drawn again.
  const root = mkdtempSync(path.join(tmpdir(), "event-sets-"));
  mkdirSync(path.join(root, "rule-samples", "R20261205"), { recursive: true });
  writeFileSync(path.join(root, "rule-samples", "R20261205", "cases.jsonl"), `${JSON.stringify({ case: "R20261205-0001", id: "e-63" })}\n`);
  const later = drawCases(events, "R20261213", at, undefined, drawnEvents(root));
  assert.deepEqual(
    later.key.filter((k) => k.stratum === "contested").map((k) => later.cases.find((c) => c.case === k.case)!.id),
    ["e-sys"],
  );
});

test("a label holds only while the reports it was given on are all still up and none came after its week", () => {
  const end = new Date("2026-12-06T16:00:00Z");
  const r = (articleId: string, at: string) => ({
    articleId,
    participant: `source:${articleId}`,
    source: "s",
    tier: "media",
    title: "t",
    excerpt: null,
    url: "https://example.invalid/t",
    score: 60,
    firstPublicAt: new Date(at),
  });
  const label = { answer: true, windowEnd: end, articles: ["a", "b"] };
  const event = (...reports: ReturnType<typeof r>[]) => ({ id: "story-1", current: false, reports });
  assert.equal(labelHolds(label, event(r("a", "2026-12-02T00:00:00Z"), r("b", "2026-12-03T00:00:00Z"))), true);
  assert.equal(labelHolds(label, event(r("a", "2026-12-02T00:00:00Z"))), false, "a report the judges saw is gone");
  assert.equal(
    labelHolds(label, event(r("a", "2026-12-02T00:00:00Z"), r("b", "2026-12-03T00:00:00Z"), r("c", "2026-12-07T00:00:00Z"))),
    false,
    "a report came after the labelled week",
  );
  assert.equal(labelHolds({ ...label, windowEnd: new Date("not a date") }, event(r("a", "2026-12-02T00:00:00Z"), r("b", "2026-12-03T00:00:00Z"))), false);
});

test("tallies split agreement with the system from errors against the labels", () => {
  const e = (id: string, current: boolean) => ({ id, current, reports: [] });
  const events = [e("a", true), e("b", false), e("c", true), e("d", false)];
  const picks = new Set(["a", "b"]);
  const t = tally(
    events,
    (x) => picks.has(x.id),
    new Map([
      ["b", false],
      ["c", true],
      ["d", false],
    ]),
  );
  assert.deepEqual(t, { selected: 2, both: 1, ruleOnly: 1, systemOnly: 1, labelled: 3, falseSelect: 1, miss: 1 });
});
