// The topic directory's arithmetic (TASK-0945): which topics are listed and in what order, how long a country's bar
// is, how strongly a metal's tile is tinted, and what the find box matches. No reading, no rendering.
import type { schemas } from "@amp/contracts/http/public";
import type { z } from "zod";

export type TopicSummary = z.infer<typeof schemas.TopicSummary>;
/** A listed topic: the directory's row and the name the page shows in its language. */
export type Topic = TopicSummary & { label: string };
export type Group = TopicSummary["group"];

/** The groups in the order the page shows them: where, what, who, which project. */
export const GROUPS = ["genre", "field", "company", "project"] as const satisfies readonly Group[];

/** The address fragment each group's section answers to. */
export const ANCHORS: Record<Group, string> = { genre: "countries", field: "metals", company: "companies", project: "projects" };

/** The old page's `?g=` values still lead to their group. */
export function groupOf(value: string | null): Group | null {
  return (GROUPS as readonly string[]).includes(value ?? "") ? (value as Group) : null;
}

/**
 * The listed topics by group, busiest first (the old page's rule: a topic nothing was ever filed under is left out,
 * the last 30 days decide the order, the name breaks a tie).
 */
export function arrange<T extends TopicSummary>(topics: readonly T[]): Record<Group, T[]> {
  const groups: Record<Group, T[]> = { genre: [], field: [], company: [], project: [] };
  for (const topic of topics) if (topic.total > 0) groups[topic.group].push(topic);
  for (const group of GROUPS) groups[group].sort((a, b) => b.recent - a.recent || a.name.localeCompare(b.name, "zh-CN"));
  return groups;
}

/** The element symbol (or the trade's short form) on a metal's tile, by topic slug. */
export const SYMBOLS: Record<string, string> = {
  copper: "Cu",
  gold: "Au",
  silver: "Ag",
  zinc: "Zn",
  lead: "Pb",
  lithium: "Li",
  nickel: "Ni",
  cobalt: "Co",
  molybdenum: "Mo",
  "iron-ore": "Fe",
  aluminium: "Al",
  "rare-earths": "RE",
  tungsten: "W",
  antimony: "Sb",
  tin: "Sn",
  manganese: "Mn",
  chromium: "Cr",
  pgm: "Pt",
};

/** What stands on a tile or in a round mark when the topic has no symbol or mark of its own: its name's first character. */
export function initial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "";
}

/** The letter of a company without a mark: the directory's belongs to its Chinese name, an English name has its own first one. */
export const letterOf = ({ name, label, brand }: Pick<Topic, "name" | "label" | "brand">): string =>
  label === name ? brand?.monogram || initial(name) : initial(label);

/** A bar's length in percent of the track: in proportion to the busiest, never too short to be seen; nothing for none. */
export function barWidth(recent: number, most: number): number {
  if (most <= 0 || recent <= 0) return 0;
  return Math.round(Math.max(1.5, Math.min(100, (recent / most) * 100)) * 10) / 10;
}

/** A tile's tint between 0.05 and 0.25: by the square root, so the quiet metals are not all the same pale. */
export function tint(recent: number, most: number): number {
  if (most <= 0 || recent <= 0) return 0.05;
  return Math.round((0.05 + 0.2 * Math.sqrt(Math.min(1, recent / most))) * 1000) / 1000;
}

/** The find box's text as it is compared: trimmed, lower case, width folded (ＣＵ is cu). */
export function needle(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase();
}

/** Whether the find box's text names this topic: part of either name, of its address, or its whole symbol. */
export function matches(topic: Topic, text: string): boolean {
  const wanted = needle(text);
  if (!wanted) return true;
  if ((SYMBOLS[topic.slug] ?? "").toLowerCase() === wanted) return true;
  const spaced = topic.slug.replaceAll("-", " ");
  return [topic.name, topic.label, topic.slug, spaced].some((name) => needle(name).includes(wanted));
}

/**
 * How wide the name column of a ranking is, in em: as wide as its longest name (a Chinese character is one em, a Latin
 * letter about half), within reason, so the bars all start on one line and a short list wastes no room.
 */
export function nameWidth(labels: readonly string[]): number {
  const widest = Math.max(0, ...labels.map((label) => Array.from(label).reduce((sum, char) => sum + (/[\u0020-\u024f]/.test(char) ? 0.58 : 1), 0)));
  return Math.min(8, Math.max(3, Math.ceil(widest * 2) / 2));
}

/** A list in two columns read downwards: the first takes the odd one. */
export function halves<T>(rows: readonly T[]): [T[], T[]] {
  const first = Math.ceil(rows.length / 2);
  return [rows.slice(0, first), rows.slice(first)];
}
