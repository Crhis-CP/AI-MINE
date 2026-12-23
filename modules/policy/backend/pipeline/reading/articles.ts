/**
 * Where an article begins in the midst of a line (TASK-1062). Pure. A recognition can give a whole page as one
 * paragraph, and an article is found by the line it begins (core/provisions.ts). But a text also refers to articles,
 * its own and those of other laws: "en los términos del Art. 22 - inciso b) de la Ley N° 24.196". What begins one
 * stands behind the end of a sentence or below a title, a new sentence follows it, and its number goes on with the one
 * before it, or begins anew in an annex. Where that is not plain the line stays whole: an article that is not parted
 * from the one before it still says its number, but a reference that is taken for one has every article behind it
 * counted under the wrong one.
 */
import { beginsAnnex, headingOf } from "../../core/provisions.ts";
import type { LayoutBlock } from "./layout.ts";

const NUMERAL = String.raw`[零〇一二三四五六七八九十百千\d]+`,
  ARTICLE = String.raw`第\s*(?=${NUMERAL}\s*条)|(?<!\p{L})(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.)\s*(?=[\p{L}\d])`,
  CHAPTER = String.raw`(?:第\s*${NUMERAL}\s*[编章节]|(?:T[ÍIíi]TULO|CAP[ÍI]TULO|SECCI[ÓO]N|T[íi]tulo|Cap[íi]tulo|Secci[óo]n)\s+(?:[IVXLC]+|\d+|\p{Lu}{4,})(?!\p{L}))`,
  ANNEX = String.raw`(?:附\s*[件表]|(?:ANEXO|Anexo)(?!\p{L}))(?:\s*(?:${NUMERAL}|[IVXLC]+|[A-Z]|[ÚU]NICO|[ÚU]nico)(?![\p{L}\d]))?`,
  /** What stands before one that a text only names: "MODIFICACIONES AL CAPÍTULO I", "según el ANEXO II". */
  NAMING = `(?<!\\p{L})(?:${["a", "al", "de", "del", "el", "la", "en", "por", "con", "como", "según", "segun", "y", "e", "o"].flatMap((word) => [word, word.toUpperCase()]).join("|")})\\s+`,
  /** Where the title of an annex can begin, also behind a date or the names of those who sign, or that of a chapter. */
  TITLE = new RegExp(
    [
      String.raw`(?<!${NAMING}|[,;，；、]\s*|(?<!\p{L})\p{Ll}+\s*|\p{Ll}\s*(?=Anexo)|(?!日)\p{Script=Han}|[(（]\s*(?!${ANNEX}\s*[)）]))(?<annex>${ANNEX})`,
      String.raw`(?<=^|[\s.:。：！!？?"”’»)）\]》])(?<!${NAMING})${CHAPTER}`,
    ].join("|"),
    "gu",
  ),
  /** The words behind it: nothing in them ends a sentence but a full stop at the end, and no article is named. */
  TITLE_WORDS = /^(?:\s*[.:：]{1,2})?(?:[^.;:。；：，！!？?《》]|(?<=\d)\.(?=\d)|《[^《》]{2,80}》){0,200}(?:\.\s*)?$/u,
  NAMES_ARTICLE = new RegExp(ARTICLE, "u"),
  /** What a title begins behind, if nothing else says that it is one. */
  OPENING = /(?:^|[.:。：！!？?]["”’»)）\]]*)\s*$/u,
  ANNEX_LINE = new RegExp(String.raw`^\s*${ANNEX}(?:\s*[.:：、–—-]{1,2}|(?=\s|$))`, "u"),
  SENTENCE_END = /[.。！!？?]["”’»)）\]]*\s*$/u,
  /** "conf. Art. 19 - …": the full stop of an abbreviation. */
  ABBREVIATED = /(?<!\p{L})(?:conf|cfr?|v|ver|arts?|incs?|cit|op|p[áa]gs?|n[úu]m|nro|sgtes?|ss|concs?|cc|ap|dec|res|disp)\.\s*$/iu,
  /** A word that can be the last one of a sentence whose full stop was not read; "en el", "según" and "conforme" go on. */
  LAST_WORD = /(?<!\p{L})(?!(?:seg[úu]n|conforme)\s)(?:\p{L}{4,}|\d+|[ivxlc]+|\p{Script=Han}+)\s+$/iu,
  /** What goes on from the number of an article to what is said about it: "第八条的规定". */
  REFERS = new RegExp(String.raw`^(?:[的之、，。；：）》]|所[称列述指]|第\s*${NUMERAL}\s*[款项]|(?:[至及和或与]者?|以及)\s*第|(?:规定|要求|明确)的)`, "u"),
  /** "第八条明确了…" explains a law. An article can begin so as well, "第九条 要求听证的", but with a space. */
  EXPLAINS = /^(?:规定|明确|要求|细化|(?:修?改|调整)为|新增|删[去除]|(?!为了|除了)\p{Script=Han}{2,6}了(?!解))/u,
  NEW_SENTENCE = /^["“«(（《【¿¡]*\s*(?:[\p{Lu}\p{Script=Han}\d]|[a-z]{1,4}\))/u;
/** So many articles in a row can have been left out before one that still goes on with the last. */
const LEFT_OUT = 5;

type Place = { block: number; at: number };
/** `isPlain`: it begins a paragraph or stands behind the end of a sentence. */
type Title = Place & { isAnnex: boolean; isPlain: boolean };
/** What may be the beginning of an article. `isFull`: it is written as a beginning is, "ARTÍCULO 2°.-", "Art. 2° La" or "第二条 ". */
type Written = { number: number; rank: number; word: string; isFull: boolean };
type Head = Place &
  Written & {
    /**
     * What stands before it, in its line or in the one above; null for what no article can stand behind. `name`: Chinese
     * characters without a space, `mark`: a bracket that closes, "某某办法（试行） 第一条".
     */
    behind: "sentence" | "annex" | "colon" | "word" | "name" | "mark" | null;
    /** The titles right before it. */
    titles: readonly Title[];
    /** How many annexes have begun before it. */
    annexes: number;
  };
/** The titles at the end of a part of a paragraph, the outermost first: "ANEXO I REGLAMENTO CAPÍTULO I OBJETO". */
function titlesOf(text: string, { block, at }: Place): Title[] {
  const titles: Title[] = [];
  let end = text.length;
  for (const { 0: mark, index, groups } of [...text.matchAll(TITLE)].reverse()) {
    const words = text.slice(index + mark.length, end);
    if (!TITLE_WORDS.test(words) || NAMES_ARTICLE.test(words)) break;
    titles.unshift({ block, at: at + index, isAnnex: groups!.annex !== undefined, isPlain: OPENING.test(text.slice(0, index)) });
    end = index;
  }
  // "…de la Resolución N° 12 ANEXO III. ANEXO I REGLAMENTO": what stands before a plain title belongs to the sentence.
  const plain = titles.findIndex(({ isPlain }) => isPlain),
    annex = titles.findLastIndex(({ isAnnex }) => isAnnex),
    first = plain < 0 || (annex >= 0 && annex < plain) ? annex : plain;
  return first < 0 ? [] : titles.slice(first);
}
function behindWhat(before: string, titles: readonly Title[]): Head["behind"] {
  if (titles.length) return titles.some(({ isAnnex }) => isAnnex) ? "annex" : "sentence";
  if (SENTENCE_END.test(before)) return ABBREVIATED.test(before) ? null : "sentence";
  if (/[:：]\s*$/u.test(before)) return "colon";
  if (/[)）\]》]\s*$/u.test(before)) return "mark";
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
/** How the article is written that a text begins with; null when what follows shows that it is only named there. */
function writtenAs(text: string, isInSentence: boolean): Written | null {
  const heading = headingOf(text);
  if (!heading) return null;
  const { number, rank, rest } = heading,
    written = text.slice(0, text.length - rest.length);
  if (REFERS.test(rest) || (EXPLAINS.test(rest) && !/\s$/u.test(written)) || (isInSentence && rest && !NEW_SENTENCE.test(rest))) return null;
  return {
    number,
    rank,
    word: /^(?:第|\p{L}+)/u.exec(written)![0].normalize("NFD").replace(/\p{M}/gu, ""),
    isFull: !rest || (written.startsWith("第") ? /\s$/u : /[.:\-–—)°º]\s*$/u).test(written),
  };
}
function headsOf(blocks: readonly LayoutBlock[]): { heads: Head[]; annexes: Place[] } {
  const heads: Head[] = [],
    annexes: Place[] = [];
  // What stands before the next article: the end of the paragraph above, or the words in its own; and the annexes since the last one.
  let before = "",
    titles: Title[] = [],
    seen: Title[] = [];
  const see = (found: readonly Title[]) =>
    seen.push(...found.filter(({ block, at, isAnnex }) => isAnnex && !seen.some((one) => one.block === block && one.at === at)));
  for (const [block, { html, text }] of blocks.entries()) {
    if (html) continue;
    const isQuoted = quotesOf(text);
    if (ANNEX_LINE.test(text)) see([{ block, at: 0, isAnnex: true, isPlain: true }]);
    // A title names no article: none begins before the last one that is named.
    let from = 0;
    for (const { index } of text.matchAll(new RegExp(ARTICLE, "gu"))) {
      const at = text.slice(0, index).trim() ? index : 0,
        written = at && isQuoted(at) ? null : writtenAs(text.slice(index), at > 0);
      if (written) {
        if (at) {
          before = text.slice(from, at);
          titles = titlesOf(before, { block, at: from });
          see(titles);
        }
        // Behind a name "ANEXO I" can also end a sentence whose full stop is missing, unless the articles count anew below it.
        const isAnew = written.number <= (heads.at(-1)?.number ?? 0),
          isTitle = ({ isAnnex, isPlain }: Title) => !isAnnex || isPlain || isAnew,
          own = titles.filter(isTitle);
        annexes.push(...seen.filter(isTitle));
        seen = [];
        heads.push({ block, at, ...written, behind: behindWhat(before, own), titles: own, annexes: annexes.length });
      }
      from = index;
    }
    before = text;
    titles = titlesOf(text, { block, at: 0 });
    see(titles);
  }
  return { heads, annexes };
}

const isAfter = (one: Head, two: Head) => one.number > two.number || (one.number === two.number && one.rank > two.rank);
/** Whether an article can begin at a place in a line when `last` is the one before it and `next` the one after it. */
function goesOn(head: Head, last: Head | undefined, next: Head | undefined): boolean {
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
/** Whether the articles of an annex begin at a place in a line: with the first one, or with another one if that was not read. */
function beginsAnew(head: Head, next: Head | undefined): boolean {
  const ahead = next ? next.number - head.number : Number.POSITIVE_INFINITY;
  if (head.behind === null) return false;
  if (head.number > 1) return head.number <= LEFT_OUT && head.isFull && ahead === 1;
  return head.isFull || ahead <= LEFT_OUT || !(head.behind === "name" || head.behind === "colon");
}

/**
 * The paragraphs of a text with every article at the beginning of one, and so the titles above it. `astray` are those
 * that begin with a number the text does not plainly go on to: it was misread, or is that of an article of another law.
 */
export function byArticles(blocks: readonly LayoutBlock[]): LayoutBlock[] {
  const { heads, annexes } = headsOf(blocks),
    parts = blocks.map((): { at: number; astray?: true }[] => [{ at: 0 }]);
  const part = (block: number, at: number, astray?: true): void => {
    const own = parts[block]!;
    if (!blocks[block]!.text.slice(0, at).trim() || own.some((one) => one.at === at)) return;
    own.push({ at, ...(astray ? { astray } : {}) });
    own.sort((one, two) => one.at - two.at);
  };
  /** Parts a paragraph before the title of an annex, and behind its number where it would not be known as one with the number of its first article. */
  const partAnnex = ({ block, at }: Place, first: number): void => {
    part(block, at);
    const line = blocks[block]!.text.slice(at, parts[block]!.find((one) => one.at > at)?.at),
      word = ANNEX_LINE.exec(line);
    if (word && !beginsAnnex(line, first) && line.slice(word[0].length).trim()) part(block, at + word[0].length);
  };
  let last: Head | undefined;
  for (const [n, head] of heads.entries()) {
    // In an annex the numbers can begin anew.
    const isAnnexed = last !== undefined && head.annexes > last.annexes && !isAfter(head, last),
      before = isAnnexed ? undefined : last,
      // The articles behind this place, as far as they are plain, and the one the text goes on with.
      behind = heads.slice(n + 1).filter((one) => one.annexes === head.annexes && (!one.at || one.behind === "sentence")),
      ahead = behind.find((one) => one.number === 1 || !before || isAfter(one, before)),
      next = ahead?.number === 1 ? undefined : ahead,
      steps = head.number - (before?.number ?? 0),
      // The numbers come back to one before this. The same one once more is the right one when this skips some, or stands in a sentence.
      isLeft = next !== undefined && !isAfter(next, head) && (isAfter(head, next) || steps > 1 || (head.at > 0 && !next.at && next.behind !== "colon")),
      // A second law counts from 1 again: then the next one does not go on from the last before it.
      isAnew = head.number === 1 && behind[0] !== undefined && behind[0].number <= 3 && !(before && isAfter(behind[0], before)),
      // Nothing is known against the first number of a text: what was read can be a part of it.
      isPlain = isAnew || !before || steps <= 1 || (next !== undefined && (steps <= LEFT_OUT || next.number - head.number <= LEFT_OUT)),
      begins = !isLeft && (head.at ? (isAnnexed ? beginsAnew(head, next) : goesOn(head, before, next)) : isAnew || !before || isAfter(head, before));
    if (!head.at && (!begins || !isPlain)) parts[head.block]![0]!.astray = true;
    if (!begins) continue;
    last = head;
    for (const title of head.titles) part(title.block, title.at);
    if (head.at) part(head.block, head.at, isPlain ? undefined : true);
    if (isAnnexed) partAnnex(annexes[head.annexes - 1]!, head.number);
  }
  return blocks.flatMap((block, k) =>
    parts[k]!.map(({ at, astray }, n, all) => ({
      ...block,
      ...(all.length > 1 ? { text: block.text.slice(at, all[n + 1]?.at).trim() } : {}),
      ...(astray ? { astray } : {}),
    })),
  );
}
