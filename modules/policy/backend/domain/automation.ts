import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { directoryMaterialState } from "@amp/backend/sources/collect";
import { CrawlDeferred } from "@amp/backend/acquisition/crawl";
import { readCurrentSourcePolicy, readSourceDateContext, sourceIdsOnLane } from "@amp/backend/admin/sources";
import { materialDiscoveredVia, policyMaterialReference, policyMaterialReferences } from "@amp/backend/content/materials";
import { latestSuccessfulRunResult } from "@amp/backend/admin/runs";
import { config } from "@amp/backend/config";
import { sql } from "@amp/backend/db";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { currentPolicyProcessingRecipe } from "./recipe.ts";
import { type PolicyAutomationProfile, policyProfile } from "../core/automation-profile.ts";
import { capturePolicyMaterial } from "./capture.ts";
import { runPolicyFulltext } from "./fulltext-runtime.ts";
import { fulltextRunStands } from "./fulltext-store.ts";
import { processingControl } from "../core/processing-control.ts";
import { recogniseOriginal, type RecognitionRun } from "../pipeline/reading/recognition.ts";
import { awaitsFile } from "../core/originals.ts";
import { runPolicyInterpretation } from "./interpretation-runtime.ts";
import type { ExtractionProfile } from "../core/extraction-parse.ts";
import { structurePolicyRevision } from "./structure.ts";
import { policyModelStagesEnabled, policyTriageEnforced, policyVisionEnabled } from "../pilot.ts";
import type { SourcePage } from "../core/public-state.ts";
import { stoppedByPerson } from "../publication/quality-windows.ts";
import { policyTriageNeeded, policyTriageWantsComplete, runPolicyTriage } from "./triage.ts";

export const POLICY_STAGES = ["acquire", "triage", "fulltext", "vision", "interpret", "publish"] as const;
export type PolicyStage = (typeof POLICY_STAGES)[number];
export type PolicyJob = { lane: "policy"; sourceId: string; materialId: string; crawlSessionId?: string; directoryHash?: string };
export type PublishResult =
  | { status: "published"; mode: "basic_facts" | "complete"; policyId: string; editionId: string; pending?: "quality" | "interpretation" }
  | { status: "pending"; reason: "identity" | "permission" | "paused" | "withdrawn" | "stale" | "not_instrument"; detail?: string };
export interface PolicyAutomationPorts {
  publish: (input: { expressionId: string; fulltextRunId?: string; page: SourcePage }) => Promise<PublishResult>;
  capture?: typeof capturePolicyMaterial;
  fulltext?: typeof runPolicyFulltext;
  interpret?: typeof runPolicyInterpretation;
  recognise?: (
    expressionId: string,
    profile: ExtractionProfile,
    options: { root: AbortSignal; maxRequests: number; mainOnly?: boolean },
  ) => Promise<Pick<RecognitionRun, "status">>;
  structure?: (expressionId: string, profile: ExtractionProfile) => Promise<unknown>;
  /** 法规初筛 (TASK-0921): whether a revision still needs an answer, the paid step, and whether it goes on to the complete interpretation. */
  triage?: {
    needed: typeof policyTriageNeeded;
    run: typeof runPolicyTriage;
    wantsComplete: typeof policyTriageWantsComplete;
  };
}
const TRIAGE_BASIC_ONLY = "初筛重要程度不足、无法判断，或是较早的文书，停在基本事实";
const NOT_RECOGNISED = "有扫描件或图片，文字识别没有开启，需人工处理";
/** On a document that a person has paused, stopped or taken down; `wakeLetGo` goes by it. */
const KEPT_BACK = "有人停着它，放行后接着处理";
const defaultTriage = { needed: policyTriageNeeded, run: runPolicyTriage, wantsComplete: policyTriageWantsComplete };
type Workflow = {
  source_id: string;
  material_id: string;
  material_revision: number;
  /** What its last look was made under (`groundsFor`). */
  profile_hash: string | null;
  processing_recipe_hash: string | null;
  expression_id: string | null;
  document_revision_id: string | null;
  fulltext_run_id: string | null;
  /** When its source last answered for it, also that it has it no more. */
  looked_at: Date | null;
  stage: PolicyStage;
  status: string;
  reason: string | null;
  next_check_at: Date;
};
/** Why a request was put off although nothing is wrong with the site: its pace is kept, or its list is read first. */
export const NOT_ITS_TURN: ReadonlySet<string> = new Set(["host_pacing", "directory_scan_pending"]);
const runnable = new Set(["pending", "partial", "provider_unavailable", "waiting_receipt"]);
const finished = new Set(["published", "triaged", "semantic_verified", "semantic_failed", "excluded", "uncertain"]);
/** The last attempt had nothing to read, so none of the later stages has seen what the next one brings. */
const notRead = new Set(["metadata_unavailable", "identity", "permission"]);
/** Nothing left to do for the document but to see whether its page or a file of it has changed since. */
const atRest = new Set([...finished, "incomplete", "metadata_unavailable", "identity", "not_instrument"]);
export async function readPolicyWorkflow(sourceId: string, materialId: string) {
  const [row] = await sql<
    Workflow[]
  >`SELECT source_id,material_id,material_revision,profile_hash,processing_recipe_hash,expression_id,document_revision_id,fulltext_run_id,looked_at,stage,status,reason,next_check_at
    FROM policy.material_workflows WHERE source_id=${sourceId} AND material_id=${materialId}`;
  return row ?? null;
}
async function save(row: Workflow, stage: PolicyStage, status: string, reason: string | null, delayMinutes: number) {
  await sql`UPDATE policy.material_workflows SET material_revision=${row.material_revision},profile_hash=${row.profile_hash},processing_recipe_hash=${row.processing_recipe_hash},expression_id=${row.expression_id},
    document_revision_id=${row.document_revision_id},fulltext_run_id=${row.fulltext_run_id},looked_at=${row.looked_at},stage=${stage},status=${status},reason=${reason},
    next_check_at=now()+${delayMinutes}*interval '1 minute',updated_at=now() WHERE source_id=${row.source_id} AND material_id=${row.material_id}`;
  return { status, stage, reason };
}
/** What a document is looked at under: the settings of its source and the version of its permission. Once either is another, it has one more look. */
async function groundsFor(sourceId: string, { settingsHash }: { settingsHash: string }): Promise<string> {
  const permission = await readCurrentSourcePolicy(sourceId);
  return sha256(stableJson([settingsHash, permission?.permission_version ?? null]));
}
/** How often a document that is not finished is asked for: as its source says, and at least once a week. */
const recheckInterval = ({ recheckMinutes }: PolicyAutomationProfile) => Math.min(recheckMinutes, 10080);
const halfItsAge = ({ discoveredAt }: { discoveredAt: Date }) => Math.round((Date.now() - discoveredAt.getTime()) / 120_000);
/** Found less than three days ago. */
const isNew = ({ discoveredAt }: { discoveredAt: Date }) => Date.now() - discoveredAt.getTime() < 3 * 86_400_000;
/**
 * Minutes until the document is asked for again. A page that was not had: every few hours at first; a file the document
 * still waits for: daily; a person, a switch or a provider: the source's interval. One at rest is left alone for half its
 * age: a gazette prints dozens a day, and rechecking all of them for ever would take up every request its site allows.
 */
function recheckMinutes(status: string, profile: PolicyAutomationProfile, material: { discoveredAt: Date }, archive: { had: boolean; awaitsFile: boolean }) {
  if (status === "metadata_unavailable" && (isNew(material) || !archive.had)) return Math.min(recheckInterval(profile), Math.max(360, halfItsAge(material)));
  // What is no legal instrument does not become one by its annex.
  if (archive.awaitsFile && status !== "not_instrument") return Math.min(recheckInterval(profile), 1440);
  return atRest.has(status) ? Math.max(profile.recheckMinutes, halfItsAge(material)) : recheckInterval(profile);
}
/** One bounded worker turn. Recoverable transport states resume the same stage through its existing receipt checks. */
export async function advancePolicyMaterial(
  job: PolicyJob,
  stage: PolicyStage,
  ports: PolicyAutomationPorts,
  options: { root: AbortSignal; collectionEnabled: boolean },
) {
  options.root.throwIfAborted();
  if (job.directoryHash && !(await wakeDirectoryMaterial(job))) return { status: "obsolete" };
  const row = await readPolicyWorkflow(job.sourceId, job.materialId);
  if (!row || row.stage !== stage) return { status: "obsolete" };
  const source = await readSourceDateContext(job.sourceId),
    material = await policyMaterialReference(job.materialId, job.sourceId);
  if (!source?.enabled || source.lane !== "policy" || !material) return save(row, "acquire", "unavailable", null, 60);
  const notListed = () => save(row, "acquire", "not_current", "来源当前目录未列出；保留原件和历史", 10080);
  const configured = policyProfile(source);
  if (!configured)
    return (await materialCurrent(source, job.materialId)) ? save(row, "acquire", "needs_configuration", "缺少明确的官方原件取得配置", 60) : notListed();
  const processingRecipe = currentPolicyProcessingRecipe();
  const { profile } = configured,
    page = { sourceId: job.sourceId, materialId: job.materialId },
    grounds = await groundsFor(job.sourceId, configured),
    interval = recheckInterval(profile),
    /** So long after its source last answered for it: what is only made again from its archive is asked for when it would have been. */
    afterLastLook = (minutes: number) => Math.max(0, minutes - (row.looked_at ? Math.round((Date.now() - row.looked_at.getTime()) / 60_000) : 0)),
    recheckIn = async (status: string) => {
      const minutes = recheckMinutes(status, profile, material, { had: row.expression_id !== null, awaitsFile: await awaitsFile(row.document_revision_id) });
      // A provider, and word of what became of a call, are waited for from now on. A part of a text is sent twice at most,
      // so that a translation waits as long as its source does; the questions of an interpretation have no such limit.
      if (runnable.has(status)) return stage === "interpret" ? Math.min(minutes, 1440) : minutes;
      return status === "blocked_unknown" ? minutes : afterLastLook(minutes);
    };
  /** An interpretation that is finished and may not be shown yet waits for its qualification, not for its source. */
  const afterPublishing = async (status: string, result: PublishResult) =>
    status !== "triaged" && result.status === "published" && result.pending ? afterLastLook(interval) : recheckIn(status);
  const previousStatus = row.status,
    previousRevision = row.document_revision_id,
    previousGrounds = row.profile_hash,
    recipeChanged = row.processing_recipe_hash !== processingRecipe;
  const needsAcquire =
    stage === "acquire" || !runnable.has(row.status) || row.profile_hash !== grounds || row.material_revision !== material.materialRevision || recipeChanged;
  if (needsAcquire) {
    /** It has had its look on these grounds, by this recipe and this entry of its list: they wake it once, and whatever is made again is made from its archive. */
    const looked = () => {
      [row.profile_hash, row.processing_recipe_hash, row.material_revision] = [grounds, processingRecipe, material.materialRevision];
    };
    // Asked only where the source is asked for the document again: what is archived goes its way to the end.
    const target = await directoryMaterialState(source, job.materialId);
    if (!target.current && !(await materialDiscoveredVia(job.materialId, source.id, "news_link"))) {
      looked();
      return notListed();
    }
    // One at rest stays as it is meanwhile, so that its page can be made again from its archive.
    if ((await runtimeControlSnapshot("policy", ["collection"])).paused)
      return stage === "acquire" && !runnable.has(row.status) ? save(row, stage, row.status, row.reason, 1) : save(row, "acquire", "pending", "采集已暂停", 1);
    if (target.pending) throw new CrawlDeferred(new Date(Date.now() + 60_000), `directory-priority:${source.id}`, "directory_scan_pending");
    if (!options.collectionEnabled) return save(row, "acquire", "collection_paused", null, interval);
    // One that has had its text before, and that only a new recipe has made anew, is made from its archive where the site
    // does not answer, from the first step on. Other grounds and a changed entry of the list ask for the look itself.
    const fromArchive =
      stage !== "acquire" &&
      row.fulltext_run_id !== null &&
      row.profile_hash === grounds &&
      row.material_revision === material.materialRevision &&
      config.modelCallsEnabled &&
      policyModelStagesEnabled();
    const capture = await (ports.capture ?? capturePolicyMaterial)(job.sourceId, job.materialId, undefined, job.crawlSessionId).catch((error: unknown) => {
      if (fromArchive && error instanceof CrawlDeferred && !NOT_ITS_TURN.has(error.reason)) return null;
      throw error;
    });
    looked();
    if (!capture) return save(row, "triage", "pending", null, 0);
    row.looked_at = new Date();
    if (capture.status !== "captured") return save(row, "acquire", capture.status, null, await recheckIn(capture.status));
    row.expression_id = capture.expressionId;
    row.document_revision_id = capture.revisionId;
    const changed =
      previousRevision !== capture.revisionId ||
      previousGrounds !== grounds ||
      recipeChanged ||
      notRead.has(previousStatus) ||
      (row.fulltext_run_id !== null && !(await fulltextRunStands(row.fulltext_run_id)));
    // The last run of the same text stays on record, wherever the document stops now: it says that it was interpreted.
    if (previousRevision !== capture.revisionId) row.fulltext_run_id = null;
    // Structure (no model): provisions of the archived original, stored before publication projects them. A changed head
    // or an unreadable original leaves the revision unstructured; the next recheck retries.
    const structure = capture.fulltextAllowed
      ? await (ports.structure ?? structurePolicyRevision)(capture.expressionId, profile.extraction).catch(() => null)
      : null;
    const stopped = (await stoppedByPerson([job.materialId])).get(job.materialId);
    if (stopped) return save(row, "acquire", stopped, KEPT_BACK, interval);
    // 法规初筛 (TASK-0921): with the model stages on, a revision the keyword gate did not already refuse is triaged.
    // Enforced (POLICY_TRIAGE_ENFORCE), a never-public document waits for the answer before it is projected; a public one
    // keeps its edition meanwhile. In the shadow, publication goes on exactly as before and the triage only follows it.
    const triage = ports.triage ?? defaultTriage;
    const triageNow =
      capture.fulltextAllowed &&
      config.modelCallsEnabled &&
      policyModelStagesEnabled() &&
      (await triage.needed({ expressionId: capture.expressionId, revisionId: capture.revisionId, sourceId: job.sourceId }));
    // What a scan is about is not known before its words are: they are recognised first, and its attachments only after
    // the triage.
    if (triageNow && structure === "unrecognised" && policyVisionEnabled() && !(await processingControl(capture.expressionId)).paused)
      return save(row, "vision", "pending", null, 0);
    if (triageNow && policyTriageEnforced()) return save(row, "triage", "pending", null, 0);
    const basic = await ports.publish({ expressionId: capture.expressionId, page });
    if (basic.status === "pending" && basic.reason === "paused" && !capture.fulltextAllowed) return save(row, "publish", "pending", "公开已暂停", 1);
    if (basic.status === "pending" && basic.reason === "withdrawn") return save(row, "acquire", basic.reason, null, interval);
    // Not a final, mining-related legal instrument (TASK-0576): archived and rechecked, never sent to a paid stage. The
    // shadow still triages a keyword “not mining” refusal, so the report can show what enforcing would release.
    if (basic.status === "pending" && basic.reason === "not_instrument")
      return triageNow ? save(row, "triage", "pending", null, 0) : save(row, "acquire", basic.reason, basic.detail ?? null, await recheckIn(basic.reason));
    if (!capture.fulltextAllowed) return save(row, "acquire", "permission", "全文用途未获准，保留独立基本事实", interval);
    if (!changed && finished.has(previousStatus)) {
      const result = await ports.publish({ expressionId: capture.expressionId, page, ...(row.fulltext_run_id ? { fulltextRunId: row.fulltext_run_id } : {}) });
      if (result.status === "pending" && result.reason === "paused") return save(row, "publish", "pending", "公开已暂停", 1);
      return save(
        row,
        "acquire",
        previousStatus,
        result.status === "pending" ? result.reason : (result.pending ?? null),
        await afterPublishing(previousStatus, result),
      );
    }
    const control = await processingControl(capture.expressionId);
    if (control.paused) return save(row, "acquire", "paused", KEPT_BACK, interval);
    // Until the interpretation budget is decided the pilot stops after archive and structure; rechecks keep archiving.
    if (!policyModelStagesEnabled()) return save(row, "acquire", "structured", "模型阶段未启用；仅存档与结构化", await recheckIn("structured"));
    // Left for a person because nothing could be recognised; the operator has allowed it since.
    const recognisable = previousStatus === "needs_manual" && policyVisionEnabled();
    if (
      !changed &&
      !recognisable &&
      !runnable.has(previousStatus) &&
      !["collection_paused", "paused", "withdrawn", "needs_configuration", "unavailable", "not_current", "structured", "stale"].includes(previousStatus)
    )
      return save(row, "acquire", previousStatus, row.reason, await recheckIn(previousStatus));
    if (triageNow) return save(row, "triage", "pending", null, 0);
    // Only a triaged mining instrument of enough importance buys the complete interpretation (TASK-0921).
    if (!(await triage.wantsComplete(capture.revisionId))) return save(row, "acquire", "triaged", TRIAGE_BASIC_ONLY, await recheckIn("triaged"));
    return save(row, "fulltext", "pending", null, 0);
  }
  if (!row.expression_id) return save(row, "acquire", "pending", null, 0);
  if ((await processingControl(row.expression_id)).paused) return save(row, "acquire", "paused", KEPT_BACK, interval);
  // Nothing more is bought for a document that a person has kept from the readers since.
  const stopped = stage === "publish" ? undefined : (await stoppedByPerson([job.materialId])).get(job.materialId);
  if (stopped) return save(row, "acquire", stopped, KEPT_BACK, interval);
  if (["triage", "fulltext", "vision", "interpret"].includes(stage) && !config.modelCallsEnabled) return save(row, stage, "pending", "模型调用已暂停", 1);
  // Already queued model work observes the policy model switch at execution and waits without buying anything.
  if (["triage", "fulltext", "vision", "interpret"].includes(stage) && !policyModelStagesEnabled())
    return save(row, stage, "pending", "模型阶段未启用", interval);
  const stop = async (nextStage: PolicyStage, status: string, reason: string) => {
    const result = await save(row, nextStage, status, reason, await recheckIn(status));
    await ports.publish({ expressionId: row.expression_id!, page });
    return result;
  };
  if (stage === "triage") {
    const triage = ports.triage ?? defaultTriage;
    const result = await triage.run(row.expression_id, { root: options.root });
    if (result.status === "paused") return save(row, "triage", "pending", "处理已暂停", interval);
    if (["waiting_control", "waiting_receipt", "provider_unavailable"].includes(result.status)) return save(row, "triage", "pending", result.status, 1);
    // Changed underneath: archive again. Other failures wait for the receipt recovery or a recheck, unpublished.
    if (result.status === "stale") return save(row, "acquire", "pending", result.status, 0);
    // No stored body to read (or the original is unreadable now): nothing to triage, so the keyword gate decides as
    // before; the next recheck tries again at the normal interval rather than looping.
    if (!["triaged", "not_needed", "no_original"].includes(result.status)) return save(row, "triage", result.status, "初筛未完成，等待回执核对", interval);
    const basic = await ports.publish({ expressionId: row.expression_id, page });
    if (basic.status === "pending" && (basic.reason === "withdrawn" || basic.reason === "not_instrument"))
      return save(row, "acquire", basic.reason, basic.detail ?? null, await recheckIn(basic.reason));
    // While the publication of the whole line is paused it goes on all the same, and waits with its interpretation.
    if (row.document_revision_id && (await triage.wantsComplete(row.document_revision_id))) return save(row, "fulltext", "pending", null, 0);
    if (basic.status === "pending" && basic.reason === "paused") return save(row, "publish", "pending", "公开已暂停", 1);
    return save(row, "acquire", "triaged", TRIAGE_BASIC_ONLY, await recheckIn("triaged"));
  }
  if (stage === "fulltext") {
    const result = await (ports.fulltext ?? runPolicyFulltext)(row.expression_id, profile.extraction, { root: options.root, maxRequests: 2 });
    if (["paused", "waiting_control"].includes(result.status)) return save(row, "fulltext", "pending", "运行控制暂停或变化，等待复核", 1);
    if (result.status === "program_validated" && "runId" in result) {
      row.fulltext_run_id = result.runId;
      return save(row, "interpret", "pending", null, 0);
    }
    if (result.status === "incomplete" && "runId" in result) return save(row, "fulltext", "partial", null, 0);
    // Scans, pictures and Word files are recognised, which costs money, only where the operator allowed it.
    if ("waits" in result && result.waits)
      return policyVisionEnabled() ? save(row, "vision", "pending", null, 0) : stop("acquire", "needs_manual", NOT_RECOGNISED);
    return stop(runnable.has(result.status) ? "fulltext" : "acquire", result.status, "全文尚未通过完整性要求");
  }
  if (stage === "vision") {
    // Before the triage only the document itself is recognised: what turns out not to be about mining costs nothing more.
    const beforeTriage =
      row.document_revision_id !== null &&
      (await (ports.triage ?? defaultTriage).needed({ expressionId: row.expression_id, revisionId: row.document_revision_id, sourceId: job.sourceId }));
    if (!policyVisionEnabled()) return beforeTriage ? save(row, "acquire", "pending", null, 0) : stop("acquire", "needs_manual", NOT_RECOGNISED);
    const { status } = await (ports.recognise ?? recogniseOriginal)(row.expression_id, profile.extraction, {
      root: options.root,
      maxRequests: 2,
      mainOnly: beforeTriage,
    });
    if (beforeTriage && (status === "recognised" || status === "not_required")) {
      // The words are those of the archived original. Taking it from its source once more could bring other bytes, and
      // with them another payment, so it goes to the triage as it is.
      await (ports.structure ?? structurePolicyRevision)(row.expression_id, profile.extraction).catch(() => null);
      return save(row, "triage", "pending", null, 0);
    }
    switch (status) {
      case "partial":
        return save(row, "vision", "partial", null, 0);
      case "recognised":
        return save(row, "fulltext", "pending", null, 0);
      case "not_required":
        // Everything that can be recognised is; what still keeps the text incomplete is something else.
        return stop("acquire", "incomplete", "原件还有没取到或读不出的部分");
      case "stale":
        return save(row, "acquire", "pending", status, 0);
      case "paused":
      case "waiting_control":
        return save(row, "vision", "pending", "运行控制暂停或变化，等待复核", 1);
      case "needs_configuration":
        return stop("acquire", "needs_manual", "有扫描件或图片，没有可用的文字识别账户，需人工处理");
      case "daily_limit":
        return save(row, "vision", "pending", "今天识别的页数已到上限，稍后继续", 60);
      case "provider_unavailable":
        return save(row, "vision", status, "文字识别服务暂时不可用，稍后再试", 30);
      // A request whose outcome is not known yet is settled by the receipt recovery; nothing is paid again before.
      case "blocked_unknown":
        return save(row, "vision", "waiting_receipt", "上一次识别有没有计费还不清楚，等待核对", 30);
      case "waiting_receipt":
        return save(row, "vision", status, "同一个文件正在识别", 1);
    }
  }
  if (stage === "interpret") {
    if (!row.fulltext_run_id) return save(row, "fulltext", "pending", null, 0);
    const result = await (ports.interpret ?? runPolicyInterpretation)(row.fulltext_run_id, { root: options.root, maxRequests: 2 });
    if (["paused", "waiting_control"].includes(result.status)) return save(row, "interpret", "pending", "运行控制暂停或变化，等待复核", 1);
    if (result.status === "partial") return save(row, "interpret", "partial", null, 0);
    if (finished.has(result.status)) return save(row, "publish", "pending", result.status, 0);
    return stop(runnable.has(result.status) ? "interpret" : "acquire", result.status, "解读或核验尚未完成");
  }
  const stands = row.fulltext_run_id !== null && (await fulltextRunStands(row.fulltext_run_id));
  const result = await ports.publish({ expressionId: row.expression_id, page, ...(stands ? { fulltextRunId: row.fulltext_run_id! } : {}) });
  if (result.status === "pending" && result.reason === "paused") return save(row, "publish", "pending", "公开已暂停", 1);
  const outcome = result.status === "published" ? (row.reason && finished.has(row.reason) ? row.reason : "published") : result.reason;
  return save(row, "acquire", outcome, result.status === "published" ? (result.pending ?? null) : result.reason, await afterPublishing(outcome, result));
}

/**
 * A material the source's current directory lists, or one found through a public news report's link to an official
 * original the source's single-object pattern accepts (新闻反查, TASK-0923): those are never in the directory listing,
 * and capture still checks the identity pattern and the source permission before anything is archived.
 */
async function materialCurrent(source: NonNullable<Awaited<ReturnType<typeof readSourceDateContext>>>, materialId: string) {
  if ((await directoryMaterialState(source, materialId)).current) return true;
  return materialDiscoveredVia(materialId, source.id, "news_link");
}

/** Queue a material found through a news link (TASK-0923) for acquisition now; an existing workflow is left alone. */
export async function queueNewsLinkedMaterial(sourceId: string, materialId: string) {
  const reference = await policyMaterialReference(materialId, sourceId);
  if (!reference) return false;
  const rows = await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision)
    VALUES(${sourceId},${materialId},${reference.materialRevision}) ON CONFLICT(source_id,material_id) DO NOTHING RETURNING material_id`;
  return rows.length > 0;
}

/**
 * Documents that a person kept back when their turn came, and has let go on since: it is their turn now. Nobody keeps
 * them back any more, so that one whose site does not answer then waits like any other.
 */
async function wakeLetGo(): Promise<void> {
  const rows = await sql<{ material_id: string }[]>`SELECT work.material_id FROM policy.material_workflows work
    LEFT JOIN policy.processing_controls control ON control.expression_id=work.expression_id
    WHERE work.stage='acquire' AND work.reason=${KEPT_BACK} AND work.next_check_at>now() AND control.paused IS NOT TRUE`;
  const materials = rows.map((row) => row.material_id),
    stopped = await stoppedByPerson(materials),
    free = materials.filter((material) => !stopped.has(material));
  if (free.length)
    await sql`UPDATE policy.material_workflows SET reason=NULL,next_check_at=now() WHERE stage='acquire' AND reason=${KEPT_BACK} AND material_id=ANY(${free}::text[])`;
}

/** Asks for the pages of these documents again now, where they rest: they are to be judged by what they hold. */
export async function lookAgain(materialIds: readonly string[]): Promise<void> {
  if (materialIds.length)
    await sql`UPDATE policy.material_workflows SET next_check_at=now() WHERE stage='acquire' AND next_check_at>now() AND material_id=ANY(${[...materialIds]}::text[])`;
}

/**
 * Bounded discovery repair; content owns the rows, job_runs owns the round-robin cursor. New settings, another version of
 * the permission and a new recipe wake a document once. One that is asked for within a day anyway keeps its time, which
 * may be the growing wait for a site that does not answer (policyRetryAt in jobs.ts). So does one that has its text and
 * is at work, with its step: it finds out for itself what has changed. To be woken is no work on it: `updated_at` stays.
 */
export async function discoverPolicyWorkflows(limit = 50) {
  await wakeLetGo();
  const previous = (await latestSuccessfulRunResult("policy.pipeline.sweep")) as { cursor?: { materialId: string; sourceId: string } } | null;
  const cursor =
    previous?.cursor && typeof previous.cursor.materialId === "string" && typeof previous.cursor.sourceId === "string"
      ? previous.cursor
      : { materialId: "", sourceId: "" };
  const rows = await policyMaterialReferences(await sourceIdsOnLane("policy"), cursor, limit);
  for (const row of rows) {
    const source = await readSourceDateContext(row.sourceId);
    if (!source || !(await materialCurrent(source, row.materialId))) continue;
    const configured = policyProfile(source),
      grounds = configured && (await groundsFor(row.sourceId, configured));
    await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision)
    VALUES(${row.sourceId},${row.materialId},${row.materialRevision}) ON CONFLICT(source_id,material_id) DO UPDATE
    SET stage='acquire',next_check_at=now()
    WHERE (policy.material_workflows.processing_recipe_hash IS DISTINCT FROM ${currentPolicyProcessingRecipe()}
      OR policy.material_workflows.profile_hash IS DISTINCT FROM coalesce(${grounds},policy.material_workflows.profile_hash))
    AND (policy.material_workflows.next_check_at>now()+interval '1 day'
      OR policy.material_workflows.stage<>'acquire' AND policy.material_workflows.fulltext_run_id IS NULL)
    AND policy.material_workflows.status NOT IN ('blocked_unknown','paused','withdrawn')`;
  }
  const last = rows.at(-1);
  return {
    scanned: rows.length,
    cursor: rows.length === limit && last ? { materialId: last.materialId, sourceId: last.sourceId } : { materialId: "", sourceId: "" },
  };
}
export async function duePolicyWorkflows(limit = 50, stages?: readonly PolicyStage[]) {
  return sql<
    Workflow[]
  >`SELECT source_id,material_id,material_revision,profile_hash,processing_recipe_hash,expression_id,document_revision_id,fulltext_run_id,looked_at,stage,status,reason,next_check_at
    FROM policy.material_workflows WHERE next_check_at<=now() AND (${stages ?? null}::text[] IS NULL OR stage=ANY(${stages ?? []}::text[]))
    ORDER BY next_check_at,source_id,material_id LIMIT ${limit}`;
}
/** A stage that threw. A page the archive could not take is one that was not had; a paid stage is not run again by itself. */
export async function policyWorkflowFailed(job: PolicyJob, stage: PolicyStage) {
  const row = await readPolicyWorkflow(job.sourceId, job.materialId);
  if (row?.stage !== stage) return;
  const source = stage === "acquire" ? await readSourceDateContext(job.sourceId) : null,
    configured = source && policyProfile(source),
    material = await policyMaterialReference(job.materialId, job.sourceId);
  if (!configured || !material) {
    await save(row, "acquire", "failed", "自动处理失败；待来源复查或人工处理", 60);
    return;
  }
  row.profile_hash = await groundsFor(job.sourceId, configured);
  [row.processing_recipe_hash, row.material_revision, row.looked_at] = [currentPolicyProcessingRecipe(), material.materialRevision, new Date()];
  await save(
    row,
    "acquire",
    "metadata_unavailable",
    "原件页面没有取到，或者认不出",
    recheckMinutes("metadata_unavailable", configured.profile, material, {
      had: row.expression_id !== null,
      awaitsFile: await awaitsFile(row.document_revision_id),
    }),
  );
}

/** A transport reservation is waiting, not a processing failure or a reason to discard checkpoints. Nor is it work on the document: `updated_at` stays. */
export async function deferPolicyWorkflow(job: PolicyJob, retryAt: Date) {
  await sql`UPDATE policy.material_workflows SET next_check_at=${retryAt} WHERE source_id=${job.sourceId} AND material_id=${job.materialId}`;
}

/** Only a changed, still-current directory observation wakes acquisition; duplicate delivery keeps its due time. */
export async function wakeDirectoryMaterial(job: PolicyJob) {
  const source = await readSourceDateContext(job.sourceId),
    material = await policyMaterialReference(job.materialId, job.sourceId);
  if (!source?.enabled || source.lane !== "policy" || !material || !job.directoryHash) return false;
  const target = await directoryMaterialState(source, job.materialId);
  if (!target.current || target.hash !== job.directoryHash) return false;
  const rows = await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision,directory_hash)
    VALUES(${job.sourceId},${job.materialId},${material.materialRevision},${job.directoryHash})
    ON CONFLICT(source_id,material_id) DO UPDATE SET stage='acquire',directory_hash=EXCLUDED.directory_hash,next_check_at=now()
    WHERE policy.material_workflows.directory_hash IS DISTINCT FROM EXCLUDED.directory_hash RETURNING material_id`;
  return rows.length > 0;
}
