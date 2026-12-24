/**
 * Which documents a text names, whether two citations mean one of them, and which of its parts stand beside its name
 * (TASK-1064). Pure. “Ley 24.196” and “Ley N° 24196” are one law; 《矿产资源法》 and 《矿产资源法实施细则》 are two, however
 * much of the name they share.
 */
import { citationKey, citationLabel, instrumentsIn } from "./ar-instruments.ts";
import { holdsParts, partsBeside } from "./document-parts.ts";
import { namedDocuments, ownNames } from "./zh-names.ts";
import { isDocument } from "./zh-targets.ts";
import { foldLine } from "./zh-words.ts";

const HAN = /\p{Script=Han}/u;
/** Letters and digits alone, whatever their width, case and accents, and however “N°” is typed. */
const bare = (text: string) =>
  text
    .replace(/[ºª°]/gu, "")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();

/** `by`: whose series it is; `of`: 令 and 公告 are numbered apart, and by the year only where they say so. */
type ChineseNumber = { by: string; of: string; key: string };
const BY = String.raw`(?<by>[\p{Script=Han}a-z]{0,30})\s*`,
  /** 国土资发〔2010〕5号 */
  OF_A_YEAR = new RegExp(String.raw`${BY}[〔[(【〈]\s*(?<year>\d{4})\s*年?\s*[〕\])】〉]\s*第?\s*(?<number>\d+)\s*号`, "giu"),
  /** 国务院令第839号, 公告2026年第12号, 2026年第12号公告 */
  ORDER = new RegExp(String.raw`${BY}(?<of>令|公告)\s*[(]?\s*(?:(?<year>\d{4})\s*年)?\s*第?\s*(?<number>\d+)\s*号`, "giu"),
  ORDER_BEHIND = /(?:(?<year>\d{4})\s*年)?\s*第\s*(?<number>\d+)\s*号\s*(?<of>令|公告)/giu,
  /** What a sentence has before the series. */
  LEADS_IN = /^.*(?:根据|按照|依据|依照|执行|遵照|参照|违反|废止|修改|印发|发布|公布|文件|以及|见|的|和|及|与|或|对|将|由|经|以|即)/u;
function chineseNumbers(text: string): (ChineseNumber & { from: number; to: number; written: string })[] {
  const folded = foldLine(text);
  return [OF_A_YEAR, ORDER, ORDER_BEHIND].flatMap((pattern) =>
    [...folded.matchAll(pattern)].map((match) => {
      const { by = "", of = "", year = "", number } = match.groups!,
        series = by.replace(LEADS_IN, ""),
        [from, to] = [match.index + by.length - series.length, match.index + match[0].length];
      const written = text.slice(from, to).replace(/\s+/gu, "");
      return { by: series.replace(/^中华人民共和国/u, ""), of, key: `${year}/${Number(number)}`, from, to, written };
    }),
  );
}
/** 部令 is 自然资源部令; but 矿安〔2022〕4号 is none of 矿安综〔2022〕4号. */
const abbreviates = (short: string, long: string) => {
  let at = 0;
  for (const sign of long) if (sign === short[at]) at++;
  return at === short.length;
};
const sameNumber = (a: ChineseNumber, b: ChineseNumber) =>
  a.of === b.of && a.key === b.key && (a.by === b.by || !a.by || !b.by || (a.of !== "" && (abbreviates(a.by, b.by) || abbreviates(b.by, a.by))));

/** “关于印发《……》的通知” without marks of its own is the notice, and not the rules that it issues. */
const UNMARKED = /^[^《》]*关于.*《.+》[^《》]*?(?:通知|决定|公告|通告|意见|批复|函|令)/su,
  /** “（2024年修订）”: whichever year, it is the law of that name. */
  EDITION = /[(]\s*\d{4}\s*年?\s*(?:修订|修正|修改|版)(?:版|本)?\s*[)]\s*$/u;
/** A Chinese document as a citation gives it: its name without the marks and without the state in front, and its number. */
export function chineseCitation(citation: string): { name: string | null; number: ChineseNumber | null } {
  const text = citation.normalize("NFKC"),
    whole = text.match(UNMARKED)?.[0],
    inside = whole ?? text.match(/《(.+)》/su)?.[1];
  const outside = whole !== undefined ? text.slice(whole.length) : inside === undefined ? text.replace(EDITION, "") : text.slice(text.lastIndexOf("》") + 1);
  const [number] = chineseNumbers(outside);
  const rest = inside ?? (number ? `${outside.slice(0, number.from)}${outside.slice(number.to)}` : outside);
  const name = bare(rest).replace(/^中华人民共和国/u, "");
  return { name: name.length > 1 && HAN.test(name) ? name : null, number: number ?? null };
}
/** 《某省人民政府关于……的决定》 is cited as 《关于……的决定》; no other part of a name stands for all of it, and what passes it on is another one. */
const sameName = (a: string, b: string) => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short === long || (short.startsWith("关于") && long.endsWith(short) && !/转发|批转|关于/u.test(long.slice(0, -short.length)));
};

/** Whether two citations name one document. One without its year is the one that has it. */
export function sameDocument(a: string, b: string): boolean {
  const [one, other] = [citationKey(a), citationKey(b)];
  if (one && other) {
    // Decrees of necessity and urgency are numbered with the other decrees.
    const series = ({ kind }: { kind: string }) => (kind === "dnu" ? "decreto" : kind);
    return series(one) === series(other) && one.number === other.number && (one.year === other.year || !one.year || !other.year);
  }
  if (one || other) return false;
  if (!HAN.test(a) && !HAN.test(b)) return bare(a) !== "" && bare(a) === bare(b);
  const [x, y] = [chineseCitation(a), chineseCitation(b)];
  if (x.number && y.number) return sameNumber(x.number, y.number);
  return !!x.name && !!y.name && sameName(x.name, y.name);
}

export type Mention = { citation: string; from: number; to: number };
/** Codes and constitutions go by their names; a word more or less that is no name does no harm here. */
const BY_NAME =
  /\b(?:C[óo]digo|C[ÓO]DIGO|Constituci[óo]n|CONSTITUCI[ÓO]N|Estatuto|ESTATUTO|Reglamento|REGLAMENTO)\b(?:\s+(?:(?:del?|DEL?|la|LA|los|LOS|las|LAS|y|Y|e|E)\s+)*\p{Lu}[\p{L}]+)*/gu;
/** Every place where a text names a document, in its order. */
export function mentionsIn(text: string): Mention[] {
  if (!HAN.test(text)) {
    const numbered = instrumentsIn(text).map(({ cited, from, to }) => ({ citation: citationLabel(cited), from, to }));
    const named = [...text.matchAll(BY_NAME)].map(({ 0: words, index }) => ({ citation: words, from: index, to: index + words.length }));
    return [...numbered, ...named].sort((a, b) => a.from - b.from);
  }
  const named = namedDocuments(text, foldLine(text)).filter(isDocument);
  const numbered = chineseNumbers(text).filter(({ from, to }) => !named.some((one) => from < one.to && to > one.from));
  return [...named, ...numbered.map(({ written, from, to }) => ({ citation: written, from, to }))]
    .map(({ citation, from, to }) => ({ citation, from, to }))
    .sort((a, b) => a.from - b.from);
}
/**
 * What to look a document up by, out of a citation, its title or its number: the digits of its number, or its name from
 * “关于” on. Two citations of one document (`sameDocument`) have one of these in common; the reverse is still to be checked.
 */
export function lookupKeys(text: string): string[] {
  const key = citationKey(text);
  if (key) return [key.number];
  if (!HAN.test(text)) return [bare(text)];
  const { name, number } = chineseCitation(text);
  return [...(number ? [number.key] : []), ...(name ? [name.slice(Math.max(0, name.indexOf("关于")))] : [])];
}
/** Whether a citation is of the very document that has this title and this number; a title may name others besides. */
export function citesItself(citation: string, title: string, number: string | null): boolean {
  if (number && sameDocument(citation, number)) return true;
  if (HAN.test(title)) {
    const { name, number: theirs } = chineseCitation(citation);
    return !!name && !theirs && [title, ...ownNames(title)].some((own) => sameName(bare(own).replace(/^中华人民共和国/u, ""), name));
  }
  const [first] = instrumentsIn(title);
  return first ? first.from === 0 && sameDocument(citation, citationLabel(first.cited)) : sameDocument(citation, title);
}
/** Whether these words name the document of the citation: by its number or by its whole name, not by a longer name it is part of. */
export function names(quoted: string, citation: string): boolean {
  // A line of a Chinese text may end anywhere, in the middle of a name too.
  const text = quoted.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, ""),
    mentions = mentionsIn(text);
  if (mentions.some((one) => sameDocument(one.citation, citation))) return true;
  const key = citationKey(citation),
    words = bare(text);
  if (key) {
    if (key.number.length > 9) return false;
    // “las Resoluciones Nros. 5 y 7 de 2020”: the number is there, and is nobody else's.
    const number = new RegExp(String.raw`(?<![\d.])${key.number.replace(/\B(?=(\d{3})+$)/gu, String.raw`\.?`)}(?!\d|\.\d)`, "u");
    return number.test(text) && (!key.year || text.includes(key.year)) && !mentions.some((one) => citationKey(one.citation)?.number === key.number);
  }
  if (!HAN.test(citation)) return bare(citation).length > 4 && words.includes(bare(citation));
  const { name, number } = chineseCitation(citation);
  // And so may a quote begin: “安〔2022〕4号”.
  if (number && chineseNumbers(text).some(({ from, by, ...one }) => from === 0 && number.by.endsWith(by) && sameNumber({ ...one, by: number.by }, number)))
    return true;
  return !!name && words.includes(name) && !mentions.some((one) => chineseCitation(one.citation).name?.includes(name));
}

const HEADING =
    /^\s*(?:art(?:[íi]culo|\.)\s*\d+\s*[°º]?\s*[.)]*\s*[-–—:]*|第[〇零一二两三四五六七八九十百\d]+条|[一二三四五六七八九十]{1,3}\s*、|[(（][一二三四五六七八九十]{1,3}[)）]|\d{1,2}\s*[.、])/gimu,
  QUOTED = /[“"][^”"]{0,4000}[”"]/gu;
/**
 * Whether “第9条” is said of this document in a provision: right beside its name; or, in one that changes the only document
 * its title names, anywhere behind the provision's own number but beside the names of others.
 */
export function clauseNamed(clause: string, citation: string, text: string, title: string): boolean {
  const mentions = mentionsIn(text),
    chinese = HAN.test(text),
    beside = ({ from, to }: Mention) => partsBeside(text.slice(Math.max(0, from - 200), from), text.slice(to, to + 200), chinese),
    here = mentions.filter((one) => sameDocument(one.citation, citation));
  if (here.length) return here.some((one) => holdsParts(beside(one), clause));
  const [subject, ...more] = mentionsIn(title).filter((one, at, all) => all.findIndex((other) => sameDocument(other.citation, one.citation)) === at);
  if (!subject || more.length || !sameDocument(subject.citation, citation)) return false;
  let rest = text;
  for (const one of mentions) rest = `${rest.slice(0, one.from)}${" ".repeat(one.to - one.from)}${rest.slice(one.to).replace(beside(one) || "\0", " ")}`;
  return holdsParts(rest.replace(QUOTED, " ").replace(HEADING, " "), clause);
}
