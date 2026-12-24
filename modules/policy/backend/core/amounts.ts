/**
 * Numbers as values, with what they count (TASK-1064). Pure. An official text writes “DOLARES ESTADOUNIDENSES DOSCIENTOS
 * MILLONES (USD 200.000.000)” or “处五万元以上”, a page says “2 亿美元” or “5 万元以上”: here both are the same value and
 * unit, so a program can tell whether a number of ours stands in the words it is taken from. What cannot be read for sure
 * gives no value: a sentence that rests on it is then refused, never let through.
 */
import { foldKeepingPositions, MONTH_NAMES, SPANISH_HUNDREDS, SPANISH_TENS, SPANISH_UNITS, writtenDates } from "./written-dates.ts";

type Quantity = "%" | "times" | "hour" | "day" | "workday" | "week" | "month" | "year" | "usd" | "ars" | "cny" | "eur" | "ha" | "km2" | "km" | "m" | "t" | "mu";
/** `date`: part of a calendar date; `ref`: the number of an article, an annex, a standard or another document. */
export type Unit = Quantity | "date" | "ref";
/**
 * `values` are the readings a number may have: “10～20 万元” may begin with 10 or with 100000. Those of a date are the parts
 * it gives, “2027y”, “7m”, “8d”. `round`: it is told as a round number, and so far below and above it is still right.
 */
export type Amount = { from: number; to: number; values: string[]; unit: Unit | null; round?: readonly [below: number, above: number] };

/** A decimal number in figures, without separators and idle zeros, times a power of ten. */
function decimal(whole: string, fraction: string, power = 0): string {
  const digits = whole + fraction.padEnd(power, "0"),
    point = whole.length + power;
  const left = digits.slice(0, point).replace(/^0+(?=\d)/u, "") || "0",
    right = digits.slice(point).replace(/0+$/u, "");
  return right ? `${left}.${right}` : left;
}
/** “1.500.000”, “1,500.50”, “3,5”: which sign groups and which is the point depends on the language where one alone cannot tell. */
function figures(raw: string, spanish: boolean, power: number): string[] {
  const signs = raw.replace(/\d/gu, ""),
    last = raw.search(/[.,]\d*$/u);
  const read = (point: number) => decimal(raw.slice(0, point < 0 ? undefined : point).replace(/[.,]/gu, ""), point < 0 ? "" : raw.slice(point + 1), power);
  if (!signs) return [read(-1)];
  const grouped = /^\d{1,3}(?:[.,]\d{3})+$/u.test(raw);
  if (new Set(signs).size === 2) return /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*[.,]\d+$/u.test(raw) ? [read(last)] : [];
  if (signs.length > 1) return grouped ? [read(-1)] : [];
  if (!grouped || raw.startsWith("0")) return [read(last)];
  if (signs === ".") return [read(spanish ? -1 : last)];
  return spanish ? [read(last), read(-1)] : [read(-1)];
}

const ENGLISH: Record<string, number> = { one: 1, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
for (const [at, word] of "two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty"
  .split(" ")
  .entries())
  ENGLISH[word] = at + 2;
const SMALL: Readonly<Record<string, number>> = { ...SPANISH_UNITS, ...SPANISH_TENS, ...SPANISH_HUNDREDS, ...ENGLISH };
const SCALES: Readonly<Record<string, number>> = { mil: 3, thousand: 3, millon: 6, millones: 6, million: 6, billion: 9, billon: 12, billones: 12 };
const ORDINALS: Readonly<Record<string, number>> = Object.fromEntries(
  ["primer", "segund", "tercer", "cuart", "quint", "sext", "septim", "octav", "noven", "decim"].flatMap((stem, at) =>
    ["", "o", "a"].map((end) => [stem + end, at + 1]),
  ),
);
/** The value of number words that belong together: “doscientos mil millones”, “treinta y uno”, “two hundred thousand”. */
function spoken(words: readonly string[]): number | null {
  let total = 0,
    thousands = 0,
    rest = 0;
  for (const word of words) {
    if (word === "hundred") rest = (rest || 1) * 100;
    else if (word in SMALL) rest += SMALL[word]!;
    else if (SCALES[word] === 3) [thousands, rest] = [thousands + (rest || 1) * 1000, 0];
    else if (word in SCALES) [total, thousands, rest] = [total + (thousands + rest || 1) * 10 ** SCALES[word]!, 0, 0];
    else return null;
  }
  return total + thousands + rest;
}

const HAN_DIGITS = "〇一二三四五六七八九",
  HAN_SAME: Record<string, string> = { 零: "〇", 两: "二", 壹: "一", 贰: "二", 叁: "三", 肆: "四", 伍: "五", 陆: "六", 柒: "七", 捌: "八", 玖: "九" },
  HAN_TENS: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
/** “二〇二六”, “三万五千”, “一亿二千万”. */
function han(value: string): number {
  const signs = [...value.replace("廿", "二十").replace("卅", "三十")].map((sign) => HAN_SAME[sign] ?? sign);
  if (signs.every((sign) => HAN_DIGITS.includes(sign))) return Number(signs.map((sign) => HAN_DIGITS.indexOf(sign)).join(""));
  let large = 0,
    middle = 0,
    section = 0,
    digit = 0;
  for (const sign of signs) {
    if (HAN_DIGITS.includes(sign)) digit = HAN_DIGITS.indexOf(sign);
    else if (sign in HAN_TENS) [section, digit] = [section + (digit || (section ? 0 : 1)) * HAN_TENS[sign]!, 0];
    else if (sign === "万") [middle, section, digit] = [(section + digit || 1) * 1e4, 0, 0];
    else [large, middle, section, digit] = [(middle + section + digit || 1) * 1e8, 0, 0, 0];
  }
  return large + middle + section + digit;
}

/** One word for a number and what it counts: “en forma semestral” is every 6 months, “la mitad” 50%. (“Bianual” is said of both, twice a year and every two.) */
const TERMS: Readonly<Record<string, readonly [number, Quantity]>> = {
  anual: [1, "year"],
  anualidad: [1, "year"],
  bienal: [2, "year"],
  bienio: [2, "year"],
  trienal: [3, "year"],
  trienio: [3, "year"],
  quinquenal: [5, "year"],
  quinquenio: [5, "year"],
  mensual: [1, "month"],
  bimestral: [2, "month"],
  bimestre: [2, "month"],
  trimestral: [3, "month"],
  trimestre: [3, "month"],
  cuatrimestral: [4, "month"],
  cuatrimestre: [4, "month"],
  semestral: [6, "month"],
  semestre: [6, "month"],
  quincenal: [15, "day"],
  semanal: [1, "week"],
  doble: [2, "times"],
  triple: [3, "times"],
  mitad: [50, "%"],
};
const alternatives = (words: Iterable<string>) => [...words].sort((a, b) => b.length - a.length).join("|");
const WORD = alternatives([...Object.keys(SMALL).filter((word) => !/^primer/u.test(word)), ...Object.keys(SCALES), "hundred"]),
  PHRASE = `(?:${WORD})(?:(?: y | and | |-)(?:${WORD}))*`,
  HAN = "[〇零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟廿卅]";
const FIGURES = String.raw`\d+(?:[.,]\d+)*`,
  /** Behind figures: 万, 亿, 百万; mil, millones, mil millones; thousand, million. */
  SCALE = String.raw`(?: ?(?<zh>万亿|千万|百万|十万|[千万亿])(?!分)| (?<latin>mil millones|mil|millon(?:es)?|billon(?:es)?|thousand|million|billion)\b)?`;
const HAN_POWERS: Record<string, number> = { 千: 3, 万: 4, 十万: 5, 百万: 6, 千万: 7, 亿: 8, 万亿: 12 };
const NUMBER = new RegExp(
  [
    `(?<share>[百千])分之(?<part>${HAN}+(?:点${HAN}+)?|${FIGURES})`,
    `(?<below>${HAN}+)分之(?<above>${HAN}+)`,
    `(?<figures>${FIGURES})${SCALE}`,
    String.raw`\b(?<words>${PHRASE})\b(?: (?:coma|con|punto) (?<after>${PHRASE})\b(?= ?(?:por ciento|%|\()))?`,
    `(?<han>${HAN}+)`,
    // “半年”, “medio año”; not “上半年”.
    String.raw`(?<half>(?<![上下前后])半(?= ?年)|\bmedio(?= ano\b))`,
    String.raw`\b(?<ordinal>${alternatives(Object.keys(ORDINALS))})\b`,
    String.raw`\b(?<named>${alternatives(MONTH_NAMES.keys())})\b`,
    String.raw`\b(?<term>${alternatives(Object.keys(TERMS))})(?:e?s|mente)?\b`,
  ].join("|"),
  "gu",
);

/** What is counted stands behind the number, and behind the same number written again: “TREINTA (30) días hábiles”, “30 (treinta) días”, “dos (2) primeros años”. */
const AGAIN = String.raw`^(?: ?[(（] ?(?:(?:usd|u\$s|us\$|\$)? ?[\d.,]+ ?%?|${PHRASE}(?: por ciento)?|${HAN}+) ?[)）])?[)）]? ?(?:de |(?:primer|ultim)[oa]s )?`;
/** “一年半”, “dos años y medio” */
const AND_A_HALF = new RegExp(String.raw`${AGAIN}(?:年半|anos? y medio\b)`, "u");
const COUNTED: readonly (readonly [Quantity, RegExp])[] = (
  [
    ["%", "(?:%|por ciento|per ?cent|个?百分点|puntos? porcentual)"],
    ["workday", "(?:个?工作日|dias? (?:habil|laborabl)|(?:business|working) days?)"],
    ["day", String.raw`(?:个?自然日|日(?!元)|天|dias?\b|(?:calendar )?days?\b)`],
    ["hour", String.raw`(?:个?小时|horas?\b|hours?\b)`],
    ["week", String.raw`(?:个?星期|周|semanas?\b|weeks?\b)`],
    ["month", String.raw`(?:个?月|mes(?:es)?\b|months?\b)`],
    ["year", String.raw`(?:个?年|anos?\b|years?\b)`],
    ["usd", String.raw`(?:美元|美金|dolar|u\.?s\.? dollars?|usd\b|u\$s)`],
    ["ars", String.raw`(?:阿根廷)?(?:比索|pesos\b)`],
    ["eur", String.raw`(?:欧元|euros?\b)`],
    ["cny", "(?:元|人民币)"],
    ["times", String.raw`(?:倍|veces\b|times\b)`],
    ["ha", String.raw`(?:公顷|hectareas?\b|has?\b)`],
    ["km2", "(?:平方公里|平方千米|km2|kilometros? cuadrad)"],
    ["m", String.raw`(?:米|metros?\b(?! cu)|m\b)`],
    ["km", String.raw`(?:公里|千米|kilometros?\b|km\b)`],
    ["t", String.raw`(?:吨|toneladas?\b|tons?\b|t\b)`],
    ["mu", "亩"],
  ] as const
).map(([unit, words]) => [unit, new RegExp(AGAIN + words, "u")]);
/** The sign or the name of a currency may stand before its amount. */
const MONEY: readonly (readonly [Quantity, RegExp])[] = [
  ["usd", /(?:\busd|u\$s|us\$|\bdolares(?: estadounidenses)?|美元|美金)[ (（]*$/u],
  ["ars", /(?:\bars|\bpesos|比索)[ (（]*$/u],
  ["cny", /(?:人民币|[￥¥]|\bcny|\brmb)[ (（]*$/u],
  ["eur", /(?:\beur|€)[ (（]*$/u],
];
/** Words behind which a number is the name of something: “artículo 5”, “Ley N° 24.196”, “附件二”, “GB 39496”. */
const NAMED =
    /(?:\b(?:articulos?|arts?\.?|incisos?|incs?\.?|apartados?|puntos?|anexos?|titulos?|capitulos?|secci(?:on|ones)|clausulas?|ley(?:es)?|decretos?|resoluci(?:on|ones)(?: general)?|disposici(?:on|ones)|expedientes?|nros?\.?|numeros?|articles?|sections?|sec\.|act|annex|tabla|cuadro|(?:gb|aq|dz|tb|hj|yd|ka|iso|iram|db\d*)(?:\/[a-z])?)|\bn[°º.o]{0,2}|第|附[件表录]|[表图]|〔|\[)[ (（]*(?:n[°º.o]{0,2} ?)?$|[a-z]-?$/u,
  PER_THOUSAND = new RegExp(String.raw`${AGAIN}(?:‰|por mil\b)`, "u"),
  /** “第（三）项”, “4号”, “〔2023〕”; “三项条件” counts. */
  RANKED = /第 ?[(（]?$/u,
  LABEL = /^ ?(?:号|〕|\])/u,
  /** “同一年”, “最后一天”, “一年最多 4 次”: the year and the day, not how many; “施行后一年内” and “到期前一个月” are so many. */
  ANY_ONE = /(?:[同上下某每任这那该另]|最[前后]|(?:^|[^\p{L}\p{N}]|的)[前后])$/u,
  THE_ONE_BEFORE = /前$/u,
  SO_LONG = /^ ?(?:个月|\p{L}{1,3}?内)/u,
  ANY_ONE_OF = /^ ?(?:次|(?:个?月|年|天|日|周) ?(?:最多|至多|至少|不超过|[一二两三四五六七八九十\d]+ ?次))/u,
  /** “三次”, and the first of “二至三年”. */
  HAN_COUNTS = new RegExp(`^ ?(?:次|[至到~～—–-] ?${HAN})`, "u"),
  /** “1 de julio” */
  DAY_OF = new RegExp(String.raw`^(?:[°º]|er)? de (?:${alternatives(MONTH_NAMES.keys())})\b`, "u"),
  /** “300/2024”, “300/24” */
  OF_YEAR = /^\/(?:\d{4}|\d{2})\b/u,
  /** Between numbers of one list: “artículos 3, 5 y 7”, “第三至五条”. */
  LISTED = /^(?: ?[,、/—–-] ?| (?:y|e|o|a|al|and|or|to) |[至和及或到])$/u,
  SPAN = /^[)）]?(?: ?[~～—–-] ?| (?:a|y|e|o|u|to|and|or) |[至到或])$/u,
  IN_BRACKETS = /^ ?[(（] ?(?:usd|u\$s|us\$|\$)? ?$/u,
  /** What may stand between an ordinal and the time it counts: “el primer y segundo año”. */
  MORE_RANKS = new RegExp(`^(?:(?: ?,| (?:y|e|o|u|a|al)) (?:${alternatives(Object.keys(ORDINALS))}))+`, "u"),
  RANKS_JOINED = /^(?: ?,| y| e) $/u,
  TIME: readonly Quantity[] = ["day", "workday", "week", "month", "year"],
  /** “31 de diciembre del mismo año”, “同年12月31日”: of the year of the day before it. */
  SAME_YEAR_BEHIND = /^ (?:del?|de) (?:mismo|ese|este|dicho|citado|referido) ano\b/u,
  SAME_YEAR_BEFORE = /(?:同年|当年) ?$/u;

type Groups = Record<
  "share" | "part" | "below" | "above" | "figures" | "zh" | "latin" | "words" | "after" | "han" | "half" | "ordinal" | "named" | "term",
  string | undefined
>;
/** 千分之二 and “2 ‰” are 0.2%. */
const tenth = (value: string) => {
  const [whole, fraction = ""] = value.split(".") as [string, string?];
  return decimal(whole.slice(0, -1) || "0", whole.slice(-1) + fraction);
};
const inMetres = (kilometres: string) => {
  const [whole, fraction = ""] = kilometres.split(".") as [string, string?];
  return decimal(whole, fraction, 3);
};
const powerOf = ({ zh, latin }: Groups) => (zh ? HAN_POWERS[zh]! : latin === "mil millones" ? 9 : latin ? SCALES[latin]! : 0);
/** What a number may be, and what it is by its own words: a share, a rank or a month. */
function read(g: Groups, spanish: boolean): { values: string[]; unit: Unit | null } {
  if (g.share) {
    const [whole, fraction = ""] = g.part!.split("点");
    const value = /\d/u.test(g.part!) ? figures(g.part!, false, 0)[0]! : decimal(String(han(whole!)), [...fraction].map(han).join(""));
    return { values: [g.share === "百" ? value : tenth(value)], unit: "%" };
  }
  if (g.below) return { values: [`${han(g.above!)}/${han(g.below)}`], unit: null };
  if (g.figures) return { values: figures(g.figures, spanish, powerOf(g)), unit: null };
  if (g.han) return { values: [String(han(g.han))], unit: null };
  if (g.half) return { values: ["6"], unit: "month" };
  if (g.ordinal) return { values: [String(ORDINALS[g.ordinal]!)], unit: "ref" };
  if (g.named) return { values: [`${MONTH_NAMES.get(g.named)!}m`], unit: "date" };
  if (g.term) return { values: [String(TERMS[g.term]![0])], unit: TERMS[g.term]![1] };
  const n = spoken(g.words!.split(/ (?:y|and) |[ -]/u)),
    fraction = (g.after?.split(/ (?:y )?/u) ?? []).map((word) => SMALL[word] ?? Number.NaN);
  return { values: n === null || fraction.some(Number.isNaN) ? [] : [decimal(String(n), fraction.join(""))], unit: null };
}

/**
 * How far below and above a round number the exact one may lie: half of what its last digit counts, or all of that where it
 * is a hundredth, and never more than a tenth. “约 2.17 亿” is said of 217,384,215 and “约 1 亿” not of ten million; “近” is
 * said of less, “超过” of more.
 */
function roundedTo(value: number, digit: number, about: string): readonly [number, number] {
  const off = Math.min(value / 10, Math.max(digit / 2, Math.min(digit, value / 100)));
  return [about === "超过" || about === "逾" ? 0 : off, about === "近" ? 0 : off];
}

/**
 * Every number of a text. `spanish`: its figures are written the Spanish way. `counted`: numerals in Chinese signs only
 * where they count something, as in “两年” but not in “两类企业”; so our own sentences are read.
 */
export function amountsIn(text: string, { spanish = false, counted = false } = {}): Amount[] {
  const found: Amount[] = [];
  let folded = foldKeepingPositions(text, "NFKD");
  for (const { from, to, date } of writtenDates(text)) {
    found.push({ from, to, values: date.split("-").map((part, at) => `${Number(part)}${"ymd"[at]}`), unit: "date" });
    folded = folded.slice(0, from) + "\u0001".repeat(to - from) + folded.slice(to);
  }
  // 千伏 and 千瓦 are units of their own, and 千米 another word for 公里.
  folded = folded.replace(/(?<![十百万亿])千米/gu, "公里").replace(/千(?=[伏瓦克米卡帕])/gu, "\u0001");
  let last: Amount | null = null;
  const ranks = new Set<Amount>();
  for (const match of folded.matchAll(NUMBER)) {
    const g = match.groups as Groups,
      from = match.index,
      to = from + match[0].length,
      before = folded.slice(Math.max(0, from - 40), from),
      behind = folded.slice(to, to + 60);
    // ▯ stands for signs the readings of a scan do not agree on: a number that touches them is not known.
    if (/▯[.,\s]*$/u.test(text.slice(Math.max(0, from - 4), from)) || /^[.,\s]*▯/u.test(text.slice(to, to + 4))) continue;
    const one: Amount = { from, to, ...read(g, spanish) };
    const between = last ? folded.slice(last.to, from) : "x";
    const counts =
      COUNTED.find(([, words]) => words.test(g.ordinal ? behind.replace(MORE_RANKS, "") : behind))?.[0] ??
      MONEY.find(([, words]) => words.test(before))?.[0] ??
      (spanish && /(?<![a-z])\$ ?$/u.test(before) ? "ars" : null);
    // “第一年”, like “primer año”, is a year.
    const clause =
      (RANKED.test(before) && !(counts && TIME.includes(counts))) || LABEL.test(behind) || OF_YEAR.test(behind) || (last?.unit === "ref" && between === "/");
    const names = clause || (!counts && (NAMED.test(before) || (last?.unit === "ref" && LISTED.test(between))));
    // “un proyecto”, “一般”, “两类”: no number; “un (1) año”, “一年”, “二至三年” are.
    if (/^(?:una?|uno|one)$/u.test(match[0]) && !counts && !/^ ?\(1\)/u.test(behind)) continue;
    if (/^(?:ciento|mil)$/u.test(match[0]) && before.endsWith("por ")) continue;
    if (g.han && (counted || g.han.length === 1) && !counts && !clause && !HAN_COUNTS.test(behind)) continue;
    if (counted && /^[一1]$/u.test(match[0]) && (ANY_ONE.test(before) || ANY_ONE_OF.test(behind))) continue;
    if (counted && match[0] === "一" && THE_ONE_BEFORE.test(before) && !SO_LONG.test(behind)) continue;
    if (!one.values.length) continue;
    if (g.ordinal && counts && TIME.includes(counts)) {
      one.unit = counts;
      ranks.add(one);
    }
    if (!one.unit && !names && PER_THOUSAND.test(behind)) [one.values, one.unit] = [one.values.map(tenth), "%"];
    one.unit ??= names ? "ref" : counts;
    if (one.unit === "year" && AND_A_HALF.test(behind)) [one.values, one.unit] = [one.values.map((value) => String(Number(value) * 12 + 6)), "month"];
    const [value] = one.values as [string, ...string[]];
    if (one.unit === "ref") {
      if (/^\d{1,3}(?:\.\d{3})+$/u.test(match[0])) one.values = [match[0].replaceAll(".", "")];
      // “300/24” is of 2024.
      if (between === "/" && /^\d{2}$/u.test(match[0])) one.values.push(`${Number(value) < 50 ? 20 : 19}${match[0]}`);
    }
    // “2026 年”, “7 月”, “7 月 1 日”, “1 de julio”: the calendar, not a span of time.
    const calendar =
      one.unit === "year" && /^(?:19|20|21)\d{2}$/u.test(value)
        ? "y"
        : one.unit === "month" && /^ ?月/u.test(behind)
          ? "m"
          : (one.unit === "day" && /月 ?$/u.test(before)) || (/^(?:[1-9]|[12]\d|3[01])$/u.test(value) && DAY_OF.test(behind))
            ? "d"
            : spanish && last?.unit === "date" && /^ del? (?:ano )?$/u.test(between) && /^(?:19|20|21)\d{2}$/u.test(value)
              ? "y"
              : null;
    if (calendar) [one.values, one.unit] = [[`${value}${calendar}`], "date"];
    // “10～20 万元”, “3 a 5 millones”: the first may be meant in the unit of the second.
    if (last && !last.unit && SPAN.test(between)) {
      last.unit = one.unit;
      if (powerOf(g) && /^\d+$/u.test(last.values[0]!)) last.values = [...last.values, decimal(last.values[0]!, "", powerOf(g))];
    }
    const about = before
      .replace(/(?:usd|us\$|美元)? *$/u, "")
      .match(/(?:约|近|超过|逾) *$/u)?.[0]
      .trim();
    if (about) one.round = roundedTo(Number(value), 10 ** (powerOf(g) - (g.figures?.split(".")[1]?.length ?? 0)), about);
    found.push(one);
    last = one;
  }
  for (const one of found) if (one.unit === "km") [one.values, one.unit] = [one.values.map(inMetres), "m"];
  // “SEIS (6) y DOCE (12) meses”: what the second of the two counts, the first does.
  for (const [at, one] of found.entries()) {
    const again = found[at + 1];
    if (one.unit === null && again?.unit && IN_BRACKETS.test(folded.slice(one.to, again.from)) && one.values.some((value) => again.values.includes(value)))
      one.unit = again.unit;
    // “el primer y segundo año” are the first year, the second, and the first two.
    if (again && ranks.has(one) && ranks.has(again) && RANKS_JOINED.test(folded.slice(one.to, again.from))) {
      one.values.push(...again.values);
      again.values = one.values;
    }
  }
  // The parts of one date stand together: “2027年7月”, “7月8日”, “julio de 2027”.
  const dated = found
    .sort((a, b) => a.from - b.from)
    .reduce<Amount[]>((all, one) => {
      const previous = all.at(-1);
      const joined =
        one.unit === "date" &&
        previous?.unit === "date" &&
        one.values.length + previous.values.length < 4 &&
        /^(?: ?[年月] ?| del? (?:ano )?)$/u.test(folded.slice(previous.to, one.from));
      if (joined) all[all.length - 1] = { ...previous, to: one.to, values: [...previous.values, ...one.values] };
      else all.push(one);
      return all;
    }, []);
  let year: string | undefined;
  for (const one of dated) {
    if (one.unit !== "date") continue;
    const own = one.values.find((value) => value.endsWith("y"));
    if (own) year = own;
    else if (year && (SAME_YEAR_BEHIND.test(folded.slice(one.to, one.to + 20)) || SAME_YEAR_BEFORE.test(folded.slice(Math.max(0, one.from - 4), one.from))))
      one.values = [...one.values, year];
  }
  return dated;
}

/** Twelve months are a year, whichever of the two the original counts in. */
const inUnitsOf = (one: Amount, unit: Amount["unit"]): Amount[] => {
  const times = one.unit === "month" && unit === "year" ? 1 / 12 : one.unit === "year" && unit === "month" ? 12 : null;
  return times ? [one, { ...one, unit, values: one.values.map((value) => String(Number(value) * times)) }] : [one];
};
/**
 * The first number of ours that does not stand in the words it is taken from, or stands there only with another unit:
 * “30 天” is not “TREINTA (30) días hábiles”. A share must be written as one, unless those words are a table of `shares`.
 */
export function unfounded(ours: readonly Amount[], source: readonly Amount[], shares = false): { amount: Amount; why: "number" | "unit" } | null {
  for (const amount of ours) {
    const { unit, values, round } = amount;
    // A date stands for its year, month and day at once; the number of an article is none of a quantity.
    const near = (value: string) =>
      round !== undefined && values.some((ours) => Number(value) >= Number(ours) - round[0] && Number(value) <= Number(ours) + round[1]);
    // A year may stand alone in the original (“Presupuesto 2027”); a day or a month never does. “300/2024” may be “300 del 5 de junio de 2024”.
    const same = source
      .flatMap((one) => inUnitsOf(one, unit))
      .filter((one) =>
        unit !== "date"
          ? one.values.some(
              (value) => values.includes(value) || near(value) || (unit === "ref" && one.unit === "date" && values.includes(value.replace(/y$/u, ""))),
            )
          : one.unit === "date"
            ? values.every((value) => one.values.includes(value))
            : values.length === 1 && values[0]!.endsWith("y") && one.values.includes(values[0]!.slice(0, -1)),
      );
    if (!same.length) return { amount, why: "number" };
    if (unit === null || unit === "ref" || unit === "date") continue;
    if (!same.some((one) => one.unit === unit || (one.unit === null && (unit !== "%" || shares)))) return { amount, why: "unit" };
  }
  return null;
}
