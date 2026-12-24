/**
 * Where a line of a document stands, the way the pages name places in it: 第5条, 附件一第3条f项, 第二十三条, 第三部分（二）第4项,
 * 理由部分 (TASK-1064). Pure. Always as far down as the numbering itself says, never further.
 */
import { chineseNumber, locateProvisionBlocks, type Provision, romanNumber } from "./provisions.ts";

const HAN = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 1 to 99, as annexes and parts are counted. */
export function hanNumeral(n: number): string {
  if (n < 10) return HAN[n]!;
  const tens = Math.floor(n / 10);
  return `${tens === 1 ? "" : HAN[tens]}十${n % 10 ? HAN[n % 10] : ""}`;
}
/** “anexo-ii”, “附件-2”, “anexo” → 附件二, 附件; what counts another way keeps its own sign. */
export function annexLabel(key: string): string {
  const number = key.slice(key.search(/-|$/u) + 1);
  if (!number || /^[uú]nico$/iu.test(number)) return "附件";
  const n = romanNumber(number.toUpperCase()) ?? chineseNumber(number);
  return n && n < 100 ? `附件${hanNumeral(n)}` : `附件${number.toUpperCase()}`;
}
const REPEATED: Record<string, string> = {
  bis: "二",
  ter: "三",
  quater: "四",
  quinquies: "五",
  sexies: "六",
  septies: "七",
  octies: "八",
  novies: "九",
  nonies: "九",
  decies: "十",
};
/** 第5条, 第5条之二: an article of a foreign text, by its number and by “bis”, “ter”. */
export const articleName = (number: string, again?: string) => `第${number}条${again ? `之${REPEATED[again.toLowerCase()]}` : ""}`;
/** The same for a provision; an article of a Chinese text as it stands there. */
function articleLabel({ label, key }: Pick<Provision, "label" | "key">): string {
  if (/\p{Script=Han}/u.test(label)) return label.replace(/\s+/g, "");
  return articleName(
    key.match(/(\d+)[^/\d#]*(?:#\d+)?$/u)?.[1] ?? "",
    label.match(/\b(bis|ter|quater|quinquies|sexies|septies|octies|novies|nonies|decies)\b/iu)?.[1],
  );
}
/** “f) …”, “（二）……” at the beginning of a line inside an article; “i)” may be a letter or a number, so it says nothing. */
function itemLabel(line: string): string {
  const letter = line.match(/^\s*[(]?([a-zñ])[).]\s*[-–]?\s*[^\s\d]/iu)?.[1]?.toLowerCase();
  if (letter && !"ivx".includes(letter)) return `${letter}项`;
  const han = line.match(/^\s*[（(]\s*([一二三四五六七八九十]{1,3})\s*[)）]/u)?.[1];
  return han ? `（${han}）` : "";
}
const REASONS = /^\s*(?:VISTOS?|CONSIDERANDOS?)\b/iu,
  PART = /^\s*(?:第([一二三四五六七八九十]{1,3})部分|([一二三四五六七八九十]{1,3})\s*、)/u,
  SECTION = /^\s*[（(]\s*([一二三四五六七八九十]{1,3})\s*[)）]/u,
  POINT = /^\s*(\d{1,2})\s*[.．、](?!\d)/u;

/** The place of every line; null where the text has no numbering there. */
export function placesOf(lines: readonly string[], language: string | null): (string | null)[] {
  const located = locateProvisionBlocks(lines, { language });
  let part = "",
    section = "",
    point = "",
    reasons = false,
    annex = "";
  return lines.map((line, at) => {
    if (located.annexes[at] !== annex) {
      annex = located.annexes[at]!;
      part = section = point = "";
    }
    const before = annex ? annexLabel(annex) : "";
    const owner = located.split.provisions[located.blocks[at]![0] ?? -1];
    // Behind the heading of an annex that has no articles, the last article of the text goes on owning what follows.
    if (owner && (owner.key.includes("/") ? owner.key.startsWith(`${annex}/`) : !annex)) return `${before}${articleLabel(owner)}${itemLabel(line)}`;
    if (REASONS.test(line)) reasons = true;
    const [one, two, three] = [line.match(PART), line.match(SECTION), line.match(POINT)];
    if (one) [part, section, point] = [`第${one[1] ?? one[2]}部分`, "", ""];
    else if (two) [section, point] = [`（${two[1]}）`, ""];
    else if (three && (part || section)) point = `第${Number(three[1])}项`;
    if (part || section) return `${before}${part}${section}${point}`;
    if (before) return before;
    return reasons && !located.blocks.slice(0, at).some((owners) => owners.length) ? "理由部分" : null;
  });
}
/** The place of a position in a text whose lines are its blocks. */
export function placeAt(text: string, language: string | null): (at: number) => string | null {
  const lines = text.split("\n"),
    places = placesOf(lines, language),
    starts: number[] = [];
  let from = 0;
  for (const line of lines) {
    starts.push(from);
    from += line.length + 1;
  }
  return (at) => {
    const line = starts.findLastIndex((start) => start <= at);
    return places[line] ?? null;
  };
}
