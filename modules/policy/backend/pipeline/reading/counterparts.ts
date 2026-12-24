/**
 * What the used reading has in the stead of words of the other one (TASK-1062). Pure. The two may divide a text into
 * lines in different ways, have them in another order, or differ in a word: then two lines are no longer one, but each
 * is another version of the other. Which one it is of say the signs that were laid on one another before the lines were
 * parted. That two sentences are alike is not asked for: where both readings have words at one place and these do not
 * agree, both are in doubt. Where nothing was laid on anything it can still be the article with the same number, a line
 * of about the same length there, or, in another order, one near it that reads alike.
 */
import { isArticle } from "./clauses.ts";
import type { LayoutBlock } from "./layout.ts";
import { alike } from "./lines.ts";
import { headsClause, LEFT_OUT, type Sign, weightOf } from "./signs.ts";
import { isEmpty, type Stretch, sameWording, tells } from "./wording.ts";

/** The number of an item, "（一）", "b)" or "2.": a sentence can begin with it, and what introduces a list ends before the first one. */
const ITEM = String.raw`[（(]?\s*(?:[零〇一二三四五六七八九十]+|\d{1,2}|[a-zñ]|[ivx]{1,4})\s*[)）、.．]`;
/** A full stop, no abbreviation, before a small letter: the beginning of what follows was left out. */
const BROKEN_OFF = String.raw`(?<=\p{L}{4})\.(?=\s+\p{Ll})`;
const SENTENCE_END = new RegExp(String.raw`[;；。！？!?…]|\.(?=["”’»)\]]*\s+(?:${ITEM}\s*)?["“«(¿¡]?\p{Lu})|${BROKEN_OFF}|(?<!\d)[:：](?=\s*${ITEM})`, "gu");
export const isTable = (block: LayoutBlock): boolean => !!block.html || block.text.includes("\t");
/** The sentences of a line; a row of a table is one. */
export function sentencesOf(signs: readonly Sign[], line: Stretch, block: LayoutBlock): Stretch[] {
  if (isTable(block)) return [line];
  const out: Stretch[] = [];
  let from = line.from;
  for (const match of block.text.matchAll(SENTENCE_END)) {
    let to = from;
    while (to < line.to && signs[to]!.from < match.index) to++;
    // "4." is no sentence, it is the clause's; an article whose words are missing is one before its first item.
    if (to === from || (to === from + 1 && headsClause(signs[from]) && !(to < line.to && headsClause(signs[to])))) continue;
    out.push({ from, to });
    from = to;
  }
  return from < line.to ? [...out, { from, to: line.to }] : out;
}
/** The cells of a row of a table. */
function cellsOf(signs: readonly Sign[], row: Stretch, { text }: LayoutBlock): Stretch[] {
  const out: Stretch[] = [];
  for (let i = row.from; i < row.to; i++)
    if (i > row.from && !text.slice(signs[i - 1]!.to, signs[i]!.from).includes("\t")) out.at(-1)!.to = i + 1;
    else out.push({ from: i, to: i + 1 });
  return out;
}
/** The sentences of a stretch of a reading, line by line. */
export function sentencesIn(signs: readonly Sign[], { from, to }: Stretch, blocks: readonly LayoutBlock[]): Stretch[] {
  const out: Stretch[] = [];
  for (let start = from, end = from; start < to; start = end) {
    while (end < to && signs[end]!.line === signs[start]!.line) end++;
    out.push(...sentencesOf(signs, { from: start, to: end }, blocks[signs[start]!.block]!));
  }
  return out;
}

type Sides = {
  used: readonly LayoutBlock[];
  other: readonly LayoutBlock[];
  own: readonly Sign[];
  theirs: readonly Sign[];
  /** For each sign of the other reading its place in the used one, and the one it had before their lines were parted; −1 without one. */
  here: Int32Array;
  was: Int32Array;
  /** Whether the other reading has a sign of the used one at its place. */
  confirmed: (i: number) => boolean;
  /** What only the used reading has where some words of the other one stand, and what only the other one has there. */
  onlyAt: (piece: Stretch) => Stretch;
  gapAt: (piece: Stretch) => Stretch;
  /** Whether a line of the used reading and one of the other stand under the same clause. */
  isUnderSame: (i: number, j: number) => boolean;
  /** Whether neither reading is certain. */
  strict: boolean;
};

/** A sentence of the other reading, and the one of the used reading it is another version of. */
export type Pair = { said: Stretch; version: Stretch | undefined };

/** With so much of the shorter one in common two sentences are two versions of one. */
const ONE_SENTENCE = 0.6;
/** Lines of which one is not half as long as the other are not one line read twice. */
const AS_LONG = 0.5;
/**
 * Letters any two sentences share; so many in a row are a word of both. With so much of the shorter one in such words they
 * say the same thing, and with so much of the longer one they are the same sentence.
 */
const IN_A_ROW = 6,
  READS_LIKE = 0.5,
  READS_SAME = 0.8;

export function counterpartsOf({ used, other, own, theirs, here, was, confirmed, onlyAt, gapAt, isUnderSame, strict }: Sides) {
  const size = (signs: readonly Sign[], { from, to }: Stretch) => weightOf(signs.slice(from, to));
  /** The sign of the used reading that one of the other was laid on; −1 without one, or when a third one has it. */
  const linkOf = (j: number): number => {
    const i = here[j]! >= 0 ? here[j]! : was[j]! >= 0 && !confirmed(was[j]!) ? was[j]! : -1;
    return i >= 0 && used[own[i]!.block] ? i : -1;
  };
  const lineAt = (i: number): Stretch => {
    let [from, to] = [i, i];
    while (own[from - 1]?.line === own[i]!.line) from--;
    while (own[to]?.line === own[i]!.line) to++;
    return { from, to };
  };
  const sentences = new Map<number, Stretch[]>();
  const sentencesAt = (i: number): Stretch[] => {
    const { line, block } = own[i]!,
      known = sentences.get(line) ?? sentencesOf(own, lineAt(i), used[block]!);
    sentences.set(line, known);
    return known;
  };
  /** The sentence of the used reading that has a sign. */
  const sentenceWith = (i: number): Stretch => sentencesAt(i).find((sentence) => i < sentence.to)!;

  /** The sentences of the used reading that share the words of one of the other, and how much each of them does. */
  const sharing = ({ from, to }: Stretch): Map<Stretch, number> => {
    const shared = new Map<Stretch, number>();
    for (let j = from; j < to; j++) {
      const i = linkOf(j),
        one = i < 0 ? undefined : sentenceWith(i);
      if (one) shared.set(one, (shared.get(one) ?? 0) + theirs[j]!.weight);
    }
    return shared;
  };
  /** The sentences of the used reading that most of one of the other was laid on, whether or not the two read alike. */
  const laidOn = (sentence: Stretch): Stretch[] => {
    const enough = strict ? Math.min : Math.max;
    return [...sharing(sentence)].flatMap(([one, common]) => (common >= ONE_SENTENCE * enough(size(theirs, sentence), size(own, one)) ? [one] : []));
  };

  /** Which signs of the used reading some sign of the other one was laid on. */
  const laid = new Uint8Array(own.length);
  /** The lines of the used reading that a line of the other one has words in common with, each at its place. */
  const sameLines = new Map<number, Set<number>>();
  const isLaid = (j: number) => own[linkOf(j)]?.is === theirs[j]!.is;
  for (const [j, sign] of theirs.entries()) {
    if (isLaid(j)) laid[linkOf(j)] = 1;
    if (own[here[j]!]?.is === sign.is) sameLines.set(sign.line, (sameLines.get(sign.line) ?? new Set()).add(own[here[j]!]!.line));
  }
  /** How much two sentences have in common in words, and from where to where the other reading's has it. */
  const inWords = (sentence: Stretch, one: Stretch): Stretch & { common: number } => {
    const found = { common: 0, from: sentence.to, to: sentence.from };
    const isIn = (j: number) => isLaid(j) && one.from <= linkOf(j) && linkOf(j) < one.to;
    for (let from = sentence.from, to = from; from < sentence.to; from = Math.max(to, from + 1)) {
      to = from;
      while (to < sentence.to && isIn(to) && (to === from || linkOf(to) === linkOf(to - 1) + 1)) to++;
      const weight = size(theirs, { from, to });
      if (weight < IN_A_ROW) continue;
      found.common += weight;
      found.from = Math.min(found.from, from);
      found.to = to;
    }
    return found;
  };
  /** Whether two sentences say the same thing, in whatever other words some of it is. */
  const readsLike = (sentence: Stretch, one: Stretch): boolean =>
    inWords(sentence, one).common >= READS_LIKE * Math.min(size(theirs, sentence), size(own, one));
  /** Whether two sentences are the same but for a slip, or the one is the end of the other: the line that has its beginning was left out. */
  const readsTheSame = (sentence: Stretch, one: Stretch): boolean => {
    const { common, from, to } = inWords(sentence, one),
      [short, long] = [size(theirs, sentence), size(own, one)].sort((a, b) => a - b) as [number, number];
    if (common >= READS_SAME * long) return true;
    if (common < READS_SAME * short || to !== sentence.to || linkOf(to - 1) !== one.to - 1) return false;
    return READS_SAME * Math.max(size(theirs, { from, to }), size(own, { from: linkOf(from), to: one.to })) <= short;
  };
  /** Where in its own line the clause begins that a sentence belongs to; -1 when none does. */
  const clauseIn = (signs: readonly Sign[], { from }: Stretch): number => {
    let at = from;
    while (signs[at]?.line === signs[from]!.line && !headsClause(signs[at])) at--;
    return signs[at]?.line === signs[from]!.line ? at : -1;
  };
  /**
   * Whether two sentences stand in lines that can be one. Where the lines have nothing in common each reading can have
   * left out one of two that say much the same, "(vi) Las actividades de …" and "(vii) Las actividades de …". But when both
   * have only one of the two clauses, the number of the other one can have been skipped, and the same words are the same.
   */
  const isOneLine = (sentence: Stretch, one: Stretch): boolean => {
    if (sameLines.get(theirs[sentence.from]!.line)?.has(own[one.from]!.line)) return true;
    const [i, j] = [clauseIn(own, one), clauseIn(theirs, sentence)];
    if (own[i]?.is === theirs[j]?.is) return true;
    const hasClause = (signs: readonly Sign[], { from, to }: Stretch, { is }: Sign) =>
        signs.slice(from, to).some((sign) => headsClause(sign) && sign.is === is),
      isInBoth = [
        i < 0 || confirmed(i) || hasClause(theirs, gapAt(sentence), own[i]!),
        j < 0 || own[here[j]!]?.is === theirs[j]!.is || hasClause(own, onlyAt(sentence), theirs[j]!),
      ];
    return isInBoth[0] !== isInBoth[1] && readsTheSame(sentence, one);
  };
  /** "a)" and "b)" are two clauses, however alike what they say. */
  const isOneClause = (sentence: Stretch, one: Stretch): boolean => {
    const [x, y] = [own[one.from]!, theirs[sentence.from]!];
    return !(headsClause(x) && headsClause(y) && x.is !== y.is);
  };
  /** The sentence of the used reading that is the same article as one of the other but for its number. */
  const otherwiseNumbered = (sentence: Stretch): Stretch | undefined => {
    const wordsOf = ({ from, to }: Stretch) => ({ from: from + 1, to });
    return laidOn(sentence).find(
      (one) =>
        !isOneClause(sentence, one) &&
        isArticle(own[one.from]!) &&
        (readsTheSame(sentence, one) || (!isEmpty(wordsOf(sentence)) && sameWording(own, wordsOf(one), theirs, wordsOf(sentence)))),
    );
  };
  /** The sentences of the used reading that one of the other is another version of. */
  const versionsOf = (sentence: Stretch): Stretch[] =>
    laidOn(sentence).filter((one) => isOneClause(sentence, one) && readsLike(sentence, one) && isOneLine(sentence, one));
  const pairs = new Map<number, Pair[]>();
  /** The sentences only the other reading has where a piece stands, and which one the used reading has there for each of them. */
  const pairsAt = (piece: Stretch): readonly Pair[] => {
    const [gap, only] = [gapAt(piece), onlyAt(piece)],
      known =
        pairs.get(gap.from) ??
        sentencesIn(theirs, gap, other).map((said) => ({ said, version: versionsOf(said).find((one) => only.from <= one.from && one.from < only.to) }));
    pairs.set(gap.from, known);
    return known;
  };
  /** What only the used reading has directly before or behind one of its signs, in the same sentence. */
  const beside = (i: number, step: 1 | -1): Stretch => {
    const { from, to } = sentenceWith(i);
    let at = i + step;
    while (from <= at && at < to && !laid[at]) at += step;
    return step > 0 ? { from: i + 1, to: at } : { from: at + 1, to: i };
  };
  /** Whether the readings have other words at a place; a clause or an item more is one that was left out. */
  const differ = (one: Stretch, two: Stretch): boolean => {
    if (isEmpty(one) && isEmpty(two)) return false;
    if (isEmpty(one)) return !headsClause(theirs[two.from]) && tells(theirs, two);
    if (isEmpty(two)) return !headsClause(own[one.from]) && tells(own, one);
    return !sameWording(own, one, theirs, two);
  };
  /** The sentences of the used reading that say something else at a place than a sentence of the other one laid on it. */
  const against = (sentence: Stretch): Stretch[] => {
    const found: Stretch[] = [];
    for (let from = sentence.from, to = from; from <= sentence.to; from = to + 1) {
      to = from;
      while (to < sentence.to && !isLaid(to)) to++;
      const [last, next] = [from > sentence.from ? linkOf(from - 1) : -1, to < sentence.to ? linkOf(to) : -1],
        sides = [last < 0 ? null : { i: last, only: beside(last, 1) }, next < 0 ? null : { i: next, only: beside(next, -1) }].filter((side) => side !== null),
        // What stands between two signs is beside both of them.
        places = sides.length > 1 && sides[0]!.only.to === next && last < next ? sides.slice(1) : sides,
        filled = places.filter(({ only }) => !isEmpty(only));
      if (filled.some(({ only }) => from < to && !differ(only, { from, to }))) continue;
      for (const { i, only } of filled.length ? filled : places) if (differ(only, { from, to })) found.push(sentenceWith(i));
    }
    return found;
  };

  let unlike: Stretch[] | null = null;
  /** The sentences of the used reading, and the cells of its tables, that nothing much was laid on. */
  const unlaid = (): Stretch[] => {
    if (unlike) return unlike;
    unlike = [];
    for (let i = 0; i < own.length && used[own[i]!.block]; i = lineAt(i).to) {
      const block = used[own[i]!.block]!,
        parts = isTable(block) ? cellsOf(own, lineAt(i), block) : sentencesAt(i);
      unlike.push(...parts.filter((one) => 2 * weightOf(own.slice(one.from, one.to).filter((_, n) => laid[one.from + n])) < size(own, one)));
    }
    return unlike;
  };
  /**
   * Those of them, on the same page or the one beside it, that read like a sentence of the other reading: it has the two
   * in another order, or each reading left out one of two that say the same under different clauses.
   */
  const farOff = ({ from, to }: Stretch): Stretch[] => {
    const { page } = other[theirs[from]!.block]!,
      words = theirs.slice(from, to);
    return unlaid().filter((one) => {
      const sign = own[one.from]!;
      if (Math.abs((used[sign.block]!.page ?? 0) - (page ?? 0)) > 1) return false;
      if (!(isArticle(sign) && isArticle(words[0]!) && sign.is === words[0]!.is) && !alike(own.slice(one.from, one.to), words)) return false;
      return !isUnderSame(one.from, from) || !sameWording(own, one, theirs, { from, to });
    });
  };
  /**
   * What the used reading has at the place of sentences that were not laid on any of it: it can be the same ones, read
   * very differently. The article with the same number is the same one, whatever it says. `isFree`: they are as long as
   * words of it that nothing was laid on, one cell in a row of a table.
   */
  type Beside = { one: Stretch; sameArticle: boolean; isFree: boolean };
  const besides = (piece: Stretch, alone: readonly Stretch[]): Beside[] => {
    const only = onlyAt(piece),
      heads = new Set(alone.flatMap(({ from }) => (isArticle(theirs[from]!) ? [theirs[from]!.is] : []))),
      within = ({ from, to }: Stretch) => ({ from: Math.max(from, only.from), to: Math.min(to, only.to) });
    const asLong = (part: Stretch, one: Stretch) => {
      const long = size(own, part);
      return (
        long > 1 &&
        alone.some((sentence) => isOneClause(sentence, one) && Math.min(long, size(theirs, sentence)) >= AS_LONG * Math.max(long, size(theirs, sentence)))
      );
    };
    /** The parts of a stretch that nothing was laid on. */
    const free = ({ from, to }: Stretch): Stretch[] => {
      const out: Stretch[] = [];
      for (let start = from, end = from; start < to; start = end + 1) {
        end = start;
        while (end < to && !laid[end]) end++;
        if (end > start) out.push({ from: start, to: end });
      }
      return out;
    };
    const found: Beside[] = [];
    for (let i = only.from; i < only.to; i = lineAt(i).to) {
      const line = within(lineAt(i));
      for (const one of sentencesAt(i)) {
        if (one.to <= only.from || only.to <= one.from) continue;
        const sameArticle = isArticle(own[one.from]!) && heads.has(own[one.from]!.is),
          isFree = free(within(one)).some((part) => asLong(part, one));
        if (sameArticle || isFree || asLong(line, one) || asLong(within(one), one)) found.push({ one, sameArticle, isFree });
      }
    }
    return found;
  };

  /** The signs a sentence of the other reading shares with one of the used one. */
  const sharedBy = (sentence: Stretch, one: Stretch): [i: number, j: number][] => {
    const out: [number, number][] = [];
    for (let j = sentence.from; j < sentence.to; j++) if (isLaid(j) && one.from <= linkOf(j) && linkOf(j) < one.to) out.push([linkOf(j), j]);
    return out;
  };
  /** Sentences of the used reading that the other one has there word for word: no other version of anything. */
  const matched = new Set<Stretch>();
  /** Whether a sentence begins a clause for which the used reading has words but not the number. */
  const leads = ({ from }: Stretch, version: Stretch | undefined): boolean =>
    headsClause(theirs[from]) && version !== undefined && !headsClause(own[version.from]);
  /**
   * What the used reading does not have in the same words where a piece stands: `rest`, in as few parts as have each
   * one place there. At another place it is the same sentence once more, under another article. `inBoth` are the signs of
   * those it has.
   */
  const without = (piece: Stretch): { rest: Stretch[]; inBoth: [i: number, j: number][] } => {
    const { from, to } = onlyAt(piece),
      rest: (Stretch & { isVersion: boolean })[] = [],
      inBoth: [number, number][] = [];
    if (!strict) return { rest: [piece], inBoth };
    for (const sentence of sentencesIn(theirs, piece, other)) {
      const versions = versionsOf(sentence),
        same = laidOn(sentence).find((one) => from <= one.from && one.to <= to && sameWording(own, one, theirs, sentence)),
        isVersion = versions.length > 0,
        first = theirs[sentence.from]!,
        last = rest.at(-1);
      if (same) {
        matched.add(same);
        inBoth.push(...sharedBy(sentence, same));
        continue;
      }
      // A table stays whole. In a paragraph an article is one part, and so are words the used reading has in some way.
      const goesOn =
        last?.to === sentence.from && (isTable(other[first.block]!) || !(isArticle(first) || leads(sentence, versions[0]) || isVersion !== last.isVersion));
      if (goesOn) last.to = sentence.to;
      else rest.push({ ...sentence, isVersion });
    }
    return { rest, inBoth };
  };

  /**
   * `versions`: the sentences some words of the other reading are another way to read. `doubts`: those that have other
   * words at a place, and what else can be meant by the same words; nothing may be concluded from these. `inBoth`: the
   * signs of the two that are the same there.
   */
  const counterparts = (piece: Stretch): { versions: Stretch[]; doubts: Stretch[]; inBoth: [i: number, j: number][] } => {
    const versions = new Set<Stretch>(),
      doubts = new Set<Stretch>(),
      inBoth: [number, number][] = [],
      seen = new Set<Stretch>(matched),
      alone: Stretch[] = [],
      /** Cells of a row that the used reading has in another order, or as lines. */
      cells: Stretch[] = [];
    for (const sentence of sentencesIn(theirs, piece, other)) {
      const found = laidOn(sentence),
        block = other[theirs[sentence.from]!.block]!;
      if (!found.length) alone.push(sentence);
      else if (isTable(block)) cells.push(...cellsOf(theirs, sentence, block).filter((cell) => !sharing(cell).size));
      for (const one of versionsOf(sentence)) versions.add(one);
      for (const one of found) {
        seen.add(one);
        inBoth.push(...sharedBy(sentence, one));
      }
      // The same words under another clause: one of the two readings has them at the wrong one, or each left them out once.
      if (strict) for (const one of found) if (!isUnderSame(one.from, sentence.from)) doubts.add(one);
      // What only stands at the same place as another clause is one that the other reading left out.
      for (const one of [...found.filter((version) => !sameWording(own, version, theirs, sentence)), ...(strict ? against(sentence) : [])])
        if (isOneClause(sentence, one) || readsLike(sentence, one)) doubts.add(one);
    }
    if (strict && alone.length) {
      // The used reading has these for other sentences of the other one.
      const paired = new Set(pairsAt(piece).map(({ version }) => version));
      for (const { one, sameArticle, isFree } of besides(piece, alone)) {
        if (seen.has(one) || (!sameArticle && !isFree && paired.has(one))) continue;
        doubts.add(one);
        if (sameArticle) versions.add(one);
      }
    }
    if (strict) for (const one of [...alone, ...cells].flatMap(farOff)) doubts.add(one);
    return { versions: [...versions], doubts: [...doubts], inBoth };
  };

  /**
   * The parts of a line of the other reading that are lines of their own in the used one, as two paragraphs or the rows
   * of a table are. Between two of them it is divided where a sentence begins. Without that the words there go with the
   * one that has something else at that end, and stand by themselves where the used reading has a line of its own there.
   */
  const segmentsOf = (line: Stretch): Stretch[] => {
    type Span = Stretch & { line: number };
    const shared = new Map<number, number>(),
      links: [j: number, i: number][] = [];
    for (let j = line.from; j < line.to; j++) {
      const i = linkOf(j);
      if (i < 0) continue;
      links.push([j, i]);
      shared.set(own[i]!.line, (shared.get(own[i]!.line) ?? 0) + theirs[j]!.weight);
    }
    if (shared.size < 2) return [line];
    const spans: Span[] = [];
    for (const [j, i] of links) {
      const at = own[i]!.line,
        weight = shared.get(at)!;
      if (weight < LEFT_OUT && weight < ONE_SENTENCE * size(own, lineAt(i))) continue;
      const before = spans.findIndex((span) => span.line === at);
      // Lines whose words are mixed are not told apart.
      if (before >= 0) spans.splice(before, spans.length, { line: at, from: spans[before]!.from, to: j + 1 });
      else spans.push({ line: at, from: j, to: j + 1 });
    }
    const cuts = new Set<number>(),
      begins = sentencesOf(theirs, line, other[theirs[line.from]!.block]!).map((sentence) => sentence.from);
    for (const [k, next] of spans.entries()) {
      const last = spans[k - 1];
      if (!last) continue;
      const between = begins.filter((j) => last.to <= j && j <= next.from);
      if (between.length) {
        cuts.add(Math.min(...between));
        cuts.add(Math.max(...between));
        continue;
      }
      const [end, start] = [linkOf(last.to - 1), linkOf(next.from)],
        isOpen = (i: number, at: number) => own[i]?.line === at && !confirmed(i),
        [tail, head] = [isOpen(end + 1, last.line), isOpen(start - 1, next.line)];
      let at = end + 1;
      while (at < start && (confirmed(at) || own[at]!.line === last.line || own[at]!.line === next.line)) at++;
      if (at < start || (head && !tail)) cuts.add(last.to);
      if (at < start || !(head && !tail)) if (!(head && tail) || next.from === last.to) cuts.add(next.from);
    }
    const out: Stretch[] = [];
    let from = line.from;
    for (const cut of [...cuts, line.to].sort((a, b) => a - b)) {
      if (cut > from) out.push({ from, to: cut });
      from = cut;
    }
    return out;
  };

  return { counterparts, without, leads, lineAt, otherwiseNumbered, pairsAt, segmentsOf, sentenceWith };
}
