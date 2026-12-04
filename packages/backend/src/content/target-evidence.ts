import { sql } from "../db.ts";

export async function sourceTargetMaterialEvidence(ids: string[]) {
  if (!ids.length) return [];
  return sql.begin(async (db) => {
    await db`SET LOCAL statement_timeout='2s'`;
    return db<
      { source_id: string; materials: number; bodies: number; latest: Date | null; recent: number; recent_dated: number }[]
    >`SELECT source_id,count(*)::int AS materials,count(*) FILTER(WHERE body_status='ok')::int AS bodies,max(discovered_at) AS latest,
      count(*) FILTER(WHERE NOT backfill AND discovered_at>=now()-interval '7 days')::int AS recent,
      count(*) FILTER(WHERE NOT backfill AND discovered_at>=now()-interval '7 days' AND published_at IS NOT NULL)::int AS recent_dated
      FROM articles WHERE source_id=ANY(${ids}::text[]) GROUP BY source_id`;
  });
}
