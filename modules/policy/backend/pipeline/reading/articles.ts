/**
 * Where an article begins in the midst of a line (TASK-1062). Pure. A recognition can give a whole page as one
 * paragraph, and an article is found by the line it begins (core/provisions.ts). But a text also refers to articles,
 * its own and those of other laws: "en los términos del Art. 22 - inciso b) de la Ley N° 24.196". What begins one
 * stands behind the end of a sentence or below a title, a new sentence follows it, and its number goes on with the one
 * before it. Where that is not plain the line stays whole: an article that is not parted from the one before it still
 * says its number, but a reference that is taken for one has every article behind it counted under the wrong one.
 */
import { headingOf } from "../../core/provisions.ts";
import type { LayoutBlock } from "./layout.ts";

const NUMERAL = String.raw`[零〇一二三四五六七八九十百千\d]+`,
  ARTICLE = String.raw`第\s*(?=${NUMERAL}\s*条)|(?<!\p{L})(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.)\s*(?=[\p{L}\d])`,
  /** The title of a chapter or of an annex at the end of a text: nothing in it ends a sentence, and no article is named. */
  TITLE = new RegExp(
    String.raw`(?:^|(?<=[.:。：！!？?]["”’»)）\]]*\s*))(?:第\s*${NUMERAL}\s*[编章节]|(?:T[ÍIíi]TULO|CAP[ÍI]TULO|SECCI[ÓO]N|T[íi]tulo|Cap[íi]tulo|Secci[óo]n)\s+(?:[IVXLC]+|\d+|\p{Lu}{4,})(?!\p{L})|(?<annex>附件|附表|(?:ANEXO|Anexo)(?!\p{L})))(?:(?!${ARTICLE})[^.;:。；：，！!？?《]|(?<=\d)\.(?=\d)){0,200}$`,
    "u",
  ),
  SENTENCE_END = /[.。！!？?]["”’»)）\]]*\s*$/u,
  /** "conf. Art. 19 - …": the full stop of an abbreviation. */
  ABBREVIATED = /(?<!\p{L})(?:conf|cfr?|v|ver|arts?|incs?|cit|op|p[áa]gs?|n[úu]m|nro|sgtes?|ss|concs?|cc|ap|dec|res|disp)\.\s*$/iu,
  /** A word that can be the last one of a sentence whose full stop was not read; "en el", "según" and "conforme" go on. */
  LAST_WORD = /(?<!\p{L})(?!(?:seg[úu]n|conforme)\s)(?:\p{L}{4,}|\d+|\p{Script=Han}+)\s+$/iu,
  /** What goes on from the number of an article to what is said about it: "第八条明确了…" explains a law. */
  REFERS = new RegExp(
    String.raw`^(?:[的之、，。；：）》]|所[称列述指]|第\s*${NUMERAL}\s*[款项]|(?:[至及和或与]者?|以及)\s*第|规定|明确|要求|细化|(?:修?改|调整)为|新增|删[去除]|(?!为了|除了)\p{Script=Han}{2,6}了(?!解))`,
    "u",
  ),
  NEW_SENTENCE = /^["“«(（《【¿¡]*\s*(?:[\p{Lu}\p{Script=Han}\d]|[a-z]{1,4}\))/u;
/** So many articles in a row can have been left out before one that still goes on with the last. */
const LEFT_OUT = 5;

/** What may be the beginning of an article. `isFull`: it is written as a beginning is, "ARTÍCULO 2°.-", "Art. 2° La" or "第二条 ". */
type Head = {
  block: number;
  at: number;
  number: number;
  rank: number;
  word: string;
  isFull: boolean;
  /** What stands before it in its line; null for what no article can stand behind. `name`: Chinese characters without a space. */
  behind: "sentence" | "annex" | "colon" | "word" | "name" | null;
};
function behindWhat(before: string): Head["behind"] {
  const title = TITLE.exec(before);
  if (title) return title.groups!.annex ? "annex" : "sentence";
  if (SENTENCE_END.test(before)) return ABBREVIATED.test(before) ? null : "sentence";
  if (/[:：]\s*$/u.test(before)) return "colon";
  return LAST_WORD.test(before) ? "word" : /\p{Script=Han}$/u.test(before) ? "name" : null;
}
const OPENS = /[“«]|(?<![^\s:：(（])"(?=\S)/gu,
  CLOSES = /[”»]|(?<=[^\s:：(（])"/gu;
/** Whether a place of a text stands between quotation marks: what does is the text of another law. One mark can have been left out or misread. */
function quotesOf(text: string): (at: number) => boolean {
  const [opens, closes] = [OPENS, CLOSES].map((mark) => [...text.matchAll(mark)].map(({ index }) => index)) as [number[], number[]];
  return (at) => {
    const before = (marks: number[]) => marks.filter((mark) => mark < at),
      next = (marks: number[]) => marks.find((mark) => mark >= at) ?? Number.POSITIVE_INFINITY,
      [opened, closed] = [before(opens), before(closes)];
    return (opened.length > closed.length || (opened.at(-1) ?? -1) > (closed.at(-1) ?? -1)) && next(closes) < next(opens);
  };
}
function headsIn(text: string, block: number): Head[] {
  const isQuoted = quotesOf(text);
  return [...text.matchAll(new RegExp(ARTICLE, "gu"))].flatMap(({ index }) => {
    const heading = headingOf(text.slice(index)),
      before = text.slice(0, index);
    if (!heading || REFERS.test(heading.rest)) return [];
    const { number, rank, rest } = heading,
      at = before.trim() ? index : 0,
      written = text.slice(index, text.length - rest.length);
    if (at && ((rest && !NEW_SENTENCE.test(rest)) || isQuoted(at))) return [];
    return [
      {
        block,
        at,
        number,
        rank,
        word: /^(?:第|\p{L}+)/u.exec(written)![0].normalize("NFD").replace(/\p{M}/gu, ""),
        isFull: !rest || (written.startsWith("第") ? /\s$/u : /[.:\-–—)°º]\s*$/u).test(written),
        behind: behindWhat(before),
      },
    ];
  });
}

const isAfter = (one: Head, two: Head) => one.number > two.number || (one.number === two.number && one.rank > two.rank);
/** Whether an article can begin at a place in a line when `last` is the one before it and `next` the one after it. */
function goesOn(head: Head, last: Head | undefined, next: Head | undefined): boolean {
  if (head.behind === "annex" && head.number === 1) return head.isFull;
  if (last && !isAfter(head, last)) return false;
  const steps = head.number - (last?.number ?? 0),
    ahead = next ? next.number - head.number : Number.POSITIVE_INFINITY,
    // "ARTÍCULO 1°.-" is followed by "Art. 2°.-" in many laws; between two that begin otherwise it names an article of another law.
    isAlike = !last || last.number === 1 || last.word === head.word || next?.word === head.word;
  if (!isAlike) return false;
  if (head.behind === "sentence" || head.behind === "annex" || (head.behind === "colon" && !last))
    return steps <= 1 || (last !== undefined && steps <= LEFT_OUT && (head.isFull || ahead === 1)) || (head.isFull && ahead <= LEFT_OUT);
  // The full stop before it can be missing, and right before the first one stands the name of the law.
  return steps <= 1 && ((head.behind === "word" && head.isFull) || (head.behind !== null && !last && ahead <= LEFT_OUT));
}

/**
 * The paragraphs of a text with every article at the beginning of one, and so the title above it. `astray` are those
 * that begin with a number the text does not plainly go on to: it was misread, or is that of an article of another law.
 */
export function byArticles(blocks: readonly LayoutBlock[]): LayoutBlock[] {
  const heads = blocks.flatMap((block, k) => (block.html ? [] : headsIn(block.text, k))),
    parts = blocks.map((): { at: number; astray?: true }[] => [{ at: 0 }]);
  let last: Head | undefined;
  for (const [n, head] of heads.entries()) {
    // The articles behind this place, as far as they are plain, and the one the text goes on with.
    const behind = heads.slice(n + 1).filter((one) => !one.at || one.behind === "sentence"),
      ahead = behind.find((one) => one.number === 1 || !last || isAfter(one, last)),
      next = ahead?.number === 1 ? undefined : ahead,
      steps = head.number - (last?.number ?? 0),
      // The numbers come back to one before this. The same one once more is the right one when this skips some, or stands in a sentence.
      isLeft = next !== undefined && !isAfter(next, head) && (isAfter(head, next) || steps > 1 || (head.at > 0 && !next.at)),
      // An annex or a second law counts from 1 again: then the next one does not go on from the last before it.
      isAnew = head.number === 1 && behind[0] !== undefined && behind[0].number <= 3 && !(last && isAfter(behind[0], last)),
      // Nothing is known against the first number of a text: what was read can be a part of it.
      isPlain = isAnew || !last || steps <= 1 || (next !== undefined && (steps <= LEFT_OUT || next.number - head.number <= LEFT_OUT)),
      begins = !isLeft && (head.at ? goesOn(head, last, next) : isAnew || !last || isAfter(head, last)),
      own = parts[head.block]!;
    if (begins) last = head;
    if (!head.at) {
      if (!begins || !isPlain) own[0]!.astray = true;
      continue;
    }
    if (!begins) continue;
    const { at } = own.at(-1)!,
      title = TITLE.exec(blocks[head.block]!.text.slice(at, head.at));
    if (title?.index) own.push({ at: at + title.index });
    own.push({ at: head.at, ...(isPlain ? {} : { astray: true }) });
  }
  return blocks.flatMap((block, k) =>
    parts[k]!.map(({ at, astray }, n, all) => ({
      ...block,
      ...(all.length > 1 ? { text: block.text.slice(at, all[n + 1]?.at).trim() } : {}),
      ...(astray ? { astray } : {}),
    })),
  );
}
