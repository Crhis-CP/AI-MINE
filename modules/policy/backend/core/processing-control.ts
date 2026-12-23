/**
 * One document's processing: its own pause, and the guard every step writes under. A step that began on one archived
 * original, permission or pause state writes nothing once any of them has changed.
 */
import { audit } from "@amp/backend/admin/auth";
import { evaluateSourcePolicy } from "@amp/backend/admin/sources";
import { sql, type Tx } from "@amp/backend/db";
import { assertRuntimeControl, type RuntimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { assertOriginalPermissions, type readPolicyOriginal } from "./originals.ts";

export type PolicyOriginal = NonNullable<Awaited<ReturnType<typeof readPolicyOriginal>>>;
export class PolicyRunStaleError extends Error {}
export async function readProcessingControl(expressionId: string) {
  const [row] = await sql<{ version: number; paused: boolean }[]>`SELECT version,paused FROM policy.processing_controls WHERE expression_id=${expressionId}`;
  return row ?? null;
}
export async function processingControl(expressionId: string) {
  await sql`INSERT INTO policy.processing_controls(expression_id) VALUES(${expressionId}) ON CONFLICT DO NOTHING`;
  const [row] = await sql<{ version: number; paused: boolean }[]>`SELECT version,paused FROM policy.processing_controls WHERE expression_id=${expressionId}`;
  return row!;
}
export async function setPolicyProcessingPaused(expressionId: string, change: { expectedVersion: number; paused: boolean; reason: string; actor: string }) {
  if (!change.reason.trim() || !change.actor.trim()) throw new Error("Processing pause needs reason and actor");
  return sql.begin(async (tx) => {
    const [row] =
      await tx`UPDATE policy.processing_controls SET version=version+1,paused=${change.paused},reason=${change.reason},actor=${change.actor},updated_at=now()
      WHERE expression_id=${expressionId} AND version=${change.expectedVersion} RETURNING version`;
    if (!row) throw new PolicyRunStaleError("Processing control changed");
    await audit(
      change.actor,
      "policy.processing",
      `policy:${expressionId}`,
      change.reason,
      null,
      { paused: change.paused, version: row.version },
      undefined,
      tx,
    );
    return Number(row.version);
  });
}
export type OriginalRun = { snapshot: PolicyOriginal; expressionId: string; controlVersion: number; runtimeControl?: RuntimeControlSnapshot };
export async function withCurrentPolicyOriginal<T>(run: OriginalRun, action: (tx: Tx) => Promise<T>) {
  return sql.begin(async (tx) => {
    if (run.runtimeControl) await assertRuntimeControl(tx, run.runtimeControl);
    const s = run.snapshot;
    await assertOriginalPermissions(tx, s.sourceId, s.permissionVersion, s.manifest.resources, s.manifest.identity, true);
    for (const resource of s.resources) {
      const allowed = await evaluateSourcePolicy(
        {
          source_id: s.sourceId,
          expected_permission_version: s.permissionVersion,
          lane: "policy",
          capability: "external_model",
          resource: { url: resource.url, document_type: s.manifest.identity.documentType, attachment: resource.attachment },
        },
        undefined,
        tx,
      );
      if (allowed.decision !== "allow") throw new PolicyRunStaleError("Policy processing permission changed");
    }
    const [head] = await tx`SELECT current_revision_id FROM policy.expressions WHERE id=${run.expressionId} FOR SHARE`;
    const [control] = await tx`SELECT version,paused FROM policy.processing_controls WHERE expression_id=${run.expressionId} FOR SHARE`;
    if (head?.current_revision_id !== s.revisionId || control?.version !== run.controlVersion || control?.paused)
      throw new PolicyRunStaleError("Policy original or control changed");
    return action(tx);
  });
}
