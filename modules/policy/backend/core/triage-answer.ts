/**
 * 法规初筛的答案 (TASK-0921): the stored answers and what they change, kept out of the write side (domain/) so that
 * publication and the re-gate read them without importing the old pipeline. Buying an answer stays in domain/triage.ts.
 */
import { sql, type Db } from "@amp/backend/db";
import { promptVersion } from "@amp/backend/editorial/prompts";
import type { PolicyTheme, Policy } from "@amp/contracts/http/public";
import type { z } from "zod";
import { POLICY_THEME_LABELS } from "../reader-copy.ts";
import { readCachedPolicyText } from "./provision-store.ts";
import { gateDocument, type InstrumentGateResult } from "./instrument-gate.ts";
import { readPolicyMetadataObservation } from "./metadata.ts";
import { WRITTEN_ANEW } from "./quality-binding.ts";

export const TRIAGE_PROMPT = "policy-triage";
/** What the 初筛 is asked now; an answer is kept under it. */
export const triageRecipe = () => `policy-triage-2/${WRITTEN_ANEW}/${promptVersion(TRIAGE_PROMPT)}`;
/** Lowest importance that goes on to the complete interpretation (fulltext, interpret, verify). */
export const TRIAGE_COMPLETE_FROM = 3;

export const TRIAGE_VERDICTS = ["mining_instrument", "not_mining", "not_instrument", "uncertain"] as const;
export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number];
export type TriageResult = {
  verdict: TriageVerdict;
  importance: number | null;
  title_zh: string | null;
  summary_zh: string | null;
  themes: z.infer<typeof PolicyTheme>[];
  evidence: { part: string; quote: string }[];
  reason_zh: string;
  recipe: string;
};

/**
 * What the 初筛 is asked about: every instrument and draft, whether or not the keywords find mining in it, and the single
 * decisions on mining, of which a few (a large project taken into an investment regime) weigh as much as a rule.
 */
export const asksTriage = (gate: InstrumentGateResult): boolean =>
  gate.publishable || gate.reason === "not_mining" || (gate.reason === "individual_act" && gate.mining);
/**
 * The keyword gate as amended by a triage answer. Structural refusals (another country's draft, a notice, a personnel
 * act, an unknown kind, a missing number) always stand; an uncertain or missing answer leaves the keyword decision unchanged.
 */
export function gateWithTriage(gate: InstrumentGateResult, triage: TriageResult | null): InstrumentGateResult {
  if (!triage || triage.verdict === "uncertain" || !asksTriage(gate)) return gate;
  const detail = `AI 初筛：${triage.reason_zh}`,
    recipe = `${gate.recipe}+${triage.recipe}`;
  if (triage.verdict === "mining_instrument")
    return { ...gate, mining: true, publishable: true, reason: gate.final ? "instrument" : "upcoming", detail, recipe };
  if (triage.verdict === "not_mining") return { ...gate, mining: false, publishable: false, reason: "not_mining", detail, recipe };
  return { ...gate, publishable: false, reason: gate.reason === "individual_act" ? "individual_act" : "not_normative", detail, recipe };
}
/**
 * What a triaged mining instrument adds to its public projection (TASK-0922): the Chinese title (a Chinese original keeps
 * its own), the one-line summary, the themes and the importance. Anything else, or no answer, leaves the projection as is.
 */
export function withTriageFacts(policy: Policy, triage: TriageResult | null, originalIsChinese: boolean): Policy {
  if (triage?.verdict !== "mining_instrument") return policy;
  return {
    ...policy,
    title: originalIsChinese || !triage.title_zh ? policy.title : triage.title_zh,
    summary: policy.summary ?? triage.summary_zh,
    themes: policy.themes.length ? policy.themes : triage.themes.map((code) => ({ code, label: POLICY_THEME_LABELS[code] })),
    importance: triage.importance,
  };
}
/**
 * Whether a revision the keyword gate let through goes on to the complete interpretation. Only a definite answer narrows
 * it: no answer (triage did not run) and an uncertain answer (including a failed format or quote check) keep the earlier
 * path, so nothing loses its interpretation because the triage could not decide.
 */
export const triageWantsComplete = (triage: TriageResult | null) =>
  !triage || triage.verdict === "uncertain" || (triage.verdict === "mining_instrument" && (triage.importance ?? 0) >= TRIAGE_COMPLETE_FROM);

/**
 * The answer that publication and routing go by, and the receipt behind it: that of today's recipe, also where a later
 * one has been taken back since. Until the revision has one it is the newest of any other, so that a changed prompt does
 * not drop every decision back to the keyword gate.
 */
export async function decidingPolicyTriage(revisionId: string, db: Db = sql): Promise<{ result: TriageResult; receiptId: number | null } | null> {
  const [row] = await db<{ result: TriageResult; receipt_id: string | null }[]>`SELECT result,receipt_id FROM policy.triage_results
    WHERE revision_id=${revisionId} ORDER BY recipe=${triageRecipe()} DESC,created_at DESC,recipe DESC LIMIT 1`;
  return row ? { result: row.result, receiptId: row.receipt_id === null ? null : Number(row.receipt_id) } : null;
}
export const readLatestPolicyTriage = async (revisionId: string, db: Db = sql): Promise<TriageResult | null> =>
  (await decidingPolicyTriage(revisionId, db))?.result ?? null;

/** The keyword gate for an archived revision, read the same way publication reads it. */
export async function keywordGate(input: { expressionId: string; revisionId: string; sourceId: string }) {
  return (await keywordView(input))?.gate ?? null;
}
async function keywordView(input: { expressionId: string; revisionId: string; sourceId: string }) {
  const meta = await readPolicyMetadataObservation(input.expressionId);
  if (!meta || meta.documentRevisionId !== input.revisionId) return null;
  const [expression] = await sql<{ language: string }[]>`SELECT language FROM policy.expressions WHERE id=${input.expressionId}`;
  return { gate: gateDocument(meta, await readCachedPolicyText(input.revisionId), expression?.language ?? null), title: meta.originalTitle };
}
export type TriagedRevision = {
  sourceId: string;
  materialId: string;
  expressionId: string;
  revisionId: string;
  title: string;
  keyword: InstrumentGateResult;
  triage: TriageResult;
};
/**
 * Every current workflow revision with the answer that decides, beside the keyword gate's reading of it (for the shadow report),
 * and how many revisions wait in the triage stage. Read-only.
 */
export async function listTriagedRevisions(): Promise<{ revisions: TriagedRevision[]; waiting: number }> {
  const rows = await sql<{ source_id: string; material_id: string; expression_id: string; revision_id: string; result: TriageResult | null }[]>`
    SELECT w.source_id,w.material_id,w.expression_id,w.document_revision_id AS revision_id,
      (SELECT t.result FROM policy.triage_results t WHERE t.revision_id=w.document_revision_id
        ORDER BY t.recipe=${triageRecipe()} DESC,t.created_at DESC,t.recipe DESC LIMIT 1) AS result
    FROM policy.material_workflows w WHERE w.expression_id IS NOT NULL AND w.document_revision_id IS NOT NULL
    ORDER BY w.source_id,w.material_id`;
  const [waiting] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM policy.material_workflows WHERE stage='triage'`;
  const revisions: TriagedRevision[] = [];
  for (const row of rows) {
    if (!row.result) continue;
    const view = await keywordView({ expressionId: row.expression_id, revisionId: row.revision_id, sourceId: row.source_id });
    if (!view) continue;
    revisions.push({
      sourceId: row.source_id,
      materialId: row.material_id,
      expressionId: row.expression_id,
      revisionId: row.revision_id,
      title: view.title,
      keyword: view.gate,
      triage: row.result,
    });
  }
  return { revisions, waiting: waiting?.n ?? 0 };
}
