// Story convergence in shadow (TASK-1041 step 2): the second look grouping never took. Once an hour the story key
// (story-key.ts) reads the selected cards readers were shown in the last KEY_WINDOW_DAYS and names the pairs of stories
// with a reason to ask whether they are one. Each pair is put, as a trial, to the judge that decides every other
// story merge (events/group.ts consolidate: the two first reports compared by the grouping model and, unless they are
// near-identical, by the review model too), a few pairs a run, and the answer is kept in events.story_questions.
//
// Nothing here changes a story. The judge is handed in as a function that only answers (events/engine.ts wires
// consolidate's dry run, whose model calls are evaluations: an unfinished one never resumes the real merge job).
// Of the tables of events it writes events.story_questions alone; a paid question also leaves what every model call
// leaves (its receipt and usage). Carrying a yes out is step 3 of the task card, a later change.
//
// The settings key events.converge: absent or anything but "shadow" is off (the default); "shadow" runs this.
// A pair is not asked when either story was founded or corrected by a person: a story of origin manual, a manual fact
// or membership in it, or a report an editor keeps on its own (grouping_overrides). Nor when a person took the two
// apart by undoing a merge of them (story-merges.ts). People decide those.
// An answered pair is not asked again for this ruleset of the key. A pair that got no answer (the judge takes no such
// pair, or its question failed) is tried again a day later, then two, then four. A failed question also ends the run:
// the run cannot tell a pair's own trouble from everyone's (the provider failing, a key it refuses), so the pair is
// charged that one try and the rest wait for the next run that may ask (an hour on, or after the peak hours). A pair
// with trouble of its own then holds the others up for that one run, and trouble that is everyone's costs one pair a
// run its try, not every pair. Only what is certain to hold for every question (shutdown, a paused lane, model calls
// switched off, a spent budget, no connection made, an account out of money, a peak hour of providers/peak-hours.ts)
// ends the run without a try for the pair it was met on.
// No import of the engine being replaced: the judge comes in as a function.
import { config } from "../../config.ts";
import { sql } from "../../db.ts";
import { shutdownSignal } from "../../jobs/queue.ts";
import { RuntimeControlPaused, RuntimeControlStale } from "../../operations/lane-controls.ts";
import { offPeakWait } from "../../providers/peak-hours.ts";
import { accountOutOfMoney } from "../../providers/provider-errors.ts";
import { BudgetExceededError, ProviderRejectedError } from "../../providers/receipts.ts";
import { readStoryKeyCards } from "../../publication/items.ts";
import { loadEntityIndex } from "../entities/store.ts";
import { KEY_WINDOW_DAYS, type KeyCard, type KeyKind, STORY_KEY_VERSION, type StoryPair, type StoryTie, storyPairs } from "./story-key.ts";
import { separated, separatedPairs } from "./story-merges.ts";

const HOUR = 3_600_000;

/** Pairs put to the judge in one run: at most two model calls each, so twelve calls an hour at the very most. */
export const CONVERGE_MAX_QUESTIONS = 6;
/**
 * Cards one run reads, the latest first shown. A month holds about two hundred selected cards (2026-12), a fortnight
 * about a hundred. At four hundred the key compares eighty thousand pairs of cards in under a second (0.7 s with
 * the register of 409 mines), the longest this run keeps the worker from anything else.
 */
export const CONVERGE_MAX_CARDS = 400;
/** A pair without an answer is tried again this long after its first try, and twice as long after each further one. */
export const CONVERGE_RETRY_HOURS = 24;

/** The judge's answer about two stories (events/group.ts Consolidation, the fields this step keeps). */
export interface StoryVerdict {
  from: number;
  into: number;
  /** The readings see one story: the stories would merge, `into` surviving. */
  merge: boolean;
  first: string;
  /** Null when the first reading was a no, or the two first reports are near-identical and need no second reading. */
  second: string | null;
  /** The first report of each story (article ids): the two texts the models compared. */
  fromReport: string;
  intoReport: string;
  difference: string;
}
/** Asks, as a trial that changes nothing, whether the stories are one. No verdict for a pair it cannot judge. */
export type AskStories = (storyIds: number[]) => Promise<StoryVerdict[]>;

export interface ConvergeResult {
  mode: "off" | "shadow";
  /** Cards read, the stories they are in, and the pairs of stories the key tied. */
  cards: number;
  stories: number;
  pairs: number;
  /** The fortnight held more cards than one run reads (CONVERGE_MAX_CARDS): only the latest were compared. */
  cardLimit?: true;
  /** Pairs left out because a person founded or corrected one of the stories, or took the two apart. */
  protected: number;
  /** Pairs already answered for this ruleset. */
  answered: number;
  /** Pairs tried before without an answer, whose next try is not due yet. */
  deferred: number;
  /** Pairs the judge answered in this run, and how many of them it called one story. */
  asked: number;
  yes: number;
  /** Pairs put to the judge in this run that it gave no verdict on (a story that began as a roundup, or without a current first report). */
  unjudged: number;
  /** The question that failed in this run: its error. The pair was charged a try and the run ended there. */
  error?: string;
  /** Pairs due that this run did not put to the judge: its bound, a peak hour, or an early stop. */
  waiting: number;
  /**
   * Why the run ended before every due pair was put: "question-limit", "peak-hours", "shutdown",
   * "model-calls-disabled", "failure" (see error), or the words of what stops every question (a spent budget, a
   * paused lane, no connection, no money).
   */
  stopped?: string;
}

/** Whether the shadow runs now: the settings key events.converge holds "shadow". Read on every run (once an hour). */
export async function convergeShadowEnabled(): Promise<boolean> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key='events.converge'`;
  return row?.value === "shadow";
}

/** Live stories among `ids` a person founded or corrected: the key never asks about them. */
async function protectedStories(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await sql<{ id: number }[]>`
    SELECT st.id FROM stories st
    WHERE st.id=ANY(${ids}::bigint[]) AND (st.origin='manual'
      OR EXISTS (SELECT 1 FROM facts f WHERE f.story_id=st.id AND f.manual)
      OR EXISTS (SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id=f.id WHERE f.story_id=st.id AND fa.manual)
      OR EXISTS (SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id=f.id JOIN grouping_overrides o ON o.article_id=fa.article_id
                 WHERE f.story_id=st.id))`;
  return new Set(rows.map((row) => Number(row.id)));
}

/** A pair as it is kept: the lower story id first, whichever of the two the key met first in this window of cards. */
interface KeptPair {
  a: number;
  b: number;
  /** Each tie's a and b are the cards of story a and story b. */
  ties: StoryTie[];
  certain: boolean;
}
function keptPair(pair: StoryPair): KeptPair {
  const [a, b] = [Number(pair.a), Number(pair.b)];
  if (a < b) return { a, b, ties: pair.ties, certain: pair.certain };
  return { a: b, b: a, ties: pair.ties.map((tie) => ({ ...tie, a: tie.b, b: tie.a })), certain: pair.certain };
}

/**
 * What is certain to hold for every question, whatever the pair it was met on holds: the worker is stopping, the lane
 * is paused, the budget is spent or usage protection holds paid calls, no connection to the provider was made, or its
 * account is out of money. A pair met on one of these is not charged a try and leads the next run.
 * An outage or a rate limit the provider answers with (5xx, 429) is not among them, nor is a refused key (401, 403):
 * one question's own content can draw such an answer every time, and a pair that is never charged would hold up every
 * pair behind it for as long as its cards stay in the window.
 */
const stopsEveryQuestion = (error: unknown, stopping: AbortSignal) =>
  stopping.aborted ||
  error instanceof BudgetExceededError ||
  error instanceof RuntimeControlPaused ||
  error instanceof RuntimeControlStale ||
  (error instanceof ProviderRejectedError && (error.failureKind === "connect_before_send" || accountOutOfMoney(error.message)));

/** Keeps one try of a pair: the answer, or why there is none. A row that holds an answer is never written again. */
async function keepTry(pair: KeptPair, at: Date, verdict: StoryVerdict | null, problem: string | null): Promise<void> {
  const reports = verdict && (verdict.into === pair.a ? [verdict.intoReport, verdict.fromReport] : [verdict.fromReport, verdict.intoReport]);
  await sql`
    INSERT INTO events.story_questions AS q (story_a,story_b,ruleset,ties,certain,tried_at,problem,would_merge,into_story,report_a,report_b,
      first_relation,second_relation,difference)
    VALUES (${pair.a},${pair.b},${STORY_KEY_VERSION},${sql.json(pair.ties as never)},${pair.certain},${at},${problem},${verdict?.merge ?? null},
      ${verdict?.into ?? null},${reports?.[0] ?? null},${reports?.[1] ?? null},${verdict?.first ?? null},${verdict?.second ?? null},
      ${verdict ? verdict.difference.slice(0, 400) : null})
    ON CONFLICT (story_a,story_b,ruleset) DO UPDATE SET tries=q.tries+1,ties=EXCLUDED.ties,certain=EXCLUDED.certain,tried_at=EXCLUDED.tried_at,
      problem=EXCLUDED.problem,would_merge=EXCLUDED.would_merge,into_story=EXCLUDED.into_story,report_a=EXCLUDED.report_a,
      report_b=EXCLUDED.report_b,first_relation=EXCLUDED.first_relation,second_relation=EXCLUDED.second_relation,difference=EXCLUDED.difference
    WHERE q.would_merge IS NULL`;
}

/**
 * One run. Reads the cards, lets the key tie stories, and puts the pairs that are due to `ask`: the certain ones
 * first, then those with the most kinds of reason, then by the order their stories were first shown (storyPairs).
 * Every pair put to the judge counts toward the bound of the run and leaves a row: the answer, or the reason there
 * is none and one more try. `clock` and `signal` stand in for the wall clock and the worker's shutdown signal (tests).
 */
export async function convergeStories(
  ask: AskStories,
  opts: { clock?: () => Date; maxQuestions?: number; signal?: AbortSignal } = {},
): Promise<ConvergeResult> {
  const out: ConvergeResult = {
    mode: "off",
    cards: 0,
    stories: 0,
    pairs: 0,
    protected: 0,
    answered: 0,
    deferred: 0,
    asked: 0,
    yes: 0,
    unjudged: 0,
    waiting: 0,
  };
  if (!(await convergeShadowEnabled())) return out;
  out.mode = "shadow";
  const clock = opts.clock ?? (() => new Date());
  const stopping = opts.signal ?? shutdownSignal.signal;
  const now = clock();
  const rows = await readStoryKeyCards(new Date(now.getTime() - KEY_WINDOW_DAYS * 24 * HOUR), now, CONVERGE_MAX_CARDS);
  if (rows.length === CONVERGE_MAX_CARDS) out.cardLimit = true;
  const cards: KeyCard[] = rows.map((row) => ({
    id: row.article_id,
    story: String(row.story_id),
    title: row.title,
    summary: row.summary ?? "",
    originalTitle: row.original_title,
    source: row.source_id,
    at: row.shown_at.getTime(),
  }));
  out.cards = cards.length;
  out.stories = new Set(cards.map((card) => card.story)).size;
  const pairs = storyPairs(cards, (await loadEntityIndex()).index);
  out.pairs = pairs.length;
  if (!pairs.length) return out;

  const guarded = await protectedStories([...new Set(pairs.flatMap((pair) => [Number(pair.a), Number(pair.b)]))]);
  const apart = await separatedPairs();
  const open = pairs
    .filter((pair) => !guarded.has(Number(pair.a)) && !guarded.has(Number(pair.b)) && !separated(apart, Number(pair.a), Number(pair.b)))
    .map(keptPair);
  out.protected = pairs.length - open.length;
  const known = await sql<{ story_a: string; story_b: string; answered: boolean; tries: number; tried_at: Date }[]>`
    SELECT q.story_a,q.story_b,(q.would_merge IS NOT NULL) AS answered,q.tries,q.tried_at
    FROM events.story_questions q
    JOIN unnest(${open.map((pair) => pair.a)}::bigint[],${open.map((pair) => pair.b)}::bigint[]) AS asked(a,b) ON q.story_a=asked.a AND q.story_b=asked.b
    WHERE q.ruleset=${STORY_KEY_VERSION}`;
  const kept = new Map(known.map((row) => [`${row.story_a}:${row.story_b}`, row]));
  const todo = open.filter((pair) => {
    const row = kept.get(`${pair.a}:${pair.b}`);
    if (!row) return true;
    if (row.answered) out.answered++;
    else if (now.getTime() - row.tried_at.getTime() < CONVERGE_RETRY_HOURS * HOUR * 2 ** (row.tries - 1)) out.deferred++;
    else return true;
    return false;
  });

  const limit = Math.max(0, opts.maxQuestions ?? CONVERGE_MAX_QUESTIONS);
  let put = 0;
  for (const pair of todo) {
    if (put >= limit) {
      out.stopped = "question-limit";
      break;
    }
    if (stopping.aborted) {
      out.stopped = "shutdown";
      break;
    }
    // The switch that holds every model call (MODEL_CALLS_ENABLED) holds every question: none is put, none charged.
    if (!config.modelCallsEnabled) {
      out.stopped = "model-calls-disabled";
      break;
    }
    // Before every question: a run that starts at minute 52 does not carry its questions into a peak hour. The wall
    // clock is judged unless OFF_PEAK_DEFERRAL is off (tests); the time of a clock the caller passes is always judged.
    if (offPeakWait(opts.clock?.()) !== null) {
      out.stopped = "peak-hours";
      break;
    }
    let verdict: StoryVerdict | null = null;
    let problem: string | null = null;
    try {
      verdict = (await ask([pair.a, pair.b])).find((v) => (v.from === pair.a && v.into === pair.b) || (v.from === pair.b && v.into === pair.a)) ?? null;
      if (!verdict) problem = "unjudged";
    } catch (error) {
      if (stopsEveryQuestion(error, stopping)) {
        out.stopped = String(error).slice(0, 300);
        break;
      }
      problem = String(error).slice(0, 300) || "error";
    }
    put++;
    await keepTry(pair, clock(), verdict, problem);
    if (verdict) {
      out.asked++;
      if (verdict.merge) out.yes++;
    } else if (problem === "unjudged") out.unjudged++;
    else {
      out.error = problem ?? undefined;
      out.stopped = "failure";
      break;
    }
  }
  out.waiting = todo.length - put;
  return out;
}

/** One pair of the report: the two stories as they are titled now, and why the key asked. */
interface StoryQuestionPair {
  a: { id: number; publicId: string; title: string };
  b: { id: number; publicId: string; title: string };
  /** The kinds of reason the pair was asked for, and the keys shared (a wording tie has no key of its own). */
  kinds: KeyKind[];
  keys: string[];
  certain: boolean;
  /** Times the pair was put to the judge. */
  tries: number;
  /** The two are one live story today: the live engine or an editor merged them after the question. */
  nowOne: boolean;
}
export interface StoryQuestionRow extends StoryQuestionPair {
  askedAt: string;
  first: string;
  second: string | null;
  merge: boolean;
  /** The story that would have survived a merge. */
  into: number;
  /** The first reports the models compared (article ids): story a's, then story b's. */
  reports: [string, string];
  difference: string | null;
}
/** A pair put to the judge that has no answer yet. */
export interface StoryQuestionOpen extends StoryQuestionPair {
  triedAt: string;
  /** "unjudged" (the judge takes no such pair) or the error of the last try. */
  problem: string;
}
export interface StoryQuestionReport {
  from: string;
  to: string;
  ruleset: string;
  /** Pairs answered in the period, and how many of them the judge called one story. */
  asked: number;
  yes: number;
  /** Answered no, yet one story today: a merge the judge refused and something else made. */
  noButOne: number;
  /** A pair counts under every kind among its reasons. */
  byKind: Record<KeyKind, { asked: number; yes: number }>;
  rows: StoryQuestionRow[];
  /** Pairs last tried in the period that have no answer. */
  unanswered: StoryQuestionOpen[];
}

/**
 * What the shadow asked between two instants and what the judge answered, the yes answers first, then the pairs
 * that got no answer: the list a person reads through before any switch (TASK-1041: every "would merge" is looked
 * at). A pair is listed by the time it was answered, or last tried. Read-only.
 */
export async function storyQuestionsReport(from: Date, to: Date, ruleset = STORY_KEY_VERSION): Promise<StoryQuestionReport> {
  const found = await sql<
    {
      tried_at: Date;
      story_a: number;
      story_b: number;
      a_public: string;
      a_title: string;
      b_public: string;
      b_title: string;
      ties: StoryTie[];
      certain: boolean;
      tries: number;
      problem: string | null;
      would_merge: boolean | null;
      into_story: number | null;
      report_a: string | null;
      report_b: string | null;
      first_relation: string | null;
      second_relation: string | null;
      difference: string | null;
      now_one: boolean;
    }[]
  >`
    WITH RECURSIVE asked AS (
      SELECT q.* FROM events.story_questions q WHERE q.ruleset=${ruleset} AND q.tried_at>=${from} AND q.tried_at<${to}),
    walk(start, id, hops) AS (
      SELECT s.id, s.id, 0 FROM stories s WHERE s.id IN (SELECT story_a FROM asked UNION SELECT story_b FROM asked)
      UNION ALL
      SELECT w.start, s.merged_into, w.hops+1 FROM walk w JOIN stories s ON s.id=w.id WHERE s.merged_into IS NOT NULL AND w.hops<20),
    live AS (SELECT DISTINCT ON (start) start, id FROM walk ORDER BY start, hops DESC)
    SELECT q.tried_at,q.story_a,q.story_b,sa.public_id::text AS a_public,sa.title AS a_title,sb.public_id::text AS b_public,sb.title AS b_title,
      q.ties,q.certain,q.tries,q.problem,q.would_merge,q.into_story,q.report_a,q.report_b,q.first_relation,q.second_relation,q.difference,
      (la.id=lb.id) AS now_one
    FROM asked q JOIN stories sa ON sa.id=q.story_a JOIN stories sb ON sb.id=q.story_b
      JOIN live la ON la.start=q.story_a JOIN live lb ON lb.start=q.story_b
    ORDER BY q.would_merge DESC NULLS LAST,q.tried_at,q.story_a,q.story_b`;
  const byKind: StoryQuestionReport["byKind"] = {
    twin: { asked: 0, yes: 0 },
    name: { asked: 0, yes: 0 },
    asset: { asked: 0, yes: 0 },
    document: { asked: 0, yes: 0 },
    amount: { asked: 0, yes: 0 },
    wording: { asked: 0, yes: 0 },
  };
  const rows: StoryQuestionRow[] = [];
  const unanswered: StoryQuestionOpen[] = [];
  for (const row of found) {
    const pair: StoryQuestionPair = {
      a: { id: Number(row.story_a), publicId: row.a_public, title: row.a_title },
      b: { id: Number(row.story_b), publicId: row.b_public, title: row.b_title },
      kinds: [...new Set(row.ties.map((tie) => tie.kind))],
      keys: [...new Set(row.ties.filter((tie) => tie.kind !== "wording").map((tie) => tie.key))],
      certain: row.certain,
      tries: row.tries,
      nowOne: row.now_one,
    };
    if (row.would_merge === null) {
      unanswered.push({ ...pair, triedAt: row.tried_at.toISOString(), problem: row.problem ?? "" });
      continue;
    }
    for (const kind of pair.kinds) {
      byKind[kind].asked++;
      if (row.would_merge) byKind[kind].yes++;
    }
    rows.push({
      ...pair,
      askedAt: row.tried_at.toISOString(),
      first: row.first_relation ?? "",
      second: row.second_relation,
      merge: row.would_merge,
      into: Number(row.into_story),
      reports: [row.report_a ?? "", row.report_b ?? ""],
      difference: row.difference,
    });
  }
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    ruleset,
    asked: rows.length,
    yes: rows.filter((row) => row.merge).length,
    noButOne: rows.filter((row) => !row.merge && row.nowOne).length,
    byKind,
    rows,
    unanswered,
  };
}
