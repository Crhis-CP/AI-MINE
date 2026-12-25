// What the home page works out before it draws (TASK-1043): the picked reports put together by event, the event that
// leads, the order within a day, the days ahead. Plain functions over the /api/v3 answers, so the server and the browser
// come to the same page. Which reports are picked, and how they score, is decided long before: this only lays them out.
import type { z } from "zod";
import type { V3Milestones, V3StoryCard } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import type { Place } from "../../app/lib/tracking.ts";
import { placeOf } from "../../app/lib/tracking-progress.ts";
import type { Card } from "../feed/card.tsx";
import { type Soon, type StatedNext, upcoming } from "../lib/dates.ts";

const HOUR_MS = 3_600_000;

/** What the list says of an event beside its picked reports, from the batch read of events (/api/v3/stories). */
export interface EventLine {
  title: string;
  reports: number;
  outlets: number;
  /** The soonest day its reports name, close enough to be worth a word in the row. */
  next: StatedNext | null;
  /** How it stands, where a reader who begins to track it here starts from. */
  place: Place;
}
/** What is known of the events on the list, by the id each has now. */
export interface EventLines {
  lines: Record<string, EventLine>;
  /** Events merged into another since their report was listed: the old id, and the one it is under now. */
  moved: Record<string, string>;
}
export const NO_EVENTS: EventLines = { lines: {}, moved: {} };

type StoryCard = z.infer<typeof V3StoryCard>;
export function eventLine(story: Pick<StoryCard, "title" | "report_count" | "source_count" | "next" | "developments">, today: string): EventLine {
  const { soon } = upcoming(story.next, today);
  return {
    title: story.title,
    reports: story.report_count,
    outlets: story.source_count,
    next: soon && { what: soon.what, when: soon.when, day: soon.day },
    place: placeOf(story.developments),
  };
}
/** Later answers are the newer ones. */
export const withEvents = (known: EventLines, more: EventLines): EventLines => ({
  lines: { ...known.lines, ...more.lines },
  moved: { ...known.moved, ...more.moved },
});

/** The event a report belongs to, by the id it was listed under; null for one that stands alone. */
export const eventOf = (card: Pick<Card, "story_progress" | "fact_group">): string | null =>
  card.story_progress?.story.id ?? card.fact_group?.story?.id ?? null;
/** What that event is called, as the report's card has it. */
export const eventName = (card: Pick<Card, "story_progress" | "fact_group">): string | null =>
  card.story_progress?.story.title ?? card.fact_group?.story?.title ?? null;
/** The events of these reports, each once. */
export const eventsOf = (cards: readonly Card[]): string[] => [...new Set(cards.flatMap((card) => eventOf(card) ?? []))];

/** One event on the list, however many of its reports were picked; or a report that belongs to none. */
export interface Row {
  event: string | null;
  /** Its picked reports on the list, the newest first. */
  cards: Card[];
  /** The Beijing day the latest of them was picked. */
  day: string;
  /** The one that speaks for it: the highest score of that day. */
  top: Card;
}

/** What names a row on the page: its event, or the one report it is. */
export const rowKey = ({ event, cards }: Pick<Row, "event" | "cards">): string => event ?? cards[0]!.key;

const score = (card: Card): number => card.item.score ?? -1;
/** The highest score; of equals the first, which on this list is the later one. */
const best = (cards: readonly Card[]): Card => cards.reduce((a, b) => (score(b) > score(a) ? b : a));

/** The list's reports, newest first, as one row per event. An event picked on several days stands on the last of them. */
export function rowsOf(cards: readonly Card[], { moved }: Pick<EventLines, "moved">): Row[] {
  const rows = new Map<string, Card[]>();
  for (const card of cards) {
    const listed = eventOf(card);
    const event = listed && (moved[listed] ?? listed);
    const key = event ?? `report:${card.key}`;
    const row = rows.get(key);
    if (row) row.push(card);
    else rows.set(key, [card]);
  }
  return [...rows].map(([key, own]) => {
    const day = beijingDate(own[0]!.anchor_at);
    return { event: key.startsWith("report:") ? null : key, cards: own, day, top: best(own.filter((card) => beijingDate(card.anchor_at) === day)) };
  });
}

export interface Day {
  day: string;
  rows: Row[];
}
/** The rows by day, newest day first; within a day the highest score first, and of equals the later. */
export function daysOf(rows: readonly Row[]): Day[] {
  const days = new Map<string, Row[]>();
  for (const row of rows) {
    const day = days.get(row.day);
    if (day) day.push(row);
    else days.set(row.day, [row]);
  }
  return [...days]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, own]) => ({ day, rows: own.sort((a, b) => score(b.top) - score(a.top) || Date.parse(b.top.anchor_at) - Date.parse(a.top.anchor_at)) }));
}

/** A row and its place in its day, which it keeps while others are left out. */
export interface Placed {
  row: Row;
  place: number;
}
export interface Block {
  day: string;
  rows: Placed[];
}
/** The list under the head of the page: the days with rows left to show, without the one that leads (`leading`: its key). */
export function blocksOf(rows: readonly Row[], { leading, shows }: { leading: string | null; shows: (row: Row) => boolean }): Block[] {
  return daysOf(rows.filter((row) => rowKey(row) !== leading))
    .map(({ day, rows: own }) => ({ day, rows: own.map((row, i) => ({ row, place: i + 1 })).filter(({ row }) => shows(row)) }))
    .filter((block) => block.rows.length > 0);
}

/**
 * The oldest day on the list when some of its reports are still to come: its order would change as they do, so it waits
 * for them. Null when the day is whole, or is the only one there is.
 */
export function unfinishedDay(cards: readonly Card[], counts: Readonly<Record<string, number>>, more: boolean): string | null {
  const last = cards.at(-1);
  if (!more || !last) return null;
  const day = beijingDate(last.anchor_at);
  if (beijingDate(cards[0]!.anchor_at) === day) return null;
  const listed = cards.filter((card) => beijingDate(card.anchor_at) === day).length;
  return listed < (counts[day] ?? Number.POSITIVE_INFINITY) ? day : null;
}

/** The moment the last 24 hours began, by the hour the list was read: within one hour every reader has the same page. */
export function leadSince(readAt: string): string {
  return new Date(Math.floor(Date.parse(readAt) / HOUR_MS) * HOUR_MS - 24 * HOUR_MS).toISOString();
}
/**
 * The event that leads the page: the highest score of the last 24 hours; when those brought none, of the last day that
 * did. `top` is the report that scored it. Null when the list is empty.
 */
export function leadOf(rows: readonly Row[], since: string): Row | null {
  const from = Date.parse(since);
  const within = rows.flatMap((row) => {
    const recent = row.cards.filter((card) => Date.parse(card.anchor_at) >= from);
    return recent.length ? [{ ...row, top: best(recent) }] : [];
  });
  const latest = rows.reduce((day, row) => (row.day > day ? row.day : day), "");
  const pool = within.length ? within : rows.filter((row) => row.day === latest);
  return pool.length ? pool.reduce((a, b) => (score(b.top) > score(a.top) ? b : a)) : null;
}
/** What led an earlier answer, as the rows are now, speaking through the same report; null once that is gone. */
export function stillLeads(rows: readonly Row[], lead: Row): Row | null {
  const row = rows.find((one) => rowKey(one) === rowKey(lead));
  const top = row?.cards.find((card) => card.key === lead.top.key);
  return row && top ? { ...row, top } : null;
}
/** Whether reading on could still change which event leads: the last 24 hours are not all on the list, or their last day is not. */
export function leadOpen(cards: readonly Card[], since: string, counts: Readonly<Record<string, number>>, more: boolean): boolean {
  const last = cards.at(-1);
  if (!more || !last) return false;
  if (Date.parse(last.anchor_at) >= Date.parse(since)) return true;
  // Everything listed so far is of one day, and that day has more: it is still short of its best.
  const day = beijingDate(last.anchor_at);
  return beijingDate(cards[0]!.anchor_at) === day && cards.length < (counts[day] ?? 0);
}

/** A step on the way the leading event came. */
export interface LeadStep {
  id: string;
  title: string;
  day: string;
}
/** What the head of the page tells of the event that leads it, beside its report. */
export interface LeadStory {
  title: string;
  /** Where it stands; null when that is only its title again. */
  latest: string | null;
  reports: number;
  outlets: number;
  /** When its newest report came out. */
  latestAt: string;
  soon: Soon | null;
  steps: number;
  /** Its newest steps. */
  recent: LeadStep[];
  /** The first of all, when it is not one of those. */
  first: LeadStep | null;
}
const LEAD_STEPS = 3;
const leadStep = ({ fact_id, title, day }: StoryCard["developments"][number]): LeadStep => ({ id: fact_id, title, day });
export function leadStory(story: StoryCard, today: string): LeadStory {
  const recent = story.developments.slice(0, LEAD_STEPS).map(leadStep);
  const first = story.first_development ?? story.developments.at(-1);
  return {
    title: story.title,
    latest: story.latest && story.latest !== story.title ? story.latest : null,
    reports: story.report_count,
    outlets: story.source_count,
    latestAt: story.latest_at,
    soon: upcoming(story.next, today).soon,
    steps: story.development_count,
    recent,
    first: first && !recent.some((step) => step.id === first.fact_id) ? leadStep(first) : null,
  };
}

/** A step of an event, and when it was taken. */
interface StepTaken {
  title: string;
  at: string;
}
/** Where a report stands on the way its event has come, as its card tells it. */
export interface Progress {
  /** Which step the report belongs to; null when the card does not say. */
  step: number | null;
  steps: number;
  /** The newest step, when the report is of an earlier one. */
  latest: StepTaken | null;
  /** The step before the report's own. */
  previous: StepTaken | null;
  /** How many reports tell what led to the event. */
  background: number;
}
/** Null when there is nothing to tell: the event's only step, or a report that stands alone. */
export function progressOf({ story_progress: story, fact_group: group }: Pick<Card, "story_progress" | "fact_group">): Progress | null {
  if (story) {
    const { position, development_count: steps, latest, previous, background_count: background } = story;
    return steps > 1 || background > 0 ? { step: position, steps, latest, previous, background } : null;
  }
  if (!group?.latest_development || group.development_count <= 1) return null;
  return { step: null, steps: group.development_count, latest: group.latest_development, previous: null, background: 0 };
}

/** Every report a row stands for: its picks, and the ones folded under them. */
export const reportsUnder = (row: Pick<Row, "cards">): string[] => [
  ...new Set(row.cards.flatMap((card) => [card.item.id, ...(card.report_group?.member_ids ?? card.fact_group?.member_ids ?? [])])),
];
/** Read once the report it shows was: another in its place makes the row unread again. */
export const isRead = (row: Pick<Row, "top">, read: ReadonlySet<string>): boolean => read.has(row.top.item.id);

/** How many outlets and reports a row stands for: the event's own counts, or what its card says until those are known. */
export function countsOf({ top }: Pick<Row, "top">, line: EventLine | undefined): { outlets: number; reports: number } {
  if (line) return { outlets: line.outlets, reports: line.reports };
  const group = top.report_group ?? top.fact_group;
  return { outlets: 1 + (group?.additional_source_count ?? 0), reports: group?.report_count ?? 1 };
}

type Milestone = z.infer<typeof V3Milestones>["items"][number];
/** The stated days ahead, soonest first, with what is stated for each. */
export interface DayAhead {
  /** The day, the span or the deadline as one key: what falls on the same one stands together. */
  key: string;
  day: Milestone["day"];
  /** Days until it, or until the last day of a span that has begun. */
  left: number;
  items: Milestone[];
}
export function daysAhead(items: readonly Milestone[], today: string): DayAhead[] {
  const days = new Map<string, DayAhead>();
  for (const item of items) {
    const { start, end, by } = item.day;
    const key = `${start}|${end ?? ""}|${by ? "by" : ""}`;
    const until = start >= today ? start : (end ?? start);
    const left = Math.round((Date.parse(until) - Date.parse(today)) / 86_400_000);
    if (left < 0) continue;
    const known = days.get(key);
    if (known) known.items.push(item);
    else days.set(key, { key, day: item.day, left, items: [item] });
  }
  return [...days.values()].sort((a, b) => a.left - b.left || a.key.localeCompare(b.key));
}
