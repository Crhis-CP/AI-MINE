// The picture between the four figures on the About page (TASK-0943), drawn with beads in the same language as the
// 24-hour chart: one bead is one piece of news. Rows of grey beads come in; rows that report the same thing join
// into one; most beads stop at the pick; a few turn gold and run on to the daily. Every bead moves at one pace, so
// beads that join arrive together. It is a picture of how the site works, not a count: the figures are above it.
// It runs for ever, so it may cost the page nothing: only whole layers move, by `transform` (styles/motion.css), and
// nothing is drawn again. A grey bead goes as far as the next one and begins again there, so all that take the same step
// are one layer; the few gold ones go the whole way by themselves.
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

/** A length in drawing units. The flow is as wide as its place, or as tall as it was drawn. */
const u = (units: number) => `calc(${units.toFixed(2)} * var(--u))`;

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
  const at = { j0: 0.16 * len, j1: 0.26 * len, j2: 0.35 * len, p0: 0.47 * len };
  // Two rows that join move the same distance towards each other, so their paths are equally long and their beads
  // meet exactly; only then do the joined rows close up to an even spacing.
  const meet = join.map((target) => {
    const members = join.flatMap((value, index) => (value === target ? [index] : []));
    return members.reduce((sum, index) => sum + index, 0) / members.length;
  });
  const spaced = (lane: number) => mid + (join[lane]! - (joined - 1) / 2) * pitch;
  const yOf = (lane: number, x: number) => {
    const start = mid + (lane - (rows - 1) / 2) * pitch,
      together = mid + (meet[lane]! - (rows - 1) / 2) * pitch;
    return start + (together - start) * smooth(at.j0, at.j1, x) + (spaced(lane) - together) * smooth(at.j1, at.j2, x);
  };
  /** `x` along the flow and `y` across it, as the screen has them. */
  const turned = <T,>(x: T, y: T): [T, T] => (vertical ? [y, x] : [x, y]);
  const move = (x: number, y: number) => `translate(${turned(u(x), u(y)).join(", ")})`;

  const steps = new Map<string, Map<string, [x: number, y: number]>>();
  for (const lane of join.keys())
    for (let x = 0; x <= at.p0 + 0.07 * len; x += gap) {
      const y = yOf(lane, x);
      const step = (yOf(lane, x + gap) - y).toFixed(1);
      const beads = steps.get(step) ?? new Map();
      // Where rows have joined, their beads are one.
      steps.set(step, beads.set(`${x} ${y.toFixed(1)}`, [x, y]));
    }
  const grey = [...steps].map(([step, beads]) => {
    const [xs, ys] = [[...beads.values()].map(([x]) => x), [...beads.values()].map(([, y]) => y)];
    const [left, top] = [Math.min(...xs) - size / 2, Math.min(...ys) - size / 2];
    const [width, height] = turned(Math.max(...xs) + size / 2 - left, Math.max(...ys) + size / 2 - top);
    const [x, y] = turned(left, top);
    return {
      step,
      box: `0 0 ${width.toFixed(1)} ${height.toFixed(1)}`,
      style: {
        left: u(x),
        top: u(y),
        width: u(width),
        height: u(height),
        "--flow-to": move(gap, Number(step)),
        animationDuration: `${gap / speed}s`,
      } as CSSProperties,
      dots: [...beads.values()]
        .map(
          ([bx, by]) =>
            `M${turned(bx - left, by - top)
              .map((n) => n.toFixed(1))
              .join(" ")}h.01`,
        )
        .join(""),
    };
  });

  // Gold from a little before the pick, one every `period`; by the time a bead starts over it is out of sight.
  const period = every * gap;
  const from = at.p0 - 0.02 * len;
  const turns = Math.ceil((len - from) / period);
  const round = turns * period;
  const gold = picks.flatMap(([lane, start]) =>
    Array.from({ length: turns }, (_, turn) => {
      const along = ((((start * gap - from) % period) + period) % period) + turn * period;
      const [left, top] = turned(u(0), u(mid));
      return {
        key: `${lane}:${turn}`,
        seen: from + along > at.p0 && from + along < len,
        row: move(0, spaced(lane) - mid),
        style: {
          left,
          top,
          transform: move(from + along, 0),
          "--flow-from": move(from, 0),
          "--flow-to": move(from + round, 0),
          animationDuration: `${round / speed}s`,
          animationDelay: `${(-along / speed).toFixed(3)}s`,
        } as CSSProperties,
      };
    }),
  );
  const halo = size + 9;

  const side = vertical ? "to bottom" : "to right";
  return (
    <div
      aria-hidden="true"
      data-flow={id}
      className={`@container ${className}`}
      style={vertical ? { height: len, width: across } : { aspectRatio: `${len} / ${across}` }}
    >
      <div className="relative size-full overflow-clip" style={{ "--u": vertical ? "1px" : `calc(100cqw / ${len})` } as CSSProperties}>
        <span
          className="absolute opacity-35"
          style={{
            background: `linear-gradient(${side}, transparent, var(--gold) 23%)`,
            ...(vertical
              ? { left: u(mid - 0.75), top: u(at.p0 + 0.02 * len), width: u(1.5), bottom: 0 }
              : { top: u(mid - 0.75), left: u(at.p0 + 0.02 * len), height: u(1.5), right: 0 }),
          }}
        />
        <div className="absolute inset-0" style={{ maskImage: `linear-gradient(${side}, transparent, #000 5%, #000 47%, transparent 54%)` }}>
          {grey.map(({ step, box, style, dots }) => (
            <svg key={step} aria-hidden="true" viewBox={box} fill="none" className="flow-beads absolute overflow-visible" style={style}>
              <path d={dots} stroke="var(--bead)" strokeWidth={size} strokeLinecap="round" />
            </svg>
          ))}
        </div>
        {gold.map(({ key, seen, row, style }) => (
          <span key={key} className="flow-beads absolute" style={style}>
            <svg
              aria-hidden="true"
              viewBox={`${-halo / 2} ${-halo / 2} ${halo} ${halo}`}
              fill="var(--gold)"
              className={`flow-joins absolute overflow-visible ${seen ? "" : "opacity-0"}`}
              style={
                {
                  left: u(-halo / 2),
                  top: u(-halo / 2),
                  width: u(halo),
                  height: u(halo),
                  "--flow-row": row,
                  animationDuration: "inherit",
                  animationDelay: "inherit",
                } as CSSProperties
              }
            >
              <circle r={halo / 2} opacity={0.2} />
              <circle r={(size + 2) / 2} />
            </svg>
          </span>
        ))}
      </div>
    </div>
  );
}
