import { sql, type Db } from "../db.ts";
import { entityIdentity } from "../editorial/vocabulary.ts";

export interface SourceParticipant {
  id: string;
  owner_entity_id?: string | null;
  lane?: string;
  participation_mode?: string;
}
/**
 * Press-release distribution services (PR Newswire, GlobeNewswire, Business Wire …) carry an issuer's own release, so
 * they are not an independent voice on an event (TASK-0931). Matched on the owner and the name, which every source has.
 */
const PRESS_WIRE = /\b(?:pr ?newswire|globe ?newswire|business ?wire|access ?(?:news)?wire|newsfile|miningnewswire|cision)\b/i;
export function isPressWire(source: { name?: string | null; owner_entity_id?: string | null }): boolean {
  return PRESS_WIRE.test(`${source.owner_entity_id ?? ""} ${source.name ?? ""}`.replace(/[-_]/g, " "));
}
/** Explicit source ownership groups multiple entry points; an unknown owner is never guessed from a headline. */
export function participantIdentity(source: SourceParticipant): string {
  const owner = source.owner_entity_id?.normalize("NFKC").trim();
  return owner ? `owner:${entityIdentity(owner) ?? owner.toLowerCase().replace(/\s+/g, " ")}` : `source:${source.id}`;
}
export async function sourceParticipants(ids: string[], db: Db = sql) {
  if (!ids.length) return [];
  return db<
    (SourceParticipant & { name: string; tier: string; created_at: Date; first_party: boolean })[]
  >`SELECT id,name,tier,created_at,owner_entity_id,lane,participation_mode,first_party FROM sources WHERE id=ANY(${ids}::text[])`;
}

/** Safe source projection for public participation checks; never reads owners, tiers, configuration or keys. */
export async function publicParticipationSources(ids: string[]) {
  if (!ids.length) return [];
  return sql<
    { id: string; lane: string; participation_mode: string; enabled: boolean; kind: string; last_ok_at: Date | null; interval_minutes: number }[]
  >`SELECT id,lane,participation_mode,enabled,kind,last_ok_at,interval_minutes FROM sources WHERE id=ANY(${ids}::text[])`;
}
