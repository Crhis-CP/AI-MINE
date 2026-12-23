/**
 * One text out of two readings of the same words (TASK-1062). Pure. A recognition writes a wrong digit as confidently
 * as a right one, and leaves a clause out without a word. So the better reading is the text, every line of the other
 * one is in the result as well, and a number counts only where both have it at the same place.
 */
import { alike, linesOf, SURE } from "./lines.ts";
import { sentencesOf } from "./counterparts.ts";
import { boundsOf, type Certain, type ReadBlock, type Reading, type Sheet, sheetOf } from "./sheet.ts";
import { headsClause, LEFT_OUT, type Sign, statedBy, weightOf } from "./signs.ts";
import { addsWords, isEmpty, type Stretch, sameWording, tells } from "./wording.ts";

export type { ReadBlock };

/** A place in a line where the readings differ: signs of the other one, and `instead` what only the used one has there. Either may be nothing. */
type Gap = Stretch & { instead: Stretch };

/** Two readings of one picture: the used one stands as it is, and what the other one says beyond it is given as well. */
function completed(sheet: Sheet): void {
  const { used, other, own, theirs, here, confirmed, known, elsewhere, around, isSpeck, counterparts, segmentsOf, sentenceWith, paragraphOf, putIn } = sheet;

  /** What only the used reading has beside one of its signs, in the same sentence; a number the other one has otherwise is one of these. */
  const only = (start: number, step: 1 | -1): Stretch => {
    const { from, to } = sentenceWith(start);
    let at = start + step;
    while (from <= at && at < to && !confirmed(at)) at += step;
    return step > 0 ? { from: start + 1, to: at } : { from: at + 1, to: start };
  };
  const gapsOf = (line: Stretch): Gap[] => {
    const gaps: Gap[] = [];
    for (let from = line.from, to = from; from <= line.to; from = to + 1) {
      to = from;
      while (to < line.to && !known(to)) to++;
      const beside = [...(from > line.from ? [only(here[from - 1]!, 1)] : []), ...(to < line.to ? [only(here[to]!, -1)] : [])],
        filled = beside.filter((one) => !isEmpty(one)),
        instead = filled.find((one) => alike(own.slice(one.from, one.to), theirs.slice(from, to))) ?? filled[0] ?? beside[0];
      if (instead && (to > from || !isEmpty(instead))) gaps.push({ from, to, instead });
    }
    return gaps;
  };
  /** Whether the readings have other words at a place, or one of them a few words more. */
  const differs = (gap: Gap): boolean => {
    const [signs, more] = isEmpty(gap.instead) ? [theirs, gap] : [own, gap.instead];
    if ((isEmpty(gap) || isEmpty(gap.instead)) && tells(signs, more)) return addsWords(signs, more);
    return !sameWording(own, gap.instead, theirs, gap);
  };
  /** The sign of the other reading that a place where it has nothing belongs to: the one before it, unless the used one ends a sentence there. */
  const holderOf = ({ from, instead }: Gap, line: Stretch): number => {
    const [before, first] = [from > line.from ? own[here[from - 1]!] : undefined, own[instead.from]!];
    const ends = !before || (from < line.to && /[.;:。；：！？!?…]/u.test(used[first.block]?.text.slice(before.to, first.from) ?? ""));
    return ends ? from : from - 1;
  };

  /**
   * Whether a sentence says something else than the used reading has there: other words, words missing in several
   * places, or another number. In one long paragraph a number alone is only marked: what is
   * the same around it says that it was misread, not which of the two is right.
   */
  const saysMore = (sentence: Stretch, line: Stretch, gaps: readonly Gap[], inTable: boolean, sure: boolean): boolean => {
    let missing = 0,
      places = 0;
    const isNumber = (signs: readonly Sign[], { from, to }: Stretch) => to - from === 1 && signs[from]!.number === "quantity";
    for (const gap of gaps) {
      const { from, to } = isEmpty(gap) ? { from: holderOf(gap, line), to: holderOf(gap, line) + 1 } : gap;
      if (to <= sentence.from || sentence.to <= from) continue;
      if (sure && isNumber(own, gap.instead) && isNumber(theirs, gap)) continue;
      if (differs(gap)) return true;
      if (!isEmpty(gap.instead) || !tells(theirs, gap)) continue;
      if (inTable) return true;
      places++;
      missing += weightOf(theirs.slice(Math.max(gap.from, sentence.from), Math.min(gap.to, sentence.to)));
    }
    return places > 1 && missing >= LEFT_OUT;
  };

  /** The words both readings have around a gap: a sign of the used one before it and one behind it; −1 without one. */
  const besideGap = (gap: Stretch, line: Stretch) => [gap.from > line.from ? here[gap.from - 1]! : -1, gap.to < line.to ? here[gap.to]! : -1] as const;
  /** Puts words between the ones they stand between in the other reading; what stands around them there stays as it is. */
  const splice = (gap: Stretch, line: Stretch): void => {
    const [before, after] = besideGap(gap, line),
      behind = paragraphOf(own[before]),
      paragraph = behind ?? paragraphOf(own[after]);
    if (paragraph === null) return;
    const [mine, said] = [used[paragraph]!.text, other[theirs[gap.from]!.block]!.text],
      [start, end] = boundsOf(theirs, gap, said);
    let [from, to] =
      behind === null
        ? [boundsOf(own, { from: after, to: after + 1 }, mine)[0], own[after]!.from]
        : [own[before]!.to, boundsOf(own, { from: before, to: before + 1 }, mine)[1]];
    if (behind === null) while (/\s/u.test(mine.slice(from, Math.min(from + 1, to)))) from++;
    else if (after >= 0 && own[before + 1]?.line === own[before]!.line) to = own[before + 1]!.from;
    const text = said.slice(behind === null ? start : theirs[gap.from - 1]!.to, after < 0 ? end : theirs[gap.to]!.from).replace(/\s+/gu, " ");
    sheet.edit(paragraph, {
      from,
      to,
      text: behind === null ? text.trimStart() : text,
      unsure: statedBy(theirs.slice(gap.from, gap.to)),
      parts: sheet.beginsArticle(gap.from),
    });
  };

  const lineWith = (line: Stretch): void => {
    const { block } = theirs[line.from]!,
      places = [...here.subarray(line.from, line.to)].filter((place) => place >= 0);
    const inTable = other[block]!.html !== undefined || places.every((i) => paragraphOf(own[i]) === null);
    const numbers = { differ: 0, sure: 0 };
    for (let j = line.from; j < line.to; j++)
      if (known(j)) numbers.sure += theirs[j]!.weight;
      else if (here[j]! >= 0) numbers.differ++;
    // Words in another order are the same words, unless something else stands in their place.
    const gaps = gapsOf(line).filter((gap) => !(isEmpty(gap.instead) && elsewhere(gap, false))),
      sure = numbers.sure >= SURE * Math.max(1, numbers.differ),
      sentences = sentencesOf(theirs, line, other[block]!),
      lacking = gaps.filter((gap) => isEmpty(gap.instead) && tells(theirs, gap));
    let told = sentences.filter((sentence) => saysMore(sentence, line, gaps, inTable, sure));
    // Beside a sentence that says something else no words go between others any more: each sentence with more is given whole.
    if (told.length) told = sentences.filter((one) => told.includes(one) || lacking.some(({ from, to }) => from < one.to && one.from < to));
    for (let k = 0, next = 1; k < told.length; k = next++) {
      while (told[next]?.from === told[next - 1]!.to) next++;
      const { to } = told[next - 1]!,
        // "…; o" ends with the word before the next clause.
        ends = here.subarray(to, line.to).every((place) => place < 0) && weightOf(theirs.slice(to, line.to)) < LEFT_OUT;
      putIn({ from: told[k]!.from, to: ends ? line.to : to });
    }
    if (!told.length)
      for (const gap of lacking) {
        const [before, after] = besideGap(gap, line),
          isWithin = after === before + 1 && own[before]?.line === own[after]?.line,
          // Where the used reading has a clause of its own as well, their numbers say which one is before the other.
          isClause = headsClause(theirs[gap.from]) && (gap.from > line.from || !isEmpty(around(gap).only));
        // A clause of its own is no part of the paragraph before it, though the other reading has the two in one line; nor
        // is what the used reading may have in other words behind it.
        if ((!isWithin && isClause) || counterparts(gap).doubts.length) putIn(gap);
        else splice(gap, line);
      }
  };

  const isMissing = ({ from, to }: Stretch) => here.subarray(from, to).every((place) => place < 0);
  for (const lines of Map.groupBy(linesOf(theirs).values(), ({ from }) => theirs[from]!.block).values()) {
    const block = { from: lines[0]!.from, to: lines.at(-1)!.to },
      parts = lines.flatMap(segmentsOf),
      missing = parts.filter((part) => isMissing(part) && !isSpeck(part) && !elsewhere(part, true));
    if (missing.length === parts.length && !parts.some((part) => counterparts(part).versions.length)) putIn(block);
    else
      for (const part of parts)
        if (missing.includes(part)) putIn(part);
        else if (!isMissing(part)) lineWith(part);
  }
}

/** One of the readings has the characters of the file itself: they take the place of the ones read from its picture, which adds only what Word draws. */
function corrected(sheet: Sheet, certain: "used" | "other"): void {
  const { used, other, own, theirs, here, confirmed, known, elsewhere, isSpeck, paragraphOf, putIn } = sheet;
  /** Past the signs from `i` on that the other reading does not have, as far as they stand in the block. */
  const past = (i: number, step: 1 | -1, block: number) => {
    let at = i;
    while (own[at]?.block === block && !confirmed(at)) at += step;
    return at;
  };
  /** Corrects a paragraph between the words that stand around these in the file; false when those are in no paragraph. */
  const inParagraph = (from: number, to: number): boolean => {
    const { block } = theirs[from]!,
      { text } = other[block]!;
    const [before, after] = [theirs[from - 1], theirs[to]].map((sign) => (sign?.block === block ? sign : undefined)),
      behind = before ? paragraphOf(own[here[from - 1]!]) : null,
      paragraph = behind ?? (after ? paragraphOf(own[here[to]!]) : null);
    if (paragraph === null || (behind !== null && headsClause(theirs[from]))) return false;
    if (certain === "used") return true;
    const first = behind === null ? past(here[to]! - 1, -1, paragraph) : here[from - 1]!,
      last = behind === null ? here[to]! : past(first + 1, 1, paragraph);
    // Word draws the number of a clause and does not have it in the file: it stays before what the file says.
    let begins = first + 1;
    if (!headsClause(theirs[from])) while (begins < last && headsClause(own[begins])) begins++;
    const drawn = begins > first + 1,
      end = own[last]?.block === paragraph ? own[last].from : used[paragraph]!.text.length;
    sheet.edit(paragraph, {
      from: drawn ? (begins < last ? own[begins]!.from : end) : own[first]?.block === paragraph ? own[first].to : 0,
      to: end,
      text: text.slice(drawn ? theirs[from]!.from : (before?.to ?? 0), after?.from ?? text.length).replace(/\s+/gu, " "),
      unsure: [],
      parts: sheet.beginsArticle(from),
    });
    return true;
  };
  for (let from = 0, to = 0; from < theirs.length; from = to) {
    to = from + 1;
    if (known(from)) continue;
    while (theirs[to]?.block === theirs[from]!.block && !known(to)) to++;
    if (inParagraph(from, to) || isSpeck({ from, to })) continue;
    const piece = theirs.slice(from, to),
      whole = sheet.wholeBlock({ from, to }),
      parts = sheet.around({ from, to }).parts.map(([, signs]) => signs);
    if (certain === "used" && weightOf(piece) < weightOf(parts.flat()) + LEFT_OUT) continue;
    if (elsewhere({ from, to }, whole) || [...parts, parts.flat()].some((part) => alike(part, piece))) continue;
    if (whole || !parts.length || weightOf(piece) >= LEFT_OUT) putIn({ from, to });
  }
}

export function mergeReadings(used: Reading, other: Reading | null, certain: Certain): ReadBlock[] {
  const sheet = sheetOf(used, other?.blocks ?? [], certain);
  if (certain) corrected(sheet, certain);
  else completed(sheet);
  return sheet.result();
}
