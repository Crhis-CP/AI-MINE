/**
 * The better reading of a text as the other one completes it (TASK-1062). Pure. Its lines are never written over: what
 * only the other reading has goes between its words, or in beside its blocks. merge.ts says what goes where.
 */
import { sideBySide } from "./align.ts";
import { isPageNumber } from "./edges.ts";
import { joinText, type LayoutBlock } from "./layout.ts";
import { headsClause, LEFT_OUT, type Sign, signsOf, standsBefore, statedBy, weightOf } from "./signs.ts";
import type { Stretch, Vocabulary } from "./wording.ts";

/**
 * A block that may come from a picture of the text; `unsure` are its numbers the other reading does not have there.
 * `again`: it is another way to read words before it. Only one of the two is what the file says, so both are `disputed`.
 */
export type ReadBlock = LayoutBlock & { recognised?: true; unsure?: string[]; disputed?: string[]; again?: true };
/** `furniture`: page headers and footers, which are not part of the text but may stand in the other reading's. */
export type Reading = { blocks: readonly LayoutBlock[]; furniture: readonly string[] };
/** Which of the two readings has the characters of the file itself, not of its picture, if one has. */
export type Certain = "used" | "other" | null;
/** Words for a place in a paragraph, in the stead of what stands there. */
type Edit = { from: number; to: number; text: string; unsure: string[] };

const flagged = (block: LayoutBlock, recognised: boolean, unsure: readonly string[], disputed: readonly string[]): ReadBlock => ({
  ...block,
  ...(recognised ? { recognised: true } : {}),
  ...(unsure.length ? { unsure: [...new Set(unsure)] } : {}),
  ...(disputed.length ? { disputed: [...new Set(disputed)] } : {}),
});

const SENTENCE_END = /[;；。！？!?…]|\.(?=["”’»)\]]*\s+["“«(¿¡]?\p{Lu})/gu;
/** The sentences of a line; a row of a table is one. */
export function sentencesOf(signs: readonly Sign[], line: Stretch, block: LayoutBlock): Stretch[] {
  if (block.html || block.text.includes("\t")) return [line];
  const out: Stretch[] = [];
  let from = line.from;
  for (const match of block.text.matchAll(SENTENCE_END)) {
    let to = from;
    while (to < line.to && signs[to]!.from < match.index) to++;
    // "4." is no sentence, it is the clause's.
    if (to === from || (to === from + 1 && headsClause(signs[from]))) continue;
    out.push({ from, to });
    from = to;
  }
  return from < line.to ? [...out, { from, to: line.to }] : out;
}

export type Sheet = ReturnType<typeof sheetOf>;
export function sheetOf(used: Reading, other: readonly LayoutBlock[], certain: Certain, vocabulary: Vocabulary) {
  const own = signsOf([...used.blocks, ...used.furniture.map((text) => ({ text }))]),
    theirs = signsOf(other),
    headers = own.findIndex((sign) => !used.blocks[sign.block]),
    { inB: there, inA: here, around: nearby, alike } = sideBySide(own, theirs, headers < 0 ? own.length : headers, vocabulary, certain === null);
  /** Whether both readings have it there: a sign of the used one, a sign of the other one. */
  const confirmed = (i: number) => theirs[there[i]!]?.is === own[i]!.is,
    known = (j: number) => own[here[j]!]?.is === theirs[j]!.is;
  const edits = used.blocks.map((): Edit[] => []),
    disputed = used.blocks.map((): string[] => []),
    behind = new Map<number, ReadBlock[]>();

  /** Signs of the used reading that stand for words which the other one has in another order. */
  const taken = new Uint8Array(own.length);
  /** Whether a line, a sentence or a cell of the used reading begins at a sign. */
  const begins = (i: number): boolean => {
    const [before, sign] = [own[i - 1], own[i]];
    if (!before || !sign || before.line !== sign.line || confirmed(i - 1) || confirmed(i)) return true;
    return /[.:;。：；\t]/u.test((used.blocks[sign.block]?.text ?? "").slice(before.to, sign.from));
  };
  /** Whether the used reading has these words of the other one as well, only in another order; a line only as a line of its own. */
  const elsewhere = ({ from, to }: Stretch, wholeLine: boolean): boolean => {
    const piece = theirs.slice(from, to);
    if (!wholeLine && weightOf(piece) < LEFT_OUT) return false;
    for (const place of nearby(from))
      for (let i = place.from; i + piece.length <= place.to; i++) {
        if (!piece.every((sign, n) => own[i + n]!.is === sign.is && !confirmed(i + n) && !taken[i + n])) continue;
        if (wholeLine && !(begins(i) && begins(i + piece.length))) continue;
        taken.fill(1, i, i + piece.length);
        return true;
      }
    return false;
  };

  /** Before each sign of the other reading the last one that the used reading has in a block of its text. */
  const lastKnown = new Int32Array(theirs.length + 1).fill(-1);
  for (let j = 0; j < theirs.length; j++) lastKnown[j + 1] = known(j) && used.blocks[own[here[j]!]!.block] ? j : lastKnown[j]!;
  /** Behind which block of the used reading words of the other one stand, what only the used one has there, and what both have next. */
  const around = ({ from, to }: Stretch) => {
    const near = lastKnown[from]!,
      beside = near < 0 ? -1 : own[here[near]!]!.block,
      start = near < 0 ? 0 : here[near]! + 1;
    let end = start;
    while (end < own.length && used.blocks[own[end]!.block] && !confirmed(end)) end++;
    /** Whether the same block goes on behind them. */
    const within = to < theirs.length && known(to) && own[here[to]!]!.block === beside;
    return { beside, within, parts: [...Map.groupBy(own.slice(start, end), (sign) => sign.block)], next: own[end] };
  };

  const wholeBlock = ({ from, to }: Stretch) => theirs[from - 1]?.block !== theirs[from]!.block && theirs[to]?.block !== theirs[from]!.block;
  /** A letter alone is a speck; a lone number at the edge of a page is the page's, in the midst of it a cell of a table. */
  const isSpeck = (piece: Stretch): boolean => {
    const { block, number } = theirs[piece.from]!,
      { page, text } = other[block]!;
    if (wholeBlock(piece) && [other[block - 1], other[block + 1]].some((beside) => beside?.page !== page)) return isPageNumber(text);
    return weightOf(theirs.slice(piece.from, piece.to)) < 2 && !number;
  };
  /** Words of one line of the other reading as they are written there, with the punctuation that belongs to them. */
  const textOf = ({ from, to }: Stretch): string => {
    const [first, final, before, after] = [theirs[from]!, theirs[to - 1]!, theirs[from - 1], theirs[to]],
      { text } = other[first.block]!;
    let start = text.lastIndexOf("\n", first.from) + 1,
      end = text.indexOf("\n", final.to);
    if (end < 0) end = text.length;
    // Between two sentences a bracket or a quotation mark that opens belongs to the one behind it.
    const opening = (at: number, sign: Sign) => sign.from - /["“«(（【《¿¡]*\s*$/u.exec(text.slice(at, sign.from))![0].length;
    if (before?.line === first.line) start = opening(before.to, first);
    if (after?.line === final.line) end = opening(final.to, after);
    return text.slice(start, end).trim();
  };
  /** The words of the used reading that some of the other one are another version of: the line these read much like, or in `block` the sentences that share words with them. */
  const versionOf = (piece: Stretch, block: number | null): Stretch | null => {
    const like = alike.get(theirs[piece.from]!.line),
      places = [...here.subarray(piece.from, piece.to)].filter((i) => i >= 0 && own[i]!.block === block),
      at = like === undefined ? places[0] : own.findIndex((sign) => sign.line === like);
    if (at === undefined || theirs[piece.from]!.line !== theirs[piece.to - 1]!.line) return null;
    let [from, to] = [at, at];
    while (own[from - 1]?.line === own[at]!.line) from--;
    while (own[to]?.line === own[at]!.line) to++;
    if (like !== undefined) return { from, to };
    const said = sentencesOf(own, { from, to }, used.blocks[own[at]!.block]!).filter((one) => places.some((i) => one.from <= i && i < one.to));
    return { from: said[0]!.from, to: said.at(-1)!.to };
  };
  /** The line put in last, and behind which block of the used reading. */
  let last = { line: -2, place: -1 };
  /**
   * Gives words of the other reading a block of their own: behind `partner`, of which they are another version, or where
   * they stand there, in the order the clauses count in.
   */
  const putIn = (piece: Stretch, partner: number | null = null): void => {
    const [first, final] = [theirs[piece.from]!, theirs[piece.to - 1]!],
      source = other[first.block]!,
      words = wholeBlock(piece) ? source : { text: textOf(piece) };
    let place = partner;
    if (place === null) {
      const { beside, within, parts, next } = around(piece),
        follows = last.line === first.line - 1;
      place = beside;
      // Both readings have something of their own here. A line stays behind the one it follows in the other reading.
      if (follows && !headsClause(first)) place = last.place;
      else if (!within)
        for (const [block, signs] of parts) {
          if (!(follows && block <= last.place) && standsBefore(first, signs[0]!, next)) break;
          place = block;
        }
    }
    const blocks = behind.get(place) ?? [];
    last = { line: final.line, place };
    if (blocks.at(-1)?.text === words.text) return;
    const version = versionOf(piece, partner),
      again = version !== null && own[version.from]!.block === place;
    if (again) disputed[place]!.push(used.blocks[place]!.text.slice(own[version.from]!.from, own[version.to - 1]!.to));
    const page = used.blocks[Math.max(place, 0)]?.page ?? source.page,
      unsure = certain === "other" ? [] : statedBy(theirs.slice(piece.from, piece.to).filter((_, n) => !known(piece.from + n)));
    behind.set(place, [
      ...blocks,
      { ...flagged({ ...words, page }, certain !== "other", unsure, again ? [words.text] : []), ...(again ? { again: true } : {}) },
    ]);
  };

  const signs = Map.groupBy(own.keys(), (i) => own[i]!.block);
  /** A block of the used reading with the words put in, and with the numbers nothing confirms. */
  const checked = (block: LayoutBlock, k: number): ReadBlock => {
    const changes = edits[k]!.sort((a, b) => a.from - b.from),
      unsure = (signs.get(k) ?? []).filter((i) => !confirmed(i) && !changes.some((edit) => edit.from <= own[i]!.from && own[i]!.to <= edit.to));
    let text = "",
      at = 0;
    for (const { from, to, text: words } of changes) {
      // Two lines of the other reading can both have something for the same place.
      if (from < at) text = joinText(text, words.trim());
      else text += block.text.slice(at, from) + words;
      at = Math.max(at, to);
    }
    return flagged(
      { ...block, text: text + block.text.slice(at) },
      certain !== "other" || unsure.length > 0,
      [...statedBy(unsure.map((i) => own[i]!)), ...changes.flatMap((edit) => edit.unsure)],
      disputed[k]!,
    );
  };

  return {
    used: used.blocks,
    other,
    own,
    theirs,
    there,
    here,
    confirmed,
    known,
    elsewhere,
    around,
    wholeBlock,
    isSpeck,
    putIn,
    /** The paragraph a sign of the used reading stands in: nothing is put into a table, and a page header is not used at all. */
    paragraphOf: (sign: Sign | undefined): number | null => (sign && used.blocks[sign.block] && !used.blocks[sign.block]!.html ? sign.block : null),
    edit: (paragraph: number, change: Edit): void => void edits[paragraph]!.push(change),
    result: (): ReadBlock[] => [
      ...(behind.get(-1) ?? []),
      ...used.blocks.flatMap((block, k) => [certain === "used" ? block : checked(block, k), ...(behind.get(k) ?? [])]),
    ],
  };
}
