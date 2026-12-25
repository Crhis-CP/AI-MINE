import { runtimeControlSnapshot } from "../operations/lane-controls.ts";
import type { SendOptions } from "pg-boss";
import { sql, type Db } from "../db.ts";
import { ensureQueue } from "./queue.ts";
import { enqueueJob as enqueue } from "./typed-queue.ts";

export type CollectionLane = "news" | "policy";
export const SOURCE_QUEUES = { news: "news.sources.fetch", policy: "policy.sources.fetch" } as const;
export const sourceFetchQueue = (lane: CollectionLane) => SOURCE_QUEUES[lane];
export async function ensureSourceQueues() {
  for (const name of Object.values(SOURCE_QUEUES)) await ensureQueue(name, { policy: "exclusive", retryLimit: 0, expireInSeconds: 600 });
}
export async function enqueueSourceFetch(
  lane: CollectionLane,
  data: { sourceId: string; force?: boolean; crawlSessionId?: string; scheduled?: boolean },
  options: SendOptions = {},
  tx?: Db,
) {
  if ((await runtimeControlSnapshot(lane, ["collection"])).paused) return null;
  await ensureSourceQueues();
  if (!data.crawlSessionId) {
    // The policy and state are written as pg-boss's index of open exclusive jobs has them, so finished jobs are not read.
    const open = await (tx ?? sql)`SELECT 1 FROM pgboss.job
      WHERE name=${sourceFetchQueue(lane)} AND policy='exclusive' AND state<='active' AND data->>'sourceId'=${data.sourceId} LIMIT 1`;
    if (open.length) return null;
  }
  return enqueue(sourceFetchQueue(lane), { ...data, lane }, { ...options, singletonKey: options.singletonKey ?? data.sourceId }, tx);
}
