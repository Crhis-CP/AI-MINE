// Changes a person makes to the entity library: folding an entity into another that turned out to be the same
// company, and undoing that. They run with the back office's login (private_ops may update entities and add merges;
// the worker only reads), each in one transaction with its audit row. A merge only points the loser at the winner:
// spellings and article links are not rewritten, the index resolves the loser to the winner, so an undo gives back
// exactly the earlier mapping. Text already published is not touched by either; only later work uses the new mapping.
// And changes to how entities belong together: a person adds a relation, revokes a wrong one or says when one ended;
// no row is deleted, and after any of the three the seed adds nothing more of that kind to that entity (relations.ts).
// No caller yet: the back-office page comes later (design L, PR-J).
import { audit } from "../../admin/auth.ts";
import { sql } from "../../db.ts";
import type { RelationKind, RelationRow } from "./model.ts";
import { COMPANY_OR_ASSET, overlaps, type Span, SINGLE } from "./relations.ts";
import { relationsForEdit } from "./store.ts";

export type MergeRefusal =
  | "same_entity"
  | "missing"
  | "retired"
  | "taxonomy_loser"
  | "already_merged"
  | "winner_merged"
  | "no_reason"
  | "merge_missing"
  | "already_undone"
  | "moved_on";

const REFUSALS: Record<MergeRefusal, string> = {
  same_entity: "不能把一个实体合并到它自己",
  missing: "实体不存在",
  retired: "已停用的实体不能参与合并",
  // Its id is what analyses.subjects and the paid prompt hold; folding it away would orphan both.
  taxonomy_loser: "标签词表里的公司不能作为被合并的一方",
  already_merged: "这个实体已经合并到别处",
  winner_merged: "目标实体本身已经合并到别处，请合并到最终的那一个",
  no_reason: "请写明原因",
  merge_missing: "合并记录不存在",
  already_undone: "这次合并已经撤销过",
  moved_on: "被合并的一方已经不指向这次合并的目标，先撤销之后的合并",
};

export class EntityMergeRefused extends Error {
  readonly reason: MergeRefusal;
  constructor(reason: MergeRefusal) {
    super(REFUSALS[reason]);
    this.name = "EntityMergeRefused";
    this.reason = reason;
  }
}

/**
 * Folds `loserId` into `winnerId`. Both must be active, the winner not merged itself, the loser not merged yet and not
 * a tag-vocabulary company. Entities that pointed at the loser are moved to the winner and listed in the merge row, so
 * the undo can move exactly those back. Rows are locked in id order, the same order undoMerge uses.
 */
export async function mergeEntities(input: {
  loserId: string;
  winnerId: string;
  reason: string;
  actor: string;
}): Promise<{ mergeId: number; repointed: string[] }> {
  const { loserId, winnerId, actor } = input;
  const reason = input.reason.trim();
  if (loserId === winnerId) throw new EntityMergeRefused("same_entity");
  if (!reason) throw new EntityMergeRefused("no_reason");
  return sql.begin(async (tx) => {
    const rows = await tx<{ id: string; origin: string; status: string; merged_into: string | null }[]>`
      SELECT id, origin, status, merged_into FROM entities.entities
      WHERE id = ANY(${[loserId, winnerId]}::text[]) OR merged_into = ${loserId} ORDER BY id FOR UPDATE`;
    const loser = rows.find((r) => r.id === loserId),
      winner = rows.find((r) => r.id === winnerId);
    if (!loser || !winner) throw new EntityMergeRefused("missing");
    if (loser.status !== "active" || winner.status !== "active") throw new EntityMergeRefused("retired");
    if (loser.origin === "taxonomy") throw new EntityMergeRefused("taxonomy_loser");
    if (loser.merged_into) throw new EntityMergeRefused("already_merged");
    if (winner.merged_into) throw new EntityMergeRefused("winner_merged");
    const repointed = (
      await tx<{ id: string }[]>`UPDATE entities.entities SET merged_into = ${winnerId}, updated_at = now(), updated_by = ${actor}
        WHERE merged_into = ${loserId} RETURNING id`
    )
      .map((r) => r.id)
      .sort();
    await tx`UPDATE entities.entities SET merged_into = ${winnerId}, updated_at = now(), updated_by = ${actor} WHERE id = ${loserId}`;
    const [merge] = await tx<{ id: number }[]>`INSERT INTO entities.merges (loser_id, winner_id, repointed, actor, reason)
      VALUES (${loserId}, ${winnerId}, ${repointed}::text[], ${actor}, ${reason}) RETURNING id`;
    await audit(
      actor,
      "entities.merge",
      `entity:${loserId}`,
      reason,
      { mergedInto: null },
      { mergedInto: winnerId, mergeId: merge!.id, repointed },
      undefined,
      tx,
    );
    return { mergeId: merge!.id, repointed };
  });
}

/**
 * Undoes a merge while its loser still points at that merge's winner (a later merge of the winner moved it on: undo
 * that one first). The loser stands on its own again and the entities the merge moved go back to it, those still on
 * the winner. The merge row keeps its history with the time and person of the undo.
 */
export async function undoMerge(input: { mergeId: number; reason: string; actor: string }): Promise<{ restored: string[] }> {
  const { mergeId, actor } = input;
  const reason = input.reason.trim();
  if (!reason) throw new EntityMergeRefused("no_reason");
  return sql.begin(async (tx) => {
    const [merge] = await tx<{ loser_id: string; winner_id: string; repointed: string[]; undone_at: Date | null }[]>`
      SELECT loser_id, winner_id, repointed, undone_at FROM entities.merges WHERE id = ${mergeId} FOR UPDATE`;
    if (!merge) throw new EntityMergeRefused("merge_missing");
    if (merge.undone_at) throw new EntityMergeRefused("already_undone");
    const rows = await tx<{ id: string; merged_into: string | null }[]>`
      SELECT id, merged_into FROM entities.entities
      WHERE id = ANY(${[merge.loser_id, merge.winner_id, ...merge.repointed]}::text[]) ORDER BY id FOR UPDATE`;
    if (rows.find((r) => r.id === merge.loser_id)?.merged_into !== merge.winner_id) throw new EntityMergeRefused("moved_on");
    await tx`UPDATE entities.entities SET merged_into = NULL, updated_at = now(), updated_by = ${actor} WHERE id = ${merge.loser_id}`;
    const restored = (
      await tx<{ id: string }[]>`UPDATE entities.entities SET merged_into = ${merge.loser_id}, updated_at = now(), updated_by = ${actor}
        WHERE id = ANY(${merge.repointed}::text[]) AND merged_into = ${merge.winner_id} RETURNING id`
    )
      .map((r) => r.id)
      .sort();
    await tx`UPDATE entities.merges SET undone_at = now(), undone_by = ${actor} WHERE id = ${mergeId}`;
    await audit(
      actor,
      "entities.merge.undo",
      `entity:${merge.loser_id}`,
      reason,
      { mergedInto: merge.winner_id },
      { mergedInto: null, mergeId, restored },
      undefined,
      tx,
    );
    return { restored };
  });
}

export type RelationRefusal = "missing" | "retired" | "wrong_kind" | "exists" | "only_one" | "circular" | "no_reason" | "relation_missing" | "already_closed";

const RELATION_REFUSALS: Record<RelationRefusal, string> = {
  missing: "实体不存在",
  retired: "已停用或已合并的实体不能再加关系",
  wrong_kind: "归属和运营只能从矿山指向公司，上级项目只能从矿山指向矿山，母公司只能从公司指向公司，矿种只给矿山",
  exists: "同一条关系已经在库里",
  only_one: "所在地、上级项目、母公司同时只能有一个，先撤销或结束原来的那条（跨国界的矿，所在地可以各国一条）",
  circular: "这样会绕成一圈：对方本身就属于它",
  no_reason: "请写明原因",
  relation_missing: "关系不存在",
  already_closed: "这条关系已经撤销或结束",
};

export class RelationRefused extends Error {
  readonly reason: RelationRefusal;
  constructor(reason: RelationRefusal) {
    super(RELATION_REFUSALS[reason]);
    this.name = "RelationRefused";
    this.reason = reason;
  }
}

/** Which kinds of entity a relation may join; null where the kind carries a code instead of pointing at an entity. */
const JOINS: Record<RelationKind, { from: "asset" | "company" | "any"; to: "asset" | "company" | null }> = {
  owned_by: { from: "asset", to: "company" },
  operated_by: { from: "asset", to: "company" },
  part_of: { from: "asset", to: "asset" },
  parent: { from: "company", to: "company" },
  located_in: { from: "any", to: null },
  mineral: { from: "asset", to: null },
};

/** Whether, on some day of `span`, `id` is `whole` or belongs to it, however many steps up. */
function belongsTo(rows: readonly RelationRow[], id: string, whole: string, span: Span, seen: readonly string[] = []): boolean {
  if (id === whole) return true;
  return rows.some((r) => {
    if (r.entityId !== id || !r.targetId || seen.includes(id) || !overlaps(r, span)) return false;
    const starts = [r.effectiveOn, span.effectiveOn].filter((d) => d != null).sort();
    const ends = [r.expiresOn, span.expiresOn].filter((d) => d != null).sort();
    return belongsTo(rows, r.targetId, whole, { effectiveOn: starts.at(-1), expiresOn: ends[0] }, [...seen, id]);
  });
}

/** Adds one relation as a person's own. `object` is an entity id, or the code for located_in and mineral. */
export async function addRelation(input: {
  entityId: string;
  kind: RelationKind;
  object: string;
  sourceUrl: string;
  checkedOn: string;
  share?: number;
  effectiveOn?: string;
  expiresOn?: string;
  reason: string;
  actor: string;
}): Promise<{ relationId: number }> {
  const { entityId, kind, object, sourceUrl, checkedOn, actor } = input;
  const reason = input.reason.trim();
  if (!reason) throw new RelationRefused("no_reason");
  const target = COMPANY_OR_ASSET.has(kind) ? object : null;
  return sql.begin(async (tx) => {
    const rows = await tx<{ id: string; kind: string; status: string; merged_into: string | null }[]>`
      SELECT id, kind, status, merged_into FROM entities.entities WHERE id = ANY(${target ? [entityId, target] : [entityId]}::text[]) ORDER BY id FOR SHARE`;
    // One change to relations at a time, so the checks below hold when the row goes in; the seed takes the same lock.
    await tx`SELECT pg_advisory_xact_lock(hashtext('entity-relations'))`;
    const from = rows.find((r) => r.id === entityId),
      to = target ? rows.find((r) => r.id === target) : null;
    if (!from || to === undefined) throw new RelationRefused("missing");
    if ([from, to].some((r) => r && (r.status !== "active" || r.merged_into))) throw new RelationRefused("retired");
    const joins = JOINS[kind];
    if ((joins.from !== "any" && from.kind !== joins.from) || (to && to.kind !== joins.to) || entityId === target) throw new RelationRefused("wrong_kind");
    const active = (await relationsForEdit(tx)).filter((r) => r.kind === kind && r.status === "active");
    // Rows that hold at some time the new one would.
    const beside = active.filter((r) => r.entityId === entityId && overlaps(r, input)).map((r) => (r.targetId ?? r.value)!);
    if (beside.includes(object)) throw new RelationRefused("exists");
    const clash = kind === "located_in" ? beside.some((place) => place.slice(0, 2) === object.slice(0, 2)) : beside.length > 0;
    if (SINGLE.has(kind) && clash) throw new RelationRefused("only_one");
    if (target && (kind === "part_of" || kind === "parent") && belongsTo(active, target, entityId, input)) throw new RelationRefused("circular");
    // A seed row of this entity's own that the new one contradicts is one a merge set aside, or the checks above would
    // have refused. It is revoked here, so that it does not come back when the merge is undone.
    await tx`UPDATE entities.relations SET status = 'revoked', revoked_at = now(), revoked_by = ${actor}, revoked_reason = ${reason},
        updated_at = now(), updated_by = ${actor}
      WHERE entity_id = ${entityId} AND kind = ${kind} AND origin = 'seed' AND status = 'active' AND expires_on IS NULL
        AND (effective_on IS NULL OR ${input.expiresOn ?? null}::date IS NULL OR effective_on < ${input.expiresOn ?? null}::date)
        AND (coalesce(target_id, value) = ${object} OR (${SINGLE.has(kind)}::boolean AND (value IS NULL OR left(value, 2) = left(${object}, 2))))`;
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO entities.relations (entity_id, kind, target_id, value, share, source_url, checked_on, effective_on, expires_on, origin, updated_by)
      VALUES (${entityId}, ${kind}, ${target}, ${target ? null : object}, ${input.share ?? null}, ${sourceUrl}, ${checkedOn}::date,
        ${input.effectiveOn ?? null}::date, ${input.expiresOn ?? null}::date, 'admin', ${actor}) RETURNING id`;
    await audit(actor, "entities.relation.add", `entity:${entityId}`, reason, null, { relationId: row!.id, kind, object, sourceUrl }, undefined, tx);
    return { relationId: row!.id };
  });
}

/** Marks a relation as never true (a wrong row), or, with `endedOn`, as true until that day. Either happens once. */
export async function closeRelation(input: { relationId: number; endedOn?: string; reason: string; actor: string }): Promise<void> {
  const { relationId, endedOn, actor } = input;
  const reason = input.reason.trim();
  if (!reason) throw new RelationRefused("no_reason");
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('entity-relations'))`;
    const [row] = await tx<{ entity_id: string; kind: string; object: string; status: string; ended: boolean }[]>`
      SELECT entity_id, kind, coalesce(target_id, value) AS object, status, expires_on IS NOT NULL AS ended
      FROM entities.relations WHERE id = ${relationId} FOR UPDATE`;
    if (!row) throw new RelationRefused("relation_missing");
    if (row.status !== "active" || (endedOn && row.ended)) throw new RelationRefused("already_closed");
    if (endedOn) await tx`UPDATE entities.relations SET expires_on = ${endedOn}::date, updated_at = now(), updated_by = ${actor} WHERE id = ${relationId}`;
    else
      await tx`UPDATE entities.relations SET status = 'revoked', revoked_at = now(), revoked_by = ${actor}, revoked_reason = ${reason},
        updated_at = now(), updated_by = ${actor} WHERE id = ${relationId}`;
    await audit(
      actor,
      endedOn ? "entities.relation.end" : "entities.relation.revoke",
      `entity:${row.entity_id}`,
      reason,
      { relationId, kind: row.kind, object: row.object },
      endedOn ? { expiresOn: endedOn } : { status: "revoked" },
      undefined,
      tx,
    );
  });
}
