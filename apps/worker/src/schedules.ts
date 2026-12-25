import { scheduledTasks, type Scheduled } from "@amp/backend/modules";
// Cron-style schedules (Asia/Shanghai). Each run is recorded in job_runs; missed slots run once.
import { sendWeeklyFeedbackSummary } from "@amp/backend/admin/feedback";
import { forwardPendingFeedback } from "@amp/backend/operations/feedback-forward";
import { recoverSourcePreviews } from "@amp/backend/admin/source-previews";
import type { PgBoss } from "pg-boss";
import { ensureQueue, getBoss, recordRun } from "@amp/backend/jobs/queue";
import { sweepUnprocessed } from "@amp/backend/jobs/content";
import { translatePending } from "@amp/backend/editorial/translate";
import { adaptIntervals, scheduleDueSources } from "@amp/backend/sources/collect";
import { scheduleMpReconcile } from "@amp/backend/sources/mp";
import { computeHotRanking, snapshotHeat } from "@amp/backend/events/hot";
import { refreshStoryStatuses } from "@amp/backend/events/digest";
import { linkRelatedStories, remergeSingleReportFacts } from "@amp/backend/events/group";
import { recoverPendingGroupings } from "@amp/backend/events/recovery";
import { enqueuePendingReportCorrections } from "@amp/backend/reports/corrections";
import { catchUpReports } from "@amp/backend/reports/compose";
import { dailyRetention, hourlyQueueRetention } from "@amp/backend/operations/retention";
import { submitIndexNow } from "@amp/backend/operations/indexnow";
import { checkAlerts, sendDigest } from "@amp/backend/operations/alerts";
import { readAccountBalances } from "@amp/backend/providers/account-balance";
import { sendReconcile } from "@amp/backend/operations/reconcile";
import { autoReleaseUnknownReceipts } from "@amp/backend/admin/runs";
import { backupConfigured, runBackup } from "@amp/backend/operations/backup";
import { sourceHealthWeekly } from "@amp/backend/operations/reports";
import { usageWeekly } from "@amp/backend/operations/usage-weekly";
import { usageMonthly } from "@amp/backend/operations/usage-monthly";
import { usageProtectionTick } from "@amp/backend/operations/usage-protection";
import { markStalePendingReceipts } from "@amp/backend/providers/receipts";
import { markStaleDeliveries } from "@amp/backend/notify/deliver";
import { repairNewsLinks } from "@amp/backend/publication/news-link-index";
import { repairNewsPlaces } from "@amp/backend/publication/news-geography";
import { countVisits, openedItems } from "@amp/backend/visits/count";
import { recordReaderInterest } from "@amp/backend/visits/reader-interest";
import { runSourcePipeline } from "@amp/backend/source-pipeline/run";
import { repairPublicationTimes, withdrawUnjudgedPublications } from "@amp/backend/publication/publish";

const collecting = process.env.COLLECT_ENABLED !== "false";

// Where a demand run that ran out of time got to; the next run goes on after it (a restart starts again from the top).
let demandCursor: string | null = null;
async function askOpenedTranslations() {
  const run = await translatePending({ opened: await openedItems(), limit: 1000, afterId: demandCursor });
  demandCursor = run.done ? null : run.cursor.afterId;
  return run;
}

export const SCHEDULES: Scheduled[] = [
  { name: "sources.preview-recovery", cron: "*/5 * * * *", run: () => recoverSourcePreviews(100) },
  { name: "publication.source-time", cron: "* * * * *", run: () => repairPublicationTimes(100) },
  // Takes down items published before they were judged (TASK-0780); their analysis publishes them again. No model call.
  { name: "publication.unjudged", cron: "* * * * *", run: () => withdrawUnjudgedPublications(100) },
  // Reads the outbound links of reports whose links are not read yet (the backfill after TASK-0567, then body changes).
  { name: "publication.news-links", cron: "* * * * *", run: () => repairNewsLinks() },
  // Gives places their roles where the stored projection has none (the backfill after TASK-1042). No model call.
  { name: "publication.news-places", cron: "* * * * *", run: () => repairNewsPlaces() },
  { name: "content.sweep", cron: "*/5 * * * *", run: sweepUnprocessed },
  // Repair missing per-item translation dispatch; this cron never calls a model itself.
  { name: "content.translate", cron: "*/5 * * * *", run: () => translatePending() },
  // A non-selected foreign item is translated once a reader opens it: the views the api wrote in the last 10 seconds
  // ask for it within the minute. Selected items were queued at publication.
  { name: "ops.translation-demand", cron: "* * * * *", run: askOpenedTranslations },
  { name: "hot.rank", cron: "*/5 * * * *", run: () => computeHotRanking() },
  { name: "hot.snapshot", cron: "2 * * * *", run: () => snapshotHeat() },
  { name: "stories.status", cron: "7 * * * *", run: refreshStoryStatuses },
  { name: "events.membership-repair", cron: "*/2 * * * *", run: () => recoverPendingGroupings() },
  { name: "stories.links", cron: "12 * * * *", run: linkRelatedStories },
  // Recent facts left with one report get one bounded pairwise look an hour (at most 20 model calls, none at
  // the provider's peak hours: rule merges still run then, judged pairs wait for the next off-peak run).
  { name: "events.remerge", cron: "37 * * * *", run: () => remergeSingleReportFacts() },
  { name: "reports.correction-sweep", cron: "*/5 * * * *", run: () => enqueuePendingReportCorrections(20) },
  { name: "reports.catch-up", cron: "*/30 * * * *", missed: "once", run: () => catchUpReports() },
  { name: "ops.visit-count", cron: "*/10 * * * *", run: () => countVisits() },
  // Each complete day once it has settled; an hour later again if a run failed.
  { name: "ops.reader-interest", cron: "25 * * * *", run: () => recordReaderInterest() },
  { name: "ops.retention", cron: "30 3 * * *", missed: "once", run: () => dailyRetention() },
  // Completed queue jobs past two days, in bounded runs that carry on the next hour (TASK-0772).
  { name: "ops.queue-retention", cron: "25 * * * *", run: async () => clearRetiredQueues(await getBoss()).then(() => hourlyQueueRetention()) },
  // IndexNow for new indexable pages (off unless INDEXNOW_SUBMIT_ENABLED).
  { name: "seo.indexnow", cron: "50 5 * * *", missed: "once", run: () => submitIndexNow() },
  // Work a stopped process left half way becomes visible, and unknown paid requests get their one
  // automatic release, before the alerts look.
  {
    name: "ops.recover",
    cron: "*/10 * * * *",
    run: async () => ({ receipts: await markStalePendingReceipts(), released: await autoReleaseUnknownReceipts(), deliveries: await markStaleDeliveries() }),
  },
  { name: "ops.usage-protection", cron: "*/5 * * * *", run: () => usageProtectionTick() },
  { name: "ops.account-balance", cron: "*/30 * * * *", run: async () => void (await readAccountBalances()) },
  { name: "ops.alerts", cron: "*/10 * * * *", run: () => checkAlerts() },
  // One message with the follow-ups that do not touch readers (nothing when there are none).
  { name: "ops.digest", cron: "0 9 * * *", missed: "once", run: () => sendDigest() },
  // The whole picture of yesterday in one message, every day, whether or not anything broke.
  { name: "ops.reconcile", cron: "5 9 * * *", missed: "once", run: () => sendReconcile() },
  ...(backupConfigured() ? [{ name: "ops.backup", cron: "10 4 * * *", missed: "once" as const, run: () => runBackup() }] : []),
  { name: "feedback.weekly", cron: "0 8 * * 1", missed: "once", run: () => sendWeeklyFeedbackSummary(new Date(Date.now() - 7 * 86400_000)) },
  { name: "feedback.forward", cron: "* * * * *", run: forwardPendingFeedback },
  { name: "reports.source-health", cron: "0 9 * * 1", missed: "once", run: () => sourceHealthWeekly() },
  { name: "reports.usage-weekly", cron: "5 9 * * 1", missed: "once", run: () => usageWeekly() },
  // The job checks the Owner-configured Beijing push time; notification claiming prevents duplicate delivery.
  { name: "reports.usage-monthly", cron: "* * * * *", missed: "once", run: () => usageMonthly() },
  // Probes, isolated trials, promotion, repair (docs/runbooks/source-pipeline.md). Does nothing unless the setting
  // 'sources.pipeline' is "trial" or "on", or while news collection is switched off.
  { name: "sources.pipeline", cron: "*/10 * * * *", run: () => runSourcePipeline() },
  ...(collecting
    ? [
        { name: "sources.schedule", cron: "* * * * *", run: () => scheduleDueSources(undefined, "news") },
        { name: "sources.adapt-intervals", cron: "20 4 * * *", run: adaptIntervals },
        // WeChat official accounts (paid), each once per its interval.
        { name: "sources.mp-reconcile", cron: "*/15 * * * *", run: () => scheduleMpReconcile() },
      ]
    : []),
];

/** Work queues that no code serves any more. A job left waiting in one would be reported every day as waiting too long. */
export const RETIRED_QUEUES: ReadonlySet<string> = new Set(["news.events.shadow", "news.events.order-repair", "news.enrichment.observe", "sources.fetch"]);

/**
 * Only what is still waiting goes: finished jobs stay as records, and a rollback finds its queue. Run at the start and
 * every hour: a job the last release was still working on when it was stopped comes back to wait when its time is up.
 */
export async function clearRetiredQueues(boss: PgBoss) {
  for (const { name } of await boss.getQueues()) if (RETIRED_QUEUES.has(name)) await boss.deleteQueuedJobs(name);
}

export async function registerSchedules(boss: PgBoss) {
  const schedules = scheduledTasks(SCHEDULES);
  for (const s of schedules) {
    const queue = `cron.${s.name}`;
    await ensureQueue(queue, { policy: "singleton", retryLimit: 1, expireInSeconds: 3600 });
    await boss.schedule(queue, s.cron, {}, { tz: "Asia/Shanghai", missed: s.missed ?? "skip" });
    // Schedules fire at minute boundaries; a 15 s pickup keeps them on time with a third of the polling.
    await boss.work(queue, { pollingIntervalSeconds: 15 }, async () => recordRun(s.name, s.run));
  }
  // Retired timers must leave no queued work, including timers a prior release already unscheduled.
  // Only the worker-owned cron namespace is retired; job_runs retains the independent audit.
  const names = new Set(schedules.map((s) => `cron.${s.name}`));
  for (const existing of await boss.getQueues()) if (existing.name.startsWith("cron.") && !names.has(existing.name)) await boss.deleteQueue(existing.name);
  await clearRetiredQueues(boss);
}
