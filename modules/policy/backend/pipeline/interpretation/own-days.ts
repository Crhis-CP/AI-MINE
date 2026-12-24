/**
 * What a statement of ours says of the document itself: from when and how long it applies, when it was issued, until when
 * comments are taken (TASK-1064). Pure. The program has read these days from the original, so nothing else is told of
 * them: a clause that repeats one may stand, one that has another day is wrong. Such a clause is known by what it is made
 * of, however it is put: a day or a time, words for applying or ending, and of everything else nothing but the document.
 * “办法只管3年” and “新规7月1日落地” are two; “现有矿山从2027年1月1日起执行” is none, and needs that day in the words it
 * quotes though the document begins then.
 */
import { type Amount, amountsIn, unfounded } from "../../core/amounts.ts";
import { addDays, foldKeepingPositions, writtenDates } from "../../core/written-dates.ts";
import { ownNames, plainName } from "../../core/zh-names.ts";
import { ISSUED } from "../../core/zh-words.ts";

type Event = "begins" | "ends" | "issued" | "comment";
/** `said`: the text itself names it, or what it is counted from. What a general rule fills in, or a draft proposes, is told with that remark alone. */
type OwnDay = { event: Event; date: string | null; amounts: readonly Amount[]; said: boolean };
/** The document as its own statements name it, the days it has, and the clauses of the original that tell from when and how long it applies. */
export type Itself = { days: readonly OwnDay[]; names: readonly string[]; numbers: readonly Amount[]; clauses: readonly string[] };

const LINES: readonly (readonly [Event, RegExp])[] = [
  ["begins", /^(?:开始施行|生效|草案里写的施行)/u],
  ["ends", /^有效/u],
  ["issued", /^(?:成文|公布日期|颁布|立法机关通过)/u],
  ["comment", /意见/u],
];
/** `known`: what the program has read of the document, a fact a line, and `clauses`: from which words (publication/read-facts.ts). */
export function itselfIn(known: readonly string[], title: string, clauses: readonly string[] = []): Itself {
  const days = known.flatMap((line) => {
    const event = LINES.find(([, words]) => words.test(line))?.[0],
      // How a day was worked out names the one it was counted from: that is another day, but the time between the two is said.
      [told, how = ""] = line.split("（推算：") as [string, string?],
      amounts = [...amountsIn(told, { counted: true }), ...amountsIn(how, { counted: true }).filter(({ unit }) => unit !== "date")];
    return event && amounts.length ? [{ event, date: writtenDates(told)[0]?.date ?? null, amounts, said: !/一般规则|^草案/u.test(told) }] : [];
  });
  return { days, names: ownNames(title), numbers: numbersOf(title), clauses };
}
const numbersOf = (text: string) => amountsIn(text, { counted: true }).filter(({ unit }) => unit === "ref");

const NOUN =
    "(?:办法|规定|细则|条例|法律?|通知|意见|决定|公告|通告|规程|规范|标准|指南|指引|决议|法令|命令|令|文件|政策|制度|规则|准则|目录|清单|措施|方案|规划|计划|程序|导则|章程|函|批复|草案|稿|新规|法规|规章|要求)",
  /** What a longer name ends with that is a document's and nothing else's: “分期验收制度” is something that one sets up, 立法 and 违法 are no laws. */
  A_NAME = "(?:办法|规定|细则|条例|(?<![方做用执司违合依立守])法|通知|决定|公告|通告|规程|规范|决议|法令|命令|处置令|文件|新规|规章|准则|指南|草案|征求意见稿)",
  CALLED = new RegExp(`^(?:本|该|此|[这那](?:一?[份个项部套次])?|新的?|全部|整个|上述)*${NOUN}$`, "u"),
  NAMED_SO = [
    new RegExp(`^[^的《》]{1,30}${A_NAME}$`, "u"),
    // “矿业租金新标准”, “省里新定的办法”; what is 新建 is no new document.
    new RegExp(`^[^《》]{0,30}?新(?![建设增疆能材开发领区装])[^的《》]{0,8}的?(?:${A_NAME}|标准|政策|制度|规则|法规|指引)$`, "u"),
    new RegExp(`^(?:关于[^《》]{1,30}|(?:这|本|省|市|县|国家|部|厅|局|政府|秘书处)[^的《》]{0,8})的${A_NAME}$`, "u"),
  ],
  /** “新修订的《……》”, “省里出台的尾矿库办法”, “某省的矿业新规”, “关于尾矿库的这份办法” */
  WITH_MORE_WORDS =
    /^(?:(?:最新|新|此次|这次|本次|刚刚?)(?:修订|修改|制定|出台|发布|公布|颁布|印发|实施)?的|(?:修订|修改|修正|更新)[之以]?后的|(?:国家|本?[省市县]里?|[部厅局]里?|政府|秘书处)(?:最?新|刚刚?|此次)?(?:修订|制定|出台|发布|公布|颁布|印发)的|\p{Script=Han}{1,6}[省市县州]的|关于[^《》的]{1,30}的(?=[这那本该此]))/u,
  /** Said without the province it is of. */
  SHORT_NAME = 8,
  ANOTHER = /^(?:旧|原|老|现行|其他|另|配套|上位|上级|以前|之前|此前|过去|\d{4}年|[一两几]?[份个项部])/u,
  /** What no name has in it: “尾矿库按新办法”, “省厅要制定实施细则”. */
  NO_NAME =
    /[按将要应须把被由向]|依照|依据|根据|违反|遵守|制定|编制|负责|组织|征求|施行|生效|执行|\d[年月日]|(?:实施|适用)(?!细则|办法|方案|意见|规则|规定|条例|指南)/u;
/** Whether the subject of a clause is the document itself: “本办法”, “新租金决议”, “《……》” by its own name, “第77/2026号决议” by its own number. */
export function isItself(subject: string, itself: Itself): boolean {
  const more = subject.match(WITH_MORE_WORDS)?.[0].length;
  if (more) return isItself(subject.slice(more), itself);
  const { names, numbers } = itself,
    plain = plainName(subject);
  if (CALLED.test(plain) || (subject.includes("《") && names.some((name) => name === plain || (plain.length >= SHORT_NAME && name.endsWith(plain)))))
    return true;
  if (subject.includes("《") || ANOTHER.test(subject) || NO_NAME.test(subject) || !NAMED_SO.some((form) => form.test(subject))) return false;
  const its = numbersOf(subject);
  return !its.length || !unfounded(its, numbers);
}

const NUMERAL = "[0-9〇零一二两三四五六七八九十百]{1,5}",
  DAY = String.raw`(?:\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})`,
  /** “1月1日”, “2028年1月”, “2028年”, “明年1月1日” */
  ABOUT_A_DAY = String.raw`(?:(?:\d{4}|[明今后次])年(?:\d{1,2}月(?:份|[上中下]旬)?(?:\d{1,2}日)?|[上下]半年)?|\d{1,2}月(?:\d{1,2}日|份|[上中下]旬)?)[底末初]?`,
  SPAN = `(?:${NUMERAL}个?(?:工作日|自然日|日|天|周|月|年)|半年)`,
  APPLIES = "(?:施行|生效|实施|执行|试行|适用|实行|推行|启用|使用|落地|上路)";
type Kind = "all" | "day" | "next" | "now" | "often" | "span" | "ends" | "term" | "begins" | "issued" | "idle" | "itself" | "other";
/** The words of a clause that say when, by what they mean; whatever else it has is what it speaks of. */
const WORDS = new RegExp(
  Object.entries({
    // “对所有尾矿库” leaves nobody out.
    all: String.raw`(?:所有|一切|各类|全体|任何)(?:(?!${APPLIES}|有效|[自从\d]).)*`,
    day: `${DAY}|${ABOUT_A_DAY}`,
    next: "次日|翌日|第二天",
    now: "即日|立即|即时|马上",
    often: `每隔?${SPAN}`,
    span: SPAN,
    ends: `不再(?:${APPLIES}|有效|管用)|停止${APPLIES}?|失效|到期|届满|期满|终止|废止|结束|作废|截止|为?止`,
    term: `(?:有效|试行|施行|实施|执行|适用|实行)期限?间?|有效|时效|为期|期限|管用?|沿用`,
    begins: APPLIES,
    issued: `${ISSUED}|成文|通过|出台`,
    idle: "截至|应当?|必须|可以?|推迟|延[迟后期长]|提前|开始|以[后前内]|之[后前内日]|当[日天]|那一?[日天]|日期|日子|时间|正式|全面|全文|全部|整体|统一|一[律并]|同时|继续|尚未|目前|最[迟晚]|预计|暂[定时行]|自[动行]|明确|写明|注明|全[省市国](?:范围|境)?|范围|[自从于在到至要才就将会须为是起后前内的了只仅共满均都也仍还未不已现算计约拟对有定第先再等、:~—–-]",
  } satisfies Partial<Record<Kind, string>>)
    .map(([kind, words]) => `(?<${kind}>${words})`)
    .join("|"),
  "uy",
);
type Word = { kind: Kind; words: string };
function wordsIn(clause: string, itself: Itself): Word[] {
  const out: Word[] = [];
  for (let at = 0; at < clause.length; ) {
    const last = out.at(-1),
      behind = clause.slice(at, at + 60);
    // The longest name that begins here; in the middle of other words none does.
    const name = last?.kind === "other" ? "" : (Array.from(behind, (_, end) => behind.slice(0, end + 1)).findLast((words) => isItself(words, itself)) ?? "");
    WORDS.lastIndex = at;
    const groups = name || behind.startsWith("《") ? null : WORDS.exec(clause)?.groups,
      [kind, words] = (Object.entries(groups ?? {}).find(([, words]) => words) as [Kind, string] | undefined) ?? [
        name ? ("itself" as const) : ("other" as const),
        name || (behind.match(/^《[^》]*》?/u)?.[0] ?? behind[0]!),
      ];
    if (last && last.kind === kind && (kind === "other" || kind === "idle")) last.words += words;
    else out.push({ kind, words });
    at += words.length;
  }
  return out;
}

/** `event`: null where the words do not say what is on that day. `from`: how many days behind the issue it is told to begin. */
type Told = { event: Event | null; words: string; from?: 0 | 1 };
/** What a clause tells of whatever it speaks of: its beginning, its end, its issue. A time within which something is to be done tells none of these. */
function toldIn(clause: readonly Word[]): Told[] {
  const words = clause.filter(({ kind }) => kind !== "itself"),
    says = ({ kind }: Word) => kind !== "idle" && kind !== "all";
  const told = words.flatMap(({ kind, words: time }, at): Told[] => {
    if (kind !== "day" && kind !== "span") return [];
    const next = words.slice(at + 1).find(says)?.kind,
      last = words.slice(0, at).findLast(says)?.kind,
      before = words[at - 1]?.kind === "idle" ? words[at - 1]!.words : "",
      behind = words[at + 1]?.kind === "idle" ? words[at + 1]!.words : "";
    const event = kind === "day" ? eventOn(last, before, behind, next) : eventAfter(last, behind, next);
    return event === undefined ? [] : [{ event, words: time }];
  });
  if (told.length) return told;
  // “自公布之日起施行”, “公布次日起生效”, “立即执行”; “公布施行” names no day.
  const when = words.findIndex(({ kind }) => kind === "now" || kind === "issued"),
    begins = words.findIndex(({ kind }, at) => at > when && kind === "begins"),
    between = words.slice(when + 1, begins);
  if (when < 0 || begins < 0 || (words[when]!.kind === "issued" && !between.length) || between.some(({ kind }) => kind !== "idle" && kind !== "next"))
    return [];
  return [{ event: "begins", words: "", from: between.some(({ kind }) => kind === "next") ? 1 : 0 }];
}
/** What is said to be on a day, by the word behind it and else by the one before. */
function eventOn(last: Kind | undefined, before: string, behind: string, next: Kind | undefined): Event | null | undefined {
  const until = /[到至]/u.test(before) && !/推迟|延|提前|日期|时间|日子/u.test(before);
  switch (next) {
    case "ends":
    case "begins":
      return next;
    case "issued":
      // “2027年6月30日前印发” is something that somebody has to do.
      return behind.includes("前") ? undefined : next;
    case "term":
      return until || behind.includes("前") ? "ends" : "begins";
    case "day":
    case "span":
      return "begins";
  }
  if (last === "issued" || last === "ends") return last;
  if (last === "day") return until ? "ends" : null;
  if (last === "term") return /[自从]/u.test(before) ? "begins" : "ends";
  return last === "begins" ? (until ? "ends" : "begins") : until ? "ends" : null;
}
/** What comes when a time is over, or how long something applies. */
function eventAfter(last: Kind | undefined, behind: string, next: Kind | undefined): Event | undefined {
  if (next === "ends" || next === "term") return "ends";
  if (next === "begins") return "begins";
  return next || last === "issued" || /^(?:以|之)?[内后前起]/u.test(behind) ? undefined : "ends";
}

const LEADS_IN = /^(?:但是?|而且?|并且?|且|其中|同时|此外|另外|不过|也|规定|要求|明确|注意|按规定)+/u,
  /** “第十二条 本办法……”; in “第三条自……起施行” it is the subject. */
  PROVISION_NUMBER = /^\s*(?:第[〇零一二两三四五六七八九十百\d]+条|[(][一二三四五六七八九十\d]{1,3}[)])(?=\s*[本该此这])/u,
  EVERYBODY = /^(?:公众|社会公众|社会各界|各单位|有关单位|任何人|企业|大家)?$/u,
  COMMENT = new RegExp(
    `^(?<subject>.*?)(?:(?:都?可以?)?(?:在|于)?(?<by>${DAY})(?:之?前|以前)(?:都?可以?)?(?:提出?|提交|反馈|发送)?(?:修改)?意见|(?:公开)?(?:征求|征集)?意见(?:征求|征集|收|反馈|提交)?(?:期|截止|时间|日期)*(?:已经?|将|为|是|:|到|至|在|于)*(?<until>${DAY}|${ABOUT_A_DAY})(?:为?止|截止)?)$`,
    "u",
  ),
  /** What has begun or ended by now is told by the page, on the day when it is read. */
  BY_NOW = new RegExp(
    `^(?<subject>.+?)(?:尚未|还没有?|还未|已经?|目前|现在|现已|仍然?|继续)+(?:[自从于在]*(?:${DAY}|${ABOUT_A_DAY})起?)?(?:正式)?(?:${APPLIES}|有效|失效|到期)$`,
    "u",
  );

/** Words for it that many a thing may have beside it: “管了 28 年”, “期限 3 年”. */
const LOOSE = /^(?:管用?|沿用|为期|期限|使用|启用|落地|上路|结束|终止|截止|为?止|届满|期满|通过|出台)$/u;
/** `plainly`: in words that are said of a document before anything else, as 施行 and 有效期 are. `led`: it begins with the document, or says that one came out. */
type Said = { of: "itself" | "nobody" | "another"; told: Told[]; plainly: boolean; last: string; led: boolean };
const SAID_OF_NOTHING_ELSE = /^(?:施行|生效)$/u;
/** The days and times that a clause tells, and of whom. */
function saidIn(clause: string, itself: Itself): Said {
  const comment = clause.match(COMMENT)?.groups;
  if (comment) {
    const subject = comment.subject!.replace(LEADS_IN, ""),
      of = EVERYBODY.test(subject) ? "nobody" : isItself(subject, itself) ? "itself" : "another";
    return { of, told: [{ event: "comment", words: comment.by ?? comment.until! }], plainly: true, last: "", led: false };
  }
  const words = wordsIn(clause.replace(LEADS_IN, ""), itself),
    others = words.filter(({ kind }) => kind === "often" || kind === "other"),
    its = words.filter(({ kind }) => kind === "itself"),
    told = toldIn(words);
  // “出让公告2027年3月1日发布” is not about this one.
  const issuedAlone =
    told.length > 0 && told.every(({ event }) => event === "issued") && !its.some(({ words }) => CALLED.test(plainName(words)) || /[《\d]/u.test(words));
  return {
    of: others.length || (its.length && issuedAlone) ? "another" : its.length ? "itself" : "nobody",
    told,
    plainly: words.some(({ kind, words }) => ["begins", "ends", "term", "issued"].includes(kind) && !LOOSE.test(words)),
    last: words.at(-1)?.words ?? "",
    led: words.some(({ kind }, at) => kind === "itself" && (!at || words[at - 1]!.kind === "issued")),
  };
}
/** “2027年下半年”, “8月中旬”, “2030年底”: the months and the days that it may be. */
const PARTS: readonly (readonly [RegExp, (month: number, day: number) => boolean])[] = [
  [/上半年/u, (month) => month <= 6],
  [/下半年/u, (month) => month > 6],
  [/年初/u, (month) => month <= 3],
  [/年[底末]/u, (month) => month === 12],
  [/上旬|月初/u, (_, day) => day <= 10],
  [/中旬/u, (_, day) => day > 10 && day <= 20],
  [/下旬|月[底末]/u, (_, day) => day > 20],
];
/** Whether the program has read the same. “明年” is another year for whoever reads it later. */
function agrees({ event, words, from }: Told, { days }: Itself): boolean {
  if (/[明今后次]年/u.test(words)) return false;
  const theirs = days.filter((one) => (event === null || one.event === event) && one.said);
  if (from !== undefined)
    return theirs.some(({ date }) => date !== null && days.some((one) => one.event === "issued" && one.date && addDays(one.date, from) === date));
  const ours = amountsIn(words.replace(/[上下]半年|[上中下]旬|[底末初]/gu, ""), { counted: true }),
    parts = PARTS.filter(([part]) => part.test(words));
  return theirs.some(({ date, amounts }) => {
    const [, month, day] = (date ?? "").split("-").map(Number);
    return !unfounded(ours, amounts) && parts.every(([, holds]) => month !== undefined && day !== undefined && holds(month, day));
  });
}

/** A clause that only says when, for the one behind it: “从2028年1月1日起，办法正式施行”. */
const WHEN_ALONE = new RegExp(
  `^(?:自|从|于|在)*(?:${DAY}|${ABOUT_A_DAY}|(?:${ISSUED}|通过)(?:之日|当[日天]|那[日天])?(?:次日|第二天)?)(?:起|开始|以后|之后|后)*$`,
  "u",
);
type Clause = { clause: string; from: number; to: number };
function clausesOf(sentence: string): Clause[] {
  const out: Clause[] = [];
  let when: { words: string; from: number } | null = null;
  for (const { 0: words, index } of sentence.matchAll(/[^,()]+/gu)) {
    const clause = words.replace(/\s+/gu, "");
    if (!clause) continue;
    if (!when && WHEN_ALONE.test(clause)) when = { words: clause, from: index };
    else {
      out.push({ clause: `${when?.words ?? ""}${clause}`, from: when?.from ?? index, to: index + words.length });
      when = null;
    }
  }
  return when ? [...out, { clause: when.words, from: when.from, to: sentence.length }] : out;
}

/**
 * Holds what a text says of the document itself against what the program has read. `wrong`: the clause that says otherwise.
 * `rest`: the text without what says the same and no more, every other position kept. A clause that names nobody goes on
 * with what the one before it speaks of; “……起施行” is said of nothing but a document, a sentence of a `summary` that names
 * nobody or begins with the document is about it, and a `headline` has no room to say whose day it is.
 */
export function saidOfItself(text: string, itself: Itself, as: "statement" | "summary" | "headline" = "statement"): { wrong: string | null; rest: string } {
  let rest = text,
    topic: Said["of"] = "nobody";
  const clear = (from: number, to: number) => {
    rest = rest.slice(0, from) + " ".repeat(to - from) + rest.slice(to);
  };
  for (const { 0: sentence, index } of foldKeepingPositions(text, "NFKD").matchAll(/[^。;!?\n]+/gu)) {
    const clauses = clausesOf(sentence.replace(PROVISION_NUMBER, (number) => " ".repeat(number.length)));
    let known = clauses.length > 0,
      ledByIt = false;
    for (const [at, { clause, from, to }] of clauses.entries()) {
      const { of, told, plainly, last, led } = saidIn(clause, itself),
        alone = of === "nobody" && plainly;
      ledByIt ||= !at && led && as === "summary";
      const its: boolean =
          of === "itself" || (of === "nobody" && topic === "itself") || (alone && (topic === "nobody" || (as === "summary" && !at) || ledByIt)),
        surely = its || (as === "headline" && alone) || (SAID_OF_NOTHING_ELSE.test(last) && (alone || as === "headline")),
        now = clause.match(BY_NOW)?.groups?.subject?.replace(LEADS_IN, "");
      if ((surely && told.some((one) => !agrees(one, itself))) || (now && isItself(now, itself))) return { wrong: clause, rest };
      if (its && told.length) clear(index + from, index + to);
      else known = false;
      if (of !== "nobody" || its) topic = its ? "itself" : of;
    }
    if (known) clear(index, index + sentence.length);
  }
  return { wrong: null, rest };
}

/** In a clause that also says what somebody has to do, a time may be theirs. */
const SOMEBODY_HAS = /\b(?:deb[ei]|plazo|dentro\s+de|obligad|presentar|cumplir|titular|empresa|sujeto)/iu;
/** A sentence of the original without the days and times that it tells of the document itself. */
function ofOthers(sentence: string, itself: Itself): string {
  let rest = sentence;
  const clear = (from: number, to: number) => {
    rest = rest.slice(0, from) + " ".repeat(to - from) + rest.slice(to);
  };
  for (const clause of itself.clauses) {
    const words = clause
        .replace(/…$/u, "")
        .trim()
        .split(/\s+/u)
        .map((word) => word.replace(/[\\^$.*+?()[\]{}|/-]/gu, String.raw`\$&`)),
      found = sentence.match(new RegExp(words.join(String.raw`\s+`), "iu"));
    for (const { 0: part, index } of found?.[0].matchAll(/[^,;]+/gu) ?? [])
      if (!SOMEBODY_HAS.test(part)) clear(found!.index! + index, found!.index! + index + part.length);
  }
  if (!/\p{Script=Han}/u.test(sentence)) return rest;
  for (const { 0: words, index } of foldKeepingPositions(sentence, "NFKD").matchAll(/[^。;!?\n]+/gu)) {
    let its = false;
    for (const { clause, from, to } of clausesOf(words.replace(PROVISION_NUMBER, (number) => " ".repeat(number.length)))) {
      const { of, told, last } = saidIn(clause, itself);
      // “由省自然资源厅负责解释，自2027年1月1日起施行，有效期5年”
      its = of === "itself" || (of === "nobody" && (its || SAID_OF_NOTHING_ELSE.test(last)));
      if (its && told.length) clear(index + from, index + to);
    }
  }
  return rest;
}
/** “2027年1月1日前”, “最迟到2027年1月1日”: by then something is to be done, or is over. */
const BY_THEN = [/(?:到|至|截至|截止|最[迟晚]|不晚于)\s*$/u, /^\s*(?:之?前|以前|为?止|底前|到期|届满|截止)/u],
  /** “本办法施行前已经取得的” is told with the day as well. */
  BEFORE_IT = /(?:施行|实施|生效|执行)(?:之日)?(?:以前|之前|前)|\b(?:antes|con\s+anterioridad|previ[oa]s?|anterior(?:es)?)\b/iu;
/**
 * A time of ours that stands in the words quoted only where they tell how long the document itself applies, or a last day
 * of ours that is only its beginning. “从2027年1月1日起执行” may rest on that: then it begins for everybody.
 */
export function lentToOthers(text: string, ours: readonly Amount[], sentences: readonly string[], itself: Itself, lastDay = false): Amount | null {
  const chinese = sentences.some((sentence) => /\p{Script=Han}/u.test(sentence)),
    others = sentences.flatMap((sentence) => amountsIn(ofOthers(sentence, itself), { spanish: !chinese }));
  return (
    ours.find(({ from, to, ...one }) => {
      const day = one.unit === "date";
      if (!day && !["day", "workday", "week", "month", "year"].includes(one.unit ?? "")) return false;
      if (
        day &&
        ((!lastDay && !BY_THEN[0]!.test(text.slice(0, from)) && !BY_THEN[1]!.test(text.slice(to))) || sentences.some((words) => BEFORE_IT.test(words)))
      )
        return false;
      return !!unfounded([{ from, to, ...one }], others);
    }) ?? null
  );
}

/** A day whose whole point is that the document itself begins or ends, was issued, or takes comments. */
const NOTHING_ELSE: readonly (readonly [Event, RegExp])[] = [
  ["begins", new RegExp(`^(?<subject>.*?)(?:正式|开始|起|全面|全部|统一)*(?:${APPLIES}|起效)(?:日期?|之日)?$`, "u")],
  ["ends", /^(?<subject>.*?)的?(?:失效|到期|有效期限?(?:届满|到期|截止|结束|终止|满))$/u],
  ["issued", new RegExp(`^(?<subject>.*?)(?:正式)?${ISSUED}(?:日期?|之日)?$`, "u")],
  ["comment", /^(?<subject>)(?:公开)?(?:征求|征集|提交?|提出|反馈)[^，。；]{0,8}意见[^，。；]{0,6}$/u],
];
/** “本办法各项要求开始执行” */
const ALL_OF_IT = /(?<=^[本该此][^的]{1,4})的?(?:各项|全部|所有|有关|相关)(?:要求|规定|条款|内容)$/u;
/** What the page has of such a day already: the same, or another one; null where it is a day of something else. */
export function ownDate({ what, who, date }: { what: string; who: string | null; date: string }, itself: Itself): "same" | "another" | null {
  for (const [event, form] of NOTHING_ELSE) {
    const subject = what.replace(/\s+/gu, "").match(form)?.groups?.subject?.replace(ALL_OF_IT, "");
    const ofNobodyElse = !who || event === "comment" || isItself(who, itself);
    // “新标准开始执行”, and of whom; “本办法施行” is the document's beginning, whoever has to know it.
    if (subject === undefined || (subject ? !isItself(subject, itself) || (!ofNobodyElse && !/^[本该此]/u.test(subject)) : !ofNobodyElse)) continue;
    const theirs = itself.days.filter((one) => one.event === event);
    if (theirs.some(({ amounts }) => !unfounded(amountsIn(date), amounts))) return "same";
    // Opinions are asked for in many a proceeding; of its own beginning and end the program alone tells.
    return event === "comment" && !theirs.length ? null : "another";
  }
  return null;
}
