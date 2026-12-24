/**
 * What did not stand up to the original in the interpretations that have finished, for the operator's page (TASK-1064).
 * Those made before then stood or fell as a whole: they left nothing out and are not listed.
 */
import { sql } from "@amp/backend/db";

/** How many statements of the newest interpretation of each expression stood up, and how many were left out. */
export async function leftOutCounts(expressions: readonly string[]): Promise<Map<string, { kept: number; dropped: number }>> {
  const rows = await sql<{ expression: string; kept: number; dropped: number }[]>`
    SELECT DISTINCT ON (f.expression_id) f.expression_id AS expression,jsonb_array_length(r.output->'dropped') AS dropped,
      CASE WHEN jsonb_typeof(r.output->'candidate'->'items')='array' THEN jsonb_array_length(r.output->'candidate'->'items') ELSE 0 END AS kept
    FROM policy.fulltext_runs f JOIN policy.interpretation_runs r ON r.fulltext_run_id=f.id
    WHERE f.expression_id=ANY(${[...expressions]}::text[]) AND jsonb_typeof(r.output->'dropped')='array'
    ORDER BY f.expression_id,r.updated_at DESC,r.id`;
  return new Map(rows.map(({ expression, kept, dropped }) => [expression, { kept, dropped }]));
}

/** The newest interpretation of one expression: how it ended, by which models, and what was left out of it and why. */
export async function leftOutOf(expression: string) {
  const [row] = await sql<
    {
      status: string;
      updated_at: Date;
      evidence: { reportedModel: string | null }[] | null;
      items: unknown[] | null;
      unread: string[] | null;
      dropped: { item: string; reason: string }[];
    }[]
  >`SELECT r.status,r.updated_at,r.output->'modelEvidence' AS evidence,r.output->'candidate'->'items' AS items,r.output->'candidate'->'unread' AS unread,
      r.output->'dropped' AS dropped
    FROM policy.fulltext_runs f JOIN policy.interpretation_runs r ON r.fulltext_run_id=f.id
    WHERE f.expression_id=${expression} AND jsonb_typeof(r.output->'dropped')='array' ORDER BY r.updated_at DESC,r.id LIMIT 1`;
  return row
    ? {
        status: row.status.replace("semantic_", ""),
        finished_at: row.updated_at.toISOString(),
        models: [...new Set((row.evidence ?? []).flatMap(({ reportedModel }) => reportedModel ?? []))].sort(),
        kept: row.items?.length ?? 0,
        unread: row.unread ?? [],
        dropped: row.dropped,
      }
    : null;
}
