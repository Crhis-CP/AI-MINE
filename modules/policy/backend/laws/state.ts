/**
 * 一份文件今天是什么状态、最近发生了什么、接下来哪天要紧。“今天”由外面给，这里不看钟。
 */
import type { LawDay, LawListed, LawStatus } from "@amp/contracts/http/laws";

export interface LawTimes {
  kind: "rule" | "draft" | "project";
  signed: string | null;
  published: string | null;
  effective: string | null;
  comment_until: string | null;
  expires: string | null;
  /** 被别的文件废止的日子。 */
  ended: string | null;
}

export function lawStatus(times: LawTimes, today: string): LawStatus {
  if (times.ended && times.ended <= today) return "repealed";
  if (times.comment_until && times.comment_until >= today) return "consultation";
  if (times.kind === "draft") return times.comment_until ? "consultation_closed" : "draft";
  if (times.expires && times.expires < today) return "expired";
  if ((times.effective ?? times.published ?? "") > today) return "not_in_force";
  return times.kind === "project" ? "one_project" : "in_force";
}

/** 最近发生的一件：公布，或公布以后开始施行。 */
export function lawEvent(times: Pick<LawTimes, "published" | "effective">, today: string): LawListed["event"] {
  const { published, effective } = times;
  if (effective && effective <= today && (!published || effective > published)) return { kind: "effective", date: effective };
  return published ? { kind: "published", date: published } : null;
}

/** 每年都有的日子，下一次是哪天。 */
export function nextYearly(monthDay: string, today: string): string {
  const year = Number(today.slice(0, 4));
  const at = (y: number) => {
    const date = new Date(`${y}-${monthDay}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || !date.toISOString().startsWith(`${y}-${monthDay}`) ? `${y}-02-28` : `${y}-${monthDay}`;
  };
  return at(year) >= today ? at(year) : at(year + 1);
}

/** 有效期还有一年以上的，不当成接下来的日子；页面开头写着到哪天。 */
export const inSight = (kind: LawDay["kind"], date: string, today: string) => kind !== "expires" || daysBetween(today, date) <= 365;

/** 和所有人有关的日子：一个项目自己的期限不算，它的环评公开征求意见谁都能提，算。 */
export const forEveryone = (day: LawDay) => !day.one_project || day.kind === "comment";

/** 一个日子单独拿出来说时，先说是谁的事；话里已经提到的不重复。 */
export const dayLine = ({ who, what }: Pick<LawDay, "who" | "what">) => (who && !what.includes(who) ? `${who}：${what}` : what);

/** 卡片上只提一个日子：先看只有一次的，没有再看每年都有的；附条件的不提。 */
export function nextDay(days: readonly LawDay[]): LawListed["next"] {
  const firm = days.filter((d) => d.condition === null);
  const day = firm.find((d) => !d.every) ?? firm[0];
  return day ? { kind: day.kind, date: day.date, what: dayLine(day) } : null;
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
