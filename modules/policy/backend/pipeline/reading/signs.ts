/**
 * The text of a reading as the signs two readings are compared by (TASK-1062). Pure. Letters count, spaces and
 * punctuation do not; a number is one sign with a value, and so is what counts the text itself, "第三条" or "4.".
 */
import { foldKeepingPositions } from "../../core/written-dates.ts";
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
  /** Set where a line or a sentence begins. */
  begins?: true;
};

const CHINESE = "[零〇一二三四五六七八九十百千]+",
  FIGURES = String.raw`[\d０-９]`,
  ROMAN = "(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})";
/**
 * Numbers that count the text itself: 第三条, “ARTÍCULO 3”, “TÍTULO II”, （二） and "b)" where a sentence can begin, "4.", "c. "
 * and "(iii)" at the beginning of a line. Word draws many of them, and its file lacks them.
 */
const COUNTER = new RegExp(
  [
    `第\\s*(?:${CHINESE}|${FIGURES}+)\\s*[编章节条款项目]`,
    String.raw`(?<!\p{L})(?:art(?:[íi]culo|icle)?|section)(?!\p{L})\.?\s*(?:n[°º.]+\s*)?\d{1,4}`,
    String.raw`[（(]\s*(?:${CHINESE}|${FIGURES}{1,2})\s*[)）]`,
    String.raw`(?<!\p{L})(?:t[íi]tulo|cap[íi]tulo|secci[óo]n|anexo)\s+(?:n[°º.]+\s*)?(?:\d{1,3}|${ROMAN})(?![\p{L}\d])`,
    String.raw`(?<=[.;:。；：]\s*)[（(]?(?:[a-zñ]|${ROMAN}|\d{1,2})[)）](?!\d)`,
    String.raw`^[^\S\n]*(?:[（(]\s*(?:(?:${CHINESE}|${FIGURES}{1,4})|[a-zñ]|${ROMAN})\s*[)）]|(?:${CHINESE}|${FIGURES}{1,4})[)）、.．]|(?:[a-zñ]|${ROMAN})(?:[)）]|[.．](?=\s)))(?!\d)`,
  ].join("|"),
  "gimu",
);
/**
 * What counts the whole and what its parts, from the top down. Chinese documents have "（一）" under "一、", "1." under
 * that and "（1）" at the end; of figures and letters either can be the part of the other, so letters come last.
 */
export const LEVELS = [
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
      const begins = !read || /[\n.;:。；：！？!?]/u.test(text.slice(read, sign.from));
      line += text.slice(read, sign.from).split("\n").length - 1;
      read = sign.to;
      out.push({ ...sign, line, ...(begins ? { begins } : {}) });
    }
  }
  return out;
}

/** Whether a clause begins with this sign. */
export const headsClause = (sign: Sign | undefined): boolean => sign?.number === "counter";
/** So much more in one reading is no slip of the other but words it left out: a few characters, or a word. */
export const LEFT_OUT = 8;
export const weightOf = (signs: readonly Sign[]) => signs.reduce((sum, sign) => sum + sign.weight, 0);
export const written = (signs: readonly Sign[]) => signs.map((sign) => sign.is).join("");
/** The numbers signs state, as they are flagged when nothing confirms them. */
export const statedBy = (signs: readonly Sign[]) => signs.flatMap((sign) => (sign.number === "quantity" ? [sign.is] : []));
