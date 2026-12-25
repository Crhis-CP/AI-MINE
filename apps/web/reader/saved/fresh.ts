// The lists of the tracking page are read again by themselves (TASK-0944, TASK-1043): when one opens, every minute while
// it is seen, when the reader comes back to it, and sooner while something could not be read. What comes of it must not
// take the page from under the reader's hands.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { track } from "../lib/motion.ts";

const EVERY = 60_000;
const SOON = 6000;

/**
 * Reads `scope`, what the list is of, while `on`. `keep` is given each answer, and whether the reader asked for it: with
 * `again`, during which it is `busy`. `missing`: the last one left something out.
 */
export function useFresh<T>({
  scope,
  on = true,
  missing,
  read,
  keep,
}: {
  scope: string;
  on?: boolean;
  missing: boolean;
  read: (signal: AbortSignal) => Promise<T>;
  keep: (found: T, asked: boolean) => void;
}): { busy: boolean; again: () => void } {
  const [busy, setBusy] = useState(false);
  const act = useRef({ read, keep });
  act.current = { read, keep };
  const asked = useRef(false);
  const once = useRef<() => Promise<void>>(async () => {});
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list is read at once.
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    let reading: Promise<void> | null = null;
    const round = async () => {
      const found = await act.current.read(AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (!controller.signal.aborted) act.current.keep(found, asked.current);
    };
    const now = async () => {
      if (controller.signal.aborted || document.visibilityState !== "visible") return;
      reading ??= round().finally(() => {
        reading = null;
      });
      await reading;
    };
    const look = () => void now();
    once.current = now;
    look();
    const back = ["focus", "pageshow", "online"] as const;
    for (const event of back) window.addEventListener(event, look);
    document.addEventListener("visibilitychange", look);
    return () => {
      controller.abort();
      for (const event of back) window.removeEventListener(event, look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [scope, on]);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => void once.current(), missing ? SOON : EVERY);
    return () => clearInterval(timer);
  }, [on, missing]);
  return {
    busy,
    again: () => {
      asked.current = true;
      setBusy(true);
      void once.current().finally(() => {
        asked.current = false;
        setBusy(false);
      });
    },
  };
}

/** Whether `id` has been another since the page was met: what comes in another's place fades in, what was there at once does not. */
export function useTurned(id: string | boolean): boolean {
  const first = useRef(id);
  const turned = useRef(false);
  if (first.current !== id) turned.current = true;
  return turned.current;
}

/** The page both lists are on, within which what they show moves. */
export const savedPage = () => document.querySelector("[data-saved]");

/** What was pressed went with what it took away: the keyboard goes on from the first of what is left. */
export function goOn(): void {
  if (document.activeElement === document.body)
    savedPage()?.querySelector<HTMLElement>(":is([data-saved-list], [data-board], [data-board-empty]) a[href]")?.focus({ preventScroll: true });
}

/** When the reader last had a hand on the page. */
let touched = Number.NEGATIVE_INFINITY;
if (typeof window !== "undefined")
  for (const hand of ["pointerdown", "pointerup", "touchmove", "wheel", "keydown", "scroll"])
    window.addEventListener(
      hand,
      () => {
        touched = performance.now();
      },
      { passive: true, capture: true },
    );
const REST = 1000;
/** Nearer to the top than this, what comes in above is seen to come. */
const TOP = 240;
const keyOf = (row: HTMLElement) => row.dataset.tracked ?? row.dataset.savedRow;

/**
 * Makes a change nobody asked for. It waits until the reader's hands have been still for a moment; then the row at the top
 * of the screen stays where it is, whatever came or went above it, and the others go to their places round it.
 */
export function takeIn(change: () => void): void {
  const wait = touched + REST - performance.now();
  if (wait > 0) return void setTimeout(takeIn, wait, change);
  const page = savedPage();
  const rows = () => [...(page?.querySelectorAll<HTMLElement>("[data-tracked],[data-saved-row]") ?? [])];
  const at = window.scrollY > TOP ? rows().find((row) => row.getBoundingClientRect().bottom > TOP / 2) : undefined;
  const top = at?.getBoundingClientRect().top ?? 0;
  const play = track(page);
  flushSync(change);
  const now = at && rows().find((row) => keyOf(row) === keyOf(at));
  if (now) window.scrollBy({ top: now.getBoundingClientRect().top - top, behavior: "instant" });
  play();
}
