// Story convergence in shadow (TASK-1041 step 2): the story key ties two stories, the judge is asked once as a trial
// and its answer is kept; no story changes, people's corrections are never asked about, questions wait for off-peak
// hours and for the bound of a run, a pair without an answer is tried again later, a failed question ends the run
// and never holds the others up for longer than that, and a trial whose answer was lost never becomes the real merge
// job.
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { scopeOutput, scopeReceipt, scopeVersion } from "./scope-fixture.ts";
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { autoReleaseUnknownReceipts } from "@amp/backend/admin/runs";
import { config } from "@amp/backend/config";
import { upsertMaterial } from "@amp/backend/content/materials";
import { closeDb, sql } from "@amp/backend/db";
import { consolidate, convergeStories as convergeLive, groupArticle, mergeStoryInto } from "@amp/backend/events/engine";
import { stopBoss } from "@amp/backend/jobs/queue";
import { RuntimeControlPaused, RuntimeControlStale } from "@amp/backend/operations/lane-controls";
import { BudgetExceededError, ProviderRejectedError } from "@amp/backend/providers/receipts";
import { publishArticle } from "@amp/backend/publication/publish";
import {
  type AskStories,
  CONVERGE_MAX_CARDS,
  CONVERGE_MAX_QUESTIONS,
  CONVERGE_RETRY_HOURS,
  convergeStories,
  type StoryVerdict,
  storyQuestionsReport,
} from "../packages/backend/src/pipeline/events/converge.ts";
import { STORY_KEY_VERSION } from "../packages/backend/src/pipeline/events/story-key.ts";
import { undoStoryMerge } from "../packages/backend/src/pipeline/events/story-merges.ts";

process.env.EMBEDDINGS_ENABLED = "false";

/** What the stubbed model says about every pair of first reports. */
let relation: "SAME_OCCURRENCE" | "UNRELATED" = "SAME_OCCURRENCE";
const provider = await stub(async () => ({
  id: "stub",
  choices: [{ message: { content: JSON.stringify({ a: "甲", b: "乙", difference: "合成差异", relation, confidence: 0.95 }) } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
}));
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "test-key";
process.env.GROUP_REVIEW_MODEL = "deepseek-flash";

after(async () => {
  await sql`DELETE FROM settings WHERE key='events.converge'`;
  await provider.close();
  await stopBoss();
  await closeDb();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T = tag();
let sequence = 0;
const randomText = (length: number) => Array.from({ length }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20000))).join("");
const randomWord = () => Array.from({ length: 9 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
/** A wire headline no other card carries. */
const headline = () => `${randomWord()} ${randomWord()} ${randomWord()} approves ${randomWord()} expansion`;

// The cards of each test are shown in a fortnight of their own, far from the clock and from every other test and run:
// the run under test reads only them, whatever else the database holds. Each window ends on a Saturday noon UTC
// (off-peak); the Monday after it at 02:00 UTC is a peak hour.
const epoch = Date.UTC(2200, 0, 4) + Math.floor(Math.random() * 20_000) * 7 * DAY;
let windows = 0;
function saturdayNoon(): Date {
  const start = new Date(epoch + windows++ * 70 * DAY);
  return new Date(start.getTime() + ((6 - start.getUTCDay() + 7) % 7) * DAY + 12 * HOUR);
}

/** A selected card in a story of its own, first shown at `at`; grouped by the live engine, which founds its story. */
async function card(at: Date, originalTitle: string | null = null): Promise<{ articleId: string; storyId: number; factId: number }> {
  const key = `${++sequence}`;
  const sourceId = `converge-${T}-${key}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, first_party, next_fetch_at)
    VALUES (${sourceId}, ${`合成来源${key}`}, 'rss', 'T2', 'editorial', false, '2100-01-01')`;
  const url = `https://example.com/converge-${T}-${key}`;
  await ensureModelSourceFixture(sourceId, [url]);
  await installUsageFixtureForModel("deepseek-flash");
  const title = randomText(14);
  const summary = randomText(60);
  const { articleId } = await upsertMaterial({
    sourceId,
    language: "zh",
    url,
    title,
    bodyText: `${title}。${summary}`,
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date(Date.now() - HOUR),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, score, selected, prompt_version, receipt_ids, output)
    VALUES (${articleId}, 1, 'rule', 'pass', 'policy', ${title}, ${summary}, 70, true, ${scopeVersion}, ${[await scopeReceipt(articleId)]},
      ${sql.json({ ...scopeOutput, scope: "single", fact: { title, subject: `合成来源${key}`, action: "发布", object: title } })})`;
  await publishArticle(articleId);
  const grouped = await groupArticle(articleId);
  assert.equal(grouped.verdict, "new-story");
  await show(articleId, at, originalTitle);
  return { articleId, storyId: grouped.storyId!, factId: grouped.factId! };
}

/** Makes the report a selected card of the list (it holds a seat), first shown at `at`. */
const show = (articleId: string, at: Date, originalTitle: string | null) =>
  sql`UPDATE publications SET selected=true, selection_candidate=true, seat=true, visible_after=${at}, first_selected_at=${at}, first_public_at=${at},
    first_publication_observed=true, original_title=${originalTitle} WHERE article_id=${articleId}`;

/** Two stories whose cards carry the same wire headline an hour apart, the first shown `hoursAgo` before `now`: twins to the key. */
async function twins(now: Date, hoursAgo = 5) {
  const title = headline();
  const first = await card(new Date(now.getTime() - hoursAgo * HOUR), title);
  const second = await card(new Date(now.getTime() - (hoursAgo - 1) * HOUR), title);
  return { first, second, ids: [first.storyId, second.storyId] as [number, number] };
}

const setSwitch = (value: string | null) =>
  value === null
    ? sql`DELETE FROM settings WHERE key='events.converge'`
    : sql`INSERT INTO settings(key,value,updated_by) VALUES('events.converge',${sql.json(value)},'test')
        ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value,updated_at=now()`;

/** The run reads its clock where the test says the time is. */
const at = (now: Date) => ({ clock: () => now });

/** A judge that records what it was asked and answers each pair with `answer` (the lower id is the surviving story). */
function judge(answer: (ids: number[]) => Partial<StoryVerdict> | null | Error = () => ({})) {
  const asked: number[][] = [];
  const ask: AskStories = async (ids) => {
    asked.push(ids);
    const said = answer(ids);
    if (said instanceof Error) throw said;
    if (said === null) return [];
    const [into, from] = [Math.min(...ids), Math.max(...ids)];
    return [
      {
        from,
        into,
        merge: true,
        first: "SAME_OCCURRENCE",
        second: "SAME_OCCURRENCE",
        fromReport: `first-of-${from}`,
        intoReport: `first-of-${into}`,
        difference: "",
        ...said,
      },
    ];
  };
  return { ask, asked };
}

interface Question {
  story_a: number;
  story_b: number;
  ruleset: string;
  ties: Array<{ kind: string; a: string; b: string }>;
  certain: boolean;
  tries: number;
  tried_at: Date;
  problem: string | null;
  merge: boolean | null;
  into_story: number | null;
  report_a: string | null;
  report_b: string | null;
}
const questions = async (ids: number[]) =>
  (
    await sql<Question[]>`
    SELECT story_a,story_b,ruleset,ties,certain,tries,tried_at,problem,would_merge AS merge,into_story,report_a,report_b FROM events.story_questions
    WHERE story_a=ANY(${ids}::bigint[]) OR story_b=ANY(${ids}::bigint[]) ORDER BY story_a,story_b`
  ).map((row) => ({ ...row, story_a: Number(row.story_a), story_b: Number(row.story_b), into_story: row.into_story === null ? null : Number(row.into_story) }));
const live = async (ids: number[]) =>
  (await sql<{ id: number }[]>`SELECT id FROM stories WHERE id=ANY(${ids}::bigint[]) AND merged_into IS NULL`)
    .map((row) => Number(row.id))
    .sort((x, y) => x - y);

test("nothing runs unless the switch says shadow", async () => {
  const now = saturdayNoon();
  const pair = await twins(now);
  for (const value of [null, "off", "on"]) {
    await setSwitch(value);
    const { ask, asked } = judge();
    const out = await convergeStories(ask, at(now));
    assert.deepEqual({ mode: out.mode, cards: out.cards, pairs: out.pairs, asked: out.asked }, { mode: "off", cards: 0, pairs: 0, asked: 0 });
    assert.equal(asked.length, 0);
  }
  assert.equal((await questions(pair.ids)).length, 0);
});

test("a pair the key ties is asked once and the answer kept; both stories stay as they are", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  // A third story in the window shares no key with the two: it raises no question.
  const other = await card(new Date(now.getTime() - 3 * HOUR), headline());
  const { ask, asked } = judge();
  const out = await convergeStories(ask, at(now));
  assert.deepEqual(
    { mode: out.mode, cards: out.cards, stories: out.stories, pairs: out.pairs, protected: out.protected, answered: out.answered, asked: out.asked },
    { mode: "shadow", cards: 3, stories: 3, pairs: 1, protected: 0, answered: 0, asked: 1 },
  );
  assert.deepEqual(
    { yes: out.yes, unjudged: out.unjudged, deferred: out.deferred, waiting: out.waiting, stopped: out.stopped, error: out.error },
    { yes: 1, unjudged: 0, deferred: 0, waiting: 0, stopped: undefined, error: undefined },
  );
  assert.deepEqual(asked, [pair.ids]);
  const [row, ...rest] = await questions([...pair.ids, other.storyId]);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    { a: row!.story_a, b: row!.story_b, ruleset: row!.ruleset, certain: row!.certain, merge: row!.merge, tries: row!.tries, problem: row!.problem },
    { a: pair.first.storyId, b: pair.second.storyId, ruleset: STORY_KEY_VERSION, certain: true, merge: true, tries: 1, problem: null },
  );
  // The story that would survive, the two first reports the judge compared (story a's, then story b's), and when.
  assert.deepEqual(
    { into: row!.into_story, reports: [row!.report_a, row!.report_b], at: row!.tried_at.getTime() },
    { into: pair.first.storyId, reports: [`first-of-${pair.first.storyId}`, `first-of-${pair.second.storyId}`], at: now.getTime() },
  );
  assert.deepEqual(
    row!.ties.map((tie) => [tie.kind, tie.a, tie.b]),
    [["twin", pair.first.articleId, pair.second.articleId]],
  );
  assert.deepEqual(
    await live(pair.ids),
    [...pair.ids].sort((x, y) => x - y),
  );

  // The next run finds the pair answered and asks nothing, whatever the judge would say now.
  const again = judge(() => ({ merge: false }));
  const second = await convergeStories(again.ask, at(now));
  assert.deepEqual({ pairs: second.pairs, answered: second.answered, asked: second.asked }, { pairs: 1, answered: 1, asked: 0 });
  assert.equal(again.asked.length, 0);
  assert.equal((await questions(pair.ids))[0]!.merge, true);
});

test("the same two stories are one row whichever of them the key meets first", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const title = headline();
  // The story with the higher id was shown first: the key names it first, the row keeps the lower id first.
  const later = await card(new Date(now.getTime() - 2 * HOUR), title);
  const earlier = await card(new Date(now.getTime() - 3 * HOUR), title);
  assert.ok(later.storyId < earlier.storyId);
  const reversed = judge((ids) => {
    const [from, into] = [Math.min(...ids), Math.max(...ids)];
    return { from, into, fromReport: `first-of-${from}`, intoReport: `first-of-${into}` };
  });
  assert.equal((await convergeStories(reversed.ask, at(now))).asked, 1);
  assert.deepEqual(reversed.asked, [[later.storyId, earlier.storyId]]);
  const [kept] = await questions([later.storyId, earlier.storyId]);
  assert.deepEqual(
    { a: kept!.story_a, b: kept!.story_b, into: kept!.into_story, reports: [kept!.report_a, kept!.report_b] },
    { a: later.storyId, b: earlier.storyId, into: earlier.storyId, reports: [`first-of-${later.storyId}`, `first-of-${earlier.storyId}`] },
  );
  assert.deepEqual(
    kept!.ties.map((tie) => [tie.kind, tie.a, tie.b]),
    [["twin", later.articleId, earlier.articleId]],
  );

  // Story A has a card five hours old and one three hours old; story B one four hours old; all carry one headline.
  const copy = headline();
  const a1 = await card(new Date(now.getTime() - 5 * HOUR), copy);
  const b1 = await card(new Date(now.getTime() - 4 * HOUR), copy);
  const a2 = await card(new Date(now.getTime() - 3 * HOUR), copy);
  assert.ok(await mergeStoryInto(a2.storyId, a1.storyId, "合成：同一事件的后续", "test"));
  for (const [shown, hours] of [
    [a1, 5],
    [b1, 4],
    [a2, 3],
  ] as const)
    await show(shown.articleId, new Date(now.getTime() - hours * HOUR), copy);
  const ids = [a1.storyId, b1.storyId] as [number, number];
  const first = judge();
  const out = await convergeStories(first.ask, at(now));
  assert.deepEqual(
    { cards: out.cards, stories: out.stories, pairs: out.pairs, answered: out.answered, asked: out.asked },
    { cards: 5, stories: 4, pairs: 2, answered: 1, asked: 1 },
  );
  assert.deepEqual(first.asked, [ids]);
  // A fortnight on, story A's first card has left the window: story B is now the one shown first, and the key names
  // the pair the other way round. It is the same pair: nothing is asked and no second row is written.
  const slid = new Date(now.getTime() + 14 * DAY - 4.5 * HOUR);
  const second = judge();
  const again = await convergeStories(second.ask, at(slid));
  assert.deepEqual(
    { cards: again.cards, pairs: again.pairs, answered: again.answered, asked: again.asked, waiting: again.waiting },
    { cards: 4, pairs: 2, answered: 2, asked: 0, waiting: 0 },
  );
  assert.equal(second.asked.length, 0);
  assert.deepEqual(
    (await questions(ids)).map((row) => [row.story_a, row.story_b, row.tries]),
    [[a1.storyId, b1.storyId, 1]],
  );
});

test("a no is kept as a no; cards shown more than a fortnight ago and selected reports without a seat raise nothing", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  const title = headline();
  // The same headline again, but both cards left the window: no question.
  const old = [await card(new Date(now.getTime() - 16 * DAY), title), await card(new Date(now.getTime() - 15 * DAY), title)];
  // A selected report that holds no seat is not a card readers were shown: its headline ties nothing.
  const seatless = await twins(now);
  await sql`UPDATE publications SET seat=false WHERE article_id=${seatless.second.articleId}`;
  const { ask, asked } = judge(() => ({ merge: false, first: "UNRELATED", second: null, difference: "两件事" }));
  const out = await convergeStories(ask, at(now));
  assert.deepEqual({ cards: out.cards, pairs: out.pairs, asked: out.asked, yes: out.yes }, { cards: 3, pairs: 1, asked: 1, yes: 0 });
  assert.deepEqual(asked, [pair.ids]);
  assert.equal((await questions(pair.ids))[0]!.merge, false);
  assert.equal((await questions([...old.map((c) => c.storyId), ...seatless.ids])).length, 0);
});

test("stories a person founded or corrected are never asked about", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const founded = await twins(now);
  await sql`UPDATE stories SET origin='manual' WHERE id=${founded.second.storyId}`;
  const manualFact = await twins(now);
  await sql`UPDATE facts SET manual=true WHERE id=${manualFact.first.factId}`;
  const placed = await twins(now);
  await sql`UPDATE fact_articles SET manual=true WHERE fact_id=${placed.second.factId} AND article_id=${placed.second.articleId}`;
  const split = await twins(now);
  await sql`INSERT INTO grouping_overrides(article_id,mode,reason,actor) VALUES(${split.first.articleId},'standalone','合成：编辑要求单独成篇','test')`;
  const free = await twins(now);
  const { ask, asked } = judge();
  const out = await convergeStories(ask, at(now));
  assert.deepEqual({ pairs: out.pairs, protected: out.protected, asked: out.asked }, { pairs: 5, protected: 4, asked: 1 });
  assert.deepEqual(asked, [free.ids]);
  assert.equal((await questions([...founded.ids, ...manualFact.ids, ...placed.ids, ...split.ids])).length, 0);
});

test("questions wait for off-peak hours, also when a peak hour begins during a run, and for the bound of a run", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pairs = [await twins(now, 30), await twins(now, 20), await twins(now, 10)];
  const all = pairs.flatMap((pair) => pair.ids);
  // Monday 02:00 UTC is Beijing 10:00, inside the provider's peak window; the cards are still inside the fortnight.
  const monday = new Date(now.getTime() + 2 * DAY - 10 * HOUR);
  assert.equal(monday.getUTCDay(), 1);
  const peak = judge();
  const held = await convergeStories(peak.ask, at(monday));
  assert.deepEqual(
    { pairs: held.pairs, asked: held.asked, waiting: held.waiting, stopped: held.stopped },
    { pairs: 3, asked: 0, waiting: 3, stopped: "peak-hours" },
  );
  assert.equal(peak.asked.length, 0);

  // The run starts off-peak; the peak hour begins while its first question is out: the second is not put. The answer
  // is kept at the time it came, not at the time the run began.
  const began = monday.getTime() - HOUR - 60_000;
  let time = began;
  const crossing = judge(() => {
    time = monday.getTime();
    return {};
  });
  const crossed = await convergeStories(crossing.ask, { clock: () => new Date(time) });
  assert.deepEqual({ asked: crossed.asked, waiting: crossed.waiting, stopped: crossed.stopped }, { asked: 1, waiting: 2, stopped: "peak-hours" });
  // Among equally certain pairs the stories shown first are asked first (storyPairs).
  assert.deepEqual(crossing.asked, [pairs[0]!.ids]);
  assert.deepEqual(
    (await questions(pairs[0]!.ids)).map((row) => row.tried_at.getTime()),
    [monday.getTime()],
  );

  const bounded = judge();
  const first = await convergeStories(bounded.ask, { ...at(now), maxQuestions: 1 });
  assert.deepEqual(
    { answered: first.answered, asked: first.asked, waiting: first.waiting, stopped: first.stopped },
    { answered: 1, asked: 1, waiting: 1, stopped: "question-limit" },
  );
  assert.deepEqual(bounded.asked, [pairs[1]!.ids]);
  const rest = await convergeStories(bounded.ask, { ...at(now), maxQuestions: 1 });
  assert.deepEqual(
    { answered: rest.answered, asked: rest.asked, waiting: rest.waiting, stopped: rest.stopped },
    { answered: 2, asked: 1, waiting: 0, stopped: undefined },
  );
  assert.equal((await questions(all)).length, 3);
});

test("a run puts six pairs to the judge and no more, whatever comes of them", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  assert.equal(CONVERGE_MAX_QUESTIONS, 6);
  assert.ok(CONVERGE_MAX_CARDS <= 400, "the pairwise comparison of the key stays under a second");
  const pairs: Awaited<ReturnType<typeof twins>>[] = [];
  for (let k = 0; k < 8; k++) pairs.push(await twins(now, 40 - 2 * k));
  // The judge takes no verdict on the first pair and answers the rest: seven pairs would be answered in a run that
  // counted answers; the run counts the pairs it puts.
  const { ask, asked } = judge((ids) => (ids.join() === pairs[0]!.ids.join() ? null : {}));
  const out = await convergeStories(ask, at(now));
  assert.deepEqual(
    { pairs: out.pairs, asked: out.asked, unjudged: out.unjudged, waiting: out.waiting, stopped: out.stopped },
    { pairs: 8, asked: 5, unjudged: 1, waiting: 2, stopped: "question-limit" },
  );
  assert.deepEqual(
    asked,
    pairs.slice(0, 6).map((pair) => pair.ids),
  );
});

test("a pair without an answer is tried again a day later, then two days later; a failed question ends its run", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  assert.equal(CONVERGE_RETRY_HOURS, 24);
  const pairs = [await twins(now, 30), await twins(now, 20), await twins(now, 10)];
  const [p1, p2, p3] = pairs as [(typeof pairs)[number], (typeof pairs)[number], (typeof pairs)[number]];
  const all = pairs.flatMap((pair) => pair.ids);
  const is = (ids: number[], pair: { ids: number[] }) => ids.join() === pair.ids.join();
  const state = async () =>
    (await questions(all)).map((row) => [row.story_a, row.merge, row.tries, row.problem === null ? null : row.problem.replace(/^Error: /, "")]);

  // The judge takes no verdict on the first pair (a roundup at its root) and fails on the second. The first is a try
  // without an answer and the run goes on; the second is a try too and ends the run: the third waits.
  const troubled = (ids: number[]) => (is(ids, p1) ? null : is(ids, p2) ? new Error("合成故障") : {});
  const mixed = judge(troubled);
  const out = await convergeStories(mixed.ask, at(now));
  assert.deepEqual(
    { asked: out.asked, unjudged: out.unjudged, waiting: out.waiting, stopped: out.stopped },
    { asked: 0, unjudged: 1, waiting: 1, stopped: "failure" },
  );
  assert.match(out.error ?? "", /合成故障/);
  assert.deepEqual(mixed.asked, [p1.ids, p2.ids]);
  assert.deepEqual(await state(), [
    [p1.first.storyId, null, 1, "unjudged"],
    [p2.first.storyId, null, 1, "合成故障"],
  ]);
  // The next run leaves the two alone and answers the third: the pair that failed held it up for one run, no longer.
  const next = judge(troubled);
  const went = await convergeStories(next.ask, at(now));
  assert.deepEqual(
    { deferred: went.deferred, asked: went.asked, waiting: went.waiting, stopped: went.stopped, error: went.error },
    { deferred: 2, asked: 1, waiting: 0, stopped: undefined, error: undefined },
  );
  assert.deepEqual(next.asked, [p3.ids]);

  // Within a day neither is put again.
  for (const later of [now, new Date(now.getTime() + 23 * HOUR)]) {
    const early = judge(troubled);
    const rested = await convergeStories(early.ask, at(later));
    assert.deepEqual(
      { answered: rested.answered, deferred: rested.deferred, asked: rested.asked, waiting: rested.waiting },
      { answered: 1, deferred: 2, asked: 0, waiting: 0 },
    );
    assert.equal(early.asked.length, 0);
  }
  // A day later both are, and still get no answer: the next try is two days off.
  const sunday = new Date(now.getTime() + 24 * HOUR);
  const second = judge(troubled);
  const retried = await convergeStories(second.ask, at(sunday));
  assert.deepEqual(
    { deferred: retried.deferred, asked: retried.asked, unjudged: retried.unjudged, stopped: retried.stopped },
    { deferred: 0, asked: 0, unjudged: 1, stopped: "failure" },
  );
  assert.deepEqual(second.asked, [p1.ids, p2.ids]);
  const tooSoon = judge();
  assert.equal((await convergeStories(tooSoon.ask, at(new Date(sunday.getTime() + 47 * HOUR)))).deferred, 2);
  assert.equal(tooSoon.asked.length, 0);
  // Two days after the second try the judge answers both: the rows hold the answers and how often each was put.
  const tuesday = new Date(sunday.getTime() + 48 * HOUR);
  const third = judge((ids) => (is(ids, p1) ? { merge: false, first: "UNRELATED", second: null } : {}));
  const answered = await convergeStories(third.ask, at(tuesday));
  assert.deepEqual({ asked: answered.asked, yes: answered.yes, deferred: answered.deferred }, { asked: 2, yes: 1, deferred: 0 });
  assert.deepEqual(await state(), [
    [p1.first.storyId, false, 3, null],
    [p2.first.storyId, true, 3, null],
    [p3.first.storyId, true, 1, null],
  ]);
  assert.deepEqual(
    (await questions(p2.ids)).map((row) => [row.into_story, row.report_a, row.tried_at.getTime()]),
    [[p2.first.storyId, `first-of-${p2.first.storyId}`, tuesday.getTime()]],
  );
});

test("what is certain to stop every question is no try of the pair; an outage or a refusal the provider answers with is", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pairs = [await twins(now, 30), await twins(now, 20), await twins(now, 10)];
  const all = pairs.flatMap((pair) => pair.ids);

  // The budget is spent, no connection was made, the account is out of money, the lane is paused or its state cannot
  // be trusted: the run stops at the first pair and keeps nothing about it.
  const stops: Array<[Error, RegExp]> = [
    [new BudgetExceededError("deepseek", "hour", 600), /Budget for deepseek exhausted/],
    [new ProviderRejectedError("connect failed: ECONNREFUSED", null, true, "connect_before_send"), /connect failed/],
    [new ProviderRejectedError('deepseek HTTP 402: {"code":"","message":"Insufficient Balance"}', 402, false, "provider_refused"), /HTTP 402/],
    [new RuntimeControlPaused("news publication paused"), /paused/],
    [new RuntimeControlStale("news publication control is stale"), /stale/],
  ];
  for (const [error, pattern] of stops) {
    const stopped = judge(() => error);
    const out = await convergeStories(stopped.ask, at(now));
    assert.equal(stopped.asked.length, 1, String(error));
    assert.deepEqual({ asked: out.asked, error: out.error, waiting: out.waiting }, { asked: 0, error: undefined, waiting: 3 });
    assert.match(out.stopped ?? "", pattern);
  }
  assert.equal((await questions(all)).length, 0);

  // The first pair draws a 503 every time it is put, the second a refused key: either may be the question's own
  // trouble or everyone's. Each is charged its try and ends its run, so hour after hour the run reaches the pair
  // behind: nothing a pair draws can keep the others from being asked.
  const outage = new ProviderRejectedError("deepseek HTTP 503: upstream", 503, true, "provider_outage");
  const refusal = new ProviderRejectedError('deepseek HTTP 401: {"code":"invalid_api_key"}', 401, false, "provider_refused");
  const is = (ids: number[], k: number) => ids.join() === pairs[k]!.ids.join();
  const drawn = (ids: number[]) => (is(ids, 0) ? outage : is(ids, 1) ? refusal : {});
  const first = judge(drawn);
  const one = await convergeStories(first.ask, at(now));
  assert.deepEqual({ asked: one.asked, waiting: one.waiting, stopped: one.stopped }, { asked: 0, waiting: 2, stopped: "failure" });
  assert.match(one.error ?? "", /HTTP 503/);
  assert.deepEqual(first.asked, [pairs[0]!.ids]);
  const second = judge(drawn);
  const two = await convergeStories(second.ask, at(new Date(now.getTime() + HOUR)));
  assert.deepEqual(
    { deferred: two.deferred, asked: two.asked, waiting: two.waiting, stopped: two.stopped },
    { deferred: 1, asked: 0, waiting: 1, stopped: "failure" },
  );
  assert.match(two.error ?? "", /HTTP 401/);
  assert.deepEqual(second.asked, [pairs[1]!.ids]);
  const third = judge(drawn);
  const three = await convergeStories(third.ask, at(new Date(now.getTime() + 2 * HOUR)));
  assert.deepEqual(
    { deferred: three.deferred, asked: three.asked, waiting: three.waiting, stopped: three.stopped, error: three.error },
    { deferred: 2, asked: 1, waiting: 0, stopped: undefined, error: undefined },
  );
  assert.deepEqual(third.asked, [pairs[2]!.ids]);
  assert.deepEqual(
    (await questions(all)).map((row) => [row.story_a, row.tries, row.merge]),
    [
      [pairs[0]!.first.storyId, 1, null],
      [pairs[1]!.first.storyId, 1, null],
      [pairs[2]!.first.storyId, 1, true],
    ],
  );
});

test("a worker that is stopping puts no further question, and what a question threw while it stopped is no try", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pairs = [await twins(now, 30), await twins(now, 20)];
  // The signal comes while the first question is out, and the question still gets its answer: the answer is kept,
  // the second pair is not put.
  const stop = new AbortController();
  const answering = judge(() => {
    stop.abort();
    return {};
  });
  const out = await convergeStories(answering.ask, { ...at(now), signal: stop.signal });
  assert.deepEqual({ asked: out.asked, waiting: out.waiting, stopped: out.stopped }, { asked: 1, waiting: 1, stopped: "shutdown" });
  assert.deepEqual(answering.asked, [pairs[0]!.ids]);
  // The signal cuts the question itself off: whatever it threw says nothing about the pair.
  const cut = new AbortController();
  const aborted = judge(() => {
    cut.abort();
    return new Error("The operation was aborted");
  });
  const ended = await convergeStories(aborted.ask, { ...at(now), signal: cut.signal });
  assert.deepEqual({ asked: ended.asked, error: ended.error, waiting: ended.waiting }, { asked: 0, error: undefined, waiting: 1 });
  assert.match(ended.stopped ?? "", /aborted/);
  assert.deepEqual(aborted.asked, [pairs[1]!.ids]);
  assert.deepEqual(
    (await questions(pairs.flatMap((pair) => pair.ids))).map((row) => [row.story_a, row.tries, row.merge]),
    [[pairs[0]!.first.storyId, 1, true]],
  );
  // With the signal already given nothing is put at all.
  const none = judge();
  const idle = await convergeStories(none.ask, { ...at(now), signal: cut.signal });
  assert.deepEqual({ asked: idle.asked, waiting: idle.waiting, stopped: idle.stopped }, { asked: 0, waiting: 1, stopped: "shutdown" });
  assert.equal(none.asked.length, 0);
});

test("while model calls are switched off nothing is put and no pair is charged a try", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  const wasEnabled = config.modelCallsEnabled;
  config.modelCallsEnabled = false;
  try {
    const { ask, asked } = judge();
    const out = await convergeStories(ask, at(now));
    assert.deepEqual(
      { pairs: out.pairs, asked: out.asked, waiting: out.waiting, stopped: out.stopped },
      { pairs: 1, asked: 0, waiting: 1, stopped: "model-calls-disabled" },
    );
    assert.equal(asked.length, 0);
  } finally {
    config.modelCallsEnabled = wasEnabled;
  }
  assert.equal((await questions(pair.ids)).length, 0);
});

test("an answer another run kept while this run's question was out is not written over", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  const [a, b] = [Math.min(...pair.ids), Math.max(...pair.ids)];
  const ask: AskStories = async () => {
    await sql`INSERT INTO events.story_questions (story_a,story_b,ruleset,ties,certain,tried_at,would_merge,into_story,report_a,report_b,first_relation)
      VALUES (${a},${b},${STORY_KEY_VERSION},'[]'::jsonb,true,${now},false,${a},'other-a','other-b','UNRELATED')`;
    return [{ from: b, into: a, merge: true, first: "SAME_OCCURRENCE", second: "SAME_OCCURRENCE", fromReport: "late-b", intoReport: "late-a", difference: "" }];
  };
  await convergeStories(ask, at(new Date(now.getTime() + HOUR)));
  const [row] = await questions(pair.ids);
  assert.deepEqual(
    { merge: row!.merge, tries: row!.tries, reports: [row!.report_a, row!.report_b], at: row!.tried_at.getTime() },
    { merge: false, tries: 1, reports: ["other-a", "other-b"], at: now.getTime() },
  );
});

test("a report readers are shown in place of a seat the admission gate hides is a card too", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const title = headline();
  // One fact with two selected reports: an original post that holds the seat and awaits admission, which readers are
  // not shown, and a second report, which the selected list shows in its place. Another story carries the headline
  // of that second report.
  const post = await card(new Date(now.getTime() - 5 * HOUR), headline());
  const standIn = await card(new Date(now.getTime() - 4 * HOUR), title);
  const twin = await card(new Date(now.getTime() - 3 * HOUR), title);
  await sql`UPDATE publications SET is_original_post=true, original_post_admission_required=NULL WHERE article_id=${post.articleId}`;
  await sql`UPDATE publications SET fact_id=${post.factId}, story_id=${post.storyId}, seat=false WHERE article_id=${standIn.articleId}`;
  const { ask, asked } = judge();
  const out = await convergeStories(ask, at(now));
  assert.deepEqual({ cards: out.cards, stories: out.stories, pairs: out.pairs, asked: out.asked }, { cards: 2, stories: 2, pairs: 1, asked: 1 });
  assert.deepEqual(asked, [[post.storyId, twin.storyId]]);
  const [row] = await questions([post.storyId, twin.storyId]);
  assert.deepEqual(
    row!.ties.map((tie) => [tie.kind, tie.a, tie.b]),
    [["twin", standIn.articleId, twin.articleId]],
  );
});

test("the report lists what was answered, the yes answers first, then what got no answer, and says when two stories became one anyway", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const yes = await twins(now, 30);
  const no = await twins(now, 20);
  const none = await twins(now, 10);
  const is = (ids: number[], pair: { ids: number[] }) => ids.join() === pair.ids.join();
  const { ask } = judge((ids) => (is(ids, no) ? { merge: false, first: "UNRELATED", second: null, difference: "两件事" } : is(ids, none) ? null : {}));
  const out = await convergeStories(ask, at(now));
  assert.deepEqual({ asked: out.asked, unjudged: out.unjudged }, { asked: 2, unjudged: 1 });
  // An editor merges the pair the judge kept apart.
  assert.ok(await mergeStoryInto(no.second.storyId, no.first.storyId, "合成：编辑合并", "test"));
  const report = await storyQuestionsReport(new Date(now.getTime() - HOUR), new Date(now.getTime() + HOUR));
  assert.deepEqual(
    report.rows.map((row) => [row.a.id, row.b.id, row.merge, row.nowOne, row.kinds, row.keys.length, row.first, row.difference, row.into, row.tries]),
    [
      [yes.first.storyId, yes.second.storyId, true, false, ["twin"], 1, "SAME_OCCURRENCE", "", yes.first.storyId, 1],
      [no.first.storyId, no.second.storyId, false, true, ["twin"], 1, "UNRELATED", "两件事", no.first.storyId, 1],
    ],
  );
  assert.deepEqual(report.rows[0]!.reports, [`first-of-${yes.first.storyId}`, `first-of-${yes.second.storyId}`]);
  assert.equal(report.rows[0]!.askedAt, now.toISOString());
  assert.deepEqual(
    report.unanswered.map((row) => [row.a.id, row.b.id, row.kinds, row.tries, row.problem, row.nowOne, row.triedAt]),
    [[none.first.storyId, none.second.storyId, ["twin"], 1, "unjudged", false, now.toISOString()]],
  );
  assert.deepEqual(
    { ruleset: report.ruleset, asked: report.asked, yes: report.yes, noButOne: report.noButOne, twin: report.byKind.twin, name: report.byKind.name },
    { ruleset: STORY_KEY_VERSION, asked: 2, yes: 1, noButOne: 1, twin: { asked: 2, yes: 1 }, name: { asked: 0, yes: 0 } },
  );
  // Outside the period nothing is listed.
  const before = await storyQuestionsReport(new Date(now.getTime() - 3 * HOUR), new Date(now.getTime() - 2 * HOUR));
  assert.deepEqual({ asked: before.asked, unanswered: before.unanswered.length }, { asked: 0, unanswered: 0 });
});

test("the live judge answers as a trial: nothing merges, its calls are evaluations, and a lost trial never becomes the merge job", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  relation = "SAME_OCCURRENCE";
  const hits = provider.hits();
  const out = await convergeLive(at(now));
  assert.deepEqual(
    { mode: out.mode, pairs: out.pairs, asked: out.asked, yes: out.yes, error: out.error },
    { mode: "shadow", pairs: 1, asked: 1, yes: 1, error: undefined },
  );
  // Two random texts are not near-identical: the judge and the review model both read the pair.
  assert.equal(provider.hits(), hits + 2);
  const [row] = await sql<
    {
      first_relation: string;
      second_relation: string | null;
      merge: boolean;
      difference: string | null;
      into_story: string;
      report_a: string;
      report_b: string;
    }[]
  >`
    SELECT first_relation,second_relation,would_merge AS merge,difference,into_story,report_a,report_b FROM events.story_questions
    WHERE story_a=${pair.first.storyId} AND story_b=${pair.second.storyId}`;
  assert.deepEqual(
    { ...row, into_story: Number(row!.into_story) },
    {
      first_relation: "SAME_OCCURRENCE",
      second_relation: "SAME_OCCURRENCE",
      merge: true,
      difference: "合成差异",
      // The story whose first report is the earlier one would survive; the reports compared are the two cards.
      into_story: pair.first.storyId,
      report_a: pair.first.articleId,
      report_b: pair.second.articleId,
    },
  );
  assert.deepEqual(
    await live(pair.ids),
    [...pair.ids].sort((x, y) => x - y),
    "a yes in shadow merges nothing",
  );
  const merges = await sql`SELECT 1 FROM audit_log WHERE action='story.merge' AND subject=ANY(${pair.ids.map((id) => `story:${id}`)}::text[])`;
  assert.equal(merges.length, 0);

  const subjects = [`story:${pair.ids[0]}:${pair.ids[1]}`, `story:${pair.ids[1]}:${pair.ids[0]}`];
  const receipts = await sql<{ id: number; purpose: string; request: { usage_purpose?: string; receipt_scope?: string } }[]>`
    SELECT id,purpose,request FROM receipts WHERE subject=ANY(${subjects}::text[]) ORDER BY id`;
  assert.deepEqual(receipts.map((r) => r.purpose).sort(), ["group_story", "group_story_review"]);
  assert.ok(receipts.every((r) => r.request.usage_purpose === "evaluation" && r.request.receipt_scope === "evaluation-v1"));

  // The answer of a trial is lost: its release queues no merge job, and the two stories are still two.
  await sql`UPDATE receipts SET status='unknown',updated_at=now()-interval '31 minutes' WHERE id=ANY(${receipts.map((r) => r.id)}::bigint[])`;
  await sql`UPDATE receipt_attempts SET status='unknown',error='synthetic unknown result' WHERE receipt_id=ANY(${receipts.map((r) => r.id)}::bigint[])`;
  const released = await autoReleaseUnknownReceipts();
  assert.equal(released.released, 2);
  assert.equal(released.requeued, 0);
  const queued = await sql`SELECT 1 FROM pgboss.job WHERE name='news.events.consolidate' AND data->'storyIds' @> ${sql.json([pair.ids[0]])}`;
  assert.equal(queued.length, 0);
  assert.deepEqual(
    await live(pair.ids),
    [...pair.ids].sort((x, y) => x - y),
  );
});

test("two near-identical first reports are a yes on one reading: the row holds no second relation", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  // The two stories were founded on different copy; their first reports now read the same and carry one date.
  const [copy] = await sql<{ title: string; summary: string }[]>`SELECT title,summary FROM publications WHERE article_id=${pair.first.articleId}`;
  const published = new Date(Date.now() - 2 * HOUR);
  await sql`UPDATE publications SET title=${copy!.title},summary=${copy!.summary},published_at=${published} WHERE article_id=ANY(${[pair.first.articleId, pair.second.articleId]}::text[])`;
  relation = "SAME_OCCURRENCE";
  const hits = provider.hits();
  const out = await convergeLive(at(now));
  assert.deepEqual({ pairs: out.pairs, asked: out.asked, yes: out.yes, error: out.error }, { pairs: 1, asked: 1, yes: 1, error: undefined });
  assert.equal(provider.hits(), hits + 1);
  const [row] = await questions(pair.ids);
  assert.deepEqual({ merge: row!.merge, tries: row!.tries }, { merge: true, tries: 1 });
  const [relations] = await sql<{ first_relation: string; second_relation: string | null }[]>`
    SELECT first_relation,second_relation FROM events.story_questions WHERE story_a=${pair.first.storyId} AND story_b=${pair.second.storyId}`;
  assert.deepEqual({ ...relations }, { first_relation: "SAME_OCCURRENCE", second_relation: null });
  assert.deepEqual(
    await live(pair.ids),
    [...pair.ids].sort((x, y) => x - y),
  );
});

test("two stories a person took apart are not asked about, by the shadow or by the live judge, and no model is called", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const title = headline();
  const shown = [new Date(now.getTime() - 5 * HOUR), new Date(now.getTime() - 4 * HOUR)] as const;
  const [first, second] = [await card(shown[0], title), await card(shown[1], title)];
  const apart = { ids: [first.storyId, second.storyId] as [number, number] };
  const free = await twins(now);
  // An editor merged the two and the merge was undone: a person's decision that they are different events.
  const merged = await mergeStoryInto(second.storyId, first.storyId, "合成：同一件事", "admin:7");
  await undoStoryMerge({ mergeId: merged!.mergeId, reason: "合成：并错了", actor: "admin:8" });
  assert.deepEqual(
    await live(apart.ids),
    [...apart.ids].sort((x, y) => x - y),
  );
  // The merge and its undo republished both reports: shown again as the two cards the fixture made of them.
  await show(first.articleId, shown[0], title);
  await show(second.articleId, shown[1], title);
  const { ask, asked } = judge();
  const out = await convergeStories(ask, at(now));
  assert.deepEqual({ pairs: out.pairs, protected: out.protected, asked: out.asked }, { pairs: 2, protected: 1, asked: 1 });
  assert.deepEqual(asked, [free.ids]);
  assert.equal((await questions(apart.ids)).length, 0);
  // The live judge, which a report tied to both stories calls, leaves the pair alone too: no verdict, no call, no merge.
  relation = "SAME_OCCURRENCE";
  const hits = provider.hits();
  assert.deepEqual(await consolidate(apart.ids), []);
  assert.equal(provider.hits(), hits);
  assert.deepEqual(
    await live(apart.ids),
    [...apart.ids].sort((x, y) => x - y),
  );
});

// Keep this test last: it gives the worker's own shutdown signal, which cannot be taken back.
test("a run that is handed no signal heeds the worker's shutdown", async () => {
  await setSwitch("shadow");
  const now = saturdayNoon();
  const pair = await twins(now);
  const hits = provider.hits();
  await stopBoss();
  const out = await convergeLive(at(now));
  assert.deepEqual({ pairs: out.pairs, asked: out.asked, waiting: out.waiting, stopped: out.stopped }, { pairs: 1, asked: 0, waiting: 1, stopped: "shutdown" });
  assert.equal(provider.hits(), hits);
  assert.equal((await questions(pair.ids)).length, 0);
});
