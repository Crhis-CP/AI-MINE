// What each page last showed, as this tab read it. Going back shows it at once instead of asking the server for what was
// on the screen a moment ago; and when a choice within a page cannot be read, the page keeps what it has. Memory only:
// a reload asks anew, and what was taken down meanwhile is caught by the check every visit makes (shell/ContentGuard.tsx).
import { useLayoutEffect, useSyncExternalStore } from "react";
import { type DataStrategyResult, useLocation, useMatches } from "react-router";

type Results = Record<string, DataStrategyResult>;

/** An answer older than this is read again even on the way back. */
const FRESH = 5 * 60 * 1000;
const PAGES = 20;
const read = new Map<string, { at: number; results: Results }>();
const pageOf = ({ pathname, search }: { pathname: string; search: string }) => pathname + search;

/** The page in front of the reader, and the one the browser's back or forward is just leading to. */
let here: string | null = null;
let recalled: string | null = null;
if (typeof window !== "undefined")
  window.addEventListener("popstate", () => {
    const there = pageOf(window.location);
    recalled = there === here ? null : there;
  });

/** The page whose newest choice did not reach the site, while it goes on showing what it had. */
let unanswered: string | null = null;
const listeners = new Set<() => void>();
function setUnanswered(page: string | null) {
  if (unanswered === page) return;
  unanswered = page;
  for (const tell of listeners) tell();
}
const listen = (tell: () => void) => {
  listeners.add(tell);
  return () => listeners.delete(tell);
};
/** Whether the page shows something older than what its address asks for. */
export function useUnanswered(): boolean {
  const page = pageOf(useLocation());
  return (
    useSyncExternalStore(
      listen,
      () => unanswered,
      () => null,
    ) === page
  );
}

/** Notes what the page shows, whichever way it came; in the frame around every page. */
export function useLastRead(): void {
  const page = pageOf(useLocation());
  const matches = useMatches();
  useLayoutEffect(() => {
    here = page;
    if (unanswered === page) return;
    const results: Results = {};
    for (const { id, loaderData } of matches) if (loaderData !== undefined) results[id] = { type: "data", result: loaderData };
    read.delete(page);
    read.set(page, { at: Date.now(), results });
    if (read.size > PAGES) read.delete(read.keys().next().value!);
  }, [page, matches]);
}

/** Reads the page at `url`, unless the reader is going back to it and had it a moment ago. `lost`: the site was not reached. */
export async function readOrRecall(url: URL, next: () => Promise<Results>, lost: (error: unknown) => boolean): Promise<Results> {
  const page = pageOf(url);
  const last = recalled === page ? read.get(page) : undefined;
  recalled = null;
  if (last && Date.now() - last.at < FRESH) {
    setUnanswered(null);
    return last.results;
  }
  const results = await next();
  // Another choice on the page in front of the reader, or the same one read again: it keeps what it has.
  const kept = here !== null && here.split("?")[0] === url.pathname ? read.get(here) : undefined;
  if (kept && Object.values(results).some(({ type, result }) => type === "error" && lost(result))) {
    setUnanswered(page);
    return kept.results;
  }
  setUnanswered(null);
  return results;
}
