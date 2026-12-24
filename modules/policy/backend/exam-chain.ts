/**
 * What the site would put before a reader for one official original (TASK-1060): the programs of the policy line in the
 * order domain/automation.ts takes them (identity, extraction, instrument gate, 初筛, full text, interpretation,
 * projection), with the production prompts, limits and checks. Left out is what has no bearing on the words of the page:
 * the database, receipts, permissions, queues, pauses, and the qualification the exam is there to give. The policy exam
 * sits its papers through this; tests/policy-exam-chain.test.ts puts the same page and the same replies through the real
 * workflow as well and holds the two public pages against each other.
 *
 * It stands outside pipeline/ because it leans on the old write side (domain/), which new code may not import: when a
 * step is rewritten, its import here moves along.
 */
import { promptText } from "@amp/backend/editorial/prompts";
import { mapLimit } from "@amp/backend/lib/concurrency";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { extractJson } from "@amp/backend/providers/llm";
import type { Policy } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { formUrls } from "@amp/backend/sources/web-list";
import { ALL_POLICY_SOURCES, type PolicySource } from "@amp/industry/policy-sources";
import { ZodError } from "zod";
import { PolicyAutomationProfile } from "./core/automation-profile.ts";
import { decodeOriginal, readAttachments, readingNotices } from "./core/extraction-parse.ts";
import { loadPolicyDocument, type PolicyIdentityFields, PolicyIdentityMismatch, readPolicyIdentityFields } from "./core/identity-fields.ts";
import { classifyInstrument, INSTRUMENT_GATE_REASON_ZH } from "./core/instrument-gate.ts";
import { asPrinted, type PrintedFacts, readerLink, readPrintedFacts } from "./core/printed-facts.ts";
import { provisionSourceText } from "./core/provision-store.ts";
import { gateWithTriage, type TriageResult, triageWantsComplete, withTriageFacts } from "./core/triage-answer.ts";
import { completePolicy } from "./domain/complete-projection.ts";
import { currentInterpretationRecipe } from "./domain/fallback-quality.ts";
import {
  candidateFromReply,
  isChineseOriginal,
  originalReadingCandidates,
  type PolicyFulltextValidation,
  type PolicyPartCandidate,
  PolicyPartCandidateSchema,
  validatePolicyFulltextCandidate,
} from "./domain/fulltext-candidate.ts";
import { fulltextBatches, fulltextMessage, policyFulltextRecipeVersion } from "./domain/fulltext-runtime.ts";
import { executePolicyInterpretation, InterpretationCapacityError, type InterpretationOutput } from "./domain/interpretation-engine.ts";
import { processingNotice } from "./domain/processing-notice.ts";
import { buildPolicyFulltextPlan, type PolicyFulltextPlan } from "./domain/processing-plan.ts";
import { fulltextReplyParts } from "./domain/translation-memory.ts";
import { checkTriage, TRIAGE_PROMPT, triageParts, triagePayload, triageRecipe } from "./domain/triage.ts";
import { pageFiles, readDocument } from "./pipeline/reading/document.ts";
import type { FileRecognition } from "./pipeline/reading/file.ts";
import type { PolicyPurpose } from "./provider.ts";
import { basicPolicy, listedAttachment, type PolicyDocumentFacts, withInstrumentFacts } from "./publication/policies-project.ts";
import { argentineFacts, citedRelationships, citedTargets } from "./publication/policies-publish.ts";

/** One official page as it was fetched, the files that belong to it, and the day its source's list gives for it. */
export interface ChainOriginal {
  url: string;
  body: Buffer;
  mediaType: string;
  listedOn: string | null;
  /** `picture`: one of the pictures in the text of the page, in the order they stand there. */
  files?: readonly { name: string; body: Buffer; picture?: boolean }[];
}
/** One chat call as production sends it. */
export interface ChainRequest {
  purpose: PolicyPurpose;
  system: string;
  user: string;
  maxTokens: number;
  /** The second asking of the same words is a purchase of its own, never the first answer again. */
  attempt: number;
}
/** The provider's own response object. A call that gives none at all throws, and so does the chain. */
export type ChainCall = (request: ChainRequest) => Promise<unknown>;
export interface ChainOptions {
  /** The day the page is read on: a date that has come has occurred. */
  today: string;
  /** Whether the 初筛 decides (POLICY_TRIAGE_ENFORCE) or only narrows what is interpreted. */
  triageEnforced: boolean;
  sources?: readonly Pick<PolicySource, "id" | "collect">[];
  /** Has one file recognised, or hands back what that gave before; without it a scan stays unread, as with POLICY_VISION_ENABLED off. */
  recognise?: (file: { sha256: string; body: Buffer }) => Promise<FileRecognition | null>;
  concurrency?: number;
}
/** `policy` as the reader interface stores it, null when the site keeps the document out; `state` says in Chinese how far it came. */
export type ChainResult = { policy: Policy; complete: boolean; state: string } | { policy: null; complete: false; state: string };

/** Times one part is asked for before its document goes without a translation (providers/receipts.ts allows no third). */
const FULLTEXT_ATTEMPTS = 2;

function registered(url: string, sources: NonNullable<ChainOptions["sources"]>) {
  for (const source of sources) {
    const profile = PolicyAutomationProfile.safeParse(source.collect?.config.policyProfile).data;
    if (profile && new RegExp(profile.officialRole.singleObjectPattern, "u").test(url))
      return { id: source.id, profile, forms: formUrls(source.collect!.config) };
  }
  return null;
}
/** The day a source's own list gives, as the collection records a parsed list date. */
const listedDate = (day: string): NonNullable<PolicyDocumentFacts["publicationDate"]> => ({
  origin: "source",
  interpretation: "parsed",
  time: normalizeSourceTime(
    {
      meaning: "published",
      raw: day,
      local_date: day,
      local_time: null,
      timezone: null,
      utc: null,
      precision: "date",
      basis: "来源列表日期",
      condition_text: null,
    },
    { instantBasis: null, timezoneEvidence: null },
  ),
});
/** The JSON of a finished reply; null when it was cut off or is no JSON. */
export function finishedJson(response: unknown): unknown {
  const choice = (response as { choices?: { message?: { content?: string }; finish_reason?: string }[] } | null)?.choices?.[0];
  if (!choice?.message?.content || (choice.finish_reason && choice.finish_reason !== "stop")) return null;
  try {
    return extractJson(choice.message.content);
  } catch {
    return null;
  }
}

/** The Chinese text of every part: the original's own, or its translation, checked by code. */
async function fulltextOf(plan: PolicyFulltextPlan, call: ChainCall, concurrency: number): Promise<PolicyFulltextValidation> {
  const original = originalReadingCandidates(plan);
  if (original) return validatePolicyFulltextCandidate(plan, original);
  const accepted = new Map<string, PolicyPartCandidate>();
  const missing = () => plan.parts.filter((part) => !accepted.has(part.partId));
  for (let attempt = 1; attempt <= FULLTEXT_ATTEMPTS && missing().length; attempt++)
    await mapLimit(fulltextBatches(missing()), concurrency, async (batch) => {
      const replies = fulltextReplyParts(
        await call({
          purpose: "policy_fulltext",
          system: promptText("policy-fulltext"),
          user: fulltextMessage(plan.context.language, batch),
          maxTokens: 4096,
          attempt,
        }),
      );
      const sent = new Set(batch.map((part) => part.sourceHash));
      const candidates = plan.parts
        .filter((part) => sent.has(part.sourceHash))
        .flatMap((part) => {
          const reply = replies.find((row) => row.sourceHash === part.sourceHash);
          const parsed = reply && PolicyPartCandidateSchema.safeParse(candidateFromReply(reply, part.partId));
          return parsed?.success ? [parsed.data] : [];
        });
      for (const part of validatePolicyFulltextCandidate(plan, candidates).accepted)
        accepted.set(part.partId, candidates.find((row) => row.partId === part.partId)!);
    });
  return validatePolicyFulltextCandidate(plan, [...accepted.values()]);
}

/** Runs the interpretation; a string is the workflow status it stops at. What the call itself throws is not caught. */
async function interpret(
  plan: PolicyFulltextPlan,
  fulltext: PolicyFulltextValidation,
  identity: { title: string; number: string | null; jurisdiction: string; authority: string | null; documentType: string | null },
  call: ChainCall,
): Promise<{ output: InterpretationOutput } | { stopped: string; why: string }> {
  let broken: { error: unknown } | null = null;
  let refused = "";
  try {
    const output = await executePolicyInterpretation(
      {
        plan,
        fulltext,
        recipeVersion: currentInterpretationRecipe(),
        identity: { title: identity.title, number: identity.number, jurisdiction: identity.jurisdiction, sequence: 1 },
        context: { authority: identity.authority, documentType: identity.documentType },
        related: [],
        previous: null,
      },
      async (stage) => {
        const request = { purpose: stage.purpose, system: promptText(stage.prompt), user: stableJson(stage.payload), maxTokens: 4096, attempt: 1 };
        const response = await call(request).catch((error: unknown) => {
          broken = { error };
          throw error;
        });
        try {
          return stage.validate(finishedJson(response));
        } catch (error) {
          refused = `${stage.purpose}：${error instanceof Error ? error.message.replace(/\s+/gu, " ").slice(0, 200) : String(error)}`;
          throw error;
        }
      },
    );
    return { output };
  } catch (error) {
    if (broken) throw (broken as { error: unknown }).error;
    if (error instanceof InterpretationCapacityError) return { stopped: "blocked_capacity", why: error.message };
    return { stopped: refused ? "invalid_output" : "failed", why: refused || (error instanceof Error ? error.message : String(error)) };
  }
}

export async function readerRecord(original: ChainOriginal, options: ChainOptions, call: ChainCall): Promise<ChainResult> {
  const hidden = (state: string): ChainResult => ({ policy: null, complete: false, state });
  const source = registered(original.url, options.sources ?? ALL_POLICY_SOURCES);
  if (!source) return hidden("没有登记能取这份文件的信源");
  const { profile } = source;
  let fields: PolicyIdentityFields, printed: PrintedFacts;
  try {
    const $ = loadPolicyDocument(decodeOriginal(original.body, original.mediaType), original.mediaType);
    fields = readPolicyIdentityFields($, profile);
    printed = readPrintedFacts($, profile.printed, original.url);
  } catch (error) {
    if (!(error instanceof PolicyIdentityMismatch)) throw error;
    return hidden(`页面和信源登记的样子对不上：${error.message}`);
  }
  const at = `${options.today}T04:00:00.000Z`;
  const meta = asPrinted(
    {
      originalTitle: fields.title.raw,
      ...(isChineseOriginal(profile.language) ? { titleZh: fields.title.raw } : {}),
      documentNumber: fields.number?.raw ?? null,
      authority: profile.identity.authority.value,
      jurisdiction: profile.identity.jurisdiction.value,
      documentType: profile.identity.documentType?.value ?? null,
      officialUrl: original.url,
      observedAt: at,
      discoveredAt: at,
      publicationDate: original.listedOn ? listedDate(original.listedOn) : null,
    },
    printed,
    { forms: source.forms, register: profile.officialRole.evidenceUrl },
  );
  const identity = {
    title: meta.originalTitle,
    number: meta.documentNumber,
    jurisdiction: meta.jurisdiction,
    authority: meta.issuer,
    documentType: meta.instrumentType,
  };
  const archived = (url: string, body: Buffer, mediaType: string | null, attachment: boolean) => ({
    url,
    sha256: sha256(body),
    body,
    mediaType,
    reason: null,
    attachment,
    state: "acquired" as const,
  });
  const main = archived(original.url, original.body, original.mediaType, false),
    // The files of the paper are those the page lists, in its order.
    { annexes, pictures } = pageFiles(main, profile.extraction);
  const resources = [
    main,
    ...(original.files ?? []).map(({ name, body, picture }) =>
      archived((picture ? pictures : annexes).shift() ?? new URL(encodeURIComponent(name), original.url).toString(), body, null, true),
    ),
  ];
  const recognitions = new Map<string, FileRecognition>();
  /** The document as far as its files are recognised; first those are that are asked for. */
  const read = async (wanted: "main" | "all") => {
    const reading = () =>
      readDocument(
        { revisionId: sha256(stableJson(resources.map((file) => [file.url, file.sha256]))), language: profile.language, resources },
        profile.extraction,
        (file) => recognitions.get(file.sha256) ?? null,
      );
    const first = await reading();
    const waiting = resources.filter((file) => (wanted === "all" || !file.attachment) && first.resources.some(({ url, waits }) => waits && url === file.url));
    for (const file of waiting) {
      const recognition = await options.recognise?.(file);
      if (recognition) recognitions.set(file.sha256, recognition);
    }
    return waiting.length ? reading() : first;
  };
  let extraction = await read("main");

  // Whether it is a mining instrument at all: the keyword gate, then the 初筛.
  const { text, confirmed } = provisionSourceText(extraction, original.url);
  const keyword = classifyInstrument({
    title: identity.title,
    number: identity.number,
    issuer: identity.authority,
    excerpt: text.slice(0, 8000),
    documentType: identity.documentType,
    language: profile.language,
    sourceId: source.id,
  });
  let triage: TriageResult | null = null;
  if (keyword.publishable || (options.triageEnforced && keyword.reason === "not_mining")) {
    const parts = triageParts(text);
    const user = stableJson(triagePayload({ ...identity, language: profile.language }, parts));
    triage = checkTriage(
      finishedJson(await call({ purpose: "policy_triage", system: promptText(TRIAGE_PROMPT), user, maxTokens: 1024, attempt: 1 })),
      parts,
      triageRecipe(),
    );
  }
  const gate = gateWithTriage(keyword, options.triageEnforced ? triage : null);
  if (!gate.publishable) return hidden(`${INSTRUMENT_GATE_REASON_ZH[gate.reason]}：${gate.detail}`);

  /** The edition publication would store: `candidate` only from a verified interpretation. */
  const project = (
    state: string,
    read: { plan: PolicyFulltextPlan; fulltext: PolicyFulltextValidation; candidate: InterpretationOutput["candidate"] | null } | null = null,
    status = "",
  ): ChainResult => {
    const ids = {
      policy: "pol_exam",
      version: "exam-version",
      originalExpression: "exam-original",
      originalRevision: "exam-original-revision",
      translationExpression: "exam-translation",
      translationRevision: "exam-translation-revision",
      authority: "exam-authority",
      publisher: "exam-publisher",
    };
    const basic = basicPolicy(meta, ids, at, 1);
    if (!basic) return hidden("登记的国家或发布机关不完整");
    basic.expressions[0]!.language = profile.language;
    basic.expressions[0]!.kind = profile.kind;
    const attached = readAttachments(extraction.resources);
    basic.attachment_inventory = resources
      .filter((file) => file.attachment)
      .map((file) => listedAttachment({ ...file, required: true }, attached, readerLink(meta, file.url)));
    const notice = processingNotice(status);
    const notices = readingNotices(extraction);
    if (notices.length || notice) basic.gaps = [...notices, ...(notice ? [notice] : [])].slice(0, 5);
    let full: Policy | null = null;
    if (read) {
      const chinese = isChineseOriginal(profile.language);
      if (!chinese) {
        basic.expressions.push({
          ...basic.expressions[0]!,
          id: ids.translationExpression,
          document_revision_id: ids.translationRevision,
          language: "zh-CN",
          kind: "ai_translation",
          issuing_body: null,
        });
        basic.versions[0]!.expression_ids.push(ids.translationExpression);
        basic.selected_expression_id = ids.translationExpression;
      }
      for (const expression of basic.expressions) expression.reading_state = "complete";
      basic.reading = {
        mode: chinese ? profile.kind : "ai_translation",
        state: chinese && profile.kind === "original" ? "not_needed" : "complete",
        completeness: "complete",
        completed_blocks: read.plan.parts.length,
        total_blocks: read.plan.parts.length,
        blocks: [],
        next_cursor: null,
        attribution: chinese ? "原文" : "AI辅助译文",
        limitation: "阅读材料不代表完整政策解读已获资格。",
        language: chinese ? profile.language : "zh-CN",
        document_revision_id: chinese ? ids.originalRevision : ids.translationRevision,
        expression_id: basic.selected_expression_id!,
        redistribution: "restricted",
      };
      if (read.candidate) {
        const own = (values: readonly string[]) => Object.fromEntries(values.map((id) => [id, id]));
        const projected = completePolicy(
          basic,
          read.candidate,
          { plan: read.plan, snapshot: { sourceId: source.id } },
          own(read.candidate.evidence.map((row) => row.id)),
          own(read.plan.parts.flatMap((part) => (part.annotations ?? []).map((row) => row.annotation_id))),
          meta.discoveredAt,
          notices,
          (url) => readerLink(meta, url),
        );
        if (projected.success) full = projected.data;
      }
    }
    if (full) return { policy: full, complete: true, state };
    const lifecycle = argentineFacts(meta, { text, confirmed });
    const cited = citedTargets(gate, lifecycle, basic.original_title);
    const rule = citedRelationships(
      cited,
      cited.map((_, index) => `exam-rule-${index}`),
      basic,
      source.id,
      true,
    );
    const facts = withInstrumentFacts(basic, { gate, lifecycle, ...rule, today: options.today });
    return {
      policy: withTriageFacts(facts, options.triageEnforced ? triage : null, !!meta.titleZh),
      complete: false,
      state: read?.candidate ? `${state}，但整页拼不出来，停在基本事实` : state,
    };
  };

  // A record the contract refuses is never stored: in production the publication fails and the reader sees nothing.
  const edition = (...input: Parameters<typeof project>): ChainResult => {
    try {
      return project(...input);
    } catch (error) {
      if (!(error instanceof ZodError)) throw error;
      const [issue] = error.issues;
      return hidden(`公开页拼不出来：${issue?.path.join(".")} ${issue?.message}`);
    }
  };

  if (!triageWantsComplete(triage)) return edition(`初筛重要程度 ${triage?.importance ?? "没给"}，停在基本事实`);
  extraction = await read("all");
  const plan = buildPolicyFulltextPlan(extraction, {
    sourceId: source.id,
    expressionId: "exam",
    language: profile.language,
    identityHash: sha256(stableJson([identity.title, identity])),
    recipeVersion: policyFulltextRecipeVersion(),
  });
  if (plan.status !== "planned")
    return edition(`正文读不全，停在基本事实：${plan.gaps.slice(0, 3).join("；")}`, null, plan.status === "blocked_capacity" ? plan.status : "");
  const fulltext = await fulltextOf(plan, call, options.concurrency ?? 4);
  if (fulltext.status !== "program_validated")
    return edition(`译文没有通过核对，停在基本事实：${[...new Set(fulltext.issues.map((issue) => issue.code))].slice(0, 3).join("、")}`);
  const interpreted = await interpret(plan, fulltext, identity, call);
  if ("stopped" in interpreted) return edition(`解读没有通过程序检查，停在基本事实：${interpreted.why}`, null, interpreted.stopped);
  const { output } = interpreted;
  if (output.status === "excluded") return hidden("解读判定和矿业无关");
  if (output.status !== "semantic_verified")
    return edition(`解读${output.status === "uncertain" ? "拿不准和矿业有没有关系" : `没有通过逐条核对（${output.reason ?? output.status}）`}，停在基本事实`, {
      plan,
      fulltext,
      candidate: null,
    });
  return edition("完整解读", { plan, fulltext, candidate: output.candidate });
}
