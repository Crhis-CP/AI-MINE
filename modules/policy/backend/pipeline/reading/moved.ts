/**
 * Text that stands at another place in the other reading (TASK-1062). Pure. The lines of columns do, and page headers.
 * A single line may as well be two that read the same, of which each reading left one out: then both have to be shown,
 * so it takes some of them beside each other to say that they were moved.
 */
import type { Range } from "./lay.ts";
import { type Laid, type Line, linesOf } from "./lines.ts";
import { type Sign, weightOf } from "./signs.ts";

type Between = [from: number, to: number];
/** A piece both texts have, and which sign of the one is which of the other. */
export type Piece = { range: Range; pairs: [number, number][] };

/** So many lines, or parts of lines the rest of which stands elsewhere, are moved together. */
const LINES = 3,
  PARTS = 2;
/** So much of a page header is the page header. */
const HEADER = 0.8;

/** The pieces that stand within a line or two of each other in both texts, put together. */
function groupsOf({ a, b }: Laid, pieces: readonly Piece[]): Piece[][] {
  const lineOf = (signs: readonly Sign[], place: number) => signs[place]!.line,
    apart = (signs: readonly Sign[], [from, to]: Between, [start, end]: Between) =>
      Math.max(lineOf(signs, start) - lineOf(signs, to - 1), lineOf(signs, from) - lineOf(signs, end - 1)),
    near = ({ range: [a0, a1, b0, b1] }: Piece, { range: [a2, a3, b2, b3] }: Piece) => apart(a, [a0, a1], [a2, a3]) <= 2 && apart(b, [b0, b1], [b2, b3]) <= 2;
  const groups: Piece[][] = [];
  for (const piece of pieces) {
    const [joined, others] = [
      groups.filter((group) => group.some((one) => near(one, piece))),
      groups.filter((group) => !group.some((one) => near(one, piece))),
    ];
    groups.splice(0, groups.length, ...others, [piece, ...joined.flat()]);
  }
  return groups;
}

/** Takes the pairs of pieces back that may be two lines each; what is left were moved: the stretches of the two texts they take up. */
export function movedTogether(laid: Laid, pieces: readonly Piece[], body: number, part: number): Range[] {
  const { a, b, inB, inA } = laid,
    [own, theirs] = [linesOf(a), linesOf(b)];
  const weightOfPiece = ({ pairs }: Piece) => weightOf(pairs.map(([i]) => a[i]!)),
    linesAt = ({ pairs }: Piece): [Line, Line] => [own.get(a[pairs[0]![0]]!.line)!, theirs.get(b[pairs[0]![1]]!.line)!],
    pairedIn = (signs: readonly Sign[], pairs: Int32Array, { from, to }: Line) => weightOf(signs.slice(from, to).filter((_, n) => pairs[from + n]! >= 0));
  const isHeader = (piece: Piece) => weightOfPiece(piece) >= HEADER * Math.min(...linesAt(piece).map((line) => line.weight));
  /** Whether a line it stands in is paired in another part as well, and so holds more than this piece. */
  const isPart = (piece: Piece): boolean => {
    const [one, two] = linesAt(piece);
    return Math.max(pairedIn(a, inB, one), pairedIn(b, inA, two)) >= weightOfPiece(piece) + part;
  };
  const isMoved = (group: readonly Piece[]): boolean =>
    [a, b].some((signs, k) => new Set(group.flatMap(({ pairs }) => pairs.map((pair) => signs[pair[k]!]!.line))).size >= LINES) ||
    group.filter(isPart).length >= PARTS;

  const inText = pieces.filter(({ range }) => range[0] < body),
    groups = [...groupsOf(laid, inText), ...pieces.filter(({ range }) => range[0] >= body).map((piece) => [piece])],
    settled = groups.map((group) => ({ group, moved: group[0]!.range[0] < body ? isMoved(group) : isHeader(group[0]!) }));
  for (const [i, j] of settled.filter((one) => !one.moved).flatMap(({ group }) => group.flatMap((piece) => piece.pairs))) {
    inB[i] = -1;
    inA[j] = -1;
  }
  return settled
    .filter((one) => one.moved)
    .map(({ group }) => {
      const at = (side: 0 | 1 | 2 | 3) => group.map(({ range }) => range[side]);
      return [Math.min(...at(0)), Math.max(...at(1)), Math.min(...at(2)), Math.max(...at(3))];
    });
}
