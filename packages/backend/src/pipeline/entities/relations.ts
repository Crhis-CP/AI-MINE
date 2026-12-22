// How the library's entities belong together (entities.relations): which facts hold on a day, and what a load of the
// code seed may add. Pure. People win over the seed: see addableRelations.
import type { RelationKind, RelationRow } from "./model.ts";

/** The kinds that point at another entity; the others carry a code. */
export const COMPANY_OR_ASSET: ReadonlySet<RelationKind> = new Set(["owned_by", "operated_by", "part_of", "parent"]);

/** The relations that hold on `day` (YYYY-MM-DD). */
export function currentRelations(rows: readonly RelationRow[], day: string): RelationRow[] {
  return rows.filter((r) => r.status === "active" && (r.effectiveOn === null || r.effectiveOn <= day) && (r.expiresOn === null || day < r.expiresOn));
}

/** What a stored row says about whether the seed may add beside it. */
export type StoredRelation = Pick<RelationRow, "entityId" | "kind" | "targetId" | "value" | "expiresOn" | "origin" | "status">;

/** One fact as a key, whatever row holds it. `resolve` gives the entity an id stands for after merges. */
export const relationFact = (r: StoredRelation, resolve: (id: string) => string | null = (id) => id) =>
  `${resolve(r.entityId)} ${r.kind} ${r.targetId ? resolve(r.targetId) : r.value}`;

/**
 * The seed rows a load may add: those whose fact is not stored in any state, on an entity whose relations of that kind
 * no person has touched. A row a person added, revoked or ended means that person has settled that kind for that
 * entity, and a later release of the seed adds nothing to it. The seed itself neither revokes nor ends a row. Ids are
 * compared after merges, so a seed row on a merged entity cannot undo what a person did on the winner; one that names
 * a retired or absent entity is left out.
 */
export function addableRelations(
  seed: readonly RelationRow[],
  stored: readonly StoredRelation[],
  resolve: (id: string) => string | null = (id) => id,
): RelationRow[] {
  const group = (r: StoredRelation) => `${resolve(r.entityId)} ${r.kind}`;
  const settled = new Set(stored.filter((r) => r.origin === "admin" || r.status === "revoked" || r.expiresOn !== null).map(group));
  const present = new Set(stored.map((r) => relationFact(r, resolve)));
  return seed.filter(
    (r) => resolve(r.entityId) && (r.targetId === null || resolve(r.targetId)) && !settled.has(group(r)) && !present.has(relationFact(r, resolve)),
  );
}
