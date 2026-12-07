// The news map above the home page's list (TASK-0907), the old map's markup and words (app/features/feed/WorldMap.tsx,
// direction C, DEC-78): land as dots, no borders and no names, and one gold circle per country with news in the chosen
// window (today, 7 or 30 days by archive time), sized by its count; a rise over the window before is marked. A circle
// opens 全部动态 for that country from the window's first day, so the list there is the news its count stands for. The
// browser reads the counts from the public v3 map (/api/v3/news-map, TASK-0905) after hydration, as the old map read
// the site's.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { z } from "zod";
import { V3NewsMap } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import dotsUrl from "@amp/industry/brand/world-dots.svg?url&no-inline";
import frame from "@amp/industry/brand/world-dots.json";
import { apiFetch } from "../../app/lib/http.ts";
import { WORLD_POINTS as POINTS } from "../../app/lib/world-points.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { hrefWith, useRegionName } from "./filters.tsx";
import { IntentLink, PillTabs } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

export type NewsMap = z.infer<typeof V3NewsMap>;
type Window = NewsMap["window"];
type Country = NewsMap["countries"][number];

const project = ([lon, lat]: readonly [number, number]) => [lon - frame.west, frame.north - lat] as const;

const WINDOWS: Window[] = ["1d", "7d", "30d"];

/** One read per window per page view; a failed read can be tried again by switching windows. */
const reads = new Map<Window, Promise<NewsMap>>();
/** How long the map and the country block wait before reading again after a failed read. */
const RETRY_MS = 2500;

export function readMap(period: Window): Promise<NewsMap> {
  let read = reads.get(period);
  if (!read) {
    read = apiFetch(`/api/v3/news-map?window=${period}`, { baseUrl: globalThis.location.origin })
      .then(async (response) => {
        if (!response.ok) throw new Error("news map unavailable");
        return V3NewsMap.parse(await response.json());
      })
      .catch((error: unknown) => {
        reads.delete(period);
        throw error;
      });
    reads.set(period, read);
  }
  return read;
}

/** A rise worth marking: at least two more than the window before, and half again as many. */
const rising = (c: Country) => c.count - c.previous >= 2 && c.count >= c.previous * 1.5;

/** 全部动态 for one country over the map's window: the same items its count is made of (a Chinese site path). */
export function countryNewsPath(code: string, map: Pick<NewsMap, "from"> | null) {
  const sp = new URLSearchParams({ jurisdiction: code });
  if (map) sp.set("from", beijingDate(map.from));
  return `/all?${sp}`;
}

/** How far from a circle (in map units, about 13px on a 390px phone) a finger may land and still choose it. */
const TOUCH_REACH = 14;

/** The country a tap at map point (x, y) means: the nearest drawn circle within reach. */
function nearestCountry(x: number, y: number, codes: readonly string[]): string | null {
  let best: string | null = null,
    gap = TOUCH_REACH;
  for (const code of codes) {
    const [cx, cy] = project(POINTS[code]!);
    const d = Math.hypot(cx - x, cy - y);
    if (d <= gap) {
      best = code;
      gap = d;
    }
  }
  return best;
}

const windowWord = (w: Window, words: FeedWords) => (w === "1d" ? words.window1d : w === "7d" ? words.window7d : words.window30d);
const spanWord = (w: Window, words: FeedWords) => (w === "1d" ? words.span1d : w === "7d" ? words.span7d : words.span30d);

/** `selected` is the country the page below is filtered by, and `base` that page, for the “取消” link; a circle always opens 全部动态. */
export function WorldMap({ base, selected, words, locale }: { base: string; selected: string | null; words: FeedWords; locale: Locale }) {
  const [params] = useSearchParams();
  const nameOf = useRegionName(locale);
  const navigate = useNavigate();
  const pointer = useRef<string>("mouse");
  const [period, setPeriod] = useState<Window>("7d");
  const [map, setMap] = useState<NewsMap | null>(null),
    [failed, setFailed] = useState(false);
  // Names stay hidden: one appears beside the dot under the pointer or keyboard focus, and beside the selected country.
  const [hovered, setHovered] = useState<string | null>(null);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    setFailed(false);
    // One quiet retry: a read that fails while the service restarts or on a flaky connection would otherwise leave the
    // map empty until the reader changes the window.
    const attempt = (retries: number) =>
      readMap(period).then(
        (data) => live && setMap(data),
        () => {
          if (!live) return;
          if (retries > 0) timer = setTimeout(() => attempt(retries - 1), RETRY_MS);
          else setFailed(true);
        },
      );
    attempt(1);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [period]);
  const shown = map?.window === period ? map : null;
  const countries = (shown?.countries ?? []).filter((c) => c.count > 0 && POINTS[c.code]);
  const codes = countries.map((c) => c.code);
  const max = Math.max(1, ...countries.map((c) => c.count));
  const radius = (n: number) => 1.6 + 4.4 * Math.sqrt(n / max);
  const total = countries.reduce((sum, c) => sum + c.count, 0);
  const riser = [...countries].filter(rising).sort((a, b) => b.count - b.previous - (a.count - a.previous))[0];
  const current = selected ? shown?.countries.find((c) => c.code === selected) : undefined;
  const span = spanWord(period, words);
  const to = (path: string) => localizedPath(path, locale);
  return (
    <section aria-labelledby="world-map" className="card mb-6 flex flex-col px-4 pb-3 pt-3.5 lg:px-5">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h2 id="world-map" className="text-[15px] font-semibold text-ink">
          {words.mapTitle}
        </h2>
        <PillTabs
          size="sm"
          label={words.windowLabel}
          layoutId="world-map-window"
          active={period}
          onSelect={(key) => setPeriod(key as Window)}
          items={WINDOWS.map((w) => ({ key: w, label: windowWord(w, words) }))}
          locale={locale}
          words={words}
        />
      </div>
      <p className="mb-1 min-h-[1.6em] text-[12.5px] text-ink-3 first-letter:uppercase" aria-live="polite">
        {failed
          ? words.mapUnavailable
          : !shown
            ? words.mapLoading
            : countries.length === 0
              ? `${span} · ${words.mapEmpty}`
              : `${span} · ${countries.length} ${words.mapCountries} · ${total} ${words.items}${riser ? ` · ${words.rising}${nameOf(riser)}` : ""}`}
      </p>
      <nav aria-label={words.mapNav} className="relative">
        {/* A touch that misses every circle chooses the nearest one within reach. Keyboard and screen-reader users have
            the links themselves. */}
        <svg
          viewBox={`0 0 ${frame.width} ${frame.height}`}
          className="block h-auto w-full"
          aria-hidden={countries.length === 0 ? true : undefined}
          onPointerDown={(event) => {
            pointer.current = event.pointerType;
          }}
          onClick={(event) => {
            if (pointer.current === "mouse" || (event.target as Element).closest("a") || !shown) return;
            const box = event.currentTarget.getBoundingClientRect();
            const scale = frame.width / box.width;
            const code = nearestCountry((event.clientX - box.left) * scale, (event.clientY - box.top) * scale, codes);
            if (code) navigate(to(countryNewsPath(code, shown)));
          }}
        >
          <title>{words.mapTitle}</title>
          <use href={`${dotsUrl}#dots`} className="stroke-ink-4 opacity-40" />
          {countries.map((c, i) => {
            const [x, y] = project(POINTS[c.code]!);
            const r = radius(c.count);
            const on = selected === c.code;
            const up = rising(c);
            return (
              <IntentLink
                key={`${period}-${c.code}`}
                to={to(countryNewsPath(c.code, shown))}
                className="map-dot-link"
                aria-label={`${fill(words.bubble, { label: nameOf(c), span, count: c.count })}${up ? words.bubbleRise : ""}${on ? words.bubbleSelected : ""}`}
                aria-current={on ? "true" : undefined}
                onMouseEnter={() => setHovered(c.code)}
                onMouseLeave={() => setHovered((code) => (code === c.code ? null : code))}
                onFocus={() => setHovered(c.code)}
                onBlur={() => setHovered((code) => (code === c.code ? null : code))}
              >
                {/* A soft ring keeps breathing out of each dot, out of step with its neighbours; a fast riser's ring is hot. */}
                <circle
                  cx={x}
                  cy={y}
                  r={r}
                  className={`map-pulse fill-none ${up ? "stroke-hot" : "stroke-accent"}`}
                  strokeWidth={0.6}
                  style={{ animationDelay: `${0.6 + ((i * 0.53) % 3.2)}s` }}
                />
                {on && <circle cx={x} cy={y} r={r + 2.2} className="fill-none stroke-accent" strokeWidth={0.7} />}
                {/* An invisible target a little larger than the smallest dots, so they are easy to point at and tap. */}
                <circle cx={x} cy={y} r={Math.max(r + 1.2, 3.6)} className="fill-transparent" />
                <g className="map-dot">
                  <circle
                    cx={x}
                    cy={y}
                    r={r}
                    className={`map-bubble ${up ? "fill-hot" : "fill-accent"}`}
                    style={{ animationDelay: `${0.06 + i * 0.04}s` }}
                    fillOpacity={on || hovered === c.code ? 0.95 : 0.7}
                  />
                </g>
              </IntentLink>
            );
          })}
        </svg>
        {/* The name sits beside its dot as ordinary text over the map; it flips to the left of the dot near the right edge.
            Screen readers get it from the link's label. */}
        {countries
          .filter((c) => c.code === hovered || c.code === selected)
          .map((c) => {
            const [x, y] = project(POINTS[c.code]!);
            const gap = `${((radius(c.count) * 1.3) / frame.width) * 100}% + 6px`;
            const left = x > frame.width * 0.8;
            return (
              <span
                key={`label-${c.code}`}
                aria-hidden="true"
                className="map-label pointer-events-none absolute z-10 -translate-y-1/2 whitespace-nowrap rounded-full border border-line bg-surface px-2 py-0.5 text-[12px] font-semibold leading-[1.5] text-ink shadow-sm"
                style={{
                  top: `${(y / frame.height) * 100}%`,
                  ...(left ? { right: `calc(${100 - (x / frame.width) * 100}% + ${gap})` } : { left: `calc(${(x / frame.width) * 100}% + ${gap})` }),
                }}
              >
                {nameOf(c)}
                <span className="ml-1 font-normal text-ink-3">
                  {c.count} {words.items}
                </span>
                {rising(c) && <span className="ml-0.5 text-hot">↑</span>}
              </span>
            );
          })}
      </nav>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12.5px] leading-[1.6] text-ink-4">
        {selected ? (
          <span className="text-ink-2">
            {words.showingOnly}
            <b className="font-semibold">{current ? nameOf(current) : selected}</b>
            {current ? fill(words.currentCount, { span, count: current.count }) : ""}
            <IntentLink to={to(hrefWith(base, params, { jurisdiction: null }))} preventScrollReset className="ml-2 text-accent hover:underline">
              {words.mapClear}
            </IntentLink>
            {current && current.count > 0 && (
              <IntentLink to={to(countryNewsPath(current.code, shown))} className="ml-3 text-accent hover:underline">
                {fill(words.mapViewAll, { span, count: current.count })}
              </IntentLink>
            )}
          </span>
        ) : (
          <span>{words.mapHint}</span>
        )}
        <span>{words.noBorders}</span>
      </div>
    </section>
  );
}
