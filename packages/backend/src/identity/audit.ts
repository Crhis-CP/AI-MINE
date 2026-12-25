// The trail of every manual change: who, when, what, why. Answers about it never include what was recorded, unless they say so.
import { identitySql as sql, type Db } from "../db.ts";

/** Every manual change: who, when, what, why. */
export async function audit(
  actor: string,
  action: string,
  subject: string | null,
  reason: string | null,
  before: unknown,
  after: unknown,
  requestId?: string,
  db: Db = sql,
) {
  await db`INSERT INTO audit_log (actor, action, subject, reason, before, after, request_id)
            VALUES (${actor}, ${action}, ${subject}, ${reason}, ${before === null || before === undefined ? null : db.json(before as never)},
                    ${after === null || after === undefined ? null : db.json(after as never)}, ${requestId ?? null})`;
}

/** A bounded existence check for a trusted, named owner decision; never returns audit payloads. */
export async function auditActionExists(actor: string, action: string, db: Db = sql) {
  const [row] = await db`SELECT 1 FROM audit_log WHERE actor=${actor} AND action=${action} LIMIT 1`;
  return !!row;
}

/** Read only this actor's matching command result; used inside the caller's serialized mutation. */
export async function previousAuditedCommand(actor: string, action: string, subject: string, requestId: string, db: Db = sql) {
  const [row] = await db<{ after: unknown }[]>`SELECT after FROM audit_log
    WHERE actor=${actor} AND action=${action} AND subject=${subject} AND request_id=${requestId} ORDER BY id DESC LIMIT 1`;
  return row ? { result: row.after } : null;
}

/** The request ids of this actor's `action` records on these subjects. */
export async function auditedRequests(actor: string, action: string, subjects: string[], db: Db = sql): Promise<Set<string | null>> {
  const rows = await db<{ request_id: string | null }[]>`SELECT request_id FROM audit_log
    WHERE subject=ANY(${subjects}::text[]) AND actor=${actor} AND action=${action}`;
  return new Set(rows.map((row) => row.request_id));
}

/** How many of this actor's `action` records a subject has since its latest `since` record; never returns payloads. */
export async function auditedCommandsSince(actor: string, action: string, subject: string, since: string, db: Db = sql): Promise<number> {
  const [row] = await db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log
    WHERE subject=${subject} AND actor=${actor} AND action=${action}
      AND id > coalesce((SELECT max(id) FROM audit_log WHERE subject=${subject} AND actor=${actor} AND action=${since}), 0)`;
  return row?.n ?? 0;
}

/** Who last changed this field of a subject, and when; never returns payloads. */
export async function lastChangeOf(subject: string, field: string, db: Db = sql): Promise<{ actor: string; at: Date } | null> {
  const [row] = await db<{ actor: string; at: Date }[]>`SELECT actor,created_at AS at FROM audit_log
    WHERE subject=${subject} AND after->${field} IS NOT NULL ORDER BY id DESC LIMIT 1`;
  return row ?? null;
}

/** Model settings read their own switch history through the audit owner. */
export async function modelSwitchHistory() {
  return sql<{ at: Date; actor: string; subject: string; reason: string | null; before: unknown; after: unknown }[]>`
    SELECT created_at AS at,actor,subject,reason,before,after FROM audit_log
    WHERE action='models.switch' ORDER BY created_at DESC LIMIT 30`;
}

/** Health reports need only the repair time, never audit payloads. */
export async function presentationRefreshTimes(articleIds: string[]) {
  if (!articleIds.length) return [];
  return sql<{ subject: string; at: Date }[]>`SELECT subject,max(created_at) AS at FROM audit_log
    WHERE action='content.presentation.updated' AND subject=ANY(${articleIds.map((id) => `content:${id}`)}::text[]) GROUP BY subject`;
}
