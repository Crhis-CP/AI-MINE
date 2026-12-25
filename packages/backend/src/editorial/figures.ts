// The numbers of a source text, read every way it can mean them: digit strings in the text's own grouping style, scale
// words in five languages, and Chinese numerals. figure-copy.ts settles the amounts of the Chinese copy by them. Pure.

// ---- Reading numbers ------------------------------------------------------------------------------------------

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_SMALL: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** A number written in Chinese numerals (两千万, 一千二百, 三亿五千万), or null when the run is not one. */
export function chineseNumber(text: string): number | null {
  let total = 0,
    section = 0,
    digit: number | null = null;
  for (const c of text) {
    if (c in CN_DIGIT) {
      // Two digits in a row (十四五, 三一) are a name or a list, not a number; 零 only fills a gap.
      if (digit !== null && CN_DIGIT[c] !== 0) return null;
      digit = CN_DIGIT[c] === 0 ? null : CN_DIGIT[c]!;
    } else if (c in CN_SMALL) {
      section += (digit ?? 1) * CN_SMALL[c]!;
      digit = null;
    } else if (c === "万" || c === "亿") {
      section += digit ?? 0;
      if (!section && !total) return null;
      total = c === "亿" ? (total + section) * 1e8 : total + section * 1e4;
      section = 0;
      digit = null;
    } else return null;
  }
  return total + section + (digit ?? 0);
}

/** Which mark a text groups thousands with: "comma" writes 1,234.5; "dot" writes 1.234,5 (most Spanish, Portuguese). */
export type NumberStyle = "comma" | "dot";

const SCALE_OR_PERCENT = "(?=\\s?(?:%|mil\\b|mill|mil[hm]|bil|bn\\b))";
const DOT_THOUSANDS = new RegExp(
  `(?<![\\d.,])(?:[1-9]\\d{0,2}(?:\\.\\d{3}){2,}(?![\\d.]\\d|\\d)|[1-9]\\d{0,2}(?:\\.\\d{3})+,\\d|\\d+,\\d{1,2}${SCALE_OR_PERCENT}|[1-9]\\d{0,2}\\.\\d{2}0(?![.,]?\\d))`,
  "iu",
);
const COMMA_THOUSANDS = new RegExp(
  `(?<![\\d.,])(?:[1-9]\\d{0,2}(?:,\\d{3}){2,}(?![\\d,]\\d|\\d)|[1-9]\\d{0,2}(?:,\\d{3})+\\.\\d|\\d+\\.\\d{1,2}${SCALE_OR_PERCENT}|[1-9]\\d{0,2},\\d{2}0(?![.,]?\\d))`,
  "iu",
);
/**
 * How a source writes its numbers. "4.400 millones" is 4.4 billion in a Chilean report and could be 4.4 million in a
 * Mexican one, so the text itself decides: figures that can be read one way only (13.011.503, 90,6%, 13,011,503, 90.6%)
 * or that end in a zero no decimal would carry (4.400). English and Chinese always group with commas. Null when the
 * text shows neither or both; every reading then stays open.
 */
export function numberStyle(text: string, language: string | null): NumberStyle | null {
  const code = language?.toLowerCase().split(/[-_]/)[0];
  if (code === "en" || code === "zh") return "comma";
  const dot = DOT_THOUSANDS.test(text);
  return dot === COMMA_THOUSANDS.test(text) ? null : dot ? "dot" : "comma";
}

/** Every value a source's digit string can mean: 1,234.5 and 1.234,5 are both 1234.5; 1,234 may be 1234 or 1.234 until the text's style settles it. */
export function readingsOf(token: string, style: NumberStyle | null = null): number[] {
  const commas = token.split(",").length - 1,
    dots = token.split(".").length - 1;
  if (!commas && !dots) return [Number(token)];
  if (commas && dots) {
    const decimal = token.lastIndexOf(",") > token.lastIndexOf(".") ? "," : ".";
    const grouping = decimal === "," ? "." : ",";
    return [Number(token.split(grouping).join("").replace(decimal, "."))];
  }
  const parts = token.split(commas ? "," : ".");
  const grouped = /^[1-9]\d{0,2}$/.test(parts[0]!) && parts.slice(1).every((p) => p.length === 3);
  const groupsHere = style === null || style === (commas ? "comma" : "dot");
  const out: number[] = [];
  if (parts.length === 2 && (!grouped || style === null || !groupsHere)) out.push(Number(parts.join(".")));
  if (grouped && (groupsHere || parts.length > 2)) out.push(Number(parts.join("")));
  return out.filter(Number.isFinite);
}

/** Scale words and letters after a source's number, most specific first. `also` keeps the unscaled reading too. */
export const SCALES: { pattern: RegExp; scale: number; also?: boolean }[] = [
  { pattern: /^[\s-]?(?:mil millones|mil milhões|mil milhoes|millardos?)(?![\p{L}])/iu, scale: 1e9 },
  { pattern: /^[\s-]?(?:trillions?|billón|billones|trilhão|trilhões|trilhoes)(?![\p{L}])/iu, scale: 1e12 },
  { pattern: /^[\s-]?(?:billions?|bn|bln|milliards?|bilhão|bilhões|bilhoes|млрд)(?![\p{L}])/iu, scale: 1e9 },
  { pattern: /^[\s-]?(?:millions?|mn|mln|millón|millon|millones|milhão|milhões|milhoes|млн)(?![\p{L}])/iu, scale: 1e6 },
  { pattern: /^\s?(?:thousands?|mil|mille|тыс)(?![\p{L}])/iu, scale: 1e3 },
  // Units that carry the scale letter: 1.2Mt, 250koz, 30Mlb, 2.5Mtpa. Lower-case mt is often metric tonnes.
  { pattern: /^\s?M(?:t|tpa|tpy|oz|lbs?|wmt|dmt|bbl)(?![\p{L}])/u, scale: 1e6, also: true },
  { pattern: /^\s?m(?:t|tpa|tpy)(?![\p{L}])/u, scale: 1e6, also: true },
  { pattern: /^\s?k(?:t|tpa|tpy|oz|lbs?|wmt|dmt|bbl)(?![\p{L}])/u, scale: 1e3, also: true },
  // A letter alone: $300M, US$2.5B, 40k. Without a currency, m may be metres; the plain reading stays.
  { pattern: /^(?:B|b)(?![\p{L}])/u, scale: 1e9 },
  { pattern: /^(?:M|MM|m|mm)(?![\p{L}])/u, scale: 1e6, also: true },
  { pattern: /^(?:k|K)(?![\p{L}])/u, scale: 1e3 },
];

/** Number words a scale word may follow: two million tonnes, half a billion, dos millones, deux milliards. */
const NUMBER_WORDS: Record<string, number> = {};
for (const [value, words] of [
  [0.5, "half|half a|medio|media|meio|meia|demi|un demi"],
  [1, "a|an|one|un|una|uno|um|uma|une"],
  [2, "two|dos|dois|duas|deux"],
  [3, "three|tres|três|trois"],
  [4, "four|cuatro|quatro|quatre"],
  [5, "five|cinco|cinq"],
  [6, "six|seis"],
  [7, "seven|siete|sete|sept"],
  [8, "eight|ocho|oito|huit"],
  [9, "nine|nueve|nove|neuf"],
  [10, "ten|diez|dez|dix"],
  [12, "twelve|a dozen|doce|doze|douze"],
  [20, "twenty|veinte|vinte|vingt"],
  [100, "a hundred|one hundred|cien|cem|cent"],
] as const)
  for (const word of words.split("|")) NUMBER_WORDS[word] = value;
const WORDED = new RegExp(
  `(?<![\\p{L}])(${Object.keys(NUMBER_WORDS)
    .sort((a, b) => b.length - a.length)
    .join(
      "|",
    )})(?=\\s(?:mil millones|mil milhões|billions?|millions?|thousands?|milliards?|millions?|millones|millón|milhões|milhão|bilhões|bilhão)(?![\\p{L}]))`,
  "giu",
);

// ---- Chinese text ----------------------------------------------------------------------------------------------

const CURRENCY = "美元|美金|人民币|元|澳元|加元|欧元|英镑|雷亚尔|比索|兰特|卢布|日元|港元|索尔|坚戈|图格里克";
const PHYSICAL = "公吨|吨|千克|公斤|克|公里|千米|米|公顷|平方公里|平方米|升|立方米|盎司|磅|桶|兆瓦|吉瓦|千瓦|瓦|英亩|英里|英尺";
const ARABIC = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?";
const CN_RUN = "[零〇一二两三四五六七八九十百千万亿]{2,}";
// 千克, 千米 and 千瓦 are units: 6080千克 is 6,080 kilograms.
const CN_SCALE = "[十百千]?万亿|[十百千]?[万亿]|千(?![克米瓦])";
const CHINESE_FIGURE = new RegExp(
  `(?<![A-Za-z\\d.,:：])(?<a>${ARABIC}|${CN_RUN})(?:\\s?(?<as>${CN_SCALE}))?(?:\\s*(?:-|—|–|~|～|至|到)\\s*(?<b>${ARABIC}|${CN_RUN})(?:\\s?(?<bs>${CN_SCALE}))?)?\\s*(?<pct>%|％|个百分点)?(?<unit>(?:${CURRENCY}|${PHYSICAL})(?:/(?:吨|年|天|盎司|磅))?)?`,
  "gu",
);
export const CN_SCALES: Record<string, number> = { 千: 1e3, 万: 1e4, 十万: 1e5, 百万: 1e6, 千万: 1e7, 亿: 1e8, 十亿: 1e9, 百亿: 1e10, 千亿: 1e11, 万亿: 1e12 };
/**
 * The round part of a whole number: its trailing zeros, but never more than leave two leading digits. 3000 may stand
 * for 2,980, and 1000万 for 10.4 million, but not for 5 million: a round figure is still near its source.
 */
const roundUnit = (value: number) => {
  if (!Number.isInteger(value) || value < 100) return 1;
  const digits = String(value);
  return 10 ** Math.min(digits.match(/0*$/)![0].length, digits.length - 2);
};
/** Precision of a figure the copy writes: its last decimal, or the round part of a whole number. */
export function precision(digits: string, scale: number, percent: boolean): number {
  const decimals = digits.includes(".") ? digits.split(".")[1]!.length : 0;
  if (decimals) return 10 ** -decimals * scale;
  return percent ? scale : roundUnit(Number(digits.replace(/,/g, ""))) * scale;
}

const PERCENT = /百分之([零〇一二两三四五六七八九十百]+(?:点[零〇一二三四五六七八九]+)?|\d+(?:\.\d+)?)/g;
const CURRENCY_UNIT = new RegExp(`^(?:${CURRENCY})$`);
/** Dates, years, quarters and half-years, in the order they are taken out: their digits are no figures. */
const CALENDAR = [
  /\d{4}年\d{1,2}月\d{1,2}日/g,
  /(?<!\d)\d{1,2}月\d{1,2}日/g,
  /\d{4}年\d{1,2}月(?!\d)/g,
  /(?<![\d.])\d{4}\s*(?:-|—|–|~|～|至|到)\s*\d{4}年(?!代)/g,
  /(?<![\d.])\d{4}(?:财)?年(?!代)/g,
  /(?<![A-Za-z])FY\s?'?(?:\d{2}|\d{4})(?!\d)/g,
  /第?[一二三四1-4]季度|(?<![A-Za-z])Q[1-4](?!\d)/g,
  /[上下]半年|(?<![A-Za-z])H[12](?!\d)/g,
  /(?<![\d.])\d{1,2}月(?!\d)/g,
];

/** The figures of a Chinese text: 25亿, 两千万, 百分之三点五, both ends of 10至12亿美元. */
function chineseFigures(original: string): SourceNumber[] {
  let text = original;
  const out: SourceNumber[] = [];
  for (const pattern of CALENDAR) text = text.replace(pattern, (taken) => " ".repeat(taken.length));
  text = text.replace(PERCENT, (taken, digits: string) => {
    const [whole, fraction] = digits.split("点");
    const base = /\d/.test(whole!) ? Number(whole) : chineseNumber(whole!);
    if (base === null) return taken;
    out.push({ value: fraction ? Number(`${base}.${[...fraction].map((c) => CN_DIGIT[c]).join("")}`) : base, scaled: false });
    return " ".repeat(taken.length);
  });
  for (const m of text.matchAll(CHINESE_FIGURE)) {
    const g = m.groups!;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 8);
    // A time of day (10:30), an enumeration (1、) or a numeral inside a word is not a figure.
    if (/^[:：]\d/.test(after) || (/^、/.test(after) && !g.unit && !g.pct)) continue;
    const money = CURRENCY_UNIT.test(g.unit?.replace(/\/.*$/, "") ?? "");
    // In a range the scale and unit written once belong to both ends: 10至12亿美元.
    for (const end of [{ digits: g.a!, scale: g.as ?? g.bs }, ...(g.b ? [{ digits: g.b, scale: g.bs }] : [])]) {
      const arabic = /\d/.test(end.digits);
      const base = arabic ? Number(end.digits.replace(/,/g, "")) : chineseNumber(end.digits);
      // A numeral run with no digit in it (千万不要, 万一) is a word, not a number.
      if (base === null || (!arabic && !/[一二两三四五六七八九]/.test(end.digits))) continue;
      const value = base * (end.scale ? CN_SCALES[end.scale]! : 1);
      if (!g.pct && !g.unit && !end.scale && Number.isInteger(value) && value <= 10) continue;
      out.push({ value, scaled: !!end.scale || (!arabic && /[万亿]/.test(end.digits)), ...(money ? { money } : {}) });
    }
  }
  return out;
}

// ---- Reading the source ---------------------------------------------------------------------------------------

/** The currencies told apart when an amount is matched; a bare $ or "pesos" does not say whose, so it matches any. */
export type Currency = "USD" | "CAD" | "AUD" | "BRL" | "HKD" | "EUR" | "GBP" | "PEN" | "CNY" | "pesos";
const CURRENCY_BEFORE: [RegExp, Currency][] = [
  [/(?:US\$|U\$S|USD)\s?$/i, "USD"],
  [/(?:C\$|CA\$|CAD)\s?$/, "CAD"],
  [/(?:A\$|AU\$|AUD)\s?$/, "AUD"],
  [/(?:R\$|BRL)\s?$/, "BRL"],
  [/(?:HK\$|HKD)\s?$/, "HKD"],
  [/(?:€|EUR)\s?$/, "EUR"],
  [/(?:£|GBP)\s?$/, "GBP"],
  [/(?:S\/\.?|PEN)\s?$/, "PEN"],
  [/(?:RMB|CNY|人民币)\s?$/, "CNY"],
];
const CURRENCY_AFTER: [RegExp, Currency][] = [
  [/^\s?(?:de |d'|of )?(?:US dollars?|USD|d[oó]lares (?:estadounidenses|americanos)|dollars américains|美元)/iu, "USD"],
  [/^\s?(?:de |d'|of )?(?:euros?|EUR|欧元)/iu, "EUR"],
  [/^\s?(?:de |d')?(?:soles|PEN)(?![\p{L}])/iu, "PEN"],
  [/^\s?(?:yuan|renminbi|RMB|CNY|人民币|元)/iu, "CNY"],
  [/^\s?(?:de |d')?(?:reais|BRL)(?![\p{L}])/iu, "BRL"],
  [/^\s?(?:de |d')?pesos(?![\p{L}])/iu, "pesos"],
];
/** The currency an amount states, from the text right before its digits and right after its scale; undefined when it does not say. */
export const currencyOf = (before: string, after: string): Currency | undefined =>
  (CURRENCY_BEFORE.find(([pattern]) => pattern.test(before)) ?? CURRENCY_AFTER.find(([pattern]) => pattern.test(after)))?.[1];

const MONEY_BEFORE = /(?:[$€£¥₮]|\b(?:USD|CAD|AUD|EUR|GBP|CNY|RMB|BRL|ZAR|RUB|JPY|HKD|PEN|KZT|MNT|COP|CLP|MXN|ARS)|S\/\.?|人民币)\s?$/i;
const MONEY_AFTER =
  /^[\s-]?(?:de |d['’]|of )?(?:(?:US|U\.S\.|Canadian|Australian) )?(?:dollars?|d[oó]lares|euros?|pounds sterling|yuan|renminbi|pesos|soles|reais|rand|rubles?|roubles?|tenge|USD|CAD|AUD|EUR|GBP|CNY|RMB|BRL|ZAR|RUB|PEN|CLP|MXN|ARS|COP)(?![\p{L}])/iu;
/** Whether the text says a number is money, not tonnes or ounces that happen to have the same digits. */
const isMoney = (before: string, after: string) => MONEY_BEFORE.test(before) || MONEY_AFTER.test(after);

interface SourceNumber {
  value: number;
  /** Written with a scale word (million, 亿). */
  scaled: boolean;
  currency?: Currency;
  money?: boolean;
}

/** The scale a range writes once, at its far end: 7-9 million tons, entre 15 y 20 millones, US$10 to US$12 billion. */
const RANGE_END = /^\s?(?:-|–|—|to|and|or|a|y|e|o|à|et|ou)\s?(?:US\$|[CAR]?\$|€|£)?\s?\d+(?:[.,]\d+)*/iu;

/** The numbers of a source, with its text as read and the style its digits are grouped in. */
export function sourceNumbers(texts: readonly string[], language: string | null) {
  const text = texts.join("\n").normalize("NFKC");
  const style = numberStyle(text, language);
  const numbers: SourceNumber[] = [];
  // Digit strings, each read every way the text's own style leaves open, with the scale words or letters that follow.
  for (const m of text.matchAll(/(?<![\p{L}\d])(\d+(?:[.,]\d+)*)/gu)) {
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 24);
    const before = text.slice(Math.max(0, m.index! - 4), m.index!);
    const currency = /(?:US|[CAR]|HK)?\$\s?$|[€£¥]\s?$/.test(before);
    const range = after.match(RANGE_END);
    const scale =
      SCALES.find((s) => s.pattern.test(after)) ?? (range ? SCALES.find((s) => !s.also && s.pattern.test(after.slice(range[0].length))) : undefined);
    const shared = !!scale && !scale.pattern.test(after);
    const scaleText = scale ? (shared ? range![0] : "") + (shared ? after.slice(range![0].length) : after).match(scale.pattern)![0] : "";
    const sign = text.slice(Math.max(0, m.index! - 5), m.index!),
      unit = text.slice(m.index! + m[0].length + scaleText.length, m.index! + m[0].length + scaleText.length + 32);
    const paid = currencyOf(sign, unit);
    const kind = { ...(paid ? { currency: paid } : {}), ...(isMoney(sign, unit) ? { money: true } : {}) };
    for (const reading of readingsOf(m[1]!, style)) {
      if (scale) numbers.push({ value: reading * scale.scale, scaled: true, ...kind });
      if (!scale || shared || (scale.also && !currency)) numbers.push({ value: reading, scaled: false });
      if (/^\s?(?:basis points|bps)\b/i.test(after)) numbers.push({ value: reading / 100, scaled: false });
    }
  }
  // Thousands grouped with a space: 50 000 tonnes, USD 104 100 millones.
  for (const m of text.matchAll(/(?<![\p{L}\d.,])([1-9]\d{0,2}(?: \d{3})+)(?:[.,](\d+))?(?!\d)/gu)) {
    const after = text.slice(m.index! + m[0].length, m.index! + m[0].length + 24);
    const scale = SCALES.find((s) => !s.also && s.pattern.test(after));
    const scaleText = scale ? after.match(scale.pattern)![0] : "";
    const money = isMoney(text.slice(Math.max(0, m.index! - 5), m.index!), after.slice(scaleText.length));
    const value = Number(`${m[1]!.split(" ").join("")}${m[2] ? `.${m[2]}` : ""}`);
    numbers.push({ value: value * (scale?.scale ?? 1), scaled: !!scale, ...(money ? { money } : {}) });
  }
  for (const m of text.matchAll(WORDED)) {
    const after = text.slice(m.index! + m[0].length);
    const scale = SCALES.find((s) => s.pattern.test(after))!;
    numbers.push({ value: NUMBER_WORDS[m[1]!.toLowerCase()]! * scale.scale, scaled: true });
  }
  // A Chinese source is also read the way the copy is (25亿, 两千万). Only then: in a Latin text it would add the
  // unscaled digits of "2.5 billion" back as a reading.
  if (/\p{Script=Han}/u.test(text)) numbers.push(...chineseFigures(text));
  return { numbers, text, style };
}

/** A source value supports a copy value when it rounds or truncates to it at the copy's own precision. */
export function supports(source: number, copy: number, unit: number): boolean {
  const wanted = Math.round(copy / unit),
    q = source / unit;
  return Math.round(q) === wanted || Math.trunc(q + 1e-9) === wanted;
}

/** The languages whose number and scale words are read. */
export const WORD_LANGUAGES = new Set(["zh", "en", "es", "pt", "fr"]);
