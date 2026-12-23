/**
 * What the used reading has in the stead of words of the other one (TASK-1062). Pure. The two may divide a text into
 * lines in different ways, have them in another order, or differ in a word: then two lines are no longer one, but each
 * is another version of the other. Which one it is of say the signs that were laid on one another before the lines were
 * parted. That two sentences are alike is not asked for: where both readings have words at one place and these do not
 * agree, both are in doubt. Where nothing was laid on anything it can still be the article with the same number, a line
 * of about the same length there, or, in another order, one near it that reads alike.
 */
import { isItem } from "./clauses.ts";
import type { LayoutBlock } from "./layout.ts";
import { alike } from "./lines.ts";
import { headsClause, LEFT_OUT, type Sign, weightOf } from "./signs.ts";
import { isEmpty, type Stretch, sameWording, tells } from "./wording.ts";

/** The number of an item, "（一）", "b)" or "2.": a sentence can begin with it, and what introduces a list ends before the first one. */
const ITEM = String.raw`[（(]?\s*(?:[零〇一二三四五六七八九十]+|\d{1,2}|[a-zñ]|[ivx]{1,4})\s*[)）、.．]`;
const SENTENCE_END = new RegExp(String.raw`[;；。！？!?…]|\.(?=["”’»)\]]*\s+(?:${ITEM}\s*)?["“«(¿¡]?\p{Lu})|(?<!\d)[:：](?=\s*${ITEM})`, "gu");
/** The sentences of a line; a row of a table is one. */
export function sentencesOf(signs: readonly Sign[], line: Stretch, block: LayoutBlock): Stretch[] {
  if (block.html || block.text.includes("\t")) return [line];
  const out: Stretch[] = [];
  let from = line.from;
  for (const match of block.text.matchAll(SENTENCE_END)) {
    let to = from;
    while (to < line.to && signs[to]!.from < match.index) to++;
    // "4." is no sentence, it is the clause's.
    if (to === from || (to === from + 1 && headsClause(signs[from]))) continue;
    out.push({ from, to });
    from = to;
  }
  return from < line.to ? [...out, { from, to: line.to }] : out;
}

type Sides = {
  used: readonly LayoutBlock[];
  other: readonly LayoutBlock[];
  own: readonly Sign[];
  theirs: readonly Sign[];
  /** For each sign of the other reading its place in the used one, and the one it had before their lines were parted; −1 without one. */
  here: Int32Array;
  was: Int32Array;
  /** Whether the other reading has a sign of the used one at its place. */
  confirmed: (i: number) => boolean;
  /** What only the used reading has where some words of the other one stand. */
  onlyAt: (piece: Stretch) => Stretch;
  /** Whether neither reading is certain. */
  strict: boolean;
};

/** With so much of the shorter one in common two sentences are two versions of one. */
const ONE_SENTENCE = 0.6;
/** Lines of which one is not half as long as the other are not one line read twice. */
const AS_LONG = 0.5;

export function counterpartsOf({ used, other, own, theirs, here, was, confirmed, onlyAt, strict }: Sides) {
  const size = (signs: readonly Sign[], { from, to }: Stretch) => weightOf(signs.slice(from, to));
  /** The sign of the used reading that one of the other was laid on; −1 without one, or when a third one has it. */
  const linkOf = (j: number): number => {
    const i = here[j]! >= 0 ? here[j]! : was[j]! >= 0 && !confirmed(was[j]!) ? was[j]! : -1;
    return i >= 0 && used[own[i]!.block] ? i : -1;
  };
  const lineAt = (i: number): Stretch => {
    let [from, to] = [i, i];
    while (own[from - 1]?.line === own[i]!.line) from--;
    while (own[to]?.line === own[i]!.line) to++;
    return { from, to };
  };
  const sentences = new Map<number, Stretch[]>();
  const sentencesAt = (i: number): Stretch[] => {
    const { line, block } = own[i]!,
      known = sentences.get(line) ?? sentencesOf(own, lineAt(i), used[block]!);
    sentences.set(line, known);
    return known;
  };
  /** The sentence of the used reading that has a sign. */
  const sentenceWith = (i: number): Stretch => sentencesAt(i).find((sentence) => i < sentence.to)!;

  /** The sentences of the used reading that share the words of one of the other, and how much each of them does. */
  const sharing = ({ from, to }: Stretch): Map<Stretch, number> => {
    const shared = new Map<Stretch, number>();
    for (let j = from; j < to; j++) {
      const i = linkOf(j),
        one = i < 0 ? undefined : sentenceWith(i);
      if (one) shared.set(one, (shared.get(one) ?? 0) + theirs[j]!.weight);
    }
    return shared;
  };
  const versionsOf = (sentence: Stretch): Stretch[] => {
    const enough = strict ? Math.min : Math.max;
    return [...sharing(sentence)].flatMap(([one, common]) => (common >= ONE_SENTENCE * enough(size(theirs, sentence), size(own, one)) ? [one] : []));
  };

  /** Which signs of the used reading some sign of the other one was laid on. */
  const laid = new Uint8Array(own.length);
  const isLaid = (j: number) => own[linkOf(j)]?.is === theirs[j]!.is;
  for (const j of theirs.keys()) if (isLaid(j)) laid[linkOf(j)] = 1;
  /** What only the used reading has directly before or behind one of its signs, in the same sentence. */
  const beside = (i: number, step: 1 | -1): Stretch => {
    const { from, to } = sentenceWith(i);
    let at = i + step;
    while (from <= at && at < to && !laid[at]) at += step;
    return step > 0 ? { from: i + 1, to: at } : { from: at + 1, to: i };
  };
  /** Whether the readings have other words at a place; a clause or an item more is one that was left out. */
  const differ = (one: Stretch, two: Stretch): boolean => {
    if (isEmpty(one) && isEmpty(two)) return false;
    if (isEmpty(one)) return !headsClause(theirs[two.from]) && tells(theirs, two);
    if (isEmpty(two)) return !headsClause(own[one.from]) && tells(own, one);
    return !sameWording(own, one, theirs, two);
  };
  /** The sentences of the used reading that say something else at a place than a sentence of the other one laid on it. */
  const against = (sentence: Stretch): Stretch[] => {
    const found: Stretch[] = [];
    for (let from = sentence.from, to = from; from <= sentence.to; from = to + 1) {
      to = from;
      while (to < sentence.to && !isLaid(to)) to++;
      const [last, next] = [from > sentence.from ? linkOf(from - 1) : -1, to < sentence.to ? linkOf(to) : -1],
        sides = [last < 0 ? null : { i: last, only: beside(last, 1) }, next < 0 ? null : { i: next, only: beside(next, -1) }].filter((side) => side !== null),
        // What stands between two signs is beside both of them.
        places = sides.length > 1 && sides[0]!.only.to === next && last < next ? sides.slice(1) : sides,
        filled = places.filter(({ only }) => !isEmpty(only));
      if (filled.some(({ only }) => from < to && !differ(only, { from, to }))) continue;
      for (const { i, only } of filled.length ? filled : places) if (differ(only, { from, to })) found.push(sentenceWith(i));
    }
    return found;
  };

  const isArticle = (sign: Sign) => headsClause(sign) && !isItem(sign);
  let unlike: Stretch[] | null = null;
  /** The sentences of the used reading that nothing much was laid on. */
  const unlaid = (): Stretch[] => {
    if (unlike) return unlike;
    unlike = [];
    for (let i = 0; i < own.length && used[own[i]!.block]; i = lineAt(i).to)
      unlike.push(...sentencesAt(i).filter((one) => 2 * weightOf(own.slice(one.from, one.to).filter((_, n) => laid[one.from + n])) < size(own, one)));
    return unlike;
  };
  /** Those of them, on the same page or the one beside it, that read like a sentence of the other reading: it has the two in another order. */
  const farOff = ({ from, to }: Stretch): Stretch[] => {
    const { page } = other[theirs[from]!.block]!,
      words = theirs.slice(from, to);
    return unlaid().filter((one) => {
      const sign = own[one.from]!;
      if (Math.abs((used[sign.block]!.page ?? 0) - (page ?? 0)) > 1) return false;
      if (!(isArticle(sign) && isArticle(words[0]!) && sign.is === words[0]!.is) && !alike(own.slice(one.from, one.to), words)) return false;
      return !sameWording(own, one, theirs, { from, to });
    });
  };
  /**
   * What the used reading has at the place of sentences that were not laid on any of it: it can be the same ones, read
   * very differently. The article with the same number is the same one, whatever it says.
   */
  const besides = (piece: Stretch, alone: readonly Stretch[]): { one: Stretch; sameArticle: boolean }[] => {
    const only = onlyAt(piece),
      heads = new Set(alone.flatMap(({ from }) => (isArticle(theirs[from]!) ? [theirs[from]!.is] : []))),
      within = ({ from, to }: Stretch) => ({ from: Math.max(from, only.from), to: Math.min(to, only.to) });
    const asLong = (part: Stretch) => {
      const long = size(own, part);
      return long > 1 && alone.some((sentence) => Math.min(long, size(theirs, sentence)) >= AS_LONG * Math.max(long, size(theirs, sentence)));
    };
    /** The parts of a stretch that nothing was laid on. */
    const free = ({ from, to }: Stretch): Stretch[] => {
      const out: Stretch[] = [];
      for (let start = from, end = from; start < to; start = end + 1) {
        end = start;
        while (end < to && !laid[end]) end++;
        if (end > start) out.push({ from: start, to: end });
      }
      return out;
    };
    const found: { one: Stretch; sameArticle: boolean }[] = [];
    for (let i = only.from; i < only.to; i = lineAt(i).to) {
      const line = within(lineAt(i));
      for (const one of sentencesAt(i)) {
        if (one.to <= only.from || only.to <= one.from) continue;
        const sameArticle = isArticle(own[one.from]!) && heads.has(own[one.from]!.is);
        if (sameArticle || asLong(line) || asLong(within(one)) || free(within(one)).some(asLong)) found.push({ one, sameArticle });
      }
    }
    return found;
  };

  /** The sentences of some words of the other reading, line by line. */
  const sentencesIn = (piece: Stretch): Stretch[] => {
    const out: Stretch[] = [];
    for (let from = piece.from, to = from; from < piece.to; from = to) {
      while (to < piece.to && theirs[to]!.line === theirs[from]!.line) to++;
      out.push(...sentencesOf(theirs, { from, to }, other[theirs[from]!.block]!));
    }
    return out;
  };
  /** The signs a sentence of the other reading shares with one of the used one. */
  const sharedBy = (sentence: Stretch, one: Stretch): [i: number, j: number][] => {
    const out: [number, number][] = [];
    for (let j = sentence.from; j < sentence.to; j++) if (isLaid(j) && one.from <= linkOf(j) && linkOf(j) < one.to) out.push([linkOf(j), j]);
    return out;
  };
  /** Sentences of the used reading that the other one has there word for word: no other version of anything. */
  const matched = new Set<Stretch>();
  /**
   * What the used reading does not have in the same words where a piece stands: `rest`, sentence by sentence. At another
   * place it is the same sentence once more, under another article. `inBoth` are the signs of those it has.
   */
  const without = (piece: Stretch): { rest: Stretch[]; inBoth: [i: number, j: number][] } => {
    const { from, to } = onlyAt(piece),
      rest: Stretch[] = [],
      inBoth: [number, number][] = [];
    for (const sentence of strict ? sentencesIn(piece) : [piece]) {
      const same = strict && versionsOf(sentence).find((one) => from <= one.from && one.to <= to && sameWording(own, one, theirs, sentence)),
        last = rest.at(-1);
      if (same) {
        matched.add(same);
        inBoth.push(...sharedBy(sentence, same));
      } else if (last?.to === sentence.from) last.to = sentence.to;
      else rest.push({ ...sentence });
    }
    return { rest, inBoth };
  };

  /**
   * `versions`: the sentences some words of the other reading are another way to read. `doubts`: those that have other
   * words at a place, and what else can be meant by the same words; nothing may be concluded from these. `again`:
   * whether the words were laid on some of them. `inBoth`: the signs of the two that are the same there.
   */
  const counterparts = (piece: Stretch): { versions: Stretch[]; doubts: Stretch[]; again: boolean; inBoth: [i: number, j: number][] } => {
    const versions = new Set<Stretch>(),
      doubts = new Set<Stretch>(),
      inBoth: [number, number][] = [],
      alone: Stretch[] = [];
    for (const sentence of sentencesIn(piece)) {
      const found = versionsOf(sentence);
      if (!found.length) alone.push(sentence);
      for (const one of found) {
        versions.add(one);
        if (!sameWording(own, one, theirs, sentence)) doubts.add(one);
        inBoth.push(...sharedBy(sentence, one));
      }
      if (strict) for (const one of against(sentence)) doubts.add(one);
    }
    const again = doubts.size > 0;
    if (strict && alone.length)
      for (const { one, sameArticle } of besides(piece, alone)) {
        if (versions.has(one) || matched.has(one)) continue;
        doubts.add(one);
        if (sameArticle) versions.add(one);
      }
    if (strict && !doubts.size) for (const one of alone.flatMap(farOff)) doubts.add(one);
    return { versions: [...versions], doubts: [...doubts], again, inBoth };
  };

  /**
   * The parts of a line of the other reading that are lines of their own in the used one, as two paragraphs or the rows
   * of a table are. Between two of them it is divided where a sentence begins. Without that the words there go with the
   * one that has something else at that end, and stand by themselves where the used reading has a line of its own there.
   */
  const segmentsOf = (line: Stretch): Stretch[] => {
    type Span = Stretch & { line: number };
    const shared = new Map<number, number>(),
      links: [j: number, i: number][] = [];
    for (let j = line.from; j < line.to; j++) {
      const i = linkOf(j);
      if (i < 0) continue;
      links.push([j, i]);
      shared.set(own[i]!.line, (shared.get(own[i]!.line) ?? 0) + theirs[j]!.weight);
    }
    if (shared.size < 2) return [line];
    const spans: Span[] = [];
    for (const [j, i] of links) {
      const at = own[i]!.line,
        weight = shared.get(at)!;
      if (weight < LEFT_OUT && weight < ONE_SENTENCE * size(own, lineAt(i))) continue;
      const before = spans.findIndex((span) => span.line === at);
      // Lines whose words are mixed are not told apart.
      if (before >= 0) spans.splice(before, spans.length, { line: at, from: spans[before]!.from, to: j + 1 });
      else spans.push({ line: at, from: j, to: j + 1 });
    }
    const cuts = new Set<number>(),
      begins = sentencesOf(theirs, line, other[theirs[line.from]!.block]!).map((sentence) => sentence.from);
    for (const [k, next] of spans.entries()) {
      const last = spans[k - 1];
      if (!last) continue;
      const between = begins.filter((j) => last.to <= j && j <= next.from);
      if (between.length) {
        cuts.add(Math.min(...between));
        cuts.add(Math.max(...between));
        continue;
      }
      const [end, start] = [linkOf(last.to - 1), linkOf(next.from)],
        isOpen = (i: number, at: number) => own[i]?.line === at && !confirmed(i),
        [tail, head] = [isOpen(end + 1, last.line), isOpen(start - 1, next.line)];
      let at = end + 1;
      while (at < start && (confirmed(at) || own[at]!.line === last.line || own[at]!.line === next.line)) at++;
      if (at < start || (head && !tail)) cuts.add(last.to);
      if (at < start || !(head && !tail)) if (!(head && tail) || next.from === last.to) cuts.add(next.from);
    }
    const out: Stretch[] = [];
    let from = line.from;
    for (const cut of [...cuts, line.to].sort((a, b) => a - b)) {
      if (cut > from) out.push({ from, to: cut });
      from = cut;
    }
    return out;
  };

  return { counterparts, without, segmentsOf, sentenceWith };
}
