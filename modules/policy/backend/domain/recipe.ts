import { promptVersion } from "@amp/backend/editorial/prompts";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { EXTRACTION_RECIPE } from "../core/extraction-recipe.ts";
import { POLICY_PLAN_LIMITS } from "./processing-plan.ts";
import { currentInterpretationRecipe } from "./fallback-quality.ts";
import { FULLTEXT_CANDIDATE_RECIPE } from "./fulltext-candidate.ts";
import { triageRecipe } from "./triage.ts";
/** The exact processing inputs watched by the bounded worker sweep; acquisition revisions stay immutable. */
export function currentPolicyProcessingRecipe() {
  return sha256(
    stableJson([
      EXTRACTION_RECIPE,
      POLICY_PLAN_LIMITS,
      "prose-fragments-2",
      "publication-projection-3",
      FULLTEXT_CANDIDATE_RECIPE,
      currentInterpretationRecipe(),
      triageRecipe(),
      promptVersion("policy-fulltext"),
    ]),
  );
}
