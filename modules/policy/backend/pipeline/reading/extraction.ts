/** The reading of one archived original, made once and kept (TASK-1062): policy.document_extractions. */
import { sql } from "@amp/backend/db";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { type ExtractionProfile, type PolicyExtraction, validateProfile } from "../../core/extraction-parse.ts";
import { EXTRACTION_RECIPE } from "../../core/extraction-recipe.ts";
import { assertOriginalPermissions, readPolicyOriginal } from "../../core/originals.ts";
import { readDocument } from "./document.ts";
import { recognitionProof, storedRecognitions } from "./recognition.ts";

/** What the current original says, with every recognition bought for its files so far. */
export async function extractPolicyOriginal(expressionId: string, profileValue: ExtractionProfile): Promise<PolicyExtraction> {
  const profile = { ...profileValue };
  validateProfile(profile);
  const snapshot = await readPolicyOriginal(expressionId);
  if (!snapshot) throw new Error("Policy original not found");
  const known = await storedRecognitions(snapshot.resources.flatMap((file) => file.sha256 ?? [])),
    proof = recognitionProof(known),
    recipe = proof ? `${EXTRACTION_RECIPE}/recognised-${proof}` : EXTRACTION_RECIPE,
    profileHash = sha256(stableJson(profile));
  const [cached] = await sql<
    { result: PolicyExtraction }[]
  >`SELECT result FROM policy.document_extractions WHERE revision_id=${snapshot.revisionId} AND recipe=${recipe} AND profile_hash=${profileHash}`;
  if (cached) return cached.result;
  const result = await readDocument(
    { revisionId: snapshot.revisionId, language: snapshot.language, title: snapshot.manifest.officialTitle, resources: snapshot.resources },
    profile,
    (file) => known.get(file.sha256) ?? null,
  );
  await sql.begin(async (tx) => {
    await assertOriginalPermissions(tx, snapshot.sourceId, snapshot.permissionVersion, snapshot.manifest.resources, snapshot.manifest.identity, true);
    const [current] = await tx`SELECT current_revision_id FROM policy.expressions WHERE id=${expressionId} FOR SHARE`;
    if (current?.current_revision_id !== snapshot.revisionId) throw new Error("Policy original head changed");
    await tx`INSERT INTO policy.document_extractions(revision_id,recipe,profile_hash,result) VALUES(${snapshot.revisionId},${recipe},${profileHash},${tx.json(result)}) ON CONFLICT DO NOTHING`;
  });
  return result;
}
