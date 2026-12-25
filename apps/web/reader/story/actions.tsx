// What a reader can do with the event (TASK-1043): track it and pass it on; on phones in a bar at the foot of the screen.
import { useEffect, useRef } from "react";
import { type Place, placeIn, seeTracked } from "../../app/lib/tracking.ts";
import { placeOf, progressSince } from "../../app/lib/tracking-progress.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { KeepButton } from "../parts/keep.tsx";
import { ACTION, PhoneActionBar } from "../parts/phone-actions.tsx";
import { type Shared as Passed, ShareButton, ShareMenu } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import type { Story } from "./model.ts";
import { useStoryView } from "./view.tsx";

/** What has changed in the event since the reader looked before; nothing marked when it is all known to them. */
export interface SinceLast {
  /** The step it stood at then, now that others stand above it. */
  leftAt: string | null;
  /** The new steps that stand under that one: they came late, of an earlier day. */
  added: readonly string[];
}
const NOTHING_NEW: SinceLast = { leftAt: null, added: [] };

/** Opening the page of a tracked event is having looked at it as it stands. Returns what was new to the reader when they did. */
export function useReaderPlace({ id, developments }: Pick<Story, "id" | "developments">): SinceLast {
  const [since, setSince] = useEntryState<SinceLast>("since-last", NOTHING_NEW);
  const keep = useRef(setSince);
  keep.current = setSince;
  useEffect(() => {
    const place = placeIn(id);
    if (!place) return;
    const { steps, before } = progressSince({ developments, development_count: developments.length, first_development: null }, place);
    if (steps.length && before) {
      const stood = developments.indexOf(before);
      keep.current({
        leftAt: stood > 0 ? before.fact_id : null,
        added: steps.filter((step) => developments.indexOf(step) > stood).map((step) => step.fact_id),
      });
    }
    seeTracked(id, placeOf(developments));
  }, [id, developments]);
  return since;
}

export interface Shared extends Passed {
  id: string;
  /** Where a reader who begins to track it now stands. */
  place: Place;
}

/** Under the headline on a wide screen. */
export function HeadingActions({ id, place, ...passed }: Shared) {
  const { words } = useStoryView();
  return (
    <div className="mt-6 hidden flex-wrap items-center gap-3 lg:flex">
      <KeepButton type="story" id={id} place={place} label={words.track} />
      <ShareMenu {...passed} />
    </div>
  );
}

/** At the foot of a phone's screen. */
export function PhoneActions({ id, place, ...passed }: Shared) {
  const { words } = useStoryView();
  return (
    <PhoneActionBar label={words.pageTools} className="grid-cols-[1.25fr_1fr] gap-1.5 p-1.5">
      <KeepButton type="story" id={id} place={place} label={words.track} />
      <ShareButton {...passed} className={`${ACTION} text-ink`}>
        {(label) => (
          <>
            <Icon name="share" size={18} />
            {label}
          </>
        )}
      </ShareButton>
    </PhoneActionBar>
  );
}
