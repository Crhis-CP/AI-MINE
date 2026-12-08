/**
 * 法规初筛 (TASK-0921): one inexpensive model call per archived revision decides whether the document is a final legal
 * instrument that concerns mining, how important it is (1–5), its faithful Chinese title and a one-line summary. The
 * keyword gate (core/instrument-gate.ts) still runs first and still settles drafts, personnel, individual acts and
 * unrecognised kinds for free; only its keyword “与矿业无关 / 有关” answer is replaced by this reading.
 *
 * Every quote is checked word for word against the request's own parts; an answer that fails the check, or does not
 * parse, is stored as `uncertain` (the keyword answer stands) and is never bought a second time for the same input.
 */
import { z } from "zod";
import { promptText, promptVersion } from "@amp/backend/editorial/prompts";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { sql, type Db } from "@amp/backend/db";
import { extractJson, ModelOutputError } from "@amp/backend/providers/llm";
import { isModelRouteWaiting } from "@amp/backend/providers/model-fallback";
import {
  readPolicyResponse,
  readPolicyResponseForReceipt,
  readPolicyStageResponses,
  settlePolicyResponse,
  ReceiptBusyError,
  ReceiptUnknownError,
  ProviderRejectedError,
} from "@amp/backend/providers/receipts";
import { RuntimeControlPaused, RuntimeControlStale, runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { PolicyTheme, type Policy } from "@amp/contracts/http/public";
import { POLICY_THEME_LABELS } from "../reader-copy.ts";
import { createPolicyGateway, PolicyInputChangedError, type PreparedPolicyInput } from "../provider.ts";
import { readPolicyOriginal } from "../core/originals.ts";
import { readCachedPolicyText } from "../core/provision-store.ts";
import { classifyInstrument, type InstrumentGateResult } from "../core/instrument-gate.ts";
import { readPolicyMetadataObservation } from "../core/metadata.ts";
import { processingControl, withCurrentPolicyOriginal, PolicyRunStaleError } from "./fulltext-store.ts";

export const TRIAGE_PROMPT = "policy-triage";
export const triageRecipe = () => `policy-triage-1/${promptVersion(TRIAGE_PROMPT)}`;
/** Characters of the program-extracted text head sent with the title (the gate reads the same head). */
export const TRIAGE_HEAD_CHARS = 6000;
const PART_CHARS = 600;
/** Lowest importance that goes on to the complete interpretation (fulltext, interpret, verify). */
export const TRIAGE_COMPLETE_FROM = 3;

export const TRIAGE_VERDICTS = ["mining_instrument", "not_mining", "not_instrument", "uncertain"] as const;
export type TriageVerdict = (typeof TRIAGE_VERDICTS)[number];
const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\0") && !value.includes("�") && value.isWellFormed());
export const TriageReply = z
  .object({
    verdict: z.enum(TRIAGE_VERDICTS),
    importance: z.number().int().min(1).max(5).nullable(),
    title_zh: line(80),
    summary_zh: line(120).nullable(),
    themes: z.array(PolicyTheme).max(7),
    evidence: z.array(z.object({ part: z.string(), quote: line(200) })).max(3),
    reason_zh: line(60),
  })
  .superRefine((value, ctx) => {
    const mining = value.verdict === "mining_instrument";
    if (mining !== (value.importance !== null)) ctx.addIssue({ code: "custom", message: "importance only for mining instruments" });
    if (mining !== (value.summary_zh !== null)) ctx.addIssue({ code: "custom", message: "summary only for mining instruments" });
  });
export type TriageReply = z.infer<typeof TriageReply>;
export type TriagePart = { ref: string; text: string };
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
export type TriageDocument = {
  jurisdiction: string | null;
  authority: string | null;
  documentType: string | null;
  title: string;
  number: string | null;
  language: string;
};

const squash = (value: string) => value.replace(/\s+/gu, " ").trim();
/** The text head cut into paragraph-sized parts p1…pn, at most TRIAGE_HEAD_CHARS characters in all. */
export function triageParts(text: string): TriagePart[] {
  const parts: TriagePart[] = [];
  let used = 0;
  for (const paragraph of text
    .split(/\n\s*\n|\n/u)
    .map(squash)
    .filter(Boolean)) {
    for (let start = 0; start < paragraph.length && used < TRIAGE_HEAD_CHARS; start += PART_CHARS) {
      const piece = paragraph.slice(start, Math.min(start + PART_CHARS, start + TRIAGE_HEAD_CHARS - used));
      parts.push({ ref: `p${parts.length + 1}`, text: piece });
      used += piece.length;
    }
    if (used >= TRIAGE_HEAD_CHARS) break;
  }
  return parts;
}
/** The exact request body: identity as recorded by the source, then the parts. No internal identifiers. */
export function triagePayload(document: TriageDocument, parts: TriagePart[]) {
  return {
    document: {
      jurisdiction: document.jurisdiction,
      authority: document.authority,
      document_type: document.documentType,
      title: document.title,
      number: document.number,
      language: document.language,
    },
    parts,
  };
}
/** Validate one decoded answer against its own request: schema, then every quote word for word in the named part. */
export function checkTriage(value: unknown, parts: TriagePart[], recipe: string): TriageResult {
  const uncertain = (reason: string): TriageResult => ({
    verdict: "uncertain",
    importance: null,
    title_zh: null,
    summary_zh: null,
    themes: [],
    evidence: [],
    reason_zh: reason,
    recipe,
  });
  const parsed = TriageReply.safeParse(value);
  if (!parsed.success) return uncertain("初筛回答不合格式");
  const reply = parsed.data;
  const byRef = new Map(parts.map((part) => [part.ref, squash(part.text)]));
  for (const item of reply.evidence) {
    const text = byRef.get(item.part);
    if (!text?.includes(squash(item.quote))) return uncertain("初筛引文在原文里找不到");
  }
  if (reply.verdict !== "uncertain" && parts.length && !reply.evidence.length) return uncertain("初筛没有给出原文依据");
  return { ...reply, themes: [...new Set(reply.themes)], recipe };
}

/**
 * The keyword gate as amended by a triage answer. Structural refusals (draft, notice, personnel, individual act,
 * unknown kind, missing number) always stand; an uncertain or missing answer leaves the keyword decision unchanged.
 */
export function gateWithTriage(gate: InstrumentGateResult, triage: TriageResult | null): InstrumentGateResult {
  if (!triage || triage.verdict === "uncertain" || (gate.reason !== "instrument" && gate.reason !== "not_mining")) return gate;
  const detail = `AI 初筛：${triage.reason_zh}`,
    recipe = `${gate.recipe}+${triage.recipe}`;
  if (triage.verdict === "mining_instrument") return { ...gate, mining: true, publishable: true, reason: "instrument", detail, recipe };
  return {
    ...gate,
    mining: false,
    publishable: false,
    reason: triage.verdict === "not_mining" ? "not_mining" : "not_normative",
    detail,
    recipe,
  };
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

/** The answer bought under the current recipe: decides whether a new answer is bought. */
export async function readPolicyTriage(revisionId: string, db: Db = sql): Promise<TriageResult | null> {
  const [row] = await db<{ result: TriageResult }[]>`SELECT result FROM policy.triage_results WHERE revision_id=${revisionId} AND recipe=${triageRecipe()}`;
  return row?.result ?? null;
}
/**
 * The newest stored answer for a revision under any recipe: what publication and routing use, so a prompt change does
 * not drop every decision back to the keyword gate until each revision is triaged again.
 */
export async function readLatestPolicyTriage(revisionId: string, db: Db = sql): Promise<TriageResult | null> {
  const [row] = await db<{ result: TriageResult }[]>`
    SELECT result FROM policy.triage_results WHERE revision_id=${revisionId} ORDER BY created_at DESC,recipe DESC LIMIT 1`;
  return row?.result ?? null;
}

/** The keyword gate for an archived revision, read the same way publication reads it. */
async function keywordGate(input: { expressionId: string; revisionId: string; sourceId: string }) {
  return (await keywordView(input))?.gate ?? null;
}
async function keywordView(input: { expressionId: string; revisionId: string; sourceId: string }) {
  const meta = await readPolicyMetadataObservation(input.expressionId);
  if (!meta || meta.documentRevisionId !== input.revisionId) return null;
  const [expression] = await sql<{ language: string }[]>`SELECT language FROM policy.expressions WHERE id=${input.expressionId}`;
  const text = await readCachedPolicyText(input.revisionId);
  const gate = classifyInstrument({
    title: meta.originalTitle,
    number: meta.documentNumber,
    issuer: meta.authority,
    excerpt: text.slice(0, 8000),
    documentType: meta.documentType,
    language: expression?.language ?? null,
    sourceId: input.sourceId,
  });
  return { gate, title: meta.originalTitle };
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
 * Every current workflow revision with a stored answer, beside the keyword gate's reading of it (for the shadow report),
 * and how many revisions wait in the triage stage. Read-only.
 */
export async function listTriagedRevisions(): Promise<{ revisions: TriagedRevision[]; waiting: number }> {
  const rows = await sql<{ source_id: string; material_id: string; expression_id: string; revision_id: string; result: TriageResult | null }[]>`
    SELECT w.source_id,w.material_id,w.expression_id,w.document_revision_id AS revision_id,
      (SELECT t.result FROM policy.triage_results t WHERE t.revision_id=w.document_revision_id ORDER BY t.created_at DESC,t.recipe DESC LIMIT 1) AS result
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
/**
 * Whether this revision still needs a triage answer: none stored under the current recipe, and the keyword gate did not
 * already refuse it for a structural reason (a draft, a personnel act and the like is never bought a model call).
 */
export async function policyTriageNeeded(input: { expressionId: string; revisionId: string; sourceId: string }) {
  if (await readPolicyTriage(input.revisionId)) return false;
  const gate = await keywordGate(input);
  return !!gate && (gate.reason === "instrument" || gate.reason === "not_mining");
}
/** Whether a revision goes on to the complete interpretation: only a triaged mining instrument of enough importance. */
export async function policyTriageWantsComplete(revisionId: string) {
  return triageWantsComplete(await readLatestPolicyTriage(revisionId));
}

type Proof = NonNullable<Awaited<ReturnType<typeof readPolicyResponse>>>;
export type PolicyTriageStatus =
  | "triaged"
  | "paused"
  | "waiting_control"
  | "waiting_receipt"
  | "blocked_unknown"
  | "provider_unavailable"
  | "stale"
  | "invalid_receipt_proof"
  | "no_original"
  | "not_needed";
export type PolicyTriageRun = { status: PolicyTriageStatus; triage: TriageResult | null; requestsAttempted: number };

/** An explicit worker invocation: at most one paid request; a stored answer or a recovered paid response costs nothing. */
export async function runPolicyTriage(expressionId: string, options: { root: AbortSignal }): Promise<PolicyTriageRun> {
  let requestsAttempted = 0;
  const done = (status: PolicyTriageStatus, triage: TriageResult | null = null) => ({ status, triage, requestsAttempted });
  const snapshot = await readPolicyOriginal(expressionId).catch(() => null);
  if (!snapshot) return done("no_original");
  const recipe = triageRecipe();
  const stored = await readPolicyTriage(snapshot.revisionId);
  if (stored) return done("triaged", stored);
  const gate = await keywordGate({ expressionId, revisionId: snapshot.revisionId, sourceId: snapshot.sourceId });
  if (!gate || (gate.reason !== "instrument" && gate.reason !== "not_mining")) return done("not_needed");
  const runtimeControl = await runtimeControlSnapshot("policy", ["processing"]);
  if (runtimeControl.paused) return done("paused");
  const control = await processingControl(expressionId);
  if (control.paused) return done("paused");
  const run = { snapshot, expressionId, controlVersion: control.version, runtimeControl };
  const identity = snapshot.manifest.identity;
  const parts = triageParts(await readCachedPolicyText(snapshot.revisionId));
  const payload = triagePayload(
    {
      jurisdiction: identity.jurisdiction ?? null,
      authority: identity.authority ?? null,
      documentType: identity.documentType ?? null,
      title: snapshot.manifest.officialTitle,
      number: identity.documentNumber ?? null,
      language: snapshot.language,
    },
    parts,
  );
  const inputHash = sha256(stableJson([recipe, snapshot.revisionId, payload])),
    stageId = sha256(stableJson(["policy-triage", inputHash])),
    manifestId = sha256(stableJson(["policy-triage-revision", snapshot.revisionId]));
  const official = snapshot.resources.find((resource) => resource.url === snapshot.manifest.identity.officialUrl);
  // A metadata-only landing page is stored without a body; the manifest then names the first resource that has one.
  const main = official?.sha256 ? official : snapshot.resources.find((resource) => resource.sha256);
  if (!main?.sha256) return done("no_original");
  const input: PreparedPolicyInput = {
    usageObject: { kind: "policy", id: snapshot.versionId },
    manifest: {
      schema_version: 1,
      kind: "source_materials",
      lane: "policy",
      materials: [
        {
          source_id: snapshot.sourceId,
          material_id: sha256(stableJson([expressionId, main.url])),
          revision: snapshot.sequence,
          content_hash: main.sha256,
          resource: { url: main.url, document_type: identity.documentType, attachment: main.attachment },
        },
      ],
      upstream_artifacts: [{ kind: "policy_stage_input", id: stageId, version: recipe, content_hash: inputHash, manifest_id: manifestId }],
    },
    system: promptText(TRIAGE_PROMPT),
    user: stableJson(payload),
    promptVersion: promptVersion(TRIAGE_PROMPT),
    recipeVersion: recipe,
    controlRevision: String(control.version),
    processingAllowed: true,
  };
  const matches = (proof: Proof) =>
    proof.purpose === "policy_triage" &&
    proof.request.promptVersion === input.promptVersion &&
    proof.request.systemHash === sha256(input.system) &&
    proof.request.userHash === sha256(input.user) &&
    stableJson(proof.request.manifest) === stableJson(input.manifest);
  try {
    let proof = (await readPolicyStageResponses(stageId)).find(matches) ?? null;
    if (!proof) {
      const gateway = createPolicyGateway({
        runtimeControl,
        root: options.root,
        resolve: async (ref, purpose) => {
          if (purpose !== "policy_triage" || ref.id !== stageId || ref.version !== recipe) return null;
          // Re-checked on every resolve, right before sending: a pause, a control change, a new original or a withdrawn
          // permission stops the request before it is paid for (as the fulltext resolver does).
          await withCurrentPolicyOriginal(run, async () => {});
          return input;
        },
      });
      requestsAttempted++;
      try {
        const reply = await gateway.chat({ input: { id: stageId, version: recipe }, purpose: "policy_triage", schema: z.unknown(), maxTokens: 1024 });
        proof = reply.attemptId ? await readPolicyResponse({ receiptId: reply.receiptId, attemptId: reply.attemptId }) : null;
        if (!reply.attemptId) return done("blocked_unknown");
      } catch (error) {
        if (!(error instanceof ModelOutputError) || error.receiptId === null) throw error;
        proof = await readPolicyResponseForReceipt(error.receiptId);
      }
      if (!proof || !matches(proof)) return done("invalid_receipt_proof");
    }
    const decoded = decode(proof);
    const triage = checkTriage(decoded, parts, recipe);
    // An honest “uncertain” is an accepted answer; only a reply the check had to downgrade is settled as rejected.
    const accepted = triage.verdict !== "uncertain" || TriageReply.safeParse(decoded).data?.verdict === "uncertain";
    const saved = await withCurrentPolicyOriginal(run, async (tx) => {
      const settled = await settlePolicyResponse(tx, { receiptId: proof!.receiptId, attemptId: proof!.attemptId }, accepted);
      if (!settled) return false;
      await tx`INSERT INTO policy.triage_results(revision_id,recipe,expression_id,verdict,importance,result,receipt_id)
        VALUES(${snapshot.revisionId},${recipe},${expressionId},${triage.verdict},${triage.importance},${tx.json(triage as never)},${proof!.receiptId})
        ON CONFLICT(revision_id,recipe) DO NOTHING`;
      return true;
    });
    if (!saved) return done("blocked_unknown");
    return done("triaged", (await readPolicyTriage(snapshot.revisionId)) ?? triage);
  } catch (error) {
    const status: PolicyTriageStatus | null =
      error instanceof RuntimeControlPaused
        ? "paused"
        : error instanceof RuntimeControlStale
          ? "waiting_control"
          : error instanceof ReceiptUnknownError
            ? "blocked_unknown"
            : error instanceof ReceiptBusyError
              ? "waiting_receipt"
              : error instanceof ProviderRejectedError || isModelRouteWaiting(error)
                ? "provider_unavailable"
                : error instanceof PolicyRunStaleError || error instanceof PolicyInputChangedError
                  ? "stale"
                  : null;
    if (!status) throw error;
    return done(status);
  }
}
function decode(proof: Proof): unknown {
  const response = proof.response as { choices?: { message?: { content?: string }; finish_reason?: string }[] };
  const choice = response?.choices?.[0];
  if (!choice?.message?.content || (choice.finish_reason && choice.finish_reason !== "stop")) return null;
  try {
    return extractJson(choice.message.content);
  } catch {
    return null;
  }
}
