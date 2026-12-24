/**
 * What the pages of a file say at their top and bottom for the sake of the paper (TASK-1062). Pure. Only two things are
 * left out of the text: the number of the page, where it says that it is one or stands alone and counts the pages, and
 * the same words at the same height on page after page, of which one stays. A line that merely counts up, "Zona 1",
 * "Zona 2", or "Canon    2027", "Canon    2028", is what the document says and is kept; it is named here because it may
 * as well be a running head, and must not stand in the middle of a sentence that goes on over the page.
 */
export type EdgeLine = {
  page: number;
  text: string;
  /** Distance from the top of the page; lines that repeat stand at the same height. Absent where nobody knows it. */
  y?: number;
  /** Where in the text a wide gap stands, as between a running head and the number of the page. */
  gaps?: readonly { at: number }[];
};
export type Edges<T> = {
  gone: Set<T>;
  /** Of each running head the one that stays. */
  heads: Set<T>;
  counting: Set<T>;
};

/** A page number that says that it is one: "Página 3 de 8", "第 3 页，共 8 页". */
const SAID =
  /(?<!\p{L})(?:p[áa]g(?:ina)?s?(?!\p{L})\.?|page(?!\p{L}))\s*(?:n[°º.]+\s*)?(\d{1,4})(?!\d)(?:\s*(?:de|of|\/)\s*\d{1,4}(?!\d))?|(?:共\s*\d{1,4}\s*[页頁]\s*[,，/]?\s*)?第\s*(\d{1,4})\s*[页頁](?:\s*[,，/]?\s*共\s*\d{1,4}\s*[页頁])?/iu;
/** A number by itself, as pages are numbered: "— 3 —", "3/8", "iv", "Folio 12". */
const ALONE =
  /^[\s\-–—.]*(?:(?:folio|hoja)\s*)?(\d{1,4}|(?=[ivxlc])c{0,3}(?:x[cl]|l?x{0,3})(?:i[xv]|v?i{0,3}))(?:\s*(?:de|of|\/)\s*(\d{1,4}))?\s*[页頁]?[\s\-–—.]*$/iu;
/** A page number and nothing else; "3" may be one, "2027", "88/2024" and "Zona 3" are none. */
export const isPageNumber = (text: string): boolean => {
  const number = pageNumberOf({ page: 0, text });
  return number.said ? !number.rest : ALONE.test(text) && !isYear(number);
};

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const countOf = (numeral: string) =>
  /^\d+$/u.test(numeral)
    ? Number(numeral)
    : [...numeral.toLowerCase()].map((letter) => ROMAN[letter]!).reduce((sum, value, i, all) => sum + (value < (all[i + 1] ?? 0) ? -value : value), 0);
const plain = (text: string) =>
  text
    .replace(/[\s\-–—|·]+/gu, " ")
    .trim()
    .toLowerCase();

type PageNumber = {
  /** The number that may be the page's; null when there is none. */
  value: number | null;
  /** "3/8": of so many. */
  of: number | null;
  roman: boolean;
  /** Whether the line itself calls it a page. */
  said: boolean;
  /** What else the line says. */
  rest: string;
};
/** A page with such a number says that it is one; alone it is the year the page is about. */
const isYear = ({ value, of, roman, said }: PageNumber) => !said && !roman && of === null && value !== null && value >= 1900 && value <= 2100;
function pageNumberOf(line: EdgeLine): PageNumber {
  const { text, gaps = [] } = line,
    said = SAID.exec(text);
  if (said) return { value: Number(said[1] ?? said[2]), of: null, roman: false, said: true, rest: plain(text.replace(said[0], " ")) };
  const alone = (part: string, rest: string): PageNumber | null => {
    const match = ALONE.exec(part);
    return match ? { value: countOf(match[1]!), of: match[2] ? Number(match[2]) : null, roman: !/\d/u.test(match[1]!), said: false, rest: plain(rest) } : null;
  };
  const [first, last] = [gaps[0]?.at ?? 0, gaps.at(-1)?.at ?? 0];
  return (
    alone(text, "") ??
    (last ? alone(text.slice(last), text.slice(0, last)) : null) ??
    (first ? alone(text.slice(0, first), text.slice(first)) : null) ?? { value: null, of: null, roman: false, said: false, rest: plain(text) }
  );
}

/** The value most entries have, and how many do. */
function most(values: readonly number[]): { value: number; count: number } {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].reduce((best, [value, count]) => (count > best.count ? { value, count } : best), { value: Number.NaN, count: 0 });
}
const pagesOf = (lines: readonly EdgeLine[]) => new Set(lines.map((line) => line.page)).size;
/** The lines of a group that stand at the height most of them have. */
function atOneHeight<T extends EdgeLine>(lines: readonly T[]): T[] {
  const near = (line: T, y: number) => line.y === undefined || Math.abs(line.y - y) <= 6;
  return lines.map((one) => lines.filter((line) => near(line, one.y ?? 0))).reduce((best, group) => (group.length > best.length ? group : best), []);
}

/**
 * `lines`: those at one side of the pages, from the edge inwards. `pages`: how many the file has. `often`: on so many
 * pages the same words are a running head; `named`: the lines are known to be headers and footers, not taken for them by
 * where they stand.
 */
export function edgeLines<T extends EdgeLine>(
  lines: readonly T[],
  side: "top" | "bottom",
  pages: number,
  { often = Math.max(3, Math.ceil(pages * 0.4)), named = false } = {},
): Edges<T> {
  const gone = new Set<T>(),
    heads = new Set<T>(),
    counting = new Set<T>(),
    numbers = new Map(lines.map((line) => [line, pageNumberOf(line)])),
    offset = (line: T) => numbers.get(line)!.value! - line.page;
  // The same words, each time with the number of the page or without one.
  for (const alike of Map.groupBy(
    lines.filter((line) => numbers.get(line)!.rest),
    (line) => `${numbers.get(line)!.rest}\n${numbers.get(line)!.value === null}`,
  ).values()) {
    const here = atOneHeight(alike),
      counts = most(here.flatMap((line) => (numbers.get(line)!.value === null || numbers.get(line)!.said ? [] : [offset(line)])));
    const repeated = here.filter((line) => numbers.get(line)!.value === null || numbers.get(line)!.said || offset(line) === counts.value);
    if (pagesOf(repeated) < often) continue;
    const certain = repeated.filter((line) => numbers.get(line)!.value === null || numbers.get(line)!.said);
    // Beside "Boletín Oficial" the number may be the page's, beside "Canon" it is the year.
    for (const line of repeated) (certain.includes(line) ? gone : counting).add(line);
    const kept = certain.sort((a, b) => a.page - b.page).at(side === "top" ? 0 : -1);
    if (!kept) continue;
    gone.delete(kept);
    heads.add(kept);
  }
  // The number of the page by itself: the outermost line that is not a running head.
  const outermost = [...Map.groupBy(lines, (line) => line.page).values()].flatMap((own) => {
    const line = own.find((one) => !gone.has(one) && !heads.has(one) && !counting.has(one));
    return line && numbers.get(line)!.value !== null && !numbers.get(line)!.rest ? [line] : [];
  });
  for (const line of outermost) {
    const number = numbers.get(line)!,
      { said, of, roman } = number,
      inStep = outermost.filter((other) => numbers.get(other)!.of === of && numbers.get(other)!.roman === roman && offset(other) === offset(line)).length;
    if (!(said || (named && of === null) || (of === pages && offset(line) === 0) || (pages > 1 && inStep >= Math.min(3, roman ? 3 : pages)))) continue;
    // Above the text "2028" and "II" are what the page is about.
    const isHeading = isYear(number) || (roman && side === "top" && !named && line.text === line.text.toUpperCase());
    (isHeading ? counting : gone).add(line);
  }
  // What counts up with the pages and does not say that it counts them.
  const shape = (line: T) => line.text.replace(/\d+/gu, "#").replace(/\s+/gu, " ").toLowerCase();
  for (const alike of Map.groupBy(
    lines.filter((line) => !gone.has(line) && !heads.has(line) && !counting.has(line) && /\d/u.test(line.text)),
    shape,
  ).values()) {
    const here = atOneHeight(alike),
      values = here.map((line) => line.text.match(/\d+/gu)!.map(Number));
    const counts = values[0]?.some((_, at) => most(values.map((own, i) => own[at]! - here[i]!.page)).count >= often);
    if (counts && pagesOf(here) >= often) for (const line of here) counting.add(line);
  }
  return { gone, heads, counting };
}
