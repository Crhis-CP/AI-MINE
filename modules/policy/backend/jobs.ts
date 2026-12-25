import type { PgBoss } from "pg-boss";
import { defineQueue, type ModuleQueue } from "@amp/backend/modules";
import { workQueues, enqueueOn } from "@amp/backend/jobs/module-queues";
import { z } from "zod";
import { CrawlDeferred, CrawlObsolete } from "@amp/backend/acquisition/crawl";
import { publishPolicyPublication } from "./publication/policies-publish.ts";
import { config } from "@amp/backend/config";
import { policyArchiveEnabled, policyModelStagesEnabled, policyNewsTipsEnabled } from "./pilot.ts";
// Pure off-peak helper (packages/backend/src/providers/peak-hours.ts), re-exported by the existing gateway entry.
import { offPeakWait } from "@amp/backend/providers/llm";
import { latestSuccessfulRunResult } from "@amp/backend/admin/runs";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { ensureQueue, recordRun, shutdownSignal } from "@amp/backend/jobs/queue";
import { collectNewsOriginals, NEWS_ORIGINALS_START } from "./pipeline/news-originals.ts";
import {
  advancePolicyMaterial,
  deferPolicyWorkflow,
  discoverPolicyWorkflows,
  queueNewsLinkedMaterial,
  duePolicyWorkflows,
  NOT_ITS_TURN,
  policyWorkflowFailed,
  readPolicyWorkflow,
  POLICY_STAGES,
  type PolicyAutomationPorts,
  type PolicyJob,
  type PolicyStage,
} from "./domain/automation.ts";

const Job = z.strictObject({
  lane: z.literal("policy"),
  sourceId: z.string().min(1),
  materialId: z.string().min(1),
  crawlSessionId: z.string().min(1).optional(),
  directoryHash: z.string().min(1).optional(),
});
const NewsState = z.object({
  news: z.object({
    cursor: z.object({ updatedAt: z.string(), articleId: z.string() }),
    // Absent in runs recorded before the retry list existed.
    retry: z.array(z.object({ sourceId: z.string(), url: z.string(), attempts: z.number(), nextAt: z.string() })).default([]),
  }),
});
export async function ensurePolicyQueues() {
  for (const queue of policyQueues()) await ensureQueue(queue.name, queue.options);
}
/** Same scheduler/queue infrastructure, separate lane and workers; no reader-triggered writes. */
export async function sweepPolicyMaterials() {
  await ensurePolicyQueues();
  const [collection, processing, publication] = await Promise.all(
    (["collection", "processing", "publication"] as const).map((stage) => runtimeControlSnapshot("policy", [stage])),
  );
  const collecting = policyArchiveEnabled() && !collection.paused;
  // Model stages need their own explicit switch on top of the general model and processing controls.
  const stages = POLICY_STAGES.filter((stage) =>
    stage === "acquire" ? collecting : stage === "publish" ? !publication.paused : config.modelCallsEnabled && policyModelStagesEnabled() && !processing.paused,
  );
  const last = await latestSuccessfulRunResult("policy.pipeline.sweep");
  const previous = collecting ? null : z.object({ cursor: z.object({ materialId: z.string(), sourceId: z.string() }) }).safeParse(last);
  const newsState = NewsState.safeParse(last);
  // Where the last sweep stopped, with the links that failed and wait for another try (TASK-1047): a paused sweep keeps both.
  const { cursor, retry } = newsState.success ? newsState.data.news : { cursor: NEWS_ORIGINALS_START, retry: [] };
  // 新闻反查官方原文 (TASK-0923): official originals linked by public news become materials before discovery reads them.
  const news = collecting && policyNewsTipsEnabled() ? await collectNewsOriginals(cursor, { retry }) : { cursor, retry };
  for (const material of "materials" in news ? news.materials : []) await queueNewsLinkedMaterial(material.sourceId, material.materialId);
  // A successful paused sweep must not erase the discovery checkpoint used on resume.
  const discovery = collecting
    ? await discoverPolicyWorkflows()
    : { scanned: 0, cursor: previous?.success ? previous.data.cursor : { materialId: "", sourceId: "" } };
  let enqueued = 0;
  const queues = policyQueues();
  for (const row of stages.length ? await duePolicyWorkflows(50, stages) : []) {
    if (shutdownSignal.signal.aborted) break;
    const job: PolicyJob = { lane: "policy", sourceId: row.source_id, materialId: row.material_id };
    const queue = queues.find((entry) => entry.name === `policy.${row.stage}`);
    if (!queue) throw new Error("Unknown policy task stage");
    if (await enqueueOn(queue, job, { singletonKey: `${row.source_id}:${row.material_id}` })) enqueued++;
  }
  return { ...discovery, enqueued, news: "materials" in news ? { ...news, materials: news.materials.length } : news };
}
/**
 * When a deferred document is asked for again. A site that does not answer is asked less and less often, after half the
 * time this run has waited and at most a day, instead of every minute for every document. One that wants to rest longer
 * than a day is left alone by the crawl itself; the document comes round once a day, or the sweep would wake it at once.
 */
const policyRetryAt = ({ reason, retryAt, runningSince }: CrawlDeferred, now = Date.now()): Date => {
  const waits = NOT_ITS_TURN.has(reason) || !runningSince ? 0 : (now - runningSince.getTime()) / 2;
  return new Date(Math.min(Math.max(retryAt.getTime(), now + waits), now + 86_400_000));
};
/** Stages that wait for the cheap hours. Recognition (vision) costs the same all day; archive and publication cost nothing. */
export const POLICY_MODEL_STAGES: readonly PolicyStage[] = ["fulltext", "interpret"];
export type PolicyQueueOptions = { now?: () => Date };
export function policyQueues(ports: PolicyAutomationPorts = { publish: publishPolicyPublication }, options: PolicyQueueOptions = {}) {
  const now = options.now;
  return POLICY_STAGES.map((stage) => {
    const queue: ModuleQueue<PolicyJob> = defineQueue<PolicyJob>({
      name: `policy.${stage}`,
      options: { policy: "exclusive", retryLimit: 0, expireInSeconds: 600 },
      worker: { localConcurrency: 2, pollingIntervalSeconds: 2, batchSize: 1 },
      async run([job]) {
        if (!job) return;
        const data = Job.parse(job);
        return recordRun(`policy.pipeline.${stage}`, async () => {
          // Off-peak only (法规线成本设计): a model stage picked up in the provider's peak window buys nothing now and is
          // re-queued for the next off-peak start, when the same request is billed at half price.
          const retryAt = POLICY_MODEL_STAGES.includes(stage) && policyModelStagesEnabled() && config.modelCallsEnabled ? offPeakWait(now?.()) : null;
          if (retryAt && (await readPolicyWorkflow(data.sourceId, data.materialId))?.stage === stage) {
            await deferPolicyWorkflow(data, retryAt);
            await enqueueOn(
              queue,
              { ...data, directoryHash: undefined },
              { startAfter: retryAt, singletonKey: `${data.sourceId}:${data.materialId}:off-peak:${retryAt.toISOString()}` },
            );
            return { status: "deferred", retryAt: retryAt.toISOString(), reason: "provider_peak" };
          }
          try {
            return await advancePolicyMaterial(data, stage, ports, { root: shutdownSignal.signal, collectionEnabled: policyArchiveEnabled() });
          } catch (error) {
            if (shutdownSignal.signal.aborted) throw error;
            if (error instanceof CrawlObsolete) return { status: "obsolete" };
            if (error instanceof CrawlDeferred) {
              const retryAt = policyRetryAt(error);
              await deferPolicyWorkflow(data, retryAt);
              await enqueueOn(
                queue,
                { ...data, directoryHash: undefined, ...(error.sessionId ? { crawlSessionId: error.sessionId } : {}) },
                { startAfter: retryAt, singletonKey: `${data.sourceId}:${data.materialId}:${error.reservationId}:${retryAt.toISOString()}` },
              );
              return { status: "deferred", retryAt: retryAt.toISOString(), reason: error.reason };
            }
            await policyWorkflowFailed(data, stage);
            throw error;
          }
        });
      },
    });
    return queue;
  });
}
/** Compatibility for callers supplying isolated automation ports. */
export function registerPolicyJobs(boss: PgBoss, ports?: PolicyAutomationPorts, options?: PolicyQueueOptions) {
  return workQueues(boss, policyQueues(ports, options));
}
