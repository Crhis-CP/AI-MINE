// Days as the event page, the home page and the tracking board name them (TASK-1043).
import { dateFormatFor } from "../../app/lib/format.ts";

const DAY_MS = 86_400_000;
/** Whole days from one ISO date to another; negative when it is behind. */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** The furthest a stated day is counted down to; further off it is only a date. */
const COUNTDOWN_DAYS = 60;
/** As near as that a day needs no year: 1月10日 seen in December is the coming one. 5月1日 could be either. */
const inQuestion = (day: string, today: string) => day.slice(0, 4) !== today.slice(0, 4) && Math.abs(daysBetween(today, day)) > COUNTDOWN_DAYS;

/** "1月10日", or "2028年1月1日" once the year is in question. */
export function dayLabel(day: string, today: string, english: boolean): string {
  const label = dateFormatFor(english).monthDay(day);
  if (!inQuestion(day, today)) return label;
  return english ? `${label}, ${day.slice(0, 4)}` : `${day.slice(0, 4)}年${label}`;
}

/** A stated day, the span of days it covers, or the deadline it sets: "1月10日", "1月10日至15日", "6月30日前". */
export function spanLabel(stated: { start: string; end: string | null; by: boolean }, today: string, english: boolean): string {
  const start = dayLabel(stated.start, today, english);
  if (!stated.end) return stated.by ? (english ? `by ${start}` : `${start}前`) : start;
  const sameMonth = stated.end.slice(0, 7) === stated.start.slice(0, 7);
  const last = Number(stated.end.slice(8));
  if (!english) return `${start}至${sameMonth ? `${last}日` : dayLabel(stated.end, today, false)}`;
  if (!sameMonth) return `${start} – ${dayLabel(stated.end, today, true)}`;
  const [day, year] = start.split(", ");
  return `${day}–${last}${year ? `, ${year}` : ""}`;
}

/** A next step as the reports state it, with the calendar day its words name (V3Milestone). */
export interface StatedNext {
  what: string;
  when: string;
  day: { start: string; end: string | null; by: boolean } | null;
  /** How the day was worked out, where the source does not name it. */
  note?: string | null;
}
/** `left`: days to it, or to the end of a span that has begun; negative once passed, null when the words name no day. */
export type Upcoming = StatedNext & { left: number | null };
/** The one counted down to; `until` is the day it is counted to. */
export type Soon = StatedNext & { left: number; until: string };

/** Whether every stated day has gone by: what was planned, no longer what comes next. */
export const allPassed = (next: readonly StatedNext[], today: string): boolean =>
  next.length > 0 && next.every(({ day }) => day !== null && (day.end ?? day.start) < today);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PERIOD = /^(?:(\d{4})(财)?年)?(?:第?([一二三四1-4])季度|([上下])半年|年?(初|中|底|末)期?|(\d{1,2})月)?(之前|以前|前)?$/;
const PART: Record<string, string> = { 初: "early ", 中: "mid-", 底: "the end of ", 末: "the end of " };
function periodInEnglish(text: string): string | null {
  const named = PERIOD.exec(text);
  if (!named) return null;
  const [, digits, fiscal, quarter, half, part, month, before] = named;
  const year = digits ? `${fiscal ? "FY" : ""}${digits}` : "";
  const name = month ? MONTHS[Number(month) - 1] : null;
  // Without its year only a month says when.
  if (name === undefined || !(year || name)) return null;
  if (part) return `${before ? (PART[part]!.startsWith("the") ? "by " : "before ") : ""}${PART[part]}${year}`;
  const said = quarter
    ? `Q${"一二三四".indexOf(quarter) + 1 || quarter} ${year}`
    : half
      ? `${half === "上" ? "first" : "second"} half of ${year}`
      : [name, year].filter(Boolean).join(" ");
  return before ? `before ${said}` : said;
}
/** The reports' own words for a time that is no single day ("2027年第一季度", "2028年初"), in English; null for any other wording. */
export function periodLabel(when: string): string | null {
  const parts = when
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .split(/[至到]/)
    .map(periodInEnglish);
  return parts.length <= 2 && parts.every((part) => part !== null) ? parts.join(" – ") : null;
}

/** The soonest stated day still ahead to count down to, and the rest: days ahead, then undated ones, then those gone by. */
export function upcoming(next: readonly StatedNext[], today: string): { soon: Soon | null; rest: Upcoming[] } {
  const rank = (left: number | null) => (left === null ? 1 : left < 0 ? 2 : 0);
  const all = next
    .map((entry) => {
      const until = entry.day && (entry.day.start >= today ? entry.day.start : (entry.day.end ?? entry.day.start));
      return { entry, until, left: until ? daysBetween(today, until) : null };
    })
    .sort((a, b) => rank(a.left) - rank(b.left) || (a.left ?? 0) - (b.left ?? 0));
  const soon = all.find(({ left }) => left !== null && left >= 0 && left <= COUNTDOWN_DAYS);
  return {
    soon: soon ? { ...soon.entry, left: soon.left!, until: soon.until! } : null,
    rest: all.filter((other) => other !== soon).map(({ entry, left }) => ({ ...entry, left })),
  };
}
