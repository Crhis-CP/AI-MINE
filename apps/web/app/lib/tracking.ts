// What this reader tracks (TASK-1043): events, and laws with the sets of rules they belong to (TASK-1071) — how far each
// had come when they last looked at it, which ones they are done with, and when they were last on the tracking page.
// What is tracked is on the list of what is saved (local-state.ts); this keeps the reader's place in each. Like that list
// it stays in this browser: the browser asks the public API with it, and the server never learns who tracks what. No
// title or other content is kept.
import { useEffect, useSyncExternalStore } from "react";
import {
  cached,
  getStarred,
  ID_PATTERN,
  invalidate,
  KEYS,
  type LocalStarredItem,
  readRaw,
  removeStar,
  type SaveResult,
  subscribeKey,
  toggleStar,
  writeRaw,
} from "./local-state.ts";

/** The reader's place in one of them, kept under the id it was saved by. */
export interface Mark {
  /**
   * How recent the latest thing was that they saw of it: when this site had it, or when they looked where the page could
   * not tell. What the site had only after that is new to them, whatever day it is told under.
   */
  at: string;
  /** The step it stood at then (`fact_id`): what has come to stand above it is new to them too. */
  step?: string;
  /** When they said they were done with it; it stands until it takes another step. */
  done?: string;
  /** What it has since become part of: an event merged into another, a law that has a number of its own by now. */
  into?: string;
}
/** The place of a reader who has it in front of them, as far as the page can tell (tracking-progress.ts `placeOf`). */
export type Place = Partial<Pick<Mark, "at" | "step">>;

interface Tracking {
  marks: Record<string, Mark>;
  /** The visit to the tracking page under way (`at` is its last sign of life), and when the one before it ended. */
  visit: { at: string; before: string | null; changed: boolean } | null;
  /** When they were last asked about, and which of them had moved. */
  check: { at: string; changed: string[] } | null;
}

const stamp = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const reference = (value: unknown): value is string => typeof value === "string" && ID_PATTERN.test(value);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** The marks in stored or imported data, without what cannot be one. */
export function readMarks(value: unknown): Record<string, Mark> {
  const marks: Record<string, Mark> = {};
  for (const [id, stored] of Object.entries(record(value))) {
    const { at, step, done, into } = record(stored);
    if (reference(id) && stamp(at)) marks[id] = { at, ...(reference(step) && { step }), ...(stamp(done) && { done }), ...(reference(into) && { into }) };
  }
  return marks;
}

function parse(raw: string | null): Tracking {
  let stored: Record<string, unknown> = {};
  try {
    stored = record(JSON.parse(raw ?? "{}"));
  } catch {
    // Unreadable: each starts from the day it was saved again.
  }
  const visit = record(stored.visit),
    check = record(stored.check);
  return {
    marks: readMarks(stored.marks),
    visit: stamp(visit.at) ? { at: visit.at, before: stamp(visit.before) ? visit.before : null, changed: visit.changed === true } : null,
    check: stamp(check.at) ? { at: check.at, changed: Array.isArray(check.changed) ? check.changed.filter(reference) : [] } : null,
  };
}

export const getTracking = (): Tracking => cached(KEYS.tracking, () => parse(readRaw(KEYS.tracking)));

/** Changes what is stored, from what is stored now: another tab may have written since this one last read. */
export function changeTracking(next: (now: Tracking) => Tracking): void {
  if (writeRaw(KEYS.tracking, JSON.stringify({ version: 1, ...next(parse(readRaw(KEYS.tracking))) }))) invalidate(KEYS.tracking);
}

const subscribeTracking = subscribeKey(KEYS.tracking);
const subscribeStarred = subscribeKey(KEYS.starred);
function subscribe(listener: () => void) {
  const off = [subscribeTracking(listener), subscribeStarred(listener)];
  return () => {
    for (const stop of off) stop();
  };
}
export const useTracking = (): Tracking => useSyncExternalStore(subscribeTracking, getTracking, () => NOTHING);
const NOTHING: Tracking = { marks: {}, visit: null, check: null };

/** What is saved to see where it goes. An article is only kept to be read. */
export type TrackedType = Exclude<LocalStarredItem["type"], "item">;
export type TrackedRef = LocalStarredItem & { type: TrackedType };
export const tracksOf = (refs: readonly LocalStarredItem[]) => refs.filter((ref): ref is TrackedRef => ref.type !== "item");
export const trackedRefs = (): TrackedRef[] => tracksOf(getStarred());
/** The reader's place in one of them; one saved before places were kept starts from the moment it was saved. */
export const markOf = (ref: Pick<LocalStarredItem, "id" | "savedAt">, marks = getTracking().marks): Mark => marks[ref.id] ?? { at: ref.savedAt };

/** Of several places in what is one thing now, the reader's is the furthest one. Null without any. */
export const latestMark = (refs: readonly LocalStarredItem[], marks = getTracking().marks): Mark | null =>
  refs.map((ref) => markOf(ref, marks)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;

/** The saved references that are this one now: itself, and those that became part of it. */
export function refsOf(id: string): TrackedRef[] {
  const { marks } = getTracking();
  return trackedRefs().filter((ref) => ref.id === id || marks[ref.id]?.into === id);
}
/** The reader's place in it, by the id it has now; null when they do not track it. */
export const placeIn = (id: string): Mark | null => latestMark(refsOf(id));
export const useIsTracked = (id: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => refsOf(id).length > 0,
    () => false,
  );

const nowIso = () => new Date().toISOString();

/** Begins to track something as it stands, or stops tracking it. */
export function toggleTracked(id: string, place: Place = {}, type: TrackedType = "story"): SaveResult {
  const refs = refsOf(id);
  if (!refs.length) {
    const result = toggleStar({ id, type });
    if (result.ok) changeTracking((now) => ({ ...now, marks: { ...now.marks, [id]: { at: nowIso(), ...place } } }));
    return result;
  }
  let result: SaveResult = { ok: true, added: false };
  for (const ref of refs) {
    const removed = removeStar(ref.id, ref.type);
    if (!removed.ok) result = removed;
  }
  return result;
}

/** What the reader saved as `from` is `id` now, whatever page finds out: a law gets another number when it has been checked line by line. */
export function noteMoved(from: string, id: string): void {
  const ref = trackedRefs().find((saved) => saved.id === from);
  if (!ref || from === id || getTracking().marks[from]?.into === id) return;
  changeTracking((now) => ({ ...now, marks: { ...now.marks, [from]: { ...markOf(ref, now.marks), into: id } } }));
}

const without = (check: Tracking["check"], ids: readonly string[]) => check && { ...check, changed: check.changed.filter((id) => !ids.includes(id)) };

/** The reader has it in front of them, as it stands at `place` where the page knows: nothing in it is new to them now. */
export function seeTracked(id: string, place: Place = {}): void {
  const ids = refsOf(id).map((ref) => ref.id);
  if (!ids.length) return;
  changeTracking((now) => {
    const marks = { ...now.marks },
      known = ids.some((own) => now.check?.changed.includes(own));
    for (const own of ids) {
      const before = marks[own];
      const later = place.at && before ? Date.parse(place.at) - Date.parse(before.at) : 0;
      // A page the browser had kept from earlier: they have seen more of it than this.
      if (later < 0) continue;
      const moved = place.step ? before?.step !== place.step || later > 0 : known;
      marks[own] = { at: nowIso(), ...place, ...(before?.done && !moved && { done: before.done }), ...(before?.into && { into: before.into }) };
    }
    return { ...now, marks, check: without(now.check, ids) };
  });
}

/** Done with these references to one thing, as it stands at `place`; or, with null, not done after all. */
export function setDone(ids: readonly string[], place: Place | null): void {
  changeTracking((now) => {
    const marks = { ...now.marks };
    const saved = new Map(trackedRefs().map((ref) => [ref.id, ref]));
    for (const id of ids) {
      const { done: _done, ...mark } = marks[id] ?? { at: saved.get(id)?.savedAt ?? nowIso() };
      marks[id] = place ? { ...mark, at: nowIso(), ...place, done: nowIso() } : mark;
    }
    return { ...now, marks, check: without(now.check, ids) };
  });
}

/** Away for longer than this, and the reader has come again. */
const VISIT_GAP_MS = 30 * 60_000;
/** The tracking page is being looked at. Marks of what is no longer saved are dropped when a visit begins. */
export function noteVisit(): void {
  const at = nowIso();
  changeTracking((now) => {
    const { visit } = now;
    if (visit && Math.abs(Date.parse(at) - Date.parse(visit.at)) < VISIT_GAP_MS) return { ...now, visit: { ...visit, at } };
    const saved = new Set(trackedRefs().map((ref) => ref.id));
    return {
      marks: Object.fromEntries(Object.entries(now.marks).filter(([id]) => saved.has(id))),
      // A visit ahead of this device's clock (the clock was put back) is no last time to count from.
      visit: { at, before: visit && visit.at < at ? visit.at : null, changed: false },
      check: now.check,
    };
  });
}

// --- the number beside 追踪 ---
/** How often they are asked about from the other pages. */
const CHECK_EVERY_MS = 10 * 60_000;
let asking = false;
function checkWhenDue() {
  if (asking || document.visibilityState !== "visible" || !trackedRefs().length) return;
  const last = getTracking().check?.at;
  if (last && Math.abs(Date.now() - Date.parse(last)) < CHECK_EVERY_MS) return;
  asking = true;
  // Loaded only where something is tracked: no other reader downloads it.
  import("./tracking-check.ts")
    .then((module) => module.checkTracked())
    .catch(() => {})
    .finally(() => {
      asking = false;
    });
}

const changedCount = () => {
  const changed = getTracking().check?.changed;
  if (!changed?.length) return 0;
  const saved = new Set(trackedRefs().map((ref) => ref.id));
  return changed.filter((id) => saved.has(id)).length;
};

/**
 * How many of those tracked have moved since the reader last looked at them. Asks for it once the page has settled, at most
 * every ten minutes across the site, and never when nothing is tracked.
 */
export function useTrackedChanges(): number {
  useEffect(() => {
    const first = setTimeout(checkWhenDue, 1_500);
    const timer = setInterval(checkWhenDue, 60_000);
    document.addEventListener("visibilitychange", checkWhenDue);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", checkWhenDue);
    };
  }, []);
  return useSyncExternalStore(subscribe, changedCount, () => 0);
}
