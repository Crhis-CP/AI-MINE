// Daily housekeeping: expired leases, old run history, files past their life and derived caches.
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";
import { sql } from "../db.ts";
import { serverModules } from "../modules.ts";

import { anonymizeExpiredFeedback } from "../admin/feedback.ts";
import { pruneShadowDecisions } from "../pipeline/events/shadow.ts";
import { pruneAnalysisChecks } from "../pipeline/understand/observe.ts";
import { pruneCompletedJobs } from "../jobs/queue-retention.ts";

/**
 * Derived caches are rebuilt on demand: proxied images are kept a month, share cards a week (TASK-0772: a card is
 * rendered again in about a tenth of a second, and a month of them took 1.2 GB on the server).
 */
export const SHARE_CARD_CACHE_DAYS = 7;
async function pruneCache(dir: string, maxAgeMs: number, now: number): Promise<number> {
  let removed = 0;
  const walk = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        await walk(p);
        continue;
      }
      const info = await stat(p).catch(() => null);
      if (info && now - info.mtimeMs > maxAgeMs) {
        await unlink(p).catch(() => {});
        removed += 1;
      }
    }
  };
  await walk(dir);
  return removed;
}

export async function dailyRetention(now = new Date()) {
  const modules: Record<string, unknown> = {},
    failures: Array<{ name: string; error: unknown }> = [];
  for (const module of serverModules())
    if (module.retention) {
      try {
        modules[module.name] = await module.retention(now);
      } catch (error) {
        failures.push({ name: module.name, error });
      }
    }
  const leases = await sql`DELETE FROM delivery_leases WHERE expires_at < ${now}`;
  // Scheduled-task history: 30 days (failures 90) is enough for the runs view.
  const runs =
    await sql`DELETE FROM job_runs WHERE started_at < ${new Date(now.getTime() - 30 * 86400_000)} AND (status IS DISTINCT FROM 'failed' OR started_at < ${new Date(now.getTime() - 90 * 86400_000)})`;
  // Raw files with a bounded life.
  const files = await sql<{ key: string }[]>`DELETE FROM stored_files WHERE expires_at < ${now} RETURNING key`;
  for (const f of files) await unlink(path.join(config.dataDir, f.key)).catch(() => {});
  const monthMs = 30 * 86400_000;
  const prunedCache =
    (await pruneCache(path.join(config.dataDir, "imgcache"), monthMs, now.getTime())) +
    (await pruneCache(path.join(config.dataDir, "ogcache"), SHARE_CARD_CACHE_DAYS * 86400_000, now.getTime()));
  const anonymizedFeedback = await anonymizeExpiredFeedback(now);
  // The event rules' shadow rows (events.shadow_decisions), through the events module that owns them.
  let deletedShadowDecisions = 0;
  try {
    deletedShadowDecisions = await pruneShadowDecisions(now);
  } catch (error) {
    failures.push({ name: "events.shadow", error });
  }
  // The per-article shadow's check rows (enrichment.analysis_checks) are kept 180 days. A failure there is logged and
  // left at that: the shadow must not stop the rest of the housekeeping.
  let deletedAnalysisChecks: number | null = null;
  try {
    deletedAnalysisChecks = await pruneAnalysisChecks(now);
  } catch (error) {
    console.warn(
      JSON.stringify({ level: "warn", msg: "analysis check pruning failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }),
    );
  }
  if (failures.length)
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `扩展维护未完成：${failures.map((failure) => failure.name).join("、")}`,
    );
  return {
    modules,
    anonymizedFeedback,
    deletedLeases: leases.count,
    deletedJobRuns: runs.count,
    deletedFiles: files.length,
    prunedCache,
    deletedShadowDecisions,
    deletedAnalysisChecks,
  };
}

/**
 * Hourly: completed queue jobs older than two days (TASK-0772). Each run is bounded and the next one carries on; the
 * run record (job_runs.detail) shows what was removed, why the run stopped and, when work is left, how much and how old.
 */
export function hourlyQueueRetention(now = new Date()) {
  return pruneCompletedJobs(now);
}
