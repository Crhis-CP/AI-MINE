import { z } from "zod";

/** Source uses, not AI capability/route IDs. Syndication is intentionally outside this contract. */
export const SOURCE_PURPOSES = [
  "fetch",
  "store_metadata",
  "process_locally",
  "store_fulltext",
  "external_model",
  "public_excerpt",
  "public_summary",
  "public_original_fulltext",
  "public_translation",
] as const;
export const SourcePurposeSchema = z.enum(SOURCE_PURPOSES);
export const PermissionDecisionSchema = z.enum(["allow", "deny", "unknown"]);
const PermissionLaneSchema = z.enum(["news", "policy"]);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const Version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Instant = z.iso.datetime({ offset: true });
const Text = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "nonblank text required");
const unique = <T extends z.ZodType>(schema: T) => z.array(schema).refine((values) => new Set(values).size === values.length, "duplicate scope value");

const canonicalHost = (value: string) => {
  try {
    return !value.includes("*") && new URL(`https://${value}`).hostname === value;
  } catch {
    return false;
  }
};
const canonicalPath = (value: string) => {
  try {
    return value.startsWith("/") && !/[?#]/.test(value) && new URL(`https://scope.invalid${value}`).pathname === value;
  } catch {
    return false;
  }
};
export const PermissionScopeSchema = z.strictObject({
  hosts: unique(z.string().refine(canonicalHost, "canonical URL hostname required")).min(1),
  path_prefixes: unique(z.string().refine(canonicalPath, "canonical URL pathname prefix required")).min(1),
  document_types: unique(Text),
  excluded_content: unique(Text),
});
const SourceResourceSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  document_type: Text.nullable(),
  attachment: z.boolean(),
});
const PermissionEvidenceSchema = z
  .strictObject({
    kind: z.enum([
      "owner_declared",
      "open_license",
      "statute",
      "public_domain",
      "official_policy",
      "official_notice",
      "robots_terms",
      "written_authorization",
      "source_objection",
      "owner_instruction",
      "legal_requirement",
    ]),
    url: z.url({ protocol: /^https?$/ }).nullable(),
    checked_at: Instant,
    valid_until: Instant.nullable(),
    basis_zh: Text,
    capabilities: unique(SourcePurposeSchema).min(1),
    scope: PermissionScopeSchema,
  })
  .refine((evidence) => evidence.kind !== "owner_declared" || evidence.valid_until === null, "owner declaration has no automatic expiry");
export const SourcePolicySchema = z
  .strictObject({
    source_id: Id,
    permission_version: Version,
    permissions: z.record(SourcePurposeSchema, PermissionDecisionSchema),
    evidence: z.array(PermissionEvidenceSchema),
    scope: PermissionScopeSchema,
    conditions: unique(z.enum(["attribution_required", "third_party_excluded", "no_official_endorsement", "licence_at_access_applies"])),
    attachments_in_scope: z.boolean(),
    reviewed_by: Text,
    reviewed_at: Instant,
    expires_at: Instant.nullable(),
    licence_label_zh: Text,
  })
  .superRefine((policy, ctx) => {
    if (policy.evidence.some((e) => e.kind === "owner_declared") && policy.expires_at !== null)
      ctx.addIssue({ code: "custom", path: ["expires_at"], message: "owner declaration has no automatic expiry" });
    for (const capability of SOURCE_PURPOSES)
      if (
        policy.permissions[capability] === "allow" &&
        !policy.evidence.some((e) => e.capabilities.includes(capability) && !["source_objection", "owner_instruction", "legal_requirement"].includes(e.kind))
      )
        ctx.addIssue({ code: "custom", path: ["permissions", capability], message: "allow requires supporting evidence" });
  });
export type SourcePurpose = z.infer<typeof SourcePurposeSchema>;
export type SourcePolicy = Readonly<z.infer<typeof SourcePolicySchema>>;

export const EvaluateSourcePolicyInputSchema = z.strictObject({
  source_id: Id,
  expected_permission_version: Version,
  lane: PermissionLaneSchema,
  capability: SourcePurposeSchema,
  resource: SourceResourceSchema,
});
type Refusal =
  | "missing_policy"
  | "permission_unknown"
  | "purpose_denied"
  | "permission_expired"
  | "version_changed"
  | "resource_mismatch"
  | "verification_unavailable";
/** What the stored permission says about one use of one resource. Only "allow" lets it happen. */
export type SourcePolicyEvaluation = {
  source_id: string;
  lane: z.infer<typeof PermissionLaneSchema>;
  capability: SourcePurpose;
  permission_version: number | null;
  scope: SourcePolicy["scope"] | null;
  expires_at: string | null;
} & ({ decision: "allow" } | { decision: "deny" | "unknown"; reason: Refusal });

/** Exact derived-output identity. A current membership list cannot substitute for its stored inputs. */
const InputArtifactReferenceSchema = z.strictObject({
  kind: Id,
  id: Text.max(200),
  version: Text.max(200),
  content_hash: Hash,
});
const SourceMaterialReferenceSchema = z.strictObject({
  source_id: Id,
  material_id: Id,
  revision: Version,
  content_hash: Hash,
  resource: SourceResourceSchema,
});
export const SourceInputManifestSchema = z
  .strictObject({
    schema_version: z.literal(1),
    kind: z.literal("source_materials"),
    lane: PermissionLaneSchema,
    materials: z.array(SourceMaterialReferenceSchema).min(1),
    upstream_artifacts: z.array(InputArtifactReferenceSchema.extend({ manifest_id: Hash })),
  })
  .superRefine((manifest, ctx) => {
    const identities = new Map<string, string>(),
      resources = new Set<string>(),
      artifacts = new Set<string>();
    for (const material of manifest.materials) {
      const versionKey = JSON.stringify([material.material_id, material.revision]),
        identity = JSON.stringify([material.source_id, material.content_hash]);
      const prior = identities.get(versionKey);
      if (prior !== undefined && prior !== identity)
        ctx.addIssue({ code: "custom", path: ["materials"], message: "one material revision cannot claim conflicting source or content identities" });
      identities.set(versionKey, identity);
      const key = JSON.stringify([
        material.material_id,
        material.revision,
        material.resource.url,
        material.resource.document_type,
        material.resource.attachment,
      ]);
      if (resources.has(key)) ctx.addIssue({ code: "custom", path: ["materials"], message: "duplicate material resource" });
      resources.add(key);
    }
    for (const artifact of manifest.upstream_artifacts) {
      const key = JSON.stringify([artifact.kind, artifact.id, artifact.version, artifact.content_hash]);
      if (artifacts.has(key)) ctx.addIssue({ code: "custom", path: ["upstream_artifacts"], message: "duplicate artifact identity" });
      artifacts.add(key);
    }
  });
