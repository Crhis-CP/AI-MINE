/**
 * Which other documents a Chinese one ends and which it changes (TASK-1064), by the sentences and lists that say so
 * (zh-commands.ts) or by its title. Pure. One is told as ended only where every word is understood; what may leave some of
 * it in force makes it “范围见原文”. What another body did, what waits for a text still to come, and what stands between
 * quotation marks is none of this one's doing.
 */
import { AS_WRITTEN, type CitedTarget, clip, SOME_ARTICLES } from "./lifecycle.ts";
import { addDays, writtenDates } from "./written-dates.ts";
import { ANY, type Item, NUMBER, reading, WHOSE } from "./zh-commands.ts";
import { isItself, type Named, namesOf, plainName } from "./zh-names.ts";
import { NAME, wordsOf } from "./zh-sentences.ts";
import { ACT, DOCUMENT_NOUN, foldLine } from "./zh-words.ts";

/** 《采矿许可证》 is no document that anyone amends or repeals, and 《办法》 alone does not say which one is meant. */
const A_DOCUMENT = new RegExp(`[^《》]${DOCUMENT_NOUN}(?:[(][^()]{1,20}[)])*》$`, "u");
export const isDocument = ({ name }: Pick<Named, "name">) => A_DOCUMENT.test(foldLine(name).replace(/\s+/gu, ""));

/** The list that a decision on many documents has in its annex: “国务院决定废止的行政法规”. */
const LISTED_AS = new RegExp(
    `^(?:附件(?:${NUMBER})?[.:、]?|${NUMBER}[.、])?(?<who>[^,:${ANY}]{0,40}?)(?:决定|宣布|予以|明令)*(?:废止|失效|停止执行)(?:(?:和|或|或者|、)(?:废止|失效))?的[^,:${ANY}]{0,24}(?:文件|规章|法规|规定|条例|办法|标准|目录|清单|名单|一览表)$`,
    "u",
  ),
  ENDS_MANY = /废止|失效|停止执行|清理/u,
  /** A name without its marks, in such a list only. */
  UNMARKED = new RegExp(`^${NUMBER}[、.](?<name>[^,:;${ANY}()]{3,80}?${DOCUMENT_NOUN}(?:[(](?:试行|暂行)[)])?)(?<number>[(][^()]{2,60}号[)])?(?:[(].*)?$`, "u");

/** What is said behind the end of the old document or of a part of it: that it goes on. */
const KEPT = new RegExp(
  `(?:${NAME}|第${NUMBER}[编章节条款项]|附件|(?:原|该|上述|前述|其)(?!他|余))(?:(?!取得|核发|颁发|签订|批准|受理|办理)[^,:;。]){0,20}?(?:继续|仍|保留|除外|不变|有效|执行[至到]|延[续长])|但[^。]{0,60}(?:除外|继续|仍|保留|有效)`,
  "u",
);
/** One that another document's beginning in the sentence before may have ended: “同时”, “自施行之日起”. */
const WITH_THAT = new RegExp(`同时|相应|随之|${ACT}(?:之)?(?:日|后|时)`, "u"),
  ANOTHER_BEGINS = new RegExp(`${NAME}[^,。;]{0,12}(?:自|从|于|已|将)[^,。;]{0,30}(?:${ACT}|公布|印发|发布)`, "u");
/** Whether a sentence changes something, so that not to understand it is to miss a part. */
const CHANGES_SOMETHING = /修改为|改为|增加|删去|删除/u,
  /** Of another part than the one just told: “，附件表格一并删除”, and not “改为第五十条，修改为：……”. */
  CHANGES_MORE = new RegExp(`增加|删去|删除|(?:第${NUMBER}[编章节条款项目]|附[件表录])[^,]{0,40}改为`, "u");

/** “国务院第78次常务会议”, “某省第十四届人民代表大会常务委员会第二十次会议”: the body without its sitting. */
const bodyOf = (words: string) =>
  foldLine(words).replace(new RegExp(String.raw`第${NUMBER}[届次]|(?:常务|全体|部务|厅务|局务|委务|部长|办公)?会议|中华人民共和国|[\s、,]`, "gu"), "");
/** Who issues it, by its title and by the line above its date: each of several bodies, and all of them in one. */
function issuersOf(title: string, signed: string): string[] {
  const inTitle = foldLine(title).match(/^([^《]{2,60}?)(?:关于|转发|印发|公布|发布|令)/u)?.[1] ?? "",
    under = foldLine(signed).replace(/\s*(?:总理|主席|部长|主任|局长|省长|市长|署长|厅长|行长|委员长|[(]?代章).*$/u, "");
  return [inTitle, under].flatMap((bodies) => [bodies, ...bodies.split(/[\s、,]+/u)].map(bodyOf)).filter(Boolean);
}
/** “经研究”, “我部”, nobody at all: this document's own deciding. */
const ITSELF_DECIDES = /^(?:现|特|兹)?(?:经[^,]*(?:研究|同意|批准|审议|通过|清理|讨论)后?)?(?:[本我][^,]{0,12})?$/u;

type Told = CitedTarget & { named: Pick<Named, "name" | "citation"> };
const numbered = (citation: string) => !citation.endsWith("》"),
  sameNumber = (a: string, b: string) => a === b || !numbered(a) || !numbered(b);
/**
 * What it ends or changes, by the sentences that say so. `made`: the day it bears; `begins`: the one on which it begins, if
 * the words name one; `signed`: the line above its date.
 */
export function chineseTargets(
  text: string,
  folded: string,
  { title, made, begins = null, signed = "" }: { title: string; made: string | null; begins?: string | null; signed?: string },
): CitedTarget[] {
  const out: Told[] = [],
    itself = namesOf(title, text, folded),
    issuers = issuersOf(title, signed);
  const read = wordsOf(text, folded, (named) => isItself(named, folded, itself)),
    decides = (who: string) => ITSELF_DECIDES.test(who) || issuers.includes(bodyOf(who.replace(/^经[^,]*(?:研究|同意|批准)后?/u, "")));
  const wordsAt = (from: number, to: number) => text.slice(read.at[from] ?? text.length, read.at[to] ?? text.length).replace(/\s+/gu, " ");

  const tell = (relation: CitedTarget["relation"], { named, parts }: Item, from: number, to: number, head = ""): Told | null => {
    if (!isDocument(named)) return null;
    const same = out.find(
      (one) => one.relation === relation && plainName(one.named.name) === plainName(named.name) && sameNumber(one.named.citation, named.citation),
    );
    if (same) {
      const all = [...new Set([...(same.clauses ?? []), ...(parts ?? [])])];
      same.clauses = (same.clauses && parts) || all.includes(AS_WRITTEN) ? all : null;
      return same;
    }
    const sentence = `${head}${wordsAt(from, to).trim()}`,
      quote =
        sentence.length <= 200
          ? sentence
          : clip(
              `${head}${text
                .slice(Math.max(read.at[from]!, named.from - 20), named.from + 180)
                .replace(/\s+/gu, " ")
                .trim()}`,
            );
    // Its former version has the same name.
    const former = !numbered(named.citation) && itself.includes(plainName(named.name)) ? "原" : "";
    out.push({ relation, citation: `${former}${named.citation}`, clauses: parts, at: named.from, quote, named });
    return out.at(-1)!;
  };

  const [subject, ...others] = titleTargets(title);
  let before = "",
    /** The document whose parts the sentences behind change, and whether its numbered items do. */
    about: Told | null = null,
    inItems = false,
    /** The words behind which a list of ended documents stands. */
    listed: string | null = null;
  for (const { 0: words, index: start } of read.words.matchAll(/[^。;\n]+/gu)) {
    const end = start + words.length,
      sentence = () => reading(read, start, end, decides);
    const previous = before;
    before = words;
    if (listed !== null) {
      const items = sentence().item(),
        unmarked = items ? null : words.match(UNMARKED)?.groups;
      for (const item of items ?? []) tell("repeals", item, start, end, listed);
      if (unmarked) {
        const from = start + words.indexOf(unmarked.name!),
          to = from + unmarked.name!.length,
          [name, number] = [wordsAt(from, to), wordsAt(to, to + (unmarked.number?.length ?? 0))].map((one) => one.replace(/\s/gu, ""));
        const named = { from: read.at[from]!, to: read.at[from]!, name: `《${name}》`, citation: `《${name}》${number}` };
        tell("repeals", { named, parts: null }, start, end, listed);
      }
      if (items || unmarked) continue;
      listed = null;
    }
    const heading = ENDS_MANY.test(title) ? words.match(LISTED_AS) : null;
    if (heading && decides(heading.groups!.who!)) {
      listed = `${wordsAt(start, end)} … `;
      continue;
    }
    const found = /[\uE000下以]/u.test(words) ? sentence().command() : null;
    if (!found) {
      // “二、……” without a name is another matter, unless the changes are told in numbered items.
      if (about && !inItems && /^[一二三四五六七八九十]{1,3}、/u.test(words)) about = null;
      const inIt = words.includes(NAME) ? null : sentence().implied(about?.clauses?.at(-1));
      if (inIt && !about && subject?.relation === "updates" && !subject.clauses && !others.length) {
        about = tell(
          "updates",
          { named: { from: read.at[start]!, to: read.at[start]!, name: subject.citation, citation: subject.citation }, parts: [] },
          start,
          end,
        );
        inItems = true;
      }
      if (about && !words.includes(NAME) && (inIt || CHANGES_SOMETHING.test(words)))
        about.clauses = [...new Set([...(about.clauses ?? []), ...(inIt ?? [SOME_ARTICLES])])];
      continue;
    }
    const { relation, items, when, at, led, goesOn } = found;
    if (relation === "repeals" && goesOn) {
      const rest = at < end ? reading(read, at, end, decides).item() : [];
      listed = `${wordsAt(start, at).trim()} … `;
      for (const item of rest ?? []) tell("repeals", item, start, end);
      continue;
    }
    if (relation === "updates") {
      for (const item of items) about = tell("updates", item, start, end);
      // More of it is changed, in words that were not understood.
      if (about && !goesOn && CHANGES_MORE.test(words.slice(at - start))) about.clauses = [...new Set([...(about.clauses ?? []), SOME_ARTICLES])];
      inItems = goesOn;
      continue;
    }
    // Another document begins in the sentence before, and with it the old one ends; or it ended long ago.
    if (!led && WITH_THAT.test(words.slice(0, at - start)) && ANOTHER_BEGINS.test(previous)) continue;
    const [day] = writtenDates(when);
    if (day && made && day.date < addDays(made, -400)) continue;
    // On another day than this one begins, or not all of it, by what is said behind.
    const paragraph = read.words.indexOf("\n", at),
      theirs = items.map(({ named }) => plainName(named.name)),
      behind = read.words
        .slice(at, Math.min(paragraph < 0 ? read.words.length : paragraph, end + 200))
        .replace(new RegExp(`${NAME}[^,;。]*`, "gu"), (one, offset: number) => (theirs.includes(plainName(read.names.get(at + offset)!.name)) ? one : ""));
    const later = !!day && day.date !== begins && !(made && day.date <= made),
      whole = !later && !KEPT.test(behind);
    for (const item of items) tell("repeals", whole ? item : { ...item, parts: item.parts ?? [AS_WRITTEN] }, start, end);
  }
  return out.map(({ named: _, clauses, ...one }) => ({ ...one, clauses: one.relation === "updates" && !clauses?.length ? [SOME_ARTICLES] : clauses }));
}

const VERBS = "(?:(?:修改|修订|修正|废止|停止执行|宣布失效)(?:、|和|及|或|并)?)+",
  /** “关于修改……”, and nothing between the two: “关于做好废止……后续工作的通知” is another matter. */
  IN_FRONT = new RegExp(`(?:^|关于|决定)(?<verbs>${VERBS})${WHOSE}$`, "u"),
  BETWEEN = new RegExp(`^(?:、|,|以及|和|及|与|并|同时)*(?<verbs>${VERBS})?${WHOSE}$`, "u"),
  NO_MORE = new RegExp(`^(?:等.{0,14})?(?:的(?:决定|通知|公告|通告|令)|[(${NAME}]|、|以及|和|及|与|并|$)`, "u");
/** The same of a title: “关于修改《……》第八条和废止《……》的决定”. Two verbs for one name do not say which is meant. */
export function titleTargets(title: string): Pick<CitedTarget, "relation" | "citation" | "clauses">[] {
  const line = title.replace(/\s+/gu, " "),
    read = wordsOf(line, foldLine(line), () => false),
    out: Pick<CitedTarget, "relation" | "citation" | "clauses">[] = [];
  let at = 0,
    verbs = "";
  for (const [place, { name }] of read.names) {
    const found = read.words.slice(at, place).match(at ? BETWEEN : IN_FRONT);
    if (!found) break;
    verbs = found.groups!.verbs ?? verbs;
    const { parts, at: to } = reading(read, place + 1, read.words.length, () => false).meant();
    if (!NO_MORE.test(read.words.slice(to))) break;
    at = to;
    const ends = /废止|停止|失效/u.test(verbs);
    if (ends !== /修/u.test(verbs)) out.push({ relation: ends ? "repeals" : "updates", citation: name, clauses: parts });
  }
  return out;
}
