// What each saved article is now (TASK-0944), read afresh from the public API in the reader's browser, a hundred at a time:
// when the list opens, every minute while it is seen, and when the reader comes back to it. Only what the API confirms is
// shown; an article whose re-check failed keeps its last reading. What is tracked has its own read (tracking/reads.ts).
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../app/lib/http.ts";
import type { LocalStarredItem } from "../../app/lib/local-state.ts";
import { siteShapes } from "../lib/shapes.ts";
import { batches, sourceName } from "./list.ts";

export type Entry =
  | { state: "ready"; to: string; title: string; englishTitle: string | null; source: string }
  /** The API says it is not public (any longer). */
  | { state: "gone" }
  /** The read failed: nothing is known about it right now. */
  | { state: "unknown" };

export type Reading = {
  /** By id. A reference without an entry is still being read. */
  entries: ReadonlyMap<string, Entry>;
  busy: boolean;
  /** The last round could not check some it had checked before: what the earlier check said is kept. */
  stale: boolean;
  retry: () => void;
};

const GONE: Entry = { state: "gone" };
const UNKNOWN: Entry = { state: "unknown" };
const NOTHING: ReadonlyMap<string, Entry> = new Map();

async function readBatch(ids: readonly string[], signal: AbortSignal): Promise<Array<[string, Entry]>> {
  try {
    const [response, shapes] = await Promise.all([
      apiFetch("/api/site/items/saved", { params: { query: { ids: ids.join(",") } }, cache: "no-store", signal, baseUrl: window.location.origin }),
      siteShapes(),
    ]);
    if (!response.ok) throw new Error("saved content unavailable");
    const body = shapes.SavedItems.parse(await response.json());
    const gone = new Set(body.unavailableIds);
    const items = new Map(body.items.map((item) => [item.id, item]));
    return ids.map((id) => {
      const item = items.get(id);
      if (!item) return [id, gone.has(id) ? GONE : UNKNOWN];
      return [
        id,
        {
          state: "ready",
          to: `/items/${encodeURIComponent(item.id)}`,
          title: item.title,
          englishTitle: item.english?.title ?? null,
          source: sourceName(item.source.name),
        },
      ];
    });
  } catch {
    return ids.map((id) => [id, UNKNOWN]);
  }
}

export function useSavedContent(refs: readonly LocalStarredItem[]): Reading {
  const scope = refs.map(({ id }) => id).join(",");
  const [reading, setReading] = useState<Omit<Reading, "retry">>({ entries: NOTHING, busy: true, stale: false });
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    const controller = new AbortController();
    const ids = scope ? scope.split(",") : [];
    let pending = false;
    const read = async () => {
      if (pending || controller.signal.aborted || document.visibilityState !== "visible") return;
      pending = true;
      const wanted = new Set(ids);
      setReading((previous) => ({ ...previous, entries: new Map([...previous.entries].filter(([id]) => wanted.has(id))), busy: true }));
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
        const found = (await Promise.all(batches(ids).map((batch) => readBatch(batch, signal)))).flat();
        if (controller.signal.aborted) return;
        setReading((previous) => {
          let stale = false;
          const entries = new Map(
            found.map(([id, now]): [string, Entry] => {
              const before = previous.entries.get(id);
              // One whose check failed keeps what the last check said (shown, or not public), and the page says so.
              if (now.state !== "unknown" || !before || before.state === "unknown") return [id, now];
              stale = true;
              return [id, before];
            }),
          );
          return { entries, busy: false, stale };
        });
      } finally {
        pending = false;
      }
    };
    retry.current = () => void read();
    void read();
    const timer = window.setInterval(read, 60_000);
    window.addEventListener("focus", read);
    window.addEventListener("pageshow", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener("pageshow", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [scope]);
  return { ...reading, retry: () => retry.current() };
}
