// A long report, or a document of many copies, comes in parts. The server draws the first; the browser reads on by
// itself to the end, and nothing moves under the reader's eyes meanwhile.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useRevalidator } from "react-router";
import { apiFetch } from "../../shared/http.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { siteShapes } from "../lib/shapes.ts";
import { useRetrying } from "../shell/Offline.tsx";

/** How many come in one part. */
export const PART = 50;

/** What a page needs for the parts it reads by itself, loaded with the first of them. */
interface Tools {
  shapes: Awaited<ReturnType<typeof siteShapes>>;
  view: typeof import("./view.ts");
}

/** Makes `change` in `box` and leaves what the reader sees of it where it was: the first that is still there afterwards. */
function inPlace(box: Element, change: () => void) {
  const seen = [...box.querySelectorAll("[data-stays]"), box.nextElementSibling].flatMap((each) => {
    const place = each?.getBoundingClientRect();
    return each && place && place.bottom > 0 ? [{ each, top: place.top }] : [];
  });
  flushSync(change);
  const left = seen.find(({ each }) => each.isConnected);
  const by = left ? left.each.getBoundingClientRect().top - left.top : 0;
  if (by) window.scrollBy({ top: by, behavior: "instant" });
}

/**
 * `first` and all that follows it, asked for at `path`; `failed` while a part is missing, which is then tried again.
 * Put `box` round what is drawn of it, and `data-stays` on what stands in it one after another. An answer about
 * something else than the page has means that it has moved on: the page is then read afresh, and what was read before
 * stands while as much of the new is being read. Where that fails it goes at once, for something in it may have been
 * taken down.
 */
export function useWhole<T extends { version: string; next: string | null }>(
  path: string,
  first: T,
  read: (answer: unknown, tools: Tools) => T,
  join: (here: T, added: T, view: Tools["view"]) => T,
) {
  const [here, setHere] = useEntryState(`${path}|${first.version}`, { path, whole: first, parts: 1 });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { revalidate } = useRevalidator();
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(here);
  const behind = !failed && last.current.path === path && here.whole.next !== null && here.parts < last.current.parts;
  useLayoutEffect(() => {
    if (!behind) last.current = here;
  });
  const { next, version } = here.whole;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one part is asked for once, and again with each attempt.
  useEffect(() => {
    if (next === null) return;
    const leaving = new AbortController();
    const ask = async () => {
      const [response, shapes, view] = await Promise.all([
        apiFetch(path, {
          params: { query: { cursor: next } },
          cache: "no-cache",
          signal: AbortSignal.any([leaving.signal, AbortSignal.timeout(15_000)]),
          baseUrl: window.location.origin,
        }),
        siteShapes(),
        import("./view.ts"),
      ]);
      const gone = response.status === 404 || response.status === 409 || response.status === 410;
      const part = response.ok ? read(await response.json(), { shapes, view }) : null;
      if (leaving.signal.aborted) return;
      if (gone || (part && part.version !== version)) void revalidate();
      if (part?.version !== version) throw new Error("unread");
      setFailed(false);
      inPlace(box.current!, () => setHere({ path, whole: join(here.whole, part, view), parts: here.parts + 1 }));
    };
    ask().catch(() => {
      if (!leaving.signal.aborted) inPlace(box.current!, () => setFailed(true));
    });
    return () => leaving.abort();
  }, [path, next, version, attempt]);
  useRetrying(failed, () => setAttempt((n) => n + 1));
  return { whole: behind ? last.current.whole : here.whole, failed, box };
}
