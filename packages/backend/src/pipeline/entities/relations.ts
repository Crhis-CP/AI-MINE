// How the library's entities belong together (entities.relations): which facts hold on a day, and what a load of the
// code seed may add. Pure. People win over the seed: see addableRelations.
import type { RelationKind, RelationRow } from "./model.ts";

/** The kinds that point at another entity; the others carry a code. */
export const COMPANY_OR_ASSET: ReadonlySet<RelationKind> = new Set(["owned_by", "operated_by", "part_of", "parent"]);

/** The relations that hold on `day` (YYYY-MM-DD). */
export function currentRelations(rows: readonly RelationRow[], day: string): RelationRow[] {
  return rows.filter((r) => r.status === "active" && (r.effectiveOn === null || r.effectiveOn <= day) && (r.expiresOn === null || day < r.expiresOn));
}

/** Kinds an entity has one of at a time; a mine on a border has one place in each country. */
export const SINGLE: ReadonlySet<RelationKind> = new Set(["part_of", "parent", "located_in"]);

/** What a stored row says about whether the seed may add beside it. */
export type StoredRelation = Pick<RelationRow, "entityId" | "kind" | "targetId" | "value" | "expiresOn" | "origin" | "status">;

/** One fact as a key, whatever row holds it. `resolve` gives the entity an id stands for after merges. */
export const relationFact = (r: StoredRelation, resolve: (id: string) => string | null = (id) => id) =>
  `${resolve(r.entityId)} ${r.kind} ${r.targetId ? resolve(r.targetId) : r.value}`;

/** Whether a person made, revoked or ended this row; the seed itself neither revokes nor ends one. */
const touched = (r: StoredRelation) => r.origin === "admin" || r.status === "revoked" || r.expiresOn !== null;

/**
 * The seed rows a load may add: those whose fact is not stored in any state, on an entity whose relations of that kind
 * no person has touched. A row a person added, revoked or ended means that person has settled that kind for that
 * entity, and a later release of the seed adds nothing to it. Ids are
 * compared after merges, so a seed row on a merged entity cannot undo what a person did on the winner; one that names
 * a retired or absent entity is left out.
 */
export function addableRelations(
  seed: readonly RelationRow[],
  stored: readonly StoredRelation[],
  resolve: (id: string) => string | null = (id) => id,
): RelationRow[] {
  const group = (r: StoredRelation) => `${resolve(r.entityId)} ${r.kind}`;
  const settled = new Set(stored.filter(touched).map(group));
  const present = new Set(stored.map((r) => relationFact(r, resolve)));
  return seed.filter(
    (r) => resolve(r.entityId) && (r.targetId === null || resolve(r.targetId)) && !settled.has(group(r)) && !present.has(relationFact(r, resolve)),
  );
}

/** Days a fact holds: from effectiveOn until the day before expiresOn; an absent side is open. */
export interface Span {
  effectiveOn?: string | null;
  expiresOn?: string | null;
}

/** Whether two spans share a day. */
export function overlaps(a: Span, b: Span): boolean {
  return (!a.effectiveOn || !b.expiresOn || a.effectiveOn < b.expiresOn) && (!b.effectiveOn || !a.expiresOn || b.effectiveOn < a.expiresOn);
}

/**
 * The library's relations as they read after merges: the stored rows and the seed rows a load would add, each under the
 * ids of the merge winners. Where entities were merged, a seed row no person touched gives way to a person's row that
 * came from the other one:
 * - the same fact revoked, or entered or ended for days the seed's row covers too (another share, an end);
 * - of a kind there is one of, a row a person entered for days the seed's row covers too, also once it has ended.
 * Everything else stands: revoking one owner, or adding one, leaves the other owners of both. Rows that name a retired
 * entity, or that a merge turned on themselves, are left out. Nothing stored changes, so undoing the merge brings back
 * what each entity had.
 */
export function mergedRelations(seed: readonly RelationRow[], stored: readonly RelationRow[], resolve: (id: string) => string | null): RelationRow[] {
  const all = [...stored, ...addableRelations(seed, stored, resolve)].map((raw) => ({
    raw,
    row: { ...raw, entityId: resolve(raw.entityId) ?? "", targetId: raw.targetId && resolve(raw.targetId) },
  }));
  const byPeople = all.filter((r) => touched(r.raw));
  const slot = (r: RelationRow) => `${r.entityId} ${r.kind} ${r.kind === "located_in" ? r.value!.slice(0, 2) : ""}`;
  const givesWay = ({ raw, row }: (typeof all)[number]) =>
    byPeople.some((p) => {
      if (p.row.entityId !== row.entityId || p.row.kind !== row.kind) return false;
      if (p.raw.status === "active" && !overlaps(p.raw, raw)) return false;
      if (relationFact(p.row) === relationFact(row)) return relationFact(p.raw) !== relationFact(raw);
      return SINGLE.has(row.kind) && p.raw.entityId !== raw.entityId && p.raw.origin === "admin" && p.raw.status === "active" && slot(p.row) === slot(row);
    });
  return all
    .filter(({ raw, row }) => row.entityId && (raw.targetId === null || row.targetId) && row.entityId !== row.targetId)
    .filter((r) => touched(r.raw) || !givesWay(r))
    .map((r) => r.row);
}
