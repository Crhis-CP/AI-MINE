import { runtimeControlSnapshot, type RuntimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { sql, type Tx } from "@amp/backend/db";
import { readPolicyOriginal } from "../core/originals.ts";
import { processingControl, withCurrentPolicyOriginal, type PolicyOriginal } from "../core/processing-control.ts";
import { settlePolicyResponse } from "@amp/backend/providers/receipts";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import type { PolicyFulltextPlan } from "./processing-plan.ts";

export type FulltextRun = {
  id: string;
  plan: PolicyFulltextPlan;
  snapshot: PolicyOriginal;
  controlVersion: number;
  recipeHash: string;
  runtimeControl?: RuntimeControlSnapshot;
};
export async function withCurrentPolicyRun<T>(run: FulltextRun, action: (tx: Tx) => Promise<T>) {
  return withCurrentPolicyOriginal(
    { snapshot: run.snapshot, expressionId: run.plan.context.expressionId, controlVersion: run.controlVersion, runtimeControl: run.runtimeControl },
    action,
  );
}
export async function beginPolicyFulltext(snapshot: PolicyOriginal, plan: PolicyFulltextPlan, recipeHash: string): Promise<FulltextRun | null> {
  const runtimeControl = await runtimeControlSnapshot("policy", ["processing"]);
  if (runtimeControl.paused) return null;
  const control = await processingControl(plan.context.expressionId);
  if (control.paused) return null;
  const run = {
    id: sha256(stableJson([plan.manifestHash, recipeHash, control.version, snapshot.permissionVersion])),
    plan,
    snapshot,
    controlVersion: control.version,
    recipeHash,
    runtimeControl,
  };
  await withCurrentPolicyRun(run, async (tx) => {
    await tx`INSERT INTO policy.fulltext_runs(id,expression_id,revision_id,control_version,recipe_hash,plan)
      VALUES(${run.id},${plan.context.expressionId},${snapshot.revisionId},${control.version},${recipeHash},${tx.json(plan)}) ON CONFLICT DO NOTHING`;
  });
  return run;
}
/** Whether a run is still good for its document: a person's pause, once it is over, asks for a new one. */
export async function fulltextRunStands(runId: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM policy.fulltext_runs run JOIN policy.processing_controls control ON control.expression_id=run.expression_id
    WHERE run.id=${runId} AND run.control_version=control.version`;
  return rows.length > 0;
}
export async function assertPolicyRunCurrent(run: FulltextRun) {
  await withCurrentPolicyRun(run, async () => {});
}
export async function fulltextCheckpoints(run: FulltextRun) {
  return withCurrentPolicyRun(
    run,
    (tx) => tx<{ partId: string; sourceHash: string; candidate: unknown; receiptId: number; attemptId: string }[]>`
    SELECT part_id AS "partId",source_hash AS "sourceHash",candidate,receipt_id AS "receiptId",attempt_id AS "attemptId" FROM policy.fulltext_parts
    WHERE recipe_hash=${run.recipeHash} AND part_id IN ${tx(run.plan.parts.map((p) => p.partId))}`,
  );
}
export async function saveFulltextResponse(
  run: FulltextRun,
  receipt: { receiptId: number; attemptId: string | null },
  parts: { partId: string; sourceHash: string; candidate: unknown }[],
  allAccepted: boolean | null,
) {
  return withCurrentPolicyRun(run, async (tx) => {
    const settled = await settlePolicyResponse(tx, receipt, allAccepted);
    if (!settled) throw new Error("Policy response has no actual matching attempt");
    if (receipt.attemptId !== null)
      for (const part of parts)
        await tx`INSERT INTO policy.fulltext_parts(part_id,recipe_hash,source_hash,candidate,receipt_id,attempt_id)
        VALUES(${part.partId},${run.recipeHash},${part.sourceHash},${tx.json(part.candidate as never)},${receipt.receiptId},${receipt.attemptId}) ON CONFLICT DO NOTHING`;
    return true;
  });
}
export async function finishPolicyFulltext(run: FulltextRun, output: unknown, complete: boolean) {
  if (Buffer.byteLength(stableJson(output), "utf8") > 8 * 1024 * 1024) throw new Error("Policy output exceeds capacity");
  await withCurrentPolicyRun(run, async (tx) => {
    await tx`UPDATE policy.fulltext_runs SET status=${complete ? "program_validated" : "partial"},output=${tx.json(output as never)},updated_at=now() WHERE id=${run.id}`;
  });
}

/** A following policy stage must consume a current program-validated run, then validate its output contract. */
export async function readPolicyFulltextRun(runId: string) {
  const [row] = await sql<
    { id: string; expression_id: string; revision_id: string; control_version: number; recipe_hash: string; plan: PolicyFulltextPlan; output: unknown }[]
  >`
    SELECT id,expression_id,revision_id,control_version,recipe_hash,plan,output FROM policy.fulltext_runs WHERE id=${runId} AND status='program_validated'`;
  if (!row) return null;
  const snapshot = await readPolicyOriginal(row.expression_id);
  if (!snapshot || snapshot.revisionId !== row.revision_id || row.plan.revisionId !== row.revision_id || row.plan.context.expressionId !== row.expression_id)
    return null;
  const run: FulltextRun = { id: row.id, plan: row.plan, snapshot, controlVersion: row.control_version, recipeHash: row.recipe_hash };
  await assertPolicyRunCurrent(run);
  return { run, output: row.output };
}
