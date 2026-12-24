/**
 * Two stretches laid beside each other sign by sign (TASK-1062). Pure. What the pairs mean is said in align.ts; here is
 * only the comparing, fast enough for a text of a hundred pages.
 */
import type { Sign } from "./signs.ts";

/** Texts up to this many signs each are compared sign by sign, larger ones first by the words that stand once in each. */
const WINDOW = 600;
/** Signs in a row that hardly stand in two places by chance. */
const GRAM = 12;
/** Runs of `size` signs that stand exactly once in both texts, in the longest order the two have in common. */
function anchors(a: string, b: string, [a0, a1, b0, b1]: Range, size: number): [number, number][] {
  const inA = new Map<string, number>(),
    inB = new Map<string, number>();
  for (let i = a0; i + size <= a1; i++) {
    const gram = a.slice(i, i + size);
    inA.set(gram, inA.has(gram) ? -1 : i);
  }
  for (let j = b0; j + size <= b1; j++) {
    const gram = b.slice(j, j + size);
    if ((inA.get(gram) ?? -1) >= 0) inB.set(gram, inB.has(gram) ? -1 : j);
  }
  const once = [...inB].flatMap(([gram, j]): [number, number][] => (j < 0 ? [] : [[inA.get(gram)!, j]])).sort((x, y) => x[0] - y[0]);
  // The longest increasing run of places in b.
  const ends: number[] = [],
    before = new Int32Array(once.length).fill(-1);
  for (const [k, [, j]] of once.entries()) {
    let low = 0,
      high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (once[ends[middle]!]![1] < j) low = middle + 1;
      else high = middle;
    }
    if (low) before[k] = ends[low - 1]!;
    ends[low] = k;
  }
  const chain: [number, number][] = [];
  for (let k = ends.at(-1) ?? -1; k >= 0; k = before[k]!) chain.push(once[k]!);
  return chain.reverse();
}

/** A stretch of the one text and the one of the other text that it is laid beside. */
export type Range = [a0: number, a1: number, b0: number, b1: number];
/** Pairs the signs of two stretches in their order; `alike` pairs two different quantities, which stand in the same place. */
export function lay(a: string, b: string, alike: (i: number, j: number) => boolean, range: Range, pairs: Int32Array): void {
  let [a0, a1, b0, b1] = range;
  while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs[a0++] = b0++;
  while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) pairs[--a1] = --b1;
  const rows = a1 - a0,
    columns = b1 - b0;
  if (!rows || !columns) return;
  if (rows * columns > WINDOW * WINDOW) {
    const chain = [GRAM, GRAM / 2].reduce<[number, number][]>((found, size) => (found.length ? found : anchors(a, b, [a0, a1, b0, b1], size)), []);
    let [i, j] = [a0, b0];
    for (const [x, y] of chain.length ? [...chain, [a1, b1] as const] : []) {
      lay(a, b, alike, [i, x, j, y], pairs);
      [i, j] = [x, y];
    }
    // Text that says the same again and again has no such words: it is compared piece by piece from its beginning.
    for (let pieces = chain.length ? 0 : 4 * Math.ceil(Math.max(rows, columns) / WINDOW); pieces; pieces--) {
      const [end, last] = [Math.min(i + WINDOW, a1), Math.min(j + WINDOW, b1)];
      lay(a, b, alike, [i, end, j, last], pairs);
      if (end === a1 || last === b1) return;
      // The next piece begins behind the last words that are the same in both.
      let run = 0,
        next = end;
      for (; next > i && run < GRAM; next--) run = pairs[next - 1]! >= 0 && (!run || pairs[next]! === pairs[next - 1]! + 1) ? run + 1 : 0;
      if (run < GRAM) return;
      [i, j] = [next + GRAM, pairs[next + GRAM - 1]! + 1];
    }
    return;
  }
  const wide = columns + 1,
    steps = new Uint8Array((rows + 1) * wide);
  let above = new Int32Array(wide);
  for (let i = 1; i <= rows; i++) {
    const row = new Int32Array(wide);
    for (let j = 1; j <= columns; j++) {
      // What goes on from the sign before is worth more than the same letter somewhere in the line.
      const goesOn = i > 1 && j > 1 && a[a0 + i - 2] === b[b0 + j - 2],
        same = a[a0 + i - 1] === b[b0 + j - 1] ? (goesOn ? 4 : 3) : alike(a0 + i - 1, b0 + j - 1) ? 1 : 0,
        both = same ? above[j - 1]! + same : -1;
      const best = Math.max(above[j]!, row[j - 1]!, both);
      row[j] = best;
      steps[i * wide + j] = best === both ? 1 : best === above[j] ? 2 : 3;
    }
    above = row;
  }
  for (let i = rows, j = columns; i && j; ) {
    const step = steps[i * wide + j];
    if (step === 1) pairs[a0 + --i] = b0 + --j;
    else if (step === 2) i--;
    else j--;
  }
}

/** One character for each sign of two texts, so that whole stretches compare as text. */
export function codesOf(...texts: (readonly Sign[])[]): string[] {
  const names = new Map<string, string>();
  const code = (sign: Sign) => {
    if (sign.is.length === 1 && (!sign.number || /\p{L}/u.test(sign.is))) return sign.is;
    const known = names.get(sign.is);
    if (known) return known;
    const fresh = String.fromCharCode(0xe000 + (names.size % 6_000));
    names.set(sign.is, fresh);
    return fresh;
  };
  return texts.map((signs) => signs.map(code).join(""));
}
