// A metal's price as the film recorded it: one point per officially published period, joined in order and never filled
// in. Pressing or moving along the line, or the arrow keys, reads out that period's price as published.
import { fill, type Locale } from "../../i18n/locale.ts";
import { ScrubPlot, useScrub } from "../../parts/scrub.tsx";
import type { FilmWords } from "../player/words.ts";
import { periodLabel, plot, priceLabel, priceWord } from "./format.ts";
import type { FilmMetal } from "./types.ts";

const W = 240,
  H = 64;

export function MetalTrend({ metal, locale, words }: { metal: FilmMetal; locale: Locale; words: FilmWords }) {
  const { points, decimals } = metal;
  const say = (text: string) => priceWord(text, locale);
  const last = points.length - 1;
  const scrub = useScrub({ count: points.length, nearest: (x) => Math.max(0, Math.min(last, Math.round(x * last))), rest: last });
  const places = plot(metal, W, H);
  const [x, y] = places[scrub.now]!;
  const point = points[scrub.now]!;
  const period = periodLabel(point, locale);
  const price = priceLabel(point.value, decimals);
  const stroke = Number(points[last]!.value) >= Number(points[0]!.value) ? "var(--hot)" : "var(--ok)";
  const path = places.map(([px, py], i) => `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`).join("");
  return (
    <figure className="min-w-0 text-[13px] leading-[18px] text-ink-3">
      <figcaption>
        <b className="text-[15px] font-semibold text-ink">{say(metal.metal)}</b> {say(metal.quote)} · {say(metal.unit)}
      </figcaption>
      <ScrubPlot
        scrub={scrub}
        label={fill(words.trend, { metal: say(metal.metal), count: points.length })}
        said={`${period} ${price} ${say(metal.unit)}`}
        className="mt-1.5 cursor-crosshair touch-pan-y rounded-[6px]"
      >
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full overflow-visible" aria-hidden="true">
          <path d={`${path}V${H}H${places[0]![0]}Z`} fill={stroke} opacity={0.1} className="fade-late" />
          <path d={path} pathLength={1} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinejoin="round" className="draw-in" />
          <path d={`M${x} 0V${H}`} stroke="var(--ink-4)" strokeWidth={0.75} />
          <circle cx={x} cy={y} r={3.2} fill="var(--surface)" stroke={stroke} strokeWidth={1.6} />
        </svg>
      </ScrubPlot>
      <p className="mt-1 flex justify-between gap-2" aria-hidden="true">
        <span className="truncate">{period}</span>
        <span className="num shrink-0 font-semibold text-ink">{price}</span>
      </p>
    </figure>
  );
}
