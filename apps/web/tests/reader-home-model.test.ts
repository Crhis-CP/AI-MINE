// How the home page puts the picked reports together (TASK-1043): one row per event on the last day it was picked, the
// highest score first within a day, the event that leads, and which day waits for the rest of its reports.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEWS_COUNTRIES } from "@amp/industry/jurisdictions";
import { WORLD_POINTS } from "../app/lib/world-points.ts";
import type { Card } from "../reader/feed/card.tsx";
import {
  blocksOf,
  countsOf,
  daysAhead,
  daysOf,
  eventLine,
  eventsOf,
  isRead,
  leadOf,
  leadOpen,
  leadSince,
  leadStory,
  NO_EVENTS,
  progressOf,
  reportsUnder,
  rowKey,
  rowsOf,
  unfinishedDay,
} from "../reader/home/model.ts";

/** `at` in Beijing time, "12-22 09:30"; the list gives the newest first. */
const at = (local: string) => new Date(`2026-${local.replace(" ", "T")}:00+08:00`).toISOString();
function card(id: string, local: string, score: number | null, event: string | null = null, group: Partial<NonNullable<Card["fact_group"]>> = {}): Card {
  return {
    key: `i:${id}`,
    anchor_at: at(local),
    item: { id, title: id, score } as Card["item"],
    fact_group: event
      ? {
          id: `f-${id}`,
          story: { id: event, title: event },
          report_count: 2,
          additional_source_count: 1,
          development_count: 1,
          latest_development: null,
          member_ids: [id, `${id}-2`],
          ...group,
        }
      : null,
    report_group: null,
    story_progress: null,
  } as unknown as Card;
}
const names = (cards: Card[]) => daysOf(rowsOf(cards, NO_EVENTS)).map(({ day, rows }) => [day, ...rows.map((row) => row.top.item.id)]);

test("an event is one row, on the last day one of its reports was picked", () => {
  const cards = [card("a2", "12-23 09:00", 70, "A"), card("b", "12-22 20:00", 66), card("a1", "12-22 10:00", 79, "A"), card("c", "12-21 08:00", 72, "C")];
  const rows = rowsOf(cards, NO_EVENTS);
  assert.deepEqual(
    rows.map((row) => [row.event, row.day, row.cards.map((c) => c.item.id)]),
    [
      ["A", "2026-12-23", ["a2", "a1"]],
      [null, "2026-12-22", ["b"]],
      ["C", "2026-12-21", ["c"]],
    ],
  );
  assert.equal(rows[0]!.top.item.id, "a2", "the last day's report speaks for the event, whatever an older one scored");
  assert.deepEqual(eventsOf(cards), ["A", "C"]);
});

test("a day runs from the highest score down, the later first of equals and one without a score last", () => {
  assert.deepEqual(
    names([
      card("late-low", "12-22 22:00", 65),
      card("none", "12-22 21:00", null),
      card("late-equal", "12-22 20:00", 71.5),
      card("equal", "12-22 09:00", 71.5),
      card("high", "12-22 08:00", 78.2),
      card("older", "12-21 23:59", 90),
    ]),
    [
      ["2026-12-22", "high", "late-equal", "equal", "late-low", "none"],
      ["2026-12-21", "older"],
    ],
  );
});

test("several reports of one event in a day show the one that scored highest", () => {
  const [row] = rowsOf([card("a3", "12-22 22:00", 66, "A"), card("a2", "12-22 20:00", 74, "A"), card("a1", "12-22 10:00", 70, "A")], NO_EVENTS);
  assert.equal(row!.top.item.id, "a2");
  assert.deepEqual(reportsUnder(row!), ["a3", "a3-2", "a2", "a2-2", "a1", "a1-2"]);
});

test("the event that leads leaves the list, and a row keeps its place in its day while others are left out", () => {
  const rows = rowsOf(
    [
      card("a", "12-22 22:00", 80, "A"),
      card("b", "12-22 20:00", 74, "B"),
      card("c", "12-22 10:00", 70),
      card("d", "12-22 09:00", 66),
      card("e", "12-21 09:00", 90),
    ],
    NO_EVENTS,
  );
  const shown = (leave: string[]) =>
    blocksOf(rows, { leading: rowKey(rows[0]!), shows: (row) => !leave.includes(row.top.item.id) }).map(({ day, rows: own }) => [
      day,
      ...own.map(({ row, place }) => `${place} ${row.top.item.id}`),
    ]);
  assert.deepEqual(shown([]), [
    ["2026-12-22", "1 b", "2 c", "3 d"],
    ["2026-12-21", "1 e"],
  ]);
  assert.deepEqual(shown(["b", "e"]), [["2026-12-22", "2 c", "3 d"]], "a day with nothing left has no name on the page");
});

test("a row is named by its event, or else by its card, so it is the same row on the server and after more is loaded", () => {
  const [event, alone] = rowsOf([card("a", "12-22 22:00", 80, "A"), card("b", "12-22 20:00", 74)], NO_EVENTS);
  assert.equal(rowKey(event!), "A");
  assert.equal(rowKey(alone!), "i:b");
});

test("reports listed under an event that has since been merged stand with the one it became", () => {
  const cards = [card("a", "12-22 22:00", 66, "A"), card("b", "12-22 20:00", 74, "B")];
  assert.deepEqual(
    rowsOf(cards, { moved: { B: "A" } }).map((row) => [row.event, row.top.item.id]),
    [["A", "b"]],
  );
});

test("the lead is the highest score of the last 24 hours, whichever day that was", () => {
  const since = leadSince(at("12-23 04:45"));
  assert.equal(since, at("12-22 04:00"), "counted from the hour the list was read");
  const cards = [
    card("today", "12-23 03:00", 68),
    card("evening", "12-22 18:00", 77, "E"),
    card("before", "12-22 03:59", 95),
    card("older", "12-20 10:00", 99),
  ];
  assert.equal(leadOf(rowsOf(cards, NO_EVENTS), since)!.top.item.id, "evening");
});

test("an event leads with what it scored in those hours, not with an older report of it", () => {
  const cards = [card("a2", "12-23 03:00", 69, "A"), card("b", "12-22 20:00", 72), card("a1", "12-20 10:00", 90, "A")];
  const since = leadSince(at("12-23 04:45"));
  assert.equal(leadOf(rowsOf(cards, NO_EVENTS), since)!.top.item.id, "b");
});

test("without a pick in 24 hours the last day that had one gives the lead, and an empty list none", () => {
  const since = leadSince(at("12-23 04:45"));
  const cards = [card("low", "12-20 22:00", 66), card("high", "12-20 08:00", 80), card("older", "12-19 10:00", 99)];
  assert.equal(leadOf(rowsOf(cards, NO_EVENTS), since)!.top.item.id, "high");
  assert.equal(leadOf([], since), null);
});

test("a day that is still short of reports waits for them, unless it is all there is", () => {
  const cards = [card("a", "12-22 22:00", 66), card("b", "12-21 20:00", 74), card("c", "12-21 10:00", 70)];
  assert.equal(unfinishedDay(cards, { "2026-12-22": 1, "2026-12-21": 3 }, true), "2026-12-21");
  assert.equal(unfinishedDay(cards, { "2026-12-22": 1, "2026-12-21": 2 }, true), null, "the page ended where the day did");
  assert.equal(unfinishedDay(cards, { "2026-12-22": 1, "2026-12-21": 3 }, false), null, "nothing more will come");
  assert.equal(unfinishedDay(cards, {}, true), "2026-12-21", "an uncounted day may have more");
  assert.equal(unfinishedDay(cards.slice(1), { "2026-12-21": 3 }, true), null);
});

test("the server reads on until the last 24 hours, or else their last day, are all there", () => {
  const since = leadSince(at("12-23 04:45"));
  const busy = [card("a", "12-23 04:00", 66), card("b", "12-22 20:00", 74)];
  assert.equal(leadOpen(busy, since, { "2026-12-23": 1, "2026-12-22": 30 }, true), true);
  assert.equal(leadOpen(busy, since, {}, false), false);
  assert.equal(leadOpen([...busy, card("c", "12-22 02:00", 70)], since, { "2026-12-22": 30 }, true), false);
  const quiet = [card("a", "12-20 22:00", 66), card("b", "12-20 20:00", 74)];
  assert.equal(leadOpen(quiet, since, { "2026-12-20": 3 }, true), true);
  assert.equal(leadOpen(quiet, since, { "2026-12-20": 2 }, true), false);
});

test("a row is read once the report it shows was, and unread again when another takes its place", () => {
  const [a1, a2] = [card("a1", "12-22 20:00", 74, "A"), card("a2", "12-22 22:00", 66, "A")];
  const [row] = rowsOf([a2, a1], NO_EVENTS);
  assert.equal(isRead(row!, new Set(["a2"])), false, "another report of the event is not this one");
  assert.equal(isRead(row!, new Set(["a1"])), true);
  const [later] = rowsOf([card("a3", "12-22 23:00", 80, "A"), a2, a1], NO_EVENTS);
  assert.equal(isRead(later!, new Set(["a1", "a2"])), false);
});

test("a row counts the event's own outlets and reports, and until they are known what its card says", () => {
  const [row] = rowsOf([card("a", "12-22 22:00", 66, "A", { report_count: 4, additional_source_count: 2 })], NO_EVENTS);
  assert.deepEqual(countsOf(row!, undefined), { outlets: 3, reports: 4 });
  const line = eventLine({ title: "A", report_count: 30, source_count: 12, next: [], developments: [] }, "2026-12-23");
  assert.deepEqual(countsOf(row!, line), { outlets: 12, reports: 30 });
  const [alone] = rowsOf([card("b", "12-22 22:00", 66)], NO_EVENTS);
  assert.deepEqual(countsOf(alone!, undefined), { outlets: 1, reports: 1 });
});

test("a row names the soonest stated day within two months, and none that has passed or is far off", () => {
  const next = (start: string, what = start) => ({ what, when: start, day: { start, end: null, by: false } });
  const event = { title: "A", report_count: 2, source_count: 2, developments: [] };
  const lineOf = (...days: string[]) => eventLine({ ...event, next: days.map((day) => next(day)) }, "2026-12-23").next?.day?.start ?? null;
  assert.equal(lineOf("2027-01-28", "2027-01-10", "2026-12-20"), "2027-01-10");
  assert.equal(lineOf("2026-12-20", "2027-06-30"), null);
  assert.equal(eventLine({ ...event, next: [{ what: "x", when: "2027年第一季度", day: null }] }, "2026-12-23").next, null);
});

/** An event as /api/v3/stories gives it, `steps` of them named "step 1" (the first) to the newest. */
function story(steps: number, rest: Partial<Parameters<typeof leadStory>[0]> = {}): Parameters<typeof leadStory>[0] {
  const step = (n: number) => ({
    fact_id: `f${n}`,
    title: `step ${n}`,
    day: `2026-12-${String(n).padStart(2, "0")}`,
    occurred_at: null,
    first_report_at: at("12-22 08:00"),
    first_public_at: at("12-22 08:05"),
    report_count: 1,
  });
  const newest = Array.from({ length: steps }, (_, i) => step(steps - i));
  return {
    id: "A",
    title: "事件",
    status: "active",
    latest: "走到这一步",
    report_count: 9,
    source_count: 4,
    official_count: 0,
    first_report_at: at("12-01 08:00"),
    latest_at: at("12-22 08:00"),
    key_changes: [],
    next: [],
    development_count: steps,
    developments: newest.slice(0, 12),
    first_development: steps > 12 ? step(1) : null,
    ...rest,
  };
}

test("a reader who tracks an event from the list begins at its newest step, knowing what the site had by then", () => {
  assert.deepEqual(eventLine(story(4), "2026-12-23").place, { at: at("12-22 08:05"), step: "f4" });
  assert.deepEqual(eventLine({ title: "A", report_count: 1, source_count: 1, next: [], developments: [] }, "2026-12-23").place, {});
});

test("the head of the page tells the newest three steps and the first, each once", () => {
  const told = (steps: number) => {
    const { recent, first } = leadStory(story(steps), "2026-12-23");
    return [recent.map((step) => step.id), first?.id ?? null];
  };
  assert.deepEqual(told(1), [["f1"], null]);
  assert.deepEqual(told(3), [["f3", "f2", "f1"], null]);
  assert.deepEqual(told(4), [["f4", "f3", "f2"], "f1"]);
  assert.deepEqual(told(29), [["f29", "f28", "f27"], "f1"], "the first is known even where the steps between are not");
});

test("where the event stands is told unless it is only its title again", () => {
  assert.equal(leadStory(story(2), "2026-12-23").latest, "走到这一步");
  assert.equal(leadStory(story(2, { latest: "事件" }), "2026-12-23").latest, null);
  assert.equal(leadStory(story(2, { latest: null }), "2026-12-23").latest, null);
});

test("a report's place among its event's steps is told where there is more than one, or reports of what led to it", () => {
  const taken = { title: "一步", at: at("12-20 09:00") };
  const progress = (rest: Partial<NonNullable<Card["story_progress"]>>) =>
    progressOf({
      ...card("a", "12-22 09:00", 70, "A"),
      story_progress: { story: { id: "A", title: "A" }, development_count: 1, position: 1, previous: null, latest: null, background_count: 0, ...rest },
    } as Card);
  assert.deepEqual(progress({ development_count: 3, position: 2, previous: taken, latest: taken }), {
    step: 2,
    steps: 3,
    latest: taken,
    previous: taken,
    background: 0,
  });
  assert.equal(progress({}), null, "the only step says nothing the row does not");
  assert.equal(progress({ background_count: 2 })?.background, 2);
  // A card that knows only that its event has moved on.
  const moved = card("b", "12-22 09:00", 70, "B", { development_count: 2, latest_development: { id: "f", ...taken } });
  assert.deepEqual([progressOf(moved)?.step, progressOf(moved)?.steps, progressOf(moved)?.latest?.title], [null, 2, "一步"]);
  assert.equal(progressOf(card("c", "12-22 09:00", 70)), null);
});

test("the days ahead run from the soonest, what falls on one day together", () => {
  const item = (what: string, start: string, end: string | null = null, by = false) => ({
    what,
    when: start,
    day: { start, end, by },
    event: { id: what, title: what },
  });
  const days = daysAhead(
    [
      item("a", "2027-01-01"),
      item("b", "2026-12-31"),
      item("c", "2027-01-01"),
      item("span", "2026-12-20", "2026-12-25"),
      item("by", "2027-01-01", null, true),
      item("gone", "2026-12-20"),
    ],
    "2026-12-23",
  );
  assert.deepEqual(
    days.map(({ day, left, items }) => [day.start, day.by, left, items.map(({ what }) => what)]),
    [
      ["2026-12-20", false, 2, ["span"]],
      ["2026-12-31", false, 8, ["b"]],
      ["2027-01-01", false, 9, ["a", "c"]],
      ["2027-01-01", true, 9, ["by"]],
    ],
  );
});

test("every country the news is sorted by has its place on the map", () => {
  assert.deepEqual(
    NEWS_COUNTRIES.map(({ id }) => id).filter((id) => !WORLD_POINTS[id]),
    [],
  );
});
