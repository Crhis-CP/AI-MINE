// What each saved reference points at now (TASK-0944), read afresh from the public API in the reader's browser:
// news through the saved-items read a hundred at a time, events and regulations one by one, three at a time. The
// rules are the old page's (app/routes/starred.tsx, features/story/StorySaved.tsx, the policy module's PolicySaved):
// only what the API confirms is shown; a re-check keeps what the last one confirmed on screen for two seconds and
// then hides events and regulations until the answer arrives; news whose re-check failed keeps its last reading.
// Read again every minute while the page is seen, and when the reader comes back to it.
import { useEffect, useRef, useState } from "react";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { V3Event } from "@amp/contracts/http/v3";
import { apiFetch } from "../../app/lib/http.ts";
import { batches, type Kind, keyOf, policyName, type Saved, sourceName } from "./list.ts";

export type Entry =
  | { state: "ready"; kind: "item"; to: string; title: string; englishTitle: string | null; source: string }
  /** `merged`: the saved event was merged into another, and the link leads to that one. */
  | { state: "ready"; kind: "story"; to: string; title: string; sources: number; reports: number; merged: boolean }
  | { state: "ready"; kind: "policy"; to: string; title: string; authority: string }
  /** The API says it is not public (any longer). */
  | { state: "gone" }
  /** The read failed: nothing is known about it right now. */
  | { state: "unknown" };

export type Reading = {
  /** By reference key (“item:<id>”). A reference without an entry is still being read. */
  entries: ReadonlyMap<string, Entry>;
  busy: boolean;
  /** The last round could not check some news it had checked before: what the earlier check said is kept. */
  stale: boolean;
  retry: () => void;
};

/** How long a re-check may keep previously confirmed events and regulations on screen (TASK-0619). */
export const RECHECK_GRACE_MS = 2_000;
const GONE: Entry = { state: "gone" };
const UNKNOWN: Entry = { state: "unknown" };
const NOTHING: ReadonlyMap<string, Entry> = new Map();

export function useSavedContent(refs: readonly Saved[]): Reading {
  const scope = refs.map(keyOf).join(",");
  const [reading, setReading] = useState<Omit<Reading, "retry">>({ entries: NOTHING, busy: true, stale: false });
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    const controller = new AbortController();
    const keys = scope ? scope.split(",") : [];
    const idsOf = (kind: Kind) => keys.filter((key) => key.startsWith(`${kind}:`)).map((key) => key.slice(kind.length + 1));
    const get = (path: string, params: { path?: Record<string, string>; query?: Record<string, string> }) =>
      apiFetch(path, { params, cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), baseUrl: window.location.origin });
    let pending = false;
    const read = async () => {
      if (pending || controller.signal.aborted || document.visibilityState !== "visible") return;
      pending = true;
      const wanted = new Set(keys);
      setReading((previous) => ({ ...previous, entries: new Map([...previous.entries].filter(([key]) => wanted.has(key))), busy: true }));
      const grace = setTimeout(() => {
        if (controller.signal.aborted) return;
        setReading((previous) => ({ ...previous, entries: new Map([...previous.entries].filter(([key]) => key.startsWith("item:"))) }));
      }, RECHECK_GRACE_MS);
      const found = new Map<string, Entry>();
      const news = batches(idsOf("item")).map(async (batch) => {
        try {
          const response = await get("/api/site/items/saved", { query: { ids: batch.join(",") } });
          if (!response.ok) throw new Error("saved content unavailable");
          const body = publicSchemas.SavedItems.parse(await response.json());
          const gone = new Set(body.unavailableIds);
          const items = new Map(body.items.map((item) => [item.id, item]));
          for (const id of batch) {
            const item = items.get(id);
            found.set(
              `item:${id}`,
              item
                ? {
                    state: "ready",
                    kind: "item",
                    to: `/items/${encodeURIComponent(item.id)}`,
                    title: item.title,
                    englishTitle: item.english?.title ?? null,
                    source: sourceName(item.source.name),
                  }
                : gone.has(id)
                  ? GONE
                  : UNKNOWN,
            );
          }
        } catch {
          for (const id of batch) found.set(`item:${id}`, UNKNOWN);
        }
      });
      // Events and regulations are confirmed one by one; a merged event answers under its current identity.
      const single: Array<() => Promise<void>> = [
        ...idsOf("story").map((id) => async () => {
          const response = await get("/api/v3/events/{id}", { path: { id } });
          if (response.status === 404 || response.status === 410) return void found.set(`story:${id}`, GONE);
          if (!response.ok) throw new Error("event unavailable");
          const event = V3Event.parse(await response.json());
          found.set(`story:${id}`, {
            state: "ready",
            kind: "story",
            to: `/story/${encodeURIComponent(event.id)}`,
            title: event.title,
            sources: event.independent_source_count,
            reports: event.report_count,
            merged: event.id !== id,
          });
        }),
        ...idsOf("policy").map((id) => async () => {
          const response = await get("/api/site/policies/{id}", { path: { id } });
          if (response.status === 404 || response.status === 410) return void found.set(`policy:${id}`, GONE);
          if (!response.ok) throw new Error("regulation unavailable");
          const policy = publicSchemas.Policy.parse(await response.json());
          found.set(`policy:${id}`, {
            state: "ready",
            kind: "policy",
            to: `/policies/${encodeURIComponent(policy.id)}`,
            title: policyName(policy),
            authority: policy.authority.name,
          });
        }),
      ];
      const order = [...idsOf("story").map((id) => `story:${id}`), ...idsOf("policy").map((id) => `policy:${id}`)];
      let next = 0;
      const worker = async () => {
        while (!controller.signal.aborted && next < single.length) {
          const at = next++;
          try {
            await single[at]!();
          } catch {
            found.set(order[at]!, UNKNOWN);
          }
        }
      };
      try {
        await Promise.all([...news, ...Array.from({ length: Math.min(3, single.length) }, worker)]);
        if (controller.signal.aborted) return;
        setReading((previous) => {
          let stale = false;
          const entries = new Map<string, Entry>();
          for (const key of keys) {
            const now = found.get(key) ?? UNKNOWN;
            const before = previous.entries.get(key);
            // News whose check failed keeps what the last check said (shown, or not public), and the page says so.
            if (now.state === "unknown" && key.startsWith("item:") && before && before.state !== "unknown") {
              stale = true;
              entries.set(key, before);
            } else entries.set(key, now);
          }
          return { entries, busy: false, stale };
        });
      } finally {
        clearTimeout(grace);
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
