/** What a person has to look at in the policy exam (TASK-1061). Readers are never shown more than the last exam allows. */
import type { Finding } from "@amp/backend/notify/feishu";
import { beijingDate } from "@amp/contracts/time";
import { COUNTRIES } from "@amp/industry/jurisdictions";
import { examinedRecipes } from "./exam-chain.ts";
import { examStandings } from "./exam-job.ts";
import { sameExaminee } from "./pipeline/exam/plan.ts";
import { leftWithout } from "./pipeline/exam/releases.ts";
import { policyExamEnabled, policyModelStagesEnabled } from "./pilot.ts";
import { policyPublicationControl } from "./publication/policies-publish.ts";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** A weekly check gives thirty days again, so a release this near its end has had none for three weeks. */
const ENDS_SOON = WEEK;

export async function examFindings(now: number): Promise<Finding[]> {
  if (!policyExamEnabled()) return [];
  const findings: Finding[] = [];
  const about = (country: string) => ({
    name: COUNTRIES.find((row) => row.id === country)?.name_zh ?? country,
    tell: (what: string, finding: Omit<Finding, "key" | "level">) => findings.push({ key: `policy-exam-${what}:${country}`, level: "today", ...finding }),
  });
  const { standings, unread, lacks } = await examStandings();
  for (const { country, why } of unread) {
    const { name, tell } = about(country);
    tell("unread", {
      title: `${name}法规的题卷要重新导入`,
      impact: "重新导入以前不再考；已经公开的详细解读到期后只剩基本信息。",
      heals: "不会",
      action: "转给 AI：把私有仓库里的同一份题卷再导入一次（docs/runbooks/exam.md）",
      detail: why,
    });
  }
  for (const { inUse, examinee, sittings, releases, release, due } of standings) {
    if (inUse.held) continue;
    const { name, tell } = about(inUse.paper.country),
      ends = Math.max(0, ...releases.map((row) => row.validUntil.getTime()));
    const left = ends ? `以前过线的详细解读还能看到${beijingDate(ends)}，新文件只有基本信息。` : `${name}的法规只有基本信息，详细解读不公开。`;
    // Without the models nobody can say what is due; a release confirmed within the week needs nothing yet.
    if (lacks && !(due ? "rest" in due : releases.some((row) => now - row.checkedAt.getTime() < WEEK)))
      tell("cannot", {
        title: `${name}法规该考试了，现在考不了`,
        impact: left,
        heals: "缺的补上以后自动接着考",
        action: "转给 AI：看四步用的模型和文字识别哪个没有接好（docs/runbooks/exam.md）",
        detail: lacks,
      });
    if (examinee && due && "rest" in due && due.rest !== "confirmed" && due.rest !== "held") {
      const last = sittings.find((row) => sameExaminee(row, examinee) && row.finishedAt);
      const says = {
        failed: { title: `${name}法规的考试没有过线`, heals: "不会，程序改好、重新上线后自动重考" },
        void: { title: `${name}法规的考试一周里作废了三场`, heals: "过一周会再考，原因不除还会作废" },
        full: { title: `${name}法规这一周已经考满三次全卷`, heals: "会，过几天自动接着考" },
      }[due.rest];
      tell(due.rest, {
        ...says,
        impact: left,
        action: "转给 AI：看这一场的考试报告，找出错在哪一步（docs/runbooks/exam.md）",
        detail: last ? `${last.id}：${last.note ?? last.status}` : "",
      });
    }
    const running = sittings.find((row) => row.status === "running" && now - row.startedAt.getTime() > DAY);
    if (running)
      tell("slow", {
        title: `${name}法规的考试一天多还没考完`,
        impact: left,
        heals: "考得完就会；三天没考完，这一场作废重来",
        action: "转给 AI：看它在等什么",
        detail: `${running.id}：${running.note ?? "没有写原因"}`,
        since: running.startedAt,
      });
    if (ends && ends - now < ENDS_SOON)
      tell("ending", {
        title: `${name}法规的详细解读快到期了`,
        impact: `${beijingDate(ends)}以后只剩基本信息。`,
        heals: "每周的抽查过线就会自动续期",
        action: "转给 AI：看为什么这几周没有抽查过线",
        detail: releases.map((row) => row.id).join("、"),
      });
    // With the line's models switched off, or its publication paused, that is as somebody wants it.
    const without = release && policyModelStagesEnabled() && !(await policyPublicationControl()).paused ? await leftWithout(release, examinedRecipes()) : 0;
    if (without)
      tell("left-out", {
        title: `有 ${without} 份${name}法规解读好了，却没有公开`,
        impact: "这几份只有基本信息；考试是过线的。",
        heals: "信源的许可或设置改过的，下次复查看到原网页就会；别的不会",
        action: "转给 AI：核对初筛的开关，以及这几份的信源设置、程序和模型是不是考过的那一套；原网页已经撤掉的，看原件搬去了哪里",
        detail: `资格 ${release!.id}`,
      });
  }
  return findings;
}
