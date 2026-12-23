/**
 * One text out of two readings of the same words (TASK-1062). Pure. A recognition writes a wrong digit as confidently
 * as a right one, and leaves a clause out without a word. So the better reading is the text, every line of the other
 * one is in the result as well, and a number counts only where both have it at the same place.
 */
import { alike, linesOf, SURE } from "./lines.ts";
import { type Certain, type ReadBlock, type Reading, sentencesOf, type Sheet, sheetOf } from "./sheet.ts";
import { headsClause, LEFT_OUT, type Sign, statedBy, weightOf } from "./signs.ts";
import { misread, oneWord, type Stretch, turnsRound, type Vocabulary } from "./wording.ts";

export type { ReadBlock };

/** A place in a line where the readings differ: signs of the other one, and `instead` what only the used one has there. Either may be nothing. */
type Gap = Stretch & { instead: Stretch };
const isEmpty = ({ from, to }: Stretch) => from === to;

/** Two readings of one picture: the used one stands as it is, and what the other one says beyond it is given as well. */
function completed(sheet: Sheet, vocabulary: Vocabulary): void {
  const { used, other, own, theirs, here, confirmed, known, elsewhere, isSpeck, paragraphOf, putIn } = sheet;

  /** What only the used reading has beside one of its signs, in the same line; a number the other one has otherwise is one of these. */
  const only = (start: number, step: 1 | -1): Stretch => {
    let at = start + step;
    while (own[at]?.line === own[start]!.line && !confirmed(at)) at += step;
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
  /** Words, numbers and characters are missing where they are not; a few letters of a word are how it was read. */
  const tells = (signs: readonly Sign[], { from, to }: Stretch): boolean =>
    weightOf(signs.slice(from, to)) >= LEFT_OUT ||
    signs.slice(from, to).some((sign) => sign.number || sign.weight > 1) ||
    (!oneWord(signs[from - 1], signs[from]) && !oneWord(signs[to - 1], signs[to]));
  /** Whether the readings have other words at a place, and none of them misread; words that only one of them has are other words where they turn the clause round. */
  const differs = (gap: Gap, sure: boolean): boolean => {
    const [signs, more] = isEmpty(gap.instead) ? [theirs, gap] : [own, gap.instead];
    if ((isEmpty(gap) || isEmpty(gap.instead)) && tells(signs, more)) return turnsRound(signs, more);
    return !misread(own, gap.instead, theirs, gap, vocabulary, sure);
  };
  /** The sign of the other reading that a place where it has nothing belongs to: the one before it, unless the used one ends a sentence there. */
  const holderOf = ({ from, instead }: Gap, line: Stretch): number => {
    const [before, first] = [from > line.from ? own[here[from - 1]!] : undefined, own[instead.from]!];
    const ends = !before || (from < line.to && /[.;:。；：！？!?…]/u.test(used[first.block]?.text.slice(before.to, first.from) ?? ""));
    return ends ? from : from - 1;
  };

  /**
   * Whether a sentence says something else than the used reading has there: other words that are not those misread,
   * words missing in several places, or another number. In one long paragraph a number alone is only marked: what is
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
      if (differs(gap, sure)) return true;
      if (!isEmpty(gap.instead) || !tells(theirs, gap)) continue;
      if (inTable) return true;
      places++;
      missing += weightOf(theirs.slice(Math.max(gap.from, sentence.from), Math.min(gap.to, sentence.to)));
    }
    return places > 1 && missing >= LEFT_OUT;
  };

  /** Puts words between the ones they stand between in the other reading. */
  const splice = ({ from, to }: Stretch, line: Stretch): void => {
    const [before, after] = [from > line.from ? here[from - 1]! : -1, to < line.to ? here[to]! : -1],
      behind = paragraphOf(own[before]),
      paragraph = behind ?? paragraphOf(own[after]);
    if (paragraph === null) return;
    const [left, right] = behind === null ? [own[after - 1], own[after]] : [own[before], own[before + 1]],
      { text } = other[theirs[from]!.block]!;
    sheet.edit(paragraph, {
      from: left?.block === paragraph ? left.to : 0,
      to: right?.block === paragraph ? right.from : used[paragraph]!.text.length,
      text: text.slice(from > line.from ? theirs[from - 1]!.to : 0, to < line.to ? theirs[to]!.from : text.length).replace(/\s+/gu, " "),
      unsure: statedBy(theirs.slice(from, to)),
    });
  };

  const lineWith = (line: Stretch): void => {
    const { block } = theirs[line.from]!,
      places = [...here.subarray(line.from, line.to)].filter((place) => place >= 0);
    const partner = places.reduce((last, i) => (used[own[i]!.block] ? Math.max(last, own[i]!.block) : last), -1),
      inTable = other[block]!.html !== undefined || places.every((i) => paragraphOf(own[i]) === null);
    const numbers = { differ: 0, sure: 0 };
    for (let j = line.from; j < line.to; j++)
      if (known(j)) numbers.sure += theirs[j]!.weight;
      else if (here[j]! >= 0) numbers.differ++;
    const gaps = gapsOf(line).filter((gap) => !elsewhere(gap, false)),
      sure = numbers.sure >= SURE * Math.max(1, numbers.differ),
      told = sentencesOf(theirs, line, other[block]!).filter((sentence) => saysMore(sentence, line, gaps, inTable, sure)),
      lacking = gaps.filter((gap) => isEmpty(gap.instead) && tells(theirs, gap) && !told.some((sentence) => sentence.from < gap.to && gap.from < sentence.to));
    // A line that says something else in one place and more in another is no longer the same line with words left out.
    if (told.length && lacking.length) told.splice(0, told.length, line);
    for (let k = 0, next = 1; k < told.length; k = next++) {
      while (told[next]?.from === told[next - 1]!.to) next++;
      const { to } = told[next - 1]!,
        // "…; o" ends with the word before the next clause.
        ends = here.subarray(to, line.to).every((place) => place < 0) && weightOf(theirs.slice(to, line.to)) < LEFT_OUT;
      putIn({ from: told[k]!.from, to: ends ? line.to : to }, partner < 0 ? null : partner);
    }
    if (!told.length)
      // A clause of its own is no part of the paragraph before it, though the other reading has the two in one line.
      for (const gap of lacking)
        if (headsClause(theirs[gap.from]) && gap.from > line.from) putIn(gap);
        else splice(gap, line);
  };

  const isMissing = ({ from, to }: Stretch) => here.subarray(from, to).every((place) => place < 0);
  for (const lines of Map.groupBy(linesOf(theirs).values(), ({ from }) => theirs[from]!.block).values()) {
    const block = { from: lines[0]!.from, to: lines.at(-1)!.to },
      missing = lines.filter((line) => isMissing(line) && !isSpeck(line) && !elsewhere(line, true));
    if (missing.length === lines.length) putIn(block);
    else
      for (const line of lines)
        if (missing.includes(line)) putIn(line);
        else if (!isMissing(line)) lineWith(line);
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

export function mergeReadings(used: Reading, other: Reading | null, certain: Certain, vocabulary: Vocabulary): ReadBlock[] {
  const sheet = sheetOf(used, other?.blocks ?? [], certain, vocabulary);
  if (certain) corrected(sheet, certain);
  else completed(sheet, vocabulary);
  return sheet.result();
}
