// What the 撤销 of the tracking page puts back: exactly what a press took away, and nothing that has happened since.
import {
  getStarred,
  invalidate,
  isStarred,
  KEYS,
  type LocalStarredItem,
  readAfresh,
  readRaw,
  removeStar,
  type SaveResult,
  toggleStar,
  writeRaw,
} from "../../app/lib/local-state.ts";
import { changeTracking, getTracking } from "../../app/lib/tracking.ts";

/** Takes these away together; answers with the first that could not be. */
export function removeAll(refs: readonly LocalStarredItem[]): SaveResult {
  const results = refs.map(({ id, type }) => removeStar(id, type));
  return results.find((result) => !result.ok) ?? { ok: true, added: false };
}

/** Puts these back as they were saved, each in its old place on the list; or answers why one could not be. */
export function putBack(refs: readonly LocalStarredItem[]): SaveResult {
  for (const { id, type } of refs) {
    const result = isStarred(id, type) ? null : toggleStar({ id, type });
    if (result && !result.ok) return result;
  }
  const saved = new Map(refs.map((ref) => [`${ref.type}:${ref.id}`, ref]));
  const all = getStarred().map((ref) => saved.get(`${ref.type}:${ref.id}`) ?? ref);
  writeRaw(KEYS.starred, JSON.stringify(all.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))));
  invalidate(KEYS.starred);
  return { ok: true, added: true };
}

/** Notes how far the reader is with these; what it returns takes them back there. */
export function placesNow(ids: readonly string[]): () => void {
  const { marks, check } = getTracking();
  return () =>
    changeTracking((now) => {
      const back = { ...now.marks };
      for (const id of ids) {
        if (marks[id]) back[id] = marks[id];
        else delete back[id];
      }
      const changed = ids.filter((id) => check?.changed.includes(id));
      return { ...now, marks: back, check: now.check && { ...now.check, changed: [...new Set([...now.check.changed, ...changed])] } };
    });
}

/** Notes everything a backup can bring in; what it returns makes it so again. */
export function allNow(): () => void {
  const before = [KEYS.starred, KEYS.read, KEYS.tracking, KEYS.theme, KEYS.font].map((key) => [key, readRaw(key)] as const);
  return () => {
    for (const [key, value] of before) writeRaw(key, value);
    readAfresh();
  };
}
