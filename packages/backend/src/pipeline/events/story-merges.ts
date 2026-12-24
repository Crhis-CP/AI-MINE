// The record of story merges and their undo (TASK-1041 step 3).
//
// A merge moves every fact and all heat evidence of one story into another and leaves the old address as an alias
// (events/merge.ts mergeStoryInto, called by an editor and by the grouping engine). Each merge writes one row of
// events.story_merges in its own transaction: the facts it moved and those the surviving story held itself, the reports
// of both with the fact each was in, the heat evidence the merged story held, and both stories' times. The undo decides
// what goes back from that row. Of the other rows it reads those of the merges into the same survivor: the ones that
// still stand for the reports they brought (later merges only), the facts they moved (not told as gained since) and
// their times, and the first one, undone or not, for the times the survivor had of its own.
//
// What an undo does, in one transaction under the membership lock:
//  - the facts the merge moved that are still in the surviving story go back, with the reports they hold now (a report
//    that joined one of them since goes with its fact); facts moved on or deleted since stay where they are;
//  - a report the records name on one side that now sits in a fact of the other (while the stories were one the
//    grouping engine may have moved it: the hourly re-merge moves a single report, a regrouped report is placed anew)
//    goes back to the fact its record names, and the result names it (`moved`). This merge's row decides for every
//    report it names. For a report it does not name, the rows of the later merges into the surviving story that
//    still stand are asked: what such a merge brought stays with the survivor and does not leave with the restored
//    facts. A report is left where it is and named (`astray`) when a person placed it there, or it has no fact of
//    its own side to go back to;
//  - heat evidence follows its report: to the restored story when the report is in a restored fact, to both when it is
//    in facts of both, and for a discussion post (in no fact) by the fact it was last tied to, else by where it was
//    before the merge;
//  - the merged story is live again under its own address (the alias goes); the surviving story's times fall back to
//    what they were before anything was merged into it, widened by the merges into it that still stand and by the
//    evidence it keeps (so the order in which several merges into one story are undone does not matter);
//  - both stories' texts are fenced until their digests are rewritten (version and updated_at move, as in a merge),
//    every report of both is republished, and the withdrawal capture runs before and after: a report a withdrawal
//    holds stays held wherever it goes.
// It refuses, changing nothing, when the merged story no longer points at this merge's survivor, when the survivor has
// itself been merged since (undo that merge first), when nothing with a report would come back, or when the survivor
// would be left without one.
//
// An undone merge is a person's decision that the two are different events. The system does not merge them again by
// itself: the record is read before every automatic merge, before a pair is put to the story judge, and before the
// hourly re-merge moves a single report of one into a fact of the other (once when it pairs them, once more under the
// membership lock when it moves). Only a person merges them again. A report that arrives or is grouped again is still
// judged on its own as before.
// No import of the engine being replaced.
import { audit } from "../../admin/auth.ts";
import { type Db, sql } from "../../db.ts";
import { captureEventWithdrawal, recordDecision } from "../../events/grouping-store.ts";
import { invalidateHistoricalBackgrounds } from "../../events/historical-background-store.ts";
import { enqueueJob as enqueue } from "../../jobs/module-queues.ts";
import { QUEUES } from "../../jobs/queue.ts";
import { publishArticleTx } from "../../publication/publish.ts";

export type StoryMergeRefusal =
  | "no_reason"
  | "merge_missing"
  | "already_undone"
  /** The merged story no longer points at this merge's surviving story. */
  | "moved_on"
  /** The surviving story has been merged into another since: undo that merge first. */
  | "survivor_merged"
  /** None of the facts the merge moved is still in the surviving story with a report. */
  | "nothing_to_restore"
  /** Every report of the surviving story came with this merge: undone, it would be an event without a report. */
  | "survivor_emptied";

export class StoryMergeRefused extends Error {
  readonly refusal: StoryMergeRefusal;
  constructor(refusal: StoryMergeRefusal) {
    super(`story merge undo refused: ${refusal}`);
    this.name = "StoryMergeRefused";
    this.refusal = refusal;
  }
}

/** A report of one of the two stories as a merge found it: its side, the fact it was in and its role there. */
export interface StoryMergeMember {
  side: "from" | "into";
  fact: number;
  article: string;
  role: "primary" | "report";
}

/**
 * Writes the merge's row. Called by the merge in its transaction, once the facts are moved (`facts`) and the heat
 * evidence is copied (`kept`: the reports whose row the surviving story took), and before the merged story's own
 * evidence is deleted and the surviving story's times are widened: the row reads both as they still are.
 */
export async function recordStoryMerge(
  tx: Db,
  input: { from: number; into: number; actor: string; reason: string; facts: number[]; kept: string[] },
): Promise<number> {
  const own = (await tx<{ id: number }[]>`SELECT id FROM facts WHERE story_id = ${input.into} AND id <> ALL(${input.facts}::bigint[]) ORDER BY id`).map((row) =>
    Number(row.id),
  );
  const [row] = await tx<{ id: number }[]>`
    INSERT INTO events.story_merges (from_story, into_story, actor, reason, facts, into_facts, members, signals,
      from_first_report_at, from_latest_at, into_first_report_at, into_latest_at)
    SELECT ${input.from}, ${input.into}, ${input.actor}, ${input.reason}, ${input.facts}::bigint[], ${own}::bigint[],
      coalesce((SELECT jsonb_agg(jsonb_build_object('side', CASE WHEN fa.fact_id = ANY(${input.facts}::bigint[]) THEN 'from' ELSE 'into' END,
          'fact', fa.fact_id, 'article', fa.article_id, 'role', fa.role) ORDER BY fa.fact_id, fa.article_id)
        FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id WHERE f.story_id = ${input.into} AND fa.role IN ('primary', 'report')), '[]'::jsonb),
      coalesce((SELECT jsonb_agg(jsonb_build_object('article_id', ss.article_id, 'participant_key', ss.participant_key, 'source_id', ss.source_id,
          'kind', ss.kind, 'observed_at', ss.observed_at, 'kept', ss.article_id = ANY(${input.kept}::text[])) ORDER BY ss.article_id)
        FROM story_signals ss WHERE ss.story_id = ${input.from}), '[]'::jsonb),
      old.first_report_at, old.latest_at, st.first_report_at, st.latest_at
    FROM stories st JOIN stories old ON old.id = ${input.from} WHERE st.id = ${input.into}
    RETURNING id`;
  return Number(row!.id);
}

/** The name the grouping engine merges under. */
export const SYSTEM_ACTOR = "grouping";

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * The pairs of live stories a person took apart: for each undone merge, the stories its two sides live in now (a
 * story merged on since counts as the one it went into). Keys as `low:high`.
 */
export async function separatedPairs(db: Db = sql): Promise<Set<string>> {
  const rows = await db<{ a: number; b: number }[]>`
    WITH RECURSIVE up(merge_id, side, story, hops) AS (
      SELECT u.id, s.side, s.story, 0 FROM events.story_merges u
        CROSS JOIN LATERAL (VALUES (1, u.from_story), (2, u.into_story)) AS s(side, story) WHERE u.undone_at IS NOT NULL
      UNION ALL
      SELECT up.merge_id, up.side, st.merged_into, up.hops + 1 FROM up JOIN stories st ON st.id = up.story
        WHERE st.merged_into IS NOT NULL AND up.hops < 20),
    live AS (SELECT DISTINCT ON (merge_id, side) merge_id, side, story FROM up ORDER BY merge_id, side, hops DESC)
    SELECT x.story AS a, y.story AS b FROM live x JOIN live y ON y.merge_id = x.merge_id AND x.side = 1 AND y.side = 2
    WHERE x.story <> y.story`;
  return new Set(rows.map((row) => pairKey(Number(row.a), Number(row.b))));
}

/** Whether a person took these two live stories apart (an undone merge whose sides now live in them). */
export async function keptApart(db: Db, a: number, b: number): Promise<boolean> {
  return (await separatedPairs(db)).has(pairKey(a, b));
}

export const separated = (pairs: ReadonlySet<string>, a: number, b: number) => pairs.has(pairKey(a, b));

/** What an undo did, as its row keeps it. */
export interface StoryMergeUndoRecord {
  /** The facts moved back, and those the merge had moved that were no longer in the surviving story. */
  facts: number[];
  left: number[];
  /**
   * Facts with a report in the surviving story that the merge's row does not name (founded there since) and no other
   * standing merge brought. They stay with it: the row cannot say which of the two events they belong to. For a person
   * to look at.
   */
  later: number[];
  /** Heat evidence rows the restored story holds again. */
  signals: number;
  /** Reports put back in the fact their record names, from the fact of the other side the system had moved them to. */
  moved: { article: string; from: number; to: number }[];
  /** Reports the records name on one side that sit in a fact of the other and were left there (see the file head). For a person to look at. */
  astray: string[];
}

export interface StoryMergeUndone extends StoryMergeUndoRecord {
  mergeId: number;
  from: number;
  into: number;
  /** Reports republished: every report of the two stories. */
  republished: number;
}

export interface StoryMergeEntry {
  id: number;
  from: number;
  fromTitle: string | null;
  into: number;
  intoTitle: string | null;
  actor: string;
  reason: string;
  mergedAt: Date;
  /** Facts the merge moved, and the reports the merged story held then (none: an emptied story's address was redirected). */
  facts: number;
  reports: number;
  undoneAt: Date | null;
  undoneBy: string | null;
  undoReason: string | null;
  undo: StoryMergeUndoRecord | null;
}

/** The merges these stories took part in, on either side, newest first; with null, the newest merges of all. */
export async function storyMergeLog(storyIds: number[] | null, db: Db = sql, limit = 50): Promise<StoryMergeEntry[]> {
  if (storyIds && !storyIds.length) return [];
  const rows = await db<
    {
      id: number;
      from_story: number;
      from_title: string | null;
      into_story: number;
      into_title: string | null;
      actor: string;
      reason: string;
      merged_at: Date;
      facts: number[];
      members: StoryMergeMember[];
      undone_at: Date | null;
      undone_by: string | null;
      undo_reason: string | null;
      undo_result: StoryMergeUndoRecord | null;
    }[]
  >`
    SELECT u.id, u.from_story, f.title AS from_title, u.into_story, i.title AS into_title, u.actor, u.reason, u.merged_at,
      u.facts, u.members, u.undone_at, u.undone_by, u.undo_reason, u.undo_result
    FROM events.story_merges u LEFT JOIN stories f ON f.id = u.from_story LEFT JOIN stories i ON i.id = u.into_story
    WHERE ${storyIds === null}::boolean OR u.from_story = ANY(${storyIds ?? []}::bigint[]) OR u.into_story = ANY(${storyIds ?? []}::bigint[])
    ORDER BY u.id DESC LIMIT ${limit}`;
  return rows.map((row) => ({
    id: Number(row.id),
    from: Number(row.from_story),
    fromTitle: row.from_title,
    into: Number(row.into_story),
    intoTitle: row.into_title,
    actor: row.actor,
    reason: row.reason,
    mergedAt: row.merged_at,
    facts: row.facts.length,
    reports: row.members.filter((member) => member.side === "from").length,
    undoneAt: row.undone_at,
    undoneBy: row.undone_by,
    undoReason: row.undo_reason,
    undo: row.undo_result,
  }));
}

/** Every report of a story: the members of its facts and the reports it holds heat evidence of. */
async function reportsIn(db: Db, storyId: number): Promise<string[]> {
  const rows = await db<{ article_id: string }[]>`
    SELECT fa.article_id FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id WHERE f.story_id = ${storyId}
    UNION SELECT article_id FROM story_signals WHERE story_id = ${storyId} ORDER BY article_id`;
  return rows.map((row) => row.article_id);
}

/**
 * Puts the reports back that sit on the wrong side now that the facts are back. Whose a report is, the records say:
 * this merge's row names the reports of both stories and decides for every report it names; a report it does not
 * name, which a later merge into the surviving story brought and that merge still stands, is the survivor's (that
 * row names the fact it came in). A report found on one side only that now has a report's place in a fact of the other
 * goes back to a fact its side's record names (as that fact's primary report only if it was and the fact has none
 * now), with a grouping decision that says so. Left where it is (astray): a membership a person made, a report in
 * several facts of the other side, and a report with no fact of its own side to go back to (gone, moved to a third
 * story, or holding it already).
 */
async function rehome(
  tx: Db,
  input: { mergeId: number; from: number; into: number; members: StoryMergeMember[] },
): Promise<Pick<StoryMergeUndoRecord, "moved" | "astray">> {
  const { mergeId, from, into } = input;
  const moved: StoryMergeUndoRecord["moved"] = [],
    astray: string[] = [];
  // This merge's row names every report either story held when it was made, so it speaks for those. The merges into
  // the survivor made after it that still stand speak only for the reports this row does not name: the ones they
  // brought. An earlier merge has nothing to add (what it brought was the survivor's by the time of this one).
  const named = new Set(input.members.map((member) => member.article));
  const standing = await tx<{ members: StoryMergeMember[] }[]>`
    SELECT members FROM events.story_merges WHERE into_story = ${into} AND undone_at IS NULL AND id > ${mergeId} ORDER BY id`;
  const members: StoryMergeMember[] = [
    ...input.members,
    ...standing.flatMap((other) =>
      other.members.filter((member) => member.side === "from" && !named.has(member.article)).map((member) => ({ ...member, side: "into" as const })),
    ),
  ];
  const articles = [...new Set(members.map((member) => member.article))].sort();
  if (!articles.length) return { moved, astray };
  const places = await tx<{ article_id: string; fact_id: number; story_id: number; manual: boolean }[]>`
    SELECT fa.article_id, fa.fact_id, f.story_id, fa.manual FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id
    WHERE fa.article_id = ANY(${articles}::text[]) AND fa.role IN ('primary', 'report') AND f.story_id IN (${from}, ${into})
    ORDER BY fa.article_id, fa.fact_id`;
  const homes = await tx<{ id: number; story_id: number }[]>`
    SELECT id, story_id FROM facts WHERE id = ANY(${[...new Set(members.map((member) => member.fact))]}::bigint[])`;
  const storyOf = new Map(homes.map((row) => [Number(row.id), Number(row.story_id)]));
  for (const article of articles) {
    const found = members.filter((member) => member.article === article);
    const side = found[0]!.side;
    // The records name it in both stories: it is a report of both.
    if (found.some((member) => member.side !== side)) continue;
    const own = side === "from" ? from : into;
    const now = places.filter((place) => place.article_id === article);
    const across = now.filter((place) => Number(place.story_id) !== own);
    if (!across.length) continue;
    const holding = new Set(now.filter((place) => Number(place.story_id) === own).map((place) => Number(place.fact_id)));
    const home = found.find((member) => storyOf.get(member.fact) === own && !holding.has(member.fact));
    const place = across.length === 1 ? across[0]! : null;
    if (!home || !place || place.manual) {
      astray.push(article);
      continue;
    }
    const [primary] = await tx`SELECT 1 FROM fact_articles WHERE fact_id = ${home.fact} AND role = 'primary'`;
    const [row] = await tx<{ input_revision: number | null }[]>`
      UPDATE fact_articles fa SET fact_id = ${home.fact}, role = ${home.role === "primary" && !primary ? "primary" : "report"}
      WHERE fa.fact_id = ${place.fact_id} AND fa.article_id = ${article} AND NOT fa.manual AND fa.role IN ('primary', 'report')
        AND NOT EXISTS (SELECT 1 FROM fact_articles held WHERE held.fact_id = ${home.fact} AND held.article_id = ${article})
      RETURNING fa.input_revision`;
    if (!row) {
      astray.push(article);
      continue;
    }
    const fromFact = Number(place.fact_id);
    await recordDecision(
      tx,
      article,
      home.fact,
      own,
      "merge-undo",
      [],
      null,
      row.input_revision === null ? undefined : { revision: row.input_revision, manifest: { version: 1, mergeUndo: { mergeId, fromFactId: fromFact } } },
    );
    moved.push({ article, from: fromFact, to: home.fact });
  }
  return { moved, astray };
}

/** Carries a dry run's result out of the transaction it rolls back. */
class DryRun extends Error {
  readonly result: StoryMergeUndone;
  constructor(result: StoryMergeUndone) {
    super("dry run");
    this.result = result;
  }
}

/**
 * Undoes one merge by its row. Throws StoryMergeRefused, having changed nothing, when it cannot (see the file head).
 * A dry run does the whole undo and rolls it back: what it returns, or refuses with, is what the undo would do now.
 * `actor` is the person undoing: an undo is never the system's own act.
 */
export async function undoStoryMerge(input: { mergeId: number; reason: string; actor: string; dryRun?: boolean }): Promise<StoryMergeUndone> {
  if (input.actor.trim() === SYSTEM_ACTOR || !input.actor.trim()) throw new Error("a story merge is undone by a person, under their own name");
  try {
    return await undoInTransaction(input);
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    throw error;
  }
}

function undoInTransaction(input: { mergeId: number; reason: string; actor: string; dryRun?: boolean }): Promise<StoryMergeUndone> {
  const { mergeId, actor } = input;
  const reason = input.reason.trim();
  if (!reason && !input.dryRun) throw new StoryMergeRefused("no_reason");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('withdrawal-membership'))`;
    const [entry] = await tx<
      { from_story: number; into_story: number; facts: number[]; into_facts: number[]; members: StoryMergeMember[]; undone_at: Date | null }[]
    >`SELECT from_story, into_story, facts, into_facts, members, undone_at FROM events.story_merges WHERE id = ${mergeId} FOR UPDATE`;
    if (!entry) throw new StoryMergeRefused("merge_missing");
    if (entry.undone_at) throw new StoryMergeRefused("already_undone");
    const from = Number(entry.from_story),
      into = Number(entry.into_story);
    const stories = await tx<{ id: number; public_id: string; merged_into: number | null }[]>`
      SELECT id, public_id::text, merged_into FROM stories WHERE id IN (${from}, ${into}) ORDER BY id FOR UPDATE`;
    const merged = stories.find((s) => Number(s.id) === from),
      survivor = stories.find((s) => Number(s.id) === into);
    if (!merged || !survivor || merged.merged_into === null || Number(merged.merged_into) !== into) throw new StoryMergeRefused("moved_on");
    if (survivor.merged_into !== null) throw new StoryMergeRefused("survivor_merged");

    // Everyone in the surviving story, before anything moves: a withdrawal of it holds them wherever they go.
    const before = await reportsIn(tx, into);
    for (const articleId of before) await captureEventWithdrawal(tx, articleId);

    const recorded = entry.facts.map(Number),
      own = entry.into_facts.map(Number);
    const facts = (
      await tx<
        { id: number }[]
      >`UPDATE facts SET story_id = ${from}, updated_at = now() WHERE id = ANY(${recorded}::bigint[]) AND story_id = ${into} RETURNING id`
    )
      .map((row) => Number(row.id))
      .sort((x, y) => x - y);
    const { moved, astray } = await rehome(tx, { mergeId, from, into, members: entry.members });
    const [back] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM fact_articles WHERE fact_id = ANY(${facts}::bigint[]) AND role IN ('primary', 'report')`;
    if (!back!.n) throw new StoryMergeRefused("nothing_to_restore");
    const [stay] = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id WHERE f.story_id = ${into} AND fa.role IN ('primary', 'report')`;
    if (!stay!.n) throw new StoryMergeRefused("survivor_emptied");

    // Heat evidence follows its report (see the file head). `tied` is the fact a discussion post was last tied to.
    const rows = await tx<{ article_id: string; back: boolean; stays: boolean; tied_back: boolean; tied_stays: boolean; was: boolean | null }[]>`
      SELECT ss.article_id,
        EXISTS (SELECT 1 FROM fact_articles fa WHERE fa.article_id = ss.article_id AND fa.fact_id = ANY(${facts}::bigint[]) AND fa.role IN ('primary', 'report')) AS back,
        EXISTS (SELECT 1 FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id
          WHERE fa.article_id = ss.article_id AND f.story_id = ${into} AND fa.role IN ('primary', 'report')) AS stays,
        coalesce(tie.fact_id = ANY(${facts}::bigint[]), false) AS tied_back,
        coalesce((SELECT f.story_id = ${into} FROM facts f WHERE f.id = tie.fact_id), false) AS tied_stays,
        (SELECT s.kept FROM events.story_merges u CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(u.signals) AS s(article_id text, kept boolean)
          WHERE u.id = ${mergeId} AND s.article_id = ss.article_id LIMIT 1) AS was
      FROM story_signals ss
      LEFT JOIN LATERAL (SELECT d.fact_id FROM grouping_decisions d WHERE d.article_id = ss.article_id AND d.verdict = 'signal' ORDER BY d.id DESC LIMIT 1) tie ON true
      WHERE ss.story_id = ${into}`;
    const restore: string[] = [],
      remove: string[] = [];
    for (const row of rows) {
      // was: null when the merged story held no evidence of this report, else whether the survivor took its row.
      const toMerged = row.back || (!row.stays && (row.tied_back || (!row.tied_stays && row.was !== null)));
      const keeps = row.stays || (!row.back && !row.tied_back && (row.tied_stays || row.was !== true));
      if (toMerged) restore.push(row.article_id);
      if (!keeps) remove.push(row.article_id);
    }
    // The merged story's own row where the merge recorded one, else the survivor's row as it is now.
    const fromRecord = await tx<{ article_id: string }[]>`
      INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
      SELECT ${from}, s.article_id, s.participant_key, s.source_id, s.kind, s.observed_at
      FROM events.story_merges u CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(u.signals)
        AS s(article_id text, participant_key text, source_id text, kind text, observed_at timestamptz)
      WHERE u.id = ${mergeId} AND s.article_id = ANY(${restore}::text[])
      ON CONFLICT (story_id, article_id) DO NOTHING RETURNING article_id`;
    const fromSurvivor = await tx<{ article_id: string }[]>`
      INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
      SELECT ${from}, article_id, participant_key, source_id, kind, observed_at FROM story_signals
      WHERE story_id = ${into} AND article_id = ANY(${restore}::text[])
      ON CONFLICT (story_id, article_id) DO NOTHING RETURNING article_id`;
    await tx`DELETE FROM story_signals WHERE story_id = ${into} AND article_id = ANY(${remove}::text[])`;

    await tx`UPDATE stories SET merged_into = NULL, version = version + 1, updated_at = now(),
        latest_at = greatest(latest_at, (SELECT max(observed_at) FROM story_signals WHERE story_id = ${from})),
        first_report_at = least(first_report_at, (SELECT min(observed_at) FROM story_signals WHERE story_id = ${from}))
      WHERE id = ${from}`;
    // The survivor's own times are those the first merge into it found; the merges into it that still stand and the
    // evidence it keeps widen them. greatest and least skip nulls.
    await tx`UPDATE stories st SET version = st.version + 1, updated_at = now(),
        latest_at = greatest(base.into_latest_at, rest.latest_at, (SELECT max(observed_at) FROM story_signals WHERE story_id = ${into})),
        first_report_at = least(base.into_first_report_at, rest.first_report_at, (SELECT min(observed_at) FROM story_signals WHERE story_id = ${into}))
      FROM (SELECT into_first_report_at, into_latest_at FROM events.story_merges WHERE into_story = ${into} ORDER BY id LIMIT 1) base,
        (SELECT min(from_first_report_at) AS first_report_at, max(from_latest_at) AS latest_at FROM events.story_merges
          WHERE into_story = ${into} AND undone_at IS NULL AND id <> ${mergeId}) rest
      WHERE st.id = ${into}`;
    await tx`DELETE FROM story_aliases WHERE public_id = ${merged.public_id}::uuid AND story_id = ${into}`;

    const members = [...new Set([...before, ...(await reportsIn(tx, from))])].sort();
    for (const articleId of members) await captureEventWithdrawal(tx, articleId);
    await invalidateHistoricalBackgrounds(members, tx, [merged.public_id, survivor.public_id]);
    for (const articleId of members) await publishArticleTx(tx, articleId);
    for (const storyId of [from, into])
      await enqueue(QUEUES.digest, { lane: "news", storyId, afterCorrection: true }, { singletonKey: `story:${storyId}:correction` }, tx);

    const left = recorded.filter((id) => !facts.includes(id)).sort((x, y) => x - y);
    const later = (
      await tx<{ id: number }[]>`
        SELECT f.id FROM facts f WHERE f.story_id = ${into} AND f.id <> ALL(${[...recorded, ...own]}::bigint[])
          AND EXISTS (SELECT 1 FROM fact_articles fa WHERE fa.fact_id = f.id AND fa.role IN ('primary', 'report'))
          AND NOT EXISTS (SELECT 1 FROM events.story_merges o
            WHERE o.into_story = ${into} AND o.undone_at IS NULL AND o.id <> ${mergeId} AND f.id = ANY(o.facts))
        ORDER BY f.id`
    ).map((row) => Number(row.id));
    const record: StoryMergeUndoRecord = { facts, left, later, signals: fromRecord.length + fromSurvivor.length, moved, astray };
    await tx`UPDATE events.story_merges SET undone_at = now(), undone_by = ${actor}, undo_reason = ${reason}, undo_result = ${tx.json(record as never)}
      WHERE id = ${mergeId}`;
    await audit(actor, "story.merge.undo", `story:${from}`, reason, { into }, { mergeId, stories: [from, into], facts }, undefined, tx);
    const result = { mergeId, from, into, ...record, republished: members.length };
    if (input.dryRun) throw new DryRun(result);
    return result;
  });
}
