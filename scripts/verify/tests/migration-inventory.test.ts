import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { loadMigrationInventory, validateAppliedMigrations } from "../../migrations/inventory.ts";
import { scratch, write } from "./helpers.ts";
import { ROOT } from "../lib.ts";

function fixture() {
  const root = scratch(),
    text = "SELECT 1;";
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "database/migration-inventory.json"), "utf8")) as {
    legacy: { name: string; sha256: string }[];
    migrations: { name: string; module?: string; dependsOn: string[] }[];
  };
  for (const entry of manifest.legacy)
    write(root, { [`database/migrations/${entry.name}`]: readFileSync(path.join(ROOT, "database/migrations", entry.name), "utf8") });
  // Synthetic topology starts from the fixed legacy baseline; each test registers its own modules.
  manifest.migrations = [];
  const save = () => write(root, { "database/migration-inventory.json": JSON.stringify(manifest) });
  const add = (name: string, dependsOn: string[] = [], module?: string) => {
    manifest.migrations.push({ name, dependsOn, ...(module ? { module } : {}) });
    write(root, { [name.startsWith("modules/") ? name : `database/migrations/${name}`]: text });
    save();
  };
  save();
  return { root, manifest, save, add };
}

test("all 30 frozen originals keep their identities and hashes; applied history fails closed", () => {
  const inventory = loadMigrationInventory(ROOT),
    entries = inventory.filter((entry) => entry.module === null);
  assert.deepEqual(
    inventory.filter((entry) => entry.module !== null).map(({ name, module, schemas, dependsOn }) => ({ name, module, schemas, dependsOn })),
    [
      {
        name: "sources/202610040001_source_permissions.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "sources/202610042019_source_date_config_identity.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610040001_source_permissions.sql"],
      },
      {
        name: "content/202610042020_source_date_evidence.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610042019_source_date_config_identity.sql"],
      },
      {
        name: "publication/202610042021_public_source_time.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610042020_source_date_evidence.sql"],
      },
      {
        name: "enrichment/202610042100_translation_readiness.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "enrichment/202610050000_translation_attempt_identity.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: ["0038_publication_source_excerpt.sql", "enrichment/202610042100_translation_readiness.sql"],
      },
      {
        name: "ai-gateway/202610050010_receipt_output_rejection.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "enrichment/202610050000_translation_attempt_identity.sql"],
      },
      {
        name: "enrichment/202610051200_translation_replacements.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "enrichment/202610050000_translation_attempt_identity.sql",
          "ai-gateway/202610050010_receipt_output_rejection.sql",
        ],
      },
      {
        name: "ai-gateway/202610051210_translation_receipt_observations.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610050010_receipt_output_rejection.sql"],
      },
      {
        name: "publication/202610060435_metal_prices.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610051210_translation_receipt_observations.sql"],
      },
      {
        name: "sources/202610081510_source_lane.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610060435_metal_prices.sql"],
      },
      {
        name: "publication/202610082354_metal_prices_cbr.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610060435_metal_prices.sql"],
      },
      {
        name: "publication/202610090010_metal_prices_weekly.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610082354_metal_prices_cbr.sql"],
      },
      {
        name: "content/202610090100_source_date_observation_seen.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610042020_source_date_evidence.sql"],
      },
      {
        name: "policy/202610090100_policy_originals.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610081510_source_lane.sql"],
      },
      {
        name: "policy/202610090200_policy_extractions.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090100_policy_originals.sql"],
      },
      {
        name: "policy/202610090300_policy_fulltext.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090200_policy_extractions.sql"],
      },
      {
        name: "policy/202610090400_policy_interpretations.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090300_policy_fulltext.sql"],
      },
      {
        name: "policy/202610090500_policy_quality.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090300_policy_fulltext.sql"],
      },
      {
        name: "publication/202610090500_policy_publication.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090500_policy_quality.sql"],
      },
      {
        name: "publication/202610090600_policy_reports.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610060435_metal_prices.sql"],
      },
      {
        name: "policy/202610090700_policy_automation.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090300_policy_fulltext.sql"],
      },
      {
        name: "policy/202610090700_policy_vision.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090300_policy_fulltext.sql"],
      },
      {
        name: "publication/202610090800_news_geography.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610081510_source_lane.sql"],
      },
      {
        name: "publication/202610090800_policy_relations.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "acquisition/202610090900_host_pacing.sql",
        module: "acquisition",
        schemas: ["acquisition"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610081510_source_lane.sql"],
      },
      {
        name: "platform/ops/202610090900_lane_controls.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "platform/identity/202610091000_account_access.sql",
        module: "platform/identity",
        schemas: ["identity", "audit"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/ops/202610090900_lane_controls.sql"],
      },
      {
        name: "acquisition/202610091100_directory_scans.sql",
        module: "acquisition",
        schemas: ["acquisition"],
        dependsOn: ["0038_publication_source_excerpt.sql", "acquisition/202610090900_host_pacing.sql"],
      },
      {
        name: "ai-gateway/202610091100_usage_reports.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "0022_receipt_attempts_budgets.sql"],
      },
      {
        name: "platform/identity/202610091100_password_accounts.sql",
        module: "platform/identity",
        schemas: ["identity", "audit"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/identity/202610091000_account_access.sql"],
      },
      {
        name: "policy/202610091101_directory_workflows.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090700_policy_automation.sql", "acquisition/202610091100_directory_scans.sql"],
      },
      {
        name: "ai-gateway/202610091200_model_registry.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610051210_translation_receipt_observations.sql"],
      },
      {
        name: "ai-gateway/202610091210_model_attempt_snapshot.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091200_model_registry.sql"],
      },
      {
        name: "ai-gateway/202610091300_usage_protection.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091210_model_attempt_snapshot.sql", "ai-gateway/202610091100_usage_reports.sql"],
      },
      {
        name: "publication/202610091300_policy_quality_binding.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "ai-gateway/202610091330_usage_task_budget.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091300_usage_protection.sql"],
      },
      {
        name: "publication/202610091500_site_information.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "ai-gateway/202610091600_selection_calibration.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/identity/202610091100_password_accounts.sql"],
      },
      {
        name: "platform/ops/202610091600_operational_snapshots.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/ops/202610090900_lane_controls.sql"],
      },
      {
        name: "ai-gateway/202610091800_model_fallback.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091330_usage_task_budget.sql"],
      },
      {
        name: "ai-gateway/202610101720_prefilter_audit.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091800_model_fallback.sql"],
      },
      {
        name: "events/202610120010_membership_revision.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "feedback/202610120020_feedback_retention.sql",
        module: "feedback",
        schemas: ["feedback"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "editorial/202610120030_manual_revisions.sql",
        module: "editorial",
        schemas: ["editorial"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "publication/202610120031_manual_copies.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "editorial/202610120030_manual_revisions.sql"],
      },
      {
        name: "sources/202610120040_source_previews.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "policy/202610120100_policy_workflow_recipe.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090700_policy_automation.sql"],
      },
      {
        name: "publication/202610120130_topic_project_axis.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "policy/202610120140_policy_material_current.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610090100_policy_originals.sql"],
      },
      {
        name: "publication/202610120200_public_read_watermarks.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "reports/202610120201_report_read_watermark.sql",
        module: "reports",
        schemas: ["reports"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120200_public_read_watermarks.sql"],
      },
      {
        name: "publication/202610120210_reader_context.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "publication/202610120220_public_read_invalidation.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120200_public_read_watermarks.sql"],
      },
      {
        name: "sources/202610120221_source_read_invalidation.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120220_public_read_invalidation.sql"],
      },
      {
        name: "publication/202610120300_news_first_public_time.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120210_reader_context.sql"],
      },
      {
        name: "sources/202610120400_source_archive.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610120040_source_previews.sql"],
      },
      {
        name: "feedback/202610120410_feedback_idempotency.sql",
        module: "feedback",
        schemas: ["feedback"],
        dependsOn: ["0038_publication_source_excerpt.sql", "feedback/202610120020_feedback_retention.sql"],
      },
      {
        name: "editorial/202610120420_withdrawals.sql",
        module: "editorial",
        schemas: ["editorial"],
        dependsOn: ["0038_publication_source_excerpt.sql", "editorial/202610120030_manual_revisions.sql"],
      },
      {
        name: "publication/202610120421_withdrawal_holds.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "editorial/202610120420_withdrawals.sql", "publication/202610120220_public_read_invalidation.sql"],
      },
      {
        name: "reports/202610120430_report_corrections.sql",
        module: "reports",
        schemas: ["reports"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120421_withdrawal_holds.sql"],
      },
      {
        name: "sources/202610120500_public_attribution_links.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610120221_source_read_invalidation.sql"],
      },
      {
        name: "sources/202610120510_preview_inflight.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610120040_source_previews.sql"],
      },
      {
        name: "feedback/202610120520_feedback_quota.sql",
        module: "feedback",
        schemas: ["feedback"],
        dependsOn: ["0038_publication_source_excerpt.sql", "feedback/202610120410_feedback_idempotency.sql"],
      },
      {
        name: "feedback/202610121230_feedback_forward.sql",
        module: "feedback",
        schemas: ["feedback"],
        dependsOn: ["0038_publication_source_excerpt.sql", "feedback/202610120520_feedback_quota.sql"],
      },
      {
        name: "publication/202610131500_metal_prices_cochilco.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090010_metal_prices_weekly.sql"],
      },
      {
        name: "content/202610151730_grouping_confirmation.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610042020_source_date_evidence.sql"],
      },
      {
        name: "events/202610151731_grouping_evidence.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610120010_membership_revision.sql"],
      },
      {
        name: "publication/202610151732_selection_seats.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610151730_grouping_confirmation.sql"],
      },
      {
        name: "publication/202610152130_selection_history.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610151732_selection_seats.sql"],
      },
      {
        name: "content/202610152200_grouping_recovery.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610151730_grouping_confirmation.sql"],
      },
      {
        name: "publication/202610152230_representative_priority.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610151732_selection_seats.sql"],
      },
      {
        name: "reports/202610160230_rule_origin.sql",
        module: "reports",
        schemas: ["reports"],
        dependsOn: ["0038_publication_source_excerpt.sql", "reports/202610120430_report_corrections.sql"],
      },
      {
        name: "ai-gateway/202610160400_service_request_quota.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091210_model_attempt_snapshot.sql"],
      },
      {
        name: "publication/202610160600_operator_withdrawal_projection.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610120421_withdrawal_holds.sql"],
      },
      {
        name: "events/202610160610_public_participation.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610151731_grouping_evidence.sql", "publication/202610120200_public_read_watermarks.sql"],
      },
      {
        name: "publication/202610160700_source_time_binding.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610042021_public_source_time.sql"],
      },
      {
        name: "publication/202610180500_body_presentation_read_version.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "publication/202610120200_public_read_watermarks.sql",
          "enrichment/202610042100_translation_readiness.sql",
        ],
      },
      {
        name: "content/202610180501_body_presentation_read_hook.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610180500_body_presentation_read_version.sql"],
      },
      {
        name: "enrichment/202610180502_translation_presentation_read_hook.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610180500_body_presentation_read_version.sql"],
      },
      {
        name: "ai-gateway/202610180600_model_fallback_outcomes.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610091800_model_fallback.sql"],
      },
      {
        name: "ai-gateway/202610180700_model_service_circuits.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610180600_model_fallback_outcomes.sql"],
      },
      {
        name: "feedback/202610182210_submission_state.sql",
        module: "feedback",
        schemas: ["feedback"],
        dependsOn: ["0038_publication_source_excerpt.sql", "feedback/202610121230_feedback_forward.sql"],
      },
      {
        name: "content/202610182215_publication_date_corrections.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610042020_source_date_evidence.sql"],
      },
      {
        name: "publication/202610201300_report_revision_changes.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "publication/202610160700_source_time_binding.sql",
          "publication/202610160600_operator_withdrawal_projection.sql",
        ],
      },
      {
        name: "reports/202610201400_report_reconciliation.sql",
        module: "reports",
        schemas: ["reports"],
        dependsOn: ["0038_publication_source_excerpt.sql", "reports/202610120430_report_corrections.sql"],
      },
      {
        name: "platform/ops/202610230100_delivery_recovery.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "0003_notify.sql"],
      },
      {
        name: "events/202610230200_story_background.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610160610_public_participation.sql"],
      },
      {
        name: "publication/202610230201_story_background_refs.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610160700_source_time_binding.sql"],
      },
      {
        name: "platform/ops/202610230400_country_delivery.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "0003_notify.sql"],
      },
      {
        name: "publication/202610231740_metal_price_checks.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610060435_metal_prices.sql"],
      },
      {
        name: "content/202610260845_original_post_material.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "enrichment/202610260846_quote_translations.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "content/202610260845_original_post_material.sql",
          "enrichment/202610042100_translation_readiness.sql",
        ],
      },
      {
        name: "publication/202610260847_original_post_projection.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202610260845_original_post_material.sql", "enrichment/202610260846_quote_translations.sql"],
      },
      {
        name: "publication/202610262230_report_group_members.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "publication/202610160700_source_time_binding.sql",
          "publication/202610160600_operator_withdrawal_projection.sql",
        ],
      },
      {
        name: "events/202610270040_report_group_decisions.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610230200_story_background.sql"],
      },
      {
        name: "events/202611050100_story_digest_detail.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610270040_report_group_decisions.sql"],
      },
      {
        name: "policy/202611051000_policy_provisions.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202610120140_policy_material_current.sql"],
      },
      {
        name: "publication/202611051010_policy_revision_provisions.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610262230_report_group_members.sql"],
      },
      {
        name: "publication/202611051900_metal_price_holds.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610231740_metal_price_checks.sql"],
      },
      {
        name: "acquisition/202611061000_directory_binding_material.sql",
        module: "acquisition",
        schemas: ["acquisition"],
        dependsOn: ["0038_publication_source_excerpt.sql", "acquisition/202610091100_directory_scans.sql"],
      },
      {
        name: "publication/202611061200_news_links.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "content/202611061201_news_links_body_hook.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202611061200_news_links.sql"],
      },
      {
        name: "platform/ops/202611071000_visit_stats.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/ops/202610090900_lane_controls.sql"],
      },
      {
        name: "publication/202611071000_metal_prices_safe.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610131500_metal_prices_cochilco.sql"],
      },
      {
        name: "publication/202611071300_policy_instrument_gate.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202610090500_policy_publication.sql"],
      },
      {
        name: "events/202611071400_report_group_check_outcome.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202610270040_report_group_decisions.sql"],
      },
      {
        name: "sources/202611071401_public_processing_projection.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202610120500_public_attribution_links.sql"],
      },
      {
        name: "enrichment/202611081000_english_copies.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: ["0038_publication_source_excerpt.sql", "enrichment/202610260846_quote_translations.sql"],
      },
      {
        name: "platform/ops/202611081000_reader_interest.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/ops/202611071000_visit_stats.sql"],
      },
      {
        name: "publication/202611081001_publication_english_copy.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: [
          "0038_publication_source_excerpt.sql",
          "publication/202610260847_original_post_projection.sql",
          "enrichment/202611081000_english_copies.sql",
        ],
      },
      {
        name: "sources/202611111000_interval_pinned.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202611071401_public_processing_projection.sql"],
      },
      {
        name: "ai-gateway/202611121000_swipe_calibration.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202610180700_model_service_circuits.sql"],
      },
      {
        name: "acquisition/202611130408_robots_failures.sql",
        module: "acquisition",
        schemas: ["acquisition"],
        dependsOn: ["0038_publication_source_excerpt.sql", "acquisition/202610090900_host_pacing.sql"],
      },
      {
        name: "publication/202611130408_withdrawn_reasons.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202611061200_news_links.sql"],
      },
      {
        name: "sources/202611191000_source_jurisdiction_language.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202611111000_interval_pinned.sql"],
      },
      {
        name: "content/202611192000_article_content_hash_index.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202611061201_news_links_body_hook.sql"],
      },
      {
        name: "entities/202611192001_entity_library.sql",
        module: "entities",
        schemas: ["entities"],
        dependsOn: ["0038_publication_source_excerpt.sql"],
      },
      {
        name: "enrichment/202611192002_analysis_checks.sql",
        module: "enrichment",
        schemas: ["enrichment"],
        dependsOn: ["0038_publication_source_excerpt.sql", "enrichment/202611081000_english_copies.sql"],
      },
      {
        name: "events/202611192003_shadow_decisions.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202611071400_report_group_check_outcome.sql"],
      },
      {
        name: "events/202611192004_fact_timing.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202611192003_shadow_decisions.sql"],
      },
      {
        name: "events/202611192005_engine_switches.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202611192004_fact_timing.sql"],
      },
      {
        name: "publication/202611192006_event_rank.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202611130408_withdrawn_reasons.sql"],
      },
      {
        name: "sources/202612040100_source_candidates.sql",
        module: "sources",
        schemas: ["sources"],
        dependsOn: ["0038_publication_source_excerpt.sql", "sources/202611191000_source_jurisdiction_language.sql"],
      },
      {
        name: "ai-gateway/202612061000_receipt_attempts_live_started.sql",
        module: "ai-gateway",
        schemas: ["ai"],
        dependsOn: ["0038_publication_source_excerpt.sql", "ai-gateway/202611121000_swipe_calibration.sql"],
      },
      {
        name: "events/202612061010_grouping_decisions_created.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202611192005_engine_switches.sql"],
      },
      {
        name: "content/202612061020_articles_analyzed_retry.sql",
        module: "content",
        schemas: ["content"],
        dependsOn: ["0038_publication_source_excerpt.sql", "content/202611192000_article_content_hash_index.sql"],
      },
      {
        name: "policy/202612081500_policy_triage.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202611051000_policy_provisions.sql"],
      },
      {
        name: "platform/ops/202612081900_visit_skipped.sql",
        module: "platform/ops",
        schemas: ["ops"],
        dependsOn: ["0038_publication_source_excerpt.sql", "platform/ops/202611071000_visit_stats.sql"],
      },
      {
        name: "publication/202612221930_news_places.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "publication/202611192006_event_rank.sql"],
      },
      {
        name: "entities/202612222000_relations.sql",
        module: "entities",
        schemas: ["entities"],
        dependsOn: ["0038_publication_source_excerpt.sql", "entities/202611192001_entity_library.sql"],
      },
      {
        name: "policy/202612230200_file_recognitions.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202612081500_policy_triage.sql"],
      },
      {
        name: "events/202612230900_story_questions.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202612061010_grouping_decisions_created.sql"],
      },
      {
        name: "events/202612231000_story_merges.sql",
        module: "events",
        schemas: ["events"],
        dependsOn: ["0038_publication_source_excerpt.sql", "events/202612230900_story_questions.sql"],
      },
      {
        name: "policy/202612250100_policy_exam.sql",
        module: "policy",
        schemas: ["policy"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202612230200_file_recognitions.sql"],
      },
      {
        name: "publication/202612250110_exam_windows.sql",
        module: "publication",
        schemas: ["publication"],
        dependsOn: ["0038_publication_source_excerpt.sql", "policy/202612250100_policy_exam.sql", "publication/202612221930_news_places.sql"],
      },
    ],
  );
  assert.equal(entries.length, 30);
  assert.equal(entries[0]!.name, "0001_core.sql");
  assert.equal(entries.at(-1)!.name, "0038_publication_source_excerpt.sql");
  assert.ok(entries.every((entry) => entry.module === null && entry.schemas.join() === "public"));
  const first = entries[0]!;
  validateAppliedMigrations(entries, [{ name: first.name, sha256: null }]);
  validateAppliedMigrations(entries, [{ name: first.name, sha256: first.sha256 }]);
  assert.throws(
    () =>
      validateAppliedMigrations(entries, [
        { name: first.name, sha256: null },
        { name: first.name, sha256: null },
      ]),
    /Duplicate applied/,
  );
  assert.throws(() => validateAppliedMigrations(entries, [{ name: "foreign.sql", sha256: null }]), /Unknown applied/);
  assert.throws(() => validateAppliedMigrations(entries, [{ name: first.name, sha256: "0".repeat(64) }]), /Applied migration hash/);
});

test("module discovery orders dependencies before timestamps and paths, with canonical schemas", () => {
  const f = fixture(),
    later = "sources/202610041000_base.sql",
    earlier = "ai-gateway/202610040900_cost.sql";
  f.add(earlier, [later]);
  f.add(later);
  f.add("platform/identity/202610041000_audit.sql");
  const entries = loadMigrationInventory(f.root);
  assert.deepEqual(
    entries.slice(30).map((entry) => entry.name),
    ["platform/identity/202610041000_audit.sql", later, earlier],
  );
  assert.deepEqual(entries.at(-1)!.schemas, ["ai"]);
  assert.deepEqual(entries[30]!.schemas, ["identity", "audit"]);
});

test("extension migrations share ordering, approved schemas and applied hashes with engine migrations", () => {
  const f = fixture(),
    base = "sources/202610041000_base.sql",
    metals = "modules/metals/migrations/202610040900_prices.sql",
    policy = "modules/policy/migrations/202610040800_policy.sql";
  f.add(policy, [metals]);
  f.add(metals, [base], "publication");
  f.add(base);
  const entries = loadMigrationInventory(f.root);
  assert.deepEqual(
    entries.slice(30).map(({ name, module, schemas }) => ({ name, module, schemas })),
    [
      { name: base, module: "sources", schemas: ["sources"] },
      { name: metals, module: "publication", schemas: ["publication"] },
      { name: policy, module: "policy", schemas: ["policy"] },
    ],
  );
  validateAppliedMigrations(entries, [{ name: metals, sha256: entries[31]!.sha256 }]);
  assert.throws(() => validateAppliedMigrations(entries, [{ name: metals, sha256: "0".repeat(64) }]), /Applied migration hash/);
});

type InvalidCase = [(f: ReturnType<typeof fixture>) => void, RegExp];
test("changed, missing, unregistered, escaped and cyclic inputs cannot become a valid inventory", () => {
  const cases: InvalidCase[] = [
    [
      (f) => {
        write(f.root, { "database/migrations/0001_core.sql": "SELECT 2;" });
        f.manifest.legacy[0]!.sha256 = createHash("sha256").update("SELECT 2;").digest("hex");
        f.save();
      },
      /Historical manifest identity/,
    ],
    [(f) => write(f.root, { "database/migrations/0001_core.sql": "SELECT 2;" }), /Historical migration hash/],
    [(f) => rmSync(path.join(f.root, "database/migrations/0001_core.sql")), /Missing migration/],
    [(f) => write(f.root, { "database/migrations/0002_new.sql": "SELECT 2;" }), /Unregistered/],
    [
      (f) => {
        f.manifest.legacy.push(f.manifest.legacy[0]!);
        f.save();
      },
      /Duplicate migration identity/,
    ],
    [(f) => f.add("unknown/202610041000_new.sql"), /Unknown module/],
    [(f) => f.add("modules/metals/migrations/202610041000_new.sql", [], "unknown"), /Unknown module/],
    [(f) => f.add("sources/202610041000_new.sql", [], "publication"), /noncanonical/],
    [(f) => write(f.root, { "modules/policy/migrations/202610041000_hidden.sql": "SELECT 1;" }), /Unregistered/],
    [
      (f) => {
        f.add("policy/202610041000_duplicate.sql");
        f.add("modules/policy/migrations/202610041000_duplicate.sql");
      },
      /Duplicate migration filename/,
    ],
    [
      (f) => {
        f.manifest.migrations.push({ name: "../escape.sql", dependsOn: [] });
        f.save();
      },
      /noncanonical/,
    ],
    [(f) => f.add("sources/202602300000_bad_date.sql"), /Invalid UTC/],
    [(f) => f.add("sources/202610041000_new.sql", ["sources/202610031000_missing.sql"]), /Missing dependency/],
    [
      (f) => {
        f.add("sources/202610041000_a.sql", ["sources/202610041001_b.sql"]);
        f.add("sources/202610041001_b.sql", ["sources/202610041000_a.sql"]);
      },
      /cycle/,
    ],
    [
      (f) => {
        symlinkSync(path.join(f.root, "database/migrations/0001_core.sql"), path.join(f.root, "database/migrations/escape.sql"));
      },
      /symlink/,
    ],
    ...["database", "database/migrations", "database/migrations/sources"].map(
      (name): InvalidCase => [
        (f) => {
          rmSync(path.join(f.root, name), { recursive: true, force: true });
          symlinkSync(path.join(ROOT, "database"), path.join(f.root, name));
        },
        /symlink/,
      ],
    ),
    ...["modules", "modules/policy", "modules/policy/migrations", "modules/policy/migrations/202610041000_new.sql"].map(
      (name): InvalidCase => [
        (f) => {
          f.add("modules/policy/migrations/202610041000_new.sql");
          rmSync(path.join(f.root, name), { recursive: true });
          symlinkSync(path.join(ROOT, "database"), path.join(f.root, name));
        },
        /symlink/,
      ],
    ),
  ];
  for (const [mutate, expected] of cases) {
    const f = fixture();
    mutate(f);
    assert.throws(() => loadMigrationInventory(f.root), expected);
  }
});
