// The number beside 追踪, on every page.
import { useEffect, useSyncExternalStore } from "react";
import { getTracking, subscribe, trackedRefs } from "./tracking.ts";

/** How often they are asked about from the other pages. */
const CHECK_EVERY_MS = 10 * 60_000;

let asking = false;

function checkWhenDue() {
  if (asking || document.visibilityState !== "visible" || !trackedRefs().length) return;
  const last = getTracking().check?.at;
  if (last && Math.abs(Date.now() - Date.parse(last)) < CHECK_EVERY_MS) return;
  asking = true;
  // Loaded only where something is tracked: no other reader downloads it.
  import("./tracking-check.ts")
    .then((module) => module.checkTracked())
    .catch(() => {})
    .finally(() => {
      asking = false;
    });
}

const changedCount = () => {
  const changed = getTracking().check?.changed;
  if (!changed?.length) return 0;
  const saved = new Set(trackedRefs().map((ref) => ref.id));
  return changed.filter((id) => saved.has(id)).length;
};

/**
 * How many of those tracked have moved since the reader last looked at them. Asks for it once the page has settled, at most
 * every ten minutes across the site, and never when nothing is tracked.
 */
export function useTrackedChanges(): number {
  useEffect(() => {
    const first = setTimeout(checkWhenDue, 1_500);
    const timer = setInterval(checkWhenDue, 60_000);
    document.addEventListener("visibilitychange", checkWhenDue);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", checkWhenDue);
    };
  }, []);
  return useSyncExternalStore(subscribe, changedCount, () => 0);
}
