// The picture between the four figures on the About page (TASK-0943), drawn with beads in the same language as the
// 24-hour chart: one bead is one piece of news. Rows of grey beads come in; rows that report the same thing join
// into one; most beads stop at the pick; a few turn gold and run on to the daily. Every bead moves at one pace, so
// beads that join arrive together. It is a picture of how the site works, not a count: the figures are above it.
// SVG paths with round dashes, moved by two CSS animations (styles/motion.css); nothing runs in script.
import type { CSSProperties } from "react";

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface FlowShape {
  id: string;
  vertical?: boolean;
  /** The length along the flow and the width across it, in drawing units. */
  len: number;
  across: number;
  /** For each incoming row, which joined row it becomes. */
  join: readonly number[];
  /** Which rows carry a gold bead, and how many beads along it starts. */
  picks: ReadonlyArray<readonly [lane: number, at: number]>;
  pitch?: number;
  size?: number;
  gap?: number;
  speed?: number;
  every?: number;
}

export function Flow({
  id,
  vertical = false,
  len,
  across,
  join,
  picks,
  pitch = 16,
  size = 9,
  gap = 18,
  speed = 30,
  every = 15,
  className = "",
}: FlowShape & { className?: string }) {
  const mid = across / 2,
    rows = join.length,
    joined = Math.max(...join) + 1;
  const at = { j0: 0.16 * len, j1: 0.26 * len, j2: 0.35 * len, p0: 0.47 * len, p1: 0.58 * len };
  // Two rows that join move the same distance towards each other, so their paths are equally long and their beads
  // meet exactly; only then do the joined rows close up to an even spacing.
  const meet = join.map((target) => {
    const members = join.flatMap((value, index) => (value === target ? [index] : []));
    return members.reduce((sum, index) => sum + index, 0) / members.length;
  });
  const yOf = (lane: number, x: number, pick: boolean) => {
    const start = mid + (lane - (rows - 1) / 2) * pitch,
      together = mid + (meet[lane]! - (rows - 1) / 2) * pitch,
      spaced = mid + (join[lane]! - (joined - 1) / 2) * pitch;
    const afterJoin = start + (together - start) * smooth(at.j0, at.j1, x) + (spaced - together) * smooth(at.j1, at.j2, x);
    return pick ? afterJoin + (mid - afterJoin) * smooth(at.p0, at.p1, x) : afterJoin;
  };
  const point = (x: number, y: number) => (vertical ? `${y.toFixed(1)} ${x.toFixed(1)}` : `${x.toFixed(1)} ${y.toFixed(1)}`);
  const path = (lane: number, pick: boolean, to: number) => {
    let d = "";
    for (let x = 0; x <= to + 0.01; x += 8) d += `${d ? "L" : "M"}${point(x, yOf(lane, x, pick))}`;
    return d;
  };
  const gradient = (name: string, color: string, stops: Array<[number, number]>) => (
    <linearGradient id={`${id}${name}`} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={vertical ? 0 : len} y2={vertical ? len : 0}>
      {stops.map(([offset, opacity]) => (
        <stop key={offset} offset={(offset / len).toFixed(4)} stopColor={color} stopOpacity={opacity} />
      ))}
    </linearGradient>
  );
  const period = every * gap;
  const [width, height] = vertical ? [across, len] : [len, across];
  const moving = (from: number, distance: number): CSSProperties =>
    ({ "--flow-from": `${from}px`, "--flow-to": `${from - distance}px`, animationDuration: `${(distance / speed).toFixed(3)}s` }) as CSSProperties;
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} fill="none" strokeLinecap="round" className={className} data-flow={id}>
      <defs>
        {gradient("g", "var(--bead)", [
          [0, 0],
          [0.05 * len, 1],
          [at.p0, 1],
          [at.p0 + 0.07 * len, 0],
        ])}
        {gradient("o", "var(--gold)", [
          [at.p0 - 0.02 * len, 0],
          [at.p0 + 0.04 * len, 1],
          [0.965 * len, 1],
          [len, 0],
        ])}
        {gradient("h", "var(--gold)", [
          [at.p0, 0],
          [at.p0 + 0.06 * len, 0.2],
          [0.95 * len, 0.2],
          [0.985 * len, 0],
        ])}
        {gradient("t", "var(--gold)", [
          [at.p0 + 0.02 * len, 0],
          [at.p1, 0.35],
          [len, 0.35],
        ])}
      </defs>
      <path d={`M${point(at.p0 + 0.02 * len, mid)}L${point(len, mid)}`} stroke={`url(#${id}t)`} strokeWidth={1.5} />
      {join.map((_, lane) => (
        <path
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are fixed and never reorder.
          key={lane}
          d={path(lane, false, at.p1)}
          stroke={`url(#${id}g)`}
          strokeWidth={size}
          strokeDasharray={`0 ${gap}`}
          className="flow-beads"
          style={moving(0, gap)}
        />
      ))}
      {picks.map(([lane, start]) => {
        const d = path(lane, true, len);
        const dash = { strokeDasharray: `0 ${period}`, strokeDashoffset: -start * gap, className: "flow-beads", style: moving(-start * gap, period) };
        return (
          <g key={`${lane}:${start}`}>
            <path d={d} stroke={`url(#${id}h)`} strokeWidth={size + 9} {...dash} />
            <path d={d} stroke={`url(#${id}o)`} strokeWidth={size + 2} {...dash} />
          </g>
        );
      })}
    </svg>
  );
}
