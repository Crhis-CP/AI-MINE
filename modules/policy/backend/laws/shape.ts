/**
 * 一份文件在“今天”的样子：列表、单子和日子都从这里拿。底账的由 from-register.ts 拼，数据库的由 from-policy.ts 拼，
 * 两边拼成同一个形状，后面的页面输出（views.ts）不再分来历。
 */
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import type { LawCard, LawDay, LawDocumentRef, LawListed, LawPlace, V3LawBrief } from "@amp/contracts/http/laws";
import type { LawTimes } from "./state.ts";

/** 原文里说到的另一份文件。 */
export interface LawCited {
  readonly citation: string;
  /** 只动了哪几条；没说是哪几条、或者整份的，是 null。 */
  readonly clause: string | null;
  readonly quote: string | null;
  /** 原文给了网址、已经认准是库里哪一份的编号。 */
  readonly target: string | null;
}
/** 原文写明它改了、更正了、废止了哪一份。草案说的不算，还没有效力。 */
export interface LawAct extends LawCited {
  readonly relation: "updates" | "corrects" | "repeals";
}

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
  readonly acts: readonly LawAct[];
  /** 搜索用，越靠前越要紧。 */
  readonly text: readonly string[];
}

/** 一份文件的要点，还没套上信封。 */
export type BriefBody = Omit<V3LawBrief, "content_version" | "generated_at" | "as_of">;

/** 一份文件的要点要提到的别的文件（later.ts 认的）；单独看一份时一份也没有。 */
export interface Around {
  readonly find: (id: string) => LawEntry | undefined;
  /** 来龙去脉里还有哪几份。 */
  readonly near: readonly string[];
  /** 原文提到的是哪一份；没有、认不准都是 undefined。 */
  readonly cited: (one: LawCited) => LawEntry | undefined;
  /** 公布以后，别的文件对它做了什么。 */
  readonly since: Pick<BriefBody, "repealed_by" | "repealed_on" | "amended_by" | "final_text">;
}
export const ALONE: Around = {
  find: () => undefined,
  near: [],
  cited: () => undefined,
  since: { repealed_by: null, repealed_on: null, amended_by: [], final_text: null },
};

/** 来龙去脉：有关系的几份按公布的日子排，它自己在中间。 */
export function pathOf(entry: LawEntry, near: readonly string[], find: Around["find"]): BriefBody["path"] {
  const { published, status } = entry.listed;
  const others = [...new Set(near.flatMap((id) => find(id) ?? []))].filter((other) => other.listed.id !== entry.listed.id);
  const row = (relation: "earlier" | "later", { ref, listed }: LawEntry) => ({ relation, document: ref, date: listed.published, status: listed.status });
  const [earlier, later] = [true, false].map((before) =>
    others
      .filter(({ listed }) => (listed.published ?? "") < (published ?? "") === before)
      .map((other) => row(before ? "earlier" : "later", other))
      .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")),
  );
  return [...earlier!, { relation: "this", document: entry.ref, date: published, status }, ...later!];
}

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
