import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { SOURCE_PURPOSES, SourceInputManifestSchema, SourcePolicySchema, SourcePurposeSchema } from "@amp/contracts/source-policy";
import { sourcePolicyExample } from "../permission-fixture.ts";

const policy = () => structuredClone(sourcePolicyExample);
const invalid = (schema: z.ZodType, value: unknown) => assert.equal(schema.safeParse(value).success, false);

test("nine source purposes are exhaustive, explicit, and separate from model capabilities or syndication", () => {
  assert.equal(SOURCE_PURPOSES.length, 9);
  assert.deepEqual(SourcePolicySchema.parse(policy()), policy());
  assert.deepEqual(Object.keys(policy().permissions), SOURCE_PURPOSES);
  for (const value of ["score_article", "embedding", "AI-01", "syndicate_fulltext", "allow"]) invalid(SourcePurposeSchema, value);
  for (const purpose of SOURCE_PURPOSES) {
    const value = policy();
    delete (value.permissions as Partial<typeof value.permissions>)[purpose];
    invalid(SourcePolicySchema, value);
    invalid(SourcePolicySchema, { ...policy(), permissions: { ...policy().permissions, [purpose]: true } });
  }
  invalid(SourcePolicySchema, { ...policy(), permissions: { ...policy().permissions, syndicate_fulltext: "allow" } });
  invalid(SourcePolicySchema, { ...policy(), site_fulltext: true });
});

test("evidence, scope, attachment and licence expiry stay distinct without implicit grants", () => {
  invalid(SourcePolicySchema, { ...policy(), evidence: [] });
  const value = policy();
  value.evidence[0]!.kind = "source_objection";
  invalid(SourcePolicySchema, value);
  for (const kind of ["deny", "unknown"] as const) {
    const value = policy();
    value.permissions.external_model = kind;
    assert.equal(SourcePolicySchema.parse(value).permissions.public_translation, "allow");
  }
  invalid(SourcePolicySchema, { ...policy(), expires_at: "2026-11-04T12:00:00Z" });
  const dated = policy();
  dated.evidence[0]!.valid_until = "2026-11-04T12:00:00Z";
  invalid(SourcePolicySchema, dated);
  const bounded = policy();
  bounded.evidence[0]!.kind = "written_authorization";
  bounded.evidence[0]!.valid_until = bounded.expires_at = "2026-11-04T12:00:00Z";
  assert.equal(SourcePolicySchema.parse(bounded).expires_at, bounded.expires_at);
  for (const scope of [
    { ...policy().scope, hosts: [] },
    { ...policy().scope, hosts: ["*"] },
    { ...policy().scope, path_prefixes: ["https://other.invalid/"] },
  ])
    invalid(SourcePolicySchema, { ...policy(), scope });
  for (const host of ["[2001:db8::1]", "127.0.0.1", "xn--fsqu00a.invalid"])
    assert.equal(SourcePolicySchema.safeParse({ ...policy(), scope: { ...policy().scope, hosts: [host] } }).success, true);
  for (const host of ["source.invalid:443", "person@source.invalid", "source.invalid/path", "SOURCE.invalid"])
    invalid(SourcePolicySchema, { ...policy(), scope: { ...policy().scope, hosts: [host] } });
  assert.equal(SourcePolicySchema.safeParse({ ...policy(), scope: { ...policy().scope, path_prefixes: ["//literal/path"] } }).success, true);
  for (const prefix of ["/path?query", "/path#fragment", "/parent/../other"])
    invalid(SourcePolicySchema, { ...policy(), scope: { ...policy().scope, path_prefixes: [prefix] } });
  for (const actor of ["", "   ", 42]) invalid(SourcePolicySchema, { ...policy(), reviewed_by: actor });
  assert.equal(SourcePolicySchema.parse({ ...policy(), reviewed_by: "dev:合成负责人" }).reviewed_by, "dev:合成负责人");
  invalid(SourcePolicySchema, { ...policy(), attachments_in_scope: "true" });
  invalid(SourcePolicySchema, { ...policy(), conditions: ["undocumented_condition"] });
});

test("input manifests retain exact nonempty source identities and upstream artifact versions without permission cache partitions", () => {
  const source = {
    source_id: "source_one",
    material_id: "article_one",
    revision: 2,
    content_hash: "c".repeat(64),
    resource: { url: "https://source.invalid/news/one", document_type: null, attachment: false },
  };
  const artifact = { kind: "analysis", id: "27", version: "2", content_hash: "d".repeat(64), manifest_id: "e".repeat(64) };
  const manifest = { schema_version: 1, kind: "source_materials", lane: "news", materials: [source], upstream_artifacts: [artifact] };
  assert.deepEqual(SourceInputManifestSchema.parse(manifest), manifest);
  invalid(SourceInputManifestSchema, { ...manifest, materials: [] });
  invalid(SourceInputManifestSchema, { ...manifest, materials: [source, source] });
  for (const change of [{ source_id: "other" }, { content_hash: "f".repeat(64) }])
    invalid(SourceInputManifestSchema, { ...manifest, materials: [source, { ...source, ...change, resource: { ...source.resource, attachment: true } }] });
  assert.equal(
    SourceInputManifestSchema.safeParse({ ...manifest, materials: [source, { ...source, resource: { ...source.resource, attachment: true } }] }).success,
    true,
  );
  const twoVersions = { ...manifest, materials: [source, { ...source, revision: 3, content_hash: "f".repeat(64) }] };
  assert.deepEqual(
    SourceInputManifestSchema.parse(twoVersions),
    twoVersions,
    "an old summary and a new input can retain distinct real revisions of one material",
  );
  invalid(SourceInputManifestSchema, { ...manifest, materials: [{ ...source, permission_version: 9 }] });
  invalid(SourceInputManifestSchema, { ...manifest, upstream_artifacts: [artifact, { ...artifact, manifest_id: "f".repeat(64) }] });
  invalid(SourceInputManifestSchema, { ...manifest, upstream_artifacts: [{ ...artifact, version: "" }] });
  assert.equal(z.globalRegistry.has(SourceInputManifestSchema), false);
});
