// The exam (TASK-1040): one command reads every truth set of the private evaluation repository and prints how wrong
// the system is on each; packages/backend/src/pipeline/accuracy/exam.ts says what each number counts. It reads files
// and writes a report: no database, no model, no network. Runbook: docs/runbooks/exam.md.
//   node scripts/exam.ts --eval <evaluation repository> [--candidate <set>/<batch>:<name>=<file.jsonl>]... [--json] [--out <file>]
// Truth sets it reads:
//   samples/<week>/E1..E4.jsonl + judgements/<week>/<measure>.<judge>.jsonl   the weekly samples, read per Beijing month
//     + gold/<batch>/*.owner.jsonl   the Owner's answers, which settle a sampled case alone wherever they name one
//   exams/<set>/<batch>/set.json + items.jsonl + labels.<judge>.jsonl          partition sets (认事: which event a card reports)
//     + recorded.<name>.jsonl   a grouping production recorded for the same items, one {"item": …, "group": …} per line
//   the same files with "kind": "facts"                                        questions with one standard answer (法规题库);
//     recorded.<name>.jsonl then holds what a reader was told, one {"item": …, "answer": …} per line, null when nothing
// A set of any other kind is named in the report as one this command cannot read yet.
// --candidate holds another file of the same shape as recorded.<name>.jsonl against the same labels, written by an
// offline replay of a candidate rule. The report carries counts, question numbers and the judges' own event labels, no
// titles; a provisional reading (one judge only) is internal and never goes on the public board.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  type FactCount,
  type FactReading,
  latestAnswers,
  OWNER,
  type PartitionReading,
  readFacts,
  readPartition,
  readYesNo,
  sampleMonth,
  type YesNoAnswer,
  type YesNoCase,
  type YesNoReading,
} from "../packages/backend/src/pipeline/accuracy/exam.ts";

/** The line every yes/no measure is held to: the one-sided 95% upper bound of its error (selection handbook section 5). */
export const ERROR_TARGET = 0.02;

const MEASURES = { E1: "E1 预筛误杀", E2: "E2 全部混入", E3: "E3 精选错选", E4: "E4 精选漏选" } as const;
type MeasureKey = keyof typeof MEASURES;

const SampleRow = z.object({
  case: z.string().min(1),
  stratum: z.string().min(1),
  population: z.number().int().positive(),
  system_answer: z.boolean(),
  window_end: z.string().min(1),
});
const JudgementRow = z.object({ case: z.string().min(1), judge: z.string().min(1), answer: z.boolean() });
const SetFile = z.object({ set: z.string().min(1), batch: z.string().min(1), kind: z.string().min(1), title: z.string().min(1) });
type SetFile = z.infer<typeof SetFile>;
const ItemRow = z.object({ item: z.string().min(1) });
const LabelRow = z.object({ item: z.string().min(1), judge: z.string().min(1), event: z.string().min(1) });
const GroupRow = z.object({ item: z.string().min(1), group: z.string().min(1).nullable() });
/** A question may list the options it is asked with; its standard answer is then one of them. */
const FactRow = z.object({ item: z.string().min(1), critical: z.boolean(), options: z.record(z.string().min(1), z.string().min(1)).optional() });
const FactLabelRow = z.object({ item: z.string().min(1), judge: z.string().min(1), answer: z.string().min(1) });
/** What a candidate says to one question: null when it says nothing, OTHER when it says something no option says. */
const ToldRow = z.object({ item: z.string().min(1), answer: z.string().min(1).nullable() });
const OTHER = "other";

/** A JSON Lines file, every line checked; a bad line names its file and number. */
function readLines<T>(file: string, schema: z.ZodType<T>): T[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line, index) => ({ line: line.trim(), at: index + 1 }))
    .filter(({ line }) => line)
    .map(({ line, at }) => {
      try {
        return schema.parse(JSON.parse(line));
      } catch (error) {
        throw new Error(`${file}:${at}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}

const directories = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];

/** The answer files of one unit: `<stem>.<judge>.jsonl`. A row must name the judge its file is named for. */
function judgeFiles<T extends { judge: string }>(dir: string, stem: string, schema: z.ZodType<T>): T[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const judge = name.startsWith(`${stem}.`) && name.endsWith(".jsonl") ? name.slice(stem.length + 1, -".jsonl".length) : "";
      if (!judge || judge.includes(".")) return [];
      const rows = readLines(path.join(dir, name), schema);
      const other = rows.find((row) => row.judge !== judge);
      if (other) throw new Error(`${path.join(dir, name)}: a row is signed ${other.judge}, the file is ${judge}'s`);
      return rows;
    });
}

export interface WeeklyReading {
  month: string;
  weeks: string[];
  measures: Array<{ measure: MeasureKey; reading: YesNoReading }>;
}

/**
 * The weekly samples, one reading per measure and Beijing month. A week belongs to the month its window ends in; a
 * stratum is one week's stratum, so each keeps its own size.
 */
export function readWeekly(evalDir: string): WeeklyReading[] {
  const months = new Map<string, { weeks: Set<string>; cases: Map<MeasureKey, YesNoCase[]>; answers: Map<MeasureKey, YesNoAnswer[]> }>();
  // The Owner judges a monthly batch drawn from several samples (gold/<batch>/<name>.owner.jsonl): each answer
  // counts in the sample that holds its case. A row there signed by anyone else is refused, as in judgeFiles: a
  // copied file whose signature was not changed must not pass as a report without the Owner's answers.
  const owner = directories(path.join(evalDir, "gold")).flatMap((batch) =>
    readdirSync(path.join(evalDir, "gold", batch))
      .filter((name) => name.endsWith(`.${OWNER}.jsonl`))
      .sort()
      .flatMap((name) => {
        const file = path.join(evalDir, "gold", batch, name);
        const rows = readLines(file, JudgementRow);
        const other = rows.find((row) => row.judge !== OWNER);
        if (other) throw new Error(`${file}: a row is signed ${other.judge}, the file is the ${OWNER}'s`);
        return rows;
      }),
  );
  for (const week of directories(path.join(evalDir, "samples"))) {
    for (const measure of Object.keys(MEASURES) as MeasureKey[]) {
      const file = path.join(evalDir, "samples", week, `${measure}.jsonl`);
      if (!existsSync(file)) continue;
      const rows = readLines(file, SampleRow);
      if (!rows.length) continue;
      const month = sampleMonth(rows[0]!.window_end);
      const entry = months.get(month) ?? { weeks: new Set(), cases: new Map(), answers: new Map() };
      months.set(month, entry);
      entry.weeks.add(week);
      entry.cases.set(measure, [
        ...(entry.cases.get(measure) ?? []),
        ...rows.map((row) => ({ case: row.case, stratum: `${week}/${row.stratum}`, population: row.population, system: row.system_answer })),
      ]);
      const sampled = new Set(rows.map((row) => row.case));
      entry.answers.set(measure, [
        ...(entry.answers.get(measure) ?? []),
        ...judgeFiles(path.join(evalDir, "judgements", week), measure, JudgementRow),
        ...owner.filter((row) => sampled.has(row.case)),
      ]);
    }
  }
  return [...months]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, entry]) => ({
      month,
      weeks: [...entry.weeks].sort(),
      measures: [...entry.cases].map(([measure, cases]) => ({ measure, reading: readYesNo(cases, entry.answers.get(measure) ?? [], ERROR_TARGET) })),
    }));
}

export interface PartitionSetReading {
  set: string;
  batch: string;
  title: string;
  /** One reading per grouping held against the labels: each card alone ("card"), what production recorded, then candidates. */
  groupings: Array<{ name: string; reading: PartitionReading }>;
  /** The first judge's label of every event the reading names, by its first item. */
  labels: Record<string, string>;
}

/** A candidate grouping named on the command line: `<set>/<batch>:<name>=<file>`. */
export interface Candidate {
  set: string;
  batch: string;
  name: string;
  file: string;
}

export function parseCandidate(text: string): Candidate {
  const match = /^([\w-]+)\/([\w-]+):([^=]+)=(.+)$/.exec(text);
  if (!match) throw new Error(`--candidate ${text}: expected <set>/<batch>:<name>=<file.jsonl>`);
  return { set: match[1]!, batch: match[2]!, name: match[3]!, file: match[4]! };
}

/** Every set under exams/ with a set.json, which must name the folder it lies in. */
function examSets(evalDir: string): Array<{ dir: string; meta: SetFile }> {
  return directories(path.join(evalDir, "exams")).flatMap((set) =>
    directories(path.join(evalDir, "exams", set)).flatMap((batch) => {
      const dir = path.join(evalDir, "exams", set, batch);
      if (!existsSync(path.join(dir, "set.json"))) return [];
      const meta = SetFile.parse(JSON.parse(readFileSync(path.join(dir, "set.json"), "utf8")));
      if (meta.set !== set || meta.batch !== batch) throw new Error(`${dir}/set.json names ${meta.set}/${meta.batch}`);
      return [{ dir, meta }];
    }),
  );
}

/** The files held against a set's labels: every recorded.<name>.jsonl beside it, then the candidates. */
function heldAgainst(dir: string, candidates: readonly Candidate[]): Array<{ name: string; file: string }> {
  const recorded = readdirSync(dir)
    .sort()
    .flatMap((file) => {
      const name = /^recorded\.([\w@-]+)\.jsonl$/.exec(file)?.[1];
      return name ? [{ name, file: path.join(dir, file) }] : [];
    });
  return [...recorded, ...candidates];
}

/** One grouping file: the group of every item it names; an item it leaves out, or gives null, stands alone. */
function readGrouping(file: string, ids: readonly string[], where: string): Map<string, string | null> {
  const rows = readLines(file, GroupRow);
  const stray = rows.find((row) => !ids.includes(row.item));
  if (stray) throw new Error(`${file}: ${stray.item} is not an item of ${where}`);
  return new Map(rows.map((row) => [row.item, row.group]));
}

/** One partition set; null while nobody has labelled it. */
function readPartitionSet(dir: string, meta: SetFile, candidates: readonly Candidate[]): PartitionSetReading | null {
  const where = `${meta.set}/${meta.batch}`;
  const ids = readLines(path.join(dir, "items.jsonl"), ItemRow).map((row) => row.item);
  const labels = new Map<string, Map<string, string>>();
  for (const [item, byJudge] of latestAnswers(judgeFiles(dir, "labels", LabelRow), (row) => row.item))
    for (const [judge, row] of byJudge) labels.set(judge, (labels.get(judge) ?? new Map<string, string>()).set(item, row.event));
  if (!labels.size) return null;
  const groupings: Array<{ name: string; grouping: Map<string, string | null> }> = [
    { name: "card", grouping: new Map() },
    ...heldAgainst(dir, candidates).map(({ name, file }) => ({ name, grouping: readGrouping(file, ids, where) })),
  ];
  const first = [...labels.keys()].sort()[0]!;
  const readings = groupings.map(({ name, grouping }) => ({ name, reading: readPartition(ids, labels, grouping) }));
  const named = readings.flatMap(({ reading }) => [...reading.split.worst, ...reading.merged.worst].map((entry) => entry.items[0]!));
  return {
    set: meta.set,
    batch: meta.batch,
    title: meta.title,
    groupings: readings,
    labels: Object.fromEntries(named.map((item) => [item, labels.get(first)!.get(item)!])),
  };
}

export interface FactSetReading {
  set: string;
  batch: string;
  title: string;
  items: number;
  critical: number;
  /** One reading per sitting: what production recorded, then candidates. Empty while nobody has sat it. */
  sittings: Array<{ name: string; reading: FactReading }>;
}

/** One set of questions with standard answers; null while nobody has answered it. */
function readFactSet(dir: string, meta: SetFile, candidates: readonly Candidate[]): FactSetReading | null {
  const items = readLines(path.join(dir, "items.jsonl"), FactRow);
  const options = new Map(items.map((row) => [row.item, row.options]));
  const labels = judgeFiles(dir, "labels", FactLabelRow);
  if (!labels.length) return null;
  /** An answer to a question of the set: one of its options where it has any, or what else such an answer may be. */
  const check = (where: string, item: string, answer: string | null, besides: ReadonlyArray<string | null> = []) => {
    if (!options.has(item)) throw new Error(`${where}: ${item} is not a question of ${meta.set}/${meta.batch}`);
    const allowed = options.get(item);
    if (allowed && !besides.includes(answer) && !(answer !== null && answer in allowed)) throw new Error(`${where}: ${item} has no option ${answer}`);
  };
  for (const row of labels) check(path.join(dir, `labels.${row.judge}.jsonl`), row.item, row.answer);
  return {
    set: meta.set,
    batch: meta.batch,
    title: meta.title,
    items: items.length,
    critical: items.filter((row) => row.critical).length,
    sittings: heldAgainst(dir, candidates).map(({ name, file }) => {
      const told = readLines(file, ToldRow);
      for (const row of told) check(file, row.item, row.answer, [null, OTHER]);
      return { name, reading: readFacts(items, labels, new Map(told.map((row) => [row.item, row.answer]))) };
    }),
  };
}

export interface SetReadings {
  partitions: PartitionSetReading[];
  facts: FactSetReading[];
  /** Sets of a kind this command has no reading for yet. */
  unread: Array<{ set: string; batch: string; kind: string }>;
}

/** Every set under exams/ that somebody has labelled, each read the way its kind says. */
export function readSets(evalDir: string, candidates: readonly Candidate[] = []): SetReadings {
  const out: SetReadings = { partitions: [], facts: [], unread: [] };
  const used = new Set<Candidate>();
  for (const { dir, meta } of examSets(evalDir)) {
    const own = candidates.filter((candidate) => candidate.set === meta.set && candidate.batch === meta.batch);
    if (meta.kind === "partition") {
      const reading = readPartitionSet(dir, meta, own);
      if (!reading) continue;
      out.partitions.push(reading);
    } else if (meta.kind === "facts") {
      const reading = readFactSet(dir, meta, own);
      if (!reading) continue;
      out.facts.push(reading);
    } else {
      out.unread.push({ set: meta.set, batch: meta.batch, kind: meta.kind });
      continue;
    }
    for (const candidate of own) used.add(candidate);
  }
  const unused = candidates.find((candidate) => !used.has(candidate));
  if (unused) throw new Error(`--candidate ${unused.set}/${unused.batch}: no such labelled set under exams/`);
  return out;
}

const percent = (rate: number) => `${(rate * 100).toFixed(1)}%`;
const VERDICT = { met: "达标", not_met: "未达标", too_few: "样本不足" } as const;
const GROUPING: Record<string, string> = { card: "每张卡单独一行", story: "系统的事件编号" };

/** The report as Markdown: counts, bounds, question numbers and the judges' own event labels; no titles. */
export function renderReport(weekly: readonly WeeklyReading[], sets: SetReadings, generatedAt: string): string {
  const lines = [
    `# 考试读数（${generatedAt}）`,
    "",
    "`scripts/exam.ts` 只读私有评测仓库得出。“已定”指两方答案一致或 Owner 判过，只有它能下结论；“临时”把只有一方判过的样本按那一方的答案读，不算结论，不贴公开看板。",
  ];
  for (const month of weekly) {
    lines.push(
      "",
      `## 筛选与精选 · ${month.month}（${month.weeks.join("、")}）`,
      "",
      `达标线：每项每月至少 300 条明确样本，误差的 95% 单侧上界不超过 ${percent(ERROR_TARGET)}。`,
      "",
      "| 项 | 样本 | 判定方 | 已定：明确 | 错 | 两可 | 上界 | 结论 | 只有一方判过 | 临时：明确 | 错 | 上界 |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const { measure, reading } of month.measures) {
      const errors = (strata: ReadonlyArray<{ errors: number }>) => strata.reduce((sum, stratum) => sum + stratum.errors, 0);
      const d = reading.decided;
      const p = reading.provisional;
      lines.push(
        `| ${[
          MEASURES[measure],
          reading.cases,
          reading.judges.join("、") || "—",
          ...(d ? [d.clear, errors(d.strata), d.either, percent(d.upper), VERDICT[d.verdict]] : [0, "—", "—", "—", VERDICT.too_few]),
          reading.single,
          ...(p ? [p.clear, errors(p.strata), percent(p.upper)] : ["—", "—", "—"]),
        ].join(" | ")} |`,
      );
    }
  }
  for (const set of sets.partitions) {
    const [first] = set.groupings;
    const reading = first!.reading;
    const events = reading.events === reading.eventsAtLeast ? `${reading.events}` : `${reading.eventsAtLeast}～${reading.events}`;
    lines.push(
      "",
      `## 认事 · ${set.set}/${set.batch}`,
      "",
      `${set.title}。${reading.items} 张卡，实际 ${events} 件事；判定方：${reading.judges.join("、")}${reading.provisional ? "（只有一方，临时读数）" : ""}。`,
      "",
      "| 排法 | 行数 | 拆开：漏并次数 / 该并次数 | 被拆开的事 / 多卡的事 | 并错：错并次数 / 并入次数 | 混了别的事的行 / 多卡的行 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const { name, reading: r } of set.groupings)
      lines.push(
        `| ${GROUPING[name] ?? name} | ${r.rows} | ${r.split.missed} / ${r.split.chances} | ${r.split.events} / ${r.split.multi} | ${r.merged.wrong} / ${r.merged.chances} | ${r.merged.groups} / ${r.merged.multi} |`,
      );
    for (const { name, reading: r } of set.groupings.slice(1)) {
      for (const event of r.split.worst)
        lines.push("", `- ${GROUPING[name] ?? name}：“${set.labels[event.items[0]!]}”${event.items.length} 张卡排成 ${event.rows} 行。`);
      for (const group of r.merged.worst) lines.push("", `- ${GROUPING[name] ?? name}：含“${set.labels[group.items[0]!]}”的一行混了 ${group.events} 件事。`);
    }
  }
  for (const set of sets.facts) {
    const judges = set.sittings[0]?.reading.judges ?? [];
    lines.push(
      "",
      `## 标准答案题 · ${set.set}/${set.batch}`,
      "",
      `${set.title}。${set.items} 道题，其中关键题 ${set.critical} 道${judges.length ? `；判定方：${judges.join("、")}${judges.length === 1 && judges[0] !== OWNER ? "（只有一方，临时读数）" : ""}` : ""}。`,
      "",
    );
    if (!set.sittings.length) {
      lines.push("还没有考过。");
      continue;
    }
    lines.push("| 作答 | 口径 | 关键题：对 | 错 | 没讲到 | 其他题：对 | 错 | 没讲到 | 没判完的题 |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    const cells = (count: Record<"critical" | "other", FactCount>) =>
      [count.critical, count.other].flatMap((group) => [group.right, group.wrong.length, group.untold.length]).join(" | ");
    for (const { name, reading: r } of set.sittings) {
      if (r.decided) lines.push(`| ${name} | 已定 | ${cells(r.decided)} | ${r.open + r.single + r.either} |`);
      if (r.provisional) lines.push(`| ${name} | 临时 | ${cells(r.provisional)} | ${r.open + r.either} |`);
    }
    for (const { name, reading: r } of set.sittings) {
      const count = r.provisional ?? r.decided;
      const wrong = count ? [...count.critical.wrong, ...count.other.wrong] : [];
      const untold = count ? [...count.critical.untold, ...count.other.untold] : [];
      if (wrong.length) lines.push("", `- ${name} 答错：${wrong.join("、")}。`);
      if (untold.length) lines.push("", `- ${name} 没讲到：${untold.join("、")}。`);
    }
  }
  if (sets.unread.length) {
    lines.push("", "## 还读不了的题库", "");
    for (const set of sets.unread) lines.push(`- ${set.set}/${set.batch}：题型 ${set.kind} 的读法还没有。`);
  }
  if (!weekly.length && !sets.partitions.length && !sets.facts.length && !sets.unread.length) lines.push("", "没有读到任何题库。");
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { eval: { type: "string" }, candidate: { type: "string", multiple: true }, json: { type: "boolean", default: false }, out: { type: "string" } },
  });
  if (!values.eval || !existsSync(values.eval)) {
    console.error("usage: node scripts/exam.ts --eval <evaluation repository> [--candidate <set>/<batch>:<name>=<file.jsonl>]... [--json] [--out <file>]");
    process.exit(2);
  }
  const weekly = readWeekly(values.eval);
  const sets = readSets(values.eval, (values.candidate ?? []).map(parseCandidate));
  const generatedAt = new Date().toISOString();
  const text = values.json
    ? `${JSON.stringify({ generated_at: generatedAt, weekly, sets: sets.partitions, facts: sets.facts, unread: sets.unread }, null, 2)}\n`
    : renderReport(weekly, sets, generatedAt);
  if (values.out) writeFileSync(values.out, text, { mode: 0o600 });
  process.stdout.write(text);
}
