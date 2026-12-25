import { STALE_ON_DISCOVERY_MS } from "./timeline.ts";
import type { NewsGroupingDiagnostic } from "@amp/contracts/http/private";
import { sql, type Db } from "../db.ts";
import type { SourceEditorialResumeMarker } from "./materials.ts";

export const EDITORIAL_RESUME_PENDING = "source_mode:hot_signal_to_editorial";

/** Only the source owner's real mode-change transaction records this intent; pauses retain it. */
export const markSourceEditorialResume: SourceEditorialResumeMarker = async (sourceId, db) => {
  const changed = await db`UPDATE articles SET processing_error=${EDITORIAL_RESUME_PENDING}
    WHERE source_id=${sourceId} AND processing_state='skipped' AND processing_error IS NULL`;
  return changed.count;
};

export interface MaterialGroupingState {
  id: string;
  revision: number;
  source_date_version: number;
  grouping_status: "pending" | "complete" | "failed";
  grouping_input_revision: number | null;
  selection_adds_value: boolean | null;
  selection_value_reason: string | null;
}

/** Called within the caller's membership/control transaction; no second database connection. */
export async function readMaterialGrouping(articleId: string, db: Db = sql) {
  const [row] = await db<MaterialGroupingState[]>`SELECT id,revision,source_date_version,grouping_status,grouping_input_revision,
    selection_adds_value,selection_value_reason FROM articles WHERE id=${articleId} FOR UPDATE`;
  return row ? { ...row, source_date_version: Number(row.source_date_version) } : null;
}

export async function beginMaterialGrouping(articleId: string, revision: number, force = false, db: Db = sql) {
  const changed = await db`UPDATE articles SET grouping_status='pending',grouping_input_revision=NULL,
    grouping_receipt_id=NULL,grouping_error=NULL,selection_adds_value=NULL,selection_value_reason=NULL,grouped_at=NULL
    WHERE id=${articleId} AND revision=${revision}
      AND (${force} OR grouping_status<>'complete' OR grouping_input_revision IS DISTINCT FROM revision)`;
  return changed.count === 1;
}

export async function completeMaterialGrouping(
  articleId: string,
  revision: number,
  selection: { addsValue: boolean; reason: string },
  receiptId: number | null,
  db: Db = sql,
) {
  if (typeof selection.addsValue !== "boolean" || !selection.reason.trim()) throw new Error("Grouping requires an explicit value decision");
  const changed = await db`UPDATE articles SET grouping_status='complete',grouping_input_revision=${revision},
    grouping_receipt_id=${receiptId},grouping_error=NULL,selection_adds_value=${selection.addsValue},
    selection_value_reason=${selection.reason.trim().slice(0, 400)},grouped_at=now()
    WHERE id=${articleId} AND revision=${revision} AND grouping_status='pending'`;
  return changed.count === 1;
}

export async function failMaterialGrouping(
  articleId: string,
  revision: number,
  failure: { waiting: boolean; receiptId: number | null; error: string },
  db: Db = sql,
) {
  const changed = await db`UPDATE articles SET grouping_status=${failure.waiting ? "pending" : "failed"},
    grouping_input_revision=${revision},grouping_receipt_id=${failure.receiptId},grouping_error=${failure.error.slice(0, 2000)},
    selection_adds_value=NULL,selection_value_reason=NULL,grouped_at=NULL
    WHERE id=${articleId} AND revision=${revision} AND grouping_status<>'complete'`;
  return changed.count === 1;
}

/** Only the known rejected grouping answer is eligible; input revisions and other failures stay untouched. */
export async function failedGroupingRecipeInputs(sourceIds: string[], queuedIds: string[], db: Db) {
  return db<{ id: string; revision: number; receipt_id: string }[]>`SELECT id,revision,grouping_receipt_id::text AS receipt_id FROM articles
    WHERE source_id=ANY(${sourceIds}::text[]) AND id<>ALL(${queuedIds}::text[])
      AND processing_state IN ('analyzed','blocked') AND grouping_status='failed' AND grouping_input_revision=revision
      AND grouping_receipt_id IS NOT NULL
      AND grouping_error LIKE '%Every candidate and any unknown query scope require an explicit answer%'
    ORDER BY created_at,id`;
}

/** A changed recipe may resume this exact failure; queueing and this CAS share the recovery transaction. */
export async function resumeGroupingRecipeFailure(input: { id: string; revision: number; receipt_id: string }, db: Db) {
  const changed = await db`UPDATE articles SET grouping_status='pending',grouping_retry_at=NULL
    WHERE id=${input.id} AND revision=${input.revision} AND grouping_input_revision=${input.revision}
      AND grouping_status='failed' AND grouping_receipt_id=${input.receipt_id}
      AND grouping_error LIKE '%Every candidate and any unknown query scope require an explicit answer%'`;
  return changed.count === 1;
}

/** Current completions in the repair window, without material text or historic revisions. */
export async function completedGroupingRecipeInputs(sourceIds: string[], queuedIds: string[], db: Db) {
  return db<{ id: string; source_id: string; revision: number; receipt_id: string | null; historical: boolean }[]>`
    SELECT id,source_id,revision,grouping_receipt_id::text AS receipt_id,
      (backfill AND (published_at IS NULL OR discovered_at-published_at>make_interval(secs=>${STALE_ON_DISCOVERY_MS / 1000}))) AS historical FROM articles
    WHERE source_id=ANY(${sourceIds}::text[]) AND id<>ALL(${queuedIds}::text[])
      AND processing_state IN ('analyzed','blocked') AND grouping_status='complete' AND grouping_input_revision=revision
      AND discovered_at>now()-interval '14 days'`;
}

/** Keep the old answer and analysis intact while atomically scheduling a review of this exact completion. */
export async function resumeCompletedGroupingRecipe(input: { id: string; revision: number; receipt_id: string | null }, db: Db) {
  const changed = await db`UPDATE articles SET grouping_status='pending',grouping_retry_at=NULL
    WHERE id=${input.id} AND revision=${input.revision} AND grouping_input_revision=${input.revision}
      AND processing_state IN ('analyzed','blocked') AND grouping_status='complete' AND grouping_receipt_id IS NOT DISTINCT FROM ${input.receipt_id}::bigint`;
  return changed.count === 1;
}

/** Claim a bounded, fair batch; enqueue in this same transaction so a crash cannot lose the work. */
export async function claimPendingGrouping(
  sourceIds: string[],
  limit: number,
  db: Db,
  queuedIds: string[] = [],
  signalSourceIds: string[] = [],
  recentCandidateIds: string[] = [],
) {
  const size = Math.max(1, Math.min(limit, 100));
  // Keep an oldest-first share even while recent public nominations continuously arrive.
  return db<{ id: string; revision: number; grouping_receipt_id: number | null; signal_only: boolean }[]>`
    WITH oldest AS (
      SELECT id FROM articles m WHERE grouping_status='pending'
        AND ((source_id=ANY(${sourceIds}::text[]) AND processing_state IN ('analyzed','blocked'))
          OR (source_id=ANY(${signalSourceIds}::text[]) AND processing_state='skipped'
            AND (NOT backfill OR discovered_at-published_at <= make_interval(secs=>${STALE_ON_DISCOVERY_MS / 1000}))))
        AND (grouping_retry_at IS NULL OR grouping_retry_at<=now())
        AND id <> ALL(${queuedIds}::text[])
      ORDER BY grouping_retry_at NULLS FIRST,created_at,id LIMIT ${Math.max(1, Math.floor(size / 5))} FOR UPDATE SKIP LOCKED
    ), recent AS (
      SELECT id FROM articles m WHERE grouping_status='pending'
        AND ((source_id=ANY(${sourceIds}::text[]) AND processing_state IN ('analyzed','blocked'))
          OR (source_id=ANY(${signalSourceIds}::text[]) AND processing_state='skipped'
            AND (NOT backfill OR discovered_at-published_at <= make_interval(secs=>${STALE_ON_DISCOVERY_MS / 1000}))))
        AND (grouping_retry_at IS NULL OR grouping_retry_at<=now())
        AND id <> ALL(${queuedIds}::text[])
        AND NOT EXISTS(SELECT 1 FROM oldest WHERE oldest.id=m.id)
      ORDER BY (id=ANY(${recentCandidateIds}::text[])) DESC,grouping_retry_at NULLS FIRST,created_at,id
      LIMIT ${size}-(SELECT count(*) FROM oldest) FOR UPDATE SKIP LOCKED
    ), due AS (SELECT id FROM oldest UNION ALL SELECT id FROM recent)
    UPDATE articles a SET grouping_retry_at=now()+interval '10 minutes' FROM due WHERE a.id=due.id
      RETURNING a.id,a.revision,a.grouping_receipt_id,(a.source_id=ANY(${signalSourceIds}::text[])) AS signal_only`;
}

/** Automatic event evidence must already be confirmed for this material revision. */
export async function confirmedGroupingMaterials(ids: string[], db: Db = sql) {
  if (!ids.length) return [];
  return db<{ id: string; revision: number }[]>`SELECT id,revision FROM articles WHERE id=ANY(${ids}::text[])
    AND grouping_status='complete' AND grouping_input_revision=revision`;
}

/** Reader-safe versions only; private processing state, text and receipts are never loaded here. */
export async function publicMaterialVersions(ids: string[], db: Db = sql) {
  if (!ids.length) return [];
  return db<
    { id: string; revision: number; source_date_version: string }[]
  >`SELECT id,revision,source_date_version::text FROM articles WHERE id=ANY(${ids}::text[])`;
}

/** Private read-only diagnostics. Old timestamps or decisions for another revision are not confirmation. */
export async function materialGroupingDiagnostic(
  articleId: string,
  nomination: { revision: number; candidate: boolean | null },
  db: Db = sql,
): Promise<NewsGroupingDiagnostic | null> {
  const [row] = await db<(MaterialGroupingState & { grouping_receipt_id: number | null; grouping_error: string | null })[]>`
    SELECT id,revision,source_date_version,grouping_status,grouping_input_revision,selection_adds_value,selection_value_reason,grouping_receipt_id,grouping_error
    FROM articles WHERE id=${articleId}`;
  if (!row) return null;
  const current = row.grouping_input_revision === row.revision;
  const complete = current && row.grouping_status === "complete" && row.selection_adds_value !== null && !!row.selection_value_reason?.trim();
  return {
    materialRevision: row.revision,
    inputRevision: row.grouping_input_revision,
    status: complete ? "complete" : current && row.grouping_status === "failed" ? "failed" : "pending",
    selectionCandidate: nomination.revision === row.revision ? nomination.candidate : null,
    addsValue: complete ? row.selection_adds_value : null,
    reason: complete ? row.selection_value_reason : null,
    receiptId: current && row.grouping_receipt_id ? Number(row.grouping_receipt_id) : null,
    error: current ? row.grouping_error : null,
  };
}

export const manualProcessingExclusions: ManualProcessingExclusionsReader = async (articleIds, db) => {
  if (!articleIds.length) return [];
  const rows = await db<{ article_id: string }[]>`SELECT o.article_id FROM editorial_overrides o
    WHERE o.article_id=ANY(${articleIds}::text[]) AND (
      o.visibility IN ('withdrawn','summary-only') OR
      ((o.fields<>'{}'::jsonb OR o.manual_revision_id IS NOT NULL) AND
       (o.manual_revision_id IS NULL OR coalesce((SELECT state FROM editorial.manual_revision_events
        WHERE revision_id=o.manual_revision_id ORDER BY id DESC LIMIT 1),'active') NOT IN ('superseded','withdrawn'))))`;
  return rows.map((row) => row.article_id);
};

/** Same-transaction IDs with current manual content/revision or visibility controls; no private contents leave this port. */
export type ManualProcessingExclusionsReader = (articleIds: string[], db: Db) => Promise<string[]>;
