// The full text of a document the library holds (TASK-1071): in which languages it can be read here, where its articles
// and chapters begin, where a quotation stands in it, and what the official page changed since an earlier copy. Pure
// functions, so tests can hold them to real texts; text.server.ts reads the first page, text.tsx the rest.
import type { schemas } from "@amp/contracts/http/public";
import type { z } from "zod";
import type { Locale } from "../i18n/locale.ts";

type Document = z.infer<typeof schemas.Policy>;
type ReadingPage = z.infer<typeof schemas.PolicyReadingPage>;
type Comparison = z.infer<typeof schemas.PolicyComparison>;
export type TextBlock = ReadingPage["blocks"][number];
export type DiffSpan = NonNullable<Comparison["provisions"][number]["diff"]>[number];

/** One language of the text: the original, an official translation or ours. */
export interface TextLanguage {
  id: string;
  version: string;
  revision: string;
  language: string;
  kind: "original" | "official_translation" | "ai_translation";
  body: string | null;
}
export interface TextPage {
  blocks: TextBlock[];
  total: number;
  next: string | null;
  excerpt: boolean;
}
/** A copy of the official text, known by the day it was first shown here. */
export interface Copy {
  revision: string;
  day: string | null;
}
export interface ChangedProvision {
  kind: "added" | "modified" | "removed";
  label: string;
  /** The number it had before, where that differs or where nothing took its place. */
  was: string | null;
  spans: DiffSpan[];
}
export interface TextChanges {
  policy: string;
  language: string;
  from: Copy;
  to: Copy;
  /** The copies that can stand in for `from`, newest first. */
  others: Copy[];
  counts: { added: number; modified: number; removed: number };
  provisions: ChangedProvision[];
}
/** What the page opens with; the browser reads on from there. */
export interface LawText {
  policy: string;
  /** The first is the one shown, unless the address asked for another. */
  languages: TextLanguage[];
  shown: string;
  first: TextPage | null;
  /** The day of the earlier copy the address asked for; null: the text as it stands. */
  older: string | null;
  /** The address asked for a copy that is no longer public. */
  gone: boolean;
  changes: TextChanges | null;
  /** The address asked what changed. */
  compare: boolean;
}

const isLanguage = (code: string, base: string) => code.split("-")[0]!.toLowerCase() === base;

/** The languages the text can be read in here, the interface's own first, then the original. */
export function languagesOf({ expressions }: Pick<Document, "expressions">, locale: Locale): TextLanguage[] {
  const rank = (one: TextLanguage) => (isLanguage(one.language, locale === "en" ? "en" : "zh") ? 0 : one.kind === "original" ? 1 : 2);
  return expressions
    .filter(({ reading_state }) => reading_state === "complete" || reading_state === "partial")
    .map(({ id, policy_version_id, document_revision_id, language, kind, issuing_body }) => ({
      id,
      version: policy_version_id,
      revision: document_revision_id,
      language,
      kind,
      body: issuing_body,
    }))
    .sort((a, b) => rank(a) - rank(b));
}

/** The translation of this language's text, or the text it was translated from: the same blocks in both. */
export const counterpart = (one: TextLanguage, languages: readonly TextLanguage[]): TextLanguage | undefined =>
  languages.find((other) => other.id !== one.id && other.version === one.version && (other.kind === "original") !== (one.kind === "original"));

export const pageOf = ({ blocks, total_blocks, next_cursor, resource_completeness }: ReadingPage): TextPage => ({
  blocks,
  total: total_blocks,
  next: next_cursor,
  excerpt: resource_completeness === "excerpt",
});

const NUMBER = "[零〇一二两三四五六七八九十百千0-9０-９]+";
const ARTICLES = [
  new RegExp(`^第[\\s\\u3000]*${NUMBER}[\\s\\u3000]*条(?:之${NUMBER})?(?![的规款项中至、，。；：及和或所前后第])`, "u"),
  /^(?:Art[íi]culo|ART[ÍI]CULO|Art\.|ART\.)\s*(?:N(?:[°º]|ro\.?)\s*)?\d+\s*(?:[°º]|\.[°º])?(?:\s*-?(?:bis|ter|quater|quinquies|sexies|septies|octies|novies|decies)\b)?/iu,
  /^(?:Article|ARTICLE|Section|SECTION|Sec\.|Pasal|PASAL|§)\s*\d+[A-Z]?(?![\d.]\d)\b/u,
];
/** The article number a paragraph opens with, exactly as written ("第三条", "ARTÍCULO 3°"); null for the others. */
export function articleOf(text: string): string | null {
  for (const pattern of ARTICLES) {
    const found = pattern.exec(text);
    if (found) return found[0].trimEnd();
  }
  return null;
}

/** The article number of a marked-up paragraph in bold, as in one without markup; the sources mark some themselves. */
export function markArticle(html: string): string {
  const opening = /^(?:\s|<(?:p|div|li|section|span)>)*/.exec(html)![0];
  const article = articleOf(html.slice(opening.length));
  return article ? `${opening}<b>${article}</b>${html.slice(opening.length + article.length)}` : html;
}

const HEADINGS =
  /^(?:第[\s\u3000]*[零〇一二两三四五六七八九十百0-9]+[\s\u3000]*[编章节]|附[件录表则](?:[\s\u3000]*[一二三四五六七八九十0-9]+)?(?=$|[\s\u3000：:])|(?:t[íi]tulo|cap[íi]tulo|secci[óo]n|libro|anexo|ap[ée]ndice|chapter|part|annex|schedule|bab|bagian)\b)/iu;
const HEADING_LENGTH = 80;
/** A chapter, a title or an annex: many official pages set these as plain paragraphs. */
export const isHeading = ({ kind, text }: Pick<TextBlock, "kind" | "text">): boolean =>
  kind === "heading" || (kind === "paragraph" && text.trim().length <= HEADING_LENGTH && HEADINGS.test(text.trim()));

/** The chapters of what is loaded, with the title where it stands in a paragraph of its own. */
export function contentsOf(rows: readonly TextBlock[]): Array<{ id: string; title: string }> {
  return rows.flatMap((row, i) => {
    if (!isHeading(row)) return [];
    const title = row.text.trim().replace(/\s+/g, " "),
      next = rows[i + 1];
    // "CAPÍTULO I" alone, and what it is about on the next line.
    const named = next && title.length <= 16 && !isHeading(next) && !articleOf(next.text.trim()) && next.text.trim().length <= 60;
    return [{ id: row.block_id, title: named ? `${title} ${next.text.trim()}` : title }];
  });
}

/** Text without what two copies of the same words may differ in: spacing, quotation marks, dashes and case. */
const fold = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[\s"'“”‘’«»\-–—]+/gu, "")
    .toLowerCase();
const OPENING = 48;
/** What a quotation leaves out: "… ", "...", "……". */
const LEFT_OUT = /\s*(?:…+|\.{3,})\s*/u;
/** The runs of a quotation that stand in the text word for word. */
export const runsOf = (quote: string): string[] => quote.split(LEFT_OUT).filter((run) => run.trim());

/** Where words stand in a text that differs from them only in what `fold` drops: from which character to which. */
export function findWords(text: string, words: string): readonly [start: number, end: number] | null {
  const at: number[] = [];
  let folded = "";
  for (let i = 0; i < text.length; i++)
    for (const letter of fold(text[i]!)) {
      folded += letter;
      at.push(i);
    }
  const sought = Array.from(words, fold).join(""),
    start = sought ? folded.indexOf(sought) : -1;
  return start < 0 ? null : [at[start]!, at[start + sought.length - 1]! + 1];
}
const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
/** "二十一" and "21" are the same number. */
function numeral(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  let sum = 0,
    digit = 0;
  for (const letter of text) {
    if (letter in UNITS) {
      sum += (digit || 1) * UNITS[letter]!;
      digit = 0;
    } else digit = DIGITS[letter] ?? 0;
  }
  return sum + digit;
}
const numberIn = (label: string | null) => {
  const found = label && /[零〇一二两三四五六七八九十百千]+|\d+/u.exec(label.normalize("NFKC"));
  return found ? numeral(found[0]) : null;
};

/**
 * The block a quotation stands in: the one that holds its opening words, or else the only one with its article number.
 * An annex starts its articles at 1 again, so a number found twice says nothing.
 */
export function locate(rows: readonly TextBlock[], { quote, clause }: { quote: string | null; clause: string | null }): string | null {
  const openings = quote ? runsOf(quote).map((run) => fold(run).slice(0, OPENING)) : [];
  // A few letters stand everywhere: a short run counts only where the quotation is no longer than that.
  for (const opening of openings.filter(({ length }) => length >= 12 || openings.length === 1)) {
    const holds = rows.find((row) => fold(row.text).includes(opening));
    if (holds) return holds.block_id;
  }
  const number = clause && /^第[^附]*条/u.test(clause) ? numberIn(clause) : null;
  if (number === null) return null;
  const same = rows.filter((row) => numberIn(articleOf(row.text.trim())) === number);
  return same.length === 1 ? same[0]!.block_id : null;
}

/** The number of the article a row belongs to: its own, or that of the last article begun before it. */
export function articleAt(rows: readonly TextBlock[], at: number): number | null {
  const begun = rows.slice(0, at + 1).findLast(({ text }) => articleOf(text.trim()));
  return begun ? numberIn(articleOf(begun.text.trim())) : null;
}
/** The row an article begins with. */
export const rowOf = (rows: readonly TextBlock[], article: number): number => rows.findIndex(({ text }) => numberIn(articleOf(text.trim())) === article);
export const articleOfChange = ({ label }: ChangedProvision): number | null => numberIn(label);

const copyOf = ({ document_revision_id, first_public_at }: Comparison["from"]): Copy => ({
  revision: document_revision_id,
  day: first_public_at.beijing_date ?? first_public_at.local_date,
});

/** A comparison without the provisions that stayed the same: they are in the text itself. */
export function changesOf({ policy_id, language, from, to, candidates, counts, provisions }: Comparison): TextChanges {
  const body = ({ heading, text }: { heading: string | null; text: string }) => (heading ? `${heading}\n${text}` : text);
  return {
    policy: policy_id,
    language,
    from: copyOf(from),
    to: copyOf(to),
    others: candidates.map(copyOf).filter(({ revision }) => revision !== to.document_revision_id),
    counts: { added: counts.added, modified: counts.modified, removed: counts.removed },
    provisions: provisions.flatMap((one): ChangedProvision[] => {
      if (one.change === "added" && one.to) return [{ kind: "added", label: one.to.label, was: null, spans: [{ op: "insert", text: body(one.to) }] }];
      if (one.change === "removed" && one.from)
        return [{ kind: "removed", label: one.from.label, was: one.from.label, spans: [{ op: "delete", text: body(one.from) }] }];
      if (one.change !== "modified" || !one.to || !one.diff) return [];
      return [{ kind: "modified", label: one.to.label, was: one.renumbered && one.from ? one.from.label : null, spans: one.diff }];
    }),
  };
}

const KEPT = 60;
/** The words around each change, for a long provision that changed in a few places; null when all of it is short enough. */
export function aroundChanges(spans: readonly DiffSpan[]): DiffSpan[] | null {
  let cut = false;
  const around = spans.map((span, i): DiffSpan => {
    const first = i === 0,
      last = i === spans.length - 1;
    if (span.op !== "equal" || span.text.length <= KEPT * (first || last ? 1.5 : 3)) return span;
    cut = true;
    // Not in the middle of a word; Chinese has no spaces to look for.
    const head = first ? "" : span.text.slice(0, KEPT).replace(/\s\S{0,24}$/u, " "),
      tail = last ? "" : span.text.slice(-KEPT).replace(/^\S{0,24}\s/u, " ");
    return { op: "equal", text: `${head}…${tail}` };
  });
  return cut ? around : null;
}
