// What the tracking board works out before it draws (TASK-1043): each tracked event with what it has done since the reader
// last looked, the column it stands in, and what the page's headline can truthfully say. Plain functions over the public
// answer (app/lib/tracking-check.ts) and the places this browser keeps (app/lib/tracking.ts).
import type { LocalStarredItem } from "../../app/lib/local-state.ts";
import { latestMark, type Mark } from "../../app/lib/tracking.ts";
import type { TrackedStory } from "../../app/lib/tracking-check.ts";
import { type Progress, progressSince } from "../../app/lib/tracking-progress.ts";
import { type Soon, type Upcoming, upcoming } from "../lib/dates.ts";

/** The columns in the order they are read: what has moved, what is due, what is still open, what is done with. */
export const LANES = ["changed", "soon", "waiting", "done"] as const;
export type Lane = (typeof LANES)[number];

/** A stated day this near is due. */
export const DUE_DAYS = 30;

export interface Tracked {
  story: TrackedStory;
  /** The saved references that are this event now; more than one when saved events were merged. */
  refs: LocalStarredItem[];
  progress: Progress<TrackedStory["developments"][number]>;
  /** When the reader said they were done with it. */
  doneAt: string | null;
  /** The next stated day within thirty days, to count down to. */
  due: Soon | null;
  /** What is stated to come next, dated or not, and the days left to it where it is. */
  next: Upcoming | null;
  lane: Lane;
}

function laneOf({ progress, doneAt, due }: Pick<Tracked, "progress" | "doneAt" | "due">): Lane {
  if (progress.steps.length) return "changed";
  if (doneAt) return "done";
  return due ? "soon" : "waiting";
}

/** The tracked events that could be read, each once, in the order they were saved. */
export function trackedStories(
  refs: readonly LocalStarredItem[],
  stories: ReadonlyMap<string, TrackedStory>,
  marks: Record<string, Mark>,
  today: string,
): Tracked[] {
  const byStory = new Map<string, LocalStarredItem[]>();
  for (const ref of refs) {
    const story = stories.get(ref.id);
    if (story) byStory.set(story.id, [...(byStory.get(story.id) ?? []), ref]);
  }
  return [...byStory.values()].map((own) => {
    const story = stories.get(own[0]!.id)!;
    const mark = latestMark(own, marks)!;
    const { soon, rest } = upcoming(story.next, today);
    const entry = {
      story,
      refs: own,
      progress: progressSince(story, mark),
      doneAt: mark.done ?? null,
      due: soon && soon.left <= DUE_DAYS ? soon : null,
      next: soon ?? rest.find(({ left }) => left === null || left >= 0) ?? null,
    };
    return { ...entry, lane: laneOf(entry) };
  });
}

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
/** Days to what comes next; what names no day comes after all that do. */
const wait = ({ next }: Tracked) => next?.left ?? Number.MAX_SAFE_INTEGER;
const ORDER: Record<Lane, (a: Tracked, b: Tracked) => number> = {
  changed: (a, b) => time(b.progress.steps[0]!.first_report_at) - time(a.progress.steps[0]!.first_report_at),
  soon: (a, b) => a.due!.left - b.due!.left,
  waiting: (a, b) => wait(a) - wait(b) || time(b.story.latest_at) - time(a.story.latest_at),
  done: (a, b) => time(b.doneAt) - time(a.doneAt),
};
/** The columns: the latest change, the nearest day, and the latest done with first; what waits, by its day and then by its latest report. */
export const lanes = (tracked: readonly Tracked[]): Record<Lane, Tracked[]> =>
  Object.fromEntries(LANES.map((lane) => [lane, tracked.filter((entry) => entry.lane === lane).sort(ORDER[lane])])) as Record<Lane, Tracked[]>;

/**
 * How many of these are due as well, and the nearest day. An event with a change to look at stands with the changed ones,
 * so what is only due has to say that there are more.
 */
export function dueAmong(entries: readonly Tracked[]): { count: number; nearest: Soon } | null {
  const due = entries.flatMap((entry) => entry.due ?? []).sort((a, b) => a.left - b.left);
  return due[0] ? { count: due.length, nearest: due[0] } : null;
}

/** What the headline says: how many events have moved, and since when that can be said of all of them. */
export type Headline =
  | { kind: "since"; changed: number; before: string }
  /** Moved since they were saved; the first time here. */
  | { kind: "first"; changed: number }
  /** Some moved before the last visit already and have not been looked at. */
  | { kind: "unseen"; changed: number }
  /** What had moved has been looked at during this visit. */
  | { kind: "seen" };
export function headline(changed: readonly Tracked[], visit: { before: string | null; changed: boolean } | null): Headline {
  if (!changed.length && visit?.changed) return { kind: "seen" };
  const before = visit?.before ?? null;
  if (!before) return { kind: "first", changed: changed.length };
  // The oldest step not looked at yet decides: if it came after the last visit, so did all of them.
  const allSince = changed.every(({ progress }) => time(progress.steps.at(-1)!.first_report_at) > time(before));
  return allSince ? { kind: "since", changed: changed.length, before } : { kind: "unseen", changed: changed.length };
}

/** Whether an event speaks of what the reader types: in its title, its steps, or what comes next. */
export function matches({ story }: Tracked, query: string): boolean {
  const wanted = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const text = [story.title, story.latest, ...story.developments.map((step) => step.title), ...story.next.map((next) => `${next.what} ${next.when}`)]
    .join("\n")
    .normalize("NFKC")
    .toLowerCase();
  return wanted.every((word) => text.includes(word));
}

/** A moment by the reader's own calendar and clock, which is how they remember when they were last here. */
export function deviceMoment(iso: string): { day: string; clock: string } {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return { day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, clock: `${two(at.getHours())}:${two(at.getMinutes())}` };
}
