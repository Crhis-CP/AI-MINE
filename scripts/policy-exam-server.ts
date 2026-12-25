// The worker's policy exam (TASK-1061), for whoever looks after it on the server: puts an approved paper into use, stops
// the exam of a country or lets it go on, and shows how it stands. Called through scripts/policy-exam.ts; when to use
// which command, and in which container: docs/runbooks/exam.md.
import { readFileSync } from "node:fs";
import path from "node:path";
import { closeDb, initializeDb } from "@amp/backend/db";
import { COUNTRIES } from "@amp/industry/jurisdictions";
import { examStandings, spent } from "../modules/policy/backend/exam-job.ts";
import { Approval } from "../modules/policy/backend/pipeline/exam/approval.ts";
import { finishedSitting, loadPaper } from "../modules/policy/backend/pipeline/exam/books.ts";
import { checkOriginals } from "../modules/policy/backend/pipeline/exam/paper.ts";
import type { PastSitting } from "../modules/policy/backend/pipeline/exam/plan.ts";
import { type ExamRelease, holdExam, liftExam } from "../modules/policy/backend/pipeline/exam/releases.ts";
import { renderSitting } from "../modules/policy/backend/pipeline/exam/report.ts";
import { beijingDate, beijingTime } from "../packages/contracts/src/time.ts";
import { openPaper, writeReport } from "./policy-exam-core.ts";

export const SERVER_USAGE = `服务器上（docs/runbooks/exam.md）：
  node scripts/policy-exam.ts load --paper <题卷目录>                          导入 Owner 认可过的题卷，目录里要有 approval.json
  node scripts/policy-exam.ts hold --country AR --by <谁> --reason <为什么>     停用：不再考，考试发的资格立即收回
  node scripts/policy-exam.ts lift --country AR --by <谁> --reason <为什么>     恢复，或者要求从头重考
  node scripts/policy-exam.ts status                                          每国的题卷、资格和最近几场
  node scripts/policy-exam.ts report <场次> [--out <目录>]                     一场的考试报告，含题目和答案，只放私有仓库`;

type Values = { paper?: string; country?: string; by?: string; reason?: string; out?: string };

const at = (instant: Date) => `${beijingDate(instant)} ${beijingTime(instant)}`;
const nameOf = (country: string) => COUNTRIES.find((row) => row.id === country)?.name_zh ?? country;
const STATUS: Record<PastSitting["status"], string> = { running: "在考", passed: "过线", failed: "不过线", void: "作废", dropped: "没考完" };
const KIND: Record<PastSitting["kind"], string> = { full: "全卷", spot: "抽查" };
const LOADED = {
  loaded: "已导入，下一次轮到就开考",
  held: "已导入，但这一国的考试停用着，恢复以后才考；谁停的、为什么，看 status",
  unchanged: "已经在用，没有变化",
};
const RESTS = {
  held: "停用着",
  confirmed: "资格有效，还没到下一次抽查",
  failed: "没过线；程序、模型或题卷变了才重考",
  void: "这一周作废了三场，要人看",
  full: "这一周已经考满三次全卷",
};

async function status(): Promise<string> {
  const { standings, unread, lacks } = await examStandings();
  if (!standings.length && !unread.length) return "还没有题卷。";
  const lines = lacks ? [`现在考不了：${lacks}。`] : [];
  for (const { country, why } of unread) lines.push(`${nameOf(country)}（${country}） ${why}`);
  for (const { inUse, examinee, sittings, releases, release, due } of standings) {
    const { paper, held } = inUse;
    lines.push(`${nameOf(paper.country)}（${paper.country}） 题卷 ${paper.batch}，${paper.documents.length} 份原件，指纹 ${paper.fingerprint}`);
    if (due) lines.push(`  现在：${"rest" in due ? RESTS[due.rest] : "goOn" in due ? `接着考 ${due.goOn}` : `该考${KIND[due.sit]}`}`);
    if (held) lines.push(`  停用：${held.by}，${at(held.at)}，${held.reason}`);
    if (examinee) lines.push(`  程序 ${examinee.program.slice(0, 12)}，模型设置 ${examinee.routes.slice(0, 12)}`);
    const whose = (row: ExamRelease) => (row === release ? "就是现在这一套" : examinee ? "是以前的程序或模型" : "是不是现在这一套还看不出");
    for (const row of releases)
      lines.push(`  资格 ${row.id}：${at(row.checkedAt)}过线，到 ${at(row.validUntil)}，管 ${row.sources.length} 个信源；${whose(row)}`);
    if (!releases.length) lines.push("  没有有效的资格");
    for (const row of sittings.slice(0, 5)) {
      const figures = row.told === null ? "" : `，关键题错 ${row.critical}，其他题错 ${row.other}，讲到 ${(row.told * 100).toFixed(1)}%`;
      const cost = `，${(await spent(row.id)).toFixed(2)} 元`;
      lines.push(`  ${row.id} ${KIND[row.kind]} ${STATUS[row.status]}，${at(row.startedAt)}开考${figures}${cost}${row.note ? `；${row.note}` : ""}`);
    }
  }
  return lines.join("\n");
}

async function report(id: string, out: string | undefined): Promise<void> {
  const sitting = await finishedSitting(id);
  if (!sitting) throw new Error(`没有考完的场次 ${id}`);
  const { paper, result, kind, finishedAt } = sitting;
  const about = [`服务器上的${KIND[kind]} ${id}，${at(finishedAt)}考完，花了 ${(await spent(id)).toFixed(2)} 元（不含文字识别）。`];
  writeReport(renderSitting(paper, result, about), result, out);
}

export async function serverCommand([command, sitting, ...more]: readonly string[], values: Values, usage: string): Promise<void> {
  const { country, by, reason } = values;
  if (more.length || (sitting === undefined) === (command === "report")) throw new Error(usage);
  try {
    if (command === "status" || command === "report") {
      await initializeDb("worker");
      if (command === "status") console.log(await status());
      else await report(sitting!, values.out);
    } else if (command === "load" && values.paper) {
      const { paper, content, read } = openPaper(values.paper);
      const approval = Approval.parse(JSON.parse(readFileSync(path.join(values.paper, "approval.json"), "utf8")));
      checkOriginals(paper, read);
      await initializeDb("migrate");
      const done = await loadPaper(
        content,
        approval,
        paper.documents.flatMap((document) => document.files.map((file) => read(file)!)),
      );
      console.log(`${paper.title}：${LOADED[done]}。指纹 ${paper.fingerprint}`);
    } else if ((command === "hold" || command === "lift") && country && by && reason) {
      await initializeDb("migrate");
      if (command === "hold") console.log(`${nameOf(country)}的法规考试已停用，收回 ${(await holdExam(country, by, reason)).withdrawn} 张资格。`);
      else {
        const stopped = await liftExam(country, by, reason);
        console.log(`${nameOf(country)}的法规考试已恢复，从全卷重新考起。${stopped ? `原来停着它的：${stopped}。` : "原来没有停用。"}`);
      }
    } else throw new Error(usage);
  } finally {
    await closeDb();
  }
}
