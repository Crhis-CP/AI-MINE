/**
 * 一份文件在“今天”的样子：列表、单子和日子都从这里拿。底账的由 from-register.ts 拼，数据库的由 from-policy.ts 拼，
 * 两边拼成同一个形状，后面的页面输出（views.ts）不再分来历。
 */
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import type { LawCard, LawDay, LawDocumentRef, LawListed, LawPlace, V3LawBrief } from "@amp/contracts/http/laws";
import type { LawTimes } from "./state.ts";

/** 几个请求共用同一份，谁也不能改它。 */
export interface LawEntry {
  readonly listed: Readonly<LawListed>;
  /** 改了哪几条；内容没变的不算。 */
  readonly changes: readonly LawCard["changes"][number][];
  /** 今天和以后的日子，近的在前。 */
  readonly days: readonly LawDay[];
  readonly times: LawTimes;
  /** 哪天起读者能在这里看到它；底账首批的是 null，照它发生的日子算。 */
  readonly since: string | null;
  readonly ref: LawDocumentRef;
  /** 搜索用，越靠前越要紧。 */
  readonly text: readonly string[];
}

/** 一份文件的要点，还没套上信封。 */
export type BriefBody = Omit<V3LawBrief, "content_version" | "generated_at" | "as_of">;

const places = new Map<string, (typeof JURISDICTIONS)[number]>(JURISDICTIONS.map((row) => [row.id, row]));
export function lawPlace(code: string): LawPlace {
  const row = places.get(code);
  const parent = row && "parent" in row && row.parent ? places.get(row.parent) : undefined;
  return {
    code,
    label: row?.name_zh ?? code,
    label_en: row?.name_en ?? code,
    parent: parent ? { code: parent.id, label: parent.name_zh, label_en: parent.name_en } : null,
  };
}
export const inPlace = (place: LawPlace, code: string | undefined) => !code || place.code === code || place.parent?.code === code;
/** 选的是一个省，而这是管着它的全国规定。 */
export const nationwideFor = (place: LawPlace, code: string | undefined) => !!code && lawPlace(code).parent?.code === place.code;

/** 读者认得的叫法：总统令 1366/2026、自然资规〔2026〕7号；没有文号的用名字。 */
export function lawLabel(instrument: string | null, number: string | null, title: string) {
  if (!number) return title;
  return instrument && !/\p{Script=Han}/u.test(number) ? `${instrument} ${number}` : number;
}
export const byDate = (a: { date: string }, b: { date: string }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
