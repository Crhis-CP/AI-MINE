/**
 * The original as an interpretation reads and quotes it (TASK-1064). Pure. A quote of the model is looked up in the text
 * it was shown, however it wrote blanks, quotation marks or accents, and is kept in the original's own words; one that is
 * not there, or lies in a sentence the two readings of a scan have in different ways, proves nothing.
 */
import { type Amount, amountsIn, unfounded } from "../../core/amounts.ts";
import { foldKeepingPositions } from "../../core/written-dates.ts";
import { type Row, rowsIn } from "./numbered-rows.ts";

/** One part of the processing plan, as much of it as an interpretation needs. */
export type SourcePart = {
  /** What the model calls it, p12, and what the plan does. */
  ref: string;
  id: string;
  text: string;
  /** The same text, sign for sign, without the numbers the two readings of a scan have in different ways. */
  confirmed: string;
  /** The sentences those readings have in different words. */
  disputed: readonly string[];
  /** The provisions it belongs to; a short one may share its part with the next. */
  units: readonly string[];
  /** Where a position in the text stands, as readers are told: 第5条a项. */
  place: (at: number) => string | null;
};
/** Words of one part. */
export type Span = { part: SourcePart; from: number; to: number };
/** How the model cites: the part it saw the words in, and the words. */
export type Cited = { part: string | null; quote: string };

/** What a copyist skips or adds without another meaning: an article, 的, a number told again in figures. */
const IDLE = /\b(?:el|la|los|las|lo|un|una|del?|al)\b|的|[(]\s*(?:\$|u\$s|us\$|usd|ars)?\s*\d[\d.,]*\s*(?:%|[.]?-)?\s*[)]/gu,
  /** The article that the words begin with. */
  ARTICLE = /(?<!\p{L})(?:el|la|los|las|lo|una?)\s+$/iu;
/** Letters and digits alone, accents and case dropped, with the position each came from; `loosely` without what is idle. */
function flatten(text: string, loosely = false): { flat: string; at: number[] } {
  // “N°” is typed with either sign, and one of them folds to a letter.
  const letters = foldKeepingPositions(text.replace(/[ºª°]/gu, " "), "NFKD"),
    folded = loosely ? letters.replace(IDLE, (words) => " ".repeat(words.length)) : letters;
  let flat = "";
  const at: number[] = [];
  for (let i = 0; i < folded.length; i++)
    if (/[\p{L}\p{N}]/u.test(folded[i]!)) {
      flat += folded[i];
      at.push(i);
    }
  return { flat, at };
}
/** How much words say: a Chinese character is about two letters. */
const weight = (flat: string) => flat.length + (flat.match(/\p{Script=Han}/gu)?.length ?? 0);
const ENOUGH = 10,
  EXCERPT = 200,
  PIECES = 3,
  /** A sentence is no longer than that. */
  SENTENCE = 4_000;
/** Whether a sentence ends right before this position; the points of “ARTÍCULO 2°.- ”, “2.000.000” and “S.A. para” end none. */
function endsBefore(text: string, at: number): boolean {
  const last = text[at - 1]!;
  if (/[。；;！？\n]/u.test(last)) return true;
  if (last !== "." && last !== ":") return false;
  const next = text.slice(at, at + 20);
  return /^\s*(?:\n|$)/u.test(next) || (last === "." && /^\s+[\p{Lu}“"«¿¡(]/u.test(next));
}

/** The sentence a position stands in, no longer than one excerpt unless more is allowed. */
export function sentenceAround(text: string, from: number, to: number, most = EXCERPT): { from: number; to: number } {
  let start = from,
    end = to;
  while (start > 0 && !endsBefore(text, start) && to - start < most) start--;
  while (end < text.length && !endsBefore(text, end) && end - start < most) end++;
  while (start < from && /\s/u.test(text[start]!)) start++;
  while (end > to && /\s/u.test(text[end - 1]!)) end--;
  return { from: start, to: end };
}
/** The number or letter that a provision or an item begins with. */
const MARK =
  /^\s*(?:(?:art(?:[íi]culo|\.)\s*\d+|第[〇零一二两三四五六七八九十百\d]+条|[(（]?(?:[一二三四五六七八九十]{1,3}|\d{1,2}|[a-zñ]|[ivx]{1,4})[)）、.．])[\s.:：°º)\-–—]*)?$/iu;
/** Consecutive pieces of an excerpt's length, cut between words. */
function pieces({ part, from, to }: Span): Span[] {
  const out: Span[] = [];
  for (let at = from; at < to && out.length < PIECES; ) {
    let end = Math.min(to, at + EXCERPT);
    if (end < to) {
      const cut = part.text.slice(at, end).search(/[\s，,；;。][^\s，,；;。]*$/u);
      if (cut > EXCERPT / 2) end = at + cut + 1;
    }
    out.push({ part, from: at, to: end });
    at = end;
  }
  return out;
}

/** Every place of some words in a text, the first fifty. */
function placesIn(text: string, words: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(words); at >= 0 && found.length < 50; at = text.indexOf(words, at + 1)) found.push(at);
  return found;
}

export type Source = ReturnType<typeof openSource>;
/** What one call was shown. `spanish`: how the text writes its figures. */
export function openSource(parts: readonly SourcePart[], options: { spanish: boolean }) {
  const pages = parts.map((part) => ({ part, ...flatten(part.text) }));
  const starts: number[] = [];
  let all = "";
  for (const { flat } of pages) {
    starts.push(all.length);
    all += flat;
  }
  const pageAt = (at: number) => starts.findLastIndex((start) => start <= at);
  const disputed = pages.flatMap(({ part, flat }, page) =>
    part.disputed.flatMap((sentence) => {
      const words = flatten(sentence).flat,
        found: [number, number][] = [];
      for (let at = flat.indexOf(words); words && at >= 0; at = flat.indexOf(words, at + 1))
        found.push([starts[page]! + at, starts[page]! + at + words.length]);
      return found;
    }),
  );
  /**
   * Where a longer quote stands that differs from the original in idle words alone, once in the part it is said to be from.
   * Any other difference may be the one that matters: “现有矿山” for “新建矿山” is another rule.
   */
  const nearly = (quote: string, home: number): [number, number] | null => {
    const words = flatten(quote, true).flat;
    if (home < 0 || weight(words) < 2 * ENOUGH) return null;
    const { part, at } = pages[home]!,
      loose = flatten(part.text, true),
      [first, ...more] = placesIn(loose.flat, words);
    if (first === undefined || more.length) return null;
    const [from, to] = [loose.at[first]!, loose.at[first + words.length - 1]!],
      article = part.text.slice(0, from).match(ARTICLE)?.[0].length ?? 0;
    return [starts[home]! + at.indexOf(from - article), starts[home]! + at.indexOf(to) + 1];
  };
  /** Whether the words at `from` go on with the sentence that others end in, or begin one: “锂矿，按照销售收入的……百分之三计征” is two rows in one. */
  const goesOn = (from: number, before: number): boolean => {
    const page = pageAt(from),
      { part, at } = pages[page]!;
    const start = at[from - starts[page]!]!,
      sentence = sentenceAround(part.text, start, start + 1, SENTENCE);
    if (pageAt(before) === page && at[before - starts[page]!]! >= sentence.from) return true;
    return MARK.test(part.text.slice(sentence.from, start).replace(/[“"«(（]\s*$/u, ""));
  };
  /** The words at [from, to) of the flat text, part by part, whole words at either end. */
  const spans = (from: number, to: number): Span[] => {
    const out: Span[] = [];
    for (let page = pageAt(from); page < pages.length && starts[page]! < to; page++) {
      const { part, flat, at } = pages[page]!;
      const first = Math.max(0, from - starts[page]!),
        last = Math.min(flat.length, to - starts[page]!) - 1;
      if (last < first) continue;
      let [start, end] = [at[first]!, at[last]! + 1];
      const word = /[\p{Script=Latin}\p{N}]/u;
      while (start > 0 && word.test(part.text[start - 1]!) && word.test(part.text[start]!)) start--;
      while (end < part.text.length && word.test(part.text[end]!) && word.test(part.text[end - 1]!)) end++;
      while (end < part.text.length && /[。；.;)）”"%]/u.test(part.text[end]!)) end++;
      out.push({ part, from: start, to: end });
    }
    return out;
  };

  const amounts = new Map<SourcePart, Amount[]>();
  const amountsOf = (part: SourcePart) => {
    const known = amounts.get(part);
    if (known) return known;
    const read = amountsIn(part.confirmed, { spanish: options.spanish });
    amounts.set(part, read);
    return read;
  };
  let rows: Row[] | null = null;
  return {
    parts,
    spanish: options.spanish,
    /** What the text says number by number, where its words can be held against ours: a Chinese one. */
    rows(): readonly Row[] {
      rows ??= options.spanish ? [] : rowsIn(parts.map((part) => part.confirmed).join("\n"));
      return rows;
    },
    /** Where the words stand; a reason in Chinese when they prove nothing. */
    find({ part, quote }: Cited): { spans: Span[] } | { refused: string } {
      const wanted = quote.split(/\.{3,}|…+|\[\s*…?\s*\]|\(\s*…\s*\)/u).map((piece) => ({ piece, words: flatten(piece).flat }));
      const said = wanted.filter(({ words }) => weight(words) >= 6 || wanted.length === 1);
      if (!said[0]?.words) return { refused: "引文是空的" };
      const home = pages.findIndex((page) => page.part.ref === part);
      const out: Span[] = [];
      let after = 0;
      const inHome = (at: number) => home >= 0 && at >= starts[home]! && at < starts[home]! + pages[home]!.flat.length;
      /** In the part it was said to be in rather than elsewhere, behind the piece before it rather than earlier. */
      const nearest = (places: readonly number[]) => [places.filter(inHome), places].flatMap((some) => some.find((at) => at >= after) ?? some[0] ?? [])[0];
      for (const { piece, words } of said) {
        const places = placesIn(all, words),
          at = nearest(places);
        const place = at === undefined ? nearly(piece, home) : ([at, at + words.length] as const);
        if (!place) return { refused: "引文在原文里找不到" };
        if (disputed.some(([from, to]) => place[0] < to && from < place[1])) return { refused: "引的这一句，两遍识别对不上" };
        if (out.length && !goesOn(place[0], after - 1)) return { refused: "引文把两处的话接成了一句" };
        const found = spans(...place);
        if (weight(words) < ENOUGH && weight(pages[pageAt(place[0])]!.flat) > weight(words)) {
          // Two words may stand anywhere: they are taken for the sentence they are in, if it is clear which.
          if ((places.filter(inHome).length || places.length) > 1) return { refused: "引文太短，说不清是哪一句" };
          const [one] = found as [Span];
          out.push({ part: one.part, ...sentenceAround(one.part.text, one.from, one.to) });
        } else out.push(...found);
        after = place[1];
      }
      return { spans: out.flatMap(pieces) };
    },
    /** The numbers in these words, whole ones where the words cut one in two. */
    amountsIn: (quoted: readonly Span[]) => quoted.flatMap(({ part, from, to }) => amountsOf(part).filter((amount) => amount.to > from && amount.from < to)),
    /** The whole sentences that the words are from. */
    sentences: (quoted: readonly Span[]): Span[] => quoted.map(({ part, from, to }) => ({ part, ...sentenceAround(part.text, from, to, SENTENCE) })),
    /** Where a number stands that the quoted words leave out of their own sentence. `ours` must name every one of its kind there: then none was taken for another. */
    leftOut(quoted: readonly Span[], wanted: Amount, ours: readonly Amount[]): Span | null {
      const alike = this.sentences(quoted).flatMap(({ part, from, to }) =>
        amountsOf(part)
          .filter((amount) => amount.to > from && amount.from < to && amount.unit === wanted.unit)
          .map((amount) => ({ part, amount })),
      );
      const there = alike.find(({ amount }) => !unfounded([wanted], [amount]));
      if (!there || !alike.every(({ amount }) => ours.some((one) => one.unit === amount.unit && !unfounded([one], [amount])))) return null;
      return { part: there.part, ...sentenceAround(there.part.text, there.amount.from, there.amount.to) };
    },
    amounts: () => parts.flatMap(amountsOf),
    /** Whether a number is there that the two readings of a scan have in different ways: why nothing may rest on it. */
    doubtful: (quoted: readonly Span[], amount: Amount) =>
      !unfounded(
        [amount],
        quoted.flatMap(({ part }) => (part.confirmed === part.text ? [] : amountsIn(part.text, { spanish: options.spanish }))),
      ),
    /** Whether the provision speaks of shares, so that the bare numbers of its table are some. */
    shares: (quoted: readonly Span[]) => {
      const units = new Set(quoted.flatMap(({ part }) => part.units));
      return parts.some((part) => part.units.some((unit) => units.has(unit)) && /[%％‰]|百分|[费税益比]率|por ciento|al[ií]cuota|porcentaje/iu.test(part.text));
    },
    /** The quoted words as one text; an excerpt that was cut into pieces is whole again. */
    words: (quoted: readonly Span[]) =>
      quoted
        .map(({ part, from, to }, at) => {
          const before = quoted[at - 1];
          return `${before && (before.part !== part || before.to !== from) ? "\n" : ""}${part.text.slice(from, to)}`;
        })
        .join(""),
    /** The whole text of the provisions the words are from. */
    around: (quoted: readonly Span[]) => {
      const units = new Set(quoted.flatMap(({ part }) => part.units));
      return parts
        .filter((part) => part.units.some((unit) => units.has(unit)))
        .map((part) => part.text)
        .join("\n");
    },
  };
}
export const wordsOf = ({ part, from, to }: Span) => part.text.slice(from, to).trim();
