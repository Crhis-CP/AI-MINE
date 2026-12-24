/** How a Chinese text is read by the sentence (TASK-1064): its words without white space, a name or a quotation as one sign. Pure. */
import { type Named, namedDocuments } from "./zh-names.ts";

/** The words as they are read here: white space is gone, a name or a quotation is one sign. `at`: where each sign stood. */
export type Words = { words: string; at: number[]; names: ReadonlyMap<number, Named> };
export const NAME = "\uE000",
  ITS_NAME = "\uE001",
  QUOTATION = "\uE002";
/**
 * Where a quotation ends that opens here. New wording of several paragraphs opens each of them again, or only the first,
 * and closes once; where nothing closes it, it is the rest of the paragraph.
 */
export function quotationEnd(folded: string, from: number): number {
  let depth = 1,
    fresh = false;
  for (let at = from + 1; at < Math.min(folded.length, from + 8000); at++) {
    const sign = folded[at]!;
    if (sign === "\n") fresh = true;
    else if (sign === "”" && --depth === 0) return at + 1;
    else if (sign === "“" && !fresh) depth++;
    if (sign !== "\n" && sign !== " ") fresh = false;
  }
  const line = folded.indexOf("\n", from);
  return line < 0 ? folded.length : line;
}
export function wordsOf(text: string, folded: string, own: (named: Named) => boolean): Words {
  const at: number[] = [],
    names = new Map<number, Named>(),
    signs: string[] = [],
    named = new Map(namedDocuments(text, folded).map((one) => [one.from, one]));
  for (let from = 0; from < folded.length; ) {
    const sign = folded[from]!,
      name = named.get(from),
      quoted = !name && sign === "“";
    if (name || quoted || sign === "\n" || /\S/u.test(sign)) {
      if (name) names.set(signs.length, name);
      signs.push(name ? (own(name) ? ITS_NAME : NAME) : quoted ? QUOTATION : sign);
      at.push(from);
    }
    from = name?.to ?? (quoted ? quotationEnd(folded, from) : from + 1);
  }
  return { words: signs.join(""), at, names };
}
