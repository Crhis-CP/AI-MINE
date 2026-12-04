import { defineServerModule } from "@amp/backend/modules";
import { registerAdminSite } from "./backend/site-http.ts";
import { registerOpsOverview } from "./backend/overview-http.ts";
import { registerSourceTargets } from "./backend/targets-http.ts";
import { registerVisitBeacon, registerVisitOverview } from "./backend/visits-http.ts";
import { countVisits } from "./backend/visits.ts";
import { recordReaderInterest } from "./backend/reader-interest.ts";
import { pipelineWeeklyLine, runSourcePipeline } from "./backend/source-pipeline/run.ts";

export default defineServerModule({
  name: "site-admin",
  // The reader page-view beacon (TASK-0571) is the only public route; it writes only to the visit statistics.
  http(app) {
    registerVisitBeacon(app);
  },
  schedules: [
    { name: "ops.visit-count", cron: "*/10 * * * *", run: () => countVisits() },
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
