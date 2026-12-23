// What the tracked events are now (TASK-1043), read afresh from the public API in the reader's browser: when the page
// opens, every minute while it is seen, and when the reader comes back to it. A read that fails keeps what the last one
// said and says so (reader pages, PG-10); what is not public any more goes at once.
import { useEffect, useRef, useState } from "react";
import type { LocalStarredItem } from "../../app/lib/local-state.ts";
import { noteVisit } from "../../app/lib/tracking.ts";
import { noteReading, readStories, type TrackedStory } from "../../app/lib/tracking-check.ts";

export interface TrackedReading {
  /** Each event by the id it was saved under. */
  stories: ReadonlyMap<string, TrackedStory>;
  gone: ReadonlySet<string>;
  /** Not readable just now; one that was read before is still among `stories`. */
  failed: ReadonlySet<string>;
  /** Nothing has been answered yet. */
  first: boolean;
}

const UNREAD: TrackedReading = { stories: new Map(), gone: new Set(), failed: new Set(), first: true };
/** The last reading, kept while the tab lives: coming back to the board finds it as it was, and it is read again at once. */
let last = UNREAD;

/** `on`: the board is what the page shows; nothing is read, and no visit counted, while it is not. */
export function useTrackedReading(refs: readonly LocalStarredItem[], on: boolean): TrackedReading & { retry: () => void } {
  const scope = refs.map((ref) => ref.id).join(",");
  const [reading, setReading] = useState(UNREAD);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    if (!on) return;
    const ids = scope ? scope.split(",") : [];
    const controller = new AbortController();
    let pending = false;
    const keep = (next: TrackedReading) => {
      last = next;
      setReading(next);
    };
    if (!last.first) setReading(last);
    const read = async () => {
      if (pending || controller.signal.aborted || document.visibilityState !== "visible") return;
      noteVisit();
      if (!ids.length) return keep({ ...UNREAD, first: false });
      pending = true;
      try {
        const now = await readStories(ids, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
        if (controller.signal.aborted) return;
        noteReading(now, { visiting: true });
        // One known not to be public stays so while it cannot be read: it is not brought back as merely unread.
        const stillGone = [...last.gone].filter((id) => now.failed.has(id));
        keep({
          stories: new Map([...[...last.stories].filter(([id]) => now.failed.has(id)), ...now.stories]),
          gone: new Set([...now.gone, ...stillGone]),
          failed: new Set([...now.failed].filter((id) => !last.gone.has(id))),
          first: false,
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
  }, [scope, on]);
  return { ...reading, retry: () => retry.current() };
}
