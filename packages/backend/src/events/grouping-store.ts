// The writes of event grouping that the engine being replaced (group.ts) and the new pipeline (pipeline/events) both
// make: a grouping decision, a story's heat signal, the end of a grouping run, the manual decision that wins over any
// rule or model, and the withdrawal capture that runs before a membership changes. They stay
// when group.ts is deleted (TASK-0742).
import { completeMaterialGrouping, readMaterialGrouping } from "../content/grouping.ts";
import type { Db, Tx } from "../db.ts";
import { groupingAnalysisHash, readGroupingAnalysis } from "../enrichment/records.ts";
import { participantIdentity, sourceParticipants, type SourceParticipant } from "../sources/participants.ts";
import type { SelectionValue } from "./relate.ts";
import { captureEventWithdrawal } from "./withdrawal-capture.ts";

export function participantKey(source: SourceParticipant): string {
  return participantIdentity(source);
}

export async function recordSignal(db: Db, storyId: number, articleId: string, source: { id: string }, kind: "editorial" | "signal", observedAt: Date) {
  const [identity] = await sourceParticipants([source.id], db);
  const participant = participantKey(identity ?? source);
  await db`
    INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
    VALUES (${storyId}, ${articleId}, ${participant}, ${source.id}, ${kind}, ${observedAt})
    ON CONFLICT (story_id, article_id) DO UPDATE SET participant_key=EXCLUDED.participant_key
    WHERE story_signals.participant_key<>EXCLUDED.participant_key`;
  await captureEventWithdrawal(db, articleId);
  await db`UPDATE stories SET latest_at = GREATEST(coalesce(latest_at, ${observedAt}), ${observedAt}),
              first_report_at = LEAST(coalesce(first_report_at, ${observedAt}), ${observedAt}), updated_at = now()
            WHERE id = ${storyId}`;
}

export class GroupingSupersededError extends Error {}
export interface GroupRunInput {
  revision: number;
  dateVersion: number;
  requestStamp: string | null;
}
export async function regroupStamp(articleId: string, db: Db) {
  const [row] = await db<{ stamp: string }[]>`SELECT extract(epoch from requested_at)::text AS stamp FROM regroup_pending WHERE article_id=${articleId}`;
  return row?.stamp ?? null;
}
export async function assertGroupingInput(articleId: string, input: GroupRunInput, db: Db, analysisHash?: string) {
  const current = await readMaterialGrouping(articleId, db);
  if (
    !current ||
    current.revision !== input.revision ||
    current.source_date_version !== input.dateVersion ||
    (await regroupStamp(articleId, db)) !== input.requestStamp
  )
    throw new GroupingSupersededError("归组材料或重新归组请求已经变化");
  if (analysisHash !== undefined && groupingAnalysisHash(await readGroupingAnalysis(articleId, input.revision, db)) !== analysisHash)
    throw new GroupingSupersededError("归组使用的内容分析已经变化");
  return current;
}
export async function finishGroupingTx(tx: Tx, articleId: string, input: GroupRunInput, selection: SelectionValue, receiptId: number | null) {
  await completeMaterialGrouping(articleId, input.revision, selection, receiptId, tx);
  if (input.requestStamp !== null)
    await tx`DELETE FROM regroup_pending WHERE article_id=${articleId} AND extract(epoch from requested_at)::text=${input.requestStamp}`;
}
