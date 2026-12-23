// Tracked laws and sets of rules as /api/v3/policies/progress answers them (TASK-1071), for the tests of what a reader
// tracks: the store, the board and the saved list.
import { LawProgress, V3LawProgress } from "@amp/contracts/http/laws";
import { beijingMidnight } from "@amp/contracts/time";

export interface LawStepTold {
  day: string;
  title: string;
  /** The first day this site had it, where that was later. */
  had?: string;
  document?: string | null;
}
/** A law whose steps are `id-s3, id-s2, id-s1`, the newest first. */
export function law(id: string, steps: readonly LawStepTold[], more: Partial<LawProgress> = {}): LawProgress {
  const developments = steps.map(({ day, title, had = day, document = null }, i) => ({
    fact_id: `${id}-s${steps.length - i}`,
    title,
    day,
    first_public_at: beijingMidnight(had).toISOString(),
    document,
  }));
  return LawProgress.parse({
    id,
    kind: "document",
    title: `合成法规 ${id}`,
    title_en: null,
    label: "合成令 7/2026",
    place: { code: "AR", label: "阿根廷", label_en: "Argentina", parent: null },
    status: "in_force",
    original_changed: false,
    latest: developments[0]!.title,
    latest_at: developments[0]!.first_public_at,
    next: [],
    development_count: developments.length,
    developments,
    first_development: null,
    ...more,
  });
}
export const nextDay = (what: string, day: string) => ({ what, when: day, day: { start: day, end: null, by: false } });

/** `lawOf` gives the law or the set an id stands for now, null for none. */
export function lawsFrom(ids: string, lawOf: (id: string) => LawProgress | null): V3LawProgress {
  const asked = [...new Set(ids.split(","))].map((id) => ({ id, law: lawOf(id) }));
  return V3LawProgress.parse({
    content_version: "test",
    generated_at: new Date().toISOString(),
    as_of: new Date().toISOString().slice(0, 10),
    items: [...new Map(asked.flatMap(({ law }) => (law ? [[law.id, law] as const] : []))).values()],
    moved: asked.flatMap(({ id, law }) => (law && law.id !== id ? [{ from: id, to: law.id }] : [])),
    unavailable_ids: asked.flatMap(({ id, law }) => (law ? [] : [id])),
  });
}
