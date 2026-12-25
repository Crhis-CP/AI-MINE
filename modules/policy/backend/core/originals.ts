import { runtimeControlSnapshot, assertRuntimeControl, type RuntimeControlSnapshot } from "@amp/backend/operations/lane-controls";
// Private acquisition snapshots. They never confer identity, extraction or publication approval.
import { createHash } from "node:crypto";
import { evaluateSourcePolicy, lockCurrentSourcePolicies } from "@amp/backend/sources/permission-store";
import { type Db, sql, type Tx } from "@amp/backend/db";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { acquisitionState, PolicyOriginalInput } from "./types.ts";

const digest = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");
type Resource = Omit<PolicyOriginalInput["resources"][number], "body"> & { sha256: string | null; bytes: number };
type Manifest = { officialTitle: string; identity: PolicyOriginalInput["identity"]; catalogueClosed: boolean; state: string; resources: Resource[] };

export async function assertOriginalPermissions(
  tx: Tx,
  sourceId: string,
  permissionVersion: number,
  resources: Resource[],
  identity: Manifest["identity"],
  read = false,
) {
  await lockCurrentSourcePolicies(tx, [{ sourceId, permissionVersion }]);
  for (const resource of [{ url: identity.officialUrl, attachment: false, sha256: null }, ...resources]) {
    const capabilities = ["store_metadata", ...(resource.sha256 ? ["store_fulltext", ...(read ? ["process_locally"] : [])] : [])] as const;
    for (const capability of capabilities) {
      const decision = await evaluateSourcePolicy(
        {
          source_id: sourceId,
          expected_permission_version: permissionVersion,
          lane: "policy",
          capability,
          resource: { url: resource.url, document_type: identity.documentType, attachment: resource.attachment },
        },
        undefined,
        tx,
      );
      if (decision.decision !== "allow") throw new Error(`Policy original permission denied: ${capability}`);
    }
  }
}

/** Whether the source, under the permission an original was taken with, allows this public use of every one of these. */
export async function sourceAllows(
  { sourceId, permissionVersion }: { sourceId: string; permissionVersion: number },
  capability: "public_excerpt" | "public_summary" | "public_original_fulltext" | "public_translation",
  resources: readonly { url: string; document_type: string | null; attachment: boolean }[],
  db?: Db,
): Promise<boolean> {
  for (const resource of resources) {
    const input = { source_id: sourceId, expected_permission_version: permissionVersion, lane: "policy", capability, resource };
    if ((await evaluateSourcePolicy(input, undefined, db)).decision !== "allow") return false;
  }
  return true;
}

type IdentityInput = Pick<PolicyOriginalInput, "identity" | "sourceId" | "versionKey" | "language" | "kind">;
function originalIdentity(value: IdentityInput) {
  const { identity } = value;
  const key = identity.officialEquivalence
    ? {
        jurisdiction: identity.jurisdiction,
        authority: identity.authority,
        type: identity.documentType,
        officialUrls: [...identity.officialEquivalence.urls].sort(),
      }
    : identity.documentNumber === null
      ? { source: value.sourceId, url: identity.officialUrl }
      : {
          jurisdiction: identity.jurisdiction,
          authority: identity.authority,
          type: identity.documentType,
          number: identity.documentNumber,
        };
  const instrumentId = sha256(stableJson(key)),
    versionKey = value.versionKey ?? `unverified:${identity.officialUrl}`;
  const versionId = sha256(stableJson([instrumentId, versionKey])),
    expressionId = sha256(stableJson([versionId, value.language, value.kind]));
  return { key, instrumentId, versionKey, versionId, expressionId };
}
/** The expression the original store would use for this identity, with its current revision (null before the first). */
export async function lookupPolicyOriginalExpression(value: IdentityInput) {
  const { instrumentId, versionId, expressionId } = originalIdentity(value);
  const [row] = await sql`SELECT current_revision_id FROM policy.expressions WHERE id=${expressionId}`;
  return { instrumentId, versionId, expressionId, revisionId: (row?.current_revision_id as string | undefined) ?? null };
}

export async function recordPolicyOriginal(input: unknown, collectionControl?: RuntimeControlSnapshot) {
  const runtime = collectionControl ?? (await runtimeControlSnapshot("policy", ["collection"]));
  if (runtime.lane !== "policy" || runtime.switches.length !== 1 || runtime.switches[0] !== "collection") throw new Error("Original control scope mismatch");
  const value = PolicyOriginalInput.parse(input),
    { identity } = value;
  for (const resource of value.resources) if (resource.body) resource.body = Uint8Array.from(resource.body);
  const { key, instrumentId, versionKey, versionId, expressionId } = originalIdentity(value);
  const resources = value.resources.map(({ body, ...resource }) => ({ ...resource, sha256: body ? digest(body) : null, bytes: body?.byteLength ?? 0 }));
  const manifest: Manifest = {
    officialTitle: value.officialTitle,
    identity,
    catalogueClosed: value.catalogueClosed,
    state: acquisitionState(value),
    resources,
  };
  const manifestHash = sha256(stableJson(manifest));
  return sql.begin(async (tx) => {
    await assertRuntimeControl(tx, runtime);
    await assertOriginalPermissions(tx, value.sourceId, value.permissionVersion, resources, identity);
    await tx`INSERT INTO policy.instruments(id,identity) VALUES(${instrumentId},${tx.json(key)}) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO policy.versions(id,instrument_id,version_key) VALUES(${versionId},${instrumentId},${versionKey}) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO policy.expressions(id,version_id,language,kind) VALUES(${expressionId},${versionId},${value.language},${value.kind}) ON CONFLICT DO NOTHING`;
    const [expression] = await tx`SELECT current_revision_id FROM policy.expressions WHERE id=${expressionId} FOR UPDATE`;
    const [current] =
      await tx`SELECT id,sequence,manifest_hash,source_id,permission_version FROM policy.document_revisions WHERE id=${String(expression!.current_revision_id ?? "")}`;
    if (current?.manifest_hash === manifestHash && current.source_id === value.sourceId && Number(current.permission_version) === value.permissionVersion)
      return { instrumentId, versionId, expressionId, revisionId: String(current.id), created: false, state: manifest.state };
    if ((current?.id ?? null) !== value.expectedHead) throw new Error("Policy original head changed");
    const sequence = Number(current?.sequence ?? 0) + 1,
      revisionId = sha256(stableJson([expressionId, sequence, manifestHash, value.sourceId, value.permissionVersion]));
    await tx`INSERT INTO policy.document_revisions(id,expression_id,previous_id,sequence,source_id,permission_version,manifest_hash,manifest)
      VALUES(${revisionId},${expressionId},${current ? String(current.id) : null},${sequence},${value.sourceId},${value.permissionVersion},${manifestHash},${tx.json(manifest)})`;
    for (const [ordinal, metadata] of resources.entries())
      await tx`INSERT INTO policy.original_resources(revision_id,ordinal,metadata,body,sha256)
        VALUES(${revisionId},${ordinal},${tx.json(metadata)},${value.resources[ordinal]!.body ? Buffer.from(value.resources[ordinal]!.body!) : null},${metadata.sha256})`;
    await tx`UPDATE policy.expressions SET current_revision_id=${revisionId} WHERE id=${expressionId}`;
    return { instrumentId, versionId, expressionId, revisionId, created: true, state: manifest.state };
  });
}

/** The files of a document the archive does not have, each with the time it was first taken down as missing. */
export async function filesMissingSince(expressionId: string): Promise<ReadonlyMap<string, Date>> {
  const rows = await sql<{ url: string; since: Date }[]>`WITH files AS (
      SELECT r.sequence,r.recorded_at,file->>'url' AS url,file->>'state' AS state
      FROM policy.document_revisions r,jsonb_array_elements(r.manifest->'resources') file
      WHERE r.expression_id=${expressionId} AND file->>'attachment'='true')
    SELECT url,min(recorded_at) AS since FROM files WHERE state='failed'
      AND NOT EXISTS (SELECT 1 FROM files later WHERE later.url=files.url AND later.state='acquired' AND later.sequence>files.sequence) GROUP BY url`;
  return new Map(rows.map(({ url, since }) => [url, since]));
}
/** Whether a revision waits for a file that its document will not go on without. */
export async function awaitsFile(revisionId: string | null): Promise<boolean> {
  const [row] = await sql<{ awaits: boolean }[]>`SELECT EXISTS (SELECT 1 FROM policy.document_revisions r,jsonb_array_elements(r.manifest->'resources') file
    WHERE r.id=${revisionId} AND file->>'attachment'='true' AND file->>'required'='true' AND file->>'state'='failed') AS awaits`;
  return row!.awaits;
}

/** Read a current private snapshot only with current permission; a changed source policy requires reacquisition. */
export async function readPolicyOriginal(expressionId: string) {
  const [head] = await sql`SELECT r.id,r.sequence,e.language,e.version_id,r.source_id,r.permission_version,r.manifest,r.manifest_hash FROM policy.expressions e
    JOIN policy.document_revisions r ON r.id=e.current_revision_id WHERE e.id=${expressionId}`;
  if (!head) return null;
  return sql.begin(async (tx) => {
    const manifest = head.manifest as Manifest;
    if (sha256(stableJson(manifest)) !== head.manifest_hash) throw new Error("Policy original manifest mismatch");
    await assertOriginalPermissions(tx, head.source_id, Number(head.permission_version), manifest.resources, manifest.identity, true);
    const [current] = await tx`SELECT current_revision_id FROM policy.expressions WHERE id=${expressionId} FOR SHARE`;
    if (current?.current_revision_id !== head.id) throw new Error("Policy original head changed");
    const resources = await tx`SELECT ordinal,metadata,body,sha256 FROM policy.original_resources WHERE revision_id=${String(head.id)} ORDER BY ordinal`;
    if (
      resources.length !== manifest.resources.length ||
      resources.some(
        (row, index) =>
          row.ordinal !== index ||
          stableJson(row.metadata) !== stableJson(manifest.resources[index]) ||
          (row.body ? digest(row.body) : null) !== row.sha256 ||
          row.sha256 !== manifest.resources[index]!.sha256,
      )
    )
      throw new Error("Policy original integrity mismatch");
    return {
      versionId: String(head.version_id),
      sourceId: String(head.source_id),
      sequence: Number(head.sequence),
      language: String(head.language),
      permissionVersion: Number(head.permission_version),
      revisionId: String(head.id),
      manifest,
      resources: resources.map((row) => ({ ...row.metadata, body: row.body as Buffer | null })),
    };
  });
}
