/**
 * Whether two readings have the same words at a place (TASK-1062). Pure. A recognition that does not see a word well
 * writes another one that makes sense there, "报检" for "拒检" and "omisión" for "emisión". That the two look alike says
 * that one of them is wrong, not which one, and no list knows all such pairs. So a slip is only what can be no other
 * word: letters that are the same in print, an article more or less. Of all else the reader gets both versions, and
 * nothing is concluded from either.
 */
import { LEFT_OUT, type Sign, weightOf, written } from "./signs.ts";

/** Signs of a reading in a row, without the last one. */
export type Stretch = { from: number; to: number };
export const isEmpty = ({ from, to }: Stretch): boolean => from >= to;

const isHan = (sign: Sign | undefined) => sign?.weight === 2 && !sign.number;
/** Letters of one word stand together. */
export const oneWord = (x: Sign | undefined, y: Sign | undefined) =>
  !!x && !!y && x.block === y.block && x.to === y.from && !x.number && !y.number && x.weight === 1 && y.weight === 1;
/** A stretch with the words it cuts in two made whole. */
function inWords(signs: readonly Sign[], { from, to }: Stretch): Stretch {
  while (oneWord(signs[from - 1], signs[from])) from--;
  while (oneWord(signs[to - 1], signs[to])) to++;
  return { from, to };
}
/**
 * What each reading has at one place, in whole words. Where one of the two has only letters of a word, the other one's
 * word is the one that goes on with the same letter: "in" before "cumplimiento" is "incumplimiento" for "cumplimiento".
 */
function inWordsOfBoth(own: readonly Sign[], one: Stretch, theirs: readonly Sign[], two: Stretch): [Stretch, Stretch] {
  const joined = (at: "from" | "to") => oneWord(own[one[at] - 1], own[one[at]]) || oneWord(theirs[two[at] - 1], theirs[two[at]]),
    before = joined("from") && own[one.from - 1]?.is === theirs[two.from - 1]?.is ? 1 : 0,
    after = joined("to") && own[one.to]?.is === theirs[two.to]?.is ? 1 : 0;
  return [inWords(own, { from: one.from - before, to: one.to + after }), inWords(theirs, { from: two.from - before, to: two.to + after })];
}

/** Articles and "of": a clause says the same with one more or less of them. */
const FILLING = new Set("el la lo los las un una unos unas de the an of 的 之 了".split(" "));
/** Words that have an article in them. */
const JOINED: Record<string, string[]> = { del: ["de", "el"], al: ["a", "el"] };
/** Characters that are used for one another even in print; no clause can be made with the other one. */
const ONE_CHARACTER: Record<string, string> = { 釆: "采", 曰: "日", 己: "已", 巳: "已" };
type Word = { is: string; number: boolean; han: boolean };
const isFilling = (word: Word) => !word.number && FILLING.has(word.is);
/** The words of a stretch: letters as they stand together, a Chinese character or a number for itself. */
function wordsOf(signs: readonly Sign[], { from, to }: Stretch): Word[] {
  const out: Word[] = [];
  for (let start = from, end = from; start < to; start = end) {
    end = start + 1;
    while (end < to && oneWord(signs[end - 1], signs[end])) end++;
    const [is, sign] = [written(signs.slice(start, end)), signs[start]!];
    for (const word of (sign.number ? null : JOINED[is]) ?? [ONE_CHARACTER[is] ?? is]) out.push({ is: word, number: !!sign.number, han: isHan(sign) });
  }
  return out;
}

/**
 * A word as it looks in print. No two words of the official texts this was checked with look the same so; of those with
 * fewer than four letters some do when "n" is "u" as well. "e" and "c" are not among them: "área" and "ARCA".
 */
const inPrint = (word: string) => (word.length < 4 ? word : word.replaceAll("u", "n")).replace(/[l1]/gu, "i").replaceAll("q", "g");
const looksTheSame = (a: string, b: string) =>
  inPrint(a) === inPrint(b) || inPrint(a.replaceAll("rn", "m").replaceAll("cl", "d")) === inPrint(b.replaceAll("rn", "m").replaceAll("cl", "d"));
function sameWord(a: Word, b: Word): boolean {
  if (a.is === b.is) return true;
  if (a.han || b.han) return false;
  // A number in words can be misread, "noviernbre"; "l)" and "1)" are two labels.
  return (!a.number && !b.number) || Math.min(a.is.length, b.is.length) >= 4 ? looksTheSame(a.is, b.is) : false;
}
const lettersOf = (signs: readonly Sign[], { from, to }: Stretch) =>
  signs
    .slice(from, to)
    .map((sign) => sign.letters ?? sign.is)
    .join("");

/** Whether what the one reading has at a place is what the other one has there. Either may be nothing: then the other one has words more. */
export function sameWording(own: readonly Sign[], one: Stretch, theirs: readonly Sign[], two: Stretch): boolean {
  const [x, y] = inWordsOfBoth(own, one, theirs, two);
  // One word there and two here, "enlos" for "en los".
  if (looksTheSame(lettersOf(own, x), lettersOf(theirs, y))) return true;
  const [longer, shorter] = [wordsOf(own, x), wordsOf(theirs, y)].sort((a, b) => b.length - a.length) as [Word[], Word[]];
  let at = 0;
  for (const word of longer)
    if (at < shorter.length && sameWord(word, shorter[at]!)) at++;
    else if (!isFilling(word)) return false;
  return at === shorter.length;
}

/** Whether words, numbers or characters are missing where a reading does not have these; a few letters of a word are how it was read. */
export const tells = (signs: readonly Sign[], { from, to }: Stretch): boolean =>
  weightOf(signs.slice(from, to)) >= LEFT_OUT ||
  signs.slice(from, to).some((sign) => sign.number || sign.weight > 1) ||
  (!oneWord(signs[from - 1], signs[from]) && !oneWord(signs[to - 1], signs[to]));

/** So many words that only one reading has are a part of the text the other one left out; two Chinese characters are a word here. */
const PART = 3;
/** Whether a few words that only one of the readings has stand at a place, "no" or "hasta": which of the two is right nobody can say. */
export function addsWords(signs: readonly Sign[], stretch: Stretch): boolean {
  const words = wordsOf(signs, inWords(signs, stretch)).filter((word) => !word.number && !isFilling(word));
  return words.length > 0 && words.reduce((sum, word) => sum + (word.han ? 0.5 : 1), 0) < PART;
}
