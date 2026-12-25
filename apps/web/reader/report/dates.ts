// The issues of the three reports: their addresses, and their dates as they are named, numbered and grouped. Each function
// gives the Chinese a paper would print, or, `english`, the English interface's words (DEC-78).
import type { ReportKind, ReportNavigationEntry } from "@amp/contracts/site";
import { beijingDate, beijingWeekday } from "../../shared/format.ts";
import { basePath } from "../i18n/locale.ts";
import { counted } from "./words.ts";

export const KINDS: ReportKind[] = ["daily", "weekly", "monthly"];

/** The kind of report at an address, in either interface language (/en/weekly is the weekly page too). */
export function kindFromPath(pathname: string): ReportKind {
  return KINDS.find((kind) => basePath(pathname).startsWith(`/${kind}`)) ?? "daily";
}

export const reportPath = (kind: ReportKind, key: string) => `/${kind}/${key}`;

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// English names of months and days, spelled out here so the server and the browser print the same words.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "November" for month 11. */
const month = (m: number) => MONTHS[m - 1]!;
/** "Nov" for month 11. */
const mon = (m: number) => month(m).slice(0, 3);
/** "Nov 6" for 2026-11-06. */
const enDay = (date: string) => `${mon(Number(date.slice(5, 7)))} ${Number(date.slice(8, 10))}`;
/** "Friday" for 2026-11-06. */
const enWeekday = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!;

/** Monday and Sunday (YYYY-MM-DD) of an ISO week key such as 2026-W38. */
export function isoWeekRange(key: string): [string, string] {
  const [y, w] = key.split("-W").map(Number) as [number, number];
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000 + (w - 1) * 7 * 86400000);
  return [ymd(monday), ymd(new Date(monday.getTime() + 6 * 86400000))];
}

/** "09.16" ("Sep 16") for a story inside a week or month. */
export function shortDay(iso: string, english = false): string {
  if (english) return enDay(beijingDate(iso));
  const d = new Date(Date.parse(iso) + 8 * 3600000);
  return `${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`;
}

/** Month-day label of a daily key: "9月26日" ("Sep 26"). */
export function dayLabel(key: string, english = false): string {
  return english ? enDay(key) : `${Number(key.slice(5, 7))}月${Number(key.slice(8, 10))}日`;
}

export interface ArchiveGroup {
  id: string;
  label: string;
  entries: ReportNavigationEntry[];
}

/** The archive: days by month, weeks by the month their Monday falls in, months by year. Newest first, as the index comes. */
export function archiveGroups(kind: ReportKind, index: ReportNavigationEntry[], english = false): ArchiveGroup[] {
  const groups: ArchiveGroup[] = [];
  for (const entry of index) {
    const id = kind === "monthly" ? entry.key.slice(0, 4) : (kind === "weekly" ? isoWeekRange(entry.key)[0] : entry.key).slice(0, 7);
    if (groups.at(-1)?.id !== id) {
      const [year, m] = id.split("-");
      groups.push({ id, label: english ? (m ? `${month(Number(m))} ${year}` : year!) : `${year} 年${m ? ` ${Number(m)} 月` : ""}`, entries: [] });
    }
    groups.at(-1)!.entries.push(entry);
  }
  return groups;
}

/** An issue's mark in the archive column: a large number over a small word (a month's number stands alone). */
export function archiveMark(kind: ReportKind, key: string, english = false): { big: string; small: string | null } {
  if (kind === "daily") return { big: key.slice(8, 10), small: english ? enWeekday(key).slice(0, 3) : beijingWeekday(key).replace("星期", "周") };
  if (kind === "weekly") {
    const start = isoWeekRange(key)[0];
    return { big: key.slice(6), small: english ? enDay(start) : `${Number(start.slice(5, 7))}.${Number(start.slice(8, 10))} 起` };
  }
  return { big: key.slice(5, 7), small: null };
}

/** An issue among the latest on a phone: "今天", "9月26日", "9月第2周", "8 月" ("Today", "Sep 26", "Sep week 2", "August"). */
export function chipLabel(kind: ReportKind, key: string, today: string, english = false): string {
  if (kind === "daily") return key === today ? (english ? "Today" : "今天") : dayLabel(key, english);
  if (kind === "monthly") return english ? month(Number(key.slice(5, 7))) : `${Number(key.slice(5, 7))} 月`;
  const [, m, day] = isoWeekRange(key)[0].split("-").map(Number) as [number, number, number];
  const week = Math.ceil(day / 7);
  return english ? `${mon(m)} week ${week}` : `${m}月第${week}周`;
}

/** "第 N 期": the issue's place in its series, counted from the first report that exists. */
export function issueNumber(index: ReportNavigationEntry[], key: string): number | null {
  const at = index.findIndex((e) => e.key === key);
  return at < 0 ? null : index.length - at;
}

/** The masthead's date block: a large figure and two small lines beside it. */
export function dateMark(kind: ReportKind, key: string, english = false): { figure: string; top: string; bottom: string } {
  if (kind === "daily")
    return english
      ? { figure: key.slice(8, 10), top: `${month(Number(key.slice(5, 7)))} ${key.slice(0, 4)}`, bottom: enWeekday(key) }
      : { figure: key.slice(8, 10), top: `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月`, bottom: beijingWeekday(key) };
  if (kind === "weekly") {
    const [a, b] = isoWeekRange(key);
    return english
      ? { figure: key.slice(6), top: `Week ${Number(key.slice(6))}, ${key.slice(0, 4)}`, bottom: `${enDay(a)} — ${enDay(b)}` }
      : {
          figure: key.slice(6),
          top: `${key.slice(0, 4)} 年第 ${Number(key.slice(6))} 周`,
          bottom: `${a.slice(5).replace("-", ".")} — ${b.slice(5).replace("-", ".")}`,
        };
  }
  return english
    ? { figure: key.slice(5, 7), top: key.slice(0, 4), bottom: month(Number(key.slice(5, 7))) }
    : { figure: key.slice(5, 7), top: `${key.slice(0, 4)} 年`, bottom: `${Number(key.slice(5, 7))} 月` };
}

/** The masthead's figures, in the order a reader wants them. */
const METRICS: Array<[key: string, unit: string, one: string, many: string]> = [
  ["totalEvents", "件大事", "major event", "major events"],
  ["totalStories", "件大事", "major event", "major events"],
  ["sourcesCount", "个来源", "source", "sources"],
  ["firstPartyEvents", "件一手发布", "first-party release", "first-party releases"],
  ["selectedCount", "条精选", "pick", "picks"],
  ["reportsCovered", "期日报", "daily issue", "daily issues"],
];
export function metricItems(metrics: Record<string, number>, english = false): Array<{ key: string; value: number; unit: string }> {
  return METRICS.filter(([k]) => typeof metrics[k] === "number").map(([k, unit, one, many]) => ({
    key: k,
    value: metrics[k]!,
    unit: english ? (metrics[k] === 1 ? one : many) : unit,
  }));
}

/** "前一日 · 9月25日", "上一期 · 第 37 周", "下一期 · 7 月" ("Previous day · Sep 25", "Next issue · Week 39"). */
export function neighbourLabel(kind: ReportKind, key: string, direction: "prev" | "next", english = false): string {
  if (english) {
    if (kind === "daily") return `${direction === "prev" ? "Previous day" : "Next day"} · ${enDay(key)}`;
    const which = direction === "prev" ? "Previous issue" : "Next issue";
    return kind === "weekly" ? `${which} · Week ${Number(key.slice(6))}` : `${which} · ${month(Number(key.slice(5, 7)))}`;
  }
  if (kind === "daily") return `${direction === "prev" ? "前一日" : "后一日"} · ${dayLabel(key)}`;
  const which = direction === "prev" ? "上一期" : "下一期";
  return kind === "weekly" ? `${which} · 第 ${Number(key.slice(6))} 周` : `${which} · ${Number(key.slice(5, 7))} 月`;
}

/** The months as a Chinese paper prints them. */
const CN = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"];

/**
 * The line above the nameplate: "2026 年 9 月 26 日 · 星期六", "2026 年第 38 周 · 09.14 — 09.20", "2026 年 8 月"
 * ("Saturday, September 26, 2026", "Week 38, 2026 · Sep 14 — Sep 20", "August 2026").
 */
export function dateLine(kind: ReportKind, key: string, english = false): string {
  const m = dateMark(kind, key, english);
  if (english) {
    if (kind === "daily") return `${m.bottom}, ${month(Number(key.slice(5, 7)))} ${Number(key.slice(8, 10))}, ${key.slice(0, 4)}`;
    return kind === "weekly" ? `${m.top} · ${m.bottom}` : `${m.bottom} ${m.top}`;
  }
  if (kind === "daily") return `${m.top} ${Number(key.slice(8, 10))} 日 · ${m.bottom}`;
  return kind === "weekly" ? `${m.top} · ${m.bottom}` : `${m.top} ${m.bottom}`;
}

interface PeriodCell {
  key: string | null;
  /** Hover text: "9月26日 · 第 158 期" ("Sep 26 · Issue 158"). */
  label: string;
  state: "current" | "issue" | "none" | "pad";
}

/** ISO week number of a date (YYYY-MM-DD). */
function isoWeek(day: string): number {
  const d = new Date(`${day}T00:00:00Z`);
  const thursday = new Date(d.getTime() + (3 - ((d.getUTCDay() + 6) % 7)) * 86400000);
  const jan1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  return Math.floor((thursday.getTime() - jan1.getTime()) / 86400000 / 7) + 1;
}

/**
 * The dot grid beside the date in the masthead: the days of this issue's month (dailies, Monday first),
 * the weeks of its year (weeklies) or the months of its year (monthlies), each marked as this issue,
 * an issue that exists, or none.
 */
export function periodGrid(
  kind: ReportKind,
  key: string,
  index: ReportNavigationEntry[],
  english = false,
): { title: string; note: string; columns: number; heads: string[] | null; cells: PeriodCell[] } {
  const exists = new Set(index.map((e) => e.key));
  const cell = (k: string, name: string): PeriodCell => {
    const n = issueNumber(index, k);
    const label = english ? (n ? `${name} · Issue ${n}` : `${name} · no issue`) : n ? `${name} · 第 ${n} 期` : `${name} · 未出刊`;
    return { key: k, label, state: k === key ? "current" : exists.has(k) ? "issue" : "none" };
  };
  const count = (cells: PeriodCell[]) => cells.filter((c) => c.state === "issue" || c.state === "current").length;
  const year = key.slice(0, 4);
  /** "全年 12 期" ("12 issues this year"). */
  const inYear = (cells: PeriodCell[]) => (english ? `${counted(count(cells), "issue")} this year` : `全年 ${count(cells)} 期`);
  if (kind === "daily") {
    const m = Number(key.slice(5, 7));
    const days = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(Number(year), m - 1, 1)).getUTCDay() + 6) % 7;
    const cells: PeriodCell[] = [
      ...Array.from({ length: lead }, (): PeriodCell => ({ key: null, label: "", state: "pad" })),
      ...Array.from({ length: days }, (_, i) => cell(`${key.slice(0, 7)}-${pad(i + 1)}`, english ? `${mon(m)} ${i + 1}` : `${m}月${i + 1}日`)),
    ];
    return english
      ? { title: month(m), note: `${counted(count(cells), "issue")} this month`, columns: 7, heads: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"], cells }
      : { title: `${CN[m - 1]}月`, note: `本月 ${count(cells)} 期`, columns: 7, heads: ["一", "二", "三", "四", "五", "六", "日"], cells };
  }
  if (kind === "weekly") {
    const weeks = isoWeek(`${year}-12-28`);
    const cells = Array.from({ length: weeks }, (_, i) => {
      const k = `${year}-W${pad(i + 1)}`;
      const [a, b] = isoWeekRange(k);
      return cell(k, english ? `Week ${i + 1} (${enDay(a)}–${enDay(b)})` : `第 ${i + 1} 周（${a.slice(5).replace("-", ".")}—${b.slice(5).replace("-", ".")}）`);
    });
    return { title: english ? year : `${year} 年`, note: inYear(cells), columns: 13, heads: null, cells };
  }
  const cells = Array.from({ length: 12 }, (_, i) => cell(`${year}-${pad(i + 1)}`, english ? month(i + 1) : `${i + 1} 月`));
  return { title: english ? year : `${year} 年`, note: inYear(cells), columns: 6, heads: null, cells };
}
