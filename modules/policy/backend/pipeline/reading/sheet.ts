/**
 * The better reading of a text as the other one completes it (TASK-1062). Pure. Its lines are never written over: what
 * only the other reading has goes between its words, or in beside its blocks. merge.ts says what goes where.
 */
import { sideBySide } from "./align.ts";
import { canBelongTo, type Entry, isArticle, isUnplaced, linesBefore, type Which } from "./clauses.ts";
import { counterpartsOf, isTable, sentencesIn } from "./counterparts.ts";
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
/** Words for a place in a paragraph, in the stead of what stands there. A `block` parts the paragraph there, and so does an article the words begin (`parts`). */
type Edit = { from: number; to: number; text: string; unsure: string[]; block?: ReadBlock; parts?: boolean };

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
    /** What comes behind a block; `of`: the words it is another way to read, if it is one. */
    behind = new Map<number, { block: ReadBlock; of?: string }[]>();
  /** Words of the used reading as they are written there. */
  const wordsOf = ({ from, to }: Stretch): string => used.blocks[own[from]!.block]!.text.slice(own[from]!.from, own[to - 1]!.to);
  /** Nothing may be concluded from words of the used reading. */
  const doubt = (one: Stretch): void => void disputed[own[one.from]!.block]!.push(wordsOf(one));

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
  const headsOf = (signs: readonly Sign[]) => signs.flatMap((sign, i) => (headsClause(sign) ? [i] : [])),
    clauses = headsOf(own),
    theirClauses = headsOf(theirs);
  /** Whether a line of the used reading and one of the other stand under the same clause; an article stands for itself. */
  const isUnderSame = (i: number, j: number): boolean => {
    const over = (signs: readonly Sign[], heads: readonly number[], at: number) =>
      signs[heads.findLast((head) => head < at && canBelongTo(signs[at]!, signs[head]!)) ?? -1]?.is;
    return isArticle(theirs[j]!) || over(own, clauses, i) === over(theirs, theirClauses, j);
  };
  /**
   * Whether the used reading has these words of the other one as well, only in another order: a line as a line of its own
   * under the same clause, other words in the same sentence. Further off each of the two readings can have left them out once.
   */
  const elsewhere = ({ from, to }: Stretch, wholeLine: boolean): boolean => {
    const piece = theirs.slice(from, to);
    if (!wholeLine && weightOf(piece) < LEFT_OUT) return false;
    const beside = certain ? [] : [from - 1, to].flatMap((j) => (theirs[j] && known(j) ? [sentenceWith(here[j]!)] : [])),
      isNear = (i: number) => certain !== null || !used.blocks[own[i]!.block] || (wholeLine ? isUnderSame(i, from) : beside.includes(sentenceWith(i)));
    for (const place of nearby(from))
      for (let i = place.from; i + piece.length <= place.to; i++) {
        if (!piece.every((sign, n) => own[i + n]!.is === sign.is && !confirmed(i + n) && !taken[i + n])) continue;
        if ((wholeLine && !(begins(i) && begins(i + piece.length))) || !isNear(i)) continue;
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
  /** The words of the other reading between the two signs of both that a piece stands between. */
  const gapAt = ({ from }: Stretch): Stretch => {
    let to = from;
    while (to < theirs.length && lastKnown[to + 1] !== to) to++;
    return { from: lastKnown[from]! + 1, to };
  };

  /** Whether an article begins with a sign. It begins a paragraph then; a number in the midst of one refers to an article. */
  const isTitled = (signs: readonly Sign[], i: number): boolean => isArticle(signs[i]!) && signs[i - 1]?.block !== signs[i]!.block;
  const beginsArticle = (j: number): boolean => isTitled(theirs, j);
  /** Where articles of the used reading begin with a number that was misread. */
  const misread = new Set<number>();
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
  const { counterparts, without, leads, lineAt, otherwiseNumbered, pairsAt, segmentsOf, sentenceWith } = counterpartsOf({
    used: used.blocks,
    other,
    own,
    theirs,
    here,
    was,
    confirmed,
    onlyAt: (piece) => around(piece).only,
    gapAt,
    isUnderSame,
    strict: certain === null,
  });
  const entryOf = (signs: readonly Sign[], blocks: readonly LayoutBlock[], line: Stretch): Entry => {
    const { text } = blocks[signs[line.from]!.block]!;
    return {
      sign: signs[line.from]!,
      bare: line.to === line.from + 1 && headsClause(signs[line.from]),
      open: /[:：]\s*$/u.test(text.slice(...boundsOf(signs, line, text))),
      goesOn: signs[line.from - 1]?.line === signs[line.from]!.line,
    };
  };
  /**
   * Sentences as they are placed: nothing comes between those of one line, except before a clause that begins in it. A
   * table is one, whatever its rows begin with.
   */
  const linesOf = (signs: readonly Sign[], blocks: readonly LayoutBlock[], sentences: readonly Stretch[]): Stretch[] => {
    const out: Stretch[] = [];
    for (const sentence of sentences) {
      const { block, line } = signs[sentence.from]!,
        last = out.at(-1),
        goesOn = last?.to === sentence.from && signs[last.from]!.line === line && !headsClause(signs[sentence.from]);
      if (last && (goesOn || (signs[last.from]!.block === block && isTable(blocks[block]!)))) last.to = sentence.to;
      else out.push({ ...sentence });
    }
    return out;
  };
  /** The clauses of the used reading before a place, as many as can matter there, and the sentence it ends with. */
  const linesTo = (end: number): Entry[] => {
    if (!end) return [];
    const last = sentenceWith(end - 1),
      before = clauses.slice(0, clauses.findLastIndex((i) => i < last.from) + 1).slice(-CLAUSES_BEFORE);
    return [...before.map((i) => ({ sign: own[i]!, bare: false, open: false })), entryOf(own, used.blocks, last)];
  };

  /**
   * The last place where words of the other reading came in: the last of its signs before them that both have, from
   * which sentence of the used reading on, which sentences only that one has there, what came in, and in which order the
   * two go together.
   */
  let put = { near: -2, from: 0, lines: [] as { line: Stretch; entry: Entry }[], others: [] as Entry[], order: [] as Which[] };
  /**
   * Before which sentence of the used reading a piece stands. Both have the words around it, or a version of them:
   * between these the numbers of the clauses say in which order it goes together with what only the used reading has.
   * `isUnsettled`: whether nobody can say which clause it belongs to; what the used one has there can be in doubt as well.
   */
  const placed = (piece: Stretch): { at: number; isUnsettled: () => boolean } => {
    const near = lastKnown[piece.from]!,
      { only, next } = around(piece),
      pairs = pairsAt(piece),
      from = pairs.reduce(
        (at, { said, version }) => (version && said.to <= piece.from ? Math.max(at, version.to) : at),
        near < 0 ? 0 : Math.max(only.from, sentenceWith(here[near]!).to),
      ),
      ahead = pairs.filter(({ said }) => said.from >= piece.to),
      stop = ahead.findIndex(({ version }) => version && version.from >= from),
      to = Math.max(from, Math.min(ahead[stop]?.version?.from ?? own.length, next ? sentenceWith(only.to).from : only.to));
    if (put.near !== near || put.from !== from) {
      const lines = linesOf(own, used.blocks, sentencesIn(own, { from, to }, used.blocks));
      put = { near, from, lines: lines.map((line) => ({ line, entry: entryOf(own, used.blocks, line) })), others: [], order: [] };
    }
    const entriesOf = (sentences: readonly Stretch[]) => linesOf(theirs, other, sentences).map((line) => entryOf(theirs, other, line)),
      { lines, others, order } = put,
      known = linesTo(from),
      entries = entriesOf(sentencesIn(theirs, piece, other)),
      behindIt = entriesOf((stop < 0 ? ahead : ahead.slice(0, stop)).map(({ said }) => said)),
      more = linesBefore({ lines: lines.map(({ entry }) => entry), others: [...others, ...entries, ...behindIt], known, next: own[to] }, order),
      count = order.filter((which) => which === 0).length + more;
    put = { ...put, others: [...others, ...entries], order: [...order, ...Array.from({ length: more }, (): Which => 0), ...entries.map((): Which => 1)] };
    return {
      at: count ? lines[count - 1]!.line.to : from,
      isUnsettled: () => {
        const open = known.at(-1)?.open ? known.findLast(({ sign }) => headsClause(sign))?.sign : undefined,
          [mine, said] = [lines.map(({ entry }) => entry.sign), others.map(({ sign }) => sign)];
        for (const [k, { line }] of lines.entries()) if (isUnplaced(mine[k]!, mine.slice(0, k), [entries[0]!.sign], open)) doubt(line);
        return isUnplaced(entries[0]!.sign, said, mine, open);
      },
    };
  };
  /** The paragraph a sign of the used reading stands in: nothing is put into a table, and a page header is not used at all. */
  const paragraphOf = (sign: Sign | undefined): number | null => (sign && used.blocks[sign.block] && !used.blocks[sign.block]!.html ? sign.block : null);
  /**
   * The article of the used reading that a piece is as well, but for its number, and which of the two numbers goes with
   * those around it. Where both do they are two articles, and each reading left out one of them; so they are when they
   * stand at different places, as two articles can begin with the same words.
   */
  const renumbered = (piece: Stretch, only: Stretch): { one: Stretch; right: "used" | "other" | "none" } | undefined => {
    const one = certain || !beginsArticle(piece.from) ? undefined : otherwiseNumbered(sentencesIn(theirs, piece, other)[0]!);
    if (!one || one.from >= only.to || only.from >= one.to) return undefined;
    const isOther = !other[theirs[piece.from]!.block]!.astray,
      isUsed = isTitled(own, one.from) && !used.blocks[own[one.from]!.block]!.astray;
    return isOther && isUsed ? undefined : { one, right: isUsed ? "used" : isOther ? "other" : "none" };
  };
  /**
   * Gives words of the other reading a block of their own, or a sentence its place between two others of a paragraph:
   * behind the paragraph they are another version of, or where they stand there. What the used reading goes on with
   * belongs to the clause before it, so a clause whose number it does not have stands before its version of the words.
   * Nothing may be concluded from two versions of the same words, nor from a line when nobody can say which clause it
   * belongs to.
   */
  const putPiece = (piece: Stretch): void => {
    const first = theirs[piece.from]!,
      source = other[first.block]!,
      words = wholeBlock(piece) ? source : { text: textOf(piece) },
      { only } = around(piece),
      { versions, doubts, inBoth } = counterparts(piece);
    for (const [i] of inBoth) shared[i] = 1;
    const places = [...here.subarray(piece.from, piece.to)].filter((i) => i >= 0 && used.blocks[own[i]!.block]),
      // A line at another place may be another line.
      twins = versions.filter((one) => (one.from < only.to && only.from < one.to) || places.some((i) => one.from <= i && i < one.to)),
      same = renumbered(piece, only),
      unnumbered = twins[0] && leads(piece, twins[0]) && (!certain || own[twins[0].from - 1]?.block !== own[twins[0].from]!.block) ? twins[0] : undefined,
      headless = same?.right === "other" ? same.one : unnumbered,
      { at: behindWords, isUnsettled } = placed(piece),
      at = headless?.from ?? behindWords,
      twin = twins.at(-1) ?? same?.one,
      // The paragraph that has some of its words. What follows of an article there stands below its number.
      beside = places.length ? own[places.at(-1)!]!.block : null,
      goesOn = beginsArticle(piece.from) && around({ from: piece.to, to: piece.to }).next?.block === beside,
      // Behind the paragraph it is another version of, or behind the sentence before it.
      version = headless ? null : twin ? own[twin.from]!.block : goesOn ? null : beside,
      place = version ?? own[at - 1]?.block ?? -1,
      inside = version === null && !certain && own[at]?.block === place && paragraphOf(own[at]) !== null;
    if (behind.get(place)?.at(-1)?.block.text.endsWith(words.text)) return;
    for (const one of doubts) doubt(one);
    const page = used.blocks[Math.max(place, 0)]?.page ?? source.page,
      there = new Set(inBoth.map(([, j]) => j)),
      unsure = certain === "other" ? [] : statedBy(theirs.slice(piece.from, piece.to).filter((_, n) => !known(piece.from + n) && !there.has(piece.from + n))),
      unsettled = version === null && !headless && !certain && isUnsettled(),
      isDoubted = doubts.length > 0 || unsettled,
      isSentence = !source.html && (headsClause(first) || /[.;:。；：]\s*$/u.test(words.text)),
      // On a line of its own a reference to an article would be taken for that article, and so would a number that was misread.
      text = isArticle(first) && (!beginsArticle(piece.from) || (same && !headless)) ? `… ${words.text}` : words.text,
      block: ReadBlock = {
        ...flagged({ ...words, page, text }, certain !== "other", unsure, isDoubted ? [words.text] : []),
        ...(twin ? { again: true } : {}),
      };
    if (same && same.right !== "used") misread.add(same.one.from);
    // Nobody knows which article its words belong to.
    if (same?.right === "none") for (const one of sentencesIn(own, lineAt(same.one.from), used.blocks)) doubt(one);
    if (!inside || !isSentence) {
      behind.set(place, [...(behind.get(place) ?? []), { block, ...(twin && version === own[twin.from]!.block ? { of: wordsOf(twin) } : {}) }]);
      return;
    }
    const mine = used.blocks[place]!.text,
      [start] = boundsOf(own, { from: at, to: at + 1 }, mine);
    if (headless || beginsArticle(piece.from)) {
      edits[place]!.push({ from: start, to: start, text: "", unsure: [], block });
      return;
    }
    const line = words.text.replace(/\s+/gu, " ").trim();
    edits[place]!.push({ from: start, to: start, text: spaceBetween(mine.slice(0, start), line) + line + spaceBetween(line, mine.slice(start)), unsure });
    if (isDoubted) disputed[place]!.push(line);
  };

  /** Puts in what the used reading does not have there in the same words, sentence by sentence. */
  const putIn = (piece: Stretch): void => {
    const { rest, inBoth } = without(piece);
    for (const [i] of inBoth) shared[i] = 1;
    for (const part of rest) putPiece(part);
  };

  const signs = Map.groupBy(own.keys(), (i) => own[i]!.block);
  /** A block of the used reading with the words put in, parted where a clause stands in it, and with the numbers nothing confirms. */
  const checked = (block: LayoutBlock, k: number): ReadBlock[] => {
    const aside = (signs.get(k) ?? []).filter((i) => misread.has(i)).map((i): Edit => ({ from: own[i]!.from, to: own[i]!.from, text: "… ", unsure: [] })),
      changes = [...edits[k]!, ...aside].sort((a, b) => a.from - b.from),
      open = (signs.get(k) ?? []).filter((i) => !confirmed(i) && !shared[i] && !changes.some((edit) => edit.from <= own[i]!.from && own[i]!.to <= edit.to)),
      parts: { text: string; unsure: string[]; recognised: boolean; block?: ReadBlock }[] = [];
    let part = { text: "", unsure: [] as string[], recognised: certain !== "other" },
      at = 0;
    const upTo = (end: number): void => {
      const unknown = open.flatMap((i) => (at <= own[i]!.from && own[i]!.from < end ? [own[i]!] : []));
      part.text += block.text.slice(at, end);
      part.unsure.push(...statedBy(unknown));
      part.recognised ||= unknown.length > 0;
      at = Math.max(at, end);
    };
    for (const { from, to, text: words, unsure, block: clause, parts: isParted } of changes) {
      // Two lines of the other reading can both have something for the same place.
      const isTaken = from < at;
      if (!isTaken) upTo(from);
      if (clause) {
        parts.push(part, { text: clause.text, unsure: [], recognised: true, block: clause });
        part = { text: "", unsure: [], recognised: certain !== "other" };
        continue;
      }
      if (isParted) {
        parts.push(part);
        part = { text: "", unsure: [], recognised: certain !== "other" };
      }
      part.text = isTaken ? joinText(part.text, words.trim()) : part.text + words;
      part.unsure.push(...unsure);
      at = Math.max(at, to);
    }
    upTo(block.text.length);
    parts.push(part);
    const lines = parts.filter((one) => !one.block && one.text.trim()),
      // Words put in between them leave no such sentence.
      broken = disputed[k]!.filter((words) => !lines.some(({ text }) => text.includes(words)));
    return parts.flatMap((one): ReadBlock[] => {
      if (one.block) return [one.block];
      if (parts.length > 1 && !one.text.trim()) return [];
      const text = parts.length > 1 ? one.text.trim() : one.text;
      return [flagged({ ...block, text }, one.recognised, one.unsure, broken.length ? [text] : disputed[k]!.filter((words) => text.includes(words)))];
    });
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
    beginsArticle,
    wholeBlock,
    isSpeck,
    counterparts,
    segmentsOf,
    sentenceWith,
    putIn,
    paragraphOf,
    edit: (paragraph: number, change: Edit): void => void edits[paragraph]!.push(change),
    result: (): ReadBlock[] => [
      ...(behind.get(-1) ?? []).map(({ block }) => block),
      ...used.blocks.flatMap((block, k) => {
        const out: ReadBlock[] = certain === "used" ? [block] : checked(block, k),
          put = new Set<ReadBlock | undefined>();
        for (const { block: more, of } of behind.get(k) ?? []) {
          // A paragraph can have been parted: another way to read some of it stands behind the part that has it.
          let at = of ? out.findLastIndex((one) => !put.has(one) && one.text.includes(of)) + 1 : 0;
          while (at && put.has(out[at])) at++;
          out.splice(at || out.length, 0, more);
          put.add(more);
        }
        return out;
      }),
    ],
  };
}
