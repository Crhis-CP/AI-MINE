// What the laws' three lists work out from the answers (TASK-1071). Pure functions, so tests can hold them to real
// documents.
import type { LawCard, LawDay, LawListed, LawPlace, LawSetCard } from "@amp/contracts/http/laws";
import { addCalendarMonths, addDays, isoWeekLabel, isoWeekRange } from "@amp/contracts/time";
import { daysBetween, type StatedNext, spanLabel } from "../lib/dates.ts";
import type { LawWords } from "./words.ts";

// ---- What a list needs of an answer; the rest stays on the server ---------------------------------------------------

function only<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, value[key]])) as Pick<T, K>;
}

const ROW = [
  "id",
  "policy_id",
  "headline",
  "summary",
  "place",
  "label",
  "status",
  "basis",
  "event",
  "next",
  "url",
  "original_changed",
  "changes",
  "changes_total",
] as const satisfies ReadonlyArray<keyof LawCard>;
/** A document in the list of what is new. */
export type LawRow = Pick<LawCard, (typeof ROW)[number]>;
export const rowOf = (card: LawCard): LawRow => only(card, ROW);

const DAY_LINE = ["date", "kind", "what", "who", "place", "document", "rule", "derived"] as const satisfies ReadonlyArray<keyof LawDay>;
/** A day a document sets, among the days ahead. */
export type DayLine = Pick<LawDay, (typeof DAY_LINE)[number]>;
export const dayLineOf = (day: LawDay): DayLine => only(day, DAY_LINE);

const SET_LINE = ["id", "name", "name_en", "place", "last_changed"] as const satisfies ReadonlyArray<keyof LawSetCard>;
/** A set of rules by its name alone. */
export type SetLine = Pick<LawSetCard, (typeof SET_LINE)[number]>;

const ENTRY = [
  "id",
  "policy_id",
  "headline",
  "original_title",
  "title",
  "language",
  "place",
  "label",
  "status",
  "published",
  "original_changed",
] as const satisfies ReadonlyArray<keyof LawListed>;
/** A document in the list of all of them. */
export type LawEntry = Pick<LawListed, (typeof ENTRY)[number]>;
export const entryOf = (document: LawListed): LawEntry => only(document, ENTRY);

/** The province a list is narrowed to: what its country lays down holds there as well. */
export interface Province {
  name: string;
  country: { code: string; name: string };
}
export function provinceOf(places: ReadonlyArray<{ place: LawPlace }>, code: string | undefined, english: boolean): Province | null {
  const place = places.find((each) => each.place.code === code)?.place;
  if (!place?.parent) return null;
  const name = (each: { label: string; label_en: string }) => (english ? each.label_en : each.label);
  return { name: name(place), country: { code: place.parent.code, name: name(place.parent) } };
}

// ---- What is new ----------------------------------------------------------------------------------------------------

/** A day further off than this is no reason to hurry. */
const SOON_DAYS = 60;
/** What a document asks to be done soon, at the end of its row: how long is left to comment, when it begins. */
export function nextNote(next: LawRow["next"], today: string, words: LawWords): string | null {
  const left = next ? daysBetween(today, next.date) : -1;
  if (!next || left < 0 || left > SOON_DAYS) return null;
  if (next.kind === "comment") return words.leftToComment(left);
  if (next.kind === "effective") return words.beginsIn(left);
  if (next.kind === "expires") return words.endsIn(left);
  return words.leftToAct(left);
}

/** The next day a document sets, as the countdown takes it (parts/dates.tsx). */
export function nextStated(next: NonNullable<LawRow["next"]>): StatedNext {
  return { what: next.what, when: next.date, day: { start: next.date, end: null, by: false } };
}

export interface DayAhead {
  date: string;
  left: number;
  lines: DayLine[];
}
/** The days ahead, each once with everything that falls on it. */
export function daysOf(lines: readonly DayLine[], today: string): DayAhead[] {
  const days = new Map<string, DayLine[]>();
  for (const line of lines) days.set(line.date, [...(days.get(line.date) ?? []), line]);
  return [...days].map(([date, together]) => ({ date, left: daysBetween(today, date), lines: together }));
}

/** The sets of rules that changed last, the newest first. */
export function lastChangedSets(sets: readonly LawSetCard[], n: number): SetLine[] {
  return sets
    .filter(({ last_changed }) => last_changed !== null)
    .sort((a, b) => b.last_changed!.localeCompare(a.last_changed!))
    .slice(0, n)
    .map((set) => only(set, SET_LINE));
}

// ---- All documents --------------------------------------------------------------------------------------------------

export type Period = { from: string; to: string } | { month: string } | { year: string } | { until: string } | "undated";
export interface DocumentGroup {
  key: string;
  period: Period;
  documents: LawEntry[];
}

/**
 * Documents by when they were published: this month's and last month's by the week, up to a year before this one by the
 * month, two more by the year, and all before them together: of those only the few still in use are kept. A month that
 * was asked for (`narrowed`) is told by the week. No week runs over the edge of what is told by weeks, so no month is
 * split between the two.
 */
export function documentGroups(documents: readonly LawEntry[], today: string, narrowed: boolean): DocumentGroup[] {
  const weeksFrom = addCalendarMonths(`${today.slice(0, 7)}-01`, -1),
    thisYear = Number(today.slice(0, 4)),
    monthsFrom = `${thisYear - 1}-01-01`,
    lastOfOld = String(thisYear - 4);
  const periodOf = (published: string | null): [string, Period] => {
    if (!published) return ["undated", "undated"];
    const month = published.slice(0, 7);
    if (narrowed || published >= weeksFrom) {
      const { start, end } = isoWeekRange(isoWeekLabel(published))!;
      const first = narrowed ? `${month}-01` : weeksFrom,
        last = narrowed ? addDays(addCalendarMonths(first, 1), -1) : end;
      const from = start < first ? first : start,
        to = end > last ? last : end;
      return [from, { from, to }];
    }
    if (published >= monthsFrom) return [month, { month }];
    const year = published.slice(0, 4);
    return year > lastOfOld ? [year, { year }] : ["old", { until: lastOfOld }];
  };
  const groups = new Map<string, DocumentGroup>();
  for (const document of documents) {
    const [key, period] = periodOf(document.published);
    const group = groups.get(key);
    if (group) group.documents.push(document);
    else groups.set(key, { key, period, documents: [document] });
  }
  return [...groups.values()];
}

/** "12月14日至20日", "11月", "2025年11月", "2024年", "2022年和更早". */
export function periodName(period: Period, today: string, words: LawWords, english: boolean): string {
  if (period === "undated") return words.undated;
  if ("year" in period) return words.year(period.year);
  if ("until" in period) return words.untilYear(period.until);
  if ("month" in period) return words.month(period.month, period.month.slice(0, 4) !== today.slice(0, 4));
  return spanLabel({ start: period.from, end: period.to === period.from ? null : period.to, by: false }, today, english);
}

const MONTHS_DRAWN = 24;
export interface MonthBead {
  month: string;
  count: number;
  /** Its size in pixels: the area goes by the count. */
  size: number;
}
/**
 * The last two years, a bead a month however few there are in it, and how many are older. With few documents a month the
 * beads stay small, so that one document never looks like a flood.
 */
export function monthBeads(
  counts: ReadonlyArray<{ month: string; count: number }>,
  today: string,
): { beads: MonthBead[]; older: { before: string; count: number } } {
  const byMonth = new Map(counts.map(({ month, count }) => [month, count]));
  const start = addCalendarMonths(`${today.slice(0, 7)}-01`, 1 - MONTHS_DRAWN).slice(0, 7);
  const months = Array.from({ length: MONTHS_DRAWN }, (_, i) => addCalendarMonths(`${start}-01`, i).slice(0, 7));
  const most = Math.max(9, ...months.map((month) => byMonth.get(month) ?? 0));
  return {
    beads: months.map((month) => {
      const count = byMonth.get(month) ?? 0;
      return { month, count, size: count ? Math.round(10 + 30 * Math.sqrt(count / most)) : 4 };
    }),
    older: { before: start, count: counts.reduce((sum, { month, count }) => (month < start ? sum + count : sum), 0) },
  };
}

// ---- The rules as they stand ----------------------------------------------------------------------------------------

/** A rule changed since this day is news on its card: a bead stands before it, and what it was after it. */
export const newsSince = (today: string): string => `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;

/** Cards by country, the country with the most of them first; a province's stand with its country's. */
export function setsByCountry(sets: readonly LawSetCard[]): Array<{ country: LawSetCard["place"]; sets: LawSetCard[] }> {
  const groups = new Map<string, { country: LawSetCard["place"]; sets: LawSetCard[] }>();
  for (const set of sets) {
    const country = set.place.parent ? { ...set.place.parent, parent: null } : set.place;
    const group = groups.get(country.code);
    if (group) group.sets.push(set);
    else groups.set(country.code, { country, sets: [set] });
  }
  return [...groups.values()].sort((a, b) => b.sets.length - a.sets.length);
}
