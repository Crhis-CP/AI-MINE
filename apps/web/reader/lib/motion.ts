// How long things take and how they move, for the few places a script has to say it; the styles say the same in
// styles/motion.css. Everything here stands still when the reader asks the system for less motion.
import { flushSync } from "react-dom";

/** The one curve for anything that moves: off at once, no overshoot, a long soft landing (UIKit's for sheets and bars). */
export const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** In milliseconds: a colour, an icon or a word changing where it is; something leaving; something moving or opening; a sheet coming up. */
export const TIME = { quick: 160, leave: 180, move: 260, sheet: 360 } as const;

/** Whether the reader asks the system for less motion. */
export const lessMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Whether nothing is to move just now: that, or the page is only being put together (lib/early.ts). It is asked at each movement, never once for all. */
export const still = (): boolean => "settling" in document.documentElement.dataset || lessMotion();

/** What has just come, or come back in another form, fades in where it stands. */
export function appear(el: Element | null | undefined, from = 0, duration: number = TIME.quick): void {
  if (el && !still()) el.animate([{ opacity: from }, { opacity: 1 }], { duration, easing: "ease" });
}

let holders = 0;
/** Keeps the page behind from moving while something lies over it; the room of its scroll bar stays (styles/motion.css). */
export function holdPage(): () => void {
  const { dataset } = document.documentElement;
  holders++;
  dataset.held = "";
  return () => {
    if (!--holders) delete dataset.held;
  };
}

const ROOM = "room";
/** The height `el` has at this moment, on its way or at rest. It goes no further: what is measured next is its own height. */
export function heightNow(el: HTMLElement | null | undefined): number {
  const height = el?.offsetHeight ?? 0;
  for (const running of el?.getAnimations() ?? []) if (running.id === ROOM) running.cancel();
  return height;
}

/**
 * Lets `el` go from a height to its own, or `to` another, on the page's curve; what it was still doing gives way. What is
 * below the screen takes no part, however long it is: the reader sees the room open or close, not a page rushing past.
 * Null when there is nothing to see.
 */
export function openTo(el: HTMLElement, from: number, duration: number = TIME.move, to?: number): Animation | null {
  heightNow(el);
  const end = to ?? el.offsetHeight;
  const { top } = el.getBoundingClientRect();
  if (top + Math.max(from, end) <= 0) return null;
  const seen = Math.max(0, window.innerHeight - top);
  const [start, stop] = [Math.min(from, seen), Math.min(end, seen)];
  if (still() || Math.abs(start - stop) < 1) return null;
  const clipped = { overflowY: "clip" };
  return el.animate(
    [
      { ...clipped, height: `${start}px` },
      { ...clipped, height: `${stop}px` },
    ],
    { duration, easing: EASE, id: ROOM },
  );
}

/** Makes `change`, which shows more in `el` or less, and lets the page follow. */
export function grow(el: HTMLElement | null, change: () => void): void {
  const before = heightNow(el);
  flushSync(change);
  if (el && before) openTo(el, before);
}

const GLIDE = "glide";
/** On the screen, or near enough to come onto it. */
const near = ({ top, bottom, height }: DOMRect) => height > 0 && bottom > -200 && top < window.innerHeight + 200;

/**
 * Notes where everything in `area` marked `data-glide="<its key>"` stands. Called once the page has changed, what it
 * returns lets each of them go from there to where it now is; what is new, or comes from far off, comes in where it is,
 * and what is gone fades where it stood. Only what is on the screen moves, and only by `transform` and `opacity`; what
 * is still moving goes on from where it has got to. `area` is what the places are measured in, so it is positioned.
 * `first` is what was pressed: it passes over the others.
 */
export function track(area: Element | null, first?: string): () => void {
  if (!area || still()) return () => {};
  const all = () => new Map([...area.querySelectorAll<HTMLElement>("[data-glide]")].map((el) => [el.dataset.glide!, el]));
  const before = new Map([...all()].map(([key, el]) => [key, { el, at: el.getBoundingClientRect() }]));
  return () => {
    const after = all();
    for (const el of after.values()) for (const running of el.getAnimations()) if (running.id === GLIDE) running.cancel();
    const places = new Map([...after].map(([key, el]) => [key, el.getBoundingClientRect()]));
    const frame = area.getBoundingClientRect();
    for (const [key, el] of after) {
      const now = places.get(key)!;
      const was = before.get(key)?.at;
      if (!near(now) && !(was && near(was))) continue;
      const x = was ? was.left - now.left : 0,
        y = was ? was.top - now.top : 0;
      if (!was?.height || Math.abs(y) > window.innerHeight) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TIME.move, easing: "ease", id: GLIDE });
        continue;
      }
      if (!x && !y) continue;
      const over = key === first ? { position: "relative", zIndex: 1 } : {};
      el.animate(
        [
          { ...over, transform: `translate(${x}px, ${y}px)` },
          { ...over, transform: "none" },
        ],
        { duration: TIME.move, easing: EASE, id: GLIDE },
      );
    }
    for (const [key, { el, at }] of before) {
      // What went too far to be followed fades here as it comes in there.
      const now = places.get(key);
      if ((now && Math.abs(now.top - at.top) <= window.innerHeight) || !near(at) || el.isConnected) continue;
      // React has let go of it: it stands where it was, over nothing, until it has faded.
      const ghost = document.createElement("div");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      ghost.style.cssText = `position:absolute;pointer-events:none;list-style:none;top:${at.top - frame.top}px;left:${at.left - frame.left}px;width:${at.width}px;height:${at.height}px`;
      for (const marked of [el, ...el.querySelectorAll("[data-glide],[data-item-id]")]) {
        marked.removeAttribute("data-glide");
        marked.removeAttribute("data-item-id");
      }
      // Its margins are in the place measured already.
      el.style.margin = "0";
      ghost.append(el);
      area.append(ghost);
      const gone = () => ghost.remove();
      ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: TIME.quick, easing: "ease", fill: "forwards" }).finished.then(gone, gone);
    }
  };
}

/** Makes `change`, and lets what it moves in `area` go to its new place. */
export function glide<T>(area: Element | null, change: () => T, first?: string): T {
  const play = track(area, first);
  const made = flushSync(change);
  play();
  return made;
}
