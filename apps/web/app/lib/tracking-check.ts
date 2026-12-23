// What has happened in the tracked events since the reader last looked (TASK-1043): asked of the public API by the
// browser, with the places it keeps (tracking.ts). For the tracking page, and for the number beside 追踪 on every page.
import type { z } from "zod";
import type { V3StoryCard } from "@amp/contracts/http/v3";
import { apiFetch } from "./http.ts";
import { changeTracking, markOf, trackedRefs } from "./tracking.ts";
import { progressSince } from "./tracking-progress.ts";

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

/**
 * Keeps what a reading taught: which events have moved, what they were merged into, and for one that has not moved since
 * it was saved the step it stands at, so that from now on its steps tell and not the clock. An event looked at after the
 * question was asked is left alone: the answer may be older than what the reader has seen.
 */
export function noteReading({ askedAt, stories, failed }: StoriesRead, { visiting = false } = {}): void {
  const refs = trackedRefs();
  changeTracking((now) => {
    const marks = { ...now.marks },
      changed = new Map<string, string>();
    for (const ref of refs) {
      const story = stories.get(ref.id);
      if (!story) {
        if (failed.has(ref.id) && now.check?.changed.includes(ref.id)) changed.set(ref.id, ref.id);
        continue;
      }
      const { into: _into, ...mark } = markOf(ref, now.marks);
      if (Date.parse(mark.at) > askedAt) continue;
      const moved = progressSince(story, mark).steps.length > 0;
      // Two saved events merged into one are one change.
      if (moved && !changed.has(story.id)) changed.set(story.id, ref.id);
      marks[ref.id] = {
        ...mark,
        ...(!moved && !mark.step && story.developments[0] && { step: story.developments[0].fact_id }),
        ...(story.id !== ref.id.toLowerCase() && { into: story.id }),
      };
    }
    return {
      marks,
      visit: visiting && now.visit && changed.size > 0 ? { ...now.visit, changed: true } : now.visit,
      check: { at: new Date().toISOString(), changed: [...changed.values()] },
    };
  });
}

/** The number beside 追踪, brought up to date. A read that failed keeps the last one and is not asked again at once. */
export async function checkTracked(): Promise<void> {
  const ids = trackedRefs().map((ref) => ref.id);
  noteReading(await readStories(ids, AbortSignal.timeout(15_000)));
}
