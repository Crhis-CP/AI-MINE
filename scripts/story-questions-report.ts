// Story convergence in shadow (TASK-1041 step 2, docs/runbooks/event-convergence.md): the pairs of events the story
// key asked the judge about, and its answers, the "same event" answers first, then the pairs that got no answer.
//   node scripts/story-questions-report.ts [--days 14] [--json]
// Read-only: it reads events.story_questions and the stories as they are now, writes nothing and calls no model.
// Times are printed in Beijing time; --json keeps them as UTC instants.
import { parseArgs } from "node:util";
import { closeDb, initializeDb } from "@amp/backend/db";
import { storyQuestionsReport } from "../packages/backend/src/pipeline/events/converge.ts";

const { values } = parseArgs({ options: { days: { type: "string", default: "14" }, json: { type: "boolean", default: false } } });
const days = Number(values.days);
if (!Number.isInteger(days) || days < 1 || days > 90) {
  console.error("usage: story-questions-report.ts [--days 1..90] [--json]; nothing read");
  process.exit(2);
}
const KIND = { twin: "同稿", name: "专名", asset: "资产", document: "文件", amount: "金额", wording: "措辞" } as const;
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
const beijing = (instant: string) => new Date(Date.parse(instant) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

await initializeDb("worker");
try {
  const to = new Date();
  const report = await storyQuestionsReport(new Date(to.getTime() - days * 86_400_000), to);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else {
    const kinds = (Object.keys(KIND) as Array<keyof typeof KIND>).map((kind) => `${KIND[kind]} ${report.byKind[kind].yes}/${report.byKind[kind].asked}`);
    const pair = (row: (typeof report.rows)[number] | (typeof report.unanswered)[number]) => [
      `事件 ${row.a.id}《${row.a.title}》｜事件 ${row.b.id}《${row.b.title}》`,
      `线索：${row.kinds.map((kind) => KIND[kind]).join("、")}${row.keys.length ? `（${row.keys.join("；")}）` : ""}`,
    ];
    console.log(
      [
        `事件收拢影子问答：${beijing(report.from)} 至 ${beijing(report.to)}（北京时间，线索版本 ${report.ruleset}）`,
        `答上了 ${report.asked} 对事件，判定答“是同一件事” ${report.yes} 对（${percent(report.yes, report.asked)}）；影子只记录，没有合并任何事件`,
        `答“不是”、但现在已是同一个事件（现网或编辑后来并了）的 ${report.noButOne} 对`,
        `按线索（答是/答上的；一对有几种线索的每种都算）：${kinds.join("，")}`,
        "逐对：",
        ...report.rows.map((row) =>
          [
            `- [${row.merge ? "是" : "否"}] ${pair(row)[0]}`,
            pair(row)[1],
            `判定 ${row.first}${row.second ? `，复核 ${row.second}` : ""}`,
            `比的是两个事件各自的第一篇：${row.reports[0]} 与 ${row.reports[1]}${row.merge ? `；若合并，留下事件 ${row.into}` : ""}`,
            ...(row.difference ? [`差异：${row.difference}`] : []),
            ...(row.nowOne ? ["现在已是同一个事件"] : []),
            beijing(row.askedAt),
          ].join("｜"),
        ),
        `没答上的 ${report.unanswered.length} 对（隔一天、两天、四天……再问）：`,
        ...report.unanswered.map((row) =>
          [
            `- ${pair(row)[0]}`,
            pair(row)[1],
            `问过 ${row.tries} 次`,
            row.problem === "unjudged" ? "判定不接这一对（有一个事件由综述起头，或眼下没有可比的第一篇）" : `出错：${row.problem}`,
            ...(row.nowOne ? ["现在已是同一个事件"] : []),
            `最近一次 ${beijing(row.triedAt)}`,
          ].join("｜"),
        ),
      ].join("\n"),
    );
  }
} finally {
  await closeDb();
}
