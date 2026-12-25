import { sql } from "../db.ts";

/** Each source's last seven days of runs and its newest success, read per source from the index rather than from its whole history. */
export async function sourceTargetFetchEvidence(ids: string[]) {
  if (!ids.length) return [];
  return sql.begin(async (db) => {
    await db`SET LOCAL statement_timeout='2s'`;
    return db<{ source_id: string; ok: number; failed: number; latest: Date | null }[]>`
      SELECT s.source_id,week.ok,week.failed,newest.finished_at AS latest FROM unnest(${ids}::text[]) AS s(source_id)
      CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE status='ok')::int AS ok,count(*) FILTER(WHERE status='failed')::int AS failed
        FROM fetch_runs WHERE source_id=s.source_id AND started_at>=now()-interval '7 days') week
      LEFT JOIN LATERAL (SELECT finished_at FROM fetch_runs WHERE source_id=s.source_id AND status='ok' ORDER BY started_at DESC LIMIT 1) newest ON true`;
  });
}
