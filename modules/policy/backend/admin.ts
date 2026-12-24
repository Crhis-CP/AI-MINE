// 法规文书的后台控制 (TASK-0610): the operator's list of public policy documents, the two per-document controls and
// what was left out of each interpretation (TASK-1064). Readers honour `withdrawn` on every read (read.ts), so taking a
// document down needs no republication.
import type { z } from "zod";
import { sql } from "@amp/backend/db";
import { AdminPolicyDocument, AdminPolicyInterpretation, type AdminPolicyQuery, AdminPolicyPublicationChange } from "@amp/contracts/http/private";
import { leftOutCounts, leftOutOf } from "./pipeline/interpretation/left-out.ts";
import { setPolicyPublicationState } from "./publication/policies-publish.ts";

type Row = {
  id: string;
  withdrawn: boolean;
  publishing_paused: boolean;
  automatic_excluded: boolean;
  first_public_at: Date | null;
  updated_at: Date;
  card: { title?: string; original_title?: string } | null;
  native_expression_id: string | null;
};
/** The newest 201 documents that match, each with the title and the expression of its latest edition. */
async function matching({ id = null, state = "all", term = null }: { id?: string | null; state?: string; term?: string | null }): Promise<Row[]> {
  return sql<Row[]>`
    SELECT d.id,d.withdrawn,d.publishing_paused,d.automatic_excluded,d.first_public_at,d.updated_at,e.card,e.native_expression_id
    FROM publication.policy_documents d LEFT JOIN LATERAL (
      SELECT coalesce(complete_card,basic_card) AS card,native_expression_id FROM publication.policy_editions
      WHERE policy_id=d.id ORDER BY released_at DESC,id LIMIT 1) e ON true
    WHERE (${id}::text IS NULL OR d.id=${id})
      AND (${state}='all' OR (${state}='withdrawn' AND d.withdrawn) OR (${state}='paused' AND d.publishing_paused))
      AND (${term}::text IS NULL OR lower(d.id) LIKE ${term} OR lower(e.card->>'title') LIKE ${term} OR lower(e.card->>'original_title') LIKE ${term})
    ORDER BY d.updated_at DESC,d.id LIMIT 201`;
}
async function documents(rows: readonly Row[]) {
  const counts = await leftOutCounts(rows.flatMap((row) => row.native_expression_id ?? []));
  return rows.map((row) =>
    AdminPolicyDocument.parse({
      id: row.id,
      title: row.card?.title ?? null,
      original_title: row.card?.original_title ?? null,
      withdrawn: row.withdrawn,
      publishing_paused: row.publishing_paused,
      automatic_excluded: row.automatic_excluded,
      interpretation: counts.get(row.native_expression_id ?? "") ?? null,
      first_public_at: row.first_public_at?.toISOString() ?? null,
      updated_at: row.updated_at.toISOString(),
    }),
  );
}

/** The newest 200 documents that match; `total` is 201 when there are more. Beside them what the one asked for left out. */
export async function listAdminPolicies(query: z.infer<typeof AdminPolicyQuery>) {
  const term = query.q ? `%${query.q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%` : null;
  const rows = await matching({ state: query.state, term });
  const [asked] = query.doc ? await matching({ id: query.doc }) : [];
  const interpretation = asked?.native_expression_id ? await leftOutOf(asked.native_expression_id) : null;
  return {
    // 201 rows are read to know whether more exist; the page shows 200 and says so.
    items: await documents(rows.slice(0, 200)),
    total: rows.length,
    opened: interpretation && AdminPolicyInterpretation.parse({ id: asked!.id, ...interpretation }),
  };
}

/** Take one document down or put it back, or pause its further publication. Null when there is no such document. */
export async function changeAdminPolicyPublication(id: string, input: unknown, actor: string) {
  const change = AdminPolicyPublicationChange.parse(input);
  if (change.withdrawn === undefined && change.paused === undefined) throw Object.assign(new Error("须指明下架或暂停发布"), { statusCode: 400 });
  const [exists] = await sql`SELECT 1 FROM publication.policy_documents WHERE id=${id}`;
  if (!exists) return null;
  await setPolicyPublicationState(id, { ...change, actor });
  return (await documents(await matching({ id })))[0]!;
}
