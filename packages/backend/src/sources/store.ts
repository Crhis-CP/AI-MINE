// Reads of the sources table and the locks that hold a source still while something is stored for it. Changes an editor makes are in admin/sources.ts.
import { sql, type Db, type Tx } from "../db.ts";
import { sourceDateConfigHash } from "./config-keys.ts";
import type { SourceRow } from "./types.ts";
import { stableJson } from "../lib/ids.ts";

export class Conflict extends Error {
  code = "conflict";
}

/** Where a source publishes from and in which language; null when the source is unknown, null fields when not recorded. */
export async function readSourceProfile(sourceId: string, db: Db = sql): Promise<{ jurisdiction: string | null; language: string | null } | null> {
  const [row] = await db<{ jurisdiction: string | null; language: string | null }[]>`SELECT jurisdiction, language FROM sources WHERE id = ${sourceId}`;
  return row ?? null;
}

/** The sources on one business line (ADR-0016), for checks of one line that must not count the other line's material. */
export async function sourceIdsOnLane(lane: SourceRow["lane"]): Promise<string[]> {
  return (await sql<{ id: string }[]>`SELECT id FROM sources WHERE lane = ${lane}`).map((r) => r.id);
}

/** Each source's participation mode (editorial, hot_signal, isolated), for public reads that check many items at once. */
export async function sourceParticipationModes(ids: readonly string[], db: Db = sql): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db<{ id: string; participation_mode: string }[]>`SELECT id,participation_mode FROM sources WHERE id=ANY(${[...ids]}::text[])`;
  return new Map(rows.map((r) => [r.id, r.participation_mode]));
}

/** Scheduled processing recovery respects sources explicitly paused or archived by an editor. */
export async function activeNewsSourceIds(db: Db = sql, participation?: "editorial" | "hot_signal"): Promise<string[]> {
  return (
    await db<{ id: string }[]>`SELECT id FROM sources WHERE lane='news' AND enabled AND archived_at IS NULL
    AND (${participation ?? null}::text IS NULL OR participation_mode=${participation ?? null})`
  ).map((r) => r.id);
}

/** A current acquisition snapshot; it does not itself grant permission or hold a network-time lock. */
export async function readSourceDateContext(sourceId: string, db: Db = sql): Promise<SourceRow | null> {
  const [source] = await db<SourceRow[]>`SELECT id, name, kind, config, tier, participation_mode, lane, first_party,
    interval_minutes, enabled, cursor, fail_count, archived_at FROM sources WHERE id = ${sourceId}`;
  return source ?? null;
}

/** Caller holds the permission lock first. Configuration stays stable until the material commit. */
export async function lockSourceDateConfiguration(tx: Tx, sourceId: string, expectedHash: string): Promise<void> {
  const [source] = await tx<{ enabled: boolean; kind: SourceRow["kind"]; config: Record<string, unknown>; source_date_config_hash: string | null }[]>`
    SELECT enabled, kind, config, source_date_config_hash FROM sources WHERE id = ${sourceId} FOR UPDATE`;
  if (!source?.enabled || sourceDateConfigHash(source.kind, source.config) !== expectedHash) throw new Conflict("Stale source date configuration");
  // Existing sources acquire their deterministic identity without inventing a date or a permission.
  if (source.source_date_config_hash === null) await tx`UPDATE sources SET source_date_config_hash = ${expectedHash} WHERE id = ${sourceId}`;
  else if (source.source_date_config_hash !== expectedHash) throw new Conflict("Stale source date configuration");
}

/** A policy observation is accepted only against the still-current explicit source configuration. */
export async function lockPolicySourceConfiguration(tx: Tx, expected: Pick<SourceRow, "id" | "kind" | "config">) {
  const [row] = await tx`SELECT kind,config,lane,enabled FROM sources WHERE id=${expected.id} FOR SHARE`;
  if (row?.lane !== "policy" || !row.enabled || row.kind !== expected.kind || stableJson(row.config) !== stableJson(expected.config))
    throw new Error("Policy source configuration changed or paused");
}

/** Acquisition reports success through the sources-owned port, within its original control transaction. */
export async function recordSourceCollectionSuccess(sourceId: string, cursor: Record<string, unknown>, db: Db) {
  await lockSourceCollectionActive(db as Tx, sourceId);
  await db`UPDATE sources SET last_fetch_at=now(),last_ok_at=now(),fail_count=0,last_error=NULL,health='ok',cursor=${db.json(cursor as never)},updated_at=now(),
   next_fetch_at=now()+make_interval(mins=>interval_minutes) WHERE id=${sourceId}`;
}

export class SourceCollectionPaused extends Conflict {}

/** The SHARE lock conflicts with pause/archive UPDATE and remains held until the material/cursor commit. */
export async function lockSourceCollectionActive(tx: Tx, sourceId: string) {
  await tx`SELECT pg_advisory_xact_lock_shared(23621, hashtext(${sourceId}))`;
  const [source] = await tx<{ enabled: boolean; archived_at: Date | null }[]>`SELECT enabled,archived_at FROM sources WHERE id=${sourceId} FOR SHARE`;
  if (!source?.enabled || source.archived_at) throw new SourceCollectionPaused("信源已暂停或归档，当前采集结果不再入库。");
}

/** Archive fences all collection writes, including material without a source-date observation. */
export async function lockSourceNotArchived(tx: Tx, sourceId: string) {
  const [source] = await tx<{ archived_at: Date | null }[]>`SELECT archived_at FROM sources WHERE id=${sourceId} FOR SHARE`;
  if (!source || source.archived_at) throw new Conflict("信源已归档，当前采集结果不再入库。");
}

/** Scheduler wait does not count as a fetch success/failure or change source enablement. */
export async function deferSourceFetch(sourceId: string, retryAt: Date) {
  await sql`UPDATE sources SET next_fetch_at=${retryAt} WHERE id=${sourceId} AND enabled`;
}

/** Explicit source choices for model routing; contains no connection or permission secrets. */
export async function modelFallbackSources(db: Db = sql) {
  return db<{ id: string; name: string; lane: "news" | "policy" }[]>`SELECT id,name,lane FROM sources ORDER BY lane,name,id`;
}

export type SourceDateConfigurationRow = Pick<SourceRow, "lane" | "kind" | "config"> & { source_date_config_hash: string | null };
export const sourceDateConfigurationOf = (row: SourceDateConfigurationRow) => ({
  lane: row.lane,
  storedConfigHash: row.source_date_config_hash,
  configHash: row.source_date_config_hash === sourceDateConfigHash(row.kind, row.config) ? row.source_date_config_hash : null,
});
export async function sourceDateConfiguration(sourceId: string, db: Db = sql) {
  const [row] = await db<SourceDateConfigurationRow[]>`SELECT lane,kind,config,source_date_config_hash FROM sources WHERE id=${sourceId}`;
  return row ? sourceDateConfigurationOf(row) : null;
}

/** Private audit scope reads identities/names only and never source configuration or permissions. */
export async function newsAuditSourceNames(db: Db) {
  return db<{ id: string; name: string }[]>`SELECT id,name FROM sources WHERE lane='news'`;
}
