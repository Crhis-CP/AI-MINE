import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { DATABASE_ROLES } from "@amp/backend/db";
import {
  catalogProblems,
  planRoleGrants,
  roleNames,
  roleState,
  TABLE_GRANTS,
  SEQUENCES,
  relationIdentity,
  quoteRelation,
  type Catalog,
} from "../scripts/db-roles/grants.ts";

function catalog(): Catalog {
  return {
    database: "fixture_test",
    actor: "bootstrap",
    superuser: true,
    databaseOwner: "bootstrap",
    schemas: {
      public: "pg_database_owner",
      enrichment: "bootstrap",
      entities: "bootstrap",
      events: "bootstrap",
      editorial: "bootstrap",
      feedback: "bootstrap",
      sources: "bootstrap",
      content: "bootstrap",
      ai: "bootstrap",
      publication: "bootstrap",
      reports: "bootstrap",
      policy: "bootstrap",
      ops: "bootstrap",
      identity: "bootstrap",
      acquisition: "bootstrap",
    },
    tables: Object.entries(TABLE_GRANTS).map(([name, grant]) => ({
      name,
      owner: "bootstrap",
      columns:
        name === "feedback.submission_state"
          ? ["source_hash", "attempts", "submissions", "paused_until", "expires_at"]
          : name === "feedback.quota_buckets"
            ? ["scope", "bucket_key", "window_start", "used"]
            : name === "feedback.submissions"
              ? ["key_hash", "payload_hash", "feedback_id", "created_at"]
              : name === "identity.account_access"
                ? ["user_id", "role", "models_manage", "active", "revision", "must_change_password"]
                : grant.publicColumns[0] === "*" || !grant.publicColumns.length
                  ? ["id"]
                  : grant.publicColumns,
      rls: false,
    })),
    sequences: Object.entries(SEQUENCES).map(([name, table]) => ({ name, table, owner: "bootstrap" })),
    policies: [],
    roles: [],
    memberships: [],
    queueOwners: [],
    unsupportedObjects: [],
    grants: [],
    defaults: [],
  };
}

test("all current migration tables and serial sequences have one explicit classification", () => {
  const dir = new URL("../database/migrations/", import.meta.url);
  const sql = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .map((f) => readFileSync(new URL(f, dir), "utf8"))
    .join("\n");
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]).concat("schema_migrations");
  assert.deepEqual(
    Object.keys(TABLE_GRANTS).sort(),
    [
      ...tables.map((name) => `public.${name}`),
      "ai.prefilter_audit_draws",
      "ai.prefilter_audit_items",
      "ai.prefilter_audit_labels",
      "editorial.manual_revisions",
      "editorial.manual_revision_events",
      "feedback.feedback_private_deletions",
      "feedback.feedback_weekly_summaries",
      "feedback.submissions",
      "feedback.submission_state",
      "content.publication_date_corrections",
      "feedback.quota_buckets",
      "editorial.withdrawal_records",
      "editorial.withdrawal_restorations",
      "publication.withdrawal_targets",
      "publication.withdrawal_members",
      "reports.correction_jobs",
      "reports.calendar",
      "reports.reconciliation_jobs",
      "reports.reconciliation_commands",
      "publication.report_revision_changes",
      "publication.story_background_refs",
      "events.story_background_proofs",
      "events.report_group_decisions",
      "events.report_group_checks",
      "publication.report_group_members",
      "publication.manual_copies",
      "publication.read_watermarks",
      "sources.source_candidates",
      "sources.source_config_drafts",
      "sources.source_previews",
      "sources.source_config_activations",
      "enrichment.translation_segments",
      "enrichment.english_copies",
      "enrichment.quote_translations",
      "sources.source_policy_current",
      "sources.source_policy_versions",
      "content.source_date_observations",
      "content.source_date_observation_seen",
      "ai.translation_receipt_observations",
      "ai.selection_tool_control",
      "ai.selection_datasets",
      "ai.selection_samples",
      "ai.selection_labels",
      "ai.selection_submissions",
      "ai.selection_run_evidence",
      "ai.selection_records",
      "ai.selection_commands",

      "ai.model_connections",
      "ai.model_connection_tests",
      "ai.model_routes",
      "ai.model_fallback_routes",
      "ai.model_fallback_resolutions",
      "ai.model_service_circuits",
      "ai.model_attempt_snapshots",
      "ai.usage_control_versions",
      "ai.usage_prices",
      "ai.usage_attempts",
      "ai.usage_breakers",
      "ai.usage_protection_events",
      "ai.usage_notice_progress",
      "ai.usage_sums",

      "publication.metal_prices",
      "publication.metal_price_checks",
      "publication.metal_price_holds",
      "policy.instruments",
      "policy.versions",
      "policy.expressions",
      "policy.document_revisions",
      "policy.original_resources",
      "policy.document_extractions",
      "policy.processing_controls",
      "policy.fulltext_runs",
      "policy.fulltext_parts",
      "policy.quality_releases",
      "publication.policy_ids",
      "publication.policy_documents",
      "publication.policy_publication_control",
      "publication.policy_quality_windows",
      "publication.site_information",
      "publication.site_information_commands",
      "publication.policy_relations",
      "publication.policy_threads",
      "ops.lane_controls",
      "ops.lane_control_conflicts",
      "identity.account_access",
      "identity.password_accounts",
      "identity.account_policy",
      "identity.auth_attempts",
      "identity.login_nonces",
      "identity.account_commands",
      "ai.usage_observation",
      "ai.local_reuse_daily",
      "ai.usage_monthly_reports",
      "ai.swipe_cards",
      "ai.swipe_answers",
      "publication.policy_editions",
      "policy.interpretation_runs",
      "policy.interpretation_stages",
      "publication.policy_reports",
      "publication.policy_report_revisions",
      "publication.policy_report_members",
      "policy.material_discoveries",
      "policy.metadata_observations",
      "policy.material_workflows",
      "policy.vision_runs",
      "policy.vision_pages",
      "policy.vision_stages",
      "publication.news_geography",
      "publication.news_links",
      "publication.withdrawn_reasons",
      "ops.operational_snapshots",
      "ops.visit_day_keys",
      "ops.visit_days",
      "ops.visit_devices",
      "ops.visit_month_keys",
      "ops.visit_months",
      "ops.reader_interest_days",
      "ops.reader_interest_facets",
      "ops.reader_interest_items",
      "ops.visit_pages",
      "ops.visit_referrers",
      "ops.visit_salts",
      "acquisition.directory_scans",
      "acquisition.directory_pages",
      "acquisition.directory_seen",
      "acquisition.directory_records",
      "acquisition.directory_heads",
      "acquisition.directory_bindings",
      "acquisition.directory_receipts",
      "acquisition.crawl_hosts",
      "acquisition.robots_observations",
      "acquisition.crawl_sessions",
      "acquisition.crawl_requests",
      "acquisition.crawl_checkpoints",
      "policy.revision_structures",
      "policy.revision_provisions",
      "policy.triage_results",
      "policy.file_recognitions",
      "policy.exam_papers",
      "policy.exam_files",
      "policy.exam_sittings",
      "policy.exam_releases",
      "publication.policy_provision_sets",
      "publication.policy_revision_provisions",
      "entities.entities",
      "entities.statements",
      "entities.merges",
      "entities.relations",
      "entities.article_links",
      "enrichment.analysis_checks",
      "events.shadow_decisions",
      "events.fact_timing",
      "events.engine_switches",
      "publication.event_rank",
      "events.story_questions",
      "events.story_merges",
    ].sort(),
  );
  const serials = [...sql.matchAll(/CREATE TABLE (\w+)\s*\(\s*id\s+bigserial/g)].map((m) => `${m[1]}_id_seq`);
  assert.deepEqual(
    Object.keys(SEQUENCES).sort(),
    [
      ...serials.map((name) => `public.${name}`),
      "editorial.manual_revisions_id_seq",
      "editorial.manual_revision_events_id_seq",
      "editorial.withdrawal_records_id_seq",
      "sources.source_config_drafts_id_seq",
      "sources.source_previews_id_seq",
      "sources.source_config_activations_id_seq",
      "entities.statements_id_seq",
      "entities.merges_id_seq",
      "entities.relations_id_seq",
      "events.engine_switches_id_seq",
      "events.story_merges_id_seq",
    ].sort(),
  );
  assert.equal(tables.length, 48);
  assert.equal(serials.length, 15);
  assert.equal(Object.values(TABLE_GRANTS).filter((t) => t.publicColumns.length).length, 47);
  assert.deepEqual(TABLE_GRANTS["public.settings"].publicColumns, ["key", "value"]);
  assert.deepEqual(TABLE_GRANTS["events.story_background_proofs"], {
    module: "events",
    access: "business",
    publicColumns: [],
    permissions: { private_ops: ["SELECT", "UPDATE"], worker: ["SELECT", "INSERT", "UPDATE"] },
  });
  assert.deepEqual(TABLE_GRANTS["publication.story_background_refs"].publicColumns, ["*"]);
  assert.deepEqual(TABLE_GRANTS["enrichment.translation_segments"], {
    module: "enrichment",
    access: "business",
    publicColumns: [],
    permissions: { private_ops: ["SELECT"], worker: ["SELECT", "INSERT", "UPDATE", "DELETE"] },
  });
  assert.deepEqual(TABLE_GRANTS["content.source_date_observations"], {
    module: "content",
    access: "business",
    publicColumns: [],
    permissions: { private_ops: ["SELECT"], worker: ["SELECT", "INSERT"] },
  });
});

test("the plan separates eight identities, column reads, append-only audit, owners and worker defaults", () => {
  const { roles, statements } = planRoleGrants(catalog(), "fixture", 2);
  const sql = statements.join(";\n");
  assert.deepEqual(Object.keys(roles), DATABASE_ROLES);
  assert.match(sql, /CREATE ROLE "fixture_public_read" LOGIN NOINHERIT.*CONNECTION LIMIT 2/);
  assert.match(sql, /ALTER DATABASE "fixture_test" OWNER TO "fixture_migrate"/);
  assert.match(sql, /GRANT INSERT, SELECT \(id, created_at\) ON TABLE public\."feedback" TO "fixture_feedback_write"/);
  assert.match(sql, /GRANT SELECT, INSERT ON TABLE public\."audit_log" TO "fixture_auth"/);
  assert.doesNotMatch(sql, /GRANT (?:ALL|UPDATE|DELETE|SELECT, INSERT, UPDATE, DELETE) ON TABLE public\."audit_log" TO "fixture_(?:auth|worker|private_ops)"/);
  assert.doesNotMatch(sql, /GRANT SELECT ON TABLE public\."(?:sources|articles|translations|settings)" TO "fixture_public_read"/);
  assert.equal(statements.filter((s) => s.startsWith("CREATE POLICY")).length, 9);
  const defaults = statements.filter((s) => s.includes("ALTER DEFAULT PRIVILEGES"));
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_worker" IN SCHEMA pgboss')).length, 8);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "enrichment"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "sources"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "content"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "ai"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "publication"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "editorial"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "feedback"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "reports"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "events"')).length, 4);
  assert.equal(defaults.filter((s) => s.includes('FOR ROLE "fixture_migrate" IN SCHEMA "entities"')).length, 4);
  assert.equal(defaults.length, 64);
  assert.ok(defaults.filter((s) => s.includes('IN SCHEMA "entities"') && s.includes(" GRANT ")).every((s) => s.endsWith('TO "fixture_migrate"')));
  assert.match(
    sql,
    /GRANT SELECT \("article_id", "fact_id", "story_id", "reported_at", "freshness", "occurred_on", "anchor_at", "importance", "genre", "topic", "decided_at"\) ON TABLE "publication"\."event_rank" TO "fixture_public_read"/,
  );
  assert.doesNotMatch(sql, /GRANT [^;]*(?:UPDATE|DELETE)[^;]* ON TABLE editorial\."manual_(?:revisions|revision_events)" TO "fixture_(?:worker|private_ops)"/);
  assert.ok(defaults.filter((s) => s.includes('IN SCHEMA "ai"') && s.includes(" GRANT ")).every((s) => s.endsWith('TO "fixture_migrate"')));
  assert.ok(defaults.filter((s) => s.includes('IN SCHEMA "enrichment"') && s.includes(" GRANT ")).every((s) => s.endsWith('TO "fixture_migrate"')));
  assert.doesNotMatch(sql, /GRANT .* TO PUBLIC/);
  const c = catalog();
  c.roles = DATABASE_ROLES.map((role) => roleState(roles[role], role, 2));
  c.schemas.pgboss = roles.worker;
  assert.equal(
    planRoleGrants(c, "fixture", 2).statements.some((s) => s.startsWith("CREATE ROLE")),
    false,
  );
});

const mutations: [string, (c: Catalog) => void][] = [
  ["unsupported data-schema object", (c) => c.unsupportedObjects.push("type ai.unregistered")],
  ["unknown table", (c) => c.tables.push({ name: "unclassified", owner: c.actor, columns: ["id"], rls: false })],
  ["missing table", (c) => c.tables.pop()],
  ["duplicate table", (c) => c.tables.push(c.tables[0])],
  ["unknown sequence", (c) => c.sequences.push({ name: "unclassified_seq", owner: c.actor, table: "sources" })],
  [
    "wrong sequence dependency",
    (c) => {
      c.sequences[0].table = "sources";
    },
  ],
  [
    "missing public column",
    (c) => {
      c.tables.find((t) => t.name === "public.sources")!.columns = [];
    },
  ],
  [
    "wrong database owner",
    (c) => {
      c.databaseOwner = "outside";
    },
  ],
  [
    "wrong table owner",
    (c) => {
      c.tables[0].owner = "outside";
    },
  ],
  [
    "wrong queue owner",
    (c) => {
      c.schemas.pgboss = c.actor;
    },
  ],
  ["wrong queue object owner", (c) => c.queueOwners.push({ name: "queue", owner: c.actor })],
  ["unplanned policy", (c) => c.policies.push({ table: "articles", name: "allow_everyone" })],
  ["cross-role membership", (c) => c.memberships.push("fixture_public_read -> pg_read_all_data")],
  ["outside ACL", (c) => c.grants.push({ object: "articles", grantee: "outside" })],
  ["global worker default", (c) => c.defaults.push({ owner: "fixture_worker", schema: "", grantee: "fixture_public_read" })],
  ["future public read default", (c) => c.defaults.push({ owner: "fixture_migrate", schema: "public", grantee: "fixture_public_read" })],
  [
    "non-superuser executor",
    (c) => {
      c.superuser = false;
    },
  ],
];
for (const [name, mutate] of mutations)
  test(`planning refuses ${name} before any SQL executes`, () => {
    const c = catalog();
    mutate(c);
    assert.ok(catalogProblems(c, "fixture").length);
    assert.throws(() => planRoleGrants(c, "fixture"));
  });

test("unsafe prefixes, limits and existing privileged roles cannot be adopted", () => {
  for (const prefix of ["", "UPPER", "a;DROP ROLE x", "a".repeat(32)]) assert.throws(() => roleNames(prefix));
  for (const limit of [0, -1, 1.5, NaN]) assert.throws(() => planRoleGrants(catalog(), "fixture", limit));
  for (const property of ["superuser", "createdb", "createrole", "replication", "bypassrls", "inherit"] as const) {
    const c = catalog();
    c.roles = [{ ...roleState("fixture_public_read", "public_read"), [property]: true }];
    assert.throws(() => planRoleGrants(c, "fixture"));
  }
});

test("controlled relation identities distinguish module schemas and reject ambiguous SQL names", () => {
  assert.deepEqual(relationIdentity("sources"), { name: "public.sources", schema: "public", local: "sources", module: null });
  assert.equal(quoteRelation("public.sources"), 'public."sources"');
  assert.deepEqual(relationIdentity("ai.reservations"), { name: "ai.reservations", schema: "ai", local: "reservations", module: "ai-gateway" });
  assert.equal(relationIdentity("audit.entries").module, "platform/identity");
  assert.equal(quoteRelation("ai.reservations"), '"ai"."reservations"');
  for (const name of ["", "unknown.data", "pg_catalog.pg_roles", "public.sources.extra", "ai.x;DROP SCHEMA ai", 'ai."x"', `ai.${"x".repeat(64)}`])
    assert.throws(() => relationIdentity(name));
});

test("only the exact current source projection may expose its three public columns", () => {
  for (const name of ["sources.source_policy_current", "sources.source_policy_versions"]) {
    const spec = TABLE_GRANTS[name];
    const original = spec.publicColumns;
    try {
      for (const columns of [["*"], ["source_id", "permission_version", "policy"], ["source_id", "permission_version", "public_policy", "reviewed_by"]]) {
        spec.publicColumns = columns;
        assert.ok(catalogProblems(catalog(), "fixture").some((p) => p.includes("Public columns outside")));
      }
      if (name.endsWith("versions")) {
        spec.publicColumns = ["source_id", "permission_version", "public_policy"];
        assert.ok(catalogProblems(catalog(), "fixture").some((p) => p.includes("Public columns outside")));
      }
    } finally {
      spec.publicColumns = original;
    }
  }
});

test("policy public head access is limited to identity and current revision, never originals or controls", () => {
  for (const name of ["policy.expressions", "policy.document_revisions", "policy.quality_releases"]) {
    const rule = TABLE_GRANTS[name],
      previous = rule.publicColumns;
    try {
      for (const columns of [["*"], ["id", "current_revision_id", "language"], ["id", "current_revision_id", "paused"]]) {
        rule.publicColumns = columns;
        assert.ok(catalogProblems(catalog(), "fixture").some((p) => p.includes("Public columns outside")));
      }
      if (name !== "policy.expressions") {
        rule.publicColumns = ["id", "current_revision_id"];
        assert.ok(catalogProblems(catalog(), "fixture").some((p) => p.includes("Public columns outside")));
      }
    } finally {
      rule.publicColumns = previous;
    }
  }
});

test("capability readers may inspect only the exact secret-free identity projection", () => {
  const current = catalog();
  assert.doesNotThrow(() => planRoleGrants(current, "fixture", 2));
  current.tables.find((t) => t.name === "identity.account_access")!.columns.push("password_hash");
  assert.throws(() => planRoleGrants(current, "fixture", 2), /Permissions exceed/);
});

test("the observer role is confined to the fixed operational snapshot projection", () => {
  const plan = planRoleGrants(catalog(), "fixture", 2).statements;
  assert.ok(plan.some((s) => s.includes('CREATE ROLE "fixture_ops_read" LOGIN NOINHERIT') && s.endsWith("CONNECTION LIMIT 2")));
  const business = plan.filter((s) => s.startsWith("GRANT ") && s.endsWith('TO "fixture_ops_read"') && s.includes(" ON TABLE "));
  assert.deepEqual(business, ['GRANT SELECT ON TABLE "ops"."operational_snapshots" TO "fixture_ops_read"']);
  assert.ok(!plan.some((s) => s.startsWith("GRANT ") && /INSERT|UPDATE|DELETE|CREATE|ALL/.test(s) && s.endsWith('TO "fixture_ops_read"')));
});

test("feedback idempotency writer is confined to four non-content columns and append-only privileges", () => {
  const current = catalog();
  const sql = planRoleGrants(current, "fixture", 2).statements.join("\n");
  assert.match(sql, /GRANT SELECT, INSERT ON TABLE "feedback"\."submissions" TO "fixture_feedback_write"/);
  current.tables.find((table) => table.name === "feedback.submissions")!.columns.push("content");
  assert.throws(() => planRoleGrants(current, "fixture", 2), /Permissions exceed/);
  const spec = TABLE_GRANTS["feedback.submissions"]!;
  const previous = spec.permissions!.feedback_write;
  try {
    spec.permissions!.feedback_write = ["SELECT", "INSERT", "UPDATE"];
    assert.throws(() => planRoleGrants(catalog(), "fixture", 2), /Permissions exceed/);
  } finally {
    spec.permissions!.feedback_write = previous;
  }
});

test("feedback quota writers may only advance used on the four-column fixed counter table", () => {
  const plan = planRoleGrants(catalog(), "fixture", 2).statements.join("\n");
  assert.match(plan, /GRANT SELECT, INSERT, UPDATE \(used\) ON TABLE "feedback"\."quota_buckets" TO "fixture_feedback_write"/);
  const expanded = catalog();
  expanded.tables.find((table) => table.name === "feedback.quota_buckets")!.columns.push("content");
  assert.throws(() => planRoleGrants(expanded, "fixture", 2), /Invalid permissions|Permissions exceed/);
  const spec = TABLE_GRANTS["feedback.quota_buckets"]!;
  const original = spec.permissions!.feedback_write;
  try {
    spec.permissions!.feedback_write = ["SELECT", "INSERT", "UPDATE"];
    assert.throws(() => planRoleGrants(catalog(), "fixture", 2), /Permissions exceed/);
  } finally {
    spec.permissions!.feedback_write = original;
  }
});
