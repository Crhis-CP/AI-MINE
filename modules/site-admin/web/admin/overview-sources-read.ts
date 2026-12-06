// 运维总览 · 信源 (TASK-0776): which sources the worker's last check found a problem with, kept apart from the page so it
// is tested on its own. The keys are the alerts' own (`sources.<problem>.<source id>`, packages/backend/src/operations/alerts.ts).
import type { OpsOverview } from "@amp/contracts/http/private";

/** The alerts' source problems (packages/backend/src/sources/health.ts SOURCE_PROBLEMS), in the order to look at them. */
export const SOURCE_PROBLEMS: Record<string, string> = {
  failing: "连续抓取失败",
  unstable: "反复抓取失败",
  waiting: "采集在等待",
  details: "详情补全失败",
  quality: "文章质量待核实",
  presentation: "正文展示待处理",
};
export interface TroubledSource {
  problem: string;
  label: string;
  id: string;
  title: string;
}
/** The sources the worker's last check found a problem with, most serious kind first; empty when the check is not current. */
export function troubledSources(problems: OpsOverview["problems"]): TroubledSource[] {
  if (!problems.checked) return [];
  const order = Object.keys(SOURCE_PROBLEMS);
  return problems.items
    .flatMap((p) => {
      const [scope, problem] = p.key.split(".", 2);
      if (scope !== "sources" || !problem) return [];
      return [{ problem, label: SOURCE_PROBLEMS[problem] ?? problem, id: p.key.slice(`sources.${problem}.`.length), title: p.title }];
    })
    .sort((a, b) => (order.indexOf(a.problem) + 1 || 99) - (order.indexOf(b.problem) + 1 || 99));
}
