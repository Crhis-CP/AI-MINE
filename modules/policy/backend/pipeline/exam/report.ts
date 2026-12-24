/**
 * What a sitting of the policy exam came to (TASK-1060), written out for whoever has to mend what it found. It names
 * questions and answers, so it stays in the private evaluation repository with the paper.
 */
import type { Reading } from "./invigilator.ts";
import type { Paper } from "./paper.ts";
import type { Answered, Round, Sitting, Verdict } from "./sitting.ts";

const VERDICTS: Record<Verdict, string> = { passed: "过线", failed: "不过线", void: "作废（不算过线，也不算不过线）" };
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
/** Text inside a table cell. */
const cell = (text: string) => text.replace(/\s+/gu, " ").replaceAll("|", "\\|").trim();

/** The first reading that came out as the question did, with the words it rests on. */
function heard(readings: readonly Reading[], answer: string | null): string {
  const reading = readings.find((row) => (answer === "other" ? row.kind === "other" || row.kind === "conflict" : row.option === answer)) ?? readings[0];
  if (!reading) return "";
  return [reading.says, reading.quotes.length ? `“${reading.quotes.join("”“")}”` : ""].filter(Boolean).join("；");
}

function roundLines(paper: Paper, round: Round): string[] {
  const items = new Map(paper.items.map((row) => [row.item, row]));
  const wrong = round.answers.filter((row) => row.outcome === "wrong");
  const untold = round.answers.filter((row) => row.outcome === "untold");
  const noted = round.pages.filter((page) => page.notes.length);
  const asked = (row: Answered) => {
    const { ask, options, answer } = items.get(row.item)!;
    return `| ${row.item}${row.critical ? "（关键）" : ""} | ${cell(ask)} | ${answer} ${cell(options[answer]!)} |`;
  };
  const answered = (row: Answered) => {
    const page = row.answer === null ? "" : row.answer === "other" ? "和哪个选项都对不上" : `${row.answer} ${items.get(row.item)!.options[row.answer]}`;
    return ` ${cell(page)} | ${cell(heard(row.readings, row.answer))} |`;
  };
  return [
    "",
    `## 第 ${round.round} 轮：${VERDICTS[round.verdict]}`,
    "",
    ...round.reasons.map((reason) => `- ${reason}`),
    ...(round.reasons.length ? [""] : []),
    "| 题 | 对 | 错 | 没讲到 |",
    "| --- | --- | --- | --- |",
    `| 关键题（日期、金额、是否生效） | ${round.critical.right} | ${round.critical.wrong.length} | ${round.critical.untold.length} |`,
    `| 其他题 | ${round.other.right} | ${round.other.wrong.length} | ${round.other.untold.length} |`,
    "",
    `讲到 ${percent(round.told)}。假卷：改错的问了 ${round.controls.altered.asked} 道，没认出 ${round.controls.altered.missed.length} 道；换成别的文书的问了 ${round.controls.swapped.asked} 道，没认出 ${round.controls.swapped.missed.length} 道。`,
    "",
    "| 文书 | 读者看得到吗 | 走到哪一步 |",
    "| --- | --- | --- |",
    ...round.pages.map((page) => `| ${page.document} | ${page.shown ? "看得到" : "看不到"} | ${cell(page.state)} |`),
    ...(wrong.length
      ? [
          "",
          "### 答错",
          "",
          "| 题号 | 题目 | 标准答案 | 页面给的答案 | 页面怎么说 |",
          "| --- | --- | --- | --- | --- |",
          ...wrong.map((row) => asked(row) + answered(row)),
        ]
      : []),
    ...(untold.length ? ["", "### 没讲到", "", "| 题号 | 题目 | 标准答案 |", "| --- | --- | --- |", ...untold.map(asked)] : []),
    // A fact nobody was told may have been left out on the way: the reason is here.
    ...(noted.length
      ? ["", "### 识别和解读时丢了什么", ...noted.flatMap((page) => ["", `**${page.document}**`, "", ...page.notes.map((note) => `- ${cell(note)}`)])]
      : []),
  ];
}

/** `about` are the facts of this run the paper does not hold: which model, which switches, what it cost. */
export function renderSitting(paper: Paper, sitting: Sitting, about: readonly string[]): string {
  const { line } = paper;
  const short = [
    ...(sitting.documents.length < paper.documents.length ? [`只考了 ${sitting.documents.length} 份，不是整套`] : []),
    ...(sitting.verdict === "passed" && sitting.rounds.length < line.rounds ? [`只考了 ${sitting.rounds.length} 轮，合格要连过 ${line.rounds} 轮`] : []),
  ];
  return [
    `# 法规考试 · ${paper.title}`,
    "",
    `**${VERDICTS[sitting.verdict]}**${short.length ? `（${short.join("；")}）` : ""}`,
    "",
    `- 题卷 ${paper.batch}，指纹 \`${sitting.fingerprint}\`，按 ${paper.day} 这一天来考。`,
    `- 合格线：关键题最多错 ${line.critical_wrong} 道，其他题最多错 ${line.other_wrong} 道，至少讲到 ${percent(line.told)}，连过 ${line.rounds} 轮。`,
    ...(paper.provisional ? ["- 有些标准答案只有一方判过，是临时读数，不下结论。"] : []),
    ...about.map((fact) => `- ${fact}`),
    ...sitting.rounds.flatMap((round) => roundLines(paper, round)),
    "",
  ].join("\n");
}

/** One round as `scripts/exam.ts --candidate` reads it: what the page answers to every question. */
export const recordedRows = (round: Round): string => round.answers.map(({ item, answer }) => `${JSON.stringify({ item, answer })}\n`).join("");
