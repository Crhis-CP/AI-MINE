import { z } from "zod";
import {
  SourcePolicySchema,
  PermissionDecisionSchema,
  PermissionScopeSchema,
  EvaluateSourcePolicyInputSchema,
  type SourcePolicyEvaluation,
  type SourcePolicy,
} from "@amp/contracts/source-policy";
import { sql, type Db, type Tx } from "../db.ts";
import { sha256, stableJson } from "../lib/ids.ts";

const publicPurposes = ["public_excerpt", "public_summary", "public_original_fulltext", "public_translation"] as const;
// Public evidence links cannot carry URL userinfo; keep this predicate aligned with migration 202610120500.
const publicLinkPattern = /^https?:\/\/[^/?#\s@\\]+(?:[/?#][^\s\\]*)?$/i;
const PublicLink = z.url({ protocol: /^https?$/ }).refine((value) => publicLinkPattern.test(value));
function attributionLinks(policy: SourcePolicy) {
  const links = (kind: SourcePolicy["evidence"][number]["kind"]) => [
    ...new Set(policy.evidence.filter((e) => e.kind === kind && e.url !== null && publicLinkPattern.test(e.url)).map((e) => e.url!)),
  ];
  const licence = links("open_license"),
    official = links("official_policy"),
    legal = official.length ? official : links("robots_terms");
  return { licence_url: licence.length === 1 ? licence[0] : null, legal_url: legal.length === 1 ? legal[0] : null };
}
const PublicPolicy = z.strictObject({
  source_id: SourcePolicySchema.shape.source_id,
  permission_version: SourcePolicySchema.shape.permission_version,
  permissions: z.record(z.enum(publicPurposes), PermissionDecisionSchema),
  scope: PermissionScopeSchema,
  conditions: SourcePolicySchema.shape.conditions,
  attachments_in_scope: z.boolean(),
  expires_at: SourcePolicySchema.shape.expires_at,
  licence_label_zh: SourcePolicySchema.shape.licence_label_zh,
  licence_url: PublicLink.nullable().default(null),
  legal_url: PublicLink.nullable().default(null),
  grants: z.record(z.enum(publicPurposes), z.array(z.strictObject({ scope: PermissionScopeSchema, expires_at: SourcePolicySchema.shape.expires_at }))),
  processing: z
    .strictObject({
      decision: PermissionDecisionSchema,
      grants: z.array(z.strictObject({ scope: PermissionScopeSchema, expires_at: SourcePolicySchema.shape.expires_at })),
    })
    .optional(),
});

export class SourcePolicyConflict extends Error {
  code = "conflict";
}

/** The caller cannot supply this projection or copy private evidence into the public login. */
function publicProjection(policy: SourcePolicy) {
  return PublicPolicy.parse({
    ...attributionLinks(policy),
    processing: {
      decision: policy.permissions.process_locally,
      grants: policy.evidence
        .filter((e) => e.capabilities.includes("process_locally") && !["source_objection", "owner_instruction", "legal_requirement"].includes(e.kind))
        .map((e) => ({ scope: e.scope, expires_at: e.valid_until })),
    },
    source_id: policy.source_id,
    permission_version: policy.permission_version,
    permissions: Object.fromEntries(publicPurposes.map((purpose) => [purpose, policy.permissions[purpose]])),
    scope: policy.scope,
    conditions: policy.conditions,
    attachments_in_scope: policy.attachments_in_scope,
    expires_at: policy.expires_at,
    licence_label_zh: policy.licence_label_zh,
    grants: Object.fromEntries(
      publicPurposes.map((purpose) => [
        purpose,
        policy.evidence
          .filter((e) => e.capabilities.includes(purpose) && !["source_objection", "owner_instruction", "legal_requirement"].includes(e.kind))
          .map((e) => ({ scope: e.scope, expires_at: e.valid_until })),
      ]),
    ),
  });
}

export async function readCurrentSourcePolicy(sourceId: string, db: Db = sql): Promise<SourcePolicy | null> {
  const [row] = await db`
    SELECT v.policy, v.policy_hash, v.permission_version
    FROM sources.source_policy_current c JOIN sources.source_policy_versions v
      ON v.source_id=c.source_id AND v.permission_version=c.permission_version WHERE c.source_id=${sourceId}`;
  if (!row) return null;
  const policy = SourcePolicySchema.parse(row.policy);
  if (policy.source_id !== sourceId || policy.permission_version !== Number(row.permission_version) || sha256(stableJson(policy)) !== row.policy_hash)
    throw new Error("Stored source policy identity mismatch");
  return policy;
}

export async function readCurrentPublicPolicy(sourceId: string, db: Db = sql) {
  const [row] = await db`SELECT source_id, permission_version, public_policy FROM sources.source_policy_current WHERE source_id=${sourceId}`;
  if (!row) return null;
  const policy = PublicPolicy.parse(row.public_policy);
  if (policy.source_id !== row.source_id || policy.permission_version !== Number(row.permission_version))
    throw new Error("Public source policy identity mismatch");
  return policy;
}

/** A bounded publication batch uses the same identity validation as a single-source lookup. */
export async function readCurrentPublicPolicies(sourceIds: string[], db: Db = sql) {
  const ids = [...new Set(sourceIds)];
  if (ids.length > 100) throw new Error("Public source policy batch exceeds 100 sources");
  const result = new Map<string, z.infer<typeof PublicPolicy>>();
  if (!ids.length) return result;
  const rows = await db<{ source_id: string; permission_version: string | number; public_policy: unknown }[]>`
    SELECT source_id,permission_version,public_policy FROM sources.source_policy_current WHERE source_id=ANY(${ids}::text[])`;
  for (const row of rows) {
    const policy = PublicPolicy.parse(row.public_policy);
    if (policy.source_id !== row.source_id || policy.permission_version !== Number(row.permission_version))
      throw new Error("Public source policy identity mismatch");
    result.set(row.source_id, policy);
  }
  return result;
}

export type PublicSourcePolicy = z.infer<typeof PublicPolicy>;
type Resource = z.infer<typeof EvaluateSourcePolicyInputSchema>["resource"];

/**
 * Whether the source's material may be processed at all, by the public projection the caller already read in this request
 * (one consistent permission read for a whole list), never by the private evidence.
 */
export function publicProcessingAllowedBy(policy: PublicSourcePolicy | null, resource: Resource, now = Date.now()) {
  if (
    policy?.processing?.decision !== "allow" ||
    policy.conditions.length ||
    policy.scope.excluded_content.length ||
    (policy.expires_at !== null && Date.parse(policy.expires_at) <= now) ||
    (resource.attachment && !policy.attachments_in_scope)
  )
    return false;
  const url = new URL(resource.url),
    matches = (scope: SourcePolicy["scope"]) =>
      scope.hosts.includes(url.hostname) &&
      scope.path_prefixes.some((p) => url.pathname.startsWith(p)) &&
      (!scope.document_types.length || (resource.document_type !== null && scope.document_types.includes(resource.document_type)));
  return (
    matches(policy.scope) &&
    policy.processing.grants.some((g) => !g.scope.excluded_content.length && matches(g.scope) && (g.expires_at === null || Date.parse(g.expires_at) > now))
  );
}

/** All permission edits hold this source's exclusive transaction lock through audit and commit. */
export async function appendSourcePolicy(tx: Tx, expectedVersion: number | null, input: unknown) {
  const policy = SourcePolicySchema.parse(input);
  if (expectedVersion !== null && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1))
    throw new SourcePolicyConflict("Invalid expected permission version");
  await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${policy.source_id}))`;
  const before = await readCurrentSourcePolicy(policy.source_id, tx);
  if ((before?.permission_version ?? null) !== expectedVersion || policy.permission_version !== (expectedVersion ?? 0) + 1)
    throw new SourcePolicyConflict("Source permission version changed");
  const projection = publicProjection(policy);
  await tx`INSERT INTO sources.source_policy_versions(source_id,permission_version,policy,policy_hash)
    VALUES(${policy.source_id},${policy.permission_version},${tx.json(policy)},${sha256(stableJson(policy))})`;
  const rows =
    expectedVersion === null
      ? await tx`INSERT INTO sources.source_policy_current(source_id,permission_version,public_policy)
        VALUES(${policy.source_id},${policy.permission_version},${tx.json(projection)}) ON CONFLICT DO NOTHING RETURNING source_id`
      : await tx`UPDATE sources.source_policy_current SET permission_version=${policy.permission_version},public_policy=${tx.json(projection)}
        WHERE source_id=${policy.source_id} AND permission_version=${expectedVersion} RETURNING source_id`;
  if (rows.length !== 1) throw new SourcePolicyConflict("Source permission version changed");
  return { before, after: policy };
}

/** Hold versions through the caller's transaction; resource/use validation still runs before use. */
export async function lockCurrentSourcePolicies(tx: Tx, expected: readonly { sourceId: string; permissionVersion: number }[]) {
  const [transaction] = await tx`SHOW transaction_isolation`;
  if (transaction?.transaction_isolation !== "read committed") throw new Error("Permission fences require read committed transactions");
  if (!expected.length || new Set(expected.map((item) => item.sourceId)).size !== expected.length) throw new Error("Distinct source permissions required");
  const result: SourcePolicy[] = [];
  for (const item of [...expected].sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0))) {
    await tx`SELECT pg_advisory_xact_lock_shared(23621, hashtext(${item.sourceId}))`;
    const policy = await readCurrentSourcePolicy(item.sourceId, tx);
    if (!policy || policy.permission_version !== item.permissionVersion) throw new SourcePolicyConflict("Source permission version changed");
    result.push(policy);
  }
  return result;
}

const absentFor = (input: Question) => ({
  source_id: input.source_id,
  lane: input.lane,
  capability: input.capability,
  permission_version: null,
  scope: null,
  expires_at: null,
});

type Question = z.infer<typeof EvaluateSourcePolicyInputSchema>;
/** Answers questions about one source from the database, each of its two records (whole, public) read once at most. */
function answers(sourceId: string, db: Db) {
  let full: SourcePolicy | null | undefined, published: PublicSourcePolicy | null | undefined;
  return async (input: Question, now?: number): Promise<SourcePolicyEvaluation> => {
    try {
      if (!publicPurposes.some((purpose) => purpose === input.capability)) {
        if (full === undefined) full = await readCurrentSourcePolicy(sourceId, db);
        return decide(input, full, null, now);
      }
      if (published === undefined) published = await readCurrentPublicPolicy(sourceId, db);
      return decide(input, null, published, now);
    } catch {
      return { ...absentFor(input), decision: "unknown", reason: "verification_unavailable" };
    }
  };
}

/** Real current-state query. Unproved conditions are never converted into an allow decision. */
export async function evaluateSourcePolicy(value: unknown, now?: number, db: Db = sql): Promise<SourcePolicyEvaluation> {
  const input = EvaluateSourcePolicyInputSchema.parse(value);
  return answers(input.source_id, db)(input, now);
}

/** The first use of these addresses the source does not allow now, or null: every use is decided on one reading of its permission. */
export async function refusedUse(
  source: {
    id: string;
    lane: Question["lane"];
    permissionVersion: number | undefined;
    urls: Iterable<string>;
    documentType?: string | null;
    attachment?: boolean;
  },
  capabilities: readonly Question["capability"][],
  db: Db = sql,
): Promise<Exclude<SourcePolicyEvaluation, { decision: "allow" }> | null> {
  const answer = answers(source.id, db);
  for (const url of source.urls)
    for (const capability of capabilities) {
      const given = await answer(
        EvaluateSourcePolicyInputSchema.parse({
          source_id: source.id,
          lane: source.lane,
          capability,
          expected_permission_version: source.permissionVersion,
          resource: { url, document_type: source.documentType ?? null, attachment: source.attachment ?? false },
        }),
      );
      if (given.decision !== "allow") return given;
    }
  return null;
}

/**
 * The same public-purpose decision over a public projection the caller already read in this request
 * (readCurrentPublicPolicies), so a list checks every document against one permission read instead of one query per check.
 */
export function evaluatePublicSourcePolicy(published: PublicSourcePolicy | null, value: unknown, now?: number): SourcePolicyEvaluation {
  const input = EvaluateSourcePolicyInputSchema.parse(value);
  if (!publicPurposes.some((purpose) => purpose === input.capability)) throw new Error("Only public purposes are decided from the public projection");
  if (published && published.source_id !== input.source_id) throw new Error("Public source policy belongs to another source");
  return decide(input, null, published, now);
}

/** Whether an address of the source may be processed and its summary shown, as reports linked to each other need. */
export function publicSummaryAllowed(policy: PublicSourcePolicy | null, url: string, now = Date.now()): boolean {
  if (!policy) return false;
  const resource = { url, attachment: false, document_type: null },
    question = { source_id: policy.source_id, lane: "news", capability: "public_summary", expected_permission_version: policy.permission_version, resource };
  return publicProcessingAllowedBy(policy, resource, now) && evaluatePublicSourcePolicy(policy, question, now).decision === "allow";
}

function decide(input: Question, full: SourcePolicy | null, published: PublicSourcePolicy | null, now?: number): SourcePolicyEvaluation {
  const absent = absentFor(input);
  try {
    const publicPurpose = publicPurposes.find((purpose) => purpose === input.capability);
    const policy = full ?? published;
    if (!policy) return { ...absent, decision: "unknown", reason: "missing_policy" };
    const context = { ...absent, permission_version: policy.permission_version, scope: policy.scope, expires_at: policy.expires_at };
    const checkedAt = now === undefined ? Date.now() : now;
    if (!Number.isFinite(checkedAt)) return { ...context, decision: "unknown", reason: "verification_unavailable" };
    if (policy.permission_version !== input.expected_permission_version) return { ...context, decision: "deny", reason: "version_changed" };
    const decision = full?.permissions[input.capability] ?? (published && publicPurpose ? published.permissions[publicPurpose] : "unknown");
    if (decision !== "allow") return { ...context, decision, reason: decision === "deny" ? "purpose_denied" : "permission_unknown" };
    if (policy.expires_at !== null && Date.parse(policy.expires_at) <= checkedAt) return { ...context, decision: "unknown", reason: "permission_expired" };
    const url = new URL(input.resource.url);
    const matches = (scope: SourcePolicy["scope"]) =>
      scope.hosts.includes(url.hostname) &&
      scope.path_prefixes.some((prefix) => url.pathname.startsWith(prefix)) &&
      (!scope.document_types.length || (input.resource.document_type !== null && scope.document_types.includes(input.resource.document_type)));
    if (!matches(policy.scope) || (input.resource.attachment && !policy.attachments_in_scope))
      return { ...context, decision: "deny", reason: "resource_mismatch" };
    if (policy.conditions.length || policy.scope.excluded_content.length) return { ...context, decision: "unknown", reason: "permission_unknown" };
    const evidence = full
      ? full.evidence.filter(
          (e) => e.capabilities.includes(input.capability) && !["source_objection", "owner_instruction", "legal_requirement"].includes(e.kind),
        )
      : published && publicPurpose
        ? published.grants[publicPurpose].map((grant) => ({ scope: grant.scope, valid_until: grant.expires_at }))
        : [];
    const supporting = evidence.filter((e) => matches(e.scope));
    if (!supporting.length) return { ...context, decision: "deny", reason: "resource_mismatch" };
    const live = supporting.filter((e) => e.valid_until === null || Date.parse(e.valid_until) > checkedAt);
    if (!live.length) return { ...context, decision: "unknown", reason: "permission_expired" };
    const proven = live.filter((e) => !e.scope.excluded_content.length);
    if (!proven.length) return { ...context, decision: "unknown", reason: "permission_unknown" };
    const latest = Math.max(...proven.map((e) => (e.valid_until === null ? Infinity : Date.parse(e.valid_until))));
    const until = Math.min(latest, policy.expires_at === null ? Infinity : Date.parse(policy.expires_at));
    return { ...context, decision: "allow", expires_at: Number.isFinite(until) ? new Date(until).toISOString() : null };
  } catch {
    return { ...absent, decision: "unknown", reason: "verification_unavailable" };
  }
}
