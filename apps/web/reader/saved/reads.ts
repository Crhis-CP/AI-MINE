// What each saved article is now (TASK-0944), read afresh from the public API in the reader's browser (fresh.ts), a hundred
// at a time. Only what the API confirms is shown; an article whose re-check failed keeps its last reading, and nothing is
// said of it: its title is no older than a minute ago. What is tracked has its own read (tracking/reads.ts).
import { useState } from "react";
import { useEntrance } from "../../app/lib/hydration.ts";
import { apiFetch } from "../../app/lib/http.ts";
import type { LocalStarredItem } from "../../app/lib/local-state.ts";
import { siteShapes } from "../lib/shapes.ts";
import { takeIn, useFresh } from "./fresh.ts";
import { batches, sourceName } from "./list.ts";

export type Entry =
  | { state: "ready"; to: string; title: string; englishTitle: string | null; source: string }
  /** The API says it is not public (any longer). */
  | { state: "gone" }
  /** The read failed: nothing is known about it right now. */
  | { state: "unknown" };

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

/** What was read last, kept while the tab lives: coming back to the list finds it as it was, and it is read again at once. */
let last = NOTHING;

/** What is known of each, by id; one without an entry is still being read. One whose check failed keeps what the last check said. */
export function useSavedContent(refs: readonly LocalStarredItem[]): { entries: ReadonlyMap<string, Entry>; busy: boolean; retry: () => void } {
  const known = useEntrance();
  const [entries, setEntries] = useState(() => (known ? last : NOTHING));
  const ids = refs.map(({ id }) => id);
  const { busy, again } = useFresh({
    scope: ids.join(","),
    missing: ids.some((id) => entries.get(id)?.state === "unknown"),
    read: async (signal) => (await Promise.all(batches(ids).map((batch) => readBatch(batch, signal)))).flat(),
    keep: (found, asked) => {
      const before = last;
      last = new Map(found.map(([id, now]) => [id, now.state === "unknown" ? (before.get(id) ?? now) : now]));
      const show = () => setEntries(last);
      if (asked || ids.some((id) => !before.has(id))) show();
      else takeIn(show);
    },
  });
  return { entries, busy, retry: again };
}
