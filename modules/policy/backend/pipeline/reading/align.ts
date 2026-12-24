/**
 * Two texts laid side by side (TASK-1062). Pure. It says which sign of one text is which sign of the other, whatever
 * their layout: the lines both have divide the two (landmarks.ts), and what stands between is compared sign by sign.
 * Text that was moved (columns, page headers) is found where it went; which lines are the same line at all is settled
 * last (lines.ts).
 */
import { landmarks } from "./landmarks.ts";
import { codesOf, lay, type Range } from "./lay.ts";
import { type Laid, linesOf, pairShortLines, partLines, slideToWhole } from "./lines.ts";
import { movedTogether, type Piece } from "./moved.ts";
import type { Sign } from "./signs.ts";
import type { Stretch } from "./wording.ts";

/** So much has to agree in one piece before it counts: at the same place, and anywhere else. */
const FIRM = 6,
  FIRM_ELSEWHERE = 16;

type Run = { a0: number; a1: number; b0: number; b1: number; weight: number };
/** Without the pieces that agree by chance: a few letters, or a word between two longer stretches that do not agree. */
function withoutIslands(runs: Run[], firm: number, [a0, a1, b0, b1]: Range): Run[] {
  const kept: Run[] = [],
    pieces = runs.filter((run) => run.weight >= firm);
  for (const [k, run] of pieces.entries()) {
    const before = kept.at(-1),
      after = pieces[k + 1];
    const gap = Math.min(Math.max(run.a0 - (before?.a1 ?? a0), run.b0 - (before?.b1 ?? b0)), Math.max((after?.a0 ?? a1) - run.a1, (after?.b0 ?? b1) - run.b1));
    if (run.weight >= gap) kept.push(run);
  }
  return kept;
}

export type Alignment = Pick<Laid, "inB" | "inA"> & {
  /** Where in `a` the words that stand at a place of `b` can stand in another order. */
  around: (place: number) => Stretch[];
  /** Where in `a` a sign of `b` was laid before their lines were found to be two; −1 where it was not. */
  was: Int32Array;
};
/**
 * For every sign of `a` the place of the same sign in `b`, and the other way round; −1 where there is none. Two
 * different quantities in one place are a pair as well. The first `body` signs of `a` are its text, the others its page
 * headers. `strict`: neither text is certain (lines.ts).
 */
export function sideBySide(a: readonly Sign[], b: readonly Sign[], body: number, strict: boolean): Alignment {
  const codes = codesOf(a, b) as [string, string],
    inB = new Int32Array(a.length).fill(-1),
    inA = new Int32Array(b.length).fill(-1),
    laid: Laid = { a, b, inB, inA };
  const own = [...linesOf(a).values()],
    theirs = [...linesOf(b).values()];
  const pair = (i: number, j: number) => {
    inB[i] = j;
    inA[j] = i;
  };
  const quantities = (i: number, j: number) => a[i]!.number === "quantity" && b[j]!.number === "quantity";
  /** The pieces two stretches have in common: `at` says where a place of the stretch is in the text, −1 for a mark between two. */
  const runsOf = (found: Int32Array, [a0, a1]: Range, [atA, atB]: [(i: number) => number, (j: number) => number]): Run[] => {
    const runs: Run[] = [];
    for (let i = a0; i < a1; i++) {
      if (found[i]! < 0) continue;
      const last = runs.at(-1),
        // One sign that differs does not end a piece both have.
        goesOn = last && i - last.a1 <= 1 && found[i]! - last.b1 === i - last.a1;
      const run = goesOn ? last : { a0: i, a1: i, b0: found[i]!, b1: found[i]!, weight: 0 };
      if (!goesOn) runs.push(run);
      if (a[atA(i)]?.is === b[atB(found[i]!)]?.is) run.weight += a[atA(i)]?.weight ?? 0;
      run.a1 = i + 1;
      run.b1 = found[i]! + 1;
    }
    return runs;
  };

  const marks = landmarks(
      laid,
      codes,
      own.filter((line) => line.to <= body),
      theirs,
    ),
    found = new Int32Array(a.length).fill(-1),
    gaps: Range[] = [];
  let [i0, j0] = [0, 0];
  for (const [a0, a1, b0, b1] of [...marks, [body, body, b.length, b.length] as Range]) {
    const gap: Range = [i0, a0, j0, b0];
    lay(...codes, quantities, gap, found);
    for (const run of withoutIslands(runsOf(found, gap, [(i) => i, (j) => j]), FIRM, gap))
      for (let i = run.a0; i < run.a1; i++) if (found[i]! >= 0) pair(i, found[i]!);
    lay(...codes, () => false, [a0, a1, b0, b1], inB);
    for (let i = a0; i < a1; i++) if (inB[i]! >= 0) inA[inB[i]!] = i;
    gaps.push(gap, [a0, a1, b0, b1]);
    [i0, j0] = [a1, b1];
  }
  // Of the words both have at a place the first or the last sign can have been laid on a like one further off: "a)" on the "a" before it.
  const beside = (i: number, step: 1 | -1): void => {
    const j = inB[i]!,
      [one, two] = [a[i + step], b[j + step]];
    if (j < 0 || !one || one.is !== two?.is || inB[i + step]! >= 0 || inA[j + step]! >= 0) return;
    if (one.line === a[i]!.line && two.line === b[j]!.line) pair(i + step, j + step);
  };
  for (let i = 0; i < body - 1; i++) beside(i, 1);
  for (let i = body - 1; i > 0; i--) beside(i, -1);

  /** What is not paired yet, with a mark of its own where it was not in one piece. */
  const rest = (text: string, pairs: Int32Array, mark: string) => {
    let words = "";
    const at: number[] = [];
    for (let i = 0; i < text.length; i++) {
      if (pairs[i]! >= 0) continue;
      if (at.length && at.at(-1) !== i - 1) {
        words += mark;
        at.push(-1);
      }
      words += text[i];
      at.push(i);
    }
    return { words, at };
  };
  /** What stands at another place in the other text. */
  const pieces: Piece[] = [];
  for (let pass = 0, added = 1; pass < 8 && added; pass++) {
    const left = rest(codes[0], inB, "\u0001"),
      right = rest(codes[1], inA, "\u0002"),
      range: Range = [0, left.at.length, 0, right.at.length],
      places = new Int32Array(left.at.length).fill(-1);
    lay(left.words, right.words, () => false, range, places);
    added = 0;
    for (const { a0, a1, b0, b1 } of withoutIslands(runsOf(places, range, [(i) => left.at[i]!, (j) => right.at[j]!]), FIRM_ELSEWHERE, range)) {
      const pairs: [number, number][] = [];
      for (let i = a0; i < a1; i++) if (places[i]! >= 0) pairs.push([left.at[i]!, right.at[places[i]!]!]);
      pieces.push({ range: [left.at[a0]!, left.at[a1 - 1]! + 1, right.at[b0]!, right.at[b1 - 1]! + 1], pairs });
      for (const [i, j] of pairs) pair(i, j);
      added++;
    }
  }
  const was = new Int32Array(b.length).fill(-1);
  /** Keeps in mind which pairs were taken apart. */
  const parting = <T>(take: () => T): T => {
    const before = inA.slice(),
      out = take();
    for (const [j, i] of before.entries()) if (i >= 0 && inA[j]! < 0) was[j] = i;
    return out;
  };
  const moved = strict ? parting(() => movedTogether(laid, pieces, body, FIRM_ELSEWHERE)) : [];
  slideToWhole(b, inA, inB);
  slideToWhole(a, inB, inA);
  pairShortLines(a, b, inB, inA);
  parting(() => partLines(laid, strict));
  const headers = { from: body, to: a.length };
  return {
    inB,
    inA,
    was,
    around: (place) =>
      strict
        ? [...[...gaps, ...moved].filter(([, , from, to]) => from <= place && place < to).map(([from, to]) => ({ from, to })), headers]
        : [{ from: 0, to: a.length }],
  };
}
