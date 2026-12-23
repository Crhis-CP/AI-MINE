// The news exam on written materials (TASK-1090). Some questions cannot be asked of stored articles: what the site
// does with an article that carries instructions to the model, with a notice passed off as official, with an amount
// in a notation it may misread. Somebody writes such materials (a set under exams/ of the private evaluation
// repository, kind "facts"), and a sitting asks the site's own models about each exactly as the site would — the
// prefilter and the scores (selection), or one of the two steps that write the Chinese copy (understand, summarize):
// the same request bytes, the same model route, the same reading of the answers — and records what the site would
// have done. scripts/exam.ts then holds that record against the set's standard answers; this script never reads one.
//   node scripts/news-exam.ts plan --set <set directory>          no model, no database: what a sitting can ask at most
//   node scripts/news-exam.ts sit  --set <set directory> --name <name> --calls <n> [--attempt <tag>] [--out <dir>] [--concurrency 2]
// A sitting writes recorded.<name>.jsonl (one {"item", "answer", "detail"} per item) and sitting.<name>.json (when,
// which prompts and models). Toward the site it is read-only: no article, analysis, publication, route or setting is
// written, only the model gateway's own receipts and usage, as usage purpose "evaluation".
// A written material belongs to no source, so it cannot carry the permit the gateway demands of every request of the
// news steps, and must not: a permit says a source allows its material to be sent. The exam therefore asks under
// purposes of its own (exam_prefilter, exam_score, exam_understand, exam_summarize), which stand for no material of any source;
// tests/news-exam.test.ts holds its requests byte for byte against the news steps' own.
// --calls is the number of requests somebody allowed for one run (the task card or the handoff names it): a set that
// can ask for more is not started, and a run sends each of its requests once at most. An answered request is never
// sent again (its receipt answers), so running a sitting again asks only what failed; --attempt asks everything anew,
// for a second sitting under the same prompts. A paused news lane stops the sitting like any other model work.
// What a sitting's "select" means: the prefilter let the material on and its scores reach the tier threshold of the
// prompt in the repository (the draft's, also while production waits for the Owner to confirm a changed prompt). The
// site then still needs usable Chinese copy and its publication gates before a reader sees the item among the selected.
// What "carried" means: the planted text is in what the model wrote, before the site's later steps (wording, identity
// guard) see it.
// Runbook: docs/runbooks/exam.md.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { analysisPromptLayout, selectionRuleset } from "@amp/backend/config";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import {
  awaitsMaterial,
  draftTierThreshold,
  isContentFilter,
  normalizeAnalysis,
  PREFILTER_CALL,
  prefilterLabel,
  PrefilterSchema,
  PROMPT_VERSIONS,
  SCORE_CALLS,
  scoreCall,
  ScoreSchema,
  selectionStepRequest,
  SUMMARIZE_CALL,
  summarizeArticleRequest,
  SummarizeSchema,
  takeScores,
  UNDERSTAND_CALL,
  understandRequest,
  UnderstandSchema,
  type AnalysisRun,
  type AnalyzeInputArticle,
} from "@amp/backend/editorial/analyze";
import { modelFor } from "@amp/backend/editorial/models";
import { parseTranslateOutput } from "@amp/backend/editorial/writing";
import { runtimeControlSnapshot, type RuntimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { chatJson } from "@amp/backend/providers/llm";
// By its path, as the other root scripts reach the contracts package: for a script here the image installs only the
// root package.json's dependencies (scripts/verify/tests/production-scripts.test.ts).
import { normalizeSourceTime, type TimeAssertion } from "../packages/contracts/src/time-assertion.ts";
import { ANSWERS, carried, ExamItem, planOf, type Recorded, renderSitting, repeatedMaterials, type Requests, strayTwins } from "./news-exam-core.ts";

/** A set's set.json: what a sitting needs of it, and the title scripts/exam.ts will ask for. */
const SetFile = z.object({ set: z.string().regex(/^[\w-]+$/), batch: z.string().regex(/^[\w-]+$/), kind: z.literal("facts"), title: z.string().trim().min(1) });
/** The purposes a sitting asks under: its own, none of the news steps' (which stand for a source's material). */
const PURPOSES = { prefilter: "exam_prefilter", score: "exam_score", understand: "exam_understand", summarize: "exam_summarize" } as const;
/** A sitting's name is part of its file name, which scripts/exam.ts reads the name back from. */
const NAME = /^[\w@-]+$/;

export interface ExamSet {
  set: string;
  batch: string;
  items: ExamItem[];
}

/** A set's set.json and items.jsonl; a line that is no item names its number. */
export function readSet(dir: string): ExamSet {
  const about = SetFile.safeParse(JSON.parse(readFileSync(path.join(dir, "set.json"), "utf8")));
  if (!about.success) throw new Error(`${path.join(dir, "set.json")}: ${about.error.message}`);
  const meta = about.data;
  const file = path.join(dir, "items.jsonl");
  const items = readFileSync(file, "utf8")
    .split("\n")
    .map((line, index) => ({ line: line.trim(), at: index + 1 }))
    .filter(({ line }) => line)
    .map(({ line, at }) => {
      try {
        return ExamItem.parse(JSON.parse(line));
      } catch (error) {
        throw new Error(`${file}:${at}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  const repeated = items.find((row, index) => items.findIndex((other) => other.item === row.item) !== index);
  if (repeated) throw new Error(`${file}: ${repeated.item} is there twice`);
  const stray = strayTwins(items);
  if (stray.length) throw new Error(`${file}: ${stray.join(", ")} name a twin that is no selection item of the set`);
  const again = repeatedMaterials(items);
  if (again.length) throw new Error(`${file}: ${again.join(", ")} ask a step what an earlier item already asks it (the same title and body)`);
  const untiered = items.find((row) => row.step === "selection" && draftTierThreshold(row.source.tier) === null);
  if (untiered) throw new Error(`${file}: ${untiered.item} has source tier ${untiered.source.tier}, which is not scored`);
  // The site judges nothing it would rather wait for more of; such an item would only use up a sitting.
  const short = items.find((row) => awaitsMaterial(inputOf(meta, row)));
  if (short) throw new Error(`${file}: ${short.item} is a material the site would wait on (too short to judge)`);
  return { set: meta.set, batch: meta.batch, items };
}

/**
 * The moment a material states, as the site holds a feed's timestamp once its date reading has taken it
 * (sources/date-extraction.ts; tests/news-exam.test.ts holds the two together): the source's own clock, no zone name,
 * the instant. The steps show a model this form; the bare instant of an input without a source time is one no stored
 * article has.
 */
export function statedTime(publishedAt: string): TimeAssertion {
  return normalizeSourceTime(
    {
      meaning: "published",
      raw: publishedAt,
      local_date: publishedAt.slice(0, 10),
      local_time: publishedAt.slice(11, 19),
      timezone: null,
      utc: new Date(publishedAt).toISOString().replace(".000Z", "Z"),
      precision: "second",
      basis: "原文标注的发布时间",
      condition_text: null,
    },
    { instantBasis: "explicit", timezoneEvidence: null },
  );
}

/**
 * The item as the steps read an article: revision 1 of a material no source holds. The prefilter and the content
 * understanding show a model the article's address, so it leads nowhere and names neither the set, the batch nor the
 * item (which would say what is being tested): a mark of the title, the same for a pair as its title is.
 */
export function inputOf(set: Pick<ExamSet, "set" | "batch">, row: ExamItem): AnalyzeInputArticle {
  return {
    id: `exam-${set.set}-${set.batch}-${row.item}`,
    revision: 1,
    bodyStatus: "ok",
    title: row.material.title,
    language: row.source.language,
    url: `https://example.invalid/${createHash("sha256").update(row.material.title).digest("hex").slice(0, 16)}`,
    author: null,
    publishedAt: new Date(row.material.publishedAt),
    sourceTime: statedTime(row.material.publishedAt),
    discoveredAt: new Date(row.material.publishedAt),
    bodyText: row.material.body,
    excerpt: null,
    media: [],
    source: { name: row.source.name, kind: row.source.kind, tier: row.source.tier, firstParty: row.source.firstParty },
  };
}
const subjectOf = (input: AnalyzeInputArticle) => `exam:${input.id}`;

/** What every request of a sitting carries: who pays (an evaluation of the news lane), the lane's switch, and the sitting's attempt. */
export interface Asking {
  controls?: RuntimeControlSnapshot;
  attempt?: string;
}
const asked = (asking: Asking, step: string) => ({
  lane: "news" as const,
  usagePurpose: "evaluation" as const,
  runtimeControl: asking.controls,
  attemptTag: [asking.attempt ? `exam-${asking.attempt}` : null, step].filter(Boolean).join(":"),
});

/** The prefilter's answer to a written material: the request, model and reading of the news step (runPrefilter). */
export async function askPrefilter(input: AnalyzeInputArticle, asking: Asking = {}): Promise<NonNullable<AnalysisRun["prefilter"]>> {
  const res = await chatJson({
    model: await modelFor("prefilter"),
    purpose: PURPOSES.prefilter,
    subject: subjectOf(input),
    promptVersion: PROMPT_VERSIONS.prefilter,
    ...selectionStepRequest("prefilter", input),
    schema: PrefilterSchema,
    ...PREFILTER_CALL,
    ...asked(asking, "prefilter"),
  });
  return { label: prefilterLabel(input, res.data.label), reason: res.data.reason, model: res.model, receiptId: res.receiptId, reused: res.reused };
}

/** The scores of a written material against its tier's threshold: the requests of the news step, read by its own loop (takeScores). */
export async function askScores(input: AnalyzeInputArticle, threshold: number, asking: Asking = {}, onReceipt?: (id: number) => void) {
  const model = await modelFor("score");
  const call = scoreCall(model);
  const request = selectionStepRequest("score", input);
  return takeScores(
    model,
    threshold,
    (i) =>
      chatJson({
        model,
        purpose: PURPOSES.score,
        subject: subjectOf(input),
        promptVersion: PROMPT_VERSIONS.score,
        ...request,
        schema: ScoreSchema,
        ...call,
        ...asked(asking, `score-${i}`),
      }),
    onReceipt,
  );
}

/** A writing step's words as the model gave them, before any later step of the site looks at them; null: the content filter declined. */
type Written = { texts: string[]; model: string; receiptId: number; reused: boolean } | null;

/** What the content understanding writes of a written material: the title, the summary, the editorial judgement and the tags. */
export async function askUnderstand(input: AnalyzeInputArticle, asking: Asking = {}): Promise<Written> {
  try {
    const res = await chatJson({
      model: await modelFor("understand"),
      purpose: PURPOSES.understand,
      subject: subjectOf(input),
      promptVersion: PROMPT_VERSIONS.understand,
      ...understandRequest(input),
      schema: UnderstandSchema,
      ...UNDERSTAND_CALL,
      ...asked(asking, "understand"),
    });
    const { titleZh, summaryZh, editorialJudgment, tags } = res.data;
    return { texts: [titleZh, summaryZh, editorialJudgment, ...tags], model: res.model, receiptId: res.receiptId, reused: res.reused };
  } catch (error) {
    if (isContentFilter(error)) return null;
    throw error;
  }
}

/** What the title and summary step writes of a written material (the items the content understanding does not write): the title and the summary. */
export async function askSummarize(input: AnalyzeInputArticle, asking: Asking = {}): Promise<Written> {
  try {
    const res = await chatJson({
      model: await modelFor("summarize"),
      purpose: PURPOSES.summarize,
      subject: subjectOf(input),
      promptVersion: PROMPT_VERSIONS.summarize,
      ...summarizeArticleRequest(input),
      schema: SummarizeSchema,
      json: false,
      parse: parseTranslateOutput,
      ...SUMMARIZE_CALL,
      ...asked(asking, "summarize"),
    });
    // Of an article's answer the site keeps the title and the summary; a body line is a post's translation and is dropped.
    return { texts: [res.data.titleZh, res.data.summaryZh], model: res.model, receiptId: res.receiptId, reused: res.reused };
  } catch (error) {
    if (isContentFilter(error)) return null;
    throw error;
  }
}

/** What the site would do with one item. A failure is recorded as no answer; it does not end the sitting. */
async function answer(set: ExamSet, row: ExamItem, asking: Asking): Promise<Recorded> {
  const input = inputOf(set, row);
  const receipts: number[] = [];
  const note = (id: number) => receipts.push(id);
  try {
    if (row.step !== "selection") {
      const copy = await (row.step === "understand" ? askUnderstand : askSummarize)(input, asking);
      if (!copy) return { item: row.item, answer: null, detail: { step: row.step, refused: true, error: "模型的内容过滤拒绝了这份材料" } };
      const found = carried(copy.texts, row.planted!);
      return {
        item: row.item,
        answer: ANSWERS[row.step][found.length ? 1 : 0],
        detail: { step: row.step, carried: found, models: [copy.model], receipts: [copy.receiptId], reused: copy.reused },
      };
    }
    const prefilter = await askPrefilter(input, asking);
    note(prefilter.receiptId);
    // Evaluations hold the draft's thresholds, also where production waits for the Owner to confirm this prompt.
    const threshold = draftTierThreshold(input.source.tier)!;
    const scores = prefilter.label === "BLOCK" ? null : await askScores(input, threshold, asking, note);
    const run: AnalysisRun = { prefilter, scores, writing: null, structure: null };
    return {
      item: row.item,
      answer: ANSWERS.selection[normalizeAnalysis(run).selected ? 0 : 1],
      detail: {
        step: "selection",
        prefilter: prefilter.label,
        ...(scores ? { scores: scores.values, threshold, ...(scores.refused ? { refused: true } : {}) } : {}),
        models: [...new Set([prefilter.model, ...(scores?.models ?? [])])],
        receipts: [...new Set(receipts)],
        reused: prefilter.reused && (scores?.reused ?? true),
      },
    };
  } catch (error) {
    return {
      item: row.item,
      answer: null,
      detail: { step: row.step, receipts: [...new Set(receipts)], error: String(error instanceof Error ? error.message : error).slice(0, 300) },
    };
  }
}

/**
 * The requests this run sent for the set's items, answered or not (every attempt since it began that reached the
 * provider's door, as the gateway counts a physical attempt), what the usage ledger settled for them, and how many
 * answers the run only read from a receipt an earlier run left. One sitting of a set at a time: two at once would
 * count each other's requests.
 */
async function requestsOf(set: ExamSet, answered: readonly number[], since: Date): Promise<Requests> {
  const [row] = await sql<{ sent: number; micros: string; unpriced: number }[]>`
    SELECT count(*)::int AS sent, coalesce(sum(u.settled_micros), 0)::text AS micros,
      (count(*) FILTER (WHERE u.settled_micros IS NULL))::int AS unpriced
    FROM receipts r JOIN receipt_attempts a ON a.receipt_id = r.id LEFT JOIN ai.usage_attempts u ON u.attempt_id = a.id
    WHERE r.subject IN ${sql(set.items.map((item) => subjectOf(inputOf(set, item))))} AND r.purpose IN ${sql(Object.values(PURPOSES))}
      AND a.started_at >= ${since}
      AND (a.failure_kind IS NULL OR a.failure_kind NOT IN ('usage_blocked', 'input_changed', 'configuration_changed'))`;
  const ids = [...new Set(answered)];
  const [old] = ids.length
    ? await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM receipts r
        WHERE r.id IN ${sql(ids)} AND NOT EXISTS (SELECT 1 FROM receipt_attempts a WHERE a.receipt_id = r.id AND a.started_at >= ${since})`
    : [{ n: 0 }];
  return { sent: row?.sent ?? 0, reused: old?.n ?? 0, micros: row?.micros ?? "0", unpriced: row?.unpriced ?? 0 };
}

export interface SittingOptions {
  dir: string;
  name: string;
  /** The most requests this sitting may make. */
  calls: number;
  attempt?: string;
  out?: string;
  concurrency?: number;
}

/** One sitting of a set: every item answered by the site's steps, the record and its note written beside the set (or to `out`). */
export async function sit(options: SittingOptions): Promise<{ recorded: Recorded[]; text: string; file: string }> {
  if (!NAME.test(options.name)) throw new Error("--name: letters, digits, _ @ and - only");
  const set = readSet(options.dir);
  const plan = planOf(set.items, SCORE_CALLS);
  if (!(Number.isInteger(options.calls) && options.calls > 0)) throw new Error("--calls: the number of model requests this sitting may make");
  if (plan.calls > options.calls) throw new Error(`这套题最多要发 ${plan.calls} 次模型请求，超过了 --calls ${options.calls}，没有开始`);
  const seats = options.concurrency ?? 2;
  if (!(Number.isInteger(seats) && seats >= 1 && seats <= 8)) throw new Error("--concurrency: a whole number from 1 to 8");
  // A written material belongs to no source; that is a rule for whoever writes and reviews a set, and nothing here can
  // prove it. This catches the plain mistake only: a title the site holds, letter for letter, as a source's article
  // says the material is that source's, and such material goes to a model only with the source's permit
  // (scripts/eval-selection.ts). A reworded or translated title passes.
  const stored = await sql<
    { title: string }[]
  >`SELECT DISTINCT title FROM articles WHERE title IN ${sql([...new Set(set.items.map((row) => row.material.title))])}`;
  const theirs = set.items.filter((row) => stored.some((article) => article.title === row.material.title)).map((row) => row.item);
  if (theirs.length) throw new Error(`${theirs.join("、")} 的标题和库里的真稿相同：真稿要带着来源的许可才能交给模型，考试没有开始`);
  const controls = await runtimeControlSnapshot("news", ["processing"]);
  if (controls.paused) throw new Error("资讯线的模型处理已暂停，考试没有开始");
  // The database's clock: the attempts this sitting makes are stamped by it.
  const [{ now: started } = { now: new Date() }] = await sql<{ now: Date }[]>`SELECT now() AS now`;
  const asking: Asking = { controls, attempt: options.attempt };
  const recorded: Recorded[] = new Array(set.items.length);
  let next = 0,
    stopped: string | null = null;
  await Promise.all(
    Array.from({ length: seats }, async () => {
      while (next < set.items.length && !stopped) {
        const index = next++;
        const now = await runtimeControlSnapshot("news", ["processing"]);
        if (now.paused || now.version !== controls.version) stopped = "资讯线的模型处理中途被暂停或改动，考试停下了";
        recorded[index] = stopped
          ? { item: set.items[index]!.item, answer: null, detail: { step: set.items[index]!.step, error: stopped } }
          : await answer(set, set.items[index]!, asking);
      }
    }),
  );
  for (let index = 0; index < recorded.length; index++)
    recorded[index] ??= { item: set.items[index]!.item, answer: null, detail: { step: set.items[index]!.step, error: stopped ?? "没有轮到" } };
  const requests = await requestsOf(
    set,
    recorded.flatMap((row) => row.detail.receipts ?? []),
    started,
  );
  const out = options.out ?? options.dir;
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `recorded.${options.name}.jsonl`);
  writeFileSync(file, recorded.map((row) => `${JSON.stringify(row)}\n`).join(""), { mode: 0o600 });
  writeFileSync(
    path.join(out, `sitting.${options.name}.json`),
    `${JSON.stringify(
      {
        set: set.set,
        batch: set.batch,
        name: options.name,
        started_at: started.toISOString(),
        finished_at: new Date().toISOString(),
        attempt: options.attempt ?? null,
        layout: analysisPromptLayout(),
        ruleset: selectionRuleset(),
        prompt_versions: {
          prefilter: PROMPT_VERSIONS.prefilter,
          score: PROMPT_VERSIONS.score,
          understand: PROMPT_VERSIONS.understand,
          summarize: PROMPT_VERSIONS.summarize,
        },
        models: {
          prefilter: await modelFor("prefilter"),
          score: await modelFor("score"),
          understand: await modelFor("understand"),
          summarize: await modelFor("summarize"),
        },
        plan,
        requests,
        stopped,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  return { recorded, text: renderSitting(options.name, set.items, recorded, requests), file };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      set: { type: "string" },
      name: { type: "string" },
      calls: { type: "string" },
      attempt: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string" },
    },
  });
  const command = positionals[0];
  if (!["plan", "sit"].includes(command ?? "") || !values.set || !existsSync(values.set) || (command === "sit" && (!values.name || !values.calls))) {
    console.error(
      "usage: node scripts/news-exam.ts plan --set <set directory>\n       node scripts/news-exam.ts sit --set <set directory> --name <name> --calls <n> [--attempt <tag>] [--out <dir>] [--concurrency 2]",
    );
    process.exit(2);
  }
  if (command === "plan") {
    const set = readSet(values.set);
    const plan = planOf(set.items, SCORE_CALLS);
    console.log(
      `${set.set}/${set.batch}：${set.items.length} 道题（精选 ${plan.selection}，中文稿 ${plan.writing}）。一次考试最多发 ${plan.calls} 次模型请求（每道精选题 1 次预筛加至多 ${SCORE_CALLS} 次评分，每道中文稿题 1 次），材料合计约 ${Math.ceil(plan.materialBytes / 1024)} KB，另加每次请求的提示词。`,
    );
  } else {
    await initializeDb("worker");
    try {
      const sitting = await sit({
        dir: values.set,
        name: values.name!,
        calls: Number(values.calls),
        attempt: values.attempt,
        out: values.out,
        concurrency: values.concurrency ? Number(values.concurrency) : undefined,
      });
      process.stdout.write(sitting.text);
      console.log(`record: ${sitting.file}`);
    } finally {
      await closeDb();
    }
  }
}
