// An entry's last day of heat, hour by hour. An hour nothing can be compared for breaks the line instead of reading as
// zero, and with fewer than three hours there is no line. Drawn from zero, so a small wobble stays small.
import { type ReactNode, useId, useRef } from "react";
import { smoothArea, smoothLine } from "../lib/smooth.ts";
import { nearestIn, ScrubPlot, ScrubTip, useScrub } from "../parts/scrub.tsx";
import type { HotEntry } from "./read.server.ts";
import type { HotWords } from "./words.ts";

type Spark = HotEntry["spark"];

export const hasLine = (spark: Spark) => spark.filter((heat) => heat !== null).length > 2;

function drawing(spark: Spark, width: number, height: number, top: number, side = 0) {
  const highest = Math.max(...spark.map((heat) => heat ?? 0));
  const x = (hour: number) => side + (hour / (spark.length - 1)) * (width - side * 2);
  const y = (heat: number) => height - (heat / (highest || 1)) * (height - top);
  const runs: Array<Array<[number, number]>> = [[]];
  for (const [hour, heat] of spark.entries()) {
    if (heat !== null) runs.at(-1)!.push([x(hour), y(heat)]);
    else if (runs.at(-1)!.length) runs.push([]);
  }
  return { highest, x, y, runs: runs.filter((run) => run.length) };
}

/** The small line beside a figure; it ends in a dot where the heat stands now. */
export function HeatLine({ spark, className = "" }: { spark: Spark; className?: string }) {
  if (!hasLine(spark)) return null;
  const { runs } = drawing(spark, 104, 32, 4, 3);
  const [x, y] = runs.at(-1)!.at(-1)!;
  return (
    <svg viewBox="0 0 104 32" fill="none" aria-hidden="true" className={`h-8 w-[104px] shrink-0 text-[var(--gold)] ${className}`}>
      {runs.map((run) => (
        <g key={run[0]![0]}>
          <path d={smoothArea(run, 32)} fill="currentColor" opacity={0.12} />
          <path d={smoothLine(run)} stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
      <circle cx={x} cy={y} r={2.75} fill="currentColor" />
    </svg>
  );
}

const MARK = "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full";

/** The leading event's day of heat under its figure (`children`), to be read hour by hour under a finger, a mouse or the arrow keys. */
export function HeatDay({ spark, words, children }: { spark: Spark; words: HotWords; children: ReactNode }) {
  const wash = useId();
  const last = spark.length - 1;
  const { highest, x, y, runs } = drawing(spark, 1, 100, 12);
  const scrub = useScrub({ count: spark.length, nearest: nearestIn(spark.map((_, hour) => x(hour))), rest: last });
  const ago = (hour: number) => words.ago(last - hour);
  const said = (hour: number) => words.heatAt(ago(hour), spark[hour] === null ? null : Math.round(spark[hour]!));
  const peak = spark.indexOf(highest);
  const lines = runs.map((run) => run.map(([at, heat]) => [at * 300, heat] as const));
  const place = (hour: number) => ({ left: `${x(hour) * 100}%`, top: `${y(spark[hour] ?? 0)}%` });
  // The mark of the last hour read stays where it was while it fades.
  const marked = useRef(last);
  if (scrub.at !== null) marked.current = scrub.at;
  const reading = `transition-opacity ${scrub.at === null ? "opacity-0" : ""}`;
  return (
    <figure className="relative z-10 text-[13px] leading-[18px] text-ink-4">
      <p className="flex items-baseline justify-between gap-3">
        {children}
        <span className={`num transition-opacity ${scrub.at === null ? "" : "opacity-0"}`}>{words.peak(Math.round(highest), ago(peak))}</span>
      </p>
      <ScrubPlot
        scrub={scrub}
        label={words.line(Math.round(highest), ago(peak)) + (spark.includes(null) ? words.gaps : "")}
        said={said(scrub.now)}
        className="relative mt-3 h-[110px] xl:h-[140px] cursor-crosshair touch-pan-y select-none rounded-control"
      >
        <svg viewBox="0 0 300 100" preserveAspectRatio="none" fill="none" aria-hidden="true" className="wipe-in absolute inset-0 size-full overflow-visible">
          <defs>
            <linearGradient id={wash} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--gold)" stopOpacity={0.22} />
              <stop offset="1" stopColor="var(--gold)" stopOpacity={0} />
            </linearGradient>
          </defs>
          {lines.map((line) => (
            <g key={line[0]![0]}>
              <path d={smoothArea(line, 100)} fill={`url(#${wash})`} />
              <path
                d={smoothLine(line)}
                stroke="var(--gold)"
                strokeWidth={2.5}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
        {spark[last] !== null && <span className={`${MARK} fade-late size-3 bg-[var(--gold)] shadow-[0_0_0_4px_var(--gold-halo)]`} style={place(last)} />}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 w-px bg-line-strong ${reading}`}
          style={{ left: place(marked.current).left }}
        />
        {spark[marked.current] !== null && (
          <span aria-hidden="true" className={`${MARK} size-[9px] border-2 border-ink bg-surface ${reading}`} style={place(marked.current)} />
        )}
        <ScrubTip x={scrub.at === null ? null : x(scrub.at)} top="-3px">
          {scrub.at !== null && said(scrub.at)}
        </ScrubTip>
      </ScrubPlot>
      <figcaption className="num mt-2 flex justify-between gap-3 border-t border-line-soft pt-1.5" aria-hidden="true">
        <span>{ago(0)}</span>
        <span>{ago(last)}</span>
      </figcaption>
    </figure>
  );
}
