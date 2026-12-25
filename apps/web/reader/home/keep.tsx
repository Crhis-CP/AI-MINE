// Keeping something of the home page to come back to (TASK-1043): an event is tracked, a report that stands alone is saved.
import type { Place } from "../../app/lib/tracking.ts";
import { KeepButton } from "../parts/keep.tsx";
import { useHomeView } from "./view.tsx";

/** For a row of the page: its event where it has one, or else its report. `large` stands beside the page's main button. */
export function KeepRow({ event, report, place, large }: { event: string | null; report: string; place?: Place | undefined; large?: boolean }) {
  const { words } = useHomeView();
  const look = large ? "second" : "text";
  return event ? (
    <KeepButton type="story" id={event} place={place} look={look} label={words.track} short={large ? words.trackShort : undefined} />
  ) : (
    <KeepButton type="item" id={report} look={look} />
  );
}
