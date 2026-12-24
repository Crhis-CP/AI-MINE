/**
 * Whether a sentence of ours gives a number to the wrong one of the things that have one (TASK-1064): “露天开采每平方米
 * 8 元” where open pits pay 12 yuan and underground mines pay 8. Pure. It does where another row of the text it is from has
 * what we say the number is of, and every row that has the number does not. What is told in quite other words cannot be
 * judged so, and is left to the one who reads both.
 */
import { type Amount, unfounded } from "../../core/amounts.ts";
import { type Count, type Row, rowsIn } from "./numbered-rows.ts";

const plain = ({ unit, side, ...one }: Count): Amount => ({ ...one, unit: unit === "date" ? unit : null }),
  /** “6个月以上” is not the number of those who have “6个月以下”. */
  opposed = (one: Count, other: Count) => !!one.side && !!other.side && one.side !== other.side,
  holds = (row: Row, wanted: readonly Count[]) =>
    wanted.every((one) => {
      const same = row.amounts.filter((other) => other.unit === one.unit && !opposed(one, other));
      return unfounded([plain(one)], same.map(plain)) === null;
    });
/** Told in quite other words, a clause may still share a word or two with somebody else's: so many of its words are no chance. */
const noChance = (words: number) => (words === 1 ? 1 : Math.min(4, Math.max(2, Math.ceil(words / 2))));
type Said = {
  /** What surely belongs to the number, and all that is said around it. */
  near: ReadonlySet<string>;
  around: ReadonlySet<string>;
};
/** Whether what we say the number is of is this row rather than that one. `right`: a word right before our number is right before that of the row. */
function fitsBetter(row: Row, than: Row, { near, around }: Said, right: boolean): boolean {
  let here = 0,
    both = 0;
  for (const word of near) {
    const its = than.all.has(word);
    if (!row.all.has(word)) {
      if (its) return false;
    } else if (its) both++;
    else here++;
  }
  if (here) return both > 0 || right || here >= noChance(near.size);
  // “矿长” and “副矿长”: all that this one is of is said, and what the other has besides is not.
  const { label } = row;
  return label.size > 0 && [...label].every((word) => near.has(word)) && [...than.label].some((word) => !around.has(word) && !row.all.has(word));
}

/** The clause of the line that does so. */
export function givenToAnother(line: string, known: readonly Row[]): string | null {
  for (const { amounts, near, before, around } of rowsIn(line).flatMap(({ clauses, all }) => clauses.map((clause) => ({ ...clause, around: all })))) {
    const [{ unit, from: start, to: end }] = amounts as [Count, ...Count[]],
      said = { near: new Set(near), around },
      right = ({ clauses }: Row) => clauses.some((one) => one.amounts[0]!.unit === unit && one.before.some((word) => before.includes(word))),
      // “2 万到 5 万元” go together; a list of numbers that no single row has says nothing of whose each is.
      kind = known.filter((row) => row.amounts.some((one) => one.unit === unit)),
      its = kind.filter((row) => holds(row, amounts)),
      others = kind.filter((row) => !holds(row, amounts));
    if (its.length && its.every((own) => others.some((other) => fitsBetter(other, own, said, right(other))))) {
      const from = line.slice(0, start).search(/[^。；;，,\n]*$/u),
        rest = line.slice(end).search(/[。；;，,\n]/u);
      return line.slice(from, rest < 0 ? undefined : end + rest).trim();
    }
  }
  return null;
}
