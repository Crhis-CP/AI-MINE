/**
 * Which lines of two readings are the same line (TASK-1062). Pure. The letters alone do not say it: two clauses of one
 * law have half of their words in common, and where each reading left out another one of them, the letters of the one
 * are laid on the other. A line is a paragraph, a clause or a row of a table.
 */
import { headsClause, type Sign, weightOf } from "./signs.ts";
import { misread, oneWord, type Stretch, tellingOf, type Vocabulary } from "./wording.ts";

/** Letters two texts have in common in the same order. */
function inCommon(a: string, b: string): number {
  let above = new Uint16Array(b.length + 1);
  for (const letter of a) {
    const row = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) row[j] = letter === b[j - 1] ? above[j - 1]! + 1 : Math.max(above[j]!, row[j - 1]!);
    above = row;
  }
  return above[b.length]!;
}
/** Longer stretches the two readings had no piece of in common are not one stretch read twice. */
const COMPARED = 1_500;
export const lettersOf = (signs: readonly Sign[]) => signs.map((sign) => sign.letters ?? sign.is).join("");
/** The same words read a little differently, "noviembre" and "noviernbre", and not other words: Latin letters are few, half of them any two words share. */
export function alike(a: readonly Sign[], b: readonly Sign[]): boolean {
  const [one, two] = [lettersOf(a), lettersOf(b)],
    longer = Math.max(one.length, two.length);
  if (!longer || longer > COMPARED) return false;
  const common = inCommon(one, two);
  return common >= 0.7 * longer || (longer - common <= 2 && 2 * common >= longer);
}

/**
 * Where what only `b` has begins like what follows it, or ends like what stands before it, its letters can be laid on
 * either. What is missing is then the whole line, or the whole word, not the end of the one and the beginning of the
 * other: "no" before "necesita", not "on".
 */
function slide(b: readonly Sign[], inA: Int32Array, inB: Int32Array, fits: (from: number, to: number) => boolean): void {
  const move = (from: number, to: number) => {
    inA[to] = inA[from]!;
    inB[inA[to]!] = to;
    inA[from] = -1;
  };
  for (let from = 0, to = 0; from < b.length; from = to + 1) {
    to = from;
    while (to < b.length && inA[to]! < 0) to++;
    if (to === from || fits(from, to)) continue;
    const back = (n: number) => from - n >= 0 && inA[from - n]! >= 0 && b[from - n]!.is === b[to - n]!.is,
      on = (n: number) => to + n < b.length && inA[to + n]! >= 0 && b[to + n]!.is === b[from + n]!.is;
    let steps = 1;
    while (back(steps) && !fits(from - steps, to - steps)) steps++;
    if (back(steps)) {
      for (let n = 1; n <= steps; n++) move(from - n, to - n);
      continue;
    }
    steps = 0;
    while (on(steps) && !fits(from + steps + 1, to + steps + 1)) steps++;
    if (!on(steps)) continue;
    for (let n = 0; n <= steps; n++) move(to + n, from + n);
    to += steps + 1;
  }
}
/** Moves what only one of the texts has to where a line begins, or at least a word. */
export function slideToWhole(b: readonly Sign[], inA: Int32Array, inB: Int32Array): void {
  slide(b, inA, inB, (from) => b[from - 1]?.line !== b[from]?.line);
  slide(b, inA, inB, (from, to) => !oneWord(b[from - 1], b[from]) && !oneWord(b[to - 1], b[to]));
}

export type Line = Stretch & { weight: number };
/** The lines of a text by their number; those without a sign are not among them. */
export function linesOf(signs: readonly Sign[]): Map<number, Line> {
  const out = new Map<number, Line>();
  for (const [i, { line, weight }] of signs.entries()) {
    const own = out.get(line);
    if (own) {
      own.to = i + 1;
      own.weight += weight;
    } else out.set(line, { from: i, to: i + 1, weight });
  }
  return out;
}

/** The signs two short lines have in the same order; two different quantities in one place are a pair as well. */
function inOrder(a: readonly Sign[], b: readonly Sign[]): [number, number][] {
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  const worth = (x: Sign, y: Sign) => (x.is === y.is ? 2 : x.number === "quantity" && y.number === "quantity" ? 1 : 0);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      const both = worth(a[i]!, b[j]!);
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, both && both + best[i + 1]![j + 1]!);
    }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const both = worth(a[i]!, b[j]!);
    if (both && best[i]![j] === both + best[i + 1]![j + 1]!) out.push([i++, j++]);
    else if (best[i]![j] === best[i + 1]![j]) i++;
    else j++;
  }
  return out;
}
/** Up to this many signs a line may have no piece in common that proves it, "Oro 5%". */
const SHORT = 60;
/** Lines without a sign in common so far that stand between the same neighbours and read alike are one line. */
export function pairShortLines(a: readonly Sign[], b: readonly Sign[], inB: Int32Array, inA: Int32Array): void {
  const free = (lines: Map<number, Line>, pairs: Int32Array) =>
    [...lines.values()].filter(({ from, to }) => to - from <= SHORT && pairs.subarray(from, to).every((pair) => pair < 0));
  const own = free(linesOf(a), inB);
  if (!own.length) return;
  // Where in `a` the signs behind a line go on.
  const next = new Int32Array(b.length + 1).fill(a.length);
  for (let j = b.length - 1; j >= 0; j--) next[j] = inA[j]! >= 0 ? inA[j]! : next[j + 1]!;
  let low = -1,
    seen = 0;
  for (const line of free(linesOf(b), inA)) {
    for (; seen < line.from; seen++) if (inA[seen]! >= 0) low = inA[seen]!;
    const high = next[line.to]!,
      theirs = b.slice(line.from, line.to),
      words = lettersOf(theirs);
    const beside = own.filter(({ from, to }) => from > low && to <= high && inB[from]! < 0);
    const twin = beside.find(({ from, to }) => lettersOf(a.slice(from, to)) === words) ?? beside.find(({ from, to }) => alike(a.slice(from, to), theirs));
    if (!twin) continue;
    for (const [i, j] of inOrder(a.slice(twin.from, twin.to), theirs)) {
      inB[twin.from + i] = line.from + j;
      inA[line.from + j] = twin.from + i;
    }
  }
}

/** With a smaller share of the shorter one in common two lines are two lines that have some words in common. */
const SAME_LINE = 0.6;
/** So much in one piece is part of one line which the two texts divide differently, as they do with columns. */
const ONE_PIECE = 40;
/** So much of a line in one piece is the line. */
const BROKEN_OFF = 0.8;
/** Lines with so much in common are one paragraph, whatever else differs in it: up to one number for every so much. */
export const SURE = 120;
/** With so much in common a line that has more at its beginning or its end is the same line, broken off in the other text. */
const GOES_ON = 24;
/** So much more in one reading is no slip of the other but words it left out: a few characters, or a word. */
export const LEFT_OUT = 8;
/** The most two lines have in common in one piece, a single sign that differs not counted; `at` is where it is in both. */
function longestPiece(places: readonly number[], inA: Int32Array, b: readonly Sign[]) {
  let longest = { weight: 0, from: -1, to: -1 },
    run = longest;
  for (const j of places) {
    const goesOn = run.to >= 0 && j - run.to <= 2 && inA[j]! - inA[run.to]! === j - run.to;
    run = { weight: (goesOn ? run.weight : 0) + b[j]!.weight, from: goesOn ? run.from : j, to: j };
    if (run.weight > longest.weight) longest = run;
  }
  return longest;
}

/** Two texts and which sign of the one is which sign of the other so far. */
export type Laid = { a: readonly Sign[]; b: readonly Sign[]; inB: Int32Array; inA: Int32Array; known: Vocabulary };
/**
 * Whether two lines say the same in the same words, but for letters misread, for numbers, and for what one of them has
 * more at its beginning or its end. `places` are the signs of the one that are paired with signs of the other.
 */
export function sameWords({ a, b, inB, inA, known }: Laid, places: readonly number[], one: Line, two: Line): boolean {
  const same = places.filter((j) => a[inA[j]!]!.is === b[j]!.is),
    equal = weightOf(same.map((j) => b[j]!));
  const open = (signs: readonly Sign[], others: readonly Sign[], pairs: Int32Array, at: number) => pairs[at]! < 0 || others[pairs[at]!]!.is !== signs[at]!.is;
  /** What of a stretch is in no other line of the other text: all of it, or its beginning and its end. */
  const free = (signs: readonly Sign[], others: readonly Sign[], pairs: Int32Array, { from, to }: Stretch) => {
    let [end, start] = [from, to];
    while (end < to && open(signs, others, pairs, end)) end++;
    while (start > from && open(signs, others, pairs, start - 1)) start--;
    return { whole: end === to, first: { from, to: end }, last: { from: start, to } };
  };
  const isNumber = (signs: readonly Sign[], { from, to }: Stretch) => to - from === 1 && signs[from]!.number === "quantity";
  const agree = (mine: Stretch, theirs: Stretch, edge: boolean): boolean => {
    if (isNumber(a, mine) && isNumber(b, theirs)) return true;
    // The number of a clause that only one of the readings shows makes no other clause of it.
    const [x, y] = [mine, theirs].map(({ from, to }, k) => ({ from: to - from === 1 && headsClause([a, b][k]![from]) ? to : from, to })) as [Stretch, Stretch];
    if (x.to === x.from && y.to === y.from) return true;
    const [more, signs] = x.to === x.from ? [y, b] : [x, a];
    if (edge && equal >= GOES_ON && (x.to === x.from || y.to === y.from))
      return weightOf(signs.slice(more.from, more.to)) >= LEFT_OUT || !tellingOf(signs, more).length || !!signs[more.from]?.number;
    return misread(a, x, b, y, known);
  };
  for (let k = 0; k <= same.length; k++) {
    const [j0, j1] = [k ? same[k - 1]! + 1 : two.from, k < same.length ? same[k]! : two.to],
      [i0, i1] = [k ? inA[same[k - 1]!]! + 1 : one.from, k < same.length ? inA[same[k]!]! : one.to];
    if (k && k < same.length && i1 === i0 && j1 === j0) continue;
    const [mine, theirs] = [free(a, b, inB, { from: i0, to: Math.max(i0, i1) }), free(b, a, inA, { from: j0, to: j1 })],
      edge = !k || k === same.length;
    if (!edge && mine.whole && theirs.whole) {
      if (!agree(mine.first, theirs.first, false)) return false;
    } else if ((k && !agree(mine.first, theirs.first, true)) || (k < same.length && !agree(mine.last, theirs.last, true))) return false;
  }
  return true;
}

/**
 * Lines that are not the same line are no pair, whatever words they share: then each text lacks one of the two, and
 * neither says anything about the numbers of the other one. `strict`: neither text is certain, so a line that differs
 * in more than how its letters were read is two lines, both of which the reader has to see. Returns the lines of `b`
 * that read much like the one of `a` they were parted from: they can be the same line in another way to read it.
 */
export function partLines(laid: Laid, strict: boolean): Map<number, number> {
  const { a, b, inB, inA } = laid,
    [own, theirs] = [linesOf(a), linesOf(b)],
    lines = (b.at(-1)?.line ?? 0) + 1;
  const same = (j: number) => a[inA[j]!]?.is === b[j]!.is,
    shared = Map.groupBy(
      [...b.keys()].filter((j) => inA[j]! >= 0),
      (j) => a[inA[j]!]!.line * lines + b[j]!.line,
    );
  /** Whether most of a line is in the other text, in whatever lines. */
  const paired = (signs: readonly Sign[], pairs: Int32Array, { from, to, weight }: Line) =>
    2 * weightOf(signs.slice(from, to).filter((_, n) => pairs[from + n]! >= 0)) >= weight;
  const holds = (places: readonly number[], one: Line, two: Line): boolean => {
    const [x, y] = [a[one.from]!, b[two.from]!],
      equal = weightOf(places.filter(same).map((j) => b[j]!)),
      shorter = Math.min(one.weight, two.weight);
    // Two clauses with different numbers are one clause only where all the rest is the same, and there is enough of it.
    if (headsClause(x) && headsClause(y) && x.is !== y.is && b[inB[one.from]!]?.is !== x.is && !same(two.from))
      return equal >= Math.max(one.weight - x.weight, two.weight - y.weight) && (!strict || equal >= ONE_PIECE);
    if (strict) {
      const others = places.filter((j) => !same(j)).length;
      if (equal < SURE * others && (others > 1 || !sameWords(laid, places, one, two))) return false;
      if (equal < SURE && !sameWords(laid, places, one, two)) return false;
    }
    const piece = longestPiece(places, inA, b);
    if (piece.weight >= ONE_PIECE) return true;
    if (equal < SAME_LINE * shorter) return false;
    // A heading has its words from the clause below it. A line that broke off is the beginning or the end of the whole one.
    if (paired(a, inB, one) && paired(b, inA, two)) return true;
    const begins = inA[piece.from]! - one.from <= 1 && piece.from - two.from <= 1,
      ends = one.to - inA[piece.to]! <= 2 && two.to - piece.to <= 2;
    return piece.weight >= BROKEN_OFF * shorter && (begins || ends);
  };
  // What holds is told by all lines together, so it is settled for every pair before the first one is taken apart.
  const parted = [...shared.values()].filter((places) => !holds(places, own.get(a[inA[places[0]!]!]!.line)!, theirs.get(b[places[0]!]!.line)!));
  const alike = new Map<number, number>();
  for (const places of parted) {
    const [one, two] = [own.get(a[inA[places[0]!]!]!.line)!, theirs.get(b[places[0]!]!.line)!];
    if (weightOf(places.filter(same).map((j) => b[j]!)) >= SAME_LINE * Math.max(one.weight, two.weight)) alike.set(b[two.from]!.line, a[one.from]!.line);
  }
  for (const j of parted.flat()) {
    inB[inA[j]!] = -1;
    inA[j] = -1;
  }
  return alike;
}
