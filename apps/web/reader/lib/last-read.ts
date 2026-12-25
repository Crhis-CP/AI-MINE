// What each page last showed, as this tab read it. Going back shows it at once instead of asking the server for what was
// on the screen a moment ago; and when a choice within a page cannot be read, the page keeps what it has. Memory only:
// a reload asks anew, and once something is taken down nothing read before that comes back (shell/ContentGuard.tsx).
import { useLayoutEffect, useSyncExternalStore } from "react";
import { type DataStrategyResult, type ShouldRevalidateFunctionArgs, useLocation, useMatches } from "react-router";

type Results = Record<string, DataStrategyResult>;

/** An answer older than this is read again even on the way back, where there is a network to read it over. */
const FRESH = 5 * 60 * 1000;
const PAGES = 20;
type To = { pathname: string; search: string };
const read = new Map<string, { at: number; results: Results }>();
const pageOf = ({ pathname, search }: To) => pathname + search;
/** When this tab last heard of something taken down. */
let takenDown = 0;
/** Whether what was read `at` that moment may be shown again without asking. */
export const isFresh = (at: number): boolean => at > takenDown && Date.now() - at < FRESH;
const recall = (page: string) => {
  const last = read.get(page);
  return last && last.at > takenDown ? last : undefined;
};
/** Whether a page can be shown with no network. */
export const remembers = (to: To): boolean => !!recall(pageOf(to));

/** For a page that has all it shows, whatever is chosen on it: a choice asks the site nothing. Its route exports both. */
export const handle = { whole: true };
export const shouldRevalidate = ({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs): boolean =>
  currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search ? false : defaultShouldRevalidate;

/** The page in front of the reader with what it shows, and the one the browser's back or forward is just leading to. */
let here: { page: string; results: Results } | null = null;
let recalled: string | null = null;
if (typeof window !== "undefined")
  window.addEventListener("popstate", ({ isTrusted }) => {
    const there = pageOf(window.location);
    // Back to where the reader is already: a way that was not taken, or the page itself standing still (parts/link.tsx).
    recalled = there === here?.page && isTrusted ? null : there;
  });

/** Something was taken down. `fromHere`: the page in front held it, and does not keep what it shows if it cannot be read again. */
export function forget(fromHere: boolean): void {
  takenDown = Date.now();
  if (fromHere) here = null;
}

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
    const results: Results = {};
    for (const { id, loaderData } of matches) if (loaderData !== undefined) results[id] = { type: "data", result: loaderData };
    // A page that could not be opened (its own error stands there) has nothing to keep.
    const opened = matches.at(-1)?.loaderData !== undefined;
    here = opened ? { page, results } : null;
    if (!opened || unanswered === page) return;
    read.delete(page);
    read.set(page, { at: Date.now(), results });
    if (read.size > PAGES) read.delete(read.keys().next().value!);
  }, [page, matches]);
}

/** Reads the page at `url`, unless the reader is going back to it and had it a moment ago. `lost`: the site was not reached. */
export async function readOrRecall(url: URL, next: () => Promise<Results>, lost: (error: unknown) => boolean): Promise<Results> {
  const page = pageOf(url);
  const last = recalled === page || !navigator.onLine ? recall(page) : undefined;
  recalled = null;
  if (last && (isFresh(last.at) || !navigator.onLine)) {
    // An old one is read again as soon as that is possible.
    setUnanswered(isFresh(last.at) ? null : page);
    return last.results;
  }
  const results = await next();
  // Another choice on the page in front of the reader, or the same one read again: it keeps what it has, however often.
  if (here?.page.split("?")[0] === url.pathname && Object.values(results).some(({ type, result }) => type === "error" && lost(result))) {
    setUnanswered(page);
    return here.results;
  }
  setUnanswered(null);
  return results;
}
