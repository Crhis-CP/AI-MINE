// What has happened in what is tracked since the reader last looked (TASK-1043, TASK-1071): asked of the public API by the
// browser, with the places it keeps (tracking.ts). For the tracking page, for the page of a tracked law, and for the
// number beside 追踪 on every page.
import type { z } from "zod";
import type { LawProgress } from "@amp/contracts/http/laws";
import type { V3StoryCard } from "@amp/contracts/http/v3";
import { apiFetch } from "../../shared/http.ts";
import { changeTracking, latestMark, markOf, type TrackedRef, trackedRefs } from "./tracking.ts";
import { placeOf, progressSince } from "./tracking-progress.ts";

export type TrackedStory = z.infer<typeof V3StoryCard>;
/** A law, or a set of rules. */
export type TrackedLaw = LawProgress;
/** Each tells its steps and what comes next in the same words. */
export type TrackedThing = TrackedStory | TrackedLaw;
export type TrackedStep = TrackedThing["developments"][number];
export const isLaw = (thing: TrackedThing): thing is TrackedLaw => "kind" in thing;

export interface TrackingRead<T extends TrackedThing = TrackedThing> {
  /** When they were asked for, by this device's clock. */
  askedAt: number;
  /** Each by the id it was asked for: one that became part of another is the other. */
  found: Map<string, T>;
  /** Not public (any longer). */
  gone: Set<string>;
  /** Not answered for. */
  failed: Set<string>;
}
interface Answer<T> {
  items: T[];
  moved: Array<{ from: string; to: string }>;
  unavailable_ids: string[];
}
/** The most one request may ask for (V3StoriesQuery, LawProgressQuery). */
const BATCH = 60;
async function readEach<T extends TrackedThing>(ids: readonly string[], ask: (ids: string) => Promise<Answer<T>>): Promise<TrackingRead<T>> {
  const read: TrackingRead<T> = { askedAt: Date.now(), found: new Map(), gone: new Set(), failed: new Set() };
  const batches = Array.from({ length: Math.ceil(ids.length / BATCH) }, (_, i) => ids.slice(i * BATCH, (i + 1) * BATCH));
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const { items, moved, unavailable_ids } = await ask(batch.join(","));
        const byId = new Map(items.map((thing) => [thing.id, thing]));
        const now = new Map(moved.map(({ from, to }) => [from, to]));
        for (const id of batch) {
          const thing = byId.get(now.get(id) ?? id) ?? byId.get(id.toLowerCase());
          if (thing) read.found.set(id, thing);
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
type Shapes = typeof import("./v3-shapes.ts");
/** The answer's shape comes alongside it: no page carries the schemas for a read it may never make. */
async function answered<T>(path: string, ids: string, signal: AbortSignal, shapeOf: (shapes: Shapes) => { parse(value: unknown): T }): Promise<T> {
  const [response, shapes] = await Promise.all([
    apiFetch(path, { params: { query: { ids } }, cache: "no-store", signal, baseUrl: window.location.origin }),
    import("./v3-shapes.ts"),
  ]);
  if (!response.ok) throw new Error("tracking unavailable");
  return shapeOf(shapes).parse(await response.json());
}
export const readStories = (ids: readonly string[], signal: AbortSignal): Promise<TrackingRead<TrackedStory>> =>
  readEach(ids, (batch) => answered("/api/v3/stories", batch, signal, ({ V3Stories }) => V3Stories));
export const readLaws = (ids: readonly string[], signal: AbortSignal): Promise<TrackingRead<TrackedLaw>> =>
  readEach(ids, (batch) => answered("/api/v3/policies/progress", batch, signal, ({ V3LawProgress }) => V3LawProgress));
/** Everything that is tracked, each kind from where it is told. */
export async function readTracked(refs: ReadonlyArray<Pick<TrackedRef, "id" | "type">>, signal: AbortSignal): Promise<TrackingRead> {
  const idsOf = (type: TrackedRef["type"]) => refs.filter((ref) => ref.type === type).map((ref) => ref.id);
  const [stories, laws] = await Promise.all([readStories(idsOf("story"), signal), readLaws(idsOf("policy"), signal)]);
  return {
    askedAt: stories.askedAt,
    found: new Map<string, TrackedThing>([...stories.found, ...laws.found]),
    gone: new Set([...stories.gone, ...laws.gone]),
    failed: new Set([...stories.failed, ...laws.failed]),
  };
}

/** What was read of the saved references, each once with every reference that is this one now: several merged into one are one. */
export function thingsRead(refs: readonly TrackedRef[], found: ReadonlyMap<string, TrackedThing>): Array<{ thing: TrackedThing; refs: TrackedRef[] }> {
  const things = new Map<string, { thing: TrackedThing; refs: TrackedRef[] }>();
  for (const ref of refs) {
    const thing = found.get(ref.id);
    if (thing) things.set(thing.id, { thing, refs: [...(things.get(thing.id)?.refs ?? []), ref] });
  }
  return [...things.values()];
}

/**
 * Keeps what a reading taught: which have moved, each counted once and from the place the board counts from, what they
 * became part of, and for one that has not moved since it was saved how it stands, so that from now on its steps tell and
 * not the clock. An answer older than what the reader has seen of it since they asked says nothing new.
 */
export function noteReading({ askedAt, found, failed }: TrackingRead, { visiting = false } = {}): void {
  const refs = trackedRefs();
  changeTracking((now) => {
    const marks = { ...now.marks },
      changed: string[] = [];
    for (const { thing, refs: own } of thingsRead(refs, found)) {
      const moved = progressSince<TrackedStep>(thing, latestMark(own, now.marks)!).steps.length > 0;
      if (moved) changed.push(own[0]!.id);
      for (const ref of own) {
        const { into: _into, ...mark } = markOf(ref, now.marks);
        marks[ref.id] = {
          ...mark,
          ...(!moved && !mark.step && Date.parse(mark.at) <= askedAt && placeOf(thing.developments)),
          ...(thing.id !== ref.id.toLowerCase() && { into: thing.id }),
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

/**
 * The number beside 追踪, brought up to date from another page. That a page sends the numbers of what is tracked is said in
 * the privacy statement: what is asked here and what is said there change together. A read that failed keeps the last one
 * and is not asked again at once.
 */
export async function checkTracked(): Promise<void> {
  noteReading(await readTracked(trackedRefs(), AbortSignal.timeout(15_000)));
}
