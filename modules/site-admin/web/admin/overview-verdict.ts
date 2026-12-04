// The one-line verdict on top of 运维总览 (TASK-0775), kept apart from the page so it is tested on its own. It never says
// "一切正常" while something that would make it untrue is unknown: a stale alert check or an unreadable heartbeat is
// said as such (#626 review).
import type { OpsOverview } from "@amp/contracts/http/private";

export type Verdict = { tone: "ok" | "warn" | "bad"; text: string };

export function overviewVerdict(o: Pick<OpsOverview, "problems" | "processes">): Verdict {
  const urgent = o.problems.items.filter((p) => p.level !== "digest").length;
  const followUps = o.problems.items.length - urgent;
  const worker = o.processes?.find((p) => p.role === "worker");
  // The worker's own watchdog is not among the alert findings, so a stopped worker counts here.
  const workerDown = o.processes !== null && !worker?.alive;
  if (workerDown)
    return {
      tone: "bad",
      text: `后台任务${worker ? "停了" : "没有心跳"}：采集、评分和翻译都没在跑${urgent ? `；另有 ${urgent} 件事需要你处理` : ""}`,
    };
  if (urgent) return { tone: "bad", text: `有 ${urgent} 件事需要你处理` };
  if (!o.problems.checked) return { tone: "warn", text: "后台检查超过 30 分钟没有完成，下面的问题列表不代表现在的情况" };
  if (o.processes === null) return { tone: "warn", text: "后台任务的心跳暂时读不到，现在是否在跑未知；其余见下方" };
  return { tone: "ok", text: followUps ? `没有要你马上处理的事；另有 ${followUps} 件待跟进` : "一切正常，没有要你处理的事" };
}
