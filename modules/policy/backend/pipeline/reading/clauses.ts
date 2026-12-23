/**
 * Where clauses begin, in which order lines stand that only one of two readings has, and which clause they belong to (TASK-1062). Pure. Both
 * readings can have left out lines at one place: then the one has "第三十三条" there, and the other "（一）" and "（二）". How
 * they go together say their numbers and what stands before them in their own reading, as far as anything does.
 */
import { headsClause, LEVELS, type Sign } from "./signs.ts";

const DIGITS = "零一二三四五六七八九",
  LETTERS = "abcdefghijklmnñopqrstuvwxyz",
  ROMANS: Record<string, number> = { i: 1, v: 5, x: 10 };
function chineseValue(numeral: string): number {
  let total = 0,
    digit = 0;
  for (const char of numeral.replaceAll("〇", "零")) {
    const unit = { 十: 10, 百: 100, 千: 1_000 }[char];
    if (unit) total += (digit || 1) * unit;
    digit = unit ? 0 : DIGITS.indexOf(char);
  }
  return total + digit;
}
/** The number a clause has, by each way of counting it can belong to: "(v)" is the fifth one, or the one after "(u)". */
function clauseNumbers(sign: Sign | undefined): { figure?: number; letter?: number; roman?: number } {
  if (!headsClause(sign)) return {};
  const numeral = sign!.is.replace(/^(?:第|art)|[编章节条款项目]$/gu, "");
  if (/^\d+$/u.test(numeral)) return { figure: Number(numeral) };
  if (/^\p{Script=Han}+$/u.test(numeral)) return { figure: chineseValue(numeral) };
  const values = [...numeral].map((letter) => ROMANS[letter] ?? 0);
  return {
    ...(numeral.length === 1 ? { letter: LETTERS.indexOf(numeral) } : {}),
    // Between two clauses that count this way: "TÍTULO II" is no clause.
    ...(values.every(Boolean) ? { roman: values.reduce((sum, value, k) => sum + (value < (values[k + 1] ?? 0) ? -value : value), 0) } : {}),
  };
}
const LETTERED = LEVELS.length - 1;
/** Whether it is only a number, as the items of a list have, and not the word for a clause with it. */
const isItem = (sign: Sign): boolean => sign.level! >= LEVELS.length - 5;
export const isArticle = (sign: Sign): boolean => headsClause(sign) && !isItem(sign);
/** Whether a clause has the number a list begins with: 1, a, i. */
const isFirst = (sign: Sign) => {
  const { figure, letter, roman } = clauseNumbers(sign);
  return figure === 1 || letter === 0 || roman === 1;
};
/** By how much the number of one clause is above that of another one which counts the same way; null when they do not. */
function countedFrom(x: Sign, y: Sign | undefined): number | null {
  if (!headsClause(y) || x.level !== y!.level) return null;
  const [one, two] = [clauseNumbers(x), clauseNumbers(y)];
  for (const way of ["figure", "letter", "roman"] as const) if (one[way] !== undefined && two[way] !== undefined) return two[way] - one[way];
  return null;
}
/** Whether a line can be a part of the clause another one begins: words without a number, or a clause further down. */
export function canBelongTo(line: Sign, clause: Sign): boolean {
  if (!headsClause(clause)) return false;
  // Figures can stand under letters as well as letters under figures.
  return !headsClause(line) || line.level! > clause.level! || (clause.level === LETTERED && isItem(line) && line.level !== LETTERED);
}

const NUMERAL = String.raw`[零〇一二三四五六七八九十百千\d]+`,
  ARTICLE = String.raw`(?:ART[ÍI]CULO|Art[íi]culo|ART\.|Art\.)\s*(?:N[°º]\s*)?\d{1,4}`,
  REFERENCE = String.raw`\s*[的规款项中至、，。；：及和或与所前后第]`;
/** Where an article or a chapter begins in the midst of a line: written as only its beginning is, or behind the end of a sentence. */
const CLAUSE_WITHIN = new RegExp(
  [
    String.raw`(?<![:：]\s*["“«]?\s*)(?:第\s*${NUMERAL}\s*条(?:之${NUMERAL})?(?=\s)(?!${REFERENCE})|(?<!\p{L})${ARTICLE}\s*[°ºo]?\s*(?:[Bb][Ii][Ss]|[Tt][Ee][Rr])?\s*[°º]?\s*[.:]?\s*[-–—])`,
    String.raw`(?<=[.;。；]["”’»)）\]]*\s*)(?:第\s*${NUMERAL}\s*[编章节条](?!${REFERENCE})|${ARTICLE}\s*[°º.:]|(?:T[ÍI]TULO|CAP[ÍI]TULO|SECCI[ÓO]N)\s+(?:[IVXLC]+|\d+)(?!\p{L}))`,
  ].join("|"),
  "gu",
);
/** A line that holds several articles as one for each of them; what stands between quotation marks is the text of another law. */
export function byClauses(line: string): string[] {
  const cuts = [...line.matchAll(CLAUSE_WITHIN)].flatMap(({ index }) => {
    const before = line.slice(0, index);
    return before.trim() && before.split(/[“«]/u).length <= before.split(/[”»]/u).length ? [index] : [];
  });
  return [0, ...cuts].map((from, k) => line.slice(from, cuts[k]).trim());
}

/** A line where both readings have some of their own: what it begins with, whether that is all of it, whether a list has to follow it, and whether it goes on with the line before it. */
export type Entry = { sign: Sign; bare: boolean; open: boolean; goesOn?: boolean };
/** What speaks against an order of the lines, and how much. */
const AGAINST = {
  /** A number that goes back without a new clause it could be counted under. */
  back: 4,
  /** A list without its beginning, and a colon without the list that has to follow it. */
  noBeginning: 2,
  noList: 2,
  /** The same number once more, each number that neither reading has, up to three, and a number without a word behind it. */
  twice: 1,
  skipped: 1,
  bare: 1,
  /** An article with nothing below it while there are words that can be, and such words in the midst of a list. */
  empty: 0.6,
  interrupted: 0.6,
  /** A line under another clause than in its own reading, one that is parted from the line before it there, and one that is parted in itself. */
  moved: 0.5,
  parted: 0.7,
  broken: 1.5,
};
/** The clauses a place stands under, from the top down, and what stands before it. */
type Under = { path: readonly Sign[]; before?: Entry };
/** What a line stands under behind others, and what speaks against it there. */
function goesOn({ path, before }: Under, entry: Entry): Under & { against: number } {
  const { sign } = entry;
  if (!headsClause(sign)) return { path, before: entry, against: 0 };
  const at = path.findLastIndex((clause) => {
      const step = countedFrom(clause, sign);
      // "(i)" behind "a)" begins a list of its own.
      return step !== null && !(step > 1 && isFirst(sign));
    }),
    step = at < 0 ? null : countedFrom(path[at]!, sign)!;
  let against = 0;
  if (step === null) against += isItem(sign) && !isFirst(sign) ? AGAINST.noBeginning : 0;
  else against += step < 0 ? AGAINST.back : step === 0 ? AGAINST.twice : Math.min(3, step - 1) * AGAINST.skipped;
  if (before?.open && !(isItem(sign) && step === null)) against += AGAINST.noList;
  if (before && headsClause(before.sign)) {
    if (!isItem(before.sign) && !canBelongTo(sign, before.sign)) against += before.bare ? AGAINST.bare : AGAINST.empty;
  } else if (before && isItem(sign) && step !== null && step > 0) against += AGAINST.interrupted;
  return { path: [...(at < 0 ? path.filter((clause) => canBelongTo(sign, clause)) : path.slice(0, at)), sign], before: entry, against };
}
/** So many lines of each reading are looked at to find the place of one: more than a page seldom lacks. */
const LOOKED_AT = 40;
/** The lines each reading has of its own between two that both have. `known` are the clauses before them, and the last line. */
export type Place = { lines: readonly Entry[]; others: readonly Entry[]; known: readonly Entry[]; next: Sign | undefined };
/** The used reading, or the other one. */
export type Which = 0 | 1;
/**
 * How many more of the `lines` that only the used reading has at a place stand before the next one of the `others`;
 * `order` says from which of the two each line came that has its place already. Of all orders the two can go together
 * in it is the one their numbers speak least against; of two as good as each other the one in which the lines of the
 * used reading come first.
 */
export function linesBefore({ lines, others, known, next }: Place, order: readonly Which[]): number {
  const start = known.reduce<Under>(goesOn, { path: [] }),
    put = order.reduce<number>((sum, which) => sum + which, 0),
    taken = order.length - put;
  /** The lines of a reading and the clause each of them belongs to there. */
  const withClauses = (all: readonly Entry[]) => {
    let at = start;
    return all.map((entry) => {
      const clause = at.path.findLast((one) => canBelongTo(entry.sign, one));
      at = goesOn(at, entry);
      return { entry, clause };
    });
  };
  const readings = [withClauses(lines.slice(0, taken + LOOKED_AT)), withClauses(others.slice(0, put + LOOKED_AT))] as const,
    whole = readings[0].length === lines.length && readings[1].length === others.length;
  /** `first`: how many lines of the used reading stand before the first of the others. `last`: of each reading the last line, the clause it belongs to and the one it stands under. */
  type Way = Under & { cost: number; first: number | null; from?: Which; last: { [which in Which]?: { clause?: Sign; at?: Sign } } };
  const step = (way: Way, which: Which, k: number): Way => {
    const { entry, clause } = readings[which][k]!,
      { against, ...after } = goesOn(way, entry),
      at = after.path.findLast((one) => one !== entry.sign && canBelongTo(entry.sign, one)),
      before = way.last[which];
    const apart = before && before.clause === clause ? (at === before.at ? 0 : AGAINST.parted) : at === clause ? 0 : AGAINST.moved,
      broken = entry.goesOn && way.from !== undefined && way.from !== which ? AGAINST.broken : 0;
    return { ...after, cost: way.cost + against + apart + broken, first: way.first, from: which, last: { ...way.last, [which]: { clause, at } } };
  };
  let here: Way = { ...start, cost: 0, first: null, last: {} };
  const read: [number, number] = [0, 0];
  for (const which of order) here = step(here, which, read[which]++);
  const better = (one: Way, two: Way | undefined) =>
    !two || one.cost < two.cost || (one.cost === two.cost && (one.first ?? lines.length) > (two.first ?? lines.length));
  /** The best way to every pair of places, with a line of the one and with a line of the other reading as the last. */
  const ways = Array.from({ length: readings[0].length - taken + 1 }, () => Array.from({ length: readings[1].length - put + 1 }, (): [Way?, Way?] => []));
  ways[0]![0]![0] = here;
  for (const [i, row] of ways.entries())
    for (const [j, cell] of row.entries())
      for (const way of cell) {
        if (!way) continue;
        const [down, right] = [ways[i + 1]?.[j], row[j + 1]];
        if (down) {
          const on = step(way, 0, taken + i);
          if (better(on, down[0])) down[0] = on;
        }
        if (right) {
          const on = { ...step(way, 1, put + j), first: way.first ?? i };
          if (better(on, right[1])) right[1] = on;
        }
      }
  const ends = ways
    .at(-1)!
    .at(-1)!
    .flatMap((way) => (way ? [{ ...way, cost: way.cost + (whole && next ? goesOn(way, { sign: next, bare: false, open: false }).against : 0) }] : []));
  return ends.reduce((best, way) => (better(way, best) ? way : best)).first ?? 0;
}
/**
 * Whether nobody can say what a line belongs to: in its own reading that stands before this place, and the other reading
 * has a clause here which it can be a part of as well, or other words with the same number. After a colon a line is part
 * of what stands before the colon.
 */
export function isUnplaced(line: Sign, before: readonly Sign[], others: readonly Sign[], open: Sign | undefined): boolean {
  const own = before.findLastIndex((clause) => canBelongTo(line, clause) || (isItem(line) && (countedFrom(clause, line) ?? 0) > 0));
  if (own >= 0) return isUnplaced(before[own]!, before.slice(0, own), others, open);
  const follows = open !== undefined && canBelongTo(line, open);
  return others.some((clause) => countedFrom(line, clause) === 0 || (!follows && canBelongTo(line, clause)));
}
