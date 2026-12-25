// What the tracked events, laws and sets of rules are now (TASK-1043, TASK-1071), read afresh from the public API in the
// reader's browser (saved/fresh.ts). A read that fails keeps what the last one said (reader pages, PG-10); what is not
// public any more goes at once.
import { useState } from "react";
import { useEntrance } from "../../app/lib/hydration.ts";
import { noteVisit, type TrackedRef } from "../../app/lib/tracking.ts";
import { noteReading, readTracked, type TrackedThing } from "../../app/lib/tracking-check.ts";
import { takeIn, useFresh } from "../saved/fresh.ts";

export interface TrackedReading {
  /** Each by the id it was saved under. */
  found: ReadonlyMap<string, TrackedThing>;
  gone: ReadonlySet<string>;
  /** Not answered for the last time. */
  missed: ReadonlySet<string>;
  /** Of those, what the page has to speak of: it was never read, or was missed the time before too. */
  failed: ReadonlySet<string>;
  /** Nothing has been answered yet. */
  first: boolean;
}

const NONE: ReadonlySet<string> = new Set();
const UNREAD: TrackedReading = { found: new Map(), gone: NONE, missed: NONE, failed: NONE, first: true };
/** The last reading, kept while the tab lives: coming back to the board finds it as it was, and it is read again at once. */
let last = UNREAD;

/** `on`: the board is what the page shows; nothing is read, and no visit counted, while it is not. */
export function useTrackedReading(refs: readonly TrackedRef[], on: boolean): TrackedReading & { busy: boolean; retry: () => void } {
  const known = useEntrance();
  const [reading, setReading] = useState(() => (known ? last : UNREAD));
  const { busy, again } = useFresh({
    scope: refs.map(({ type, id }) => `${type}:${id}`).join(","),
    on,
    missing: reading.missed.size > 0,
    read: async (signal) => {
      noteVisit();
      return refs.length ? readTracked(refs, signal) : null;
    },
    keep: (now, asked) => {
      const before = last;
      if (now) {
        noteReading(now, { visiting: true });
        // One known not to be public stays so while it cannot be read: it is not brought back as merely unread.
        const missed = new Set([...now.failed].filter((id) => !before.gone.has(id)));
        last = {
          found: new Map([...[...before.found].filter(([id]) => now.failed.has(id)), ...now.found]),
          gone: new Set([...now.gone, ...[...before.gone].filter((id) => now.failed.has(id))]),
          missed,
          failed: new Set([...missed].filter((id) => !before.found.has(id) || before.missed.has(id))),
          first: false,
        };
      } else last = { ...UNREAD, first: false };
      const show = () => setReading(last);
      if (before.first || asked) show();
      else takeIn(show);
    },
  });
  return { ...reading, busy, retry: again };
}
