// The two drawings of the /metals page (TASK-0941): the small line in each row of the list and the large chart of
// the chosen quote. Both come from quotes.ts chartGeometry, so every published period is one vertex (or one flat
// stretch) at its own date and value. The large chart answers the pointer and the arrow keys with the period under
// them: its label and its price as published.
import { type KeyboardEvent, type PointerEvent, useId, useState } from "react";
import type { MetalPrices } from "@amp/contracts/http/public";
import { fill, type Locale } from "../i18n/locale.ts";
import { chartGeometry, nearestMark, priceText, type Quote, rangeStats, shortLabel, timeTicks, type TrendPoint, valueTicks } from "./quotes.ts";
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

/** A round mark laid over the drawing at a share of its box. */
const DOT = "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full";
const left = (x: number) => `${(x / FRAME.width) * 100}%`;
const top = (y: number) => `${(y / FRAME.height) * 100}%`;

const FRAME = { width: 640, height: 280, top: 16, bottom: 8, left: 0, right: 6 };

export function TrendChart({
  prices,
  quote,
  metal,
  points,
  words,
  locale,
}: {
  prices: MetalPrices;
  quote: Quote;
  metal: string;
  points: TrendPoint[];
  words: MetalWords;
  locale: Locale;
}) {
  const id = useId();
  const [at, setAt] = useState<number | null>(null);
  const geometry = chartGeometry(points, FRAME);
  const { marks, line, area, min, max } = geometry;
  const stroke = STROKE[directionOf(points)];
  const stats = rangeStats(points);
  const index = at === null ? null : Math.max(0, Math.min(points.length - 1, at));
  const shown = index === null ? null : { point: points[index]!, mark: marks[index]! };
  const end = marks.at(-1)!;
  const label = (point: TrendPoint) => shortLabel(prices, point.label);
  const price = (point: TrendPoint) => priceText(point.raw, quote.decimals);
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(nearestMark(marks, ((event.clientX - box.left) / box.width) * FRAME.width));
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = index ?? points.length - 1;
    const next = { ArrowLeft: from - 1, ArrowRight: index === null ? from : from + 1, Home: 0, End: points.length - 1 }[event.key];
    if (event.key === "Escape") return setAt(null);
    if (next === undefined) return;
    event.preventDefault();
    setAt(Math.max(0, Math.min(points.length - 1, next)));
  };
  const middle = shown ? (shown.mark.from + shown.mark.x) / 2 : 0;
  const tipAt = `${Math.max(0, Math.min(100, (middle / FRAME.width) * 100)).toFixed(2)}%`;
  const ticks = timeTicks(points, geometry);
  const grid = valueTicks(min, max);
  return (
    <figure className="mt-5" data-trend={quote.key}>
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${fill(words.chartLabel, { metal, from: label(stats.first), to: label(stats.last), count: points.length })} ${words.chartHint}`}
        aria-valuemin={1}
        aria-valuemax={points.length}
        aria-valuenow={(index ?? points.length - 1) + 1}
        aria-valuetext={`${label(points[index ?? points.length - 1]!)} ${price(points[index ?? points.length - 1]!)} ${quote.unit}`}
        className="relative h-[200px] touch-pan-y [--plot-bg:var(--surface)] max-lg:[--plot-bg:var(--bg)] rounded-tile outline-none lg:h-[280px] focus-visible:shadow-[0_0_0_3px_var(--accent-soft)]"
        onPointerDown={pick}
        onPointerMove={pick}
        onPointerLeave={() => setAt(null)}
        onKeyDown={step}
        onBlur={() => setAt(null)}
        data-trend-plot=""
      >
        {/* The drawing stretches to the box, so every position below is a share of the frame; strokes keep their width. */}
        <svg
          viewBox={`0 0 ${FRAME.width} ${FRAME.height}`}
          preserveAspectRatio="none"
          fill="none"
          aria-hidden="true"
          className="wipe-in absolute inset-0 block h-full w-full overflow-visible"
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
          <path d={area} fill={`url(#${id})`} />
          <path d={line} stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" data-trend-line="" />
          {shown && (
            <>
              <path d={`M${middle} 0V${FRAME.height}`} stroke="var(--ink-4)" strokeWidth={1} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
              {shown.mark.from !== shown.mark.x && (
                <path
                  d={`M${shown.mark.from} ${shown.mark.y}H${shown.mark.x}`}
                  stroke="var(--ink)"
                  strokeWidth={3}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </>
          )}
        </svg>
        {grid.map((tick) => (
          <span
            key={tick.value}
            className="absolute left-0.5 -translate-y-full pb-1 text-[13px] leading-[18px] text-ink-3 tabular-nums [text-shadow:0_0_3px_var(--plot-bg),0_0_3px_var(--plot-bg),0_0_3px_var(--plot-bg)]"
            style={{ top: top(geometry.yOf(tick.value)) }}
          >
            {tick.text}
          </span>
        ))}
        {points.length <= 12 &&
          marks.map((mark, i) => (
            <span key={points[i]!.start} className={`fade-late ${DOT} size-[5px]`} style={{ left: left(mark.x), top: top(mark.y), background: stroke }} />
          ))}
        <span className={`ping ${DOT} size-2.5`} style={{ left: left(end.x), top: top(end.y), background: stroke }} />
        <span
          className={`fade-late ${DOT} size-2 ring-[1.5px] ring-surface`}
          style={{ left: left(end.x), top: top(end.y), background: stroke }}
          data-trend-end=""
        />
        {shown && (
          <span className={`${DOT} size-[9px] border-2 border-ink bg-surface`} style={{ left: left(middle), top: top(shown.mark.y) }} data-trend-at="" />
        )}
        {shown && (
          <span
            data-trend-tip=""
            className="pointer-events-none absolute z-10 whitespace-nowrap rounded-control bg-ink px-2.5 py-1.5 text-[13px] leading-[18px] text-bg tabular-nums"
            // Shifted back by the same share of its own width as its place along the plot: centred over the middle,
            // flush with the plot's edge at either end, so a long reading is never cut off by a narrow screen.
            style={{ left: tipAt, translate: `-${tipAt} -100%`, top: `calc(${top(shown.mark.y)} - 12px)` }}
          >
            {label(shown.point)} · {price(shown.point)}
          </span>
        )}
      </div>
      <div className="relative mt-2 h-[18px] text-[13px] leading-[18px] text-ink-4 tabular-nums" aria-hidden="true">
        {ticks.map((tick, i) => {
          const edge = "index" in tick ? (i === 0 ? "" : i === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2") : "-translate-x-1/2";
          return (
            <span key={tick.x} className={`absolute whitespace-nowrap ${edge}`} style={{ left: `${(tick.x / FRAME.width) * 100}%` }}>
              {"month" in tick ? monthLabel(tick.month, locale) : label(points[tick.index]!)}
            </span>
          );
        })}
      </div>
      <figcaption className="mt-5 grid gap-px overflow-hidden rounded-[14px] lg:grid-cols-3 lg:gap-3 lg:overflow-visible">
        {(
          [
            [words.high, price(stats.high), label(stats.high), ""],
            [words.low, price(stats.low), label(stats.low), ""],
            [
              words.rangeChange,
              stats.change?.text ?? "—",
              `${label(stats.first)} – ${label(stats.last)}`,
              stats.change ? TONE_TEXT[stats.change.direction] : "",
            ],
          ] as const
        ).map(([name, value, when, tone]) => (
          <div
            key={name}
            className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 bg-bg px-4 py-3 max-lg:bg-surface lg:grid-cols-1 lg:rounded-[14px] lg:py-3.5"
            data-trend-stat=""
          >
            <p className="text-[15px] leading-[20px] text-ink-3 lg:text-[13px] lg:leading-[18px]">{name}</p>
            <p className={`text-right text-[17px] font-semibold leading-[22px] tabular-nums lg:text-left ${tone || "text-ink"}`}>{value}</p>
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
