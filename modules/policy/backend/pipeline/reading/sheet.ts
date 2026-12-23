/**
 * The better reading of a text as the other one completes it (TASK-1062). Pure. Its lines are never written over: what
 * only the other reading has goes between its words, or in beside its blocks. merge.ts says what goes where.
 */
import { sideBySide } from "./align.ts";
import { type Entry, isUnplaced, linesBefore, type Which } from "./clauses.ts";
import { counterpartsOf } from "./counterparts.ts";
import { isPageNumber } from "./edges.ts";
import { joinText, type LayoutBlock, spaceBetween } from "./layout.ts";
import { headsClause, LEFT_OUT, type Sign, signsOf, statedBy, weightOf } from "./signs.ts";
import type { Stretch } from "./wording.ts";

/**
 * A block that may come from a picture of the text; `unsure` are its numbers the other reading does not have there.
 * `again`: it is another way to read words before it. Only one of the two is what the file says, so both are `disputed`.
 */
export type ReadBlock = LayoutBlock & { recognised?: true; unsure?: string[]; disputed?: string[]; again?: true };
/** `furniture`: page headers and footers, which are not part of the text but may stand in the other reading's. */
export type Reading = { blocks: readonly LayoutBlock[]; furniture: readonly string[] };
/** Which of the two readings has the characters of the file itself, not of its picture, if one has. */
export type Certain = "used" | "other" | null;
/** So many clauses before a place say under which ones it is. */
const CLAUSES_BEFORE = 60;
/** Words for a place in a paragraph, in the stead of what stands there. */
type Edit = { from: number; to: number; text: string; unsure: string[] };

const flagged = (block: LayoutBlock, recognised: boolean, unsure: readonly string[], disputed: readonly string[]): ReadBlock => ({
  ...block,
  ...(recognised ? { recognised: true } : {}),
  ...(unsure.length ? { unsure: [...new Set(unsure)] } : {}),
  ...(disputed.length ? { disputed: [...new Set(disputed)] } : {}),
});

/** Where words of one line begin in its text and where they end, with the punctuation that belongs to them. */
export function boundsOf(signs: readonly Sign[], { from, to }: Stretch, text: string): [start: number, end: number] {
  const [first, final, before, after] = [signs[from]!, signs[to - 1]!, signs[from - 1], signs[to]];
  // Between two sentences a bracket or a quotation mark that opens belongs to the one behind it.
  const opening = (at: number, sign: Sign) => sign.from - /["“«(（【《¿¡]*\s*$/u.exec(text.slice(at, sign.from))![0].length,
    end = text.indexOf("\n", final.to);
  return [
    before?.line === first.line ? opening(before.to, first) : text.lastIndexOf("\n", first.from) + 1,
    after?.line === final.line ? opening(final.to, after) : end < 0 ? text.length : end,
  ];
}

export type Sheet = ReturnType<typeof sheetOf>;
export function sheetOf(used: Reading, other: readonly LayoutBlock[], certain: Certain) {
  const own = signsOf([...used.blocks, ...used.furniture.map((text) => ({ text }))]),
    theirs = signsOf(other),
    headers = own.findIndex((sign) => !used.blocks[sign.block]),
    { inB: there, inA: here, was, around: nearby } = sideBySide(own, theirs, headers < 0 ? own.length : headers, certain === null);
  /** Whether both readings have it there: a sign of the used one, a sign of the other one. */
  const confirmed = (i: number) => theirs[there[i]!]?.is === own[i]!.is,
    known = (j: number) => own[here[j]!]?.is === theirs[j]!.is;
  const edits = used.blocks.map((): Edit[] => []),
    disputed = used.blocks.map((): string[] => []),
    behind = new Map<number, ReadBlock[]>();

  /** Signs of the used reading that stand for words which the other one has in another order. */
  const taken = new Uint8Array(own.length);
  /** Signs that the other reading has in its version of the sentence, though the lines the two stand in are not the same. */
  const shared = new Uint8Array(own.length);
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
  const around = ({ from }: Stretch) => {
    const near = lastKnown[from]!,
      beside = near < 0 ? -1 : own[here[near]!]!.block,
      start = near < 0 ? 0 : here[near]! + 1;
    let end = start;
    while (end < own.length && used.blocks[own[end]!.block] && !confirmed(end)) end++;
    return { beside, only: { from: start, to: end }, parts: [...Map.groupBy(own.slice(start, end), (sign) => sign.block)], next: own[end] };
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
  const textOf = (piece: Stretch): string => {
    const { text } = other[theirs[piece.from]!.block]!;
    return text.slice(...boundsOf(theirs, piece, text)).trim();
  };
  const { counterparts, without, segmentsOf, sentenceWith } = counterpartsOf({
    used: used.blocks,
    other,
    own,
    theirs,
    here,
    was,
    confirmed,
    onlyAt: (piece) => around(piece).only,
    strict: certain === null,
  });
  const entryOf = (line: readonly Sign[], text: string): Entry => ({
    sign: line[0]!,
    bare: line.length === 1 && headsClause(line[0]),
    open: /[:：]\s*$/u.test(text),
  });
  /** The lines of the other reading from a sign on, up to the next words that both have. */
  const linesFrom = (start: number): Entry[] => {
    const out: Entry[] = [];
    for (let from = start, to = start; from < theirs.length && lastKnown[from + 1] !== from; from = to) {
      while (theirs[to]?.line === theirs[from]!.line && lastKnown[to + 1] !== to) to++;
      out.push(entryOf(theirs.slice(from, to), textOf({ from, to })));
    }
    return out;
  };
  const clauses = own.flatMap((sign, i) => (headsClause(sign) ? [i] : []));
  /** The clauses of the used reading before a place, as many as can matter there, and the line it ends with. */
  const linesTo = (end: number): Entry[] => {
    let from = end;
    while (from > 0 && own[from - 1]!.line === own[end - 1]!.line) from--;
    const before = clauses.slice(0, clauses.findLastIndex((i) => i < from) + 1).slice(-CLAUSES_BEFORE);
    return [
      ...before.map((i) => ({ sign: own[i]!, bare: false, open: false })),
      ...(end > from ? [entryOf(own.slice(from, end), used.blocks[own[from]!.block]!.text)] : []),
    ];
  };

  /**
   * The last place where words of the other reading got blocks of their own: the last of its signs before them that the
   * used reading has as well, what was put in, the order in which it goes together with what only the used reading has
   * there, and the block it stands behind.
   */
  let put = { near: -2, others: [] as Entry[], order: [] as Which[], place: -1 };
  /**
   * Finds the place of a piece among what only the used reading has there, unless the piece is another version `of` a
   * block: behind which block, or `within` one, before the sentence with which both readings go on there.
   */
  const placed = (piece: Stretch, text: string, of: number | null): { place: number; within: number | null; unplaced: boolean } => {
    const { beside, only, parts, next } = around(piece),
      beyond = parts.filter(([block]) => block !== beside),
      lines = beyond.map(([block, signs]) => entryOf(signs, used.blocks[block]!.text)),
      entry = entryOf(theirs.slice(piece.from, piece.to), text);
    if (put.near !== lastKnown[piece.from]) put = { near: lastKnown[piece.from]!, others: [], order: [], place: beside };
    const { others, order } = put,
      taken = order.filter((which) => which === 0).length,
      known = linesTo(only.from),
      more =
        of === null
          ? linesBefore({ lines, others: [...others, entry, ...linesFrom(piece.to)], known, next }, order)
          : beyond.slice(taken).filter(([block]) => block <= of).length,
      place = of ?? (more ? beyond[taken + more - 1]![0] : put.place);
    put = { ...put, others: [...others, entry], order: [...order, ...Array.from({ length: more }, (): Which => 0), 1], place };
    if (of !== null || certain) return { place, within: null, unplaced: false };
    const following = next && place === next.block ? sentenceWith(only.to).from : -1,
      within = following >= only.from ? following : null;
    const open = known.at(-1)?.open ? known.findLast(({ sign }) => headsClause(sign))?.sign : undefined,
      [mine, said] = [lines, others].map((entries) => entries.map(({ sign }) => sign)) as [Sign[], Sign[]];
    for (const [k, sign] of mine.entries())
      if (isUnplaced(sign, mine.slice(0, k), [entry.sign], open)) disputed[sign.block]!.push(used.blocks[sign.block]!.text);
    return { place, within, unplaced: isUnplaced(entry.sign, said, mine, open) };
  };
  /** The paragraph a sign of the used reading stands in: nothing is put into a table, and a page header is not used at all. */
  const paragraphOf = (sign: Sign | undefined): number | null => (sign && used.blocks[sign.block] && !used.blocks[sign.block]!.html ? sign.block : null);
  /**
   * Gives words of the other reading a block of their own, or a sentence its place between two others of a paragraph:
   * behind the block they are another version of, or where they stand there, in the order the clauses count in. Nothing
   * may be concluded from two versions of the same words, nor from a line when nobody can say which clause it belongs to.
   */
  const putPiece = (piece: Stretch): void => {
    const first = theirs[piece.from]!,
      source = other[first.block]!,
      words = wholeBlock(piece) ? source : { text: textOf(piece) },
      { only } = around(piece),
      { versions, doubts, again, inBoth } = counterparts(piece);
    for (const [i] of inBoth) shared[i] = 1;
    const places = [...here.subarray(piece.from, piece.to)].filter((i) => i >= 0 && used.blocks[own[i]!.block]),
      // "a)" and "b)" are two clauses, and a line at another place may be another line.
      twin = versions.findLast((one) => {
        const [x, y] = [own[one.from]!, first];
        if (headsClause(x) && headsClause(y) && x.is !== y.is) return false;
        return (one.from < only.to && only.from < one.to) || places.some((i) => one.from <= i && i < one.to);
      });
    const { place, within, unplaced } = placed(piece, words.text, twin ? own[twin.from]!.block : places.length ? own[places.at(-1)!]!.block : null),
      blocks = behind.get(place) ?? [];
    if (blocks.at(-1)?.text === words.text) return;
    for (const { from, to } of doubts) disputed[own[from]!.block]!.push(used.blocks[own[from]!.block]!.text.slice(own[from]!.from, own[to - 1]!.to));
    const page = used.blocks[Math.max(place, 0)]?.page ?? source.page,
      there = new Set(inBoth.map(([, j]) => j)),
      unsure = certain === "other" ? [] : statedBy(theirs.slice(piece.from, piece.to).filter((_, n) => !known(piece.from + n) && !there.has(piece.from + n)));
    const isSentence = !source.html && (headsClause(first) || /[.;:。；：]\s*$/u.test(words.text));
    if (within !== null && isSentence && !twin && !again && paragraphOf(own[within]) !== null) {
      const { text } = used.blocks[place]!,
        [at] = boundsOf(own, { from: within, to: within + 1 }, text),
        line = words.text.replace(/\s+/gu, " ").trim();
      edits[place]!.push({ from: at, to: at, text: spaceBetween(text.slice(0, at), line) + line + spaceBetween(line, text.slice(at)), unsure });
      if (doubts.length || unplaced) disputed[place]!.push(line);
      return;
    }
    behind.set(place, [
      ...blocks,
      {
        ...flagged({ ...words, page }, certain !== "other", unsure, doubts.length || unplaced ? [words.text] : []),
        ...(twin || again ? { again: true } : {}),
      },
    ]);
  };

  /** Puts in what the used reading does not have there in the same words, sentence by sentence. */
  const putIn = (piece: Stretch): void => {
    const { rest, inBoth } = without(piece);
    for (const [i] of inBoth) shared[i] = 1;
    for (const part of rest) putPiece(part);
  };

  const signs = Map.groupBy(own.keys(), (i) => own[i]!.block);
  /** A block of the used reading with the words put in, and with the numbers nothing confirms. */
  const checked = (block: LayoutBlock, k: number): ReadBlock => {
    const changes = edits[k]!.sort((a, b) => a.from - b.from),
      unsure = (signs.get(k) ?? []).filter((i) => !confirmed(i) && !shared[i] && !changes.some((edit) => edit.from <= own[i]!.from && own[i]!.to <= edit.to));
    let text = "",
      at = 0;
    for (const { from, to, text: words } of changes) {
      // Two lines of the other reading can both have something for the same place.
      if (from < at) text = joinText(text, words.trim());
      else text += block.text.slice(at, from) + words;
      at = Math.max(at, to);
    }
    const now = text + block.text.slice(at);
    return flagged(
      { ...block, text: now },
      certain !== "other" || unsure.length > 0,
      [...statedBy(unsure.map((i) => own[i]!)), ...changes.flatMap((edit) => edit.unsure)],
      // Words put in between them leave no such sentence.
      disputed[k]!.map((words) => (now.includes(words) ? words : now)),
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
    counterparts,
    segmentsOf,
    sentenceWith,
    putIn,
    paragraphOf,
    edit: (paragraph: number, change: Edit): void => void edits[paragraph]!.push(change),
    result: (): ReadBlock[] => [
      ...(behind.get(-1) ?? []),
      ...used.blocks.flatMap((block, k) => [certain === "used" ? block : checked(block, k), ...(behind.get(k) ?? [])]),
    ],
  };
}
