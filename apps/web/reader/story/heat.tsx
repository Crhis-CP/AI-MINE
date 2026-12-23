// How much attention the event is getting (TASK-1043). The counts come with the page; the heat itself and its last week
// are the site's web form only (AC-OUT-22), so they are read from the site's own answer when the reader asks for them.
import { useEffect, useId, useMemo, useState } from "react";
import type { HeatPoint } from "@amp/contracts/site";
import { beijingDate, beijingTime } from "@amp/contracts/time";
import { apiFetch } from "../../app/lib/http.ts";
import { smoothArea, smoothLine } from "../../app/lib/smooth.ts";
import { IntentLink } from "../feed/ui.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { nearestIn, ScrubPlot, ScrubTip, useScrub } from "../parts/scrub.tsx";
import { Icon } from "../shell/icons.tsx";
import { type HeatHour, type HeatWeek, heatWeek, type Story } from "./model.ts";
import { Section } from "./parts.tsx";
import { SECTION } from "./sections.ts";
import { useStoryView } from "./view.tsx";

function readHeat(value: unknown): HeatPoint[] | null {
  const heat = value && typeof value === "object" ? (value as { heat?: unknown }).heat : null;
  if (!Array.isArray(heat)) return null;
  return heat.filter(
    (point): point is HeatPoint =>
      !!point && typeof point === "object" && Number.isFinite(Date.parse((point as HeatPoint).hour)) && Number.isFinite((point as HeatPoint).heat),
  );
}

type Reading = { id: string; points: HeatPoint[] | null };
/** The event's hourly heat once `wanted`; `points` null means the last try failed. */
function useHeat(id: string, wanted: boolean) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt reads again.
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    setReading(null);
    void (async () => {
      let points: HeatPoint[] | null = null;
      try {
        const response = await apiFetch(`/api/site/stories/${encodeURIComponent(id)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          baseUrl: window.location.origin,
        });
        if (response.ok) points = readHeat(await response.json());
      } catch {
        // Told apart below: a page that was left says nothing, a read that failed offers another try.
      }
      if (!controller.signal.aborted) setReading({ id, points });
    })();
    return () => controller.abort();
  }, [id, wanted, attempt]);
  return { reading: reading?.id === id ? reading : null, retry: () => setAttempt((n) => n + 1) };
}

export function Heat({ story, className }: { story: Story; className?: string }) {
  const { words, to } = useStoryView();
  const [open, setOpen] = useEntryState("heat", false);
  const { reading, retry } = useHeat(story.id, open);
  // An address shared from the old page's "热度走势" opens on the week it showed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on arrival only; the reader may close it again.
  useEffect(() => {
    if (window.location.hash === `#${SECTION.heat}`) setOpen(true);
  }, []);
  const { outlets_48h: outlets, new_outlets_6h: fresh, reports_24h: reports, observation_complete: complete, hot_rank: rank } = story.activity;
  return (
    <Section id={SECTION.heat} title={words.heat} className={className}>
      <p className="num mt-2 text-[15px] leading-[22px] text-ink-3">{outlets > 0 ? words.activity(outlets, fresh, reports) : words.quiet}</p>
      {outlets > 0 && !complete && <p className="mt-1 text-[13px] leading-[18px] text-ink-4">{words.partial}</p>}
      <div className="flex flex-wrap gap-x-5">
        {rank !== null && (
          <IntentLink to={to("/hot")} className={TEXT_BUTTON}>
            {words.rank(rank)} <Icon name="chevronRight" size={16} />
          </IntentLink>
        )}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={TEXT_BUTTON}>
          {open ? words.hideWeek : words.seeWeek}
          <Icon name="chevronDown" size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      {open && (reading ? reading.points ? <Week points={reading.points} /> : <Failed onRetry={retry} /> : <Loading />)}
    </Section>
  );
}

function Loading() {
  const { words } = useStoryView();
  return (
    <div role="status" className="mt-2">
      <span className="sr-only">{words.weekLoading}</span>
      <span className="skeleton block h-7 w-20" />
      <span className="skeleton mt-3 block h-[110px] w-full" />
    </div>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  const { words } = useStoryView();
  return (
    <p role="alert" className="mt-2 text-[15px] leading-[22px] text-ink-2">
      {words.weekFailed}{" "}
      <button type="button" onClick={onRetry} className={TEXT_BUTTON}>
        {words.retry}
      </button>
    </p>
  );
}

function Week({ points }: { points: HeatPoint[] }) {
  const { words } = useStoryView();
  const week = useMemo(() => heatWeek(points), [points]);
  return week ? <HeatLine week={week} /> : <p className="mt-2 text-[15px] leading-[22px] text-ink-3">{words.weekShort}</p>;
}

/** Room above the line for the number of its highest hour. */
const FRAME = { width: 320, height: 110, top: 26, bottom: 4 };
/** Lower than this at its highest, an event is not hot: its line stays low instead of filling the picture. */
const FULL_SCALE = 10;
/** A round mark laid over the drawing. */
const MARK = "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full";

/** Heat hour by hour, ending at the gold dot that is now; the highest hour carries its number, the rest say theirs when pointed at. */
function HeatLine({ week: { hours, runs, peak } }: { week: HeatWeek }) {
  const { words, day, today } = useStoryView();
  const wash = useId();
  const last = hours.length - 1,
    now = hours[last]!,
    highest = hours[peak]!;
  const scrub = useScrub({ count: hours.length, nearest: nearestIn(hours.map(({ x }) => x)), rest: last });
  const read = scrub.at === null ? null : hours[scrub.at]!;
  const scale = (FRAME.height - FRAME.top - FRAME.bottom) / Math.max(highest.heat, FULL_SCALE),
    base = FRAME.height - FRAME.bottom;
  const y = (hour: HeatHour) => base - hour.heat * scale;
  const place = (hour: HeatHour) => ({ left: `${hour.x * 100}%`, top: `${(y(hour) / FRAME.height) * 100}%` });
  const lines = runs.map((run) => run.map((hour) => [hour.x * FRAME.width, y(hour)] as const));
  const dayOf = (hour: HeatHour) => {
    const date = beijingDate(hour.hour);
    return date === today ? words.today : day(date);
  };
  const clock = (hour: HeatHour) => `${dayOf(hour)} ${beijingTime(hour.hour)}`;
  const heat = (hour: HeatHour) => Math.round(hour.heat);
  const spoken = hours[scrub.now]!;
  return (
    <figure className="mt-2">
      <p className="flex items-baseline gap-x-2.5">
        <b className="num text-[22px] leading-7 text-ink">{heat(now)}</b>
        <span className="text-[15px] leading-[22px] text-ink-3">{words.now}</span>
      </p>
      <ScrubPlot
        scrub={scrub}
        label={words.heatLine(dayOf(hours[0]!), dayOf(now), heat(highest), clock(highest))}
        said={words.heatAt(clock(spoken), heat(spoken))}
        className="ev-heat mt-1"
      >
        <svg viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} preserveAspectRatio="none" fill="none" aria-hidden="true" className="wipe-in">
          <defs>
            <linearGradient id={wash} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--gold)" stopOpacity={0.22} />
              <stop offset="1" stopColor="var(--gold)" stopOpacity={0} />
            </linearGradient>
          </defs>
          {lines.map((line) => (
            <g key={line[0]![0]}>
              <path d={smoothArea(line, base)} fill={`url(#${wash})`} />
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
        {peak !== last && (
          <>
            <span className={`${MARK} size-[7px] bg-gold`} style={place(highest)} />
            {!read && (
              <span
                aria-hidden="true"
                className="num pointer-events-none absolute pb-1.5 text-[13px] font-semibold leading-[18px] text-ink-3"
                style={{ ...place(highest), translate: `-${highest.x * 100}% -100%` }}
              >
                {heat(highest)}
              </span>
            )}
          </>
        )}
        <span className={`${MARK} ev-heat-now`} style={place(now)} />
        {read && (
          <>
            <span className={`${MARK} size-[9px] border-2 border-ink bg-surface`} style={place(read)} />
            <ScrubTip x={read.x} top={`calc(${place(read).top} - 12px)`}>
              {words.heatAt(clock(read), heat(read))}
            </ScrubTip>
          </>
        )}
      </ScrubPlot>
      <figcaption className="num mt-2 flex justify-between gap-3 border-t border-line-soft pt-1.5 text-[13px] leading-[18px] text-ink-4" aria-hidden="true">
        <span>{dayOf(hours[0]!)}</span>
        <span>{dayOf(now)}</span>
      </figcaption>
    </figure>
  );
}
