// The record of story merges and their undo (TASK-1041 step 3; pipeline/events/story-merges.ts). A merge leaves a row
// of what it moved; the undo puts exactly that back: the facts with the reports they hold now, the heat evidence with
// its reports, the merged story's own address, both stories' times. Both texts are fenced until their digests are
// rewritten and every report is republished. A report a withdrawal holds stays held. An undo that cannot be exact is
// refused and changes nothing. Two stories a person took apart are not merged again by the system; a person can.
// A report the system moved from one side's fact to the other's while the two were one story goes back where the merge
// found it; one a person placed, or whose fact is gone, stays and is named. What another merge that still stands
// brought into the surviving story stays with it.
import "./setup.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { actWithdrawal, contentChain, mergeStories, previewWithdrawal, undoStoryMergeAsAdmin } from "@amp/backend/admin/content";
import { Conflict } from "@amp/backend/admin/sources";
import { closeDb, sql } from "@amp/backend/db";
import { mergeStoryInto } from "@amp/backend/events/engine";
import { QUEUES, stopBoss } from "@amp/backend/jobs/queue";
import { publishArticle } from "@amp/backend/publication/publish";
import { resolveStory } from "@amp/backend/publication/stories";
import {
  keptApart,
  type StoryMergeRefusal,
  StoryMergeRefused,
  separatedPairs,
  storyMergeLog,
  undoStoryMerge,
} from "../packages/backend/src/pipeline/events/story-merges.ts";
import { body, fact, join, liveDecision, report, shadowSource, unique } from "./event-shadow-fixture.ts";
import { tag } from "./setup.ts";

before(async () => {
  await sql`UPDATE ops.lane_controls SET paused=false,revision=revision+1`;
});
after(async () => {
  await stopBoss();
  await closeDb();
});

const HOUR = 3_600_000;
/** Whole seconds, so a time read back from the database equals the one written. */
const T0 = Math.floor(Date.now() / 1000) * 1000;
const ago = (hours: number) => new Date(T0 - hours * HOUR);

const signal = (storyId: number, articleId: string, source: string, at: Date, kind: "editorial" | "signal" = "editorial") =>
  sql`INSERT INTO story_signals(story_id,article_id,participant_key,source_id,kind,observed_at) VALUES(${storyId},${articleId},${`p:${source}`},${source},${kind},${at})`;
const signalsOf = async (storyId: number) =>
  (await sql<{ article_id: string }[]>`SELECT article_id FROM story_signals WHERE story_id=${storyId} ORDER BY article_id`).map((row) => row.article_id);
const factsOf = async (storyId: number) =>
  (await sql<{ id: number }[]>`SELECT id FROM facts WHERE story_id=${storyId} ORDER BY id`).map((row) => Number(row.id));
const storyRow = async (id: number) =>
  (
    await sql<
      {
        public_id: string;
        merged_into: number | null;
        version: number;
        first_report_at: Date | null;
        latest_at: Date | null;
        fenced: boolean;
      }[]
    >`SELECT public_id::text,merged_into,version,first_report_at,latest_at,
      ((digest_updated_at IS NULL AND version>1) OR coalesce(updated_at>digest_updated_at,false)) AS fenced FROM stories WHERE id=${id}`
  )[0]!;
const projected = async (articleIds: string[]) =>
  Object.fromEntries(
    (
      await sql<{ article_id: string; story_id: number | null }[]>`SELECT article_id,story_id FROM publications WHERE article_id=ANY(${articleIds}::text[])`
    ).map((row) => [row.article_id, row.story_id === null ? null : Number(row.story_id)]),
  );
const mergeRow = async (id: number) =>
  (
    await sql<
      {
        from_story: number;
        into_story: number;
        actor: string;
        reason: string;
        facts: number[];
        into_facts: number[];
        members: Array<{ side: string; fact: number; article: string; role: string }>;
        signals: Array<{ article_id: string; kept: boolean; kind: string; observed_at: string }>;
        from_first_report_at: Date | null;
        from_latest_at: Date | null;
        into_first_report_at: Date | null;
        into_latest_at: Date | null;
        undone_at: Date | null;
        undone_by: string | null;
        undo_reason: string | null;
        undo_result: unknown;
      }[]
    >`SELECT from_story,into_story,actor,reason,facts,into_facts,members,signals,from_first_report_at,from_latest_at,into_first_report_at,into_latest_at,
        undone_at,undone_by,undo_reason,undo_result
      FROM events.story_merges WHERE id=${id}`
  )[0]!;
const sorted = (ids: string[]) => [...ids].sort();
const refused = (refusal: StoryMergeRefusal) => (error: unknown) => error instanceof StoryMergeRefused && error.refusal === refusal;
const newReport = (source: string, hours: number) => report({ source, titleZh: unique(), body: body(), publishedAt: ago(hours) });

/** A story with one fact: a report for each of `hours` (how long ago it appeared), each with its heat evidence. */
async function event(source: string, hours: number[]) {
  const reports: string[] = [];
  for (const h of hours) reports.push(await newReport(source, h));
  const made = await fact(`合成${unique(6)}`, reports, ago(Math.max(...hours)));
  await sql`UPDATE stories SET latest_at=${ago(Math.min(...hours))} WHERE id=${made.storyId}`;
  for (const [i, id] of reports.entries()) await signal(made.storyId, id, source, ago(hours[i]!));
  return { ...made, reports };
}
/** A further fact of a story, holding one new report with its evidence. */
async function laterFact(storyId: number, source: string, hours: number) {
  const articleId = await newReport(source, hours);
  const [row] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${`f-${tag()}`},${storyId},${`合成${unique(6)}`}) RETURNING id`;
  await join(Number(row!.id), articleId);
  await signal(storyId, articleId, source, ago(hours));
  return { factId: Number(row!.id), articleId };
}
/** A further report of a fact, with its evidence in the story the fact is in now. */
async function laterReport(factId: number, source: string, hours: number) {
  const articleId = await newReport(source, hours);
  await join(factId, articleId);
  const [row] = await sql<{ story_id: number }[]>`SELECT story_id FROM facts WHERE id=${factId}`;
  await signal(Number(row!.story_id), articleId, source, ago(hours));
  return articleId;
}
const merge = async (from: number, into: number) => (await mergeStories(from, into, "合成：同一件事", "admin:7")).mergeId;
const undo = (mergeId: number, reason = "合成：并错了，是两件事") => undoStoryMerge({ mergeId, reason, actor: "admin:8" });
const script = fileURLToPath(new URL("../scripts/story-merges.ts", import.meta.url));
/** The operator's script, as Codex runs it: its exit code and what it printed. */
const operator = (...args: string[]) =>
  promisify(execFile)(process.execPath, [script, ...args], { env: process.env, encoding: "utf8" }).then(
    (ok) => ({ code: 0, stdout: ok.stdout }),
    (failed: { code?: number; stdout?: string }) => ({ code: failed.code ?? -1, stdout: failed.stdout ?? "" }),
  );
const undoAudits = async (storyId: number) =>
  (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action='story.merge.undo' AND subject=${`story:${storyId}`}`)[0]!.n;
const digestJobs = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pgboss.job WHERE name=${QUEUES.digest}`)[0]!.n;
/** A merge the system makes by itself, as consolidate does. */
const automatic = (from: number, into: number) => mergeStoryInto(from, into, "合成：系统判为同一件事", "grouping", async () => {});
/** A fact's reports with their roles. */
const membersOf = async (factId: number) =>
  (await sql<{ article_id: string; role: string }[]>`SELECT article_id,role FROM fact_articles WHERE fact_id=${factId} ORDER BY article_id`).map((row) => [
    row.article_id,
    row.role,
  ]);
/**
 * What the grouping engine does to a report (events/group.ts moveSingleReport): its membership leaves one fact for
 * another, as that fact's primary report only when it was one and the fact has none, with a decision of its own; the
 * heat evidence stays when both facts are in one story and goes along when the other fact is in another.
 */
async function engineMoves(articleId: string, fromFact: number, toFact: number) {
  const [source] = await sql<{ story_id: number }[]>`SELECT story_id FROM facts WHERE id=${fromFact}`;
  const [row] = await sql<{ role: string; created_at: Date; input_revision: number | null }[]>`
    DELETE FROM fact_articles WHERE fact_id=${fromFact} AND article_id=${articleId} RETURNING role,created_at,input_revision`;
  const [primary] = await sql`SELECT 1 FROM fact_articles WHERE fact_id=${toFact} AND role='primary'`;
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,created_at,input_revision)
    VALUES(${toFact},${articleId},${primary ? "report" : row!.role},${row!.created_at},${row!.input_revision})`;
  const [target] = await sql<{ story_id: number }[]>`SELECT story_id FROM facts WHERE id=${toFact}`;
  if (Number(source!.story_id) !== Number(target!.story_id))
    await sql`UPDATE story_signals SET story_id=${target!.story_id} WHERE story_id=${source!.story_id} AND article_id=${articleId}`;
  await liveDecision(articleId, "remerge", { factId: toFact, storyId: Number(target!.story_id) });
  await publishArticle(articleId);
}
/** A report's latest grouping decision. */
const lastDecision = async (articleId: string) => {
  const [row] = await sql<{ verdict: string; fact_id: number | null; story_id: number | null; input_revision: number | null; input_manifest: unknown }[]>`
    SELECT verdict,fact_id,story_id,input_revision,input_manifest FROM grouping_decisions WHERE article_id=${articleId} ORDER BY id DESC LIMIT 1`;
  return { verdict: row!.verdict, factId: Number(row!.fact_id), storyId: Number(row!.story_id), revision: row!.input_revision, manifest: row!.input_manifest };
};

test("a merge leaves a record of what it moved", async () => {
  const source = await shadowSource();
  const a = await event(source, [30, 20]);
  const b = await event(source, [50, 10]);
  // A report with evidence in both stories: the survivor keeps its own row.
  await signal(b.storyId, a.reports[0]!, source, ago(29));
  const done = await mergeStories(a.storyId, b.storyId, "合成：同一件事", "admin:7");
  assert.equal(done.moved, 4);
  const row = await mergeRow(done.mergeId);
  assert.deepEqual(
    { from: Number(row.from_story), into: Number(row.into_story), actor: row.actor, reason: row.reason, facts: row.facts.map(Number) },
    { from: a.storyId, into: b.storyId, actor: "admin:7", reason: "合成：同一件事", facts: [a.factId] },
  );
  assert.deepEqual(
    row.signals.map((s) => [s.article_id, s.kept, s.kind, new Date(s.observed_at).getTime()]),
    [
      [a.reports[0], false, "editorial", ago(30).getTime()],
      [a.reports[1], true, "editorial", ago(20).getTime()],
    ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
  );
  // The facts the survivor held itself, and whose each report was, in which fact.
  assert.deepEqual(row.into_facts.map(Number), [b.factId]);
  assert.deepEqual(
    row.members.map((m) => [m.side, Number(m.fact), m.article, m.role]).sort(),
    [...a.reports.map((id) => ["from", a.factId, id, "report"]), ...b.reports.map((id) => ["into", b.factId, id, "report"])].sort(),
  );
  // Both stories' times as they were before the merge widened the survivor's.
  assert.deepEqual([row.from_first_report_at?.getTime(), row.from_latest_at?.getTime()], [ago(30).getTime(), ago(20).getTime()]);
  assert.deepEqual([row.into_first_report_at?.getTime(), row.into_latest_at?.getTime()], [ago(50).getTime(), ago(10).getTime()]);
  assert.deepEqual([row.undone_at, row.undone_by, row.undo_reason, row.undo_result], [null, null, null, null]);
  const [entry] = await sql<{ after: { into: number; mergeId: number } }[]>`
    SELECT after FROM audit_log WHERE action='story.merge' AND subject=${`story:${a.storyId}`}`;
  assert.deepEqual(entry!.after, { into: b.storyId, mergeId: done.mergeId });
  const [listed] = await storyMergeLog([b.storyId]);
  assert.deepEqual(
    {
      id: listed!.id,
      from: listed!.from,
      into: listed!.into,
      facts: listed!.facts,
      reports: listed!.reports,
      undoneAt: listed!.undoneAt,
      undo: listed!.undo,
      actor: listed!.actor,
    },
    { id: done.mergeId, from: a.storyId, into: b.storyId, facts: 1, reports: 2, undoneAt: null, undo: null, actor: "admin:7" },
  );
});

test("an undo puts back what the merge moved: facts with the reports they hold now, evidence, address, times; both texts wait for a rewrite", async () => {
  const source = await shadowSource();
  // The merged story is the wider of the two: the merge widens the survivor's times at both ends.
  const a = await event(source, [60, 4]);
  const b = await event(source, [50, 10]);
  await sql`UPDATE stories SET digest='合成摘要',digest_updated_at=now() WHERE id IN (${a.storyId},${b.storyId})`;
  const mergeId = await merge(a.storyId, b.storyId);
  assert.deepEqual(
    [(await storyRow(b.storyId)).first_report_at?.getTime(), (await storyRow(b.storyId)).latest_at?.getTime()],
    [ago(60).getTime(), ago(4).getTime()],
  );
  assert.deepEqual(await resolveStory((await storyRow(a.storyId)).public_id), { kind: "merged", target: (await storyRow(b.storyId)).public_id });
  // Since the merge: a report joined the fact that came over, one joined the survivor's own fact, and a fact was founded.
  const joinedMoved = await laterReport(a.factId, source, 2);
  const joinedOwn = await laterReport(b.factId, source, 8);
  const founded = await laterFact(b.storyId, source, 7);
  // The merged story's digest was written after the merge: it is current, and reads as one event.
  await sql`UPDATE stories SET digest='合成合并后的摘要',digest_updated_at=now() WHERE id=${b.storyId}`;
  assert.equal((await storyRow(b.storyId)).fenced, false);
  const versions = [(await storyRow(a.storyId)).version, (await storyRow(b.storyId)).version];
  await sql`DELETE FROM pgboss.job WHERE name=${QUEUES.digest}`;

  const done = await undo(mergeId);
  assert.deepEqual(done, {
    mergeId,
    from: a.storyId,
    into: b.storyId,
    facts: [a.factId],
    left: [],
    later: [founded.factId],
    signals: 3,
    moved: [],
    astray: [],
    republished: 7,
  });
  assert.deepEqual([await factsOf(a.storyId), await factsOf(b.storyId)], [[a.factId], [b.factId, founded.factId].sort((x, y) => x - y)]);
  assert.deepEqual(await signalsOf(a.storyId), sorted([...a.reports, joinedMoved]));
  assert.deepEqual(await signalsOf(b.storyId), sorted([...b.reports, joinedOwn, founded.articleId]));
  // The merged story's rows are its own again, as they were.
  const restored = await sql<{ article_id: string; participant_key: string; kind: string; observed_at: Date }[]>`
    SELECT article_id,participant_key,kind,observed_at FROM story_signals WHERE story_id=${a.storyId} AND article_id=ANY(${a.reports}::text[]) ORDER BY observed_at`;
  assert.deepEqual(
    restored.map((r) => [r.article_id, r.participant_key, r.kind, r.observed_at.getTime()]),
    [
      [a.reports[0], `p:${source}`, "editorial", ago(60).getTime()],
      [a.reports[1], `p:${source}`, "editorial", ago(4).getTime()],
    ],
  );
  const [from, into] = [await storyRow(a.storyId), await storyRow(b.storyId)];
  assert.equal(from.merged_into, null);
  assert.deepEqual(await resolveStory(from.public_id), { kind: "found", storyId: a.storyId, publicId: from.public_id });
  assert.equal((await sql`SELECT 1 FROM story_aliases WHERE public_id=${from.public_id}::uuid`).length, 0);
  // The survivor falls back to its own times, widened by what it keeps; the merged story takes the report it gained.
  assert.deepEqual([into.first_report_at?.getTime(), into.latest_at?.getTime()], [ago(50).getTime(), ago(7).getTime()]);
  assert.deepEqual([from.first_report_at?.getTime(), from.latest_at?.getTime()], [ago(60).getTime(), ago(2).getTime()]);
  // Both texts are fenced (a version on, updated after the last digest) and both digests are queued as corrections.
  assert.deepEqual([from.version, into.version], [versions[0]! + 1, versions[1]! + 1]);
  assert.deepEqual([from.fenced, into.fenced], [true, true]);
  const queued = await sql<{ story: string; correction: string }[]>`
    SELECT data->>'storyId' AS story,data->>'afterCorrection' AS correction FROM pgboss.job WHERE name=${QUEUES.digest} ORDER BY 1`;
  assert.deepEqual(
    queued.map((job) => [Number(job.story), job.correction]),
    [
      [a.storyId, "true"],
      [b.storyId, "true"],
    ].sort((x, y) => Number(x[0]) - Number(y[0])),
  );
  // Every report is shown under the story its fact is in now.
  assert.deepEqual(await projected([...a.reports, joinedMoved, ...b.reports, joinedOwn, founded.articleId]), {
    [a.reports[0]!]: a.storyId,
    [a.reports[1]!]: a.storyId,
    [joinedMoved]: a.storyId,
    [b.reports[0]!]: b.storyId,
    [b.reports[1]!]: b.storyId,
    [joinedOwn]: b.storyId,
    [founded.articleId]: b.storyId,
  });
  const row = await mergeRow(mergeId);
  assert.ok(row.undone_at);
  assert.deepEqual(
    [row.undone_by, row.undo_reason, row.undo_result],
    ["admin:8", "合成：并错了，是两件事", { facts: [a.factId], left: [], later: [founded.factId], signals: 3, moved: [], astray: [] }],
  );
  const [entry] = await sql<{ actor: string; reason: string; before: unknown; after: unknown }[]>`
    SELECT actor,reason,before,after FROM audit_log WHERE action='story.merge.undo' AND subject=${`story:${a.storyId}`}`;
  assert.deepEqual(entry, {
    actor: "admin:8",
    reason: "合成：并错了，是两件事",
    before: { into: b.storyId },
    after: { mergeId, stories: [a.storyId, b.storyId], facts: [a.factId] },
  });
  const [logged] = await storyMergeLog([a.storyId]);
  assert.ok(logged!.undoneAt);
  assert.deepEqual(logged!.undo, { facts: [a.factId], left: [], later: [founded.factId], signals: 3, moved: [], astray: [] });
});

test("heat evidence follows its report; a discussion post follows the fact it was last tied to, else where it was before the merge", async () => {
  const source = await shadowSource();
  const a = await event(source, [40]);
  const b = await event(source, [45]);
  // A report in a fact of each story, with evidence in both.
  const inBoth = await newReport(source, 38);
  await join(a.factId, inBoth);
  await join(b.factId, inBoth);
  await signal(a.storyId, inBoth, source, ago(38));
  await signal(b.storyId, inBoth, source, ago(37));
  // Discussion posts (in no fact): the merged story's own, one both stories held, one that is re-tied later, one that leaves.
  const [own, both, retied, gone] = [await newReport(source, 36), await newReport(source, 35), await newReport(source, 34), await newReport(source, 33)];
  for (const id of [own, both, retied, gone]) await signal(a.storyId, id, source, ago(30), "signal");
  await signal(b.storyId, both, source, ago(29), "signal");
  const mergeId = await merge(a.storyId, b.storyId);
  assert.deepEqual(await signalsOf(a.storyId), []);
  // Since the merge: a post tied to the fact that came over, one tied to the survivor's fact, the earlier post tied
  // again to the survivor's fact, and one whose evidence went (its report was taken out).
  const [tiedMoved, tiedOwn] = [await newReport(source, 3), await newReport(source, 3)];
  await signal(b.storyId, tiedMoved, source, ago(3), "signal");
  await signal(b.storyId, tiedOwn, source, ago(3), "signal");
  await liveDecision(tiedMoved, "signal", { factId: a.factId, storyId: b.storyId });
  await liveDecision(tiedOwn, "signal", { factId: b.factId, storyId: b.storyId });
  await liveDecision(retied, "signal", { factId: b.factId, storyId: b.storyId });
  await sql`DELETE FROM story_signals WHERE story_id=${b.storyId} AND article_id=${gone}`;

  const done = await undo(mergeId);
  assert.equal(done.signals, 5);
  assert.deepEqual(await signalsOf(a.storyId), sorted([a.reports[0]!, inBoth, own, both, tiedMoved]));
  assert.deepEqual(await signalsOf(b.storyId), sorted([b.reports[0]!, inBoth, both, retied, tiedOwn]));
  // Where both stories held a row, each has its own again.
  const times = await sql<{ story_id: number; article_id: string; observed_at: Date }[]>`
    SELECT story_id,article_id,observed_at FROM story_signals WHERE article_id=ANY(${[inBoth, both]}::text[]) ORDER BY article_id,story_id`;
  assert.deepEqual(
    times.map((r) => [r.article_id, Number(r.story_id), r.observed_at.getTime()]).sort(),
    [
      [inBoth, a.storyId, ago(38).getTime()],
      [inBoth, b.storyId, ago(37).getTime()],
      [both, a.storyId, ago(30).getTime()],
      [both, b.storyId, ago(29).getTime()],
    ].sort(),
  );
});

test("an undo that cannot be exact is refused and changes nothing", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const c = await event(source, [50]);
  const first = await merge(a.storyId, b.storyId);
  await assert.rejects(undo(first, "  "), refused("no_reason"));
  // An undo is a person's decision: the system's own name is not taken for one, nor is no name.
  for (const actor of ["grouping", " grouping ", ""]) await assert.rejects(undoStoryMerge({ mergeId: first, reason: "合成", actor }), /by a person/);
  await assert.rejects(undo(987_654_321), refused("merge_missing"));
  // The survivor was merged on: the later merge is undone first.
  const second = await merge(b.storyId, c.storyId);
  await assert.rejects(undo(first), refused("survivor_merged"));
  assert.deepEqual(
    await factsOf(c.storyId),
    [a.factId, b.factId, c.factId].sort((x, y) => x - y),
  );
  assert.deepEqual(
    (await undo(second)).facts,
    [a.factId, b.factId].sort((x, y) => x - y),
  );
  assert.deepEqual((await undo(first)).facts, [a.factId]);
  await assert.rejects(undo(first), refused("already_undone"));
  assert.deepEqual([await factsOf(a.storyId), await factsOf(b.storyId), await factsOf(c.storyId)], [[a.factId], [b.factId], [c.factId]]);

  // Nothing with a report would come back: the report that came over was taken out since.
  const d = await event(source, [30]);
  const e = await event(source, [40]);
  const third = await merge(d.storyId, e.storyId);
  await sql`DELETE FROM fact_articles WHERE fact_id=${d.factId}`;
  await assert.rejects(undo(third), refused("nothing_to_restore"));
  assert.deepEqual([await factsOf(d.storyId), (await storyRow(d.storyId)).merged_into, (await mergeRow(third)).undone_at], [[], e.storyId, null]);

  // The survivor would be left without a report: its own were taken out since.
  const f = await event(source, [30]);
  const g = await event(source, [40]);
  const fourth = await merge(f.storyId, g.storyId);
  await sql`DELETE FROM fact_articles WHERE fact_id=${g.factId}`;
  await assert.rejects(undo(fourth), refused("survivor_emptied"));
  assert.deepEqual([await factsOf(g.storyId), await signalsOf(f.storyId)], [[f.factId, g.factId].sort((x, y) => x - y), []]);

  // A record the stories no longer match (the merged story points elsewhere) is not acted on.
  const h = await event(source, [30]);
  const i = await event(source, [40]);
  const fifth = await merge(h.storyId, i.storyId);
  await sql`UPDATE stories SET merged_into=${c.storyId} WHERE id=${h.storyId}`;
  await assert.rejects(undo(fifth), refused("moved_on"));
  assert.deepEqual(
    await factsOf(i.storyId),
    [h.factId, i.factId].sort((x, y) => x - y),
  );
});

test("a fact that moved on since the merge stays where it is; the rest comes back", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const second = await laterFact(a.storyId, source, 25);
  const b = await event(source, [40]);
  const elsewhere = await event(source, [45]);
  const mergeId = await merge(a.storyId, b.storyId);
  await sql`UPDATE facts SET story_id=${elsewhere.storyId} WHERE id=${second.factId}`;
  const done = await undo(mergeId);
  assert.deepEqual([done.facts, done.left], [[a.factId], [second.factId]]);
  assert.deepEqual([await factsOf(a.storyId), await factsOf(elsewhere.storyId)], [[a.factId], [elsewhere.factId, second.factId].sort((x, y) => x - y)]);
});

test("a report a withdrawal holds stays held when its story is restored", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const mergeId = await merge(a.storyId, b.storyId);
  // The merged event is taken down as a whole: the report that came over is one of its members.
  const target = { type: "story" as const, id: (await storyRow(b.storyId)).public_id };
  const preview = await previewWithdrawal(target);
  await actWithdrawal({ target, action: "withdraw", reason: "合成：整件事下架", expectedSnapshotHash: preview.snapshotHash }, "test");
  const visibility = async (id: string) => (await sql<{ visibility: string }[]>`SELECT visibility FROM publications WHERE article_id=${id}`)[0]!.visibility;
  assert.equal(await visibility(a.reports[0]!), "withdrawn");
  await undo(mergeId);
  assert.deepEqual(await factsOf(a.storyId), [a.factId]);
  assert.equal(await visibility(a.reports[0]!), "withdrawn", "the undo publishes nothing a person took down");
  assert.equal(await visibility(b.reports[0]!), "withdrawn");

  // A report that reached the withdrawn event without being taken down with it (no path does that today; the undo
  // does not rely on it) is held before it moves out.
  const c = await event(source, [30]);
  const d = await event(source, [40]);
  const second = await merge(c.storyId, d.storyId);
  const whole = { type: "story" as const, id: (await storyRow(d.storyId)).public_id };
  await actWithdrawal(
    { target: whole, action: "withdraw", reason: "合成：整件事下架", expectedSnapshotHash: (await previewWithdrawal(whole)).snapshotHash },
    "test",
  );
  // A report that joined the event after it was taken down is down with it while it is there, and stays down when
  // the undo moves it out: what held it is put on record before it moves.
  const since = await laterReport(c.factId, source, 2);
  assert.equal(await visibility(since), "withdrawn");
  // One the withdrawal has not seen (a member row written without a publish; no path does that today): the undo
  // does not count on every writer having told the withdrawal. It is held before it moves out.
  const unseen = await newReport(source, 2);
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${c.factId},${unseen},'report',1)`;
  assert.equal(await visibility(unseen), "public");
  await undo(second);
  assert.deepEqual([await factsOf(c.storyId), await visibility(since), await visibility(unseen)], [[c.factId], "withdrawn", "withdrawn"]);
});

test("a story taken down before it was merged takes down what comes back with it: a report that joined its fact since, and a discussion post", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const target = { type: "story" as const, id: (await storyRow(a.storyId)).public_id };
  await actWithdrawal({ target, action: "withdraw", reason: "合成：整件事下架", expectedSnapshotHash: (await previewWithdrawal(target)).snapshotHash }, "test");
  const visibility = async (id: string) => (await sql<{ visibility: string }[]>`SELECT visibility FROM publications WHERE article_id=${id}`)[0]!.visibility;
  // A report that joined after the event was taken down: down with it.
  const early = await laterReport(a.factId, source, 3);
  assert.equal(await visibility(early), "withdrawn");
  const mergeId = await merge(a.storyId, b.storyId);
  // The merge moves the event into one nobody took down: what was down stays down there.
  assert.deepEqual([await visibility(a.reports[0]!), await visibility(early), await visibility(b.reports[0]!)], ["withdrawn", "withdrawn", "public"]);
  // In the surviving event, a new report of the fact that came over is public, and so is a discussion post tied to it.
  const joined = await laterReport(a.factId, source, 2);
  const post = await newReport(source, 2);
  await signal(b.storyId, post, source, ago(2), "signal");
  await liveDecision(post, "signal", { factId: a.factId, storyId: b.storyId });
  assert.deepEqual(
    [await visibility(a.reports[0]!), await visibility(b.reports[0]!), await visibility(joined), await visibility(post)],
    ["withdrawn", "public", "public", "public"],
  );
  await undo(mergeId);
  // Back in the event a person took down, it is down with it; the surviving event's own report stays public.
  assert.deepEqual(await factsOf(a.storyId), [a.factId]);
  assert.deepEqual(
    [await visibility(a.reports[0]!), await visibility(early), await visibility(b.reports[0]!), await visibility(joined)],
    ["withdrawn", "withdrawn", "public", "withdrawn"],
  );
  // The post is in no fact: it is down because its evidence went back to the event that is down.
  assert.deepEqual([await signalsOf(a.storyId), await visibility(post)], [sorted([a.reports[0]!, early, joined, post]), "withdrawn"]);
});

test("two stories a person took apart are not merged again by the system; a person can, and an emptied story is still redirected", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  assert.equal(await keptApart(sql, a.storyId, b.storyId), false);
  // The system merged them; a person undoes it.
  const made = await automatic(a.storyId, b.storyId);
  assert.ok(made);
  await undo(made.mergeId);
  assert.equal(await keptApart(sql, a.storyId, b.storyId), true);
  assert.equal(await keptApart(sql, b.storyId, a.storyId), true);
  assert.equal(await automatic(a.storyId, b.storyId), null);
  assert.equal(await automatic(b.storyId, a.storyId), null);
  assert.deepEqual([await factsOf(a.storyId), await factsOf(b.storyId)], [[a.factId], [b.factId]]);
  assert.deepEqual([(await storyRow(a.storyId)).merged_into, (await storyRow(b.storyId)).merged_into], [null, null]);
  // Through a third story neither: once one of them lives in it, the other is kept out of it.
  const c = await event(source, [50]);
  assert.ok(await automatic(a.storyId, c.storyId));
  assert.equal(await keptApart(sql, b.storyId, c.storyId), true);
  assert.equal(await automatic(b.storyId, c.storyId), null);
  assert.equal(await automatic(c.storyId, b.storyId), null);
  assert.ok((await separatedPairs()).has(`${Math.min(b.storyId, c.storyId)}:${Math.max(b.storyId, c.storyId)}`));
  // A person merges them all the same.
  const again = await mergeStories(b.storyId, c.storyId, "合成：还是同一件事", "admin:7");
  assert.deepEqual(
    await factsOf(c.storyId),
    [a.factId, b.factId, c.factId].sort((x, y) => x - y),
  );
  await undo(again.mergeId);

  // A story left without a report is no merge of two events: its address is redirected though the two were taken apart.
  const d = await event(source, [30]);
  const e = await event(source, [40]);
  await undo((await automatic(d.storyId, e.storyId))!.mergeId);
  await sql`DELETE FROM fact_articles WHERE fact_id=${d.factId}`;
  assert.ok(await automatic(d.storyId, e.storyId));
  assert.equal((await storyRow(d.storyId)).merged_into, e.storyId);
});

test("a report the system moved to a fact of the other side while the two were one story goes back where the merge found it", async () => {
  const source = await shadowSource();
  // Two single-report stories, merged; the hourly re-merge then put the report that came over into the survivor's fact.
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const mergeId = await merge(a.storyId, b.storyId);
  await engineMoves(a.reports[0]!, a.factId, b.factId);
  assert.deepEqual([await membersOf(a.factId), (await membersOf(b.factId)).length], [[], 2]);
  // A dry run says which report would go back, and moves none.
  const would = await undoStoryMerge({ mergeId, reason: "", actor: "admin:8", dryRun: true });
  assert.deepEqual(would.moved, [{ article: a.reports[0], from: b.factId, to: a.factId }]);
  assert.deepEqual([await membersOf(a.factId), (await membersOf(b.factId)).length, (await lastDecision(a.reports[0]!)).verdict], [[], 2, "remerge"]);
  const done = await undo(mergeId);
  assert.deepEqual([done.facts, done.moved, done.astray, done.later], [[a.factId], [{ article: a.reports[0], from: b.factId, to: a.factId }], [], []]);
  assert.deepEqual([await membersOf(a.factId), await membersOf(b.factId)], [[[a.reports[0], "report"]], [[b.reports[0], "report"]]]);
  assert.deepEqual([await signalsOf(a.storyId), await signalsOf(b.storyId)], [[a.reports[0]], [b.reports[0]]]);
  assert.deepEqual(await projected([a.reports[0]!, b.reports[0]!]), { [a.reports[0]!]: a.storyId, [b.reports[0]!]: b.storyId });
  // The report's decision trail says where it is now and why; the membership keeps the revision it was judged at.
  assert.deepEqual(await lastDecision(a.reports[0]!), {
    verdict: "merge-undo",
    factId: a.factId,
    storyId: a.storyId,
    revision: 1,
    manifest: { version: 1, mergeUndo: { mergeId, fromFactId: b.factId } },
  });
  assert.deepEqual((await mergeRow(mergeId)).undo_result, {
    facts: [a.factId],
    left: [],
    later: [],
    signals: 1,
    moved: [{ article: a.reports[0], from: b.factId, to: a.factId }],
    astray: [],
  });

  // The other way round: the survivor's only report was moved into the fact that came over. It stays the survivor's.
  const c = await event(source, [30, 28]);
  const d = await event(source, [40]);
  const second = await merge(c.storyId, d.storyId);
  await engineMoves(d.reports[0]!, d.factId, c.factId);
  const mirrored = await undo(second);
  assert.deepEqual([mirrored.facts, mirrored.moved, mirrored.astray], [[c.factId], [{ article: d.reports[0], from: c.factId, to: d.factId }], []]);
  assert.deepEqual([(await membersOf(c.factId)).map((m) => m[0]), await membersOf(d.factId)], [sorted(c.reports), [[d.reports[0], "report"]]]);
  assert.deepEqual([await signalsOf(c.storyId), await signalsOf(d.storyId)], [sorted(c.reports), [d.reports[0]]]);
  assert.deepEqual(await projected([...c.reports, d.reports[0]!]), { [c.reports[0]!]: c.storyId, [c.reports[1]!]: c.storyId, [d.reports[0]!]: d.storyId });

  // A report regrouped into a fact founded since goes back too; the emptied fact is nothing for a person to look at.
  const e = await event(source, [30, 28]);
  const f = await event(source, [40]);
  const third = await merge(e.storyId, f.storyId);
  const [founded] = await sql<
    { id: number }[]
  >`INSERT INTO facts(public_id,story_id,title) VALUES(${`f-${tag()}`},${f.storyId},${`合成${unique(6)}`}) RETURNING id`;
  await engineMoves(e.reports[1]!, e.factId, Number(founded!.id));
  const regrouped = await undo(third);
  assert.deepEqual([regrouped.moved, regrouped.later], [[{ article: e.reports[1], from: Number(founded!.id), to: e.factId }], []]);
  assert.deepEqual([(await membersOf(e.factId)).map((m) => m[0]), await membersOf(Number(founded!.id))], [sorted(e.reports), []]);
});

test("a report goes back as its fact's primary report only if it was one and the fact has none now", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  await sql`UPDATE fact_articles SET role='primary' WHERE fact_id=${a.factId}`;
  const mergeId = await merge(a.storyId, b.storyId);
  await engineMoves(a.reports[0]!, a.factId, b.factId);
  // The survivor's fact had no primary report: the engine kept the role.
  assert.deepEqual(
    await membersOf(b.factId),
    [
      [a.reports[0], "primary"],
      [b.reports[0], "report"],
    ].sort(),
  );
  await undo(mergeId);
  assert.deepEqual([await membersOf(a.factId), await membersOf(b.factId)], [[[a.reports[0], "primary"]], [[b.reports[0], "report"]]]);

  // Its fact took another primary report meanwhile: it comes back as a report.
  const c = await event(source, [30]);
  const d = await event(source, [40]);
  await sql`UPDATE fact_articles SET role='primary' WHERE fact_id=${c.factId}`;
  const second = await merge(c.storyId, d.storyId);
  await engineMoves(c.reports[0]!, c.factId, d.factId);
  const firstParty = await laterReport(c.factId, source, 2);
  await sql`UPDATE fact_articles SET role='primary' WHERE fact_id=${c.factId} AND article_id=${firstParty}`;
  await undo(second);
  assert.deepEqual(
    await membersOf(c.factId),
    [
      [c.reports[0], "report"],
      [firstParty, "primary"],
    ].sort(),
  );
});

test("a report a person placed, or whose fact is gone or already holds it, stays where it is and is named", async () => {
  const source = await shadowSource();
  // A person moved one of the merged story's reports into the survivor's fact by hand.
  const a = await event(source, [30, 28]);
  const b = await event(source, [40]);
  const first = await merge(a.storyId, b.storyId);
  await sql`UPDATE fact_articles SET fact_id=${b.factId},manual=true WHERE fact_id=${a.factId} AND article_id=${a.reports[0]!}`;
  const placed = await undo(first);
  assert.deepEqual([placed.facts, placed.moved, placed.astray], [[a.factId], [], [a.reports[0]]]);
  assert.deepEqual(
    [(await membersOf(a.factId)).map((m) => m[0]), (await membersOf(b.factId)).map((m) => m[0])],
    [[a.reports[1]], sorted([a.reports[0]!, b.reports[0]!])],
  );
  assert.equal((await sql`SELECT 1 FROM grouping_decisions WHERE article_id=${a.reports[0]!}`).length, 0, "no decision is written for a report left alone");

  // The fact the merge found the report in moved on to another story since: there is no place of its own to put it back in.
  const c = await event(source, [30]);
  const extra = await laterFact(c.storyId, source, 25);
  const d = await event(source, [40]);
  const elsewhere = await event(source, [45]);
  const second = await merge(c.storyId, d.storyId);
  await engineMoves(extra.articleId, extra.factId, d.factId);
  await sql`UPDATE facts SET story_id=${elsewhere.storyId} WHERE id=${extra.factId}`;
  const gone = await undo(second);
  assert.deepEqual([gone.facts, gone.left, gone.moved, gone.astray], [[c.factId], [extra.factId], [], [extra.articleId]]);
  assert.deepEqual(
    (await membersOf(d.factId)).map((m) => m[0]),
    sorted([extra.articleId, d.reports[0]!]),
  );

  // The fact already holds the report in another role (a mention): the row is not written over.
  const e = await event(source, [30, 28]);
  const f = await event(source, [40]);
  const third = await merge(e.storyId, f.storyId);
  await engineMoves(e.reports[0]!, e.factId, f.factId);
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${e.factId},${e.reports[0]!},'mention',1)`;
  const held = await undo(third);
  assert.deepEqual([held.moved, held.astray], [[], [e.reports[0]]]);
  assert.deepEqual(
    await membersOf(e.factId),
    [
      [e.reports[0], "mention"],
      [e.reports[1], "report"],
    ].sort(),
  );

  // With nothing but a hand-placed report to come back, the undo is refused as before: a person takes that one out by hand.
  const g = await event(source, [30]);
  const h = await event(source, [40]);
  const fourth = await merge(g.storyId, h.storyId);
  await sql`UPDATE fact_articles SET fact_id=${h.factId},manual=true WHERE fact_id=${g.factId} AND article_id=${g.reports[0]!}`;
  await assert.rejects(undo(fourth), refused("nothing_to_restore"));
  assert.deepEqual([(await membersOf(h.factId)).length, (await mergeRow(fourth)).undone_at], [2, null]);

  // A report the merge found in facts of both stories is a report of both: where it is now is left alone, unnamed.
  const i = await event(source, [30]);
  const j = await event(source, [40]);
  const inBoth = await newReport(source, 38);
  await join(i.factId, inBoth);
  await join(j.factId, inBoth);
  const fifth = await merge(i.storyId, j.storyId);
  await sql`DELETE FROM fact_articles WHERE fact_id=${i.factId} AND article_id=${inBoth}`;
  const both = await undo(fifth);
  assert.deepEqual([both.moved, both.astray], [[], []]);
  assert.deepEqual(
    [(await membersOf(i.factId)).map((m) => m[0]), (await membersOf(j.factId)).map((m) => m[0])],
    [[i.reports[0]], sorted([inBoth, j.reports[0]!])],
  );
});

test("what another merge that still stands brought does not leave with the restored facts; either order of undoing ends the same", async () => {
  const source = await shadowSource();
  // Three single-report stories merged into the second; the re-merge pass then put all three reports in one fact.
  const fused = async (where: "first" | "second" | "third") => {
    const a = await event(source, [30]);
    const b = await event(source, [40]);
    const c = await event(source, [50]);
    const first = await merge(a.storyId, b.storyId);
    const second = await merge(c.storyId, b.storyId);
    const into = { first: a, second: b, third: c }[where].factId;
    for (const x of [a, b, c]) if (x.factId !== into) await engineMoves(x.reports[0]!, x.factId, into);
    return { a, b, c, first, second };
  };
  type Fused = Awaited<ReturnType<typeof fused>>;
  const state = async ({ a, b, c }: Fused) => ({
    facts: [await factsOf(a.storyId), await factsOf(b.storyId), await factsOf(c.storyId)],
    members: [await membersOf(a.factId), await membersOf(b.factId), await membersOf(c.factId)],
    signals: [await signalsOf(a.storyId), await signalsOf(b.storyId), await signalsOf(c.storyId)],
    shown: await projected([a.reports[0]!, b.reports[0]!, c.reports[0]!]),
  });
  const own = ({ a, b, c }: Fused) => ({
    facts: [[a.factId], [b.factId], [c.factId]],
    members: [[[a.reports[0], "report"]], [[b.reports[0], "report"]], [[c.reports[0], "report"]]],
    signals: [[a.reports[0]], [b.reports[0]], [c.reports[0]]],
    shown: { [a.reports[0]!]: a.storyId, [b.reports[0]!]: b.storyId, [c.reports[0]!]: c.storyId },
  });
  const byArticle = (rows: { article: string; from: number; to: number }[]) => [...rows].sort((x, y) => x.article.localeCompare(y.article));

  // All three in the first story's fact, and the older merge undone while the newer stands: the first story takes back
  // its own report only. The third story's report stays the survivor's, in the fact it came in.
  const x = await fused("first");
  const one = await undo(x.first);
  assert.deepEqual(
    [one.facts, byArticle(one.moved), one.astray, one.later],
    [
      [x.a.factId],
      byArticle([
        { article: x.b.reports[0]!, from: x.a.factId, to: x.b.factId },
        { article: x.c.reports[0]!, from: x.a.factId, to: x.c.factId },
      ]),
      [],
      [],
    ],
  );
  assert.deepEqual(await state(x), {
    facts: [[x.a.factId], [x.b.factId, x.c.factId].sort((m, n) => m - n), []],
    members: own(x).members,
    signals: [[x.a.reports[0]], sorted([x.b.reports[0]!, x.c.reports[0]!]), []],
    shown: { [x.a.reports[0]!]: x.a.storyId, [x.b.reports[0]!]: x.b.storyId, [x.c.reports[0]!]: x.b.storyId },
  });
  const two = await undo(x.second);
  assert.deepEqual([two.facts, two.moved, two.astray], [[x.c.factId], [], []]);
  assert.deepEqual(await state(x), own(x));

  // The other facts (the survivor's own among them) and the other order end the same: every story with its own fact,
  // report, evidence and page.
  for (const [where, order] of [
    ["first", "newer"],
    ["second", "older"],
    ["second", "newer"],
    ["third", "older"],
    ["third", "newer"],
  ] as const) {
    const y = await fused(where);
    for (const mergeId of order === "older" ? [y.first, y.second] : [y.second, y.first])
      assert.deepEqual((await undo(mergeId)).astray, [], `${where} ${order}`);
    assert.deepEqual(await state(y), own(y), `${where} ${order}`);
  }

  // The fact the standing merge brought the report in has left the survivor: the report goes with the fact it is in, and is named.
  const z = await fused("first");
  const elsewhere = await event(source, [45]);
  await sql`UPDATE facts SET story_id=${elsewhere.storyId} WHERE id=${z.c.factId}`;
  const named = await undo(z.first);
  assert.deepEqual([named.moved, named.astray], [[{ article: z.b.reports[0], from: z.a.factId, to: z.b.factId }], [z.c.reports[0]]]);
});

test("this merge's row decides for the reports it names; of the other merges into the survivor only later ones are asked", async () => {
  const source = await shadowSource();
  // While the first story was merged into the second, the engine moved its report into the fact of a third story,
  // which was then merged into the second too: both rows name the report, the later one as the third story's.
  const twice = async (second: boolean) => {
    const a = await event(source, [30]);
    const extra = second ? await laterFact(a.storyId, source, 25) : null;
    const b = await event(source, [40]);
    const c = await event(source, [50]);
    const older = await merge(a.storyId, b.storyId);
    await engineMoves(a.reports[0]!, a.factId, c.factId);
    const newer = await merge(c.storyId, b.storyId);
    assert.ok((await mergeRow(newer)).members.some((m) => m.side === "from" && m.article === a.reports[0] && m.fact === c.factId));
    return { a, b, c, extra, older, newer };
  };
  const reportsOf = async (factId: number) => (await membersOf(factId)).map((m) => m[0]);
  for (const second of [false, true]) {
    // The older merge undone while the newer stands: its own row says whose the report is. It goes back, named.
    const x = await twice(second);
    const own = [x.a.reports[0]!, ...(x.extra ? [x.extra.articleId] : [])];
    // Tried first, only the older merge's undo names the report: it is not in that merge's fact now.
    const tried = [];
    for (const mergeId of [x.older, x.newer])
      tried.push((await undoStoryMerge({ mergeId, reason: "", actor: "admin:8", dryRun: true })).moved.map((m) => m.article));
    assert.deepEqual(tried, [[x.a.reports[0]], []]);
    const one = await undo(x.older);
    assert.deepEqual([one.moved, one.astray, one.later], [[{ article: x.a.reports[0], from: x.c.factId, to: x.a.factId }], [], []]);
    assert.deepEqual(
      [await reportsOf(x.a.factId), await reportsOf(x.b.factId), await reportsOf(x.c.factId)],
      [[x.a.reports[0]], [x.b.reports[0]], [x.c.reports[0]]],
    );
    assert.deepEqual([await signalsOf(x.a.storyId), await signalsOf(x.b.storyId)], [sorted(own), sorted([x.b.reports[0]!, x.c.reports[0]!])]);
    assert.deepEqual(await projected([...own, x.b.reports[0]!, x.c.reports[0]!]), {
      ...Object.fromEntries(own.map((id) => [id, x.a.storyId])),
      [x.b.reports[0]!]: x.b.storyId,
      [x.c.reports[0]!]: x.b.storyId,
    });
    assert.equal((await lastDecision(x.a.reports[0]!)).verdict, "merge-undo");
    // The newer merge undone after it takes back its own report only.
    const two = await undo(x.newer);
    assert.deepEqual([two.facts, two.moved, two.astray], [[x.c.factId], [], []]);
    assert.deepEqual(await projected([x.a.reports[0]!, x.b.reports[0]!, x.c.reports[0]!]), {
      [x.a.reports[0]!]: x.a.storyId,
      [x.b.reports[0]!]: x.b.storyId,
      [x.c.reports[0]!]: x.c.storyId,
    });
  }
  // The newer merge undone first: its row names the report in the third story's fact, and there it stays. The first
  // story's only report is in a third story then, so the older merge has nothing to restore.
  const y = await twice(false);
  const newerFirst = await undo(y.newer);
  assert.deepEqual([newerFirst.facts, newerFirst.moved, newerFirst.astray], [[y.c.factId], [], []]);
  assert.deepEqual(await reportsOf(y.c.factId), sorted([y.a.reports[0]!, y.c.reports[0]!]));
  await assert.rejects(undo(y.older), refused("nothing_to_restore"));
  // The way back: the newer merge made again, the older undone first, then the newer.
  const again = await merge(y.c.storyId, y.b.storyId);
  const back = await undo(y.older);
  assert.deepEqual([back.moved, back.astray], [[{ article: y.a.reports[0], from: y.c.factId, to: y.a.factId }], []]);
  assert.deepEqual(
    [(await undo(again)).facts, await reportsOf(y.a.factId), await reportsOf(y.b.factId), await reportsOf(y.c.factId)],
    [[y.c.factId], [y.a.reports[0]], [y.b.reports[0]], [y.c.reports[0]]],
  );
  assert.deepEqual(await projected([y.a.reports[0]!, y.b.reports[0]!, y.c.reports[0]!]), {
    [y.a.reports[0]!]: y.a.storyId,
    [y.b.reports[0]!]: y.b.storyId,
    [y.c.reports[0]!]: y.c.storyId,
  });

  // An earlier merge into the survivor is not asked: what it brought and the survivor still held was the survivor's
  // when this merge was made, and is in this merge's row; what had left by then is no longer the survivor's. Such a
  // report, back from a third story in a fact this merge moved, goes with that fact like any report that joined it.
  const d = await event(source, [60]);
  const e = await event(source, [55]);
  const f = await event(source, [40]);
  const earlier = await merge(d.storyId, f.storyId);
  assert.ok((await mergeRow(earlier)).members.some((m) => m.side === "from" && m.article === d.reports[0]));
  await engineMoves(d.reports[0]!, d.factId, e.factId);
  const g = await event(source, [30]);
  const later = await merge(g.storyId, f.storyId);
  assert.ok(!(await mergeRow(later)).members.some((m) => m.article === d.reports[0]));
  await engineMoves(d.reports[0]!, e.factId, g.factId);
  const out = await undo(later);
  assert.deepEqual([out.facts, out.moved, out.astray], [[g.factId], [], []]);
  assert.deepEqual(await reportsOf(g.factId), sorted([d.reports[0]!, g.reports[0]!]));
  assert.deepEqual(await projected([d.reports[0]!, g.reports[0]!]), { [d.reports[0]!]: g.storyId, [g.reports[0]!]: g.storyId });
});

test("a report with a place on each side now goes back to a fact of its own that lacks it, or is named", async () => {
  const source = await shadowSource();
  // The merge found the report in two facts of the merged story; one of the two memberships was moved across since.
  const a = await event(source, [30]);
  const second = await laterFact(a.storyId, source, 25);
  await join(second.factId, a.reports[0]!);
  const b = await event(source, [40]);
  const first = await merge(a.storyId, b.storyId);
  await engineMoves(a.reports[0]!, second.factId, b.factId);
  const back = await undo(first);
  assert.deepEqual([back.moved, back.astray], [[{ article: a.reports[0], from: b.factId, to: second.factId }], []]);
  assert.deepEqual(
    [(await membersOf(a.factId)).map((m) => m[0]), (await membersOf(second.factId)).map((m) => m[0]), (await membersOf(b.factId)).map((m) => m[0])],
    [[a.reports[0]], sorted([a.reports[0]!, second.articleId]), [b.reports[0]]],
  );

  // The merge found it in one fact, which still holds it; it has a second place in the survivor's fact since. Nothing
  // of its own lacks it: it stays in both stories, and the result says so.
  const c = await event(source, [30]);
  const d = await event(source, [40]);
  const third = await merge(c.storyId, d.storyId);
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${d.factId},${c.reports[0]!},'report',1)`;
  const both = await undo(third);
  assert.deepEqual([both.facts, both.moved, both.astray], [[c.factId], [], [c.reports[0]]]);
  assert.deepEqual(
    [(await membersOf(c.factId)).map((m) => m[0]), (await membersOf(d.factId)).map((m) => m[0])],
    [[c.reports[0]], sorted([c.reports[0]!, d.reports[0]!])],
  );
});

test("what the surviving story gained since is told by the record, not by dates; several merges into one story are undone in any order", async () => {
  const source = await shadowSource();
  const a = await event(source, [60, 4]);
  const b = await event(source, [50, 10]);
  const c = await event(source, [55, 6]);
  // The third story began before any evidence it still holds (a report of it was taken out): its own time says so.
  await sql`UPDATE stories SET first_report_at=${ago(70)} WHERE id=${c.storyId}`;
  const first = await merge(a.storyId, b.storyId);
  // A fact founded in the merged story for an old report: its date is the report's, earlier than the merge.
  const founded = await laterFact(b.storyId, source, 12);
  await sql`UPDATE facts SET created_at=${ago(12)} WHERE id=${founded.factId}`;
  const second = await merge(c.storyId, b.storyId);
  // The first merge undone while the second stands: the fact founded since is named, the facts the second brought are not.
  const one = await undo(first);
  assert.deepEqual([one.facts, one.later], [[a.factId], [founded.factId]]);
  const times = async (id: number) => [(await storyRow(id)).first_report_at?.getTime(), (await storyRow(id)).latest_at?.getTime()];
  // The survivor keeps the times of the merge that stands and gives back those of the one undone.
  assert.deepEqual(await times(b.storyId), [ago(70).getTime(), ago(6).getTime()]);
  // To the second merge that fact was the survivor's own: its record names it.
  const two = await undo(second);
  assert.deepEqual([two.facts, two.later], [[c.factId], []]);
  // Both undone, oldest first: the survivor's times are its own again (the second merge had found it widened by the first).
  assert.deepEqual(await times(b.storyId), [ago(50).getTime(), ago(10).getTime()]);
  assert.deepEqual(
    [await times(a.storyId), await times(c.storyId)],
    [
      [ago(60).getTime(), ago(4).getTime()],
      [ago(70).getTime(), ago(6).getTime()],
    ],
  );

  // The other order comes to the same.
  const d = await event(source, [60, 4]);
  const e = await event(source, [50, 10]);
  const f = await event(source, [55, 6]);
  const third = await merge(d.storyId, e.storyId);
  const fourth = await merge(f.storyId, e.storyId);
  await undo(fourth);
  assert.deepEqual(await times(e.storyId), [ago(60).getTime(), ago(4).getTime()]);
  await undo(third);
  assert.deepEqual(await times(e.storyId), [ago(50).getTime(), ago(10).getTime()]);
});

test("the admin's undo answers in words; the report's page lists its story's merges", async () => {
  const source = await shadowSource();
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const mergeId = await merge(a.storyId, b.storyId);
  const chain = await contentChain(b.reports[0]!);
  assert.deepEqual(
    chain!.storyMerges.map((m) => [m.id, m.from, m.into, m.reports, m.undoneAt, m.undo]),
    [[mergeId, a.storyId, b.storyId, 1, null, null]],
  );
  assert.equal(await undoStoryMergeAsAdmin("987654321", "合成", "admin:8"), null);
  // An address that names no merge is not found either, and reaches no query: the number is read as written.
  for (const id of ["NaN", "0", "-1", "1.5", "", ` ${mergeId}`, `0x${mergeId.toString(16)}`, `${mergeId}e0`, `0${mergeId}`])
    assert.equal(await undoStoryMergeAsAdmin(id, "合成：并错了", "admin:8"), null, id);
  assert.equal((await mergeRow(mergeId)).undone_at, null);
  await assert.rejects(undoStoryMergeAsAdmin(String(mergeId), "", "admin:8"), (error: unknown) => error instanceof Conflict && /原因/.test(error.message));
  const done = await undoStoryMergeAsAdmin(String(mergeId), "合成：并错了", "admin:8");
  assert.deepEqual(done!.facts, [a.factId]);
  await assert.rejects(
    undoStoryMergeAsAdmin(String(mergeId), "合成：再撤一次", "admin:8"),
    (error: unknown) => error instanceof Conflict && /已经撤销/.test(error.message),
  );
  // The restored story's report lists the undone merge too, with what the undo did.
  const [undone] = (await contentChain(a.reports[0]!))!.storyMerges;
  assert.ok(undone!.undoneAt);
  assert.deepEqual(undone!.undo, { facts: [a.factId], left: [], later: [], signals: 1, moved: [], astray: [] });
});

test("a dry run does the whole undo and keeps none of it; the operator's script lists, tries and applies", async () => {
  const source = await shadowSource();
  // Two older stories, merged last: the newest merge is not the one of the newest stories.
  const older = [await event(source, [30]), await event(source, [40])] as const;
  const a = await event(source, [30]);
  const b = await event(source, [40]);
  const mergeId = await merge(a.storyId, b.storyId);
  const newest = await merge(older[0].storyId, older[1].storyId);
  await sql`DELETE FROM pgboss.job WHERE name=${QUEUES.digest}`;
  const state = async () => ({
    row: await mergeRow(mergeId),
    stories: [await storyRow(a.storyId), await storyRow(b.storyId)],
    facts: [await factsOf(a.storyId), await factsOf(b.storyId)],
    signals: [await signalsOf(a.storyId), await signalsOf(b.storyId)],
    projected: await projected([...a.reports, ...b.reports]),
    audits: await undoAudits(a.storyId),
    jobs: await digestJobs(),
  });
  const merged = await state();
  const would = { mergeId, from: a.storyId, into: b.storyId, facts: [a.factId], left: [], later: [], signals: 1, moved: [], astray: [], republished: 2 };

  // No reason is asked of a dry run: it writes nothing.
  assert.deepEqual(await undoStoryMerge({ mergeId, reason: "", actor: "admin:8", dryRun: true }), would);
  assert.deepEqual(await state(), merged);

  const listed = await operator("--story", String(b.storyId));
  assert.equal(listed.code, 0);
  assert.match(
    listed.stdout,
    new RegExp(
      `^- #${mergeId}｜事件 ${a.storyId}《[^》]+》并入事件 ${b.storyId}《[^》]+》｜[^｜]+ admin:7｜挪了 1 个事实、1 篇报道｜原因：合成：同一件事$`,
      "m",
    ),
  );
  // With no story named, the newest merges of all, newest first.
  const listing = async (limit: number) =>
    (await operator("--limit", String(limit))).stdout
      .split("\n")
      .filter((line) => line.startsWith("- #"))
      .map((line) => line.split("｜")[0]);
  assert.deepEqual([await listing(1), await listing(2)], [[`- #${newest}`], [`- #${newest}`, `- #${mergeId}`]]);

  const tried = await operator("--undo", String(mergeId));
  assert.deepEqual([tried.code, JSON.parse(tried.stdout)], [0, { mode: "dry-run", ...would }]);
  assert.deepEqual(await state(), merged);
  // To apply, the script wants a reason and a name; without them it writes nothing.
  for (const args of [["--apply"], ["--apply", "--reason", "合成"], ["--apply", "--actor", "codex"], ["--apply", "--reason", " ", "--actor", "codex"]])
    assert.equal((await operator("--undo", String(mergeId), ...args)).code, 2);
  assert.equal((await operator("--undo", "abc")).code, 2);
  assert.equal((await operator("--reason", "合成")).code, 2);
  // The system's own name undoes nothing, on a dry run either.
  assert.equal((await operator("--undo", String(mergeId), "--reason", "合成", "--actor", "grouping", "--apply")).code, 2);
  assert.equal((await operator("--undo", String(mergeId), "--actor", "grouping")).code, 2);
  assert.deepEqual(await state(), merged);

  const done = await operator("--undo", String(mergeId), "--reason", "合成：并错了", "--actor", "codex", "--apply");
  assert.deepEqual([done.code, JSON.parse(done.stdout)], [0, { mode: "apply", ...would }]);
  const undone = await state();
  assert.deepEqual(
    [undone.row.undone_by, undone.row.undo_reason, undone.facts, undone.audits, undone.jobs],
    ["codex", "合成：并错了", [[a.factId], [b.factId]], 1, 2],
  );
  assert.equal(undone.stories[0]!.merged_into, null);
  assert.match(
    (await operator("--story", String(a.storyId))).stdout,
    /｜已撤销：[^｜]+ codex（合成：并错了）｜撤销时：还原 1 个事实，放回 0 篇被系统挪过的报道，0 篇没放回，合并后新增的事实 0 个留在原事件$/m,
  );

  // What cannot be undone is said, with exit code 1, on a dry run as on a real one.
  const again = await operator("--undo", String(mergeId));
  assert.deepEqual([again.code, JSON.parse(again.stdout)], [1, { mode: "dry-run", refused: "already_undone" }]);
  const missing = await operator("--undo", "987654321", "--reason", "合成", "--actor", "codex", "--apply");
  assert.deepEqual([missing.code, JSON.parse(missing.stdout)], [1, { mode: "apply", refused: "merge_missing" }]);
});
