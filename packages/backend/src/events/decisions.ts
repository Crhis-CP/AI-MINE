// What was decided about an article: every decision is kept, and one a person made wins over any rule or model.
import { resumeCompletedGroupingRecipe } from "../content/grouping.ts";
import type { Db } from "../db.ts";
import type { Relation } from "./relate.ts";

export type DecisionCandidate = { id: number; score: number; relation?: Relation; confidence?: number };

export async function recordDecision(
  db: Db,
  articleId: string,
  factId: number | null,
  storyId: number | null,
  verdict: string,
  candidates: DecisionCandidate[],
  receiptId: number | null,
  input?: { revision: number; manifest: unknown },
) {
  await db`INSERT INTO grouping_decisions (article_id,fact_id,story_id,verdict,candidates,receipt_id,input_revision,input_manifest)
    VALUES(${articleId},${factId},${storyId},${verdict},${db.json(candidates as never)},${receiptId},${input?.revision ?? null},${input ? db.json(input.manifest as never) : null})`;
}

/** A manual membership, or "keep standalone": either wins over any model decision. */
export async function manualDecision(db: Db, articleId: string): Promise<{ factId: number | undefined } | null> {
  const [manual] = await db<{ fact_id: number }[]>`SELECT fact_id FROM fact_articles WHERE article_id = ${articleId} AND manual LIMIT 1`;
  if (manual) return { factId: manual.fact_id };
  const [standalone] = await db`SELECT 1 FROM grouping_overrides WHERE article_id = ${articleId}`;
  return standalone ? { factId: undefined } : null;
}

/** A newly nominated archive needs the formal coverage path, while human grouping remains authoritative. */
export async function deferHistoricalSelection(articleId: string, revision: number, analysisHash: string, db: Db) {
  if (await manualDecision(db, articleId)) return false;
  const [decision] = await db<{ input_revision: number | null; verdict: string; input_manifest: Record<string, unknown> | null }[]>`
    SELECT input_revision,verdict,input_manifest FROM grouping_decisions WHERE article_id=${articleId} ORDER BY id DESC LIMIT 1`;
  const manifest = decision?.input_manifest;
  if (
    decision?.input_revision === revision &&
    decision.verdict === "historical" &&
    manifest?.materialRevision === revision &&
    manifest.analysisHash === analysisHash &&
    Array.isArray(manifest.reports) &&
    Array.isArray(manifest.candidates)
  )
    return false;
  // Only a model-free completion is resumed. An unproved paid pointer cannot admit a selected seat.
  // The existing pending sweep enqueues this CAS; the old decision and any paid receipt stay intact.
  await resumeCompletedGroupingRecipe({ id: articleId, revision, receipt_id: null }, db);
  return true;
}
