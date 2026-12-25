// Amounts in the Chinese copy, settled against the source without a model. The writer is told to keep figures as they
// are, so "US$4.400 millones" came out as "US$4.400 百万" (read as 4.4 million; it is 4.4 billion), and sometimes it
// converts on its own and lands on the wrong scale: "US$ 175 millones" became "175亿美元", a hundred times too much
// (2026-12-17). The rules here change a figure only when the source itself says what it should be:
//   1. an amount left in a foreign scale word or in 百万 is written in 万/亿 with its currency in Chinese;
//   2. an amount the source does not support, whose digits it does have as money at one other scale, takes the source's value;
//      when the source has them at several scales nobody can tell which was meant, and the sentence is left out. An
//      amount that may be right although the source does not state it (a difference, a rate, a total, one the copy
//      already gives the source's value beside, one read off an image or written in a way this module cannot read) stays;
//   3. a number copied from a text that groups with dots (90,6%, 95.000 吨) is written as Chinese readers read it.
// Anything else stays as written. What still looks misscaled after that is named (misscaledAmounts), so the daily
// message can ask a person to look. Pure.
import { CN_SCALES, type Currency, currencyOf, precision, readingsOf, SCALES, sourceNumbers, supports, WORD_LANGUAGES } from "./figures.ts";

export interface FigureCopyText {
  titleZh: string;
  summaryZh: string;
  reasonZh: string | null;
}
export interface FigureChange {
  field: "title" | "summary" | "reason";
  from: string;
  /** What it was replaced with; null when the clause or sentence holding it was left out. */
  to: string | null;
}

const NAMES: Record<Currency, string> = {
  USD: "美元",
  CAD: "加元",
  AUD: "澳元",
  BRL: "雷亚尔",
  HKD: "港元",
  EUR: "欧元",
  GBP: "英镑",
  PEN: "索尔",
  CNY: "元",
  pesos: "比索",
};
const CHINESE: Record<string, Currency> = {
  美金: "USD",
  人民币: "CNY",
  ...Object.fromEntries(Object.entries(NAMES).map(([code, name]) => [name, code as Currency])),
};

/** Scale words a writer left in the source's language; what each is worth is read from SCALES. */
const FOREIGN =
  "[\\s-]?(?:mil millones|mil milh[õo]es|billions?|bn|millones|mill[oó]n|millions?|milliards?|milh(?:ões|ão)|bilh(?:ões|ão)|[mMB])(?![\\p{L}\\d/²³])";
/** An amount in the copy: a currency before or after it, digits, and a scale. */
const MONEY = new RegExp(
  "(?<![A-Za-z\\d.,])(?<pre>US\\$|U\\$S|USD|RMB|CNY|CA?\\$|CAD|AU?\\$|AUD|R\\$|HK\\$|€|EUR|£|GBP|\\$)?\\s?" +
    "(?<!\\d)(?<digits>[1-9]\\d{0,2}(?:[ \\u00a0\\u202f]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)*)" +
    `(?:\\s?(?<cn>[十百千]?万亿|[十百千]?[万亿]|百万)|(?<foreign>${FOREIGN}))` +
    "(?:\\s?(?<post>美元|美金|加元|澳元|雷亚尔|港元|欧元|英镑|索尔|比索|人民币|元))?",
  "gu",
);
/** A figure that is one end of a range is left alone: changing one end would make the pair nonsense. */
const RANGE_BEFORE = /\d\s*(?:[十百千]?[万亿]|百万)?\s*(?:-|—|–|~|～|至|到)\s*$/u;
const RANGE_AFTER = /^\s*(?:-|—|–|~|～|至|到)\s*\d/u;
const HAN = /\p{Script=Han}/u;

/**
 * An amount spelled out in words this module cannot read ("two hundred and fifty million", "doscientos cincuenta
 * millones"): the copy may be right and the source's digits another amount, so nothing is taken for a wrong scale.
 */
const SPELLED_OUT =
  /(?<!\p{L})(?:\p{L}+(?:teen|ty)|eleven|hundred|quarter|\p{L}*(?:cientos|cientas|entos)|ciento|quinientos|\p{L}+(?:enta|einta)|quince|cinquante|soixante|trente|quarante|cents?)[\s-](?:\p{L}+[\s-]){0,3}?(?:millions?|billions?|millones|milliards?|milhões|bilhões)(?!\p{L})/iu;

/** 4.4e9 as 44亿, 1.38e7 as 1380万, 13011503 as 1301.1503万; below ten thousand the digits, grouped. */
export function chineseAmount(value: number): string {
  const [unit, name] = value >= 1e12 ? [1e12, "万亿"] : value >= 1e8 ? [1e8, "亿"] : value >= 1e4 ? [1e4, "万"] : [1, ""];
  const scaled = Number((value / unit).toPrecision(10));
  return `${unit === 1 ? scaled.toLocaleString("en-US", { maximumFractionDigits: 4 }) : scaled}${name}`;
}

/**
 * Words in an amount's clause that say the writer may have worked it out: a change, a rate, what is left, a total, a
 * conversion. "同比增加3.2亿美元" beside "$3.2 billion, up from $2.88 billion" is right, although 3.2 is also the revenue's digits.
 */
const DERIVED =
  /增(?!资)|减|升|降|上涨|下跌|下滑|提高|扩大|缩|高出|超出|高于|低于|多出|多赚|多付|多花|少[了付花赚]|相差|差额|差距|缺口|较|同比|环比|比(?!索|例|率|重|特|亚|利)|剩|余|尚需|还需|每|年均|月均|日均|人均|平均|[/／][年月日天吨]|合计|共计|总计|累计|合共|折合|约合|折算|相当于|即(?!将)/u;
const CLAUSE_BREAK = /[，。；！？\n]/u;
/** The clause of `text` around the figure from `start` to `end`. */
const clauseAround = (text: string, start: number, end: number) =>
  `${text.slice(0, start).split(CLAUSE_BREAK).at(-1)} ${text.slice(end).split(CLAUSE_BREAK, 1)[0]}`;
/** What a bare number can be counted in when the text says so elsewhere or in a way not read here: a table in US$ 000, "250 MMUSD". */
const UNREAD_UNITS = [1e3, 1e6, 1e9];
/** Stands behind a figure whose sentence is to be left out, until it is. */
const UNCLEAR = "\uE000";

const distinct = (values: number[]) => values.filter((v, i) => values.findIndex((w) => Math.abs(w - v) <= 1e-9 * Math.abs(v)) === i);
const significant = (digits: string) => digits.replace(/[^\d]/g, "").replace(/^0+|0+$/g, "").length;

/** Settles the figures of one article's model-written copy; the copy comes back unchanged when there is nothing to settle. */
export function settleFigures(
  copy: FigureCopyText,
  /** `image`: the writer was also sent an image, so an amount the texts do not have may be read off it. */
  source: { texts: readonly string[]; language: string | null; image?: boolean },
): { copy: FigureCopyText; changes: FigureChange[] } {
  const changes: FigureChange[] = [];
  let read: ReturnType<typeof sourceNumbers> | null = null;
  let own: number[] | null = null;
  /** Whether the copy, as written, gives this source amount somewhere already, rounded or not. */
  const stated = (value: number) => {
    own ??= sourceNumbers([copy.titleZh, copy.summaryZh, copy.reasonZh ?? ""], "zh").numbers.map((n) => n.value);
    return own.some((v) => Math.abs(v - value) <= 0.05 * value);
  };
  const settle = (field: FigureChange["field"], text: string): string => {
    if (!/\d/.test(text)) return text;
    read ??= sourceNumbers(source.texts, source.language);
    const { numbers, text: original, style } = read;
    /** Whether the source has this very digit string: then it is a copy of the source's writing, in the source's style. */
    const verbatim = (digits: string) => new RegExp(`(?<![\\d.,])${digits.replace(/[\u00a0\u202f]/g, " ").replace(/[.]/g, "\\.")}(?![.,]?\\d)`).test(original);
    const unclear: string[] = [];
    // In a language whose scale words are not read (250 juta, 250 Mio.), the copy's amount may be one the source does state.
    const unreadable = SPELLED_OUT.test(original) || !WORD_LANGUAGES.has(source.language?.toLowerCase().split(/[-_]/)[0] ?? "");

    let out = text.replace(MONEY, (whole: string, ...rest: unknown[]) => {
      const g = rest.at(-1) as Record<string, string | undefined>;
      const at = rest.at(-3) as number;
      const lead = whole.match(/^\s*/)![0];
      if ((!g.pre && !g.post) || RANGE_BEFORE.test(text.slice(0, at)) || RANGE_AFTER.test(text.slice(at + whole.length))) return whole;
      const scale = g.cn ? CN_SCALES[g.cn]! : SCALES.find((s) => s.pattern.test(g.foreign!))?.scale;
      if (!scale) return whole;
      const currency = g.post ? CHINESE[g.post] : currencyOf(g.pre!, "");
      const digits = g.digits!;
      const spaced = /[ \u00a0\u202f]/.test(digits);
      const readings = spaced ? [Number(digits.replace(/[ \u00a0\u202f]/g, "").replace(",", "."))] : readingsOf(digits, verbatim(digits) ? style : "comma");
      /** The precision a reading is given to: 2.5亿 to a tenth of 亿, 4,400 million to a hundred million. */
      const step = (value: number) => precision(String(Number((value / scale).toPrecision(12))), scale, false);
      const write = (value: number) => {
        const amount = currency ? `${chineseAmount(value)}${NAMES[currency]}` : `${g.pre ?? ""}${chineseAmount(value)}${g.post ?? ""}`;
        if (`${lead}${amount}` !== whole) changes.push({ field, from: whole.trim(), to: amount });
        return `${lead}${amount}`;
      };
      const comparable = numbers.filter((n) => !currency || !n.currency || n.currency === currency);
      const values = readings.map((reading) => reading * scale);
      const supported = distinct(values.filter((value) => comparable.some((n) => supports(n.value, value, step(value)))));
      const foreign = !!g.foreign || g.cn === "百万";
      if (supported.length) return supported.length === 1 && (foreign || (g.pre && g.post)) ? write(supported[0]!) : whole;
      // Not in the source at this scale. One digit alone (3亿 against "30 million") may be a coincidence, and so may two
      // when the amount can also come from an image.
      if (significant(digits) < (source.image ? 3 : 2) || unreadable || DERIVED.test(clauseAround(text, at, at + whole.length))) return whole;
      if (values.some((value) => numbers.some((n) => !n.scaled && UNREAD_UNITS.some((unit) => supports(n.value * unit, value, step(value)))))) return whole;
      const meant = distinct(
        values.flatMap((value) =>
          comparable
            .filter((n) => {
              if (!n.money || !n.scaled || n.value <= 0 || value <= 0) return false;
              const k = Math.round(Math.log10(n.value / value));
              return k !== 0 && Math.abs(k) <= 6 && supports(n.value / 10 ** k, value, step(value));
            })
            .map((n) => n.value),
        ),
      );
      if (!meant.length || meant.some(stated)) return whole;
      if (meant.length === 1) return write(meant[0]!);
      unclear.push(whole.trim());
      return whole + UNCLEAR;
    });

    if (unclear.length) {
      // A title loses the clause, a summary or reason the sentence; a field that is nothing else stays.
      // Done before the digits below are rewritten, so the sentence is still found by the figure it holds.
      let parts = out.split(field === "title" ? /(?<=[，；])/ : /(?<=[。；！？])/);
      let next = 0;
      for (const part of [...parts]) {
        const held = part.split(UNCLEAR).length - 1;
        if (!held) continue;
        const figures = unclear.slice(next, next + held);
        next += held;
        const kept = parts.filter((other) => other !== part);
        if (!HAN.test(kept.join(""))) continue;
        for (const from of figures) changes.push({ field, from, to: null });
        parts = kept;
      }
      out = parts.join("").replaceAll(UNCLEAR, "");
      if (field === "title") out = out.replace(/[，；]$/, "");
    }

    if (style === "dot")
      out = out.replace(/(?<![\d.,A-Za-z])(?:[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?|\d+,\d{1,2})(?![.,]?\d)/g, (digits) => {
        if (!verbatim(digits)) return digits;
        const to = digits.replace(/[.,]/g, (mark) => (mark === "." ? "," : "."));
        changes.push({ field, from: digits, to });
        return to;
      });
    return out;
  };
  const settled = {
    titleZh: settle("title", copy.titleZh),
    summaryZh: settle("summary", copy.summaryZh),
    reasonZh: copy.reasonZh === null ? null : settle("reason", copy.reasonZh),
  };
  return { copy: settled, changes };
}

const SCALED = /(?<![\d.,])(\d+(?:,\d{3})*(?:\.\d+)?)\s?([十百千]?万亿|[十百千]?[万亿]|百万)/gu;

/** The scaled figures of a copy whose digits the source has at another scale only: 175亿 where it says "175 millones". */
export function misscaledAmounts(copy: FigureCopyText, source: { texts: readonly string[]; language: string | null }): string[] {
  const figures = [...`${copy.titleZh}\n${copy.summaryZh}\n${copy.reasonZh ?? ""}`.matchAll(SCALED)];
  if (!figures.length) return [];
  const { numbers } = sourceNumbers(source.texts, source.language);
  const wrong = figures.filter(([, digits, unit]) => {
    const scale = CN_SCALES[unit!];
    if (!scale) return false;
    const value = Number(digits!.replaceAll(",", "")) * scale;
    const step = precision(digits!, scale, false);
    if (!value || numbers.some((n) => supports(n.value, value, step))) return false;
    return numbers.some((n) => {
      const k = n.scaled && n.value > 0 ? Math.round(Math.log10(n.value / value)) : 0;
      return k !== 0 && supports(n.value / 10 ** k, value, step);
    });
  });
  return [...new Set(wrong.map(([figure]) => figure))];
}
