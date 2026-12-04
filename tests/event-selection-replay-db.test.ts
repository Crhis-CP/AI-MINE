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
import { readEvents, readLabels, renderReport, replay, summaryLines, tally } from "../scripts/event-selection-replay.ts";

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
        [`story-${pulled}`, false, ["pl2"]],
      ] as [string, boolean, string[]][]
    ).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
  assert.equal(unobserved, 1);

  const labels = new Map([
    [`story-${lithium}`, true],
    ["article-lo", false],
  ]);
  const r = replay(events, labels, EVENT_RULE_START, { generatedAt: now.toISOString(), windowDays: 14, unobserved });
  assert.deepEqual(r.system, { selected: 2, both: 2, ruleOnly: 0, systemOnly: 0, labelled: 2, falseSelect: 1, miss: 1 });
  const focus = r.grid.find((g) => g.aggregate === "best" && g.threshold === 62 && g.bonus === 2)!;
  assert.deepEqual(
    { ...focus },
    { aggregate: "best", threshold: 62, bonus: 2, selected: 2, both: 1, ruleOnly: 1, systemOnly: 1, labelled: 2, falseSelect: 0, miss: 0 },
  );
  assert.deepEqual(
    r.flips.map((f) => [f.id, f.current, f.rule, f.label]),
    [
      [`story-${lithium}`, false, true, true],
      ["article-lo", true, false, false],
    ],
  );
  const summary = summaryLines(r).join("\n");
  assert.ok(!summary.includes("标题") && !summary.includes("原题"), "counts only on the public board");
  assert.match(renderReport(r), /内部材料/);
  assert.match(renderReport(r), /63 · 合成媒体乙 · 标题-li2/);
});

test("labels are the answers both judges agree on, by each judge's last line, and an event labelled both ways is dropped", () => {
  const root = mkdtempSync(path.join(tmpdir(), "event-labels-"));
  const write = (file: string, rows: object[]) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  };
  write("samples/2026W49/E3.jsonl", [
    { case: "E3-2026W49-0001", id: "story-1" },
    { case: "E3-2026W49-0002", id: "story-2" },
    { case: "E3-2026W49-0003", id: "story-3" },
  ]);
  write("samples/2026W49/E4.jsonl", [{ case: "E4-2026W49-0001", id: "story-4" }]);
  write("samples/2026W50/E4.jsonl", [{ case: "E4-2026W50-0001", id: "story-4" }]);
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
      ["story-1", true],
      ["story-3", true],
    ]),
  );
  assert.deepEqual(readLabels(path.join(root, "nothing-here")), new Map());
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
