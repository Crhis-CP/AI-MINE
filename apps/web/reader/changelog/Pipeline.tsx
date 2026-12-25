// How the site picks what readers see, drawn as a working pipeline on a console-like screen (Owner 2026-11-06). Labelled
// sources send lanes into five step cards in turn; at 筛选 two lanes turn off into a bin for the off-topic and repeated;
// the lanes thin from card to card, 5 → 3 → 2 → 1, and 发布 opens to the outlets. The colours run cool to warm, like ore
// refined to metal: news comes in cyan, turns violet as it is sorted and merged, and leaves as the site's gold.
// No counts are drawn. Everything is drawn from fixed numbers, so the server and the browser draw the same, and moves by
// changelog-flow.css alone. The screen is decoration: the steps' words under it carry the content.
import { type CSSProperties, useId, useState } from "react";
import { useSeen } from "../lib/seen.ts";
import type { ChangelogWords } from "./words.ts";
import "./changelog-flow.css";

export interface Station {
  name: string;
  kicker: string;
  text: string;
}

type Side = "l" | "r" | "t" | "b";
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Layout {
  W: number;
  H: number;
  /** Which way the lanes run from step to step: across on a wide screen, down on a phone. */
  across: boolean;
  sources: Box[];
  steps: Box[];
  bin: Box;
  outlets: Box[];
}

const [CYAN, VIOLET, GOLD, ROSE] = ["cyan", "violet", "gold", "rose"].map((name) => `var(--fs-${name})`) as [string, string, string, string];
/** The colour at a comet's head: deeper by day, near-white by night. */
const head = (color: string) => color.replace(")", "-head)");
const mix = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
const STEP_COLOR = [CYAN, CYAN, VIOLET, GOLD, GOLD];
const LANE_COLOR = [CYAN, VIOLET, VIOLET, GOLD];
const CODES = ["INPUT", "FILTER", "MERGE", "SELECT", "OUTPUT"];
/** How many lanes leave each step for the next: the stream thins as it goes. */
const LANES = [5, 3, 2, 1];
const SIX = [0, 1, 2, 3, 4, 5];

const WIDE: Layout = {
  W: 920,
  H: 330,
  across: true,
  sources: SIX.map((i) => ({ x: 66, y: 45 + i * 48, w: 120, h: 34 })),
  steps: [210, 342, 474, 606, 738].map((x) => ({ x, y: 165, w: 92, h: 56 })),
  bin: { x: 342, y: 285, w: 180, h: 34 },
  outlets: [95, 165, 235].map((y) => ({ x: 868, y, w: 92, h: 36 })),
};
const TALL: Layout = {
  W: 360,
  H: 800,
  across: false,
  sources: SIX.map((i) => ({ x: 62 + (i % 3) * 118, y: 34 + Math.floor(i / 3) * 44, w: 112, h: 34 })),
  steps: [205, 330, 455, 580, 705].map((y) => ({ x: 180, y, w: 128, h: 54 })),
  bin: { x: 277, y: 393, w: 154, h: 34 },
  outlets: [62, 180, 298].map((x) => ({ x, y: 777, w: 108, h: 34 })),
};

const OUT: Record<Side, readonly [number, number]> = { l: [-1, 0], r: [1, 0], t: [0, -1], b: [0, 1] };
const f = (n: number) => Number(n.toFixed(1));

/** A point on a box's edge, `offset` along that edge from its middle. */
function edge(box: Box, side: Side, offset: number): [number, number] {
  if (side === "l" || side === "r") return [box.x + (side === "r" ? box.w / 2 : -box.w / 2), box.y + offset];
  return [box.x + offset, box.y + (side === "b" ? box.h / 2 : -box.h / 2)];
}

interface Lane {
  d: string;
  /** A little over the lane's length, for its comet's dashes. */
  len: number;
  color: string;
  /** How long its comet takes, in beats of the screen. */
  turn: number;
}

/** A lane leaving one box by one side and entering another by another, bending smoothly between. */
function lane(from: Box, leave: Side, off: number, to: Box, enter: Side, on: number, color: string, turn: number): Lane {
  const [x0, y0] = edge(from, leave, off);
  const [x1, y1] = edge(to, enter, on);
  const reach = Math.hypot(x1 - x0, y1 - y0);
  const pull = reach * 0.5;
  const [ox, oy] = OUT[leave];
  const [ix, iy] = OUT[enter];
  return {
    d: `M${f(x0)} ${f(y0)} C${f(x0 + ox * pull)} ${f(y0 + oy * pull)} ${f(x1 + ix * pull)} ${f(y1 + iy * pull)} ${f(x1)} ${f(y1)}`,
    len: Math.round(reach * 1.25),
    color,
    turn,
  };
}

const spread = (k: number, n: number, gap: number) => (k - (n - 1) / 2) * gap;

/** A pseudo-random number from an index, so the comets start at different points but render the same each time. */
const jitter = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return f(x - Math.floor(x));
};

function lanes({ across, sources, steps, bin, outlets }: Layout) {
  const [enter, leave]: [Side, Side] = across ? ["l", "r"] : ["t", "b"];
  const kept = [
    ...sources.map((source, i) => lane(source, leave, 0, steps[0]!, enter, spread(i, 6, across ? 6 : 8), CYAN, 0.7 + jitter(i + 40) * 0.4)),
    ...LANES.flatMap((n, j) =>
      Array.from({ length: n }, (_, k) =>
        lane(steps[j]!, leave, spread(k, n, 9), steps[j + 1]!, enter, spread(k, n, 5), LANE_COLOR[j]!, 0.4 + jitter(j * 7 + k + 60) * 0.2),
      ),
    ),
    ...outlets.map((outlet, k) => lane(steps[4]!, leave, spread(k, 3, 8), outlet, enter, 0, GOLD, 0.4)),
  ];
  const dropped = [0, 1].map((k) => lane(steps[1]!, across ? "b" : "r", spread(k, 2, across ? 18 : 12), bin, "t", spread(k, 2, 18), ROSE, 0.55));
  return { kept, dropped };
}

/** A comet on a lane: a bright head leading a fading tail, both racing the lane's length. */
function Comet({ lane: { d, len, color, turn }, i }: { lane: Lane; i: number }) {
  const [tail, tip] = [34, 6];
  const run = (from: number, to: number, stroke: string) => ({ "--from": from, "--to": to, "--turn": turn, "--at": jitter(i), stroke }) as CSSProperties;
  return (
    <>
      <path d={d} className="flow-comet" strokeWidth={2} opacity={0.55} strokeDasharray={`${tail} ${len + 80}`} style={run(tail, -len, color)} />
      <path d={d} className="flow-comet" strokeWidth={2.4} strokeDasharray={`${tip} ${len + 80}`} style={run(tip, tip - len - tail, head(color))} />
    </>
  );
}

const STEP_ICONS: Record<string, string> = {
  采集: "M4 13l2-7h12l2 7v5H4z M4 13h5l1.5 2h3l1.5-2h5",
  筛选: "M4 5h16l-6 7.5V18l-4 2v-7.5z",
  归并: "M6 4v3a5 5 0 0 0 5 5h1 M18 4v3a5 5 0 0 1-5 5h-1 M12 12v8",
  精选: "M12 3.5l2.6 5.3 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z",
  发布: "M4 11.5l16-7-5.5 16-3.2-6.3z M11.3 14.2l3.5-3.5",
};

/** Where a box sits on the screen, as a share of it, so the labels ride the drawing at any width. */
const place = ({ W, H }: Layout, { x, y, w, h }: Box): CSSProperties => ({
  left: `${((x - w / 2) / W) * 100}%`,
  top: `${((y - h / 2) / H) * 100}%`,
  width: `${(w / W) * 100}%`,
  height: `${(h / H) * 100}%`,
});

const CHIP = "absolute flex items-center justify-center whitespace-nowrap rounded-[6px] border text-[13px] font-semibold leading-[18px]";

interface Told {
  stations: Station[];
  outlets: string[];
  words: ChangelogWords;
}

/** One drawing of the pipeline, across or down. */
function Screen({ layout, stations, outlets, words, active, id }: Told & { layout: Layout; active: number | null; id: string }) {
  const { kept, dropped } = lanes(layout);
  const { W, H } = layout;
  // The ground goes on past the drawing, to the edges of the screen.
  const ground = { x: -W, y: -60, width: W * 3, height: H + 120 };
  const halo = (name: string, color: string, x: number, strength: string) => (
    <>
      <radialGradient id={`${id}-${name}`} gradientUnits="userSpaceOnUse" cx={W * x} cy={H / 2} r={Math.max(W, H) * 0.4}>
        <stop offset="0" style={{ stopColor: color, stopOpacity: strength }} />
        <stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} />
      </radialGradient>
      <rect {...ground} fill={`url(#${id}-${name})`} />
    </>
  );
  return (
    <div className="relative" style={{ aspectRatio: `${W} / ${H}` }}>
      <svg viewBox={`0 0 ${W} ${H}`} fill="none" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
        {halo("cool", CYAN, 0.22, "var(--fs-halo-cool)")}
        {halo("warm", GOLD, 0.8, "var(--fs-halo-warm)")}
        <pattern id={`${id}-grid`} width={24} height={24} patternUnits="userSpaceOnUse">
          <path d="M24 0H0V24" style={{ stroke: "var(--fs-grid)" }} />
        </pattern>
        <rect {...ground} fill={`url(#${id}-grid)`} />
        <filter id={`${id}-bloom`} filterUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
          <feGaussianBlur stdDeviation={2.4} result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        {/* The lanes draw themselves once; then comets race along them. */}
        {kept.map((one) => (
          <path key={one.d} d={one.d} pathLength={1} className="draw-in" strokeOpacity={0.32} style={{ stroke: one.color }} />
        ))}
        {dropped.map((one) => (
          <path key={one.d} d={one.d} strokeOpacity={0.45} strokeDasharray="3 4" style={{ stroke: ROSE }} />
        ))}
        <g filter={`url(#${id}-bloom)`} strokeLinecap="round">
          {[...kept, ...dropped].map((one, i) => (
            <Comet key={one.d} lane={one} i={i} />
          ))}
        </g>
      </svg>
      {layout.sources.map((box, i) => (
        <span
          key={words.sources[i]}
          className={`${CHIP} gap-1`}
          style={{ ...place(layout, box), borderColor: "var(--fs-chip-line)", background: "var(--fs-chip)", color: "var(--fs-ink-soft)" }}
        >
          {/* Its signal light. */}
          <span className="loading-dot size-[5px] shrink-0 rounded-full" style={{ background: CYAN, animationDelay: `${i * -170}ms` }} />
          {words.sources[i]}
        </span>
      ))}
      {layout.steps.map((box, i) => stations[i] && <Step key={stations[i].name} name={stations[i].name} i={i} lit={active === i} style={place(layout, box)} />)}
      {/* What 筛选 lets go, and where 发布 sends the rest. */}
      <span className={`${CHIP} gap-1`} style={{ ...place(layout, layout.bin), borderColor: mix(ROSE, 40), background: mix(ROSE, 8), color: ROSE }}>
        <span>✕</span>
        {words.dropped}
      </span>
      {layout.outlets.map(
        (box, k) =>
          outlets[k] && (
            <span
              key={outlets[k]}
              className={CHIP}
              style={{
                ...place(layout, box),
                borderColor: mix(GOLD, 70),
                background: mix(GOLD, 12),
                color: head(GOLD),
                boxShadow: `0 0 14px ${mix(GOLD, 22)}`,
              }}
            >
              <span className="ping-soft absolute inset-0 rounded-[6px] border" style={{ borderColor: GOLD, animationDelay: `${k * 500}ms` }} />
              {outlets[k]}
            </span>
          ),
      )}
    </div>
  );
}

/** A step's card: a wave of light passes through all of them; 筛选 is read by a scan, and round 精选 a border turns. */
function Step({ name, i, lit, style }: { name: string; i: number; lit: boolean; style: CSSProperties }) {
  const color = STEP_COLOR[i]!;
  const card = {
    "--i": i,
    "--edge": mix(color, 40),
    "--edge-hi": head(color),
    "--glow": mix(color, 50),
    background: "var(--fs-card)",
    color: "var(--fs-ink)",
  } as CSSProperties;
  return (
    <div className="absolute" style={style}>
      {i === 3 && (
        <div className="absolute -inset-px overflow-hidden rounded-[11px]">
          <span
            className="flow-spin absolute left-1/2 top-1/2 -ml-[90%] -mt-[90%] aspect-square w-[180%]"
            style={{ background: `conic-gradient(transparent 0 55%, ${VIOLET} 70%, ${GOLD} 82%, ${head(GOLD)} 86%, transparent 94%)` }}
          />
        </div>
      )}
      <div
        className="flow-node relative flex size-full items-center justify-center gap-1.5 overflow-hidden rounded-[10px] border"
        data-lit={lit || undefined}
        style={card}
      >
        {i === 1 && (
          <span
            className="flow-scan-card absolute inset-0"
            style={{ background: `linear-gradient(180deg, transparent 40%, ${mix(CYAN, 33)} 50%, transparent 60%)` }}
          />
        )}
        <svg
          viewBox="0 0 24 24"
          className="relative size-4 shrink-0"
          aria-hidden="true"
          fill="none"
          style={{ stroke: color }}
          strokeWidth={1.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={STEP_ICONS[name] ?? "M7 12a5 5 0 1 0 10 0a5 5 0 1 0-10 0"} />
        </svg>
        <span className="relative whitespace-nowrap text-[15px] font-bold leading-5">{name}</span>
      </div>
    </div>
  );
}

/** The screen with the steps' words under it; a step's words light its card. */
export function Pipeline({ stations, outlets, words }: Told) {
  const id = useId();
  const seen = useSeen<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const screen = { stations, outlets, words, active };
  return (
    <figure className="@container mt-8">
      <h3 className="text-[22px] font-semibold leading-7">{words.pipelineTitle}</h3>
      <p className="mt-2 max-w-[42em] text-[17px] leading-[29px] text-ink-2">{words.pipelineText}</p>
      <div
        ref={seen}
        className="flow-screen relative mt-5 overflow-hidden rounded-[18px] border"
        style={{ background: "var(--fs-bg)", borderColor: "var(--fs-border)", boxShadow: "var(--fs-shadow)" }}
        aria-hidden="true"
      >
        <span
          className="absolute inset-x-8 top-0 h-px"
          style={{ background: `linear-gradient(90deg, transparent, ${mix(CYAN, 55)}, ${mix(VIOLET, 55)}, ${mix(GOLD, 55)}, transparent)` }}
        />
        <div className="mono flex items-center gap-2 px-4 pb-2 pt-3 text-[13px] leading-[18px]" style={{ color: "var(--fs-ink-soft)" }}>
          <span className="loading-dot size-1.5 rounded-full" style={{ background: CYAN }} />
          <span style={{ color: CYAN }}>PIPELINE</span>
          <span>/ {words.pipelineName}</span>
        </div>
        <div className="hidden px-2 pb-3 @min-[660px]:block">
          <Screen layout={WIDE} id={`${id}w`} {...screen} />
        </div>
        <div className="mx-auto max-w-[420px] px-2 pb-3 @min-[660px]:hidden">
          <Screen layout={TALL} id={`${id}t`} {...screen} />
        </div>
        {/* A sheen sweeping the screen now and then. */}
        <span
          className="flow-sweep pointer-events-none absolute inset-y-0 left-0 w-1/4"
          style={{ background: "linear-gradient(90deg, transparent, var(--fs-sheen), transparent)" }}
        />
      </div>
      <ol className="mt-5 grid gap-x-4 gap-y-5 @min-[660px]:grid-cols-5">
        {stations.map((station, i) => (
          <li
            key={station.name}
            className={`border-l-2 pl-3 transition-colors ${active === i ? "border-accent" : "border-line"}`}
            onMouseEnter={() => setActive(i)}
            onMouseLeave={() => setActive(null)}
          >
            <p className="mono flex gap-1.5 text-[13px] leading-[18px] text-ink-3" aria-hidden="true">
              <span className="text-accent">{`0${i + 1}`}</span>
              <span>{CODES[i]}</span>
            </p>
            <h4 className="mt-1 text-[17px] font-semibold leading-[22px]">{station.name}</h4>
            <p className="mt-0.5 text-[13px] font-semibold leading-[18px] text-ink-2">{station.kicker}</p>
            <p className="mt-1.5 text-[15px] leading-[23px] text-ink-2">{station.text}</p>
            {i === stations.length - 1 && outlets.length > 0 && <p className="mt-1.5 text-[13px] font-semibold leading-5 text-accent">{outlets.join(" · ")}</p>}
          </li>
        ))}
      </ol>
    </figure>
  );
}
