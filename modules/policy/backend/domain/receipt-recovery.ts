import { z } from "zod";
import { sql, type Db } from "@amp/backend/db";

/** What a stored policy call says of its document. The materials it names are files of an archive, not entries of a list. */
const Request = z.object({ lane: z.literal("policy"), usage_object: z.object({ kind: z.literal("policy"), id: z.string().min(1) }) });

/**
 * Called only inside an approved receipt release transaction. Its document goes on with its archived original at the step
 * it waits at, or from the first one: every step looks at the controls, the permission and a person's word before it pays.
 */
export async function resumePolicyAfterReceipt(request: unknown, db: Db = sql): Promise<boolean> {
  const parsed = Request.safeParse(request);
  if (!parsed.success) return false;
  const resumed = await db`UPDATE policy.material_workflows SET stage=CASE WHEN stage='acquire' THEN 'triage' ELSE stage END,status='pending',
    reason='请求核对过了，用存档接着处理',next_check_at=now(),updated_at=now()
    WHERE expression_id IN (SELECT id FROM policy.expressions WHERE version_id=${parsed.data.usage_object.id})
      AND status IN ('blocked_unknown','waiting_receipt') RETURNING material_id`;
  return resumed.length > 0;
}
