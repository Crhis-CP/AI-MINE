/**
 * Whether the rules of a document stand in an annex (TASK-1064). Pure. A notice that issues a measure, a call for
 * comments on a draft, a resolution that approves a regulation "que como Anexo forma parte", a law whose rates are in the
 * table behind it: the text itself says next to nothing of what is ruled, so nothing is interpreted before that annex was
 * read in full (BR-POL-12). Any other annex that is not there is named to the reader, and the interpretation goes on
 * without it.
 */
import { type Annex, type AnnexBlock, type LinkedFile, notFound, placeAnnexes, spokenAnnexes } from "./annexes.ts";

export type AnnexedRules = {
  /** The files in which they stand, or may stand where none says what it is. */
  files: ReadonlySet<LinkedFile>;
  /** The annexes with rules that were not read, by the names a reader finds in the text. */
  unread: { name: string }[];
};

const letters = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
/** What is filled in or only explains, by the end of its name: "征求意见反馈表", "某某函（样式）", "修订说明". */
const ZH_NO_RULES = /(?:反馈表|意见表|申[请报]表|申[请报]书|申请函|登记表|信息表|统计表|样式|样表|式样|样本|模板|范本|格式|回执|说明|解读|图解|问答)[)》]*$/u;
/** A title that says that something else is issued, published or up for comment. */
const ZH_ISSUING_TITLE = /印发|发布|公布|转发|下发|公示|征求|征集|废止/u;
/** The same in the opening sentences: "现将《某某办法》印发给你们", "我局起草了《某某办法（征求意见稿）》". */
const ZH_ISSUING = /(?:现|兹)[^。;]{0,80}(?:印发|发布|公布|转发|下发|公告|征求|公示)|(?:起草|制定|修订|编制|修改)(?:形成)?了|公开征求/u;
const ZH_FIRST_RULE = /^(?:第[一二三四五六七八九十百零\d]+[条章]|[一二三四五六七八九十]+\s*、|\([一二三四五六七八九十]+\))/u;
const ZH_ARTICLE = /^第[一二三四五六七八九十百零\d]+条/u;
/** Up to so many letters a notice says little more than what it issues and where to write to. */
const ZH_SHORT = 1500;

const withoutEnding = (words: string) =>
  words
    .normalize("NFKC")
    .trim()
    .replace(/\.[a-z]{2,4}$/iu, "");
/** The name of an annex or a file, "附件1：《某某办法（征求意见稿）》.docx", without its number and what a bracket adds. */
const nameOf = (words: string) =>
  withoutEnding(words)
    .replace(/^(?:附\s*件\s*)?[\d一二三四五六七八九十]{0,3}\s*[.、:]?\s*/u, "")
    .replace(/[《》]/gu, "")
    .replace(/\([^()]*\)$/u, "")
    .trim();

/** Tells whether what goes by this name is what a Chinese document issues or puts up for comment. */
function issuedBy(title: string, body: readonly AnnexBlock[], names: readonly string[]): (words: string) => boolean {
  const lines = body.map((block) => block.text.normalize("NFKC").trim());
  // The measure itself is printed below the notice.
  if (lines.filter((line) => ZH_ARTICLE.test(line)).length > 1) return () => false;
  const first = lines.findIndex((line) => ZH_FIRST_RULE.test(line)),
    opening = lines.slice(0, first < 0 ? 6 : first).flatMap((line) => line.split(/[。;]/u)),
    issues = ZH_ISSUING_TITLE.test(title),
    said = [...(issues ? [title] : []), ...opening.filter((sentence) => ZH_ISSUING.test(sentence))].map(letters);
  const rules = (words: string) => !ZH_NO_RULES.test(nameOf(words)) && !ZH_NO_RULES.test(withoutEnding(words)),
    named = (words: string) => {
      const name = letters(nameOf(words));
      return name.length > 3 && rules(words) && said.some((sentence) => sentence.includes(name));
    };
  if (!issues || names.some(named) || lines.reduce((sum, line) => sum + letters(line).length, 0) > ZH_SHORT) return named;
  // "关于公开征求《某某标准》意见的通知" with "附件：标准文本": no name says it, but there is nothing else it could be.
  return rules;
}

/** `files` are the document's files and the links that led to nothing; `taken` are those that were read in full. `also`: what was read in its pictures. */
export function annexedRules(
  title: string,
  body: readonly AnnexBlock[],
  language: string,
  files: readonly LinkedFile[],
  also: readonly string[] = [],
): AnnexedRules {
  const spoken = spokenAnnexes(body, language),
    { wanted, is, gone, left, spare, unsure, linked, held } = placeAnnexes(spoken, body, language, files),
    names = [...wanted.flatMap((annex) => annex.title ?? []), ...files.map((file) => file.words)],
    issued = /^zh/iu.test(language) ? issuedBy(title, body, names) : () => false,
    rules = (annex: Annex) => !!annex.enacted || issued(annex.title ?? annex.name);
  const holding = new Set<LinkedFile>(),
    unread: { name: string }[] = [...gone, ...(unsure || left.length > spare.length ? left : []), ...notFound(spoken, held, files, also)].filter(rules);
  for (const [file, annex] of is) if (rules(annex)) holding.add(file);
  for (const file of spare) if (left.some(rules) || issued(file.words)) holding.add(file);
  for (const link of linked) {
    if (!issued(link.file.words)) continue;
    holding.add(link.file);
    unread.push(link);
  }
  return { files: holding, unread };
}
