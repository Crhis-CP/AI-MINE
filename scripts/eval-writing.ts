// 精选 writing comparison (TASK-0766): the content understanding (Chinese title, summary and reason of selected
// items) written again by other models for the same material, for a blind read. Read-only toward the site: no analysis,
// publication, route or setting is written. Calls go through the receipts as usage purpose "evaluation".
//   node scripts/eval-writing.ts draw [--n 20] [--days 14] [--seed 20261204] [--out <dir>/samples.json]
//   node scripts/eval-writing.ts run --model <key> --yuan-cap <yuan> [--price miss,hit,out] [--sample f] [--limit n]
//   node scripts/eval-writing.ts sheet --results <dir> [--seed 20261204]
// The yuan cap is hard and covers the whole comparison: every request is tagged with the comparison's id and its price, and before
// each one the spend is read back from the receipts (every model, process and earlier run; an attempt without a whole
// usage counts at the most its request could cost, from the bounds the gateway recorded when sending it) and the
// request goes only if that spend plus its own most at the peak price still fits. One process at a time runs a
// comparison (a database lock); one request at a time; an evaluation never uses a backup model; drawn items carry no
// image, so one item is one request. No request goes in the provider's peak hours (every price doubles) or the quarter
// hour before; an attempt that touched them anyway counts at the peak price.
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT } from "@amp/backend/config";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { evaluationInputFingerprint, loadAnalyzeInput, prepareEvaluationInput, runUnderstand, UNDERSTAND_MAX_TOKENS } from "@amp/backend/editorial/analyze";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { isProviderPeak, MODELS, outputAllowance } from "@amp/backend/providers/llm";
import { SHARED_ANALYSIS_SYSTEM, sharedMaterial } from "../packages/backend/src/editorial/analysis-layout.ts";
import { firstInputImage, type AnalyzeInputArticle } from "../packages/backend/src/editorial/input.ts";
import { wordingProblems } from "../packages/backend/src/editorial/wording.ts";
import { UNDERSTAND_SYSTEM, understandUser } from "../packages/backend/src/editorial/writing.ts";
import { createHash } from "node:crypto";
import { addUsage, draw, emptyUsage, usageOf, type Usage } from "./eval-model-steps-core.ts";
import {
  callBound,
  lastLedger,
  ledgerGap,
  keyTag,
  ledgerYuan,
  OFF_PEAK_PRICES,
  PEAK_FACTOR,
  pricedTag,
  parsePrice,
  parseYuanCap,
  renderWritingSummary,
  requestBytesOf,
  touchesPeak,
  writingSheet,
  writtenCopy,
  writingSummary,
  type LedgerAttempt,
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
    results: { type: "string" },
  },
});
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
/** Refuse to start over an earlier sample, result or sheet; the folder is created when missing. */
function mustBeNew(file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) throw new Error(`${file} 已存在，不覆盖`);
}
/** Create a file whole or not at all, never over an existing one (a hard link fails when the name is taken). */
function create(file: string, text: string) {
  mustBeNew(file);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  try {
    linkSync(tmp, file);
  } finally {
    unlinkSync(tmp);
  }
}
/** Replace a file this run created, whole. */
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
  mustBeNew(out);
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
    // An image could be refused and the request sent again without it: one item is one request only without one.
    if (!input || input.revision !== r.revision || input.xPost || firstInputImage(input)) continue;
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
  const drawnAt = new Date().toISOString();
  // The comparison's id tags every request it makes, so its spend can be read back from the receipts.
  const comparison = createHash("sha256").update(`${values.seed}:${drawnAt}:${out}`).digest("hex").slice(0, 16);
  create(out, JSON.stringify({ format: "writing-bakeoff-samples-v1", comparison, seed: values.seed, drawnAt, cases }, null, 2));
  const counts: Record<string, number> = {};
  for (const c of cases) counts[lang(c.language)] = (counts[lang(c.language)] ?? 0) + 1;
  console.log(JSON.stringify({ out, cases: cases.length, ...counts, candidates: rows.length }));
}

// ---- run -----------------------------------------------------------------------------------------------------------

class Skip extends Error {}
const REFUSED = /\b(401|402|403|429)\b|quota|insufficient|balance|arrearage|throttl|rate.?limit/i;
const attemptMark = async () => Number((await sql<{ id: string }[]>`SELECT coalesce(max(id), 0)::text AS id FROM receipt_attempts`)[0]!.id);
/** What the provider billed for these receipts after the mark (for the report); reused receipts cost nothing. */
async function usageSince(receiptIds: number[], mark: number): Promise<Usage> {
  if (!receiptIds.length) return emptyUsage();
  const rows = await sql<{ usage: Record<string, unknown> | null; latency_ms: number | null; model: string | null }[]>`
    SELECT ra.usage, ra.latency_ms, r.response->>'model' AS model FROM receipt_attempts ra JOIN receipts r ON r.id = ra.receipt_id
    WHERE ra.receipt_id IN ${sql([...new Set(receiptIds)])} AND ra.id > ${mark}`;
  return rows.reduce((total, r) => addUsage(total, usageOf(r.usage, r.latency_ms ?? 0, r.model)), emptyUsage());
}
/**
 * Every attempt of every request this comparison tagged (receipts' logical keys end with its priced tag), each with the
 * price its key carries and the bounds the gateway recorded in the transaction that started it (the request body's
 * bytes and max_tokens). Neither depends on any file, so copying the sample elsewhere changes nothing.
 */
async function ledger(comparison: string): Promise<LedgerAttempt[]> {
  const rows = await sql<(Omit<LedgerAttempt, "price"> & { logical_key: string })[]>`
    SELECT r.logical_key, a.model, a.status, a.usage, u.quote->'bounds' AS bounds, a.started_at, a.finished_at
    FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id LEFT JOIN ai.usage_attempts u ON u.attempt_id = a.id
    WHERE r.purpose = 'understand_article' AND r.logical_key LIKE ${`%:eval-writing-${comparison}-%:understand`}`;
  return rows.map(({ logical_key, ...a }) => ({ ...a, tagged: keyTag(logical_key, comparison) }));
}
/** An upper bound of the request's bytes in either prompt layout: the system prompt, the material and the step text. */
const requestBytes = (a: AnalyzeInputArticle) => requestBytesOf([SHARED_ANALYSIS_SYSTEM, sharedMaterial(a).text, UNDERSTAND_SYSTEM, understandUser(a)]);

const PEAK_MARGIN_MS = 15 * 60_000;
/**
 * The clock peak hours are judged by: the wall clock, never the production deferral switch (OFF_PEAK_DEFERRAL, which
 * tests turn off). A test on an isolated database may shift it (EVAL_WRITING_CLOCK_SHIFT_MS) to run at a chosen hour;
 * a shift cannot lift the cap, since each request is reserved at the peak price and settled at it when it touched peak.
 */
function evaluationClock() {
  const raw = process.env.EVAL_WRITING_CLOCK_SHIFT_MS;
  let shift = 0;
  if (raw !== undefined) {
    if (!/_(test|ci)$/.test(new URL(process.env.DATABASE_URL ?? "postgres://unset/unset").pathname))
      throw new Error("EVAL_WRITING_CLOCK_SHIFT_MS is for tests on an isolated database");
    shift = Number(raw);
    if (!Number.isSafeInteger(shift)) throw new Error("EVAL_WRITING_CLOCK_SHIFT_MS is a whole number of milliseconds");
  }
  return { now: () => new Date(), isPeak: (at: Date) => isProviderPeak(new Date(at.getTime() + shift)) };
}

async function runModel() {
  const model = values.model;
  if (!model || !values["yuan-cap"]) throw new Error("usage: run --model <key> --yuan-cap <yuan> [--price miss,hit,out]");
  const cap = parseYuanCap(values["yuan-cap"]);
  const spec = MODELS[model];
  if (!spec) throw new Error(`Unknown model ${model}`);
  const offered = values.price ? parsePrice(values.price) : OFF_PEAK_PRICES[spec.model];
  if (!offered) throw new Error(`no price for ${spec.model}: pass --price miss,hit,out (CNY per million tokens, off-peak)`);
  const samplePath = values.sample ?? path.join(DIR, "samples.json");
  const sample = json(samplePath) as { format: string; comparison?: string; cases: WritingCase[] };
  if (sample.format !== "writing-bakeoff-samples-v1" || !/^[0-9a-f]{16}$/.test(sample.comparison ?? "")) throw new Error("--sample is not a draw output");
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (!(limit > 0)) throw new Error("--limit must be positive");
  const comparison = sample.comparison!;
  const price = offered,
    tag = pricedTag(comparison, model, price);
  const lock = await sql.reserve();
  try {
    const [held] = await lock<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${`eval-writing-${comparison}`})) AS ok`;
    if (!held!.ok) throw new Error("另一个进程正在跑这个比较，等它结束");
    const dir = path.dirname(samplePath);
    // One price per model and comparison: the first request fixes it in its receipt, and a run at another is refused.
    // Requests of an earlier version of this tool carried no price in their keys: their cost cannot be read here.
    const [legacy] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM receipts
      WHERE purpose = 'understand_article' AND logical_key LIKE ${`%:eval-writing-${comparison}:understand`}`;
    if (legacy!.n) throw new Error(`这个比较有 ${legacy!.n} 个旧版请求的回执，键里没有价格，不能核账：请重新抽样开一个新比较`);
    const other = (await ledger(comparison)).find((a) => {
      const p = a.tagged?.price;
      return a.model === spec.model && (!p || p.miss !== price.miss || p.hit !== price.hit || p.out !== price.out);
    });
    if (other) {
      const p = other.tagged?.price;
      throw new Error(`这个比较的回执已按 ${p ? `${p.miss},${p.hit},${p.out}` : "另一价格"} 给 ${spec.model} 计费；一个比较只用一套价格，要换价请重新抽样`);
    }
    const outputTokens = outputAllowance(spec.key, UNDERSTAND_MAX_TOKENS);
    const done = new Set(
      resultFiles(dir)
        .filter((f) => f.model === model)
        .flatMap((f) => f.cases.filter((c) => writtenCopy(c.copy)).map((c) => `${c.articleId}@${c.revision}`)),
    );
    const clock = evaluationClock();
    const spent = async () => ledgerYuan(await ledger(comparison), clock.isPeak);
    const controls = await runtimeControlSnapshot("news", ["processing"]);
    if (controls.paused) throw new Error("处理已暂停，评测没有开始");
    const out = path.join(dir, `writing-${model.replace(/[^\w.-]+/g, "_")}-${Date.now()}.json`);
    const file: WritingResultFile = {
      format: "writing-bakeoff-result-v1",
      model,
      price,
      stopReason: null,
      yuanCap: cap,
      spentBefore: (await spent()).total,
      spentAfter: null,
      settledAfter: null,
      unsettledAfter: null,
      byModelAfter: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      cases: [],
    };
    // Whole from the start: a run stopped before its first article leaves a result file the next run can read.
    create(out, JSON.stringify(file, null, 2));
    const stop = (reason: string) => (file.stopReason ??= reason);
    const errors = new Set<string>();
    // An article this model already wrote in an earlier run of the folder is not asked again.
    for (const c of sample.cases.filter((c) => !done.has(`${c.articleId}@${c.revision}`)).slice(0, limit)) {
      const now = await runtimeControlSnapshot("news", ["processing"]);
      if (now.paused || now.version !== controls.version) stop("processing_control_changed");
      if (file.stopReason) break;
      const result: WritingResult = { ...c, copy: null, wordingProblems: 0, error: null, receiptIds: [], usage: emptyUsage(), yuan: 0 };
      const mark = await attemptMark();
      let sent = false,
        spentBefore = 0;
      try {
        const current = await loadAnalyzeInput(c.articleId);
        if (!current || current.revision !== c.revision) throw new Skip("材料已有新修订");
        if (firstInputImage(current)) throw new Skip("材料带图片");
        let prepared: Awaited<ReturnType<typeof prepareEvaluationInput>>;
        try {
          prepared = await prepareEvaluationInput(current, c.fingerprint);
        } catch (error) {
          throw new Skip(String(error).slice(0, 200));
        }
        // Reserved at the peak price, whatever the hour (the request may reach the provider later than planned), with
        // the output allowance the gateway asks for (a -think model's includes room for reasoning).
        spentBefore = (await spent()).total;
        if (spentBefore + PEAK_FACTOR * callBound(requestBytes(prepared.input), outputTokens, price) > cap) {
          stop("yuan_cap");
          break;
        }
        // Judged last, by the clock and not the production deferral switch: no request goes in peak hours or in the
        // quarter hour before them.
        const at = clock.now();
        if (touchesPeak(at, new Date(at.getTime() + PEAK_MARGIN_MS), clock.isPeak)) {
          stop("peak_hours");
          break;
        }
        sent = true;
        // The writer alone: production's wording mend is one more flash call, and the problems it would mend are
        // counted instead. An evaluation never goes to a backup model (providers/model-fallback.ts); the permit only
        // proves the current material may be sent.
        const w = await runUnderstand(prepared.input, {
          fallbackInput: prepared.fallbackInput,
          usagePurpose: "evaluation",
          runtimeControl: controls,
          understandModel: model,
          attemptTag: tag,
        });
        if (!w) throw new Error("content_filter: 模型拒绝写这篇");
        result.receiptIds = w.receiptIds;
        const copy = { titleZh: w.titleZh, summaryZh: w.summaryZh, reasonZh: w.reasonZh };
        // A copy the identity guard emptied is kept for the record but is not a written copy (writtenCopy).
        result.copy = copy;
        result.wordingProblems = wordingProblems(copy).length;
        if (!writtenCopy(copy)) result.error = "身份核对清空了标题或导读";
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
      }
      if (sent) {
        result.usage = await usageSince(result.receiptIds, mark);
        // What this article added to the comparison's ledger: the same accounting as the cap (one process runs it).
        result.yuan = (await spent()).total - spentBefore;
      }
      file.cases.push(result);
      save(out, file);
    }
    file.finishedAt = new Date().toISOString();
    const after = await spent();
    file.spentAfter = after.total;
    file.settledAfter = after.settled;
    file.unsettledAfter = after.unsettled;
    file.byModelAfter = after.byModel;
    save(out, file);
    const [row] = writingSummary([{ ...file, byModelAfter: null }]);
    console.log(JSON.stringify({ ...row, stopReason: file.stopReason }));
    const yuan = (v: number) => Math.round(v * 10000) / 10000;
    console.log(
      `result: ${out}\n这次约 ${row!.yuan} 元；整个比较按回执：已结算 ${yuan(after.settled)} 元，未结请求最多 ${yuan(after.unsettled)} 元，上限 ${cap} 元`,
    );
  } finally {
    await lock`SELECT pg_advisory_unlock_all()`;
    lock.release();
  }
}

// ---- sheet ---------------------------------------------------------------------------------------------------------

function sheet() {
  const dir = values.results;
  if (!dir) throw new Error("usage: sheet --results <dir>");
  const files = resultFiles(dir);
  // The summary's costs come from the last finished run's ledger: one that missed a later run would misreport them.
  const gap = ledgerGap(files);
  if (gap) throw new Error(`${gap}：先用 run 把每个模型续跑一次（已写成的稿不再请求），跑完核账后再制表`);
  const { markdown, key, missing } = writingSheet(files, values.seed!);
  const outputs = ["sheet.md", "sheet-key.json", "summary.md"].map((f) => path.join(dir, f));
  for (const f of outputs) mustBeNew(f);
  create(outputs[0]!, markdown);
  create(outputs[1]!, JSON.stringify(key, null, 2));
  create(outputs[2]!, renderWritingSummary(writingSummary(files), lastLedger(files)));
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
