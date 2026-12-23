// Reading a picture over time (TASK-1043): press or drag across it, move a mouse over it, or use the arrow keys, and it
// says what was there. One behaviour for the reports by day, the heat and the prices.
import { type ComponentProps, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";

export interface ScrubOptions {
  /** How many places can be read, from left to right. */
  count: number;
  /** The place nearest to a share of the width, 0 at the left edge and 1 at the right. */
  nearest: (x: number) => number;
  /** The place read out before one is pointed at: the latest, or the one chosen. */
  rest: number;
  /** Letting go on a place, or Enter on it, chooses it. */
  onPick?: (index: number) => void;
  /** An arrow key chooses at once, as on any slider: leaving with Tab keeps what it came to. */
  keysPick?: boolean;
}

/**
 * `at` is the place being read, null while none is; ScrubPlot draws the picture with the rest. Moving up or down scrolls
 * the page as anywhere else, and a press that turns into a scroll chooses nothing.
 */
export function useScrub({ count, nearest, rest, onPick, keysPick = false }: ScrubOptions) {
  const [pointed, setAt] = useState<number | null>(null);
  const pressed = useRef(false);
  const last = count - 1;
  const at = pointed === null ? null : Math.min(pointed, last);
  const under = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return nearest((event.clientX - box.left) / box.width);
  };
  const leave = () => {
    pressed.current = false;
    setAt(null);
  };
  return {
    at,
    count,
    now: at ?? rest,
    on: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        pressed.current = event.button === 0;
        setAt(under(event));
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => setAt(under(event)),
      onPointerUp: (event: PointerEvent<HTMLElement>) => {
        if (pressed.current) onPick?.(under(event));
        pressed.current = false;
      },
      onPointerCancel: leave,
      onPointerLeave: leave,
      onBlur: leave,
      // A press made by a screen reader or a script has no pointer behind it.
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (event.detail === 0) onPick?.(at ?? rest);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") return setAt(null);
        const from = at ?? rest;
        if (onPick && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          return onPick(from);
        }
        const next = { ArrowLeft: from - 1, ArrowRight: at === null && !keysPick ? from : from + 1, Home: 0, End: last }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const place = Math.max(0, Math.min(last, next));
        if (!keysPick) return setAt(place);
        setAt(null);
        onPick?.(place);
      },
    },
  };
}

/** The picture as one control: `label` says what it shows, `said` what stands at the place being read. */
export function ScrubPlot({
  scrub,
  label,
  said,
  children,
  ...box
}: { scrub: ReturnType<typeof useScrub>; label: string; said: string } & Pick<ComponentProps<"div">, "className" | "children">) {
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={scrub.count}
      aria-valuenow={scrub.now + 1}
      aria-valuetext={said}
      data-scrub-plot=""
      {...scrub.on}
      {...box}
    >
      {children}
    </div>
  );
}

/** The place in `xs`, shares of the width from left to right, nearest to one. */
export function nearestIn(xs: readonly number[]) {
  return (x: number) => xs.reduce((best, place, i) => (Math.abs(place - x) < Math.abs(xs[best]! - x) ? i : best), 0);
}

/**
 * What the place being read says, over the drawing at the share `x` of its width, or `below` its `top`. Shifted back by
 * the same share of its own width: centred in the middle, flush with the edge at either end, so a narrow screen never
 * cuts a reading off.
 */
export function ScrubTip({ x, top, below = false, children }: { x: number; top: string; below?: boolean; children: ReactNode }) {
  const at = `${(Math.max(0, Math.min(1, x)) * 100).toFixed(2)}%`;
  return (
    <span
      data-scrub-tip=""
      className="pointer-events-none absolute z-10 whitespace-nowrap rounded-control bg-ink px-2.5 py-1.5 text-[13px] leading-[18px] text-bg tabular-nums"
      style={{ left: at, translate: `-${at} ${below ? "0" : "-100%"}`, top }}
    >
      {children}
    </span>
  );
}
