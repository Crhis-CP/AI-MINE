/**
 * Numbers as a text writes them (TASK-1062). Pure. Digits with their separators and the unit or per cent sign after
 * them, Chinese numerals, number words and the names of months: all that a date, an amount or a term is made of. What
 * the two readings of a scan do not agree on is neither stated as a fact nor read as a date.
 */
import { foldKeepingPositions } from "./written-dates.ts";
import type { OriginalNode } from "./extraction-parse.ts";

const MONTHS = [
  ["enero", "january"],
  ["febrero", "february"],
  ["marzo", "march"],
  ["abril", "april"],
  ["mayo", "may"],
  ["junio", "june"],
  ["julio", "july"],
  ["agosto", "august"],
  ["septiembre", "setiembre", "september"],
  ["octubre", "october"],
  ["noviembre", "november"],
  ["diciembre", "december"],
];
const ORDINALS = "primer(?:[oa]s?)?|segund[oa]s?|tercer(?:[oa]s?)?|cuart[oa]s?|quint[oa]s?|sext[oa]s?|septim[oa]s?|octav[oa]s?|noven[oa]s?";
/** Number words from two on, the ordinals, and what is told in parts or times of something else. */
const WORDS =
  "cero|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci(?:seis|siete|ocho|nueve)|veint(?:e|i[a-z]+)|treinta" +
  "|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien(?:to)?|(?:dos|tres|cuatro|seis|sete|ocho|nove)cient[oa]s|quinient[oa]s|mil|[mb]illon(?:es)?" +
  `|${ORDINALS}|decimo(?:${ORDINALS})|(?:un|duo)?decim[oa]s?|(?:vi|tri|cuadra|quincua|sexa|septua|octo|nona)gesim[oa]s?|centesim[oa]s?|ultim[oa]s?` +
  "|mitad|tercios?|dobles?|duplo|triples?|triplo|cuadruples?|cuadruplo|quintuplo|decuplo" +
  "|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety" +
  "|hundred|thousand|[mb]illion|first|second|third|(?:four|fif|six|seven|eigh|nin|ten|eleven|twelf)th|twice|half";
const SHARE = String.raw`por\s+(?:ciento|mil)\b|per\s*cent\b`,
  SCALE = "(?:mil|[mb]illon(?:es)?|hundred|thousand|[mb]illion)";
/** "Un" and "medio" are numbers only before what they count. */
const ONE = "(?:un[oa]?|medi[oa]|one)",
  UNITS =
    "anos?|mes(?:es)?|dias?|horas?|semanas?|(?:se|tri|bi|cuatri)mestres?|(?:bi|tri|quinqu|dec)enios?|decadas?|ejercicios?|periodos?|cuotas?|partes?|vez|veces" +
    "|hectareas?|pertenencias?|unidad(?:es)?|(?:kilo)?(?:metro|gramo)s?|toneladas?|onzas?" +
    "|pesos?|dolar(?:es)?|uvas?|umas?|salarios?|puntos?|centavos?|years?|terms?|months?|days?|hours?|weeks?|acres?|dollars?";
/** Words that say one number together: "dos mil veintiséis", "treinta y un", "uno y medio por ciento"; "uno a tres años" are two. */
const FIRST = String.raw`(?:(?:${WORDS})\b|${ONE}\b(?=\s*\(\s*\d|\s+(?:${SHARE}|(?:${SCALE}|${UNITS})\b|y\s+medi[oa]\b|[aou]\s+(?:\d|(?:${WORDS})\b))))`,
  PHRASE = String.raw`${FIRST}(?:(?:\s+|-)(?:(?:y|and)\s+)?(?:${WORDS}|${ONE})\b)*`;
/** 壹 and 伍 are how receipts and penalties write an amount; 半 and 双 count only beside what they halve and double. */
const HAN = String.raw`[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億廿卅]+|[上下]?半(?=\s*(?:年|个?月|天|日|数|价))|(?<=[年月天日倍万亿减折])半|双(?=\s*倍)`;
/** Which day, month or year is meant beside a date: 次日, 翌年, 3月底, 元月, 周日. */
const HAN_DAYS = "[翌次当本](?=\\s*[年月日])|首(?=\\s*[次年])|全(?=\\s*年)|[元正腊](?=\\s*月)|(?<=[年季月])[初中底末]|(?<=周|星期)[日天末]",
  ROMAN = "(?:xl|l?x{0,3})(?:ix|iv|v?i{0,3})(?<=[ivxl])\\b",
  PARTS = "(?:anexo|titulo|capitulo|seccion|libro|parte|apartado|inciso|categoria|clase|grupo|zona|tabla|cuadro)(?:e?s)?",
  /** "Dos años y medio", and the numeral behind the name of a part: "del Anexo II", "Capítulos IV y V". */
  BEHIND = String.raw`(?<=[a-z]\s+)y\s+medi[oa]\b|(?=[ivxl])(?<=\b${PARTS}\s+(?:[ivxl]+\s*(?:,|[ya]\b)\s*)*)${ROMAN}`;
/** Ⅱ and Ⅲ are one character each and would both be folded to an "i". */
const ROMAN_SIGNS = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"],
  SIGN = 0xe000;
const NUMBER = new RegExp(
  String.raw`\d+(?:[.,]\d+)*(?:\s*(?:[百千万亿佰仟萬億]+|[%‰]|${SHARE})|\s+${SCALE}\b)?|${HAN}|${HAN_DAYS}|\b(?:${MONTHS.flat().join("|")})\b|\b${PHRASE}(?:\s+(?:${SHARE}))?|${BEHIND}|[\uE000-\uE00B]`,
  "gu",
);

/** One number of a text: where it stands, and its value as it is written, without white space and in ordinary digits. */
export type WrittenNumber = { from: number; to: number; value: string };
export function writtenNumbers(text: string): WrittenNumber[] {
  const marked = text.replace(/[Ⅰ-Ⅻⅰ-ⅻ]/gu, (sign) => String.fromCharCode(SIGN + (sign.charCodeAt(0) % 16)));
  return [...foldKeepingPositions(marked, "NFKD").matchAll(NUMBER)].map((match) => ({
    from: match.index,
    to: match.index + match[0].length,
    value: match[0].replace(/\s+/gu, "").replace(/[\uE000-\uE00B]/gu, (sign) => ROMAN_SIGNS[sign.charCodeAt(0) - SIGN]!),
  }));
}
/** The month a word names (marzo and march are 3), else null. */
export function monthNumber(value: string): number | null {
  const at = MONTHS.findIndex((names) => names.includes(value));
  return at < 0 ? null : at + 1;
}

/** Stands where the readings of a scan do not agree on a number, for as many characters. */
const UNCONFIRMED = "▯";
/** The text of a block for rules that read dates and citations from it: a number that is not confirmed is not there, nor a sentence the two readings have in other words. */
export function withoutUnconfirmed(node: Pick<OriginalNode, "text" | "unsure" | "disputed">): string {
  let out = node.text;
  if (node.unsure?.length)
    for (const { from, to, value } of writtenNumbers(node.text).reverse())
      if (node.unsure.includes(value)) out = out.slice(0, from) + UNCONFIRMED.repeat(to - from) + out.slice(to);
  for (const words of node.disputed ?? [])
    for (let at = node.text.indexOf(words); words && at >= 0; at = node.text.indexOf(words, at + words.length))
      out = out.slice(0, at) + UNCONFIRMED.repeat(words.length) + out.slice(at + words.length);
  return out;
}
