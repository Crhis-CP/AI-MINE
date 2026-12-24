/**
 * The lines that two readings of a text surely have in common (TASK-1062). Pure. They divide it: what each reading has
 * between two of them is compared with what the other one has there, and with nothing else. So where one reading left
 * out the fine of article 4 and the other one that of article 5, neither is taken for the other.
 */
import { lay, type Range } from "./lay.ts";
import { type Laid, type Line, sameWords } from "./lines.ts";
import { headsClause, type Sign, statedBy, weightOf, written } from "./signs.ts";

/** So many pairs of lines are looked at one by one; a longer text is first divided by the lines that are the same in both. */
const COMPARED = 40_000;
/** A line that stands in a long text for itself. */
const TELLING = 24;
/** Lines shorter than this are the same to the letter, or not at all. */
const READ_OTHERWISE = 12;
/** What an article counts beside the letters of the lines: articles keep their order, whatever was left out or moved. */
const ARTICLE = 300;
const isArticle = (sign: Sign | undefined) => headsClause(sign) && /^(?:第.+条|art\d+)$/u.test(sign!.is);

type Pair = { x: Line; y: Line; worth: number; whole: boolean };
/** The pairs of the greatest worth together that stand in the same order in both texts. */
function inTheirOrder(pairs: readonly Pair[]): Pair[] {
  const sorted = [...pairs].sort((p, q) => p.x.from - q.x.from || q.y.from - p.y.from),
    rank = new Map([...new Set(sorted.map((pair) => pair.y.from))].sort((p, q) => p - q).map((from, k) => [from, k + 1])),
    // For the lines of the other text up to one: which chain that ends there is worth most (a Fenwick tree).
    best = new Int32Array(rank.size + 1).fill(-1),
    total = new Float64Array(sorted.length),
    before = new Int32Array(sorted.length).fill(-1);
  const better = (k: number, than: number) => k >= 0 && (than < 0 || total[k]! > total[than]!);
  let last = -1;
  for (const [k, { y, worth }] of sorted.entries()) {
    const place = rank.get(y.from)!;
    for (let i = place - 1; i > 0; i -= i & -i) if (better(best[i]!, before[k]!)) before[k] = best[i]!;
    total[k] = worth + (before[k]! < 0 ? 0 : total[before[k]!]!);
    for (let i = place; i <= rank.size; i += i & -i) if (better(k, best[i]!)) best[i] = k;
    if (better(k, last)) last = k;
  }
  const out: Pair[] = [];
  for (let k = last; k >= 0; k = before[k]!) out.push(sorted[k]!);
  return out.reverse();
}

/** How many of each letter a line has: lines whose letters differ much need not be laid beside each other. */
function lettersIn(text: string): Uint16Array {
  const out = new Uint16Array(64);
  for (let i = 0; i < text.length; i++) out[text.charCodeAt(i) % 64]!++;
  return out;
}

export function landmarks(laid: Laid, codes: readonly [string, string], own: readonly Line[], theirs: readonly Line[]): Range[] {
  const { a, b, inB, inA } = laid;
  const wordsOf = [a, b].map((signs, k) => new Map([own, theirs][k]!.map((line) => [line, written(signs.slice(line.from, line.to))])));
  const [mine, others] = [wordsOf[0]!, wordsOf[1]!],
    twice = new Set(others.values()),
    ones = new Set(mine.values());
  const worthOf = (line: Line) => line.weight + (isArticle(a[line.from]) ? ARTICLE : 0);
  /** Pairs that are the same to the letter. */
  const same = (xs: readonly Line[], ys: readonly Line[]): Pair[] => {
    const places = Map.groupBy(ys, (y) => others.get(y)!);
    return xs.flatMap((x) => (places.get(mine.get(x)!) ?? []).map((y) => ({ x, y, worth: worthOf(x), whole: true })));
  };

  const kept = new Map<Line, { heading: string; numbers: string; letters: Uint16Array }>();
  const marksOf = (signs: readonly Sign[], line: Line, k: 0 | 1) => {
    const known = kept.get(line);
    if (known) return known;
    const fresh = {
      heading: headsClause(signs[line.from]) ? signs[line.from]!.is : "",
      numbers: statedBy(signs.slice(line.from, line.to)).join(" "),
      letters: lettersIn(codes[k].slice(line.from, line.to)),
    };
    kept.set(line, fresh);
    return fresh;
  };
  /** Pairs that are the same but for slips; and articles of one number that have most in common, which are the same from there on. */
  const nearly = (xs: readonly Line[], ys: readonly Line[]): Pair[] => {
    const out: Pair[] = [];
    for (const x of xs) {
      if (x.weight < READ_OTHERWISE) continue;
      for (const y of ys) {
        if (y.weight < READ_OTHERWISE || mine.get(x) === others.get(y) || (twice.has(mine.get(x)!) && ones.has(others.get(y)!))) continue;
        const article = isArticle(a[x.from]) && a[x.from]!.is === b[y.from]!.is,
          [shorter, longer] = [Math.min(x.to - x.from, y.to - y.from), Math.max(x.to - x.from, y.to - y.from)];
        if (!article && shorter < 0.85 * longer) continue;
        const [one, two] = [marksOf(a, x, 0), marksOf(b, y, 1)];
        if (one.heading !== two.heading || (!article && one.numbers !== two.numbers)) continue;
        const common = one.letters.reduce((sum, count, k) => sum + Math.min(count, two.letters[k]!), 0);
        if (common < (article ? 0.7 * shorter : 0.85 * longer)) continue;
        lay(...codes, () => false, [x.from, x.to, y.from, y.to], inB);
        const places: number[] = [];
        for (let i = x.from; i < x.to; i++)
          if (inB[i]! >= 0) {
            inA[inB[i]!] = i;
            places.push(inB[i]!);
          }
        const equal = weightOf(places.map((j) => b[j]!)),
          whole = one.numbers === two.numbers && equal >= 0.85 * Math.max(x.weight, y.weight) && sameWords(laid, places, x, y);
        inB.fill(-1, x.from, x.to);
        inA.fill(-1, y.from, y.to);
        if (whole || (article && equal >= 0.6 * Math.min(x.weight, y.weight))) out.push({ x, y, worth: 0.9 * equal + (article ? ARTICLE : 0), whole });
      }
    }
    return out;
  };

  const between = (xs: readonly Line[], ys: readonly Line[]): Pair[] => {
    if (!xs.length || !ys.length) return [];
    if (xs.length * ys.length <= COMPARED) return inTheirOrder([...same(xs, ys), ...nearly(xs, ys)]);
    const telling = (line: Line) => line.weight >= TELLING,
      chain = inTheirOrder(same(xs.filter(telling), ys.filter(telling)));
    if (!chain.length) return inTheirOrder(same(xs, ys));
    const out: Pair[] = [],
      [atX, atY] = [xs, ys].map((lines) => new Map(lines.map((line, k) => [line, k]))) as [Map<Line, number>, Map<Line, number>];
    let [i, j] = [0, 0];
    for (const pair of [...chain, null]) {
      const [x, y] = pair ? [atX.get(pair.x)!, atY.get(pair.y)!] : [xs.length, ys.length];
      out.push(...between(xs.slice(i, x), ys.slice(j, y)), ...(pair ? [pair] : []));
      [i, j] = [x + 1, y + 1];
    }
    return out;
  };
  return between(own, theirs).map(({ x, y, whole }) => (whole ? [x.from, x.to, y.from, y.to] : [x.from, x.from + 1, y.from, y.from + 1]));
}
