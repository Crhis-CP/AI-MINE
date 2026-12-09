// What the rewritten About page (TASK-0943) works out from the public figures. Nothing is invented: the 24-hour
// picture has one column per hour the API counted, and a column's beads are that hour's count in units of one size.
import type { SiteStats } from "@amp/contracts/http/public";

export type Hour = NonNullable<SiteStats["hours"]>[number];

/** How many pieces of news one bead can stand for. */
export const BEAD_UNITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000] as const;

/** The smallest bead size that keeps the busiest hour within `tallest` beads, so a busy day still fits its card. */
export function beadUnit(hours: readonly Hour[], tallest = 24): number {
  const busiest = Math.max(0, ...hours.map((hour) => Math.max(hour.collected, hour.selected)));
  return BEAD_UNITS.find((unit) => busiest / unit <= tallest) ?? BEAD_UNITS.at(-1)!;
}

export interface HourColumn {
  start: string;
  collected: number;
  selected: number;
  /** Beads drawn: none for an hour with nothing, at least one for an hour with anything. */
  beads: number;
  /** How many of them are gold (entered the picks in that hour): none for none, at least one for any. */
  gold: number;
}

/**
 * One column per hour, oldest first. An hour's picks are counted by when they entered the picks and its arrivals by
 * when they were found, so an hour can have a pick and no arrival: it still shows its gold bead.
 */
export function hourColumns(hours: readonly Hour[], unit: number): HourColumn[] {
  const beadsFor = (count: number) => (count <= 0 ? 0 : Math.max(1, Math.round(count / unit)));
  return hours.map((hour) => {
    const gold = beadsFor(hour.selected);
    return { ...hour, beads: Math.max(beadsFor(hour.collected), gold), gold };
  });
}

/** The names shown as being followed: each source's own name once, without what follows a separator, short enough for a chip. */
export function sourceNames(sources: ReadonlyArray<{ name: string }>, longest = 18): string[] {
  const names = sources.map((source) => source.name.split(/ · |·|—|｜|\|/)[0]!.trim()).filter((name) => name && [...name].length <= longest);
  return [...new Set(names)];
}

/** A whole number with separators: figures keep growing, and a full number is read the same in every language. */
export const count = (value: number) => value.toLocaleString("en-US");
