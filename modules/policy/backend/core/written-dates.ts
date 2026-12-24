/**
 * Dates as official texts write them (TASK-0576, TASK-1064). Pure. Spanish in figures and in words, Chinese in either kind
 * of numeral, English, and the short forms with the day first; only whole dates that exist, never one that is worked out.
 */
import { foldText } from "./instrument-gate.ts";
import { chineseNumber } from "./provisions.ts";

/**
 * Folding that keeps every character position (accents dropped, lower case, any white space one blank), so a match maps
 * back to the original words; NFKD folds the width of characters as well.
 */
export function foldKeepingPositions(value: string, form: "NFD" | "NFKD" = "NFD") {
  let out = "";
  for (const ch of value) {
    let folded = /\s/u.test(ch)
      ? " "
      : ch
          .normalize(form)
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
    if (folded.length !== ch.length) folded = folded.slice(0, ch.length).padEnd(ch.length, " ");
    out += folded;
  }
  return out;
}

const SPANISH_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const ENGLISH_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTHS: ReadonlyMap<string, number> = new Map([
  ...SPANISH_MONTHS.map((name, at) => [name, at + 1] as const),
  ...ENGLISH_MONTHS.map((name, at) => [name, at + 1] as const),
  ["setiembre", 9],
]);
/** The names of the months as folded text has them, with their numbers. */
export const MONTH_NAMES: ReadonlyMap<string, number> = MONTHS;
const CLIPPED_MONTHS = SPANISH_MONTHS.map((name) => name.slice(0, 3));
/** The words for 0 to 29, accents dropped. */
export const SPANISH_UNITS: Readonly<Record<string, number>> = {
  cero: 0,
  un: 1,
  uno: 1,
  una: 1,
  primero: 1,
  primer: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veintiun: 21,
  veintiuno: 21,
  veintidos: 22,
  veintitres: 23,
  veinticuatro: 24,
  veinticinco: 25,
  veintiseis: 26,
  veintisiete: 27,
  veintiocho: 28,
  veintinueve: 29,
};
export const SPANISH_TENS: Readonly<Record<string, number>> = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 };
/** 100 to 900, “doscientos” and “doscientas”. */
export const SPANISH_HUNDREDS: Readonly<Record<string, number>> = Object.fromEntries([
  ["cien", 100],
  ["ciento", 100],
  ...["doscient", "trescient", "cuatrocient", "quinient", "seiscient", "setecient", "ochocient", "novecient"].flatMap((stem, at) =>
    ["os", "as"].map((end) => [stem + end, (at + 2) * 100]),
  ),
]);

/** “veintiocho”, “ciento ochenta”, “28” → number; words up to 999, digits as written. */
export function spanishNumber(words: string): number | null {
  const text = foldText(words).replace(/[()]/g, " ").trim();
  if (/^\d+$/.test(text)) return Number(text);
  const parts = text.split(/\s+(?:y\s+)?/).filter(Boolean);
  let total = 0;
  for (const part of parts) {
    if (part in SPANISH_UNITS) total += SPANISH_UNITS[part]!;
    else if (part in SPANISH_TENS) total += SPANISH_TENS[part]!;
    else if (part in SPANISH_HUNDREDS) total += SPANISH_HUNDREDS[part]!;
    else return null;
  }
  return parts.length ? total : null;
}
/** “dos mil veintiséis”, “mil novecientos noventa y siete”, “2026”. */
export function spanishYear(words: string): number | null {
  const text = foldText(words).trim();
  if (/^\d{4}$/.test(text)) return Number(text);
  const match = text.match(/^(dos mil|mil novecientos)(?:\s+(.+))?$/);
  if (!match) return null;
  const rest = match[2] ? spanishNumber(match[2]) : 0;
  return rest === null ? null : (match[1] === "dos mil" ? 2000 : 1900) + rest;
}
const pad = (n: number) => String(n).padStart(2, "0");
export function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}
/** Calendar arithmetic on a YYYY-MM-DD date. */
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** The same day of another month, or that month's last day where it has none. */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
}

/** The year at the beginning of a phrase that may run into the next words (“dos mil veinticuatro registrada bajo el …”). */
function yearAtStart(phrase: string): { year: number; length: number } | null {
  const words = phrase.split(/\s+/);
  for (let n = words.length; n > 0; n--) {
    const kept = words.slice(0, n).join(" "),
      year = spanishYear(kept);
    if (year === null) continue;
    // A bare “dos mil” with words behind it, or “treinta y” with one nobody can read, is a year cut short: another year.
    const cut = words[n] !== undefined && (year % 100 === 0 || (words[n] === "y" && words[n - 1]! in SPANISH_TENS));
    return cut ? null : { year, length: kept.length };
  }
  return null;
}

const DAY = String.raw`(\d{1,2})\s*[°ºo]?`,
  MONTH = `(${[...MONTHS.keys()].join("|")})`,
  /** Some gazettes write “2 de enero de 2.027”. */
  YEAR = String.raw`(\d{4}|(?:1\.9|2\.0)\d{2})`,
  HAN = "[〇零一二三四五六七八九十廿卅]";
const DAY_FIRST = new RegExp(String.raw`\b${DAY}\s+(?:de\s+)?${MONTH},?\s+(?:(?:de|del)\s+)?(?:ano\s+)?${YEAR}\b`, "gu"),
  MONTH_FIRST = new RegExp(String.raw`\b${MONTH}\s+${DAY}\s*,?\s+(?:(?:de|del)\s+)?${YEAR}\b`, "gu"),
  SHORT = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/gu,
  /** “14 DIC. 2026” */
  CLIPPED = /\b(\d{1,2})\s*[-./]?\s*(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)\.?\s*[-/]?\s*(\d{4})\b/gu,
  YEAR_FIRST = /\b(\d{4})(-|\.|\/)(\d{1,2})\2(\d{1,2})\b(?![.-]\d)/gu,
  IN_WORDS = new RegExp(
    String.raw`a\s+los\s+([a-z0-9() ]{1,40}?)\s+dias?\s+del\s+mes\s+de\s+${MONTH}\s+(?:del?\s+)?(?:ano\s+)?((?:dos mil|mil novecientos)(?:\s+[a-z]+){0,4}|\d{4}\b)`,
    "gu",
  ),
  CHINESE = new RegExp(
    String.raw`(?<![\d年])(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日|([〇零一二三四五六七八九]{4})年(${HAN}{1,3})月(${HAN}{1,3})日`,
    "gu",
  );
const hanYear = (value: string) => Number([...value].map((digit) => chineseNumber(digit)).join(""));
/** 廿一 and 卅 are 21 and 30. */
const hanNumber = (value: string) => chineseNumber(value.replace("廿", "二十").replace("卅", "三十")) ?? 0;

/** One whole date of a text and where it stands. */
export type WrittenDate = { from: number; to: number; date: string };
/** Every whole date of a text, in its order. */
export function writtenDates(text: string): WrittenDate[] {
  const folded = foldKeepingPositions(text, "NFKD");
  const found: WrittenDate[] = [];
  const add = (match: RegExpMatchArray, year: number, month: number, day: number, length = match[0].length) => {
    const date = isoDate(year, month, day);
    if (date) found.push({ from: match.index!, to: match.index! + length, date });
  };
  const yearOf = (digits: string) => Number(digits.replace(".", ""));
  for (const m of folded.matchAll(DAY_FIRST)) add(m, yearOf(m[3]!), MONTHS.get(m[2]!)!, Number(m[1]));
  for (const m of folded.matchAll(MONTH_FIRST)) add(m, yearOf(m[3]!), MONTHS.get(m[1]!)!, Number(m[2]));
  for (const m of folded.matchAll(SHORT)) add(m, Number(m[3]), Number(m[2]), Number(m[1]));
  for (const m of folded.matchAll(CLIPPED)) add(m, Number(m[3]), CLIPPED_MONTHS.indexOf(m[2] === "set" ? "sep" : m[2]!) + 1, Number(m[1]));
  for (const m of folded.matchAll(YEAR_FIRST)) add(m, Number(m[1]), Number(m[3]), Number(m[4]));
  for (const m of folded.matchAll(CHINESE))
    if (m[1]) add(m, Number(m[1]), Number(m[2]), Number(m[3]));
    else add(m, hanYear(m[4]!), hanNumber(m[5]!), hanNumber(m[6]!));
  for (const m of folded.matchAll(IN_WORDS)) {
    // ▯ stands for a number the readings of a scan do not agree on: it may be the rest of the year.
    if (/^\s*▯/u.test(text.slice(m.index! + m[0].length))) continue;
    const day = spanishNumber(m[1]!.replace(/\(\d+\)/g, "")) ?? Number(m[1]!.match(/\d+/)?.[0] ?? Number.NaN),
      year = yearAtStart(m[3]!);
    if (year && Number.isFinite(day)) add(m, year.year, MONTHS.get(m[2]!)!, day, m[0].length - (m[3]!.length - year.length));
  }
  found.sort((a, b) => a.from - b.from || b.to - a.to);
  return found.filter((one, at) => !found.slice(0, at).some((other) => other.to > one.from));
}
