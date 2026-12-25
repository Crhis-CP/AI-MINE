// What the browser reads for the home page beside its list (TASK-1043): once more what the server could not read, the
// news of each country, and the newest reports of the reader's own.
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { V3Milestones, V3NewsMap } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import { apiFetch } from "../../app/lib/http.ts";
import type { ListItem } from "../feed/card.tsx";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";
import { useRetrying } from "../shell/Offline.tsx";

async function read<T>(path: string, shapeIn: (shapes: V3Shapes) => { parse(value: unknown): T }, leaving?: AbortSignal): Promise<T> {
  const signal = AbortSignal.any([...(leaving ? [leaving] : []), AbortSignal.timeout(15_000)]);
  const [response, shapes] = await Promise.all([apiFetch(path, { signal, baseUrl: window.location.origin }), v3Shapes()]);
  if (!response.ok) throw new Error(String(response.status));
  return shapeIn(shapes).parse(await response.json());
}

/** The stated days this far ahead, as many events as fit the page when all are opened. */
export const MILESTONES = { days: 75, limit: 40 } as const;
export type Milestones = z.infer<typeof V3Milestones>["items"];
export const readMilestones = (signal?: AbortSignal): Promise<Milestones> =>
  read(`/api/v3/milestones?days=${MILESTONES.days}&limit=${MILESTONES.limit}`, (shapes) => shapes.V3Milestones, signal).then((answer) => answer.items);

/** What was read for the cards beside the list: it is there at once on the way back, and under a choice made before. */
const known = new Map<string, unknown>();
/** What went may be in there. */
export const forget = (): void => known.clear();
const recall = <T>(key: string | null): T | null => (key !== null && (known.get(key) as T | undefined)) || null;

/** How long before a failed read is tried once more without a word: the service may only be restarting. */
const SOON_MS = 2500;

export interface Reading<T> {
  /** The last that was read, until what is asked for now is there (`waiting`). */
  value: T | null;
  waiting: boolean;
  /** What is asked for now could not be read. It is tried again by itself; `busy`: just now. */
  failed: boolean;
  busy: boolean;
  again: () => void;
}
/** What the browser reads for a card of the page. `key` says what; null asks for nothing. `given`: the server has read it. */
export function useRead<T>(key: string | null, read: (signal?: AbortSignal) => Promise<T>, given: T | null = null): Reading<T> {
  const [found, setFound] = useState<{ key: string | null; value: T | null }>({ key, value: recall<T>(key) });
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = useRef<(quiet: boolean) => void>(() => {});
  const latest = useRef(read);
  latest.current = read;
  const own = given ?? (found.key === key ? found.value : recall<T>(key));
  useEffect(() => {
    if (key === null || given) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    attempt.current = (quiet) => {
      clearTimeout(timer);
      setBusy(true);
      latest
        .current(controller.signal)
        .then(
          (value) => {
            if (controller.signal.aborted) return;
            known.set(key, value);
            setFound({ key, value });
            setFailed(null);
          },
          () => {
            if (controller.signal.aborted) return;
            if (quiet) timer = setTimeout(() => attempt.current(false), SOON_MS);
            else setFailed(key);
          },
        )
        .finally(() => controller.signal.aborted || setBusy(false));
    };
    attempt.current(true);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, given]);
  const missing = failed !== null && failed === key && own === null;
  const again = () => attempt.current(false);
  useRetrying(missing, again);
  return { value: own ?? found.value, waiting: key !== null && own === null, failed: missing, busy, again };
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
