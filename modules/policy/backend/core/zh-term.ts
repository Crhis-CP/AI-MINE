/**
 * How long a Chinese document applies, in its own words (TASK-1064). Pure. A term or a last day is told only of a clause that
 * is understood from its first word to its last, and only while every clause before it is about the document: “过渡期一年，至
 * 2027年12月31日止” ends the time of something else. Whatever else speaks of an end of the document (“半年后自动失效”, “待新的
 * 规定出台后自行废止”) comes without a day, so that nobody takes it for one that holds for good.
 */
import { lasting, type Lifecycle, spoken } from "./lifecycle.ts";
import { chineseNumber } from "./provisions.ts";
import { addDays, addMonths, writtenDates } from "./written-dates.ts";
import { ACT, DATE, ISSUED, ITSELF, NUMERAL } from "./zh-words.ts";

const APPLIES = "(?:试行|暂行|执行|施行|实施|适用)",
  /** “有效期”, “执行期限”, “实施时间” */
  TERM = `(?:(?:有效|${APPLIES})(?:期限|时限|时间|日期|期)|为期|期限|时限)`,
  /** “截止日期”, “到期日” */
  LAST = `(?:有效|${APPLIES})?(?:截止|终止|到期)(?:时间|日期|期限|日)`,
  APPLIED = `(?:${APPLIES}|有效)`,
  SO_MANY = "[0-9〇零一二两三四五六七八九十壹贰叁肆伍陆柒捌玖拾]{1,3}",
  /** “2年”, “一年半”, “三年零六个月”, “半年”, “6个月” */
  SPAN = String.raw`(?:(?<years>${SO_MANY})\s*年(?:\s*(?<half>半)|\s*[零又]?\s*(?<more>${SO_MANY})\s*个月)?|(?<halfYear>半)\s*年|(?<months>${SO_MANY})\s*个月)`,
  A_SPAN = SPAN.replace(/\?<\w+>/gu, "?:"),
  /** “2027年12月31日”, “2027年11月”, “2027年底”, “2027年年底” */
  LAST_DAY = String.raw`(?:${DATE}|\d{4}\s*年\s*(?:\d{1,2}\s*月\s*|年\s*)?(?:底|末)?)`,
  /** What a notice on some policy calls its substance: “上述优惠政策”, “本公告规定的税收政策”. */
  POLICY = "[^,。;原旧]{0,8}?政策(?:措施)?",
  OF_THE_REST = "(?:条款|条文|部分|规定|内容|政策|事项)",
  WHOSE = String.raw`(?:${ITSELF}\s*(?:(?:规定|所定|确定|明确|公布)\s*的?\s*${POLICY}\s*)?|(?:上述|以上|前述|该)?\s*${POLICY}\s*)?的?\s*`,
  LED = String.raw`^\s*(?:并|且|其|但)?\s*(?:${ITSELF}\s*的?\s*)?(?:暂|暂定|延续|继续)?\s*`,
  IS = "(?:为|是|共|暂定|:)*",
  FROM = String.raw`(?:自|从)?\s*(?:${ITSELF}\s*)?(?<event>${ACT}|${ISSUED})\s*(?:之日|日)?\s*(?:起|开始)\s*(?:计?算)?\s*,?\s*`,
  UP_TO = "(?:截?至|到|截止到?|[-—–~])";
/** Each a whole clause, from one comma to the next. */
const TERMS = [
    String.raw`(?:${FROM})?(?:${TERM}|${APPLIED}|暂定)\s*${IS}\s*${SPAN}`,
    String.raw`(?:${TERM}|${APPLIED})\s*${IS}\s*${FROM}${IS}\s*${SPAN}`,
    // “有效期5年，自发布之日起计算”
    String.raw`(?:${TERM}|${APPLIED})\s*${IS}\s*${SPAN}\s*,\s*${FROM}`,
    String.raw`(?:${FROM})?${SPAN}\s*(?:以?内)?\s*有效`,
  ].map((form) => new RegExp(String.raw`${LED}${form}\s*$`, "u")),
  UNTIL = [
    String.raw`(?:${TERM}|${APPLIED})\s*${IS}\s*(?:(?:自|从)?\s*(?<since>${DATE})\s*起?\s*)?${UP_TO}\s*(?<until>${LAST_DAY})\s*(?:止|为止)?`,
    String.raw`${LAST}\s*${IS}\s*(?<until>${LAST_DAY})`,
  ].map((form) => new RegExp(String.raw`${LED}${form}\s*$`, "u")),
  /** Behind the day it begins, without a word for it: “……起施行，至2027年12月31日止”, “……，2年”. */
  ONLY_UNTIL = new RegExp(String.raw`^\s*(?:${UP_TO}\s*(?<until>${LAST_DAY})\s*(?:止|为止)?|(?<till>${LAST_DAY})\s*(?:止|为止))\s*$`, "u"),
  ONLY_A_TERM = new RegExp(String.raw`^\s*${SPAN}\s*$`, "u"),
  /** Behind a term: from when on it is counted, or its last day, written out: “……三年，至2028年12月31日止”, “……（2026年1月1日至2028年12月31日）”. */
  COUNTED_FROM = /^\s*(?:自|从)[^,]{0,30}(?:起|开始)\s*计?算\s*$/u,
  WRITTEN_OUT = new RegExp(String.raw`^\s*(?:即\s*)?(?:(?:自|从)?\s*${DATE}\s*起?\s*)?${UP_TO}\s*(?<until>${LAST_DAY})\s*(?:止|为止)?\s*$`, "u"),
  FOR_GOOD = /长期|永久|未定|不设/u;
/**
 * What tells of an end all the same; what stands before it must be of the document, or of nobody: “采矿许可证有效期”, “原办法同时”
 * are of something else, and so is a clause that names whoever does something: “……未完成整改的”.
 */
const COMES_OUT = `(?:出台|公布|发布|印发|颁布|制定|施行|实施|生效|执行)`,
  NEW_RULES = `[^,]{0,40}?(?:(?:新的?|国家|上级|另行)[^,]{0,30}?${COMES_OUT}|${COMES_OUT}[^,]{0,6}?新)[^,]{0,12}?`,
  AN_END = [
    String.raw`失效|废止|终止|停止${APPLIES}|不再\s*(?:${APPLIES}|有效)|作废|到期|期满|届满|结束`,
    String.raw`${TERM}(?!\s*[内间])\s*(?:为|是|共|暂定|:|原则上|一般|最长|最多|不得?超过)*\s*(?:${SO_MANY}|自|从|${UP_TO}|截|与|同|随|以|另)`,
    // “仅适用于2027年度”, “适用于2027年至2029年”
    String.raw`适用于?\s*\d{4}\s*年?\s*(?:度|${UP_TO}\s*\d{4}\s*年)`,
    String.raw`(?:${APPLIED}|暂定)\s*${IS}\s*(?:${A_SPAN}|截?至|到(?!位)|截止)`,
    String.raw`${UP_TO}\s*${LAST_DAY}\s*(?:止|为止)|${LAST_DAY}\s*(?:止|为止)`,
    String.raw`${UP_TO}\s*${NEW_RULES}(?:止|时|日|后|前)`,
  ].map((form) => new RegExp(form, "gu")),
  /** “在新的管理办法出台前，暂按本通知执行” */
  UNTIL_NEW_RULES = new RegExp(String.raw`^\s*(?:在|待|至|直至|直到)?\s*${NEW_RULES}(?:前|之前|止|为止)\s*$`, "u"),
  OF_THE_DOCUMENT = new RegExp(
    String.raw`^(?:\s|:|并|且|其|但|则|即|也|将|拟|可|仅|只|暂定?|先行?|仍|首次|原则上|统一|继续|延续|延长|届时|自动|自行|即行|提前|自|从|于|在|至|到|待|为|是|满|后|起|时|内|止|之日|日|的|${LAST_DAY}|${A_SPAN}|${TERM}|${APPLIED}|到期|期|${NEW_RULES}(?:后|时|前|之日))*$`,
    "u",
  ),
  /** On what condition, or by whom: “与上位法不一致时”, “省厅可以根据情况提前”. */
  WHENEVER = `[^,]{0,30}(?:时|(?:可以?|有权)[^,]{0,12})`,
  WHOSE_FIRST = new RegExp(String.raw`^\s*(?:并|且|其|但|则)?\s*${WHOSE}`, "u"),
  WHO_DOES = /的\s*$/u;
/** “2026年12月31日” alone in the last clause: “……，至2026年12月31日”. */
const A_LAST_DAY = new RegExp(String.raw`^\s*${UP_TO}\s*${LAST_DAY}\s*$`, "u");
function speaksOfAnEnd(clause: string, last: boolean): boolean {
  if (FOR_GOOD.test(clause)) return false;
  const words = clause.replace(WHOSE_FIRST, "");
  if (WHO_DOES.test(words) && words === clause) return false;
  if (UNTIL_NEW_RULES.test(words) || (last && A_LAST_DAY.test(words))) return true;
  if (new RegExp(String.raw`^\s*${WHENEVER}\s*(?:自动|自行|即行?|提前)\s*(?:失效|废止|终止|停止${APPLIES})\s*$`, "u").test(words)) return true;
  if (words.includes("《") && !new RegExp(`^\\s*${TERM}`, "u").test(words)) return false;
  return AN_END.some((form) => [...words.matchAll(form)].some(({ index }) => OF_THE_DOCUMENT.test(words.slice(0, index))));
}

/** “贰”, as it is written on documents. */
const plainly = (value: string) => value.replace(/[壹贰叁肆伍陆柒捌玖拾]/gu, (sign) => "一二三四五六七八九十"["壹贰叁肆伍陆柒捌玖拾".indexOf(sign)]!);
export const count = (value: string) => (value === "半" ? 0.5 : (chineseNumber(plainly(value.replace(/\s/g, ""))) ?? Number.NaN));
/** How many months a term has, and how it is told. */
function termOf({ years, half, halfYear, more, months }: Partial<Record<string, string>>): { months: number; told: [number, string] } | null {
  const number = (value: string | undefined) => (value ? count(value) : 0),
    all = number(years) * 12 + number(more) + number(months) + (half || halfYear ? 6 : 0);
  if (!all) return null;
  return { months: all, told: years && all === number(years) * 12 ? [number(years), "年"] : [all, "个月"] };
}
/** “2027年底” is its last day, and so is “2027年11月”. */
function lastDayOf(words: string): { date: string; how: string | null } | null {
  const [day] = writtenDates(words);
  if (day) return { date: day.date, how: null };
  const [, year, month = "12"] = words.match(/(\d{4})\s*年\s*(\d{1,2})?/u) ?? [];
  const [first] = writtenDates(`${year}年${month}月1日`);
  if (!first) return null;
  return { date: addDays(addMonths(first.date, 1), -1), how: `推算：原文只写有效期到 ${words.replace(/\s+/gu, "")}，按最后一天算` };
}

export type Term = NonNullable<Lifecycle["validity"]> & { since: string | null };
type Days = { begins: string | null; issued: string | null };
/** What a clause that is a term or a last day from its first word to its last says; `bare`: without a word for it. */
function toldBy(clause: string, bare: { until: boolean; term: boolean }, days: Days): Omit<Term, "raw" | "at"> | null {
  const matched = (forms: readonly RegExp[]) => forms.map((form) => clause.match(form)?.groups).find((groups) => groups);
  const until = matched([...UNTIL, ...(bare.until ? [ONLY_UNTIL] : [])]),
    day = until && lastDayOf((until.until ?? until.till)!);
  if (day) {
    const [since] = writtenDates(until.since ?? "");
    return { zh: `有效期到 ${spoken(day.date)}`, until: day.date, how: day.how, since: since?.date ?? null };
  }
  const span = matched([...TERMS, ...(bare.term ? [ONLY_A_TERM] : [])]),
    term = span && termOf(span);
  if (!term) return null;
  const [n, unit] = term.told,
    issued = !!span.event && new RegExp(`^${ISSUED}$`, "u").test(span.event),
    counted = issued ? days.issued : days.begins,
    over = counted && addMonths(counted, term.months);
  return { ...lasting(n, unit, over && addDays(over, -1), `从${issued ? "成文" : "生效"}那天起算，到满 ${n} ${unit}的前一天`), since: null };
}

/** What is no end after all: “期满后如无新的规定，继续执行”, “到期后自动延续”, “试行期满后正式施行”; not “期满需要继续执行的，应当重新公布”. */
const GOES_ON = new RegExp(
  String.raw`(?:^|[,。;(])\s*(?:${A_SPAN}|${TERM}|该|其)*\s*(?:期?满|届满|到期)(?![^。;\n]{0,30}?(?:需|可|拟|视|评估|决定|批准|重新)[^。;\n]{0,12}?(?:继续|延|正式))[^。;\n]{0,30}?(?:继续\s*(?:有效|${APPLIES})|自动\s*(?:延|顺延|续|转)|顺延|转为?\s*正式|正式\s*${APPLIES})`,
  "u",
);

/** “第四条”, “三、”, “（二）” */
const NUMBERED = new RegExp(String.raw`^\s*(?:第${NUMERAL}\s*条\s*|[(]?${NUMERAL}\s*[)、.]\s*)`, "u"),
  /** Behind such a clause what follows is still about the document: “本办法由……负责解释，有效期5年”. */
  SAID_OF_IT = new RegExp(String.raw`^\s*(?:${ITSELF}|(?:上述|以上|前述|该)\s*${POLICY})\s*(?:(?:由|自|从|经|共|的?解释权|未尽)|\s*$)`, "u"),
  ITS_OWN = new RegExp(String.raw`^\s*(?:则|且|并|但|仍|暂|暂时|继续)*\s*(?:(?:按照?|依照|适用)\s*)?(?:${ITSELF}|(?:上述|以上|前述|该)\s*${POLICY})`, "u"),
  /** Whoever has to do something until then: the day is theirs. */
  SOMEBODY_MUST = /应当?|必须|须|要|完成|开展/u,
  NAMES_ITSELF = new RegExp(String.raw`^\s*(?:并|且|但|则)?\s*${ITSELF}`, "u");
/**
 * Whose a clause is that names nobody: “有效期五年” is of whatever the clauses before it are about. These leave it the
 * document's: who explains it, what gives way to it or goes before it, and when a part of it begins.
 */
const STILL_ITS = [
    SAID_OF_IT.source,
    String.raw`^[^,]{0,60}解释(?:权[^,]{0,30})?\s*$`,
    String.raw`^[^,]{0,120}(?:废止|失效|作废|停止(?:${APPLIES}|使用))\s*$`,
    String.raw`^[^,]{0,60}(?:不一致|不符|不相符|抵触|冲突)的?\s*$`,
    String.raw`^\s*(?:均|一律)?\s*(?:以|按照?|依照)\s*${ITSELF}[^,]{0,10}$`,
    String.raw`^[^,]{0,40}(?:另有|有新的?|有明确)[^,]{0,8}规定(?:的|时|除外)?(?:\s*从其规定)?\s*$`,
    String.raw`^\s*(?:从|按|依照|适用)\s*其?\s*(?:新的?)?\s*规定(?:执行|办理)?\s*$`,
    String.raw`^\s*(?:其中|除)?\s*(?:${ITSELF}\s*的?\s*)?第${NUMERAL}\s*[条章款项][^,]{0,60}$`,
  ].map((form) => new RegExp(form, "u")),
  /** What has terms of its own, or is done for some time: no end that is told behind it is one of the document. */
  OF_SOMETHING =
    /许可|执照|证[书照件明]|标志|称号|资[质格]|合同|协议|备案|批复|登记|申[请报]|项目|工程|工作|矿[山井区业]|[采探]矿|企业|单位|报告|名[录单]|系统|整[改治]|达标|试点|过渡|补[贴助]|奖励|优惠|减免|违法|《|^\s*(?:对|已|原|旧|此前|以前|现有|新建|在建|首[批次])/u,
  /** These say something of the document, whatever else they name: “适用于新建矿山”. */
  TELLS_OF_IT = /^\s*(?:并|且|仅|只|也|均|同时)?\s*(?:适用|用于|根据|由|经|报)/u;
/** “其中第三条”, “附件2”, “第一条、第三条”, “其余条款”, and what such a part lays down: “第三条规定的优惠政策”. */
const A_PART = String.raw`(?:(?:第\s*${NUMERAL}\s*[条章节款项]|附[件表录](?:\s*${NUMERAL})?|其余(?:${OF_THE_REST})?|(?:其[他它]|剩余|部分|个别)${OF_THE_REST})\s*(?:[、和及与至到]\s*)?)+`,
  OF_A_PART = new RegExp(
    String.raw`^(?:(?:但是?|且|并|而|其中)\s*)*(?:${ITSELF}\s*(?:的\s*)?)?(?:(?<but>除)\s*)?${A_PART}(?:(?:关于[^,]{1,30}?的?)?(?:规定|所定|确定|明确|公布)\s*(?:的\s*)?(?:${POLICY}\s*)?)?(?:的\s*)?`,
    "u",
  ),
  BUT_FOR_IT = /(?:以外|之外|外)$/u,
  /** An end of its own; “规定的期限为30日” and “施行日期为……” are none. */
  PART_ENDS = [
    String.raw`(?:有效|${APPLIES})(?:期限|时限|期)(?!\s*[内间])\s*(?:(?:为|是|共|暂定|:|原则上|一般|最长|最多|不得?超过|延长|延续|顺延)\s*)*(?:${A_SPAN}|自|从|${UP_TO}|截)`,
    String.raw`${APPLIED}(?:时间|期间)?\s*(?:(?:为|是|共|暂定|:)\s*)*(?:${A_SPAN}|(?:(?:自|从)?\s*${DATE}\s*(?:起\s*)?)?${UP_TO}\s*${LAST_DAY})`,
    String.raw`(?:(?:自|从)?\s*${DATE}\s*(?:起\s*)?)?${UP_TO}\s*${LAST_DAY}`,
    String.raw`(?:自|从|于|在|到)?\s*${LAST_DAY}\s*(?:[起后]\s*)?(?:自动|自行|即行?|予以)?(?:失效|废止|终止|停止${APPLIES}|不再(?:${APPLIES}|有效)|到期)`,
  ].map((form) => new RegExp(String.raw`^(?:(?:均|都|仅|只|暂|将|可|则)\s*)*${form}`, "u")),
  /** Only told beside an end of the whole: “……，第三条继续有效”, “……，第三条除外”. */
  PART_GOES_ON = new RegExp(String.raw`^(?:(?:均|仍然?|一直|继续|长期|永久)\s*)+(?:有效|${APPLIES})$`, "u"),
  LEFT_OUT = /^(?:除外|不在此限|不受此限|另有规定)$/u;
/**
 * Whether the clauses of a sentence give a part of the document an end of its own, or, where they tell one of the whole
 * (`isTerm`), leave a part out of it. “除第三条外” is said of what follows it, or of all before it where nothing does.
 */
function partsLast(clauses: readonly string[], isTerm: ((clause: string) => boolean) | null): boolean {
  return clauses.some((clause, n) => {
    const words = clause.trim(),
      part = words.match(OF_A_PART);
    if (!part) return false;
    const behind = words.slice(part[0].length),
      said = part.groups?.but ? behind.replace(BUT_FOR_IT, "").trim() : behind;
    if (PART_ENDS.some((form) => form.test(said))) return true;
    if (!isTerm) return false;
    return PART_GOES_ON.test(said) || LEFT_OUT.test(said) || (!!part.groups?.but && !said && (n === clauses.length - 1 || isTerm(clauses[n + 1]!)));
  });
}
type Topic = "its" | "other" | "unknown";
const topicAfter = (clause: string, topic: Topic): Topic =>
  STILL_ITS.some((form) => form.test(clause)) ? topic : topic === "other" || (OF_SOMETHING.test(clause) && !TELLS_OF_IT.test(clause)) ? "other" : "unknown";
/** The clauses between two places. The number in brackets belongs to the name before it: “《……》（环办〔2021〕9号）废止”. */
const clausesOf = (folded: string, from: number, to: number) =>
  folded
    .slice(from, to)
    .replace(/》\s*[(][^()\n]*[)]/gu, "》")
    .split(/[,()]/u);
type Start = { at: number; behind: number; until: string | null } | null;
type Quote = (from: number, to: number) => string;
/** How long the document applies, where all of it ends together. */
export function termOfItself(folded: string, start: Start, days: Days, quote: Quote): Term | null {
  const told = termOfAll(folded, start, days, quote);
  for (const { 0: sentence, index } of folded.matchAll(/[^。;\n]+/gu)) {
    const opens = !index || folded[index - 1] === "\n",
      from = index + (opens ? (sentence.match(NUMBERED)?.[0].length ?? 0) : 0),
      to = index + sentence.length;
    const isTerm = told?.zh && told.at >= index && told.at < to ? (clause: string) => !!toldBy(clause, { until: true, term: true }, days) : null;
    if (partsLast(clausesOf(folded, from, to), isTerm)) return { raw: quote(from, to), at: from, zh: null, until: null, how: null, since: told?.since ?? null };
  }
  return told;
}
/**
 * In the clauses behind its beginning, in the sentences that follow it in its paragraph, in the paragraph after that where
 * it says nothing else, or in a sentence about itself.
 */
function termOfAll(folded: string, start: Start, days: Days, quote: Quote): Term | null {
  let unread: Term | null = null,
    topic = "its" as Topic;
  const endOf = (at: number, sign: RegExp) => at + (folded.slice(at).search(sign) + 1 || folded.length - at + 1) - 1;
  /** With what the clause behind it adds: from when on the term is counted, or the last day, written out. */
  const told = (clause: string, next: string | undefined, bare: Parameters<typeof toldBy>[1]): ReturnType<typeof toldBy> => {
    const alone = toldBy(clause, bare, days);
    if (!alone || !next) return alone;
    if (COUNTED_FROM.test(next)) return toldBy(`${clause},${next}`, bare, days) ?? { ...alone, until: null, how: null };
    const day = alone.zh?.startsWith("有效期到") ? null : next.match(WRITTEN_OUT)?.groups?.until,
      last = day ? lastDayOf(day) : null;
    return last ? { zh: `有效期到 ${spoken(last.date)}`, until: last.date, how: last.how, since: null } : alone;
  };
  const readOf = (from: number, to: number, all: string[], tells: "all" | "with a word for it" | "nothing"): Term | null => {
    const clauses = all.filter((one) => one.trim()),
      said = { raw: quote(from, to), at: from };
    for (const [n, clause] of clauses.entries()) {
      const rest = clauses.slice(n + 1),
        its = tells !== "nothing" && (topic === "its" || NAMES_ITSELF.test(clause));
      const term = its
        ? told(clause, rest[0], {
            until: tells === "all" && (!rest.length || (clause.includes("止") && !rest.some((one) => SOMEBODY_MUST.test(one)))),
            term: tells === "all" && !n,
          })
        : null;
      // An end before the beginning is that of something else, whatever the words are.
      const ends = term && !(term.until && days.begins && term.until < days.begins);
      if (ends && !GOES_ON.test(folded.slice(from, endOf(from, /\n/u)))) return { ...said, ...term };
      if (ends || (topic !== "other" && speaksOfAnEnd(clause, !rest.length))) unread ??= { ...said, zh: null, until: null, how: null, since: null };
      if (ends) return unread;
      topic = topicAfter(clause, topic);
    }
    return null;
  };
  const split = (from: number, to: number) => clausesOf(folded, from, to);
  if (start) {
    const line = endOf(start.behind, /\n/u),
      to = endOf(start.behind, /[。;\n]/u);
    // “自……起至……止施行”
    if (start.until && !GOES_ON.test(folded.slice(start.behind, line)))
      return { raw: quote(start.at, to), at: start.at, zh: `有效期到 ${spoken(start.until)}`, until: start.until, how: null, since: null };
    if (start.until) return { raw: quote(start.at, to), at: start.at, zh: null, until: null, how: null, since: null };
    // What stands before it in its sentence may hold it off: “在新的办法出台前，本通知自……”.
    const behind = readOf(start.at, to, split(start.behind, to), "all");
    if (behind) return behind;
    for (const { 0: sentence, index } of folded.slice(to, line).matchAll(/[^。;]+/gu)) {
      const from = to + index;
      // Behind a full stop there may be a new beginning.
      if (topic === "other") topic = "unknown";
      const more = readOf(from, from + sentence.length, split(from, from + sentence.length), "with a word for it");
      if (more) return more;
    }
    topic = "its";
    readOf(start.at, to, split(start.at, start.behind).slice(0, -1), "nothing");
    topic = "its";
    // “三、有效期至2026年6月30日。”
    const next = folded.slice(line).match(/^\s*([^\n]+)/u),
      at = next ? line + next[0].length - next[1]!.length + (next[1]!.match(NUMBERED)?.[0].length ?? 0) : line,
      end = endOf(at, /[。;\n]/u);
    const alone = next && !folded.slice(end, endOf(end, /\n/u)).replace(/[。;\s]/gu, "") ? readOf(at, end, split(at, end), "with a word for it") : null;
    if (alone) return alone;
  }
  for (const { 0: sentence, index } of folded.matchAll(/[^。;\n]+/gu)) {
    const numbered = sentence.match(NUMBERED)?.[0].length ?? 0,
      from = index + numbered,
      to = index + sentence.length,
      clauses = split(from, to),
      its = clauses.findIndex((one) => ITS_OWN.test(one));
    if (its < 0) {
      // A paragraph that is a term and nothing else, wherever it stands; it may be that of a licence.
      if (numbered && sentence.length <= 60 && /[\n]\s*$|^$/u.test(folded.slice(0, index)) && toldBy(clauses[0]!, { until: false, term: false }, days))
        unread ??= { raw: quote(from, to), at: from, zh: null, until: null, how: null, since: null };
      continue;
    }
    const itself = SAID_OF_IT.test(clauses[its]!) ? clauses.slice(its) : [clauses[its]!],
      ofPolicy = !new RegExp(String.raw`^\s*(?:则|且|并|但)?\s*${ITSELF}(?!\s*(?:规定|所定|确定|明确|公布))`, "u").test(clauses[its]!);
    topic = "its";
    const said = readOf(from, to, itself, ofPolicy ? "nothing" : "with a word for it");
    if (said) return said;
    topic = "its";
    if (its > 0) readOf(from, to, clauses.slice(0, its), "nothing");
  }
  return unread;
}
