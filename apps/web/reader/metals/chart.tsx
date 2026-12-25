// The two drawings of the /metals page (TASK-0941): the small line in each row of the list and the large chart of
// the chosen quote. Both come from quotes.ts chartGeometry, so every published period is one vertex (or one flat
// stretch) at its own date and value. The large chart answers the pointer and the arrow keys with the period under
// them: its label and its price as published. Another period of the same quote, or a new price, moves the drawing to its
// new place in time; another quote's takes its place.
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MetalPrices } from "@amp/contracts/http/public";
import { fill, type Locale } from "../i18n/locale.ts";
import { appear, EASE, still, TIME } from "../lib/motion.ts";
import { Swap } from "../parts/motion.tsx";
import { ScrubPlot, ScrubTip, useScrub } from "../parts/scrub.tsx";
import {
  between,
  chartGeometry,
  type Geometry,
  nearestMark,
  priceText,
  type Quote,
  rangeStats,
  shortLabel,
  timeTicks,
  type TrendPoint,
  valueTicks,
} from "./quotes.ts";
import { type MetalWords, monthLabel } from "./words.ts";

/** The site's colours for price moves: red up, green down, grey flat (as the change badge). */
const STROKE = { up: "var(--hot)", down: "var(--ok)", flat: "var(--ink-3)" } as const;
export const directionOf = (points: TrendPoint[]) => {
  const first = points[0]!.value,
    last = points.at(-1)!.value;
  return last > first ? "up" : last < first ? "down" : "flat";
};

const SPARK = { width: 88, height: 32, top: 4, bottom: 4, left: 1, right: 1 };

/** The row's line: the last thirty periods at most, drawn once when the row appears. Decorative: the row says the numbers. */
export function Sparkline({ points, className = "" }: { points: TrendPoint[]; className?: string }) {
  if (points.length < 2) return <span aria-hidden="true" className={`block h-8 w-[88px] shrink-0 ${className}`} />;
  const shown = points.slice(-30);
  const { line } = chartGeometry(shown, SPARK);
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${SPARK.width} ${SPARK.height}`} fill="none" className={`block h-8 w-[88px] shrink-0 ${className}`} data-sparkline="">
      <path d={line} pathLength={1} stroke={STROKE[directionOf(shown)]} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" className="draw-in" />
    </svg>
  );
}

/** A figure that rolls when the same thing (`of`) has another one, and gives way quietly to that of something else. */
export function Figure({ of, value, children }: { of: string; value: string | number; children: ReactNode }) {
  const [seen, setSeen] = useState({ of, value, rolls: false });
  if (seen.of !== of || seen.value !== value) setSeen({ of, value, rolls: seen.of === of });
  return (
    <Swap id={value} roll={seen.rolls}>
      {children}
    </Swap>
  );
}

const FRAME = { width: 640, height: 280, top: 16, bottom: 8, left: 0, right: 6 };
/** A round mark laid over the drawing at a share of its box. */
const DOT = "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full";
const left = (x: number) => `${(x / FRAME.width) * 100}%`;
const top = (y: number) => `${(y / FRAME.height) * 100}%`;

/** One window of a quote's history as it is drawn. */
interface Drawing {
  id: string;
  turn: number;
  quote: string;
  points: TrendPoint[];
  geometry: Geometry;
}

/** The lines, marks and dates of one drawing. `entrance`: the first on the page is uncovered from left to right. */
function Lines({
  drawing,
  entrance,
  day,
  locale,
  news,
}: {
  drawing: Drawing;
  entrance: boolean;
  day: (point: TrendPoint) => string;
  locale: Locale;
  news: number;
}) {
  const id = useId();
  const { points, geometry } = drawing;
  const { marks, line, area, min, max } = geometry;
  const stroke = STROKE[directionOf(points)];
  const end = marks.at(-1)!;
  const grid = valueTicks(min, max);
  const late = entrance ? "fade-late" : "";
  return (
    <div data-drawing={drawing.quote} className="pointer-events-none absolute inset-0">
      {/* The drawing stretches to the box, so every position is a share of the frame; strokes keep their width. */}
      <svg
        viewBox={`0 0 ${FRAME.width} ${FRAME.height}`}
        preserveAspectRatio="none"
        fill="none"
        aria-hidden="true"
        className={`absolute inset-0 block h-full w-full overflow-visible [clip-path:inset(-12px_-12px_-12px_0)] ${entrance ? "wipe-in" : ""}`}
      >
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={stroke} stopOpacity={0.2} />
            <stop offset="1" stopColor={stroke} stopOpacity={0} />
          </linearGradient>
        </defs>
        {grid.map((tick) => (
          <path
            key={tick.value}
            d={`M0 ${geometry.yOf(tick.value)}H${FRAME.width}`}
            stroke="var(--line)"
            strokeDasharray="2 4"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <g data-carried="">
          <path d={area} fill={`url(#${id})`} />
          <path d={line} stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" data-trend-line="" />
        </g>
      </svg>
      {grid.map((tick) => (
        <span
          key={tick.value}
          className="absolute left-0.5 -translate-y-full pb-1 text-[13px] leading-[18px] text-ink-3 tabular-nums [text-shadow:0_0_3px_var(--plot-bg),0_0_3px_var(--plot-bg),0_0_3px_var(--plot-bg),0_0_4px_var(--plot-bg),0_0_4px_var(--plot-bg)]"
          style={{ top: top(geometry.yOf(tick.value)) }}
        >
          {tick.text}
        </span>
      ))}
      {points.length <= 12 &&
        marks.map((mark, i) => (
          <span
            key={points[i]!.start}
            className={`${DOT} size-[5px] ${late}`}
            style={{ left: left(mark.x), top: top(mark.y), background: stroke }}
            data-mark=""
          />
        ))}
      {news > 0 && <span key={news} className={`ping ${DOT} size-2.5`} style={{ left: left(end.x), top: top(end.y), background: stroke }} data-trend-news="" />}
      <span
        className={`${DOT} size-2 ring-[1.5px] ring-surface ${late}`}
        style={{ left: left(end.x), top: top(end.y), background: stroke }}
        data-mark=""
        data-trend-end=""
      />
      {/* Fewer dates where there is less room for them. */}
      {([4, 3] as const).map((wanted) => (
        <div
          key={wanted}
          aria-hidden="true"
          className={`absolute inset-x-0 top-full mt-2 h-[18px] text-[13px] leading-[18px] text-ink-4 tabular-nums ${wanted === 3 ? "sm:hidden" : "max-sm:hidden"}`}
        >
          {timeTicks(points, geometry, wanted).map((tick, i, ticks) => {
            const edge = "index" in tick ? (i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2") : "-translate-x-1/2";
            return (
              <span key={tick.x} className={`absolute whitespace-nowrap ${edge}`} style={{ left: left(tick.x) }}>
                {"month" in tick ? monthLabel(tick.month, locale) : day(points[tick.index]!)}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * Lets the drawings in `box` go over to the last of them: those of the same quote travel together to where its window
 * has them, so the reader sees a month shrink into its place in the year; the others fade as it comes. A change of mind
 * goes on from where they have got to. Answers how long that takes.
 */
function goOver(box: HTMLElement, drawings: Drawing[]): number {
  const layers = [...box.children] as HTMLElement[];
  const now = drawings.at(-1)!;
  const was = drawings.at(-2)!;
  const place = (layer: HTMLElement) => new DOMMatrix(getComputedStyle(layer.querySelector("[data-carried]")!).transform);
  const carry = (layer: HTMLElement, from: DOMMatrix, to: DOMMatrix, fill: FillMode) => {
    const how = { duration: TIME.sheet, easing: EASE, fill };
    layer.querySelector("[data-carried]")!.animate([{ transform: `${from}` }, { transform: `${to}` }], how);
    const [wide, tall] = [box.offsetWidth / FRAME.width, box.offsetHeight / FRAME.height];
    for (const mark of layer.querySelectorAll<HTMLElement>("[data-mark]")) {
      const [x, y] = [mark.offsetLeft / wide, mark.offsetTop / tall];
      const at = ({ a, d, e, f }: DOMMatrix) => ({ transform: `translate(${(a * x + e - x) * wide}px, ${(d * y + f - y) * tall}px)` });
      mark.animate([at(from), at(to)], how);
    }
  };
  const start = place(layers.at(-2)!);
  const same = was.quote === now.quote;
  layers.forEach((layer, i) => {
    const last = i === layers.length - 1;
    const { opacity } = getComputedStyle(layer);
    if (last) appear(layer);
    else layer.animate([{ opacity }, { opacity: 0 }], { duration: same ? TIME.move : TIME.quick, easing: "ease", fill: "forwards" });
    const own = drawings[i]!;
    if (!same || own.quote !== now.quote) return;
    if (last) carry(layer, start.multiply(new DOMMatrix(between(was.points, now.geometry, was.geometry))), new DOMMatrix(), "none");
    else carry(layer, place(layer), new DOMMatrix(between(own.points, own.geometry, now.geometry)), "forwards");
  });
  return same ? TIME.sheet : TIME.quick;
}

export function TrendChart({
  prices,
  quote,
  metal,
  points,
  words,
  locale,
  drawn,
}: {
  prices: MetalPrices;
  quote: Quote;
  metal: string;
  points: TrendPoint[];
  words: MetalWords;
  locale: Locale;
  /** Whether a chart has already come in on this page. */
  drawn: RefObject<boolean>;
}) {
  const [entrance] = useState(() => !drawn.current);
  useEffect(() => {
    drawn.current = true;
  }, [drawn]);
  const geometry = chartGeometry(points, FRAME);
  const { marks } = geometry;
  const id = `${quote.key} ${geometry.line}`;
  // The last is the one asked for; those before it are on their way out.
  const [{ drawings, news }, setShown] = useState({ drawings: [{ id, turn: 0, quote: quote.key, points, geometry }] as Drawing[], news: 0 });
  const { turn, ...last } = drawings.at(-1)!;
  if (last.id !== id) {
    const [before, after] = [last.points.at(-1)!, points.at(-1)!];
    const same = last.quote === quote.key;
    setShown({
      drawings: [...drawings.slice(-2), { id, turn: turn + 1, quote: quote.key, points, geometry }],
      news: !same ? 0 : before.end !== after.end || before.raw !== after.raw ? news + 1 : news,
    });
  }
  const box = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each drawing that takes another's place.
  useLayoutEffect(() => {
    const settled = () => setShown((shown) => (shown.drawings.at(-1)!.turn === turn ? { ...shown, drawings: shown.drawings.slice(-1) } : shown));
    if (drawings.length < 2) return;
    if (still()) return settled();
    const timer = setTimeout(settled, goOver(box.current!, drawings));
    return () => clearTimeout(timer);
  }, [turn]);

  const stats = rangeStats(points);
  const scrub = useScrub({
    count: points.length,
    nearest: (x) => nearestMark(marks, x * FRAME.width),
    rest: points.length - 1,
  });
  const read = scrub.at === null ? null : { point: points[scrub.at]!, mark: marks[scrub.at]! };
  const spoken = points[scrub.now]!;
  const label = (point: TrendPoint) => shortLabel(prices, point.label);
  /** On a line of days, or from one to another, what they are the days of needs no saying. */
  const day = (point: TrendPoint) => label(point).replace(/定价$/, "");
  const price = (point: TrendPoint) => priceText(point.raw, quote.decimals);
  const middle = read ? (read.mark.from + read.mark.x) / 2 : 0;
  return (
    <figure className="mt-7" data-trend={quote.key}>
      <ScrubPlot
        scrub={scrub}
        label={`${fill(words.chartLabel, { metal, from: label(stats.first), to: label(stats.last), count: points.length })} ${words.chartHint}`}
        said={`${label(spoken)} ${price(spoken)} ${quote.unit}`}
        className="relative h-[200px] touch-pan-y [--plot-bg:var(--surface)] max-lg:[--plot-bg:var(--bg)] rounded-tile outline-none lg:h-[280px] focus-visible:shadow-[0_0_0_3px_var(--accent-soft)]"
      >
        <div ref={box} className={`absolute inset-0 ${entrance ? "" : "fade-in"}`}>
          {drawings.map((drawing) => (
            <Lines
              key={drawing.turn}
              drawing={drawing}
              entrance={entrance && turn === 0}
              day={day}
              locale={locale}
              news={drawing === drawings.at(-1) ? news : 0}
            />
          ))}
        </div>
        {read && (
          <svg
            viewBox={`0 0 ${FRAME.width} ${FRAME.height}`}
            preserveAspectRatio="none"
            fill="none"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 block h-full w-full overflow-visible"
          >
            <path d={`M${middle} 0V${FRAME.height}`} stroke="var(--ink-4)" strokeWidth={1} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
            {read.mark.from !== read.mark.x && (
              <path
                d={`M${read.mark.from} ${read.mark.y}H${read.mark.x}`}
                stroke="var(--ink)"
                strokeWidth={3}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
        )}
        {read && <span className={`${DOT} size-[9px] border-2 border-ink bg-surface`} style={{ left: left(middle), top: top(read.mark.y) }} data-trend-at="" />}
        {/* Over the plot, at one height: a finger on the line does not cover it. */}
        <ScrubTip x={read ? middle / FRAME.width : null} top="4px">
          {read && `${label(read.point)} · ${price(read.point)}`}
        </ScrubTip>
      </ScrubPlot>
      {/* The dates of the drawing stand here. */}
      <div className="mt-2 h-[18px]" />
      <figcaption className="mt-5 grid gap-px overflow-hidden rounded-[14px] lg:grid-cols-3 lg:gap-3 lg:overflow-visible">
        {(
          [
            [words.high, stats.high.value, price(stats.high), label(stats.high), "text-ink"],
            [words.low, stats.low.value, price(stats.low), label(stats.low), "text-ink"],
            [
              words.rangeChange,
              stats.change ? Number.parseFloat(stats.change.text.replace("−", "-")) : "—",
              stats.change?.text ?? "—",
              `${day(stats.first)} – ${day(stats.last)}`,
              TONE_TEXT[stats.change?.direction ?? "flat"],
            ],
          ] as const
        ).map(([name, value, text, when, tone]) => (
          <div
            key={name}
            className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 bg-bg px-4 py-3 max-lg:bg-surface lg:grid-cols-1 lg:rounded-[14px] lg:py-3.5"
            data-trend-stat=""
          >
            <p className="text-[15px] leading-[20px] text-ink-3 lg:text-[13px] lg:leading-[18px]">{name}</p>
            <p className={`text-right text-[17px] font-semibold leading-[22px] transition-colors tabular-nums lg:text-left ${tone}`}>
              <Figure of={quote.key} value={value}>
                {text}
              </Figure>
            </p>
            <p className="col-span-full truncate text-right text-[13px] leading-[18px] text-ink-4 lg:text-left">{when}</p>
          </div>
        ))}
      </figcaption>
      <p className="mt-3 text-[13px] leading-[18px] text-ink-4" data-trend-count="">
        {fill(geometry.stepped ? words.perPeriod : words.perRelease, { count: points.length })}
      </p>
    </figure>
  );
}

const TONE_TEXT = { up: "text-hot", down: "text-ok", flat: "text-ink" } as const;
