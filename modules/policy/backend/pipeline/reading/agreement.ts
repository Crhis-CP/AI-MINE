/**
 * Two readings of one picture of a text held against each other (TASK-1062). Pure. A recognition writes a wrong digit
 * as confidently as a right one, so a file is read twice in two ways, and a number counts only where both have it.
 */
import { foldKeepingPositions } from "../../core/ar-lifecycle.ts";
import { isCaption } from "./captions.ts";
import { continues, joinText, type LayoutBlock } from "./layout.ts";
import { likeness } from "./likeness.ts";
import { mergeReadings, type ReadBlock } from "./merge.ts";
import { type RecognisedPage, type RecognisedWords, readRecognition } from "./recognised.ts";
import type { Vocabulary } from "./wording.ts";

export type JoinedReading = {
  blocks: ReadBlock[];
  /** Pages of which nothing is used, or whose picture has no words. */
  unread: { page: number; why: "cut_off" | "unreliable" | "picture" }[];
};

/** Below this the two readings do not speak of the same page. */
const LIKE = 0.5;
/** With fewer characters a page is a stamp or a caption, and two readings of it differ easily. */
const FEW = 24;
/** A picture this large without words is something a reader has to be told of; seals and logos are smaller. */
const LARGE_PICTURE = 0.25;
/** How many numbered clauses a text shows. */
const clauses = (text: string) => new Set(text.match(/第\s*[零〇一二三四五六七八九十百千\d]+\s*条/gu) ?? []).size;

type Side = { text: string; chars: number; whole: boolean; blocks: LayoutBlock[]; furniture: string[] };
const sideOf = (pages: readonly RecognisedWords[]): Side => ({
  text: pages.map((page) => page.text).join("\n"),
  chars: pages.reduce((sum, page) => sum + page.chars, 0),
  whole: pages.every((page) => page.whole),
  blocks: pages.flatMap((page) => page.blocks),
  furniture: pages.flatMap((page) => page.furniture),
});

/** The words that both readings of a file have, wherever. */
function vocabularyOf(...readings: (readonly RecognisedWords[] | null)[]): Vocabulary {
  const [one, other] = readings.map((pages) => new Set((pages ?? []).flatMap((page) => foldKeepingPositions(page.text, "NFKD").match(/\p{L}+/gu) ?? [])));
  return (word) => one!.has(word) && other!.has(word);
}

/** The better of two readings of the same words, completed and checked by the other one; why there is none when they disagree. */
function better(layout: Side | null, plain: Side | null, certain: boolean, known: Vocabulary): ReadBlock[] | "cut_off" | "unreliable" {
  const [a, b] = [layout?.whole ? layout : null, plain?.whole ? plain : null];
  if (!a && !b) return "cut_off";
  if (a && b && Math.min(a.chars, b.chars) >= FEW && likeness(a.text, b.text) < LIKE) return certain ? b.blocks : "unreliable";
  // The characters of a certain text are better than any reading of it, unless that shows more: numbers and boxes Word only draws.
  const first = a && (!b || (certain ? clauses(a.text) > clauses(b.text) || a.chars > 1.1 * b.chars : a.chars >= 0.9 * b.chars));
  return first ? mergeReadings(a, b, certain && b ? "other" : null, known) : mergeReadings(b!, a, certain ? "used" : null, known);
}

/**
 * One file from its two readings: `layout` knows headings, tables and what is a page header, `plain` is the same words
 * read once more. Without a second reading none of the numbers is confirmed. `certain`: the plain text was taken out of
 * the file itself, so its characters are what the file says.
 */
export function joinReadings(plain: readonly RecognisedPage[] | null, layout: readonly RecognisedPage[] | null, certain = false): JoinedReading {
  const laid = layout ? readRecognition(layout) : null,
    words = plain ? readRecognition(plain) : null,
    known = vocabularyOf(laid, words);
  const unread: JoinedReading["unread"] = (laid ?? []).filter((page) => page.picture >= LARGE_PICTURE).map(({ page }) => ({ page, why: "picture" }));
  // Text taken out of a file does not know its pages: then the two are compared as a whole.
  if (certain || (laid && words && laid.length !== words.length)) {
    const whole = better(laid && sideOf(laid), words && sideOf(words), certain, known);
    if (typeof whole === "string") return { blocks: [], unread: (laid ?? words ?? []).map(({ page }) => ({ page, why: whole })) };
    return { blocks: joinPages(whole), unread };
  }
  const blocks: ReadBlock[] = [];
  for (const { page } of laid ?? words ?? []) {
    const own = (pages: RecognisedWords[] | null) => pages?.filter((one) => one.page === page) ?? [];
    const read = better(laid && sideOf(own(laid)), words && sideOf(own(words)), false, known);
    if (typeof read === "string") unread.push({ page, why: read });
    else blocks.push(...read);
  }
  return { blocks: joinPages(blocks), unread: unread.sort((a, b) => a.page - b.page) };
}

/** Past a caption goes on only what is plainly the rest of a sentence: a heading above a picture has no full stop either. */
const isRest = (before: string, after: string) => /^\p{Ll}/u.test(after) || (/^\p{Script=Han}/u.test(after) && before.length >= 20);
/** After such a word comes the name of something: "los fijados en la | Tabla 1.", "conforme al | Esquema Tarifario". */
const NAMES_NEXT = /(?<!\p{L})(?:el|la|del|al|de|en|un[oa]?|seg[úu]n|v[eé]a?(?:se|r)|su|est[ea]|dich[oa]|presente|citad[oa]|mencionad[oa])$/iu;
/** A sentence cut by the end of a recognised page goes on at the top of the next one, past what stands between the two: a running head, a caption, another way to read it. */
export function joinPages(blocks: readonly ReadBlock[]): ReadBlock[] {
  const out: ReadBlock[] = [],
    captions = new Set(blocks.filter((block) => !block.html && isCaption(block.text))),
    isAside = (block: ReadBlock) => block.beside || block.again || captions.has(block);
  let page = 0;
  for (const [i, block] of blocks.entries()) {
    const open = captions.has(block) && out.findLast((one) => !isAside(one));
    if (open && NAMES_NEXT.test(open.text.trimEnd())) {
      // One of the two is the rest of the sentence: the text after it, or what looks like a caption itself.
      const after = blocks.slice(i + 1).find((one) => !isAside(one));
      if (!after || !continues(open.text, after.text) || !isRest(open.text, after.text)) captions.delete(block);
    }
    const aside = isAside(block),
      at = aside ? -1 : out.findLastIndex((one) => !isAside(one)),
      before = out[at];
    if (
      before &&
      block.page === page + 1 &&
      (before.recognised || block.recognised) &&
      !before.html &&
      !block.html &&
      continues(before.text, block.text) &&
      (isRest(before.text, block.text) || !out.slice(at + 1).some((one) => captions.has(one)))
    ) {
      const both = (field: "unsure" | "disputed") => {
        const all = [...new Set([...(before[field] ?? []), ...(block[field] ?? [])])];
        return all.length ? { [field]: all } : {};
      };
      out[at] = { page: before.page, text: joinText(before.text, block.text), recognised: true, ...both("unsure"), ...both("disputed") };
    } else out.push(block);
    if (!aside) page = block.page;
  }
  return out;
}
