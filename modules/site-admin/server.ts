import { defineServerModule } from "@amp/backend/modules";
import { registerAdminSite } from "./backend/site-http.ts";
import { registerOpsOverview } from "./backend/overview-http.ts";
import { registerSourceTargets } from "./backend/targets-http.ts";
import { registerVisitBeacon, registerVisitOverview } from "./backend/visits-http.ts";
import { countVisits, openedItems } from "./backend/visits.ts";
import { translatePending } from "@amp/backend/editorial/translate";
import { recordReaderInterest } from "./backend/reader-interest.ts";
import { pipelineWeeklyLine, runSourcePipeline } from "./backend/source-pipeline/run.ts";

// Where a demand run that ran out of time got to; the next run goes on after it (a restart starts again from the top).
let demandCursor: string | null = null;
async function askOpenedTranslations() {
  const run = await translatePending({ opened: await openedItems(), limit: 1000, afterId: demandCursor });
  demandCursor = run.done ? null : run.cursor.afterId;
  return run;
}

export default defineServerModule({
  name: "site-admin",
  // The reader page-view beacon (TASK-0571) is the only public route; it writes only to the visit statistics.
  http(app) {
    registerVisitBeacon(app);
  },
  schedules: [
    { name: "ops.visit-count", cron: "*/10 * * * *", run: () => countVisits() },
    // A non-selected foreign item is translated once a reader opens it (TASK-0769): the views the api wrote in the last
    // 10 seconds ask for it within the minute. Selected items were queued at publication.
    { name: "ops.translation-demand", cron: "* * * * *", run: askOpenedTranslations },
    // 读者兴趣记录 (TASK-0596): each complete day once it has settled; an hour later again if a run failed.
    { name: "ops.reader-interest", cron: "25 * * * *", run: () => recordReaderInterest() },
    // Source pipeline (docs/04-architecture/source-pipeline.md): probes, isolated trials, promotion, repair. Does nothing
    // unless settings 'sources.pipeline' is "trial" or "on", or while news collection is switched off.
    { name: "sources.pipeline", cron: "*/10 * * * *", run: () => runSourcePipeline() },
  ],
  // One line in the weekly source report while the pipeline runs.
  sourceHealth: async (now) => {
    const line = await pipelineWeeklyLine(new Date(now - 7 * 86400_000));
    return line ? [line] : [];
  },
  admin: {
    http(app) {
      registerAdminSite(app);
      registerSourceTargets(app);
      registerVisitOverview(app);
      registerOpsOverview(app);
    },
  },
});
