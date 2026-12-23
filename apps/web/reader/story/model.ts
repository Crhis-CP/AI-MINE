// What the event page works out before it draws (TASK-1043): the days its steps and reports fall on, who is reporting,
// how far off the next stated day is, and the last week's heat. Plain functions over the /api/v3/stories/:id answer;
// `today` is the Beijing day the server made the page, so the server and the browser count from the same day.
import type { z } from "zod";
import type { V3Story } from "@amp/contracts/http/v3";
import type { HeatPoint } from "@amp/contracts/site";
import { addDays, beijingDate, beijingTime } from "@amp/contracts/time";
import { isDateOnlyInstant, newsSourceDate, shortSourceName } from "../../app/lib/format.ts";
import { daysBetween } from "../lib/dates.ts";
import type { StoryWords } from "./words.ts";

/** The answer without its stamp and without the parts older v3 clients read, which the page has under other names. */
export type Story = Omit<z.infer<typeof V3Story>, "content_version" | "generated_at" | "events" | "timeline" | "sources">;
export type Step = Story["developments"][number];
export type Report = Story["reports"][number];

/**
 * Every report the page has: the newest hundred, then the official ones that came out before them. What is counted of the
 * newest hundred (who is reporting, reports by day) reads `reports` alone.
 */
export const listedReports = ({ reports, earlier_official_reports }: Pick<Story, "reports" | "earlier_official_reports">): Report[] => [
  ...reports,
  ...earlier_official_reports,
];
/** What officials and the parties published themselves, newest first. */
export const officialReports = (story: Pick<Story, "reports" | "earlier_official_reports">): Report[] =>
  listedReports(story).filter((report) => report.publisher.first_party);

const DAY_MS = 86_400_000;

/** A stated change with the report it rests on. */
export type Change = Pick<Story["key_changes"][number], "item" | "before" | "after"> & { report: Report | null };
/**
 * What changed, the latest first. A change no report states is left out: it is the digest's own reading, not something
 * the reader could check. Only when the answer leaves older reports out can one stand without its report.
 */
export function statedChanges(story: Pick<Story, "key_changes" | "reports" | "earlier_official_reports" | "report_count">): Change[] {
  const listed = listedReports(story);
  return story.key_changes
    .map(({ report_id, ...change }) => ({ ...change, report: listed.find((report) => report.id === report_id) ?? null }))
    .filter(({ report }) => report !== null || story.report_count > listed.length)
    .sort((a, b) => (b.report?.at ?? "").localeCompare(a.report?.at ?? ""));
}

/** For an event gone quiet, the related one that has been reported since: where the matter went on. */
export function laterEvent({ status, latest_at, related }: Pick<Story, "status" | "latest_at" | "related">): Story["related"][number] | null {
  if (status !== "settled") return null;
  const quietSince = beijingDate(latest_at);
  const later = related.filter((other) => other.latest_at !== null && beijingDate(other.latest_at) > quietSince);
  return later.sort((a, b) => b.latest_at!.localeCompare(a.latest_at!))[0] ?? null;
}

/** A step's reports: officials and the parties first, then in the order they came out. */
export function stepReports(reports: readonly Report[], step: Pick<Step, "fact_id">): Report[] {
  return reports
    .filter((report) => report.fact_id === step.fact_id)
    .sort((a, b) => Number(b.publisher.first_party) - Number(a.publisher.first_party) || Date.parse(a.at) - Date.parse(b.at));
}

/** An outlet's own name, without the section or the format after it ("矿业报 · 要闻", "矿业报（RSS）"). */
export const outletName = (name: string): string =>
  shortSourceName(name)
    .split(/ · |·|—|｜|\|/)[0]!
    .trim() || name;

/** Who is reporting, the most reports first. */
export function outlets(reports: readonly Report[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const report of reports) {
    const name = outletName(report.publisher.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

/** A moment as far as it is known: its Beijing day, and the clock when there is one to show. */
export interface Moment {
  dateTime: string;
  day: string;
  clock: string | null;
}
/** A source's own time as far as it states one: only a date never shows a clock, and none at all is null. */
export function statedTime(time: Report["published_time"]): Moment | null {
  const stated = newsSourceDate(time);
  return stated ? { dateTime: stated.dateTime, day: stated.dateOnly ? stated.dateTime : beijingDate(stated.dateTime), clock: stated.clock } : null;
}
/** When a report came out: as its source states it, or the day it reached the site. */
export function reportTime(report: Pick<Report, "published_time" | "at">): Moment {
  const day = beijingDate(report.at);
  return statedTime(report.published_time) ?? { dateTime: day, day, clock: null };
}
/** When the event was first or last reported, as precise as the report it was reported in. */
export function reportedAt(iso: string, reports: readonly Report[]): Moment {
  const report = reports.find((r) => Date.parse(r.at) === Date.parse(iso));
  const stated = report ? statedTime(report.published_time) : null;
  if (stated) return stated;
  const day = beijingDate(iso);
  return isDateOnlyInstant(iso) ? { dateTime: day, day, clock: null } : { dateTime: iso, day, clock: beijingTime(iso) };
}

const STRIP_DAYS = 42;
/** A column holds at most this many beads; on a busier event one bead stands for several reports, and the label says so. */
const STRIP_HEIGHT = 14;
export interface DayStrip {
  days: Array<{ day: string; count: number }>;
  /** Reports one bead stands for. */
  unit: number;
  /** Earlier days are left out of the picture. */
  recentOnly: boolean;
}
/**
 * Reports per day, up to today (or to the last report, once the event has been quiet for two weeks). Null when it
 * would be a picture of one or two days.
 */
export function dayStrip(reports: readonly Report[], reportCount: number, today: string): DayStrip | null {
  const counts = new Map<string, number>();
  for (const report of reports) {
    const day = beijingDate(report.at);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const listed = [...counts.keys()].sort();
  const first = listed[0],
    last = listed.at(-1);
  if (!first || !last) return null;
  const end = last > today || daysBetween(last, today) > STRIP_DAYS / 3 ? last : today;
  const earliest = addDays(end, 1 - STRIP_DAYS);
  const start = first > earliest ? first : earliest;
  const length = daysBetween(start, end) + 1;
  if (length < 3) return null;
  const days = Array.from({ length }, (_, i) => addDays(start, i)).map((day) => ({ day, count: counts.get(day) ?? 0 }));
  return {
    days,
    unit: Math.max(1, Math.ceil(Math.max(...days.map((d) => d.count)) / STRIP_HEIGHT)),
    recentOnly: start > first || reportCount > reports.length,
  };
}

/** A watched hour: when, how hot, and its place across the days drawn, from 0 at the first hour to 1 at the last. */
export interface HeatHour {
  hour: string;
  heat: number;
  x: number;
}
export interface HeatWeek {
  /** Oldest first. */
  hours: HeatHour[];
  /** The hours in runs without a gap: an hour nobody watched breaks the line, it is not an hour without heat. */
  runs: HeatHour[][];
  /** The hottest hour's place in `hours`. */
  peak: number;
}
/** The last seven days of heat, or null while there are fewer than three watched hours to compare. */
export function heatWeek(points: readonly HeatPoint[]): HeatWeek | null {
  const end = Date.parse(points.at(-1)?.hour ?? "");
  const kept = points.filter((point) => Date.parse(point.hour) > end - 7 * DAY_MS);
  if (kept.length < 3) return null;
  const start = Date.parse(kept[0]!.hour);
  const hours = kept.map(({ hour, heat }) => ({ hour, heat, x: (Date.parse(hour) - start) / (end - start) }));
  const runs: HeatHour[][] = [];
  for (const [i, at] of hours.entries()) {
    if (i > 0 && Date.parse(at.hour) - Date.parse(hours[i - 1]!.hour) <= DAY_MS / 24) runs.at(-1)!.push(at);
    else runs.push([at]);
  }
  return { hours, runs, peak: hours.reduce((best, at, i) => (at.heat > hours[best]!.heat ? i : best), 0) };
}

/** Whether the event is being watched now or was this past week, which is as far back as heat is kept. */
export function heatKnown(story: Pick<Story, "status" | "latest_at" | "activity">, today: string): boolean {
  return (
    story.status !== "settled" || story.activity.outlets_48h > 0 || story.activity.hot_rank !== null || daysBetween(beijingDate(story.latest_at), today) <= 7
  );
}

/** The event in a few lines of plain text to paste elsewhere: what it is, where it stands, what changed and what comes next. */
export function storyOutline(story: Story, words: StoryWords, url: string, standsAt: string): string {
  const { change, next, from, stop, ai } = words.brief;
  const now = story.latest && story.latest !== story.title ? story.latest : null;
  const changes = statedChanges(story);
  return [
    story.title,
    now && `${standsAt}${words.colon}${now}`,
    changes.length > 0 && change + changes.map((c) => `${c.item} ${c.before} ${from} ${c.after}`).join(stop),
    story.next.length > 0 && next + story.next.map((n) => `${n.when} ${n.what}`).join(stop),
    `${words.reports(story.report_count)}${words.comma}${words.outlets(story.source_count)}`,
    story.summary_kind === "digest" && ai,
    url,
  ]
    .filter(Boolean)
    .join("\n");
}
