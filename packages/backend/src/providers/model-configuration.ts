// Which model a step uses now, as an identity to compare: what was approved for one configuration does not hold for another.
import { registeredModelId, connectionRow, modelConfigurationHash, modelRegistryLock } from "./model-registry.ts";
import { sql, type Db } from "../db.ts";
import { capabilities as declaredCapabilities, modelSources } from "./capabilities.ts";
import { environmentModelMetadata } from "./model-presets.ts";

/** Canonical identity only; no credential, connection-test or Owner-quality assertion. */
export type ModelConfigurationIdentity = { key: string; service: string | null; requestedModel: string | null; configuration_hash: string | null };

export async function modelConfigurationIdentity(key: string, db: Db = sql): Promise<ModelConfigurationIdentity> {
  if (db === sql) return sql.begin((tx) => modelConfigurationIdentity(key, tx));
  await modelRegistryLock(db);
  const id = registeredModelId(key);
  if (id) {
    const row = await connectionRow(id, db);
    return { key, service: key, requestedModel: row.config.model, configuration_hash: modelConfigurationHash(row.config) };
  }
  const configured = environmentModelMetadata(key);
  return { key, service: configured?.service ?? null, requestedModel: configured?.model || null, configuration_hash: configured?.configuration_hash ?? null };
}

export async function currentModelConfiguration(capability: string, db: Db = sql): Promise<ModelConfigurationIdentity> {
  if (!Object.hasOwn(declaredCapabilities(), capability)) throw Object.assign(new Error("unknown capability"), { statusCode: 400 });
  if (db === sql) return sql.begin((tx) => currentModelConfiguration(capability, tx));
  await modelRegistryLock(db);
  return modelConfigurationIdentity((await modelSources(db))[capability]!.model, db);
}

export type StoredBackup = {
  capability: string;
  revision: number;
  primary_model: string;
  primary_configuration_hash: string | null;
  backup_model: string | null;
  backup_configuration_hash: string | null;
  backup_connection_revision: number | null;
  approval_kind: "selection" | "policy" | "capability" | null;
  approval_id: string | null;
  source_ids: string[];
  blocked_reason: string | null;
};

export async function readStoredBackup(capability: string, db: Db = sql) {
  const [r] = await db<
    StoredBackup[]
  >`SELECT capability,revision,primary_model,primary_configuration_hash,backup_model,backup_configuration_hash,backup_connection_revision,approval_kind,approval_id,source_ids,coalesce(r.blocked_reason,(SELECT x.blocked_reason FROM ai.model_fallback_resolutions x WHERE x.capability=r.capability AND x.route_revision=r.revision AND x.backup_model=r.backup_model AND x.backup_configuration_hash=r.backup_configuration_hash AND x.blocked_reason IS NOT NULL ORDER BY x.updated_at DESC LIMIT 1)) AS blocked_reason FROM ai.model_fallback_routes r WHERE capability=${capability}`;
  return r ?? null;
}

/** Assigned backup configurations have the same edit/disable protection as their primary counterparts. */
export async function hasAssignedBackup(key: string, db: Db = sql) {
  const [r] = await db`SELECT capability FROM ai.model_fallback_routes WHERE backup_model=${key} LIMIT 1`;
  return !!r;
}
