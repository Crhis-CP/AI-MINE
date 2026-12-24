/**
 * Interprets one revision (法规线成本设计, TASK-1064). One that says word for word what the last one said takes over its
 * interpretation, for nothing. Any other is read anew as a whole, provision by provision (pipeline/interpretation/): a
 * statement may rest on more than it quotes, a day, an exception or a rate that has changed elsewhere, and the exam has
 * passed this way of reading and no other. Every question is a stage that the caller sends, stores and replays.
 */
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { extractJson } from "@amp/backend/providers/llm";
import { withoutUnconfirmed } from "../core/numbers.ts";
import { hanNumeral, placeAt } from "../core/places.ts";
import type { Dropped, Target } from "../pipeline/interpretation/check.ts";
import { interpretDocument, type InterpretationResult, type Provision } from "../pipeline/interpretation/interpret.ts";
import type { Interpretation } from "../pipeline/interpretation/items.ts";
import { UnusableReply } from "../pipeline/interpretation/reply.ts";
import type { SourcePart } from "../pipeline/interpretation/source.ts";
import type { PolicyPurpose } from "../provider.ts";
import type { PolicyFulltextValidation } from "./fulltext-candidate.ts";
import { originalText, policyUnits, type PolicyUnit, type RevisionUnits } from "./interpretation-units.ts";
import type { PolicyFulltextPlan, PolicyPart } from "./processing-plan.ts";

export type InterpretationStage = {
  id: string;
  inputHash: string;
  purpose: PolicyPurpose;
  prompt: string;
  payload: Record<string, unknown>;
  parts: PolicyPart[];
  /** The provider's response object as this stage reads it. Throws UnusableReply when nothing can be made of it. */
  read(response: unknown): unknown;
};
/** What the model is told of the document: what its page prints, and what the program has read from its text. */
export type DocumentTold = {
  title: string;
  number: string | null;
  authority: string | null;
  documentType: string | null;
  known: string[];
  /** The words of its text on when it begins and ends to apply. */
  force: string[];
  /** The documents it changes or repeals, as the program has read it. */
  targets: Target[];
  /** Whether it changes or ends other documents. */
  amends: boolean;
};
/** The last interpreted revision of the same document and language. */
export type PreviousInterpretation = {
  fulltextRunId: string;
  plan: PolicyFulltextPlan;
  document: DocumentTold;
  candidate: Interpretation;
  dropped: Dropped[];
};
export type InterpretationInput = {
  plan: PolicyFulltextPlan;
  fulltext: PolicyFulltextValidation;
  recipeVersion: string;
  jurisdiction: string;
  document: DocumentTold;
  previous?: PreviousInterpretation | null;
};
export type StageCaller = (stage: InterpretationStage) => Promise<unknown>;
export type InterpretationOutput = Awaited<ReturnType<typeof executePolicyInterpretation>>;
export class InterpretationCapacityError extends Error {}

/** Bytes of provision text per call; the rest of a stage is what is known, what is told already, and the claims. */
export const INTERPRET_CHUNK_BYTES = 16_000;
const STAGE_LIMIT = 40_000;
/** What one reply may take: the longest lists some thirty statements with their quotes, and a slow model writes three minutes at it. */
export const INTERPRETATION_MAX_TOKENS = 8_000;
export const INTERPRETATION_TIMEOUT_MS = 200_000;
const STATUS = { verified: "semantic_verified", excluded: "excluded", uncertain: "uncertain", failed: "semantic_failed" } as const;

/** The JSON of a finished reply. */
function replyJson(response: unknown): unknown {
  const choice = (response as { choices?: { message?: { content?: string }; finish_reason?: string }[] } | null)?.choices?.[0];
  if (!choice?.message?.content) throw new UnusableReply("回复是空的");
  if (choice.finish_reason && choice.finish_reason !== "stop") throw new UnusableReply("回复太长，没有写完");
  try {
    return extractJson(choice.message.content);
  } catch {
    throw new UnusableReply("回复不是 JSON");
  }
}

/** The parts of a revision with their provisions, and where a reader finds each word: 第5条a项, 附件二第3条. */
function sourceParts(plan: Pick<PolicyFulltextPlan, "parts" | "context">, units: RevisionUnits): Map<string, SourcePart> {
  const out = new Map<string, SourcePart>();
  const resources = [...new Set(plan.parts.map((part) => part.resourceUrl))];
  for (const [index, url] of resources.entries()) {
    const own = plan.parts.filter((part) => part.resourceUrl === url),
      texts = own.map(originalText);
    const inText = placeAt(texts.join("\n"), plan.context.language);
    const file = index === 0 ? "" : resources.length > 2 && index < 100 ? `附件${hanNumeral(index)}` : "附件";
    let from = 0;
    for (const [at, part] of own.entries()) {
      const text = texts[at]!,
        start = from;
      from += text.length + 1;
      out.set(part.partId, {
        ref: `p${plan.parts.indexOf(part) + 1}`,
        id: part.partId,
        text,
        confirmed: withoutUnconfirmed({ text, ...(part.unsure ? { unsure: part.unsure } : {}), ...(part.disputed ? { disputed: part.disputed } : {}) }),
        disputed: part.disputed ?? [],
        units: units.partUnits.get(part.partId) ?? [],
        place: (position) => {
          const place = inText(start + position),
            page = part.page ? `第${part.page}页` : "";
          if (!file) return place ?? (page || null);
          return place?.startsWith("附件") ? place : `${file}${place ?? page}`;
        },
      });
    }
  }
  return out;
}

/** All that an interpretation is made from, without the addresses and hashes that every capture gives anew. */
function madeFrom(document: DocumentTold, { parts }: PolicyFulltextPlan): string {
  const files = [...new Set(parts.map(({ resourceUrl }) => resourceUrl))];
  return stableJson([
    document,
    parts.map((part) => [files.indexOf(part.resourceUrl), originalText(part), part.page ?? null, part.unsure ?? null, part.disputed ?? null]),
  ]);
}
/** The last interpretation where nothing of this has changed; one that could not read everything is not kept. */
function takenOver(previous: PreviousInterpretation, plan: PolicyFulltextPlan, document: DocumentTold): InterpretationResult | null {
  const { candidate, dropped } = previous;
  if (candidate.unread.length || madeFrom(previous.document, previous.plan) !== madeFrom(document, plan)) return null;
  const now = new Map(previous.plan.parts.map(({ partId }, at) => [partId, plan.parts[at]!.partId]));
  return {
    status: candidate.relevance === "excluded" ? "excluded" : "verified",
    interpretation: { ...candidate, evidence: candidate.evidence.map((one) => ({ ...one, part_id: now.get(one.part_id)! })) },
    dropped,
    calls: { interpret: 0, verify: 0 },
  };
}

export async function executePolicyInterpretation(input: InterpretationInput, call: StageCaller) {
  const { plan, fulltext, document, previous } = input;
  if (
    fulltext.status !== "program_validated" ||
    fulltext.manifestHash !== plan.manifestHash ||
    fulltext.revisionId !== plan.revisionId ||
    fulltext.semantic_verified !== false ||
    fulltext.runtime_authorization !== "none"
  )
    throw new Error("fulltext_not_program_validated");
  const kept = previous ? takenOver(previous, plan, document) : null;
  const { status, interpretation, dropped, calls } = kept ?? (await interpretedAnew(input, call));
  return {
    status: STATUS[status],
    candidate: interpretation,
    /** What did not stand up to the original, and why: shown to the operator. */
    dropped,
    /** The run whose interpretation was taken over. */
    basis: kept ? previous!.fulltextRunId : null,
    calls,
    ...(status === "failed" ? { reason: "nothing_stood_up" } : {}),
    semantic_verified: status === "verified" || status === "excluded",
    publication_authorized: false as const,
  };
}

function interpretedAnew(input: InterpretationInput, call: StageCaller): Promise<InterpretationResult> {
  const { plan, document } = input;
  const units = policyUnits(plan),
    parts = sourceParts(plan, units);
  const chunks: Provision[][] = chunkUnits(units.units, plan).map((chunk) =>
    chunk.map(({ partIds, label }) => ({ label: labelOf(partIds, label, parts), parts: partIds.map((id) => parts.get(id)!) })),
  );
  return interpretDocument(
    {
      document: {
        title: document.title,
        number: document.number,
        jurisdiction: input.jurisdiction,
        authority: document.authority,
        document_type: document.documentType,
        language: plan.context.language,
      },
      known: document.known,
      force: document.force,
      targets: document.targets,
      amends: document.amends,
      parts: [...parts.values()],
      chunks,
    },
    async ({ purpose, prompt, body, parts: shown, read }) => {
      if (Buffer.byteLength(stableJson(body)) > STAGE_LIMIT) throw new InterpretationCapacityError("stage_input_exceeds_capacity");
      const inputHash = sha256(stableJson([input.recipeVersion, plan.manifestHash, purpose, prompt, body]));
      const ids = new Set(shown.map(({ id }) => id));
      const value = await call({
        id: sha256(stableJson(["policy-stage", inputHash])),
        inputHash,
        purpose,
        prompt,
        payload: body,
        // A question about our own sentences alone is still one about this document.
        parts: ids.size ? plan.parts.filter((part) => ids.has(part.partId)) : plan.parts.slice(0, 1),
        read: (response) => read(replyJson(response)),
      });
      return value as ReturnType<typeof read>;
    },
  );
}

/** A provision as readers name it; the reasons before the first article are none. */
function labelOf(partIds: readonly string[], label: string | null, parts: ReadonlyMap<string, SourcePart>): string | null {
  const place = parts.get(partIds[0]!)?.place(0) ?? null;
  return place === "理由部分" ? "理由部分（说明为什么这样规定，不是规定本身）" : (place ?? label);
}

/** Serialized size of one part or provision as sent (JSON escaping and field names included). */
const partBytes = (part: PolicyPart, count: number) => Buffer.byteLength(JSON.stringify({ ref: `p${count}`, text: originalText(part) })) + 1;

/** Provisions in document order, packed into calls of at most INTERPRET_CHUNK_BYTES of their text. */
function chunkUnits(units: readonly PolicyUnit[], plan: PolicyFulltextPlan): PolicyUnit[][] {
  const partOf = new Map(plan.parts.map((part) => [part.partId, part])),
    sizeOf = (id: string) => partBytes(partOf.get(id)!, plan.parts.length);
  const chunks: PolicyUnit[][] = [];
  let current: PolicyUnit[] = [],
    bytes = 0;
  const close = () => {
    if (current.length) chunks.push(current);
    [current, bytes] = [[], 0];
  };
  const seen = new Set<string>();
  for (const unit of units) {
    // A part holding several provisions is sent once, with the first of them.
    const partIds = unit.partIds.filter((id) => !seen.has(id));
    for (const id of partIds) seen.add(id);
    if (!partIds.length) continue;
    const own = Buffer.byteLength(JSON.stringify({ label: unit.label, parts: [] })),
      size = own + partIds.reduce((sum, id) => sum + sizeOf(id), 0);
    if (bytes + size > INTERPRET_CHUNK_BYTES) close();
    // One very long provision is split by its parts, each far below the size of a call.
    let piece: string[] = [];
    const take = () => {
      if (piece.length) current.push({ ...unit, partIds: piece });
      piece = [];
    };
    bytes += own;
    for (const id of partIds) {
      if ((piece.length || current.length) && bytes + sizeOf(id) > INTERPRET_CHUNK_BYTES) {
        take();
        close();
        bytes = own;
      }
      piece.push(id);
      bytes += sizeOf(id);
    }
    take();
  }
  close();
  return chunks;
}
