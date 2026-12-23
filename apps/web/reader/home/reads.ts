// What the browser reads for the home page beside its list (TASK-1043): once more what the server could not read, the
// news of each country, and the newest reports of the reader's own.
import { useEffect, useState } from "react";
import type { z } from "zod";
import type { V3Milestones, V3NewsMap } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import { apiFetch } from "../../app/lib/http.ts";
import type { ListItem } from "../feed/card.tsx";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";

async function read<T>(path: string, shapeIn: (shapes: V3Shapes) => { parse(value: unknown): T }, signal?: AbortSignal): Promise<T> {
  const [response, shapes] = await Promise.all([apiFetch(path, { signal, baseUrl: window.location.origin }), v3Shapes()]);
  if (!response.ok) throw new Error(String(response.status));
  return shapeIn(shapes).parse(await response.json());
}

/** The stated days this far ahead, as many events as fit the page when all are opened. */
export const MILESTONES = { days: 75, limit: 40 } as const;
export type Milestones = z.infer<typeof V3Milestones>["items"];
export const readMilestones = (signal: AbortSignal): Promise<Milestones> =>
  read(`/api/v3/milestones?days=${MILESTONES.days}&limit=${MILESTONES.limit}`, (shapes) => shapes.V3Milestones, signal).then((answer) => answer.items);

/** What the server gave, or, where it could not, what the browser reads: once by itself, then when the reader asks. */
export function useSecondTry<T>(given: T | null, readAgain: (signal: AbortSignal) => Promise<T>): { value: T | null; failed: boolean; retry: () => void } {
  const [found, setFound] = useState<{ value: T | null; failed: boolean }>({ value: null, failed: false });
  const [asked, setAsked] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` is the reader asking again.
  useEffect(() => {
    if (given) return;
    const controller = new AbortController();
    const settle = (next: typeof found) => {
      if (!controller.signal.aborted) setFound(next);
    };
    settle({ value: null, failed: false });
    readAgain(controller.signal).then(
      (value) => settle({ value, failed: false }),
      () => settle({ value: null, failed: true }),
    );
    return () => controller.abort();
  }, [given, readAgain, asked]);
  return { value: given ?? found.value, failed: !given && found.failed, retry: () => setAsked((n) => n + 1) };
}

export type NewsMap = z.infer<typeof V3NewsMap>;
export type Period = NewsMap["window"];
export const PERIODS: readonly Period[] = ["1d", "7d", "30d"];

/** One read per period per page view; a failed one can be tried again. */
const maps = new Map<Period, Promise<NewsMap>>();
export function readMap(period: Period): Promise<NewsMap> {
  let map = maps.get(period);
  if (!map) {
    map = read(`/api/v3/news-map?window=${period}`, (shapes) => shapes.V3NewsMap).catch((error: unknown) => {
      maps.delete(period);
      throw error;
    });
    maps.set(period, map);
  }
  return map;
}

/** Every report of a country in the map's period: what its count is made of (a Chinese site path). */
export function countryNewsPath(code: string, from: string | null): string {
  const query = new URLSearchParams({ jurisdiction: code });
  if (from) query.set("from", beijingDate(from));
  return `/all?${query}`;
}

export interface LocalNews {
  code: string;
  province: string | null;
  items: ListItem[];
  /** The province's own among them. */
  near: ReadonlySet<string>;
  /** How many the country had in seven days, and since when; null when the map could not be read. */
  week: { count: number; from: string } | null;
}
/** How many are shown: as many as the feed's short read returns (TASK-0714). */
export const LOCAL_ROWS = 5;
const readPlace = (code: string): Promise<ListItem[]> =>
  read(`/api/v3/feed?jurisdiction=${encodeURIComponent(code)}&lean=true`, (shapes) => shapes.V3Feed).then((feed) => feed.cards.map((card) => card.item));

/** The province's newest first, then the country's to fill the rows; a province that cannot be read only loses its share. */
export async function readLocalNews(code: string, province: string | null): Promise<LocalNews> {
  const [country, own, map] = await Promise.all([
    readPlace(code),
    province ? readPlace(province).catch(() => []) : [],
    // The week's count is a nicety: without it the news is still the news.
    readMap("7d").catch(() => null),
  ]);
  const near = new Set(own.slice(0, LOCAL_ROWS).map((item) => item.id));
  const count = map?.countries.find((place) => place.code === code)?.count;
  return {
    code,
    province,
    items: [...own.slice(0, LOCAL_ROWS), ...country.filter((item) => !near.has(item.id))].slice(0, LOCAL_ROWS),
    near,
    week: map && count !== undefined ? { count, from: map.from } : null,
  };
}
