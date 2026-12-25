// Moving through a page. What is near is scrolled to, so the reader sees where it is; what is far is gone to at once and
// only the last stretch is seen, because a page rushing past says nothing. With less motion, all of it is at once.
import { useEffect, useRef, useState } from "react";
import { appear, lessMotion, still, TIME } from "./motion.ts";
import { blocks } from "./way.ts";

const FAR = 1.5;
const LAST = 0.5;

/** Where the page is being taken, until it is there or the reader moves it themselves. */
let bound: number | null = null;
const letGo = () => {
  bound = null;
};
/** Whether the page is moving because it was sent somewhere, not because the reader is reading on. */
export function onTheWay(): boolean {
  if (bound === null) return false;
  if (Math.abs(window.scrollY - bound) < 2) bound = null;
  return true;
}

function glideTo(top: number) {
  const end = Math.max(0, Math.min(top, document.documentElement.scrollHeight - window.innerHeight));
  const room = window.innerHeight;
  const way = end - window.scrollY;
  bound = end;
  for (const hand of ["wheel", "touchmove", "keydown"]) window.addEventListener(hand, letGo, { passive: true, once: true });
  if (still()) return window.scrollTo({ top: end, behavior: "instant" });
  if (Math.abs(way) > FAR * room) {
    window.scrollTo({ top: end - Math.sign(way) * LAST * room, behavior: "instant" });
    // What is there now is not what was there a moment ago.
    for (const block of blocks(document.getElementById("main")!)) appear(block, 0.3, TIME.move);
  }
  window.scrollTo({ top: end, behavior: "smooth" });
}

export const toTop = (): void => glideTo(0);

const margin = (element: Element) => Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
/**
 * Brings `target`, an element or a few words of its text, to the top of the screen, or as `center` says to its middle,
 * where there is something round it to read.
 */
export function goTo(target: Element | Range, { center = false }: { center?: boolean } = {}): void {
  const { top, height } = target.getBoundingClientRect();
  const room = target instanceof Element ? margin(target) : 0;
  glideTo(window.scrollY + top - (center ? Math.max(room, (window.innerHeight - height) / 2) : room));
}

/** Tints for a moment what the reader was led to: a page's end holds several short parts, and any could be meant. */
export function point(element: Element): void {
  if (lessMotion()) return;
  // It fades to the colour the element has itself: a card is not seen through on the way.
  element.animate([{ backgroundColor: "var(--accent-soft)", offset: 0 }], {
    duration: 900,
    easing: "ease",
    delay: 120,
    fill: "backwards",
  });
}

/** Goes to a part of the page by its `id`, keeps it in the address, and adds no step to Back. */
export function goToPart(id: string): void {
  const part = document.getElementById(id);
  if (!part) return;
  goTo(part);
  history.replaceState(history.state, "", `${location.pathname}${location.search}#${encodeURIComponent(id)}`);
}

/** Jumping lands on the section and takes the keyboard along. */
export function jumpTo(id: string): void {
  const part = document.getElementById(id);
  if (!part) return;
  goToPart(id);
  point(part);
  part.focus({ preventScroll: true });
}

/**
 * Which part of the page is being read, and the way to another. At the page's end several short parts stand together;
 * there the one the reader chose is the one that counts.
 */
export function useCurrentPart(ids: string[], watch = true, scope = ""): [string | null, (id: string) => void] {
  const [current, setCurrent] = useState<string | null>(null);
  /** Chosen, until the page has gone there and on from it; what goes by on the way there is not what is being read. */
  const chosen = useRef<{ id: string; there: boolean } | null>(null);
  const key = [scope, ...ids].join("\u0000");
  useEffect(() => {
    chosen.current = null;
    if (!watch) return setCurrent(null);
    const parts = key.split("\u0000").slice(1).filter(Boolean);
    let frame = 0;
    const update = () => {
      frame = 0;
      const end = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      const goal = chosen.current && document.getElementById(chosen.current.id);
      if (goal) {
        const there = end || Math.abs(goal.getBoundingClientRect().top - margin(goal)) < 4;
        if (there) chosen.current!.there = true;
        if (there || !chosen.current!.there) return;
        chosen.current = null;
      }
      let at: string | null = null;
      for (const id of parts) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= margin(element) + 1) at = id;
      }
      if (end) at = parts.at(-1) ?? null;
      setCurrent(at);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const own = () => {
      chosen.current = null;
    };
    update();
    const hands = ["wheel", "touchmove", "keydown", "pointerdown"] as const;
    for (const event of hands) window.addEventListener(event, own, { passive: true });
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resized = new ResizeObserver(schedule);
    resized.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      for (const event of hands) window.removeEventListener(event, own);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resized.disconnect();
    };
  }, [key, watch]);
  const go = (id: string) => {
    if (!document.getElementById(id)) return;
    chosen.current = { id, there: false };
    setCurrent(id);
    goToPart(id);
  };
  return [current, go];
}
