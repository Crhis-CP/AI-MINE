/** The names of documents in Chinese texts, and which of them are the document's own (TASK-1064). Pure. */
import { DOCUMENT_NOUN, foldLine } from "./zh-words.ts";

/** 《……》: where it stands, what stands inside it, and both with the number in brackets behind it. */
export type Named = { from: number; to: number; name: string; citation: string };
/** “（国土资发〔2010〕5号）”, “（HJ 192-2015）” */
const NUMBER_BEHIND = /^\s*[(](?:[^()]{2,60}(?:号|令)[^()]{0,20}|\s*[a-z]{1,4}\d{0,4}(?:\s*\/\s*[a-z]{1,2})?\s*\d[\d.]*\s*[-—–]\s*\d{2,4}\s*)[)]/u;
/** One that opens here; null where nothing closes it. */
function nameAt(text: string, folded: string, from: number): Named | null {
  let depth = 0;
  for (let at = from; at < text.length && at - from <= 160; at++) {
    if (text[at] === "《") depth++;
    else if (text[at] === "》" && --depth === 0) {
      const to = at + 1 + (folded.slice(at + 1, at + 100).match(NUMBER_BEHIND)?.[0].length ?? 0);
      return { from, to, name: text.slice(from, at + 1), citation: text.slice(from, to).replace(/\s+/gu, "") };
    }
  }
  return null;
}
export function namedDocuments(text: string, folded: string): Named[] {
  const out: Named[] = [];
  for (let from = text.indexOf("《"); from >= 0; ) {
    const named = nameAt(text, folded, from);
    if (named) out.push(named);
    from = text.indexOf("《", named?.to ?? from + 1);
  }
  return out;
}

export const plainName = (name: string) => name.replace(/[《》〈〉\s]/gu, "");
const ISSUES = "(?:印发|发布|公布|下发|颁布|颁发|批准)";
/** Behind 印发 or 征求 in the title stands what this very document issues, or puts up for comment: its beginning is told as this one's. */
const ISSUED_HERE = new RegExp(`(?:${ISSUES}|征[求集])[^《》]{0,12}(?=《)`, "u"),
  ISSUED_UNMARKED = new RegExp(String.raw`${ISSUES}([^《》]{4,80})的(?:通知|公告|通告|决定|函|令)\s*$`, "u");
/** The names of the document itself: its title, or what the title says it issues or puts up for comment. */
export function ownNames(title: string): string[] {
  const issued = title.search(ISSUED_HERE);
  if (issued >= 0) return namedDocuments(title.slice(issued), foldLine(title.slice(issued))).map(({ name }) => plainName(name));
  const unmarked = title.match(ISSUED_UNMARKED)?.[1];
  return [plainName(title), ...(unmarked ? [plainName(unmarked)] : [])];
}
/** The former version, of the same name: “原国土资源部2010年发布的《……》”. */
const FORMER = new RegExp(String.raw`(?:原|(?:${ISSUES}|修正|修订|施行|实施|制定)\s*的)\s*$`, "u"),
  ENDED = /^\s*(?:同时|即行)?\s*(?:废止|停止执行)/u;
/** Whether a name is the document's own here: one of `itself`, without the number of another. */
export const isItself = ({ from, to, name, citation }: Named, folded: string, itself: readonly string[]) =>
  itself.includes(plainName(name)) &&
  citation === name.replace(/\s+/gu, "") &&
  !FORMER.test(folded.slice(Math.max(0, from - 12), from)) &&
  !ENDED.test(folded.slice(to, to + 12));
/** “现将《……》印发给你们”, “现将修订后的《……》印发……”, “《……》已经……通过，现予公布” */
const ISSUED_IN_TEXT = [
  new RegExp(String.raw`(?:现将\s*(?:[^《。,\n]{0,12}的)?|制定了?|修订了?|批准)\s*《[^。\n]{2,300}?${ISSUES}`, "gu"),
  /(?:^|[。\n])\s*《[^。\n]{2,300}?(?:通过|批准|同意)[^。\n]{0,60}?现(?:予|将)?\s*(?:公布|发布|印发|颁布)/gu,
];
/** The same, with what its first sentences say it issues, and the short names given to all of these: 《办法》. */
export function namesOf(title: string, text: string, folded: string): string[] {
  const opening = folded.slice(0, 1500),
    out = ownNames(title);
  for (const pattern of ISSUED_IN_TEXT)
    for (const { 0: words, index } of opening.matchAll(pattern)) {
      const [first] = namedDocuments(text.slice(index, index + words.length), words);
      if (first) out.push(plainName(first.name));
    }
  for (const { name } of namedDocuments(text, folded)) {
    const short = plainName(name);
    if (short.length <= 4 && out.some((one) => one.endsWith(short))) out.push(short);
  }
  return [...new Set(out)];
}
/** “该办法” behind the name of what it issues is 本办法; every position stays. */
export function speaksOfItself(folded: string, named: readonly Named[], itself: readonly string[]): string {
  return folded.replace(new RegExp(String.raw`(?<=[。;\n]\s*)该(?=\s*${DOCUMENT_NOUN})`, "gu"), (that, at: number) => {
    const last = named.findLast(({ to }) => to <= at);
    return last && at - last.to < 400 && isItself(last, folded, itself) ? "本" : that;
  });
}
