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
  id: string;
  /** The source's name as the alert wrote it, or its id. */
  name: string;
  /** Its problems, most serious first; one source with several problems is listed once. */
  problems: { problem: string; label: string }[];
}
const rank = (problem: string) => {
  const at = Object.keys(SOURCE_PROBLEMS).indexOf(problem);
  return at < 0 ? 99 : at;
};
/** The sources the worker's last check found a problem with, most serious first; empty when the check is not current. */
export function troubledSources(problems: OpsOverview["problems"]): TroubledSource[] {
  if (!problems.checked) return [];
  const sources = new Map<string, TroubledSource>();
  for (const p of problems.items) {
    const [scope, problem] = p.key.split(".", 2);
    if (scope !== "sources" || !problem) continue;
    const id = p.key.slice(`sources.${problem}.`.length);
    let source = sources.get(id);
    if (!source) sources.set(id, (source = { id, name: /「(.+)」/.exec(p.title)?.[1] ?? id, problems: [] }));
    if (!source.problems.some((q) => q.problem === problem)) source.problems.push({ problem, label: SOURCE_PROBLEMS[problem] ?? problem });
  }
  const list = [...sources.values()];
  for (const s of list) s.problems.sort((a, b) => rank(a.problem) - rank(b.problem));
  return list.sort((a, b) => rank(a.problems[0]!.problem) - rank(b.problems[0]!.problem) || b.problems.length - a.problems.length);
}
