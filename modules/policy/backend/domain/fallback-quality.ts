import { sql, type Db } from "@amp/backend/db";
import { promptVersion } from "@amp/backend/editorial/prompts";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { POLICY_MODEL_BINDING_VERSION, WRITTEN_ANEW } from "../core/quality-binding.ts";
import { FULLTEXT_CANDIDATE_RECIPE } from "./fulltext-candidate.ts";

import type { PolicyFallbackContext } from "@amp/backend/providers/model-fallback";
export type { PolicyFallbackContext };
/** Translation: the words of its prompt and the form of its replies, with `WRITTEN_ANEW` once that has been raised. */
export const policyFulltextRecipeVersion = () =>
  [promptVersion("policy-fulltext"), FULLTEXT_CANDIDATE_RECIPE, ...(WRITTEN_ANEW ? [WRITTEN_ANEW] : [])].join("/");
/** Interpretation recipe 3 (TASK-1064): every statement stands or falls by itself; a changed text is read anew as a whole. */
export const INTERPRETATION_PROMPTS = ["policy-interpret", "policy-verify"] as const;
export const currentInterpretationRecipe = () =>
  sha256(stableJson(["policy-interpretation-3", WRITTEN_ANEW, ...INTERPRETATION_PROMPTS.map((n) => promptVersion(n))]));
export const currentInterpretationQualification = () => `${currentInterpretationRecipe()}/explicit-reference-2/${POLICY_MODEL_BINDING_VERSION}`;
/** Read the same existing Owner release. No fallback-specific quality bypass or automatic grant. */
export async function policyFallbackQuality(modelKey: string, context?: PolicyFallbackContext, sourceIds: readonly string[] = [], db: Db = sql) {
  const currentText = policyFulltextRecipeVersion();
  if (context && (context.interpretationRecipe !== currentInterpretationQualification() || context.fulltextRecipe !== currentText)) return null;
  const rows = await db<
    { id: string; source_ids: string[]; languages: string[]; fulltext_recipe: string; interpretation_recipe: string }[]
  >`SELECT id,source_ids,languages,fulltext_recipe,interpretation_recipe FROM policy.quality_releases
 WHERE NOT revoked AND reviewed_by='owner' AND reviewed_at<=now() AND valid_until>now() AND ${modelKey}=ANY(models)
 AND interpretation_recipe=${currentInterpretationQualification()} ORDER BY valid_until DESC,id`;
  return (
    rows.find(
      (r) => r.fulltext_recipe === currentText && sourceIds.every((s) => r.source_ids.includes(s)) && (!context || r.languages.includes(context.language)),
    ) ?? null
  );
}
