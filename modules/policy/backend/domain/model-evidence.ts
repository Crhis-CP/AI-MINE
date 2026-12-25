import { z } from "zod";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import type { readPolicyResponse } from "@amp/backend/providers/receipts";
export const PolicyModelQualificationKey = z.string().regex(/^pmodel1:[a-f0-9]{64}$/u);
export type ModelEvidence = {
  receiptId: number;
  attemptId: string;
  /** The prompt it answered, which says what part it had in a page. */
  prompt: string | null;
  service: string;
  requestedModel: string | null;
  reportedModel: string | null;
  configurationHash: string | null;
  connectionId: string | null;
  connectionRevision: number | null;
};
type Proof = NonNullable<Awaited<ReturnType<typeof readPolicyResponse>>>;
type Physical = Pick<
  Proof,
  "receiptId" | "attemptId" | "service" | "model" | "request" | "response" | "configuration_hash" | "connection_id" | "connection_revision"
>;
/** Only this exact physical response supplies its configuration; the logical receipt request is not evidence. */
export function policyModelEvidence(proof: Physical): ModelEvidence {
  const reported = (proof.response as { model?: unknown })?.model,
    { promptVersion } = proof.request;
  return {
    receiptId: proof.receiptId,
    attemptId: proof.attemptId,
    prompt: typeof promptVersion === "string" ? promptVersion.split("@")[0]! : null,
    service: proof.service,
    requestedModel: proof.model,
    reportedModel: typeof reported === "string" && reported.trim() ? reported : null,
    configurationHash: proof.configuration_hash,
    connectionId: proof.connection_id,
    connectionRevision: proof.connection_revision,
  };
}
export function policyModelQualificationKey(evidence: Omit<ModelEvidence, "prompt">): string | null {
  const { service, requestedModel, reportedModel, configurationHash, connectionId, connectionRevision } = evidence;
  if (!service?.trim() || !requestedModel?.trim() || !reportedModel?.trim() || !/^[a-f0-9]{64}$/u.test(configurationHash ?? "")) return null;
  if (service.startsWith("registered:")) {
    if (!connectionId || service !== `registered:${connectionId}` || !Number.isSafeInteger(connectionRevision) || connectionRevision! <= 0) return null;
  } else if (connectionId !== null || connectionRevision !== null) return null;
  return `pmodel1:${sha256(stableJson([service, requestedModel, reportedModel, configurationHash]))}`;
}
/**
 * Which model had which part in a page, as `policy-verify=pmodel1:…`: one that was examined interpreting has not been
 * examined checking. None at all when one of them cannot be named, for such a page rests on somebody nobody knows.
 */
export function policyModelParts(evidence: readonly ModelEvidence[]): string[] {
  const parts = evidence.map((one) => {
    const key = policyModelQualificationKey(one);
    return one.prompt && key ? `${one.prompt}=${key}` : null;
  });
  return parts.includes(null) ? [] : [...new Set(parts as string[])].sort();
}
/** The question a reply was sent for: its name, its recipe and the hash of its words, whichever archive of the document it was asked for. */
export const questionAsked = (manifest: unknown): string =>
  stableJson(
    ((manifest ?? {}) as { upstream_artifacts?: Record<string, unknown>[] }).upstream_artifacts?.map(({ kind, id, version, content_hash }) => [
      kind,
      id,
      version,
      content_hash,
    ]) ?? null,
  );
export function policyModelQualification(evidence: readonly ModelEvidence[]) {
  const keys = evidence.map(policyModelQualificationKey);
  return {
    models: [...new Set(keys.filter((value): value is string => value !== null))].sort(),
    modelEvidenceComplete: keys.length > 0 && keys.every((value) => value !== null),
  };
}
