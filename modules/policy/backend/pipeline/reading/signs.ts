/**
 * The text of a reading as the signs two readings are compared by (TASK-1062). Pure. Letters count, spaces and
 * punctuation do not; a number is one sign with a value, and so is what counts the text itself, "第三条" or "4.".
 */
import { foldKeepingPositions } from "../../core/ar-lifecycle.ts";
import { writtenNumbers } from "../../core/numbers.ts";

export type Sign = {
  /** The block it stands in, and where. */
  block: number;
  from: number;
  to: number;
  /** Its line, counted through the whole text: a paragraph is one, a table has one for each row. */
  line: number;
  /** What it is compared by: the letter, or the value of a number. */
  is: string;
  /** The letters it is written with, where these are not what it is compared by: "articulo3" for the clause 3. */
  letters?: string;
  /** Set on numbers; the number a clause begins with counts the text and is no quantity. */
  number?: "quantity" | "counter";
  /** For the number of a clause how far down it counts, see LEVELS. */
  level?: number;
  /** How much it says: a Chinese character two, a letter one. */
  weight: number;
};

const CHINESE = "[零〇一二三四五六七八九十百千]+",
  FIGURES = String.raw`[\d０-９]`,
  ROMAN = "(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})";
/**
 * Numbers that count the text itself: 第三条, “ARTÍCULO 3” and “TÍTULO II” where a sentence can begin, （二）, "4.", "b)",
 * "c. " and "(iii)" at the beginning of a line. Word draws many of them, and its file lacks them.
 */
const COUNTER = new RegExp(
  [
    `第\\s*(?:${CHINESE}|${FIGURES}+)\\s*[编章节条款项目]`,
    String.raw`(?<!\p{L})(?:art(?:[íi]culo|icle)?|section)(?!\p{L})\.?\s*(?:n[°º.]+\s*)?\d{1,4}`,
    String.raw`(?<!\p{L})(?:t[íi]tulo|cap[íi]tulo|secci[óo]n|anexo)\s+(?:n[°º.]+\s*)?(?:\d{1,3}|${ROMAN})(?![\p{L}\d])`,
    String.raw`^[^\S\n]*(?:[（(]\s*(?:(?:${CHINESE}|${FIGURES}{1,4})|[a-zñ]|${ROMAN})\s*[)）]|(?:${CHINESE}|${FIGURES}{1,4})[)）、.．]|(?:[a-zñ]|${ROMAN})(?:[)）]|[.．](?=\s)))(?!\d)`,
  ].join("|"),
  "gimu",
);
/**
 * What counts the whole and what its parts, from the top down. Chinese documents have "（一）" under "一、", "1." under
 * that and "（1）" at the end; of figures and letters either can be the part of the other, so letters come last.
 */
const LEVELS = [
  /^第.+编|^t[íi]tulo|^anexo/iu,
  /^第.+章|^cap/iu,
  /^第.+节|^secci/iu,
  /^第.+条|^art|^section/iu,
  /^第/u,
  new RegExp(`^${CHINESE}[^)）]`, "u"),
  new RegExp(`^[（(]?\\s*${CHINESE}`, "u"),
  /^\d+\s*[^\d)）]/u,
  /^[（(]?\s*\d/u,
  /^/u,
];
/** One reading writes "Ley N° 20.744", the other "Ley No 20.744" or "Nro. 20.744": before a number it is no word. */
const NUMBER_SIGN = /(?<!\p{L})(?:N(?:[º°]|\.[ºo°]?|r?os?|[uú]ms?)?|n(?:[º°]|\.[ºo°]|ros?\.|[uú]ms?\.))\.?\s*(?=\d|\p{Lu}{1,6}-\d|[IVX]+(?!\p{L}))/gu;
/** So many digits do not turn up in a second place by chance. */
const TELLING_DIGITS = 5;

export function signsOf(blocks: readonly { text: string }[]): Sign[] {
  const out: Sign[] = [];
  let line = -1;
  for (const [block, { text }] of blocks.entries()) {
    const folded = foldKeepingPositions(text, "NFKD"),
      written = writtenNumbers(text),
      own: Omit<Sign, "line">[] = [];
    const counters = [...text.matchAll(COUNTER)].flatMap((match) => {
      const [from, to] = [match.index, match.index + match[0].length];
      // A clause begins with it, or a sentence refers to it: "conforme al artículo 5" states the number 5.
      if (!/(?:^|\n|[.;:。；：])\s*$/u.test(text.slice(Math.max(0, from - 20), from)) || /^\s*(?![ivx]+\s*[)）.．])\p{Ll}{2}/u.test(match[0])) return [];
      const letters = folded.slice(from, to).replace(/[^\p{L}\p{N}]/gu, "");
      const level = LEVELS.findIndex((pattern) => pattern.test(match[0].normalize("NFKC").trim()));
      return [{ from, to, is: letters.replace(/^(?:art(?:iculo|icle)?|section)(?=\d)/u, "art"), letters, number: "counter" as const, level, weight: 2 }];
    });
    const quantities = written
      .filter(({ from }) => !counters.some((counter) => from >= counter.from && from < counter.to))
      .map(({ from, to, value }) => ({
        from,
        to,
        is: value,
        number: "quantity" as const,
        weight: value.replace(/\D/gu, "").length >= TELLING_DIGITS ? 6 : 1,
      }));
    const signs = new Set([...text.matchAll(NUMBER_SIGN)].flatMap((match) => Array.from(match[0], (_, k) => match.index + k)));
    let at = 0;
    const letters = (end: number) => {
      for (; at < end; at++)
        if (/[\p{L}\p{N}]/u.test(folded[at]!) && !/[ºª]/u.test(text[at]!) && !signs.has(at))
          own.push({ block, from: at, to: at + 1, is: folded[at]!, weight: /\p{Script=Han}/u.test(folded[at]!) ? 2 : 1 });
    };
    for (const number of [...counters, ...quantities].sort((one, two) => one.from - two.from)) {
      letters(number.from);
      own.push({ block, ...number });
      at = number.to;
    }
    letters(text.length);
    line++;
    let read = 0;
    for (const sign of own) {
      for (; read < sign.from; read++) if (text[read] === "\n") line++;
      out.push({ ...sign, line });
    }
  }
  return out;
}

/** Whether a clause begins with this sign. */
export const headsClause = (sign: Sign | undefined): boolean => sign?.number === "counter";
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
/** Whether it is only a number, as the items of a list have, and not the word for a clause with it. */
const isItem = (sign: Sign) => sign.level! >= LEVELS.length - 5;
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
/**
 * Which of two lines stands first where each reading has one of them, between the clauses `last` and `next`; true for
 * `x`. The one that goes on from `last` does. Clauses that count the same way go by their numbers. Of two others one is
 * an item of a list below the other: the first one of a list stands behind the clause it belongs to, and so does the
 * one `next` goes on from; any other one stands before the next clause. Words without a number stand before the clause,
 * unless the next one follows and they are all it can have.
 */
export function standsBefore(x: Sign, y: Sign, last: Sign | undefined, next: Sign | undefined): boolean {
  if (!headsClause(x) && !headsClause(y)) return false;
  if (!headsClause(x) || !headsClause(y)) return headsClause(x) === (next !== undefined && headsClause(next) && !(isItem(next) && isFirst(next)));
  const [goesOn, other] = [x, y].map((sign) => last !== undefined && countedFrom(last, sign) === 1);
  if (goesOn !== other) return goesOn!;
  if (x.level === y.level) return (countedFrom(x, y) ?? 0) > 0;
  const stays = (sign: Sign) => isFirst(sign) || countedFrom(sign, next) === 1,
    lettered = LEVELS.length - 1,
    either = isItem(x) && isItem(y) && (x.level === lettered || y.level === lettered);
  const part = either ? [x, y].find(stays) : x.level! > y.level! ? x : y;
  return part !== undefined && (part === x) !== stays(part);
}

/** So much more in one reading is no slip of the other but words it left out: a few characters, or a word. */
export const LEFT_OUT = 8;
export const weightOf = (signs: readonly Sign[]) => signs.reduce((sum, sign) => sum + sign.weight, 0);
export const written = (signs: readonly Sign[]) => signs.map((sign) => sign.is).join("");
/** The numbers signs state, as they are flagged when nothing confirms them. */
export const statedBy = (signs: readonly Sign[]) => signs.flatMap((sign) => (sign.number === "quantity" ? [sign.is] : []));
