// What 撤销 puts back, wherever something is kept: exactly what a press took away, and nothing that has happened since.
import { isStarred, type LocalStarredItem, removeStar, type SaveResult, toggleStar } from "../../app/lib/local-state.ts";
import { changeTracking, getTracking, tracksOf } from "../../app/lib/tracking.ts";

/** Takes these away together, or says why one could not be; `back` makes it as if they had never been touched. */
export function takeAway(refs: readonly LocalStarredItem[]): { result: SaveResult; back: () => SaveResult } {
  const places = placesNow(tracksOf(refs).map(({ id }) => id));
  const results = refs.map(({ id, type }) => removeStar(id, type));
  return {
    result: results.find((result) => !result.ok) ?? { ok: true, added: false },
    back: () => {
      const result = putBack(refs);
      if (result.ok) places();
      return result;
    },
  };
}

/** Puts these back as they were saved, each in its old place on the list; or answers why one could not be. */
export function putBack(refs: readonly LocalStarredItem[]): SaveResult {
  const results = refs.filter(({ id, type }) => !isStarred(id, type)).map(toggleStar);
  return results.find((result) => !result.ok) ?? { ok: true, added: true };
}

/** Notes how far the reader is with these; what it returns takes them back there. */
export function placesNow(ids: readonly string[]): () => unknown {
  const { marks, check } = getTracking();
  return () =>
    ids.length > 0 &&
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
