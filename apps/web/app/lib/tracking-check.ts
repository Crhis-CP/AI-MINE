// What has happened in the tracked events since the reader last looked (TASK-1043): asked of the public API by the
// browser, with the places it keeps (tracking.ts). For the tracking page, and for the number beside 追踪 on every page.
import type { z } from "zod";
import type { V3StoryCard } from "@amp/contracts/http/v3";
import { apiFetch } from "./http.ts";
import type { LocalStarredItem } from "./local-state.ts";
import { changeTracking, latestMark, markOf, trackedRefs } from "./tracking.ts";
import { placeOf, progressSince } from "./tracking-progress.ts";

export type TrackedStory = z.infer<typeof V3StoryCard>;

export interface StoriesRead {
  /** When they were asked for, by this device's clock. */
  askedAt: number;
  /** Each event by the id it was asked for: one merged into another is the other. */
  stories: Map<string, TrackedStory>;
  /** Not public (any longer). */
  gone: Set<string>;
  /** Not answered for. */
  failed: Set<string>;
}
/** The most one request may ask for (V3StoriesQuery). */
const BATCH = 60;
export async function readStories(ids: readonly string[], signal: AbortSignal): Promise<StoriesRead> {
  const read: StoriesRead = { askedAt: Date.now(), stories: new Map(), gone: new Set(), failed: new Set() };
  const batches = Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) => ids.slice(i * BATCH, (i + 1) * BATCH));
  await Promise.all(
    batches.map(async (batch) => {
      try {
        // The answer's shape comes alongside it: no page carries the schemas for a read it may never make.
        const [response, { V3Stories }] = await Promise.all([
          apiFetch("/api/v3/stories", { params: { query: { ids: batch.join(",") } }, cache: "no-store", signal, baseUrl: window.location.origin }),
          import("./v3-shapes.ts"),
        ]);
        if (!response.ok) throw new Error("events unavailable");
        const { items, moved, unavailable_ids } = V3Stories.parse(await response.json());
        const byId = new Map(items.map((story) => [story.id, story]));
        const now = new Map(moved.map(({ from, to }) => [from, to]));
        for (const id of batch) {
          const story = byId.get(now.get(id) ?? id.toLowerCase());
          if (story) read.stories.set(id, story);
          else if (unavailable_ids.includes(id)) read.gone.add(id);
          else read.failed.add(id);
        }
      } catch {
        for (const id of batch) read.failed.add(id);
      }
    }),
  );
  return read;
}

/** The saved events that were read, each once with every reference that is this event now: several merged into one are one. */
export function eventsRead(
  refs: readonly LocalStarredItem[],
  stories: ReadonlyMap<string, TrackedStory>,
): Array<{ story: TrackedStory; refs: LocalStarredItem[] }> {
  const events = new Map<string, { story: TrackedStory; refs: LocalStarredItem[] }>();
  for (const ref of refs) {
    const story = stories.get(ref.id);
    if (story) events.set(story.id, { story, refs: [...(events.get(story.id)?.refs ?? []), ref] });
  }
  return [...events.values()];
}

/**
 * Keeps what a reading taught: which events have moved, each counted once and from the place the board counts from, what
 * they were merged into, and for one that has not moved since it was saved how it stands, so that from now on its steps
 * tell and not the clock. An answer older than what the reader has seen of an event since they asked says nothing new.
 */
export function noteReading({ askedAt, stories, failed }: StoriesRead, { visiting = false } = {}): void {
  const refs = trackedRefs();
  changeTracking((now) => {
    const marks = { ...now.marks },
      changed: string[] = [];
    for (const { story, refs: own } of eventsRead(refs, stories)) {
      const moved = progressSince(story, latestMark(own, now.marks)!).steps.length > 0;
      if (moved) changed.push(own[0]!.id);
      for (const ref of own) {
        const { into: _into, ...mark } = markOf(ref, now.marks);
        marks[ref.id] = {
          ...mark,
          ...(!moved && !mark.step && Date.parse(mark.at) <= askedAt && placeOf(story.developments)),
          ...(story.id !== ref.id.toLowerCase() && { into: story.id }),
        };
      }
    }
    for (const { id } of refs) if (failed.has(id) && now.check?.changed.includes(id)) changed.push(id);
    return {
      marks,
      visit: visiting && now.visit && changed.length > 0 ? { ...now.visit, changed: true } : now.visit,
      check: { at: new Date().toISOString(), changed },
    };
  });
}

/** The number beside 追踪, brought up to date. A read that failed keeps the last one and is not asked again at once. */
export async function checkTracked(): Promise<void> {
  const ids = trackedRefs().map((ref) => ref.id);
  noteReading(await readStories(ids, AbortSignal.timeout(15_000)));
}
