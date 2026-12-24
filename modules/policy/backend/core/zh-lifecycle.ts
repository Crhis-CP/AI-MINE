/**
 * The same dates in a Chinese official document, read from its own words by rules (TASK-1064; no model, no network): the
 * date under it, 自…起施行, 有效期, until when comments on a draft are taken and where they go, and what is 同时废止.
 * Chinese law fills nothing in: where a document does not say when it begins, nothing is read.
 */
import { type Clause, clip, type Lifecycle, NOTHING_READ, type ReadDate, spoken } from "./lifecycle.ts";
import { addDays, addMonths, writtenDates } from "./written-dates.ts";
import { commentPeriod } from "./zh-comments.ts";
import { namedDocuments, namesOf, ownNames, plainName, speaksOfItself } from "./zh-names.ts";
import { chineseTargets } from "./zh-targets.ts";
import { count, termOfItself } from "./zh-term.ts";
import { ACT, DATE, foldLine, ISSUED, ITSELF, NUMERAL } from "./zh-words.ts";

/** It is what the clause is about where nothing else stands between: “本办法自……”, “本办法由……负责解释，自……”, and not “依照本办法取得的证书自……”. */
const OF_ITSELF = [
  new RegExp(String.raw`(?:^|,)\s*(?:现|特此)?\s*${ITSELF}(?:\s*(?:及|和|与)其?附件)?\s*(?:(?:由|经|已)[^,]*(?:并|后))?\s*$`, "u"),
  new RegExp(String.raw`^\s*${ITSELF}\s*(?:由|经|已|共|适用于|有效期|未尽事宜|的?解释权)[^。]*,\s*(?:并|现)?\s*$`, "u"),
];
/** Or the sentence that issues it: “现予公布，自……”, “现印发给你们，请遵照执行，自……”, and in brackets under the title “……公布 ……审议通过 自……”. */
const ISSUES = new RegExp(
    String.raw`现(?:将|予|批准|印发|公布|发布)|(?:现|决定)对[^。]{2,120}作(?:出)?(?:如下|以下)修(?:改|订)|(?:已经|业经|经|已于)[^。]{2,80}(?:通过|同意|批准)|^\s*[(][^)]{0,120}(?:${ISSUED}|令)`,
    "u",
  ),
  ISSUED_BEFORE = new RegExp(String.raw`(?:^|,|${ISSUED}|通过|批准|同意|号|修订|修正|执行|你们)\s*(?:,\s*)?(?:并|后)?\s*$`, "u");
/** A part of it, or what is said in it, has a day of its own. */
const OF_A_PART = new RegExp(String.raw`第${NUMERAL}\s*[条款项章]|附件|附录|附表|目录|(?:上述|以上|前述|前款|下列)[^,]*$|^\s*$`, "u");
const BEGINS = new RegExp(
  String.raw`(?:(?<![至到前]\s*)(?:[自从于]\s*)?(${DATE})|[自从于]\s*(?:([^,。;《》]{0,12}?)之日|([^,。;《》]{0,12}?)次日))\s*(?:(?:零|0)\s*[时点]\s*)?(?:起|后(?=\s*(?:满|第)?\s*${NUMERAL}))?\s*(?:(?:满|第)?\s*(${NUMERAL}|半)\s*(个?工作日|个月|日|天|年)\s*(?:内|后|之后|以后|起)?)?\s*(?:起)?\s*(?:(?:至|到)\s*(${DATE})\s*止?\s*)?(?:正式|全面|开始)?\s*(${ACT})(?=\s*(?:[,。;:()、]|至|到|截|有效期|试行期|${NUMERAL}\s*(?:年|个月)|$))`,
  "gmu",
);
/** “本办法的施行日期另行公布”, “本办法自2027年元旦起施行”: it says when it begins, and no rule here reads it. */
const BEGINS_SOMEHOW = new RegExp(
  String.raw`${ITSELF}\s*的?\s*(?:${ACT}\s*(?:日期|时间)|(?:[自从于在将拟待]|\d)[^,。;\n]{0,30}?(?:起|后|开始|另行)[^,。;\n]{0,12}?${ACT}(?=\s*(?:[,。;)]|$)))|[自从]\s*${DATE}\s*起[^。;\n]{0,40}?(?:按照?|依照|适用)\s*${ITSELF}[^,。;\n]{0,6}(?:${ACT}|办理)`,
  "mu",
);
/** Behind the day it begins: only once somebody has said yes to it. */
const ONCE_APPROVED = new RegExp(`(?:批准|同意|审定|核准|审议通过|备案)[^,]{0,8}(?:后|方可|方能|才能?)[^,]{0,8}${ACT}`, "u");

/** A body, or the person who signs for it: the line above the date under a document. */
const SIGNS =
  /(?:部|局|厅|院|委|委员会|政府|总署|公署|署|司|处|办公室|办公厅|人大|代表大会|常务委员会|法院|检察院|协会|学会|集团|公司|中心|银行|[(]?代章[)]?)$|^[^\s,。;:]{0,16}(?:总理|主席|部长|主任|局长|省长|市长|署长|厅长|行长|委员长)\s*[:]?\s*[\p{Script=Han}·•]{1,12}(?:\s\p{Script=Han})?$/u;
const DATE_LINE = new RegExp(String.raw`^\s*(${DATE})\s*$`, "u");
/** The date under the document's own text, before any annex: the day it was issued; with the line above it, who signs. */
function documentDate(folded: string): { from: number; to: number; date: string; signed: string } | null {
  let at = 0,
    above = "";
  for (const line of folded.split("\n")) {
    const from = at;
    at += line.length + 1;
    if (!line.trim()) continue;
    if (DATE_LINE.test(line) && SIGNS.test(above.trim()) && above.length <= 200 && !/[。;]/u.test(above)) {
      const [date] = writtenDates(line);
      if (date) return { from: from + date.from, to: from + date.to, date: date.date, signed: above.trim() };
    }
    above = line;
  }
  return null;
}

/** Whose beginning a clause tells, by the words of its sentence before it. `letter`: the document issues no rules. */
function whose(head: string, letter: boolean): "own" | "part" | null {
  if (OF_ITSELF.some((pattern) => pattern.test(head))) return letter && RULES.test(head) ? "part" : "own";
  if (ISSUES.test(head) && ISSUED_BEFORE.test(head)) return "own";
  return OF_A_PART.test(head) ? "part" : null;
}
/** The line under the title of a text that was changed since: “（1998年……发布 根据2026年……修订）”. */
const CHANGED_SINCE = new RegExp(String.raw`\n\s*[(][^()\n]{0,40}${DATE}[^\n]{0,600}(?:修订|修正|修改)[^\n]{0,20}[)]`, "u"),
  DECIDES = /本决定|作(?:出)?(?:如下|以下)修(?:改|订)|关于(?:修改|修订|废止)[^\n]{2,80}的决定/u,
  /** How a text begins that is printed as a whole. */
  BEGINS_WITH = /^\s*(?:第一[章条]|总\s*则|一\s*、|[(]\s*\d{4}\s*年)/u;
/**
 * Where the document's own words end. Behind them stands the notice that it forwards; or another one that it names, as it
 * now reads, with the days on which that was made and began itself, long ago, and with what it then replaced.
 */
type Heading = { title: string; itself: readonly string[]; letter: boolean };
function ownEnds(
  folded: string,
  { title, itself, letter, signed, own }: Heading & { signed: ReturnType<typeof documentDate>; own: readonly Clause[] },
): number {
  const passesOn = foldLine(title).match(/^(?<by>[^《]*?)转发(?<what>.+)$/su)?.groups;
  if (passesOn) {
    const what = plainName(passesOn.what!).replace(/的通知$/u, ""),
      line = lineOf(folded, (one) => one.length > 8 && what.includes(one.replace(/的通知$/u, "")));
    const theirs = signed && plainName(foldLine(signed.signed));
    return signed && theirs && !what.startsWith(theirs) ? signed.to : (line ?? 0);
  }
  if (letter && signed && !DATED_FIRST.test(title)) return signed.to;
  const history = folded.search(CHANGED_SINCE);
  if (history >= 0 && DECIDES.test(folded.slice(0, history))) return history;
  const said = own.find(({ raw }) => raw.includes("本决定")),
    first = said ? folded.slice(said.at).search(/\n\s*第一条/u) : -1;
  if (first >= 0) return said!.at + first;
  const others = new Set(namedDocuments(folded, folded).flatMap(({ name }) => (itself.includes(plainName(name)) ? [] : [plainName(name)])));
  return lineOf(folded, (one) => others.has(one.replace(/[(][^()]*[)]$/u, "")), true) ?? folded.length;
}
/** Where the first line stands that is of this kind; `opens`: with the beginning of a text behind it. */
function lineOf(folded: string, is: (line: string) => boolean, opens = false): number | null {
  const lines = folded.split("\n");
  let at = 0;
  for (const [n, line] of lines.entries()) {
    const text = plainName(line);
    if (n > 0 && text && is(text) && (!opens || lines.slice(n + 1, n + 9).some((next) => BEGINS_WITH.test(next)))) return at;
    at += line.length + 1;
  }
  return null;
}
/** A letter calls itself 本通知; “本办法” in one that issues no rules is another document, printed behind it and its date. */
const LETTER = /(?:通知|公告|通告|函|批复|意见|决定)\s*$/u,
  DATED_FIRST = /决定\s*$|废止|失效|清理/u,
  RULES = /本(?:实施|管理|暂行|试行|工作|技术|若干){0,3}(?:法|条例|规定|办法|细则|规则|标准|规范|制度|准则|规程)/u,
  ISSUES_RULES = /印发|发布|公布|下发|颁布|颁发|批准|制定|实施|征[求集].*意见/u;

/** “除第十条外，本办法自……”, “第十条的施行日期另行公布” */
const APART = /除[^,。;]{1,80}?(?:以外|之外|外)/u,
  /** “第五条的实施时间由……另行确定”, “第八条另行通知施行日期”, “小型矿山延至2027年7月1日执行” */
  ANOTHER_DAY = new RegExp(
    String.raw`(?:施行|实施|执行)的?(?:日期|时间|步骤)[^,。;]{0,20}另行|另行(?:通知|公布|发布|规定|确定)[^,。;]{0,8}(?:施行|实施|执行)|(?:延|推迟|顺延|延期)\s*(?:至|到)\s*${DATE}\s*(?:起)?\s*(?:施行|实施|执行)`,
    "u",
  ),
  /** “自2027年7月1日起，新建矿山应当……”, and not “《……标准》自……起实施”. */
  FROM_THEN = new RegExp(String.raw`(?<!》[^,。;\n]{0,20})(?<![至到前]\s*)(?:[自从于]\s*)?(${DATE})\s*(?:(?:零|0)\s*[时点]\s*)?(?:起|开始)`, "gu");
/**
 * A clause on a beginning: whose it is, the day or its words, and where the sentence goes on behind it. `old`: that of
 * another text printed with this one, which began years ago.
 */
type Begun = Clause & {
  of: "own" | "part" | "old";
  behind: number;
  date: string | null;
  stated: boolean;
  zh: string | null;
  by: string | null;
  until: string | null;
};
/**
 * `publicationDate` is the day the source gives, on its page: never earlier than the day the document was issued. What a
 * final document wants by some day are reports and applications; only one still in the making asks for comments.
 */
export function chineseLifecycle(input: { text: string; title?: string; publicationDate: string | null; draft?: boolean }): Lifecycle {
  const text = input.text.slice(0, 200_000),
    title = input.title ?? "",
    lines = text.split("\n").map(foldLine).join("\n"),
    itself = namesOf(title, text, lines),
    printed = speaksOfItself(lines, namedDocuments(text, lines), itself);
  const words = (from: number, to: number) => text.slice(from, to).replace(/\s+/g, " ").trim();
  /** The sentence a clause stands in, from the line's or the sentence's beginning, or from the colon behind which it is told. */
  const headOf = (at: number) =>
    printed
      .slice(0, at)
      .match(/[^。;:\n]*$/u)![0]
      .replace(new RegExp(String.raw`^\s*(?:第${NUMERAL}\s*条|[(]?${NUMERAL}[)、.])\s*`, "u"), "");
  const letter = LETTER.test(title) && !ISSUES_RULES.test(title) && itself.length <= ownNames(title).length;
  const all = [...printed.matchAll(BEGINS)].flatMap((m) => {
      const head = headOf(m.index),
        of = whose(head, letter);
      return of ? [{ m, of, at: m.index - head.length, raw: head }] : [];
    }),
    under = documentDate(printed);
  const end = ownEnds(printed, { title, itself, letter, signed: under, own: all.filter(({ of }) => of === "own") }),
    folded = printed.slice(0, end);
  let signature: ReadDate | null = under && under.to <= end ? { date: under.date, raw: words(under.from, under.to) } : null;
  let sanction: ReadDate | null = null;
  // Not that of a law which a notice carries out: “《……条例》已经……通过，为做好贯彻落实工作”.
  const passed = folded.slice(0, 1500).match(new RegExp(String.raw`(?:^|[。;\n])([^。;\n]*?)((?:经|已于|于)\s*(${DATE})[^。;)]{2,60}?通过)([^。;\n]*)`, "u"));
  if (passed && (/^\s*[(]|本/u.test(passed[1]!) || /现(?:予|将|批准|印发|公布|发布)|公布/u.test(passed[4]!))) {
    const [date] = writtenDates(passed[3]!),
      from = passed.index! + passed[0].indexOf(passed[2]!, passed[1]!.length);
    if (date) sanction = { date: date.date, raw: clip(words(from, from + passed[2]!.length)) };
  }
  if (!signature) {
    // “（2025年3月18日……部令第99号公布 ……自2025年5月1日起施行）” under the title of what is printed without its notice.
    const heading = folded.slice(0, folded.indexOf("。") + 1 || 1500).match(new RegExp(String.raw`[(]\s*(${DATE})[^()。]{0,60}${ISSUED}`, "u"));
    const [date] = heading ? writtenDates(heading[1]!) : [];
    if (heading && date) signature = { date: date.date, raw: clip(words(heading.index! + 1, heading.index! + heading[0].length)) };
  }

  const itsDay = signature?.date ?? input.publicationDate;
  const read = all.flatMap(({ m, of, at: from }): Begun[] => {
    if (m.index >= end) return [];
    const behind = m.index + m[0].length,
      to = behind + folded.slice(behind).search(/[。;\n]|$/u);
    const raw = clip(words(from, to), 300);
    const n = m[4] ? count(m[4]) : 0,
      unit = m[5] ?? "",
      on = m[1] ? (writtenDates(m[1])[0]?.date ?? null) : null;
    const next = m[3] !== undefined ? 1 : 0;
    const zh = m[1] ? null : clip(text.slice(m.index, behind).replace(/\s+/g, ""), 60);
    const clause: Begun = { raw, at: from, of, behind, date: null, stated: false, zh, by: null, until: m[6] ? (writtenDates(m[6])[0]?.date ?? null) : null };
    if (on && itsDay && on < addDays(itsDay, -730)) return [{ ...clause, zh: null, of: "old" }];
    if (of !== "own") return [{ ...clause, date: on }];
    // Its own issue, and not that of the rules which are still to come: “自实施细则公布之日起施行”.
    const issued = !m[1] && new RegExp(`^(?:${ITSELF})?${ISSUED}?$`, "u").test((m[2] ?? m[3] ?? "").trim());
    const day = on ?? (issued ? (signature?.date ?? null) : null),
      known = day ?? (issued ? input.publicationDate : null);
    if (/工作日/u.test(unit)) return [{ ...clause, by: known && addDays(known, Math.ceil((n * 7) / 5) + 21) }];
    const add = (date: string) =>
      !n ? addDays(date, next) : unit === "年" ? addMonths(date, n * 12) : unit === "个月" ? addMonths(date, n) : addDays(date, n);
    return [{ ...clause, date: day && add(day), stated: !!on && !n, by: known && add(known) }];
  });
  const own = read.filter(({ of }) => of === "own"),
    dates = new Set(own.flatMap((one) => (one.stated ? [one.date] : [])));
  const first = own.find((one) => one.stated) ?? own[0] ?? read[0];
  let vigencia: Lifecycle["vigencia"] = null,
    begins: Lifecycle["begins"] = null;
  if (first && (dates.size > 1 || first.of !== "own")) begins = { raw: first.raw, at: first.at, zh: null, by: null };
  else if (first?.date) {
    const how = first.stated ? null : `推算：原文只写“${first.zh ?? first.raw}”${first.zh && signature ? `，按成文那天（${spoken(signature.date)}）算` : ""}`;
    vigencia = { date: first.date, raw: first.raw, at: first.at, basis: how ? "counted" : "stated", how };
  } else if (first) begins = { raw: first.raw, at: first.at, zh: first.zh, by: first.by };
  // “……，报省人民政府批准后生效”
  const waits = vigencia && first && folded.slice(first.behind, first.behind + folded.slice(first.behind).search(/[。;\n]|$/u)).match(ONCE_APPROVED);
  if (waits) {
    begins = { raw: vigencia!.raw, at: vigencia!.at, zh: null, by: null };
    vigencia = null;
  }

  const itsOwn = first?.of === "own" && dates.size <= 1 ? first : null;
  const validity = termOfItself(folded, itsOwn, { begins: vigencia?.date ?? null, issued: itsDay }, (from, to) => clip(words(from, to), 300));
  if (validity?.since && !vigencia && !begins) vigencia = { raw: validity.raw, at: validity.at, date: validity.since, basis: "stated", how: null };
  const somehow = vigencia || begins ? null : folded.match(BEGINS_SOMEHOW);
  if (somehow) begins = { raw: clip(words(somehow.index!, somehow.index! + somehow[0].length), 300), at: somehow.index!, zh: null, by: null };
  const itsDays = own.map((one) => one.zh ?? one.date),
    apart =
      vigencia &&
      (APART.test(vigencia.raw) ||
        folded.split(/[。;\n]/u).some((sentence) => !sentence.includes("《") && ANOTHER_DAY.test(sentence)) ||
        // Of several rules printed with one notice, one may begin later.
        all.some(({ m, of }) => of === "own" && m.index >= end && !!m[1] && (writtenDates(m[1])[0]?.date ?? "") > vigencia!.date) ||
        read.some(({ of, zh, date }) => of === "part" && !itsDays.includes(zh ?? date)) ||
        [...folded.matchAll(FROM_THEN)].some(([, day]) => (writtenDates(day!)[0]?.date ?? "") > vigencia!.date));
  return {
    ...NOTHING_READ,
    sanction,
    signature,
    publication: input.publicationDate ? { date: input.publicationDate, raw: input.publicationDate } : null,
    vigencia,
    begins,
    apart: !!apart,
    validity: validity && { raw: validity.raw, at: validity.at, zh: validity.zh, until: validity.until, how: validity.how },
    comment: input.draft ? commentPeriod(text, folded, { title, issued: itsDay }) : null,
    targets: chineseTargets(text, folded, { title, made: itsDay, begins: vigencia?.date ?? null, signed: signature && under ? under.signed : "" }),
  };
}
