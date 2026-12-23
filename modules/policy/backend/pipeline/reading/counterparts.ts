/**
 * What the used reading has in the stead of words of the other one (TASK-1062). Pure. The two may divide a text into
 * lines in different ways, have them in another order, or differ in a word: then two lines are no longer one, but each
 * is another version of the other. Which one it is of say the signs that were laid on one another before the lines were
 * parted. Where these say nothing, two lines of about the same length at one place can still be one.
 */
import type { LayoutBlock } from "./layout.ts";
import { headsClause, LEFT_OUT, type Sign, weightOf } from "./signs.ts";
import { type Stretch, sameWording } from "./wording.ts";

const SENTENCE_END = /[;；。！？!?…]|\.(?=["”’»)\]]*\s+["“«(¿¡]?\p{Lu})/gu;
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

  /** The sentences of the used reading that share the words of one of the other, and how much each of them does. */
  const sharing = ({ from, to }: Stretch): Map<Stretch, number> => {
    const shared = new Map<Stretch, number>();
    for (let j = from; j < to; j++) {
      const i = linkOf(j),
        one = i < 0 ? undefined : sentencesAt(i).find((sentence) => i < sentence.to);
      if (one) shared.set(one, (shared.get(one) ?? 0) + theirs[j]!.weight);
    }
    return shared;
  };
  const versionsOf = (sentence: Stretch): Stretch[] => {
    const enough = strict ? Math.min : Math.max;
    return [...sharing(sentence)].flatMap(([one, common]) => (common >= ONE_SENTENCE * enough(size(theirs, sentence), size(own, one)) ? [one] : []));
  };

  /**
   * `versions`: the sentences some words of the other reading are another way to read. `doubts`: those of them that say
   * it in other words, and what else can be meant by the same words; nothing may be concluded from these.
   */
  const counterparts = (piece: Stretch): { versions: Stretch[]; doubts: Stretch[] } => {
    const versions = new Set<Stretch>(),
      doubts = new Set<Stretch>(),
      alone: Stretch[] = [];
    for (let from = piece.from, to = from; from < piece.to; from = to) {
      while (to < piece.to && theirs[to]!.line === theirs[from]!.line) to++;
      for (const sentence of sentencesOf(theirs, { from, to }, other[theirs[from]!.block]!)) {
        const found = versionsOf(sentence);
        if (!found.length) alone.push(sentence);
        for (const one of found) {
          versions.add(one);
          if (!sameWording(own, one, theirs, sentence)) doubts.add(one);
        }
      }
    }
    if (!strict) return { versions: [...versions], doubts: [...doubts] };
    const only = onlyAt(piece);
    for (let i = only.from; alone.length && i < only.to; i = lineAt(i).to) {
      const line = lineAt(i),
        within = ({ from, to }: Stretch) => ({ from: Math.max(from, only.from), to: Math.min(to, only.to) });
      const asLong = (part: Stretch) => {
        const long = size(own, part);
        return long > 1 && alone.some((sentence) => Math.min(long, size(theirs, sentence)) >= AS_LONG * Math.max(long, size(theirs, sentence)));
      };
      const said = sentencesAt(i).filter((one) => one.to > only.from && one.from < only.to && !versions.has(one));
      for (const one of said) if (asLong(within(one)) || asLong(within(line))) doubts.add(one);
    }
    // It says something else than the words around it, so what shares some of them is the nearest to a version of it.
    if (!doubts.size && !versions.size) {
      const [nearest] = [...sharing(piece)]
        .filter(([one]) => here.subarray(piece.from, piece.to).some((i) => one.from <= i && i < one.to))
        .sort((a, b) => b[1] - a[1]);
      if (nearest) return { versions: [nearest[0]], doubts: [nearest[0]] };
    }
    return { versions: [...versions], doubts: [...doubts] };
  };

  /**
   * The parts of a line of the other reading that are lines of their own in the used one, as two paragraphs or the rows
   * of a table are. Words between two of them go with the one that has something else at that end, and stand by
   * themselves where the used reading has a line of its own there.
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
    const cuts = new Set<number>();
    for (const [k, next] of spans.entries()) {
      const last = spans[k - 1];
      if (!last) continue;
      const [end, start] = [linkOf(last.to - 1), linkOf(next.from)],
        isOpen = (i: number, at: number) => own[i]?.line === at && !confirmed(i),
        [tail, head] = [isOpen(end + 1, last.line), isOpen(start - 1, next.line)];
      let between = end + 1;
      while (between < start && (confirmed(between) || own[between]!.line === last.line || own[between]!.line === next.line)) between++;
      if (between < start || (head && !tail)) cuts.add(last.to);
      if (between < start || !(head && !tail)) if (!(head && tail) || next.from === last.to) cuts.add(next.from);
    }
    const out: Stretch[] = [];
    let from = line.from;
    for (const cut of [...cuts, line.to].sort((a, b) => a - b)) {
      if (cut > from) out.push({ from, to: cut });
      from = cut;
    }
    return out;
  };

  return { counterparts, segmentsOf };
}
