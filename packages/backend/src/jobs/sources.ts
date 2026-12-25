// Collection jobs: per-source fetch runs and body extraction before analysis.
import { work } from "./typed-queue.ts";
import type { PgBoss } from "pg-boss";
import { collectSource } from "../sources/collect.ts";
import { checkMpAccount } from "../sources/mp.ts";
import { QUEUES } from "./queue.ts";
import { ensureSourceQueues, enqueueSourceFetch, sourceFetchQueue } from "./source-queues.ts";
import { sourceCollectionEnabled as collectionEnabled, sourceCollectionConcurrency as collectionConcurrency } from "../config.ts";
import { readSourceDateContext } from "../sources/store.ts";
import { sourcePreviewLane, runSourcePreview, SOURCE_PREVIEW_QUEUE } from "../admin/source-previews.ts";
import { registerExtractionJobs } from "./content.ts";
import { recordScheduledCheck } from "../publication/availability.ts";

export async function registerSourceJobs(boss: PgBoss) {
  await work(
    boss,
    SOURCE_PREVIEW_QUEUE,
    { localConcurrency: 1, pollingIntervalSeconds: 2 },
    (data) => sourcePreviewLane(data.previewId),
    (data) => runSourcePreview(data.previewId),
  );
  await ensureSourceQueues();
  for (const lane of ["news", "policy"] as const) {
    if (!collectionEnabled(lane)) continue;
    await work(
      boss,
      sourceFetchQueue(lane),
      { localConcurrency: collectionConcurrency(lane), pollingIntervalSeconds: 2 },
      async (data) => (await readSourceDateContext(data.sourceId))?.lane ?? null,
      async (data) => {
        const result = await collectSource(data.sourceId, { force: data.force, lane, crawlSessionId: data.crawlSessionId });
        if (data.scheduled && result.status === "ok") await recordScheduledCheck(lane);
        if (result.status === "deferred")
          await enqueueSourceFetch(
            lane,
            { ...data, crawlSessionId: result.crawlSessionId },
            { startAfter: new Date(result.retryAt!), singletonKey: `${data.sourceId}:${result.reservationId}:${result.retryAt}` },
          );
        return result;
      },
    );
  }
  // Dajiala allows a few requests per second; two accounts at a time stays well under it.
  await work(
    boss,
    QUEUES.mpCheck,
    { localConcurrency: 2, pollingIntervalSeconds: 2 },
    async (data) => (await readSourceDateContext(data.sourceId))?.lane ?? null,
    (data) => checkMpAccount(data.sourceId, data.reason ?? "schedule"),
  );
  await registerExtractionJobs(boss);
}
