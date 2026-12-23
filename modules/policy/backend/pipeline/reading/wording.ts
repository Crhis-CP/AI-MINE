/**
 * Whether two readings differ at a place because a letter was misread (TASK-1062). Pure. Lines the two have in other
 * words can be one line read twice, or two lines of which each reading left one out. A difference is put down to the
 * recognition only where the letters look alike and do not make another word, and "no" and what else turns a clause
 * round never is: "in-", "des-" and any other beginning of a word is no slip either.
 */
import { looksLike } from "./lookalikes.ts";
import { LEFT_OUT, type Sign, weightOf, written } from "./signs.ts";
import { ALONE, FILLING, familyOf, TELLING, TERMS, UNITS } from "./vocabulary.ts";

/** Signs of a reading in a row, without the last one. */
export type Stretch = { from: number; to: number };
/** Whether both readings of a file have a word somewhere: what is made of such words is no slip. */
export type Vocabulary = (word: string) => boolean;

const isHan = (sign: Sign | undefined) => sign?.weight === 2 && !sign.number;
/** Letters of one word stand together, and so do characters without punctuation between them. */
const together = (x: Sign | undefined, y: Sign | undefined) => !!x && !!y && x.block === y.block && x.to === y.from && !x.number && !y.number;
export const oneWord = (x: Sign | undefined, y: Sign | undefined) => together(x, y) && x!.weight === 1 && y!.weight === 1;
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
/** The words of a stretch: letters as they stand together, a Chinese character for itself. */
function wordsOf(signs: readonly Sign[], { from, to }: Stretch): Stretch[] {
  const out: Stretch[] = [];
  for (let start = from, end = from; start < to; start = end) {
    end = start + 1;
    while (end < to && oneWord(signs[end - 1], signs[end])) end++;
    out.push({ from: start, to: end });
  }
  return out;
}
const textOf = (signs: readonly Sign[], { from, to }: Stretch) =>
  signs
    .slice(from, to)
    .map((sign) => sign.letters ?? sign.is)
    .join("");
/** The words of a stretch that can turn a clause round. */
export const tellingOf = (signs: readonly Sign[], stretch: Stretch): string[] =>
  wordsOf(signs, inWords(signs, stretch))
    .map((word) => textOf(signs, word))
    .filter((word) => TELLING.has(word));

/** Whether words that only one of the readings has turn a clause round: "no", "salvo", "不得". A longer piece is a part of the text the other one left out. */
export const turnsRound = (signs: readonly Sign[], stretch: Stretch): boolean => {
  const { length } = tellingOf(signs, stretch);
  return length > 0 && (weightOf(signs.slice(stretch.from, stretch.to)) < LEFT_OUT || length === wordsOf(signs, stretch).length);
};

/** Letters a recognition takes for one another are one letter here. */
const SHAPES: Record<string, string> = Object.fromEntries(
  ["oaec0", "litj1", "nurh", "gq", "s5"].flatMap((shape) => [...shape].map((letter) => [letter, shape[0]!])),
);
const shapeOf = (word: string) => word.replace(/./gu, (letter) => SHAPES[letter] ?? letter);
/** Whether two words look alike, also where one has "rn" for "m" or "cl" for "d". */
const looksTheSame = (a: string, b: string) =>
  shapeOf(a) === shapeOf(b) || shapeOf(a.replaceAll("rn", "m").replaceAll("cl", "d")) === shapeOf(b.replaceAll("rn", "m").replaceAll("cl", "d"));
/** Where two words part, and how many letters differ from there on, their common end left out. */
function parting(one: string, other: string): { at: number; letters: number } {
  const shorter = Math.min(one.length, other.length);
  let at = 0,
    end = 0;
  while (at < shorter && one[at] === other[at]) at++;
  while (end < shorter - at && one.at(-1 - end) === other.at(-1 - end)) end++;
  return { at, letters: Math.max(one.length, other.length) - at - end };
}

const dictionary = new Intl.Segmenter("zh", { granularity: "word" });
/** Whether a character stands in a word: the characters around it are divided by the dictionary, "淮" in "批淮" stands alone. */
function inAWord(signs: readonly Sign[], at: number): boolean {
  let from = at,
    to = at + 1;
  while (at - from < 6 && isHan(signs[from - 1]) && together(signs[from - 1], signs[from])) from--;
  while (to - at < 7 && isHan(signs[to]) && together(signs[to - 1], signs[to])) to++;
  const run = written(signs.slice(from, to)),
    place = at - from;
  let first = place;
  while (ALONE.has(run[first]!) && first >= 0) first--;
  return (
    first < 0 ||
    (dictionary.segment(run).containing(place)?.segment.length ?? 0) > 1 ||
    TERMS.has(run.slice(place - 1, place + 1)) ||
    TERMS.has(run.slice(place, place + 2))
  );
}

const ENDING = /^(?:[ao]?s?|es?|n)$/u;
/** Who does something, "asegurador", and whom or what it is done to, "asegurado". */
const [DOER, DONE_TO] = [/dor(?:as?|es)?$/u, /d[ao]s?$/u];
/** Whether two Latin words are one, misread by one of the readings. */
function sameLetters(a: string, b: string, known: Vocabulary, sure: boolean): boolean {
  const [family, another] = [familyOf(a), familyOf(b)],
    [one, other] = [known(a) || !!family || TELLING.has(a) || FILLING.has(a), known(b) || !!another || TELLING.has(b) || FILLING.has(b)],
    { at, letters } = parting(a, b),
    shorter = Math.min(a.length, b.length);
  // "Argentina" for "argentino", "titular" for "titulares": the ending of a word makes no other clause of it.
  if (at >= 5 && [a, b].every((word) => ENDING.test(word.slice(at)))) return true;
  // A letter alone is a label, "Clase A", or a word that turns a clause round, "y" and "o".
  if (a.length === 1 && b.length === 1) return false;
  // "Imputable" and "inimputable" begin with the same letter, and yet the one is the other with something before it.
  if (a.endsWith(b) || b.endsWith(a) || (family && another && family !== another)) return false;
  if ((DOER.test(a) && DONE_TO.test(b)) || (DONE_TO.test(a) && DOER.test(b))) return false;
  if (family && another && letters <= 2) return true;
  const alike = looksTheSame(a, b);
  if (one && other) return alike && FILLING.has(a) !== FILLING.has(b) && !TELLING.has(a) && !TELLING.has(b);
  // What only one of the readings has for a word is none, if it is this near to a word that both have.
  if (one !== other && (alike || (at >= 1 && letters <= (shorter >= 8 ? 2 : 1) && shorter > 3))) return true;
  if (one !== other && Math.max(a.length, b.length) <= 3) return [a, b].some((word) => FILLING.has(word));
  if (alike) return shorter > (sure ? 1 : 3);
  // A long word with one letter more or less is no other word, unless it begins otherwise.
  return (shorter >= 8 && letters <= 1 && at >= 3) || (sure && at >= 1 && shorter >= 4 && letters <= (shorter >= 8 ? 2 : 1));
}

/**
 * Whether what the one reading has at a place is what the other one has there, misread. Both may be empty: then the
 * other one has words more. `sure`: the two stand in one long paragraph that both readings have.
 */
export function misread(own: readonly Sign[], one: Stretch, theirs: readonly Sign[], two: Stretch, known: Vocabulary, sure = false): boolean {
  const [x, y] = inWordsOfBoth(own, one, theirs, two),
    [mine, others] = [wordsOf(own, x), wordsOf(theirs, y)];
  if (textOf(own, x) === textOf(theirs, y)) return true;
  if (!mine.length || !others.length)
    return [...mine.map((word) => textOf(own, word)), ...others.map((word) => textOf(theirs, word))].every((word) => FILLING.has(word));
  if (mine.length !== others.length) {
    // One word there and two here: "enlos" for "en los", "treinto y uno" for the number treinta y uno.
    const [one, other] = [textOf(own, x), textOf(theirs, y)];
    return looksTheSame(one, other) && tellingOf(own, x).every((word) => other.includes(word)) && tellingOf(theirs, y).every((word) => one.includes(word));
  }
  return mine.every((word, k) => {
    const [a, b] = [textOf(own, word), textOf(theirs, others[k]!)];
    if (a === b) return true;
    const [mark, other] = [own[word.from]!, theirs[others[k]!.from]!];
    // A number in words can be misread, "noviernbre"; "los" and "dos", "mayor" and "mayo", "每月" and "三月" are two words.
    if (!mark.number !== !other.number) {
      const said = mark.number ? b : a;
      return !isHan(mark) && !isHan(other) && Math.min(a.length, b.length) > 3 && !known(said) && !familyOf(said) && sameLetters(a, b, known, sure);
    }
    if ([a, b].some((form) => TELLING.has(form) && form.length <= 3)) return false;
    if (FILLING.has(a) && FILLING.has(b)) return true;
    if (!isHan(mark) && !isHan(other)) return sameLetters(a, b, known, sure);
    if (UNITS.some((kind) => kind.includes(a) && kind.includes(b))) return false;
    // "限采" is in no dictionary and yet no slip for "开采": the characters have to look alike.
    return looksLike(a, b) && !(inAWord(own, word.from) && inAWord(theirs, others[k]!.from));
  });
}
