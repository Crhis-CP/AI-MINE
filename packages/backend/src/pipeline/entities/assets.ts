// Which mines, projects and smelters a text names, for callers that group news by asset. Pure: works offline on
// buildIndex(seed.entities, seed.statements, seed.relations) and on loadEntityIndex alike. Built to miss rather than
// to mistake: a spelling that is also a word, a place or a company counts only beside a mine word (link.ts).
import { type EntityIndex, findHits } from "./link.ts";

/** The ids of the assets `text` (a title, or a title and its summary) names, each once, in order of first mention. */
export function assetsNamed(index: EntityIndex, text: string): string[] {
  const hits = findHits(index, text).filter((hit) => index.entities.get(hit.entityId)?.kind === "asset");
  const sure = new Set(hits.filter((hit) => hit.scope !== "anchored").map((hit) => hit.entityId));
  return [...new Set(hits.map((hit) => hit.entityId))].filter((id) => sure.has(id));
}

/** The largest asset `id` is a part of, itself when it stands alone; null for an unknown or retired id. */
export function assetRoot(index: EntityIndex, id: string): string | null {
  let root = index.resolve(id);
  // A chain longer than the map is a cycle: stop anywhere in it rather than loop.
  for (let steps = 0; root && index.partOf.has(root) && steps <= index.partOf.size; steps++) root = index.partOf.get(root)!;
  return root;
}
