/** How much of one text another one has, whatever their layout and a few letters read wrong (TASK-1062). Pure. */
const piecesOf = (text: string, length: number) => {
  const bare = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  return new Set(Array.from({ length: Math.max(0, bare.length - length + 1) }, (_, i) => bare.slice(i, i + length)));
};
const shareOf = (some: ReadonlySet<string>, all: ReadonlySet<string>) => [...some].filter((piece) => all.has(piece)).length / some.size;

/** Share of the four-character pieces of the shorter text that the longer one has too: two readings of one page. */
export function likeness(a: string, b: string): number {
  const [small, large] = [piecesOf(a, 4), piecesOf(b, 4)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return small.size ? shareOf(small, large) : large.size ? 0 : 1;
}

/**
 * Whether most of a text stands in another one, paragraph by paragraph: the PDF of a notice beside its page. Shorter
 * pieces than these any two laws share: four letters found 80 % of a resolution in its own annex, ten letters 30 %,
 * and 98 % of it in a scan of itself with every fiftieth letter read wrong. A title both name says nothing.
 */
export function standsIn(paragraphs: readonly string[], text: string): boolean {
  const all = piecesOf(text, 10),
    parts = paragraphs.map((paragraph) => piecesOf(paragraph.replace(/《[^》]*》|“[^”]*”|"[^"]*"/gu, ""), 10)).filter((part) => part.size),
    weight = (some: typeof parts) => some.reduce((sum, part) => sum + part.size, 0);
  return weight(parts) >= 10 && weight(parts.filter((part) => shareOf(part, all) >= 0.5)) * 2 >= weight(parts);
}
