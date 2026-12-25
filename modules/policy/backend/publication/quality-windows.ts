import type { Db } from "@amp/backend/db";
import { sql } from "@amp/backend/db";

/**
 * What the reader pages ask before they show a full interpretation. It is written together with the release behind it:
 * one the Owner signed (domain/quality.ts), or one a passed exam gave (pipeline/exam/releases.ts).
 */
export async function recordPolicyQualityWindow(
  id: string,
  validUntil: string,
  revoked: boolean,
  db: Db = sql,
  bindingVersion: string | null = null,
  issuedBy: "owner" | "exam" = "owner",
) {
  await db`INSERT INTO publication.policy_quality_windows(id,valid_until,revoked,binding_version,issued_by) VALUES(${id},${validUntil},${revoked},${bindingVersion},${issuedBy})
 ON CONFLICT(id) DO UPDATE SET valid_until=EXCLUDED.valid_until,revoked=EXCLUDED.revoked`;
  // What readers and agents are shown changes with it.
  await db`UPDATE publication.read_watermarks SET version=version+1,withdrawal_version=withdrawal_version+1 WHERE lane='policy'`;
}

/** Of these materials, those whose document a person has taken down or whose publication they have stopped, and which of the two. */
export async function stoppedByPerson(materialIds: readonly string[], db: Db = sql): Promise<ReadonlyMap<string, "withdrawn" | "paused">> {
  if (!materialIds.length) return new Map();
  const rows = await db<{ material: string; withdrawn: boolean }[]>`SELECT named.internal_id AS material,document.withdrawn
    FROM publication.policy_ids named JOIN publication.policy_documents document ON document.id=named.public_id
    WHERE named.kind='material' AND named.internal_id=ANY(${[...materialIds]}::text[]) AND (document.withdrawn OR document.publishing_paused)`;
  return new Map(rows.map(({ material, withdrawn }) => [material, withdrawn ? "withdrawn" : "paused"]));
}

/** The newest page a revision of a document has. */
export interface NewestPage {
  expression: string;
  revision: string;
  /** What its full interpretation is shown under now, and who gave that; null where only the basic facts are shown. */
  under: string | null;
  given_by: "owner" | "exam" | null;
  /** Whether nothing of it is shown, because the gate or the 初筛 has it as none of ours. */
  held: boolean;
}
/** The newest page of every revision of these documents that has one. */
export async function newestPages(expressions: readonly string[], db: Db = sql): Promise<NewestPage[]> {
  if (!expressions.length) return [];
  return db<NewestPage[]>`SELECT DISTINCT ON (edition.native_expression_id,edition.native_revision_id) edition.native_expression_id AS expression,
      edition.native_revision_id AS revision,standing.id AS under,standing.issued_by AS given_by,document.instrument_gate_hold IS NOT NULL AS held
    FROM publication.policy_editions edition JOIN publication.policy_documents document ON document.id=edition.policy_id
    LEFT JOIN publication.policy_quality_windows standing ON standing.id=edition.quality_id AND NOT standing.revoked AND standing.valid_until>now()
    WHERE edition.native_expression_id=ANY(${[...expressions]}::text[])
    ORDER BY edition.native_expression_id,edition.native_revision_id,edition.released_at DESC,edition.id DESC`;
}
