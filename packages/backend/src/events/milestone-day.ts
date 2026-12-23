// "接下来关注" keeps the reports' own wording of a date (events/digest.ts). A calendar needs a day to put it on: this
// reads one out of the words, and only when the words are nothing but a date (TASK-1043). "2027年第一季度", "12月",
// "预计1月中旬" and "不早于3月1日" name no day a reader can be told to expect, so they stay words.

export interface MilestoneDay {
  /** The day, or the first day of a span ("1月10日至15日"). */
  start: string;
  /** The last day of a span. */
  end: string | null;
  /** The words set a deadline ("6月30日前", "2月底前"): the day is the last one, not the one it happens on. */
  by: boolean;
}

const BEFORE = "(?:及之前|或之前|之前|以前|前|截止|止)";
const LATEST = "(?:最迟|最晚|不晚于|不迟于|截至|截止)";
const DAY = new RegExp(
  `^(${LATEST})?(?:(\\d{4})年)?(\\d{1,2})月(\\d{1,2})[日号](?:(?:至|到|-|–|—|~)(?:(?:(\\d{4})年)?(\\d{1,2})月)?(\\d{1,2})[日号])?(?:(${BEFORE})|起|当天|当日)?$`,
);
const MONTH_END = new RegExp(`^(?:(\\d{4})年)?(\\d{1,2})月底${BEFORE}?$`);
const DAY_MS = 86_400_000;
/** A date written without its year is the nearest one: up to this many days back it is this year's, earlier than that the next year's. */
const RECENT_DAYS = 45;

/** The ISO date, or null when the calendar has no such day (2月30日). */
function isoDate(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at.toISOString().slice(0, 10) : null;
}

function inferredYear(month: number, day: number, written: string): number {
  const year = Number(written.slice(0, 4));
  const thisYear = isoDate(year, month, day);
  return thisYear && Date.parse(thisYear) < Date.parse(written) - RECENT_DAYS * DAY_MS ? year + 1 : year;
}

/**
 * The day `when` names, read on the Beijing date the words were written (`written`, YYYY-MM-DD), or null when they name
 * none. A weekday beside the date ("周二(12月22日)") is dropped: it repeats the date.
 */
export function milestoneDay(when: string, written: string): MilestoneDay | null {
  const text = when
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .replace(/[(]?(?:周|星期|礼拜)[一二三四五六日天][)]?/g, "")
    .replace(/^[(](.*)[)]$/, "$1");
  const end = MONTH_END.exec(text);
  if (end) {
    const month = Number(end[2]);
    if (month < 1 || month > 12) return null;
    const year = end[1] ? Number(end[1]) : inferredYear(month, 28, written);
    return { start: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10), end: null, by: true };
  }
  const named = DAY.exec(text);
  if (!named) return null;
  const month = Number(named[3]),
    day = Number(named[4]);
  const year = named[2] ? Number(named[2]) : inferredYear(month, day, written);
  const start = isoDate(year, month, day);
  if (!start) return null;
  const by = !!named[1] || !!named[8];
  if (!named[7]) return { start, end: null, by };
  const endMonth = named[6] ? Number(named[6]) : month;
  const last = isoDate(named[5] ? Number(named[5]) : year + (endMonth < month ? 1 : 0), endMonth, Number(named[7]));
  return last && last > start ? { start, end: last, by } : null;
}
