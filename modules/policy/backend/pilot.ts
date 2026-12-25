/**
 * Operator switches for the policy-line restart (DEC-78补充·五项决定与降本原则 item 5; 法规线重启设计 §4/§7). Read on
 * every call, like the collection switches, so tests and a restarted process observe the current environment.
 *
 * - POLICY_PILOT_ENABLED=true resumes the two stages that call no model: archive (directory scans and original
 *   acquisition) and structure (extraction and provisions). It adds to, never replaces, COLLECT_ENABLED,
 *   COLLECT_POLICY_ENABLED and the Owner's runtime holds; the policy list then says “试点范围更新中”.
 * - POLICY_MODEL_STAGES_ENABLED=true is required before any policy model purpose runs (policy_fulltext,
 *   policy_interpret, policy_verify, policy_group). The Owner set no budget cap on 2026-11-05; cost is bounded by design (modules/policy/README.md
 *   “成本设计”): translation memory, change-only interpretation, deterministic verification and grouping, and paid
 *   calls only in the provider's off-peak hours. MODEL_CALLS_ENABLED alone never starts these stages.
 * - POLICY_VISION_ENABLED=true is additionally required before scans, pictures and Word files are sent to the paid
 *   document recognition (TASK-1062, pipeline/reading/recognition.ts). Without it a document that needs them is marked
 *   needs_manual and nothing is sent.
 * - POLICY_TRIAGE_ENFORCE=true lets the stored 法规初筛 answers (TASK-0921) decide publication: hide what the model judged
 *   not a mining instrument, release what the keyword gate wrongly refused, and add the Chinese title and importance.
 *   Off (the default) is the shadow: triage runs and is stored, publication stays exactly as the keyword gate decides,
 *   and `node scripts/policy-regate.ts --triage-shadow` reports what enforcing would change.
 * - POLICY_EXAM_ENABLED=true lets the worker sit the policy exam (TASK-1061, exam-job.ts; docs/runbooks/exam.md): a paper
 *   that passes gives full interpretations their place on the site, one that fails takes it back. It needs none of the
 *   switches above, but obeys the pause of the policy line's processing and MODEL_CALLS_ENABLED. Off, nothing is sat,
 *   and what was given ends by itself within 30 days.
 * - POLICY_NEWS_TIPS=off stops 新闻反查官方原文 (TASK-0923): the policy line no longer reads the news line's stored links
 *   as tips. On by default; the rest of the policy line runs the same either way, and the news line is never touched.
 */
import { environmentValue, sourceCollectionEnabled } from "@amp/backend/config";

export const policyPilotEnabled = () => environmentValue("POLICY_PILOT_ENABLED") === "true";
export const policyModelStagesEnabled = () => environmentValue("POLICY_MODEL_STAGES_ENABLED") === "true";
export const policyNewsTipsEnabled = () => environmentValue("POLICY_NEWS_TIPS") !== "off";
export const policyTriageEnforced = () => environmentValue("POLICY_TRIAGE_ENFORCE") === "true";
export const policyExamEnabled = () => environmentValue("POLICY_EXAM_ENABLED") === "true";
export const policyVisionEnabled = () => policyModelStagesEnabled() && environmentValue("POLICY_VISION_ENABLED") === "true";
/** Archive may run: the general and policy collection switches are on and the operator has resumed the pilot. */
export const policyArchiveEnabled = () => sourceCollectionEnabled("policy") && policyPilotEnabled();

export class PolicyModelStagesDisabled extends Error {
  constructor() {
    super("Policy model stages are off (POLICY_MODEL_STAGES_ENABLED is not true)");
  }
}
