// With no network the page the reader has stays in front of them (TASK-1071): a line says so, and a way within the site
// is not taken while nothing at its end could be read. What needs no network opens as ever.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useBlocker, useLocation, useMatches, useRevalidator } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { type handle, remembers, useUnanswered } from "../lib/last-read.ts";
import { topLayer } from "../lib/layers.ts";
import { letGo } from "../parts/link.tsx";
import { useStanding } from "../parts/toast.tsx";

function listen(changed: () => void): () => void {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}
const offlineNow = () => !navigator.onLine;
/** How often what could not be read is tried again by itself. */
const AGAIN = 6000;

/** Does `act` now and then while something is `missing`, and the moment the network or the reader is back. */
export function useRetrying(missing: boolean, act: () => void): void {
  const last = useRef(act);
  last.current = act;
  useEffect(() => {
    if (!missing) return;
    const again = () => {
      if (navigator.onLine && document.visibilityState === "visible") last.current();
    };
    const timer = setInterval(again, AGAIN);
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [missing]);
}

/**
 * Reads the page again by itself while `missing`, and when the reader says so: then it is `busy`, and `vain` counts how
 * often that has not helped, because what is still there looks as if nothing had been done.
 */
export function useMending(missing: boolean): { busy: boolean; vain: number; again: () => void } {
  const { state, revalidate } = useRevalidator();
  const [own, setOwn] = useState({ busy: false, vain: 0 });
  // One that is still on its way, however slow, is not called off for the next.
  useRetrying(missing && state === "idle", () => void revalidate());
  const again = () => {
    setOwn(({ vain }) => ({ busy: true, vain }));
    const done = () => setOwn(({ vain }) => ({ busy: false, vain: vain + 1 }));
    revalidate().then(done, done);
  };
  return { ...own, again };
}

/** Whether `error` is a request that never reached the site, as each browser words it; the site itself is not to blame. */
export const unreached = (error: unknown): boolean => error instanceof TypeError && /fetch|network|load failed/i.test(error.message);

export function OfflineNotice(): null {
  const { pathname, key } = useLocation();
  const words = wordsFor(localeOf(pathname));
  const offline = useSyncExternalStore(listen, offlineNow, () => false);
  /** What lay over the page when Back was pressed: it goes, and the page stays. The router allows one blocker, so it is asked here. */
  const layer = useRef<(() => void) | undefined>(undefined);
  const whole = (useMatches().at(-1)?.handle as typeof handle | undefined)?.whole;
  const blocker = useBlocker(({ currentLocation: here, nextLocation: there, historyAction }) => {
    // The page put back as it was (parts/link.tsx) goes nowhere.
    if (here.key === there.key) return false;
    layer.current = historyAction === "POP" ? topLayer() : undefined;
    if (layer.current) return true;
    const asks = here.pathname === there.pathname ? here.search !== there.search && !whole : true;
    return offlineNow() && asks && !remembers(there);
  });
  // How often something was pressed in vain: the line answers each time.
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    letGo();
    if (layer.current) return layer.current();
    setPressed((n) => n + 1);
  }, [blocker]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: with the network back, or another page open, it is not so any more.
  useEffect(() => setPressed(0), [offline, key]);
  const unanswered = useUnanswered();
  const { vain, again } = useMending(unanswered);
  // It is said for as long as it lasts.
  useStanding(
    offline
      ? { text: pressed ? words.offlinePressed : words.offline, alert: true, turn: pressed }
      : unanswered
        ? { text: words.kept, alert: true, turn: vain && vain + 1, action: { label: words.retry, act: again } }
        : null,
  );
  return null;
}
