// Reading a picture over time (TASK-1043): press or drag across it, move a mouse over it, or use the arrow keys, and it
// says what was there. One behaviour for the reports by day, the heat and the prices.
import { type ComponentProps, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";

export interface ScrubOptions {
  /** How many places can be read, from left to right. */
  count: number;
  /** The place nearest to a share of the width, 0 at the left edge and 1 at the right. */
  nearest: (x: number) => number;
  /** The place read out before one is pointed at: the latest, or the one chosen. */
  rest: number;
  /** Letting go on a place, or Enter on it, chooses it. */
  onPick?: (index: number) => void;
  /** A slider: an arrow key chooses at once, so leaving with Tab keeps what it came to, and a drag chooses where it lets go. */
  keysPick?: boolean;
}

/** A press that has moved further than this is a drag: it reads along and, but on a slider, chooses nothing. */
const TAP = 8;
/** What a finger was on stays said for a moment after it has let go, because the finger covered it. */
const AFTER_TOUCH = 1500;
/** A finger that comes down to scroll the page is gone again before this, and nothing was read out for it. */
const TOUCH = 70;

/**
 * `at` is the place being read, null while none is; ScrubPlot draws the picture with the rest. A drag goes on being read
 * outside the picture. Moving up or down scrolls the page as anywhere else, and a press that turns into a scroll chooses
 * nothing.
 */
export function useScrub({ count, nearest, rest, onPick, keysPick = false }: ScrubOptions) {
  const [pointed, setAt] = useState<number | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  const last = count - 1;
  const at = pointed === null ? null : Math.min(pointed, last);
  const under = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return nearest((event.clientX - box.left) / box.width);
  };
  const read = (place: number) => {
    clearTimeout(later.current);
    setAt(place);
  };
  const leave = () => {
    clearTimeout(later.current);
    pressed.current = null;
    setAt(null);
  };
  return {
    at,
    count,
    now: at ?? rest,
    on: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        pressed.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
        if (pressed.current) event.currentTarget.setPointerCapture(event.pointerId);
        const place = under(event);
        if (event.pointerType === "mouse") return read(place);
        clearTimeout(later.current);
        later.current = setTimeout(setAt, TOUCH, place);
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const from = pressed.current;
        const upward = from && Math.abs(event.clientY - from.y) >= Math.abs(event.clientX - from.x);
        if (at === null && upward && event.pointerType !== "mouse") return;
        read(under(event));
      },
      onPointerUp: (event: PointerEvent<HTMLElement>) => {
        const from = pressed.current;
        pressed.current = null;
        if (from) read(under(event));
        if (from && (keysPick || Math.hypot(event.clientX - from.x, event.clientY - from.y) < TAP)) onPick?.(under(event));
      },
      onPointerCancel: leave,
      onPointerLeave: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType === "mouse") return leave();
        clearTimeout(later.current);
        later.current = setTimeout(leave, AFTER_TOUCH);
      },
      onBlur: leave,
      // A press made by a screen reader or a script has no pointer behind it.
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (event.detail === 0) onPick?.(at ?? rest);
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") return leave();
        const from = at ?? rest;
        if (onPick && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          return onPick(from);
        }
        const next = { ArrowLeft: from - 1, ArrowRight: at === null && !keysPick ? from : from + 1, Home: 0, End: last }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const place = Math.max(0, Math.min(last, next));
        if (!keysPick) return read(place);
        leave();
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
 * What the place being read says, over the drawing at the share `x` of its width (null while none is read), or `below`
 * its `top`. Shifted back by the same share of its own width: centred in the middle, flush with the edge at either end,
 * so a narrow screen never cuts a reading off. It goes from place to place with the finger, and fades with its last words.
 */
export function ScrubTip({ x, top, below = false, children }: { x: number | null; top: string; below?: boolean; children: ReactNode }) {
  const [last, setLast] = useState<{ x: number; top: string; children: ReactNode; on: boolean; turn: number } | null>(null);
  if (x === null ? last?.on : !last?.on || last.x !== x || last.top !== top)
    setLast(x === null ? { ...last!, on: false } : { x, top, children, on: true, turn: (last?.turn ?? 0) + (last?.on ? 0 : 1) });
  if (!last) return null;
  const at = `${(Math.max(0, Math.min(1, last.x)) * 100).toFixed(2)}%`;
  return (
    <span
      key={last.turn}
      data-on={last.on}
      {...(last.on ? { "data-scrub-tip": "" } : { "aria-hidden": true })}
      className="scrub-tip pointer-events-none absolute z-10 whitespace-nowrap rounded-control bg-ink px-2.5 py-1.5 text-[13px] leading-[18px] text-bg tabular-nums"
      style={{ left: at, translate: `-${at} ${below ? "0" : "-100%"}`, top: last.top }}
    >
      {last.on ? children : last.children}
    </span>
  );
}
