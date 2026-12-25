// The kinds of change a page can make, each in one way for the whole site (docs/DESIGN.md,
// 动效): something opens in place, something floats up from what was pressed, one thing turns into another where it
// stands, and the mark of what is chosen moves over. The styles are in styles/motion.css. A change of mind half-way goes
// on from where the movement has got to.
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useEntrance } from "../../shared/hydration.ts";
import { EASE, openTo, still, TIME } from "../lib/motion.ts";
import { Icon } from "../shell/icons.tsx";

/**
 * Keeps something on the page until it has finished leaving. Put `ref` and `data-on={on}` on it: the styles say how it
 * looks while that is false. What is there from the first is simply there.
 */
export function usePresence<T extends HTMLElement>(show: boolean, leave: number = TIME.leave): { ref: RefObject<T | null>; mounted: boolean; on: boolean } {
  const ref = useRef<T>(null);
  const [mounted, setMounted] = useState(show);
  const [on, setOn] = useState(show);
  if (show && !mounted) setMounted(true);
  if (!show && on) setOn(false);
  useLayoutEffect(() => {
    if (show) {
      if (ref.current?.dataset.on === "true") return;
      // The look it comes from has to have been in effect once before it changes.
      ref.current?.getBoundingClientRect();
      setOn(true);
      return;
    }
    if (!mounted) return;
    const timer = setTimeout(() => setMounted(false), still() ? 0 : leave);
    return () => clearTimeout(timer);
  }, [show, mounted, leave]);
  return { ref, mounted: show || mounted, on: show && on };
}

/**
 * Opens to the height of what it holds and closes to nothing, under what was pressed. `past` is how much of it had gone
 * by above the screen when it was folded (lib/hold-place.ts): it closes from what the reader still sees of it.
 */
export function Collapse({ open, children, className = "", past }: { open: boolean; children: ReactNode; className?: string; past?: RefObject<number> }) {
  const box = useRef<HTMLDivElement>(null);
  const moving = useRef<Animation[]>([]);
  const was = useRef(open);
  const [kept, setKept] = useState(open);
  if (open && !kept) setKept(true);
  // What it held stays in it until it has closed, also where there is nothing to hold any more.
  const last = useRef(children);
  if (open) last.current = children;
  useLayoutEffect(() => {
    if (was.current === open) return;
    was.current = open;
    const el = box.current!;
    const turning = moving.current.length > 0;
    const gone = (!open && !turning && past?.current) || 0;
    if (past) past.current = 0;
    const from = turning ? el.offsetHeight : open ? 0 : el.offsetHeight - gone;
    const look = turning ? getComputedStyle(el).opacity : open ? 0 : 1;
    for (const running of moving.current) running.cancel();
    moving.current = [];
    const settled = () => {
      for (const running of moving.current) running.cancel();
      moving.current = [];
      if (!open) setKept(false);
    };
    const duration = open ? TIME.move : TIME.leave;
    const room = openTo(el, from, duration, open ? undefined : 0);
    if (!room) return settled();
    // What it holds has to be off the page before it could show again.
    room.effect?.updateTiming({ fill: open ? "none" : "forwards" });
    moving.current = [room, el.animate([{ opacity: look }, { opacity: open ? 1 : 0 }], { duration, easing: "ease", fill: open ? "none" : "forwards" })];
    const held = el.firstElementChild;
    if (gone && held)
      moving.current.push(held.animate([{ transform: `translateY(${-gone}px)` }, { transform: `translateY(${-gone}px)` }], { duration, fill: "forwards" }));
    room.onfinish = () => (open ? settled() : flushSync(settled));
  }, [open, past]);
  if (!open && !kept) return null;
  return (
    <div ref={box} inert={!open} className={`flow-root ${className}`}>
      <div>{last.current}</div>
    </div>
  );
}

/** Two faces of one mark, such as an empty and a filled bookmark: one gives way to the other. */
export function Faces({ on, off, lit, className = "" }: { on?: boolean; off: ReactNode; lit: ReactNode; className?: string }) {
  return (
    <span aria-hidden="true" data-on={on} className={`faces ${className}`}>
      <span>{off}</span>
      <span>{lit}</span>
    </span>
  );
}

/** The bookmark of what is saved or tracked, empty or filled, wherever one stands. */
export function Bookmark({ on, size }: { on: boolean; size: number }) {
  return <Faces on={on} off={<Icon name="bookmark" size={size} />} lit={<Icon name="bookmark" size={size} filled />} />;
}

/** Lets `el` go on from the width it has now, or from `from` when it stands still, to the width of what it holds. */
export function widen(el: HTMLElement, running: RefObject<Animation | null>, from: number) {
  const start = running.current?.playState === "running" ? el.getBoundingClientRect().width : from;
  running.current?.cancel();
  const end = el.getBoundingClientRect().width;
  if (!start || !end || Math.abs(start - end) < 1) return;
  running.current = el.animate([{ width: `${start}px` }, { width: `${end}px` }], { duration: TIME.move, easing: EASE });
}

/**
 * Words or a figure that turn into others where they stand: the old go as the new come, and the room they take
 * follows. `id` tells one from another. A figure `roll`s up or down with its value.
 */
export function Swap({ id, roll = false, className = "", children }: { id: string | number; roll?: boolean; className?: string; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const left = useRef<HTMLSpanElement>(null);
  const room = useRef<Animation>(null);
  const last = useRef<ReactNode>(children);
  const [shown, setShown] = useState<{ id: string | number; old: ReactNode; up: boolean; turn: number; quiet: boolean }>({
    id,
    old: null,
    up: true,
    turn: 0,
    quiet: true,
  });
  if (shown.id !== id) setShown({ id, old: last.current, up: !(id < shown.id), turn: shown.turn + 1, quiet: still() });
  useLayoutEffect(() => {
    if (!shown.turn) return;
    if (box.current && left.current && !still()) widen(box.current, room, left.current.getBoundingClientRect().width);
    const timer = setTimeout(() => setShown((now) => (now.turn === shown.turn ? { ...now, old: null } : now)), still() ? 0 : TIME.move);
    return () => clearTimeout(timer);
  }, [shown.turn]);
  useLayoutEffect(() => {
    last.current = children;
  });
  return (
    <span ref={box} className={`swap ${roll ? (shown.up ? "swap-up" : "swap-down") : ""} ${className}`}>
      {shown.old !== null && (
        <span ref={left} key={`old ${shown.turn}`} aria-hidden="true" className="swap-old">
          {shown.old}
        </span>
      )}
      <span key={shown.turn} className={shown.quiet ? undefined : "swap-new"}>
        {children}
      </span>
    </span>
  );
}

/** A block whose height follows when what it holds becomes something else (`id`), such as grey lines the text they stood for. */
export function Settle({ id, className = "", children }: { id: string | number; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef({ id, height: 0 });
  // What it held is still on the page while the next is drawn: this is its size, whatever has opened in it since.
  if (last.current.id !== id && box.current) last.current.height = box.current.offsetHeight;
  useLayoutEffect(() => {
    if (last.current.id === id) return;
    last.current.id = id;
    const el = box.current!;
    const { height } = last.current;
    if (!height) return;
    // Gone by above the screen, it changes unseen, and what is being read under it stays where it is.
    if (el.getBoundingClientRect().top + height <= 0 && !el.closest<HTMLElement>("[data-side]")?.offsetHeight)
      window.scrollBy({ top: el.offsetHeight - height, behavior: "instant" });
    else openTo(el, height);
  }, [id]);
  return (
    <div ref={box} className={className}>
      <div>{children}</div>
    </div>
  );
}

type Place = { left: number; top: number; width: number; height: number };
/** Where the mark of what is chosen last stood, by the control it belongs to, measured from the control itself. */
const places = new Map<string, Place & { at: number }>();
/** Where `el` belongs in its control, whatever a press or a movement is doing to it just now. */
function placeOf(el: HTMLElement, track: Element | null): Place {
  let left = 0,
    top = 0;
  for (let at: HTMLElement | null = el; at && at !== track; at = at.offsetParent as HTMLElement | null) {
    left += at.offsetLeft;
    top += at.offsetTop;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight };
}
function seenAt(el: HTMLElement, track: Element | null): Place {
  const { left, top, width, height } = el.getBoundingClientRect();
  const from = track?.getBoundingClientRect();
  return { left: left - (from?.left ?? 0), top: top - (from?.top ?? 0), width, height };
}

/**
 * The mark of what is chosen (a thumb, a line, a tint). It stands inside the chosen option, so it is there before any
 * script; when the choice moves, it goes over from where it was. The options stand in a positioned ancestor with
 * `data-glide-track`.
 */
export function Glide({ id, className }: { id: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const entrance = useEntrance();
  useLayoutEffect(() => {
    const el = ref.current!;
    const track = el.closest("[data-glide-track]");
    const was = places.get(id);
    let now: Place | null = null;
    let moving: Animation | null = null;
    // Asked at any other moment, where it stands makes the whole page be laid out there and then; here it has been. On its
    // way it has another size: then it is asked again once it is there.
    const note = () => {
      if (moving?.playState !== "running") now = placeOf(el, track);
    };
    const watch = new ResizeObserver(note);
    watch.observe(el.parentElement!);
    if (track) watch.observe(track);
    // Only a choice just made moves it: a control met again later stands as it is.
    if (entrance && was?.width && performance.now() - was.at < 1000 && !still()) {
      now = placeOf(el, track);
      // Between options of one size it only moves, and keeps moving while the page it leads to is being made.
      const size = ({ width, height }: Place) => (was.width === now?.width && was.height === now.height ? {} : { width: `${width}px`, height: `${height}px` });
      if (now.width)
        moving = el.animate(
          [
            { transform: `translate(${was.left - now.left}px, ${was.top - now.top}px)`, ...size(was) },
            { transform: "none", ...size(now) },
          ],
          { duration: TIME.move, easing: EASE },
        );
      moving?.addEventListener("finish", note);
    }
    return () => {
      watch.disconnect();
      places.set(id, { ...(moving?.playState === "running" ? seenAt(el, track) : (now ?? placeOf(el, track))), at: performance.now() });
    };
  }, [id, entrance]);
  return <span ref={ref} aria-hidden="true" data-thumb="" className={`pointer-events-none absolute ${className}`} />;
}

/** Three dots that pulse in turn, in the current colour. */
export function LoadingDots({ className = "" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`inline-flex items-center gap-1 ${className}`}>
      {[0, 1, 2].map((i) => (
        <span key={i} className="loading-dot inline-block size-[5px] rounded-full bg-current" style={{ animationDelay: `${i * 0.16}s` }} />
      ))}
    </span>
  );
}
