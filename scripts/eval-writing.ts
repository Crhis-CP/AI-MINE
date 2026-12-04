// 精选 writing comparison (TASK-0766): the content understanding (Chinese title, summary and reason of selected
// items) written again by other models for the same material, for a blind read. Read-only toward the site: no analysis,
// publication, route or setting is written. Calls go through the receipts as usage purpose "evaluation".
//   node scripts/eval-writing.ts draw [--n 20] [--days 14] [--seed 20261204] [--out <dir>/samples.json]
//   node scripts/eval-writing.ts run --model <key> --yuan-cap <yuan> [--price miss,hit,out] [--sample f] [--limit n] [--concurrency 1]
//   node scripts/eval-writing.ts sheet --results <dir> [--seed 20261204]
// The yuan cap counts every model's earlier results in the sample's folder, so one cap covers the whole comparison.
// Calls are refused in the provider's peak hours (providers/peak-hours.ts), where every price doubles.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "@amp/backend/config";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { evaluationInputFingerprint, loadAnalyzeInput, prepareEvaluationInput, runUnderstand } from "@amp/backend/editorial/analyze";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { MODELS, offPeakWait } from "@amp/backend/providers/llm";
import { wordingProblems } from "../packages/backend/src/editorial/wording.ts";
import { addUsage, draw, emptyUsage, usageOf, type Usage } from "./eval-model-steps-core.ts";
import {
  FIRST_CALL,
  OFF_PEAK_PRICES,
  parsePrice,
  renderWritingSummary,
  usageYuan,
  writingSheet,
  writingSummary,
  YuanBudget,
  type WritingCase,
  type WritingResult,
  type WritingResultFile,
} from "./eval-writing-core.ts";

const DIR = path.join(REPO_ROOT, "docs/acceptance/writing-bakeoff-20261204");
const [command] = process.argv.slice(2);
const { values } = parseArgs({
  args: process.argv.slice(3),
  options: {
    n: { type: "string", default: "20" },
    days: { type: "string", default: "14" },
    seed: { type: "string", default: "20261204" },
    out: { type: "string" },
    model: { type: "string" },
    "yuan-cap": { type: "string" },
    price: { type: "string" },
    sample: { type: "string" },
    limit: { type: "string" },
    concurrency: { type: "string", default: "1" },
    results: { type: "string" },
  },
});
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
/** Never overwrite an earlier sample, result or sheet; the folder is created when missing. */
function reserve(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  closeSync(openSync(file, "wx", 0o600));
}
function save(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
const resultFiles = (dir: string): WritingResultFile[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => json(path.join(dir, f)))
        .filter((r) => r?.format === "writing-bakeoff-result-v1")
    : [];

// ---- draw ----------------------------------------------------------------------------------------------------------

async function drawSamples() {
  const n = Number(values.n),
    days = Number(values.days);
  if (!Number.isInteger(n) || n < 1 || n > 100 || !Number.isInteger(days) || days < 1) throw new Error("--n is 1 to 100 and --days a positive integer");
  const out = values.out ?? path.join(DIR, "samples.json");
  reserve(out);
  // Selected items whose current revision the content understanding wrote; posts keep their own prompts and are left out.
  const rows = await sql<{ id: string; revision: number; language: string | null; title_zh: string; summary_zh: string; reason_zh: string | null }[]>`
    SELECT a.id, a.revision, a.language, x.title_zh, x.summary_zh, x.reason_zh
    FROM articles a
    JOIN LATERAL (SELECT * FROM analyses y WHERE y.article_id = a.id AND y.input_revision = a.revision ORDER BY y.id DESC LIMIT 1) x ON true
    WHERE a.discovered_at >= now() - make_interval(days => ${days}) AND a.x_post IS NULL
      AND x.selected AND x.output->>'writer' = 'understand' AND coalesce(x.title_zh, '') <> '' AND coalesce(x.summary_zh, '') <> ''
    ORDER BY a.id LIMIT 5000`;
  const lang = (l: string | null) => ((l ?? "unknown").split("-")[0] === "zh" ? "zh" : "foreign");
  // Chinese and foreign material take turns, so the sample is not all one kind of writing.
  const picked = draw(rows, rows.length, { seed: values.seed!, key: (r) => r.id, groupOf: (r) => lang(r.language) });
  const cases: WritingCase[] = [];
  for (const r of picked) {
    if (cases.length >= n) break;
    const input = await loadAnalyzeInput(r.id);
    if (!input || input.revision !== r.revision || input.xPost) continue;
    cases.push({
      articleId: r.id,
      revision: r.revision,
      fingerprint: evaluationInputFingerprint(input),
      title: input.title,
      url: input.url,
      sourceName: input.source.name,
      language: r.language,
      stored: { titleZh: r.title_zh, summaryZh: r.summary_zh, reasonZh: r.reason_zh },
    });
  }
  save(out, { format: "writing-bakeoff-samples-v1", seed: values.seed, drawnAt: new Date().toISOString(), cases });
  const counts: Record<string, number> = {};
  for (const c of cases) counts[lang(c.language)] = (counts[lang(c.language)] ?? 0) + 1;
  console.log(JSON.stringify({ out, cases: cases.length, ...counts, candidates: rows.length }));
}

// ---- run -----------------------------------------------------------------------------------------------------------

class Skip extends Error {}
const REFUSED = /\b(401|402|403|429)\b|quota|insufficient|balance|arrearage|throttl|rate.?limit/i;
const attemptMark = async () => Number((await sql<{ id: string }[]>`SELECT coalesce(max(id), 0)::text AS id FROM receipt_attempts`)[0]!.id);
/** What the provider billed for these receipts after the mark: reused receipts cost nothing and count nothing. */
async function usageSince(receiptIds: number[], mark: number): Promise<Usage> {
  if (!receiptIds.length) return emptyUsage();
  const rows = await sql<{ usage: Record<string, unknown> | null; latency_ms: number | null; model: string | null }[]>`
    SELECT ra.usage, ra.latency_ms, r.response->>'model' AS model FROM receipt_attempts ra JOIN receipts r ON r.id = ra.receipt_id
    WHERE ra.receipt_id IN ${sql([...new Set(receiptIds)])} AND ra.id > ${mark}`;
  return rows.reduce((total, r) => addUsage(total, usageOf(r.usage, r.latency_ms ?? 0, r.model)), emptyUsage());
}

async function runModel() {
  const model = values.model,
    cap = Number(values["yuan-cap"]);
  if (!model || !values["yuan-cap"]) throw new Error("usage: run --model <key> --yuan-cap <yuan> [--price miss,hit,out]");
  if (!MODELS[model] && !model.startsWith("registered:")) throw new Error(`Unknown model ${model}`);
  const price = values.price ? parsePrice(values.price) : OFF_PEAK_PRICES[model];
  if (!price) throw new Error(`no price for ${model}: pass --price miss,hit,out (CNY per million tokens, off-peak)`);
  const samplePath = values.sample ?? path.join(DIR, "samples.json");
  const sample = json(samplePath) as { format: string; cases: WritingCase[] };
  if (sample.format !== "writing-bakeoff-samples-v1") throw new Error("--sample is not a draw output");
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  const concurrency = Number(values.concurrency);
  if (!(limit > 0) || ![1, 2, 3, 4].includes(concurrency)) throw new Error("--limit must be positive and --concurrency 1 to 4");
  const dir = path.dirname(samplePath);
  const done = new Set(
    resultFiles(dir)
      .filter((f) => f.model === model)
      .flatMap((f) => f.cases.filter((c) => c.copy).map((c) => `${c.articleId}@${c.revision}`)),
  );
  const priorYuan = resultFiles(dir).reduce((s, f) => s + f.cases.reduce((t, c) => t + c.yuan, 0), 0);
  const budget = new YuanBudget(cap, priorYuan, usageYuan(FIRST_CALL, price));
  const controls = await runtimeControlSnapshot("news", ["processing"]);
  if (controls.paused) throw new Error("处理已暂停，评测没有开始");
  const out = path.join(dir, `writing-${model.replace(/[^\w.-]+/g, "_")}-${Date.now()}.json`);
  reserve(out);
  const file: WritingResultFile = {
    format: "writing-bakeoff-result-v1",
    model,
    price,
    stopReason: null,
    yuanCap: cap,
    priorYuan,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    cases: [],
  };
  const stop = (reason: string) => (file.stopReason ??= reason);
  const errors = new Set<string>();
  // An article this model already wrote in an earlier run of the folder is not paid for again.
  const queue = sample.cases.filter((c) => !done.has(`${c.articleId}@${c.revision}`)).slice(0, limit);
  const worker = async () => {
    for (let c = queue.shift(); c && !file.stopReason; c = queue.shift()) {
      const now = await runtimeControlSnapshot("news", ["processing"]);
      if (now.paused || now.version !== controls.version) {
        stop("processing_control_changed");
        break;
      }
      if (offPeakWait()) {
        stop("peak_hours");
        break;
      }
      const size = budget.reserve();
      if (size === null) {
        stop("yuan_cap");
        break;
      }
      const result: WritingResult = { ...c, copy: null, wordingProblems: 0, error: null, receiptIds: [], usage: emptyUsage(), yuan: 0 };
      const mark = await attemptMark();
      try {
        const current = await loadAnalyzeInput(c.articleId);
        if (!current || current.revision !== c.revision) throw new Skip("材料已有新修订");
        let prepared: Awaited<ReturnType<typeof prepareEvaluationInput>>;
        try {
          prepared = await prepareEvaluationInput(current, c.fingerprint);
        } catch (error) {
          throw new Skip(String(error).slice(0, 200));
        }
        // The writer alone: production's wording mend is one more flash call, and the problems it would mend are counted instead.
        const w = await runUnderstand(prepared.input, {
          fallbackInput: prepared.fallbackInput,
          usagePurpose: "evaluation",
          runtimeControl: controls,
          understandModel: model,
        });
        if (!w) throw new Error("content_filter: 模型拒绝写这篇");
        result.receiptIds = w.receiptIds;
        result.copy = { titleZh: w.titleZh, summaryZh: w.summaryZh, reasonZh: w.reasonZh };
        result.wordingProblems = wordingProblems(result.copy).length;
        if (!w.titleZh || !w.summaryZh) result.error = "身份核对清空了标题或导读";
      } catch (error) {
        const receiptId = (error as { receiptId?: unknown } | null)?.receiptId;
        if (typeof receiptId === "number") result.receiptIds = [receiptId];
        const message = String(error instanceof Error ? error.message : error).slice(0, 300);
        result.error = error instanceof Skip ? `skipped: ${message}` : message;
        if (!(error instanceof Skip)) {
          // A refused account or rate limit stops this model; the same error twice stops the run.
          if (REFUSED.test(message)) stop("provider_refused");
          else if (errors.has(message)) stop("repeated_error");
          errors.add(message);
        }
      } finally {
        result.usage = await usageSince(result.receiptIds, mark);
        result.yuan = usageYuan(result.usage, price);
        budget.settle(size, result.yuan);
      }
      file.cases.push(result);
      save(out, file);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  file.finishedAt = new Date().toISOString();
  save(out, file);
  const [row] = writingSummary([file]);
  console.log(JSON.stringify({ ...row, stopReason: file.stopReason }));
  console.log(`result: ${out}\n这次 ${row!.yuan} 元；整个比较累计 ${Math.round(budget.spent * 10000) / 10000}/${cap} 元`);
}

// ---- sheet ---------------------------------------------------------------------------------------------------------

function sheet() {
  const dir = values.results;
  if (!dir) throw new Error("usage: sheet --results <dir>");
  const files = resultFiles(dir);
  const { markdown, key, missing } = writingSheet(files, values.seed!);
  const outputs = ["sheet.md", "sheet-key.json", "summary.md"].map((f) => path.join(dir, f));
  for (const f of outputs) reserve(f);
  writeFileSync(outputs[0]!, markdown);
  save(outputs[1]!, key);
  writeFileSync(outputs[2]!, renderWritingSummary(writingSummary(files)));
  console.log(
    `sheet: ${outputs[0]} (${key.length} articles, ${missing} left out because a model did not write them); key: ${outputs[1]}; numbers: ${outputs[2]}`,
  );
}

if (!["draw", "run", "sheet"].includes(command ?? "")) throw new Error("usage: node scripts/eval-writing.ts draw|run|sheet …");
if (command === "sheet") sheet();
else {
  await initializeDb("worker");
  try {
    if (command === "draw") await drawSamples();
    else await runModel();
  } finally {
    await closeDb();
  }
}
