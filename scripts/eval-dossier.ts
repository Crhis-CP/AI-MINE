// Does a stronger model read full texts better (TASK-1044)? One question about the same articles goes to today's model,
// the same model reasoning first, and the stronger one (eval-dossier-core.ts, ARMS). Read-only toward the site: no
// analysis, publication, route or setting is written. Calls go through the receipts as usage purpose "evaluation".
//   node scripts/eval-dossier.ts freeze --items <items.jsonl> --out <samples.json>          no model call; prints the estimate
//   node scripts/eval-dossier.ts run    --sample <samples.json> --out <results.jsonl> [--limit n] [--yuan-cap n]
//   node scripts/eval-dossier.ts sheet  --items <items.jsonl> --results <results.jsonl> [--results …] --out <sheet.jsonl>
//   node scripts/eval-dossier.ts score  --items … --results … --labels <a.jsonl> [--labels <b.jsonl>] --out <report.md>
// Money: the cap is hard and covers everything this script ever asks, freezing again included. Every request carries its
// comparison and price in its receipt's key; before each item the spend is read back from the receipts (any process, any
// earlier run; an attempt without a whole usage counts at the most it could cost), and the item goes only if that plus
// the most its three requests can cost at the peak price still fits. One process at a time (a database lock), one item at
// a time, off-peak hours only. The same command run again pays nothing for what was answered: the gateway returns the
// stored answers. Given several result files, sheet and score take the last line of an item and contender.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { credential } from "@amp/backend/config";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { evaluationInputFingerprint, loadAnalyzeInput } from "@amp/backend/editorial/analyze";
import { shutdownSignal } from "@amp/backend/jobs/queue";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { accountDaysLeft, recentDailySpend } from "@amp/backend/operations/reconcile";
import { chatJson, isProviderPeak, MODELS, ModelOutputError, modelPresetReady, outputAllowance } from "@amp/backend/providers/llm";
import { ModelContentFiltered } from "@amp/backend/providers/model-fallback";
import { ProviderRejectedError } from "@amp/backend/providers/receipts";
import { analysisInputIdentity, postEvidenceText, type AnalyzeInputArticle } from "../packages/backend/src/editorial/input.ts";
import { modelSourceDate } from "../packages/backend/src/editorial/source-time.ts";
import { BALANCE_WARN_DAYS } from "../packages/backend/src/providers/account-balance.ts";
import { prepareNewsFallback } from "../packages/backend/src/providers/news-fallback.ts";
import {
  AnswerSchema,
  APPROVED_YUAN,
  armLabel,
  ARMS,
  checkAnswer,
  cutReports,
  estimateTokens,
  Item,
  Label,
  parseLines,
  QUESTION,
  QUESTION_VERSION,
  renderReading,
  renderReports,
  sheetOf,
  STORED_ARM,
  storedAnswer,
  yuanCap,
  type Answer,
  type Arm,
  type ResultLine,
} from "./eval-dossier-core.ts";
import { seededOrder, usageOf } from "./eval-model-steps-core.ts";
import {
  callBound,
  keyTag,
  ledgerYuan,
  OFF_PEAK_PRICES,
  parseYuanCap,
  PEAK_FACTOR,
  pricedTag,
  requestBytesOf,
  touchesPeak,
  type LedgerAttempt,
} from "./eval-writing-core.ts";

const TOOL = "eval-dossier",
  PURPOSE = "evaluate_dossier",
  FORMAT = "dossier-trial-samples-v1";
interface FrozenItem {
  item: string;
  kind: Item["kind"];
  articles: { id: string; revision: number; fingerprint: string }[];
  stored: Answer | null;
}
export interface Sample {
  format: typeof FORMAT;
  comparison: string;
  frozenAt: string;
  /** Off-peak yuan the whole run should cost, from the real lengths and the expected output (ARMS). */
  estimate: number;
  items: FrozenItem[];
  skipped: { item: string; reason: string }[];
}
class Skip extends Error {}
const messageOf = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 300);
const priceOf = (arm: Arm) => OFF_PEAK_PRICES[MODELS[arm.key]!.model]!;

/**
 * The presets read DEEPSEEK_*; production keeps its one DeepSeek account under LLM_*. When only that is set, the presets
 * use it for this process: the same account, address and key, neither printed nor stored.
 */
export function useDeepSeekAccount() {
  if (!modelPresetReady(ARMS[0].key)) {
    const base = credential("models", "LLM_BASE_URL"),
      key = credential("models", "LLM_API_KEY");
    if (base && key && URL.parse(base)?.hostname === "api.deepseek.com") Object.assign(process.env, { DEEPSEEK_BASE_URL: base, DEEPSEEK_API_KEY: key });
  }
  if (!ARMS.every((a) => modelPresetReady(a.key))) throw new Error("服务器上没有可用的 DeepSeek 配置（DEEPSEEK_* 或指向 api.deepseek.com 的 LLM_*）");
}

/** The current material of an item, the request made from it, and the permit that its sources may be sent to a model. */
async function material(ids: readonly string[]) {
  const load = async () => {
    const inputs = await Promise.all(ids.map((id) => loadAnalyzeInput(id)));
    if (inputs.some((a) => !a?.sourceId)) throw new Skip("稿件已不在库里");
    return inputs as AnalyzeInputArticle[];
  };
  const inputs = await load();
  const reports = cutReports(
    inputs.map((a) => {
      const at = modelSourceDate(a);
      return {
        title: a.title,
        date: (at && (("local_date" in at ? at.local_date : null) ?? at.utc?.slice(0, 10))) || "未确认",
        body: a.xPost ? postEvidenceText(a.xPost) : (a.bodyText ?? a.excerpt ?? ""),
        language: a.language ?? null,
      };
    }),
  );
  if (!reports.some((r) => r.body.trim())) throw new Skip("没有正文");
  const permit = await prepareNewsFallback({
    root: shutdownSignal.signal,
    expected: inputs.map(analysisInputIdentity),
    current: async () => (await load()).map(analysisInputIdentity),
    articles: inputs.map(({ id, revision }) => ({ id, revision })),
  });
  if (!permit) throw new Skip("来源许可没有证明可以交给模型");
  return {
    reports,
    permit,
    request: { system: QUESTION, user: renderReports(reports) },
    sourceIds: [...new Set(inputs.map((a) => a.sourceId!))],
    articles: inputs.map((a) => ({ id: a.id, revision: a.revision, fingerprint: evaluationInputFingerprint(a) })),
  };
}

// ---- freeze --------------------------------------------------------------------------------------------------------

/** Pin the questions to the material as it is now, in one random order, and say what the run should cost. No model call. */
export async function freeze(opts: { items: string; out: string; seed?: string }): Promise<Sample> {
  const text = readFileSync(opts.items, "utf8"),
    items = parseLines(text, (v) => Item.parse(v), opts.items);
  if (new Set(items.map((i) => i.item)).size !== items.length) throw new Error("题目文件里有重复的编号");
  const sample: Sample = { format: FORMAT, comparison: "", frozenAt: new Date().toISOString(), estimate: 0, items: [], skipped: [] };
  const perArm = new Map<string, number>(ARMS.map((a) => [a.key, 0]));
  let chars = 0;
  // Articles and events in one random order: wherever the money runs out, what was asked is a fair sample of both.
  for (const { item, kind, articles: ids } of seededOrder(items, opts.seed ?? "20261222", (i) => i.item)) {
    try {
      const { articles, request } = await material(ids);
      const [row] =
        kind === "article"
          ? await sql<{ geography: { assignments?: { code: string; role: string; quote: string }[] } | null }[]>`
              SELECT output->'geography' AS geography FROM analyses WHERE article_id = ${ids[0]!} AND input_revision = ${articles[0]!.revision}
              ORDER BY id DESC LIMIT 1`
          : [];
      sample.items.push({ item, kind, articles, stored: row?.geography?.assignments ? storedAnswer(row.geography.assignments) : null });
      chars += request.user.length;
      for (const arm of ARMS) {
        const p = priceOf(arm),
          out = arm.expectedOut * (kind === "event" ? 1.5 : 1);
        const yuan = (estimateTokens(request.system) * p.hit + estimateTokens(request.user) * p.miss + out * p.out) / 1e6;
        perArm.set(arm.key, perArm.get(arm.key)! + yuan);
      }
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
      sample.skipped.push({ item, reason: error.message });
    }
  }
  sample.comparison = createHash("sha256").update(`${text}:${sample.frozenAt}`).digest("hex").slice(0, 16);
  sample.estimate = Math.round([...perArm.values()].reduce((a, b) => a + b, 0) * 100) / 100;
  writeFileSync(opts.out, JSON.stringify(sample, null, 1), { flag: "wx", mode: 0o600 });
  console.log(
    [
      `题目 ${sample.items.length} 道（单篇 ${sample.items.filter((i) => i.kind === "article").length}，多篇报道的大事 ${sample.items.filter((i) => i.kind === "event").length}），跳过 ${sample.skipped.length} 道，正文共 ${chars} 字`,
      `要发 ${sample.items.length * ARMS.length} 次请求；非高峰价预计 ${sample.estimate} 元：${ARMS.map((a) => `${armLabel(a.key)} ${perArm.get(a.key)!.toFixed(2)}`).join("，")}`,
      `硬上限 ${APPROVED_YUAN} 元，花到就停`,
    ].join("\n"),
  );
  return sample;
}

// ---- run -----------------------------------------------------------------------------------------------------------

/**
 * Every attempt of every request this script made, whatever the comparison (the money was approved once), each with its
 * price and the bounds recorded when it was sent. One that never reached the provider, or that it refused, cost nothing.
 */
async function ledger(): Promise<LedgerAttempt[]> {
  const rows = await sql<(Omit<LedgerAttempt, "tagged"> & { logical_key: string })[]>`
    SELECT r.logical_key, a.model, a.status, a.usage, u.quote->'bounds' AS bounds, a.started_at, a.finished_at
    FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id LEFT JOIN ai.usage_attempts u ON u.attempt_id = a.id
    WHERE r.purpose = ${PURPOSE}
      AND (a.status = 'failed' AND a.failure_kind IN ('usage_blocked', 'input_changed', 'configuration_changed', 'connect_before_send', 'provider_refused'))
        IS NOT TRUE`;
  return rows.map(({ logical_key, ...a }) => ({ ...a, tagged: keyTag(logical_key, "[0-9a-f]{16}", TOOL, "") }));
}
const subjectOf = (item: string) => `evaluation:dossier:${item}`;
const askedKey = (item: string, arm: string) => `${subjectOf(item)}\n${arm}`;
/** What each request of this comparison came to: "done" is answered (asking again is free), "out" has no known outcome yet. */
async function outcomes(comparison: string): Promise<Map<string, "done" | "out">> {
  const rows = await sql<{ logical_key: string; subject: string; status: string }[]>`SELECT logical_key, subject, status FROM receipts
    WHERE purpose = ${PURPOSE} AND logical_key LIKE ${`%:${TOOL}-${comparison}-%`} AND status IN ('received', 'completed', 'pending', 'unknown')`;
  return new Map(
    rows.map((r) => [
      `${r.subject}\n${keyTag(r.logical_key, comparison, TOOL, "")?.runModel}`,
      r.status === "received" || r.status === "completed" ? "done" : "out",
    ]),
  );
}

/** No request goes in peak hours or the quarter hour before them; the longest call allowed is ten minutes. */
const PEAK_MARGIN_MS = 15 * 60_000,
  CALL_TIMEOUT_MS = 10 * 60_000;
/** The same contender failing on so many items in a row stops the run: answers nobody can read, or no answer at all. */
const UNREADABLE_IN_A_ROW = 3,
  FAILURES_IN_A_ROW = 2;
export interface Clock {
  now(): Date;
  isPeak(at: Date): boolean;
}

export async function run(opts: { sample: string; out: string; cap?: number | null; limit?: number; clock?: Clock }) {
  const sample = JSON.parse(readFileSync(opts.sample, "utf8")) as Sample;
  if (sample.format !== FORMAT || !/^[0-9a-f]{16}$/.test(sample.comparison)) throw new Error("--sample 不是 freeze 的结果");
  const cap = yuanCap(opts.cap ?? null),
    limit = opts.limit ?? Number.POSITIVE_INFINITY,
    clock = opts.clock ?? { now: () => new Date(), isPeak: isProviderPeak };
  if (sample.estimate > cap) throw new Error(`预计要花 ${sample.estimate} 元，超过上限 ${cap} 元：没有开始，先在看板上告诉 Claude`);
  if (existsSync(opts.out)) throw new Error(`${opts.out} 已存在，不覆盖`);
  useDeepSeekAccount();
  const lock = await sql.reserve();
  let stopReason: string | null = null;
  const stop = (reason: string) => {
    stopReason ??= reason;
  };
  const onSignal = () => stop("signal");
  process.once("SIGTERM", onSignal).once("SIGINT", onSignal);
  try {
    const [held] = await lock<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${TOOL})) AS ok`;
    if (!held!.ok) throw new Error("另一个进程正在跑对比，等它结束");
    const controls = await runtimeControlSnapshot("news", ["processing"]);
    if (controls.paused) throw new Error("处理已暂停，没有开始");
    const known = await outcomes(sample.comparison),
      spent = async () => ledgerYuan(await ledger(), clock.isPeak);
    // The money comes from the account that runs the site: it keeps more than the days the low-balance warning asks for.
    const account = (await accountDaysLeft()).find((a) => a.service === "deepseek"),
      rest = Math.max(0, cap - (await spent()).total);
    if (!account || account.stale) throw new Error("读不到 DeepSeek 账户的最新余额，没有开始");
    if (account.yuan - rest < BALANCE_WARN_DAYS * ((await recentDailySpend()) ?? 0))
      throw new Error(`账户余额扣掉这次的上限，不够线上再用 ${BALANCE_WARN_DAYS} 天：没有开始，先在看板上告诉 Claude`);
    writeFileSync(opts.out, "", { flag: "wx", mode: 0o600 });
    const write = (line: ResultLine) => appendFileSync(opts.out, `${JSON.stringify(line)}\n`);
    const inARow = new Map<string, number>();
    const skipped = [...sample.skipped],
      failures: string[] = [];
    let asked = 0;

    /** One contender's line, or null when no answer came for a reason that is not its own (network, limits, a pause). */
    const ask = async (arm: Arm, item: string, m: Awaited<ReturnType<typeof material>>): Promise<ResultLine | null> => {
      const line: ResultLine = { item, arm: arm.key, answer: null, checks: null, error: null, receiptId: null, usage: null, seconds: null };
      const failed = (most: number) => {
        inARow.set(arm.key, (inARow.get(arm.key) ?? 0) + 1);
        if (inARow.get(arm.key)! >= most) stop("repeated_error");
      };
      try {
        const res = await chatJson({
          model: arm.key,
          purpose: PURPOSE,
          subject: subjectOf(item),
          lane: "news",
          sourceIds: m.sourceIds,
          usagePurpose: "evaluation",
          promptVersion: QUESTION_VERSION,
          ...m.request,
          fallbackPermit: m.permit(m.request),
          schema: AnswerSchema,
          temperature: 0.2,
          maxTokens: arm.maxTokens,
          timeoutMs: CALL_TIMEOUT_MS,
          attemptTag: pricedTag(sample.comparison, arm.key, priceOf(arm), TOOL),
          runtimeControl: controls,
        });
        line.receiptId = res.receiptId;
        line.answer = res.data;
        line.checks = checkAnswer(res.data, m.reports);
        inARow.delete(arm.key);
      } catch (error) {
        if (error instanceof ModelOutputError || error instanceof ModelContentFiltered) {
          line.receiptId = error.receiptId;
          line.error = messageOf(error);
          if (error instanceof ModelOutputError) failed(UNREADABLE_IN_A_ROW);
        } else {
          failures.push(`${item}（${armLabel(arm.key)}）：${messageOf(error)}`);
          if (error instanceof ProviderRejectedError && [401, 402, 403, 429].includes(error.status ?? 0)) stop("provider_refused");
          else failed(FAILURES_IN_A_ROW);
          return null;
        }
      }
      const [paid] = await sql<{ usage: Record<string, unknown> | null; latency_ms: number | null }[]>`
        SELECT usage, latency_ms FROM receipt_attempts WHERE receipt_id = ${line.receiptId} AND status = 'received' ORDER BY id DESC LIMIT 1`;
      if (paid) {
        const { tokensIn, cached, tokensOut, reasoning } = usageOf(paid.usage, 0, null);
        line.usage = { tokensIn, cached, tokensOut, reasoning };
        line.seconds = paid.latency_ms === null ? null : paid.latency_ms / 1000;
      }
      return line;
    };

    for (const c of sample.items.slice(0, limit)) {
      const open = ARMS.filter((a) => known.get(askedKey(c.item, a.key)) !== "done");
      // After a stop only stored answers are still written, so a run that reached its cap leaves every answer it has.
      if (stopReason && open.length === ARMS.length) continue;
      if (open.some((a) => known.get(askedKey(c.item, a.key)) === "out")) {
        failures.push(`${c.item}：上次的请求还没有结果，这次不重发`);
        continue;
      }
      let m: Awaited<ReturnType<typeof material>>;
      try {
        m = await material(c.articles.map((a) => a.id));
        if (m.articles.some((a, i) => a.fingerprint !== c.articles[i]!.fingerprint)) throw new Skip("材料在定题之后改过");
      } catch (error) {
        if (!(error instanceof Skip)) throw error;
        skipped.push({ item: c.item, reason: error.message });
        continue;
      }
      if (open.length && !stopReason) {
        const now = await runtimeControlSnapshot("news", ["processing"]);
        if (now.paused || now.version !== controls.version) stop("processing_control_changed");
        // Reserved at the peak price, whatever the hour, with each contender's whole output allowance.
        const bytes = requestBytesOf([m.request.system, m.request.user]);
        const most = open.reduce((n, a) => n + PEAK_FACTOR * callBound(bytes, outputAllowance(a.key, a.maxTokens), priceOf(a)), 0);
        if ((await spent()).total + most > cap) stop("yuan_cap");
        // Judged last: by the clock, not the production deferral switch.
        const at = clock.now();
        if (touchesPeak(at, new Date(at.getTime() + PEAK_MARGIN_MS), clock.isPeak)) stop("peak_hours");
      }
      const arms = stopReason ? ARMS.filter((a) => !open.includes(a)) : ARMS;
      if (!arms.length) continue;
      const lines = (await Promise.all(arms.map((arm) => ask(arm, c.item, m)))).filter((l) => l !== null);
      for (const line of lines) write(line);
      if (c.stored)
        write({
          item: c.item,
          arm: STORED_ARM,
          answer: c.stored,
          checks: { places: c.stored.places.map(() => true), figures: [] },
          error: null,
          receiptId: null,
          usage: null,
          seconds: null,
        });
      if (lines.length === ARMS.length && ++asked % 10 === 0)
        console.log(`已答完 ${asked} / ${sample.items.length} 题，已花 ${(await spent()).total.toFixed(2)} 元`);
    }
    const after = await spent();
    const left = sample.items.length - (skipped.length - sample.skipped.length) - asked;
    console.log(
      [
        `三个对手都答完的 ${asked} 题${left > 0 ? `，还差 ${left} 题` : ""}${stopReason ? `；停下的原因：${stopReason}` : ""}`,
        `花费：已结算 ${after.settled.toFixed(2)} 元，未结的最多 ${after.unsettled.toFixed(2)} 元，上限 ${cap} 元`,
        ...ARMS.map((a) => {
          const own = after.byModel[a.key];
          return `  ${armLabel(a.key)}：${((own?.settled ?? 0) + (own?.unsettled ?? 0)).toFixed(2)} 元`;
        }),
        ...skipped.map((s) => `跳过 ${s.item}：${s.reason}`),
        ...failures.map((f) => `没答上 ${f}`),
        `结果：${opts.out}${left > 0 ? "（同一条命令换一个 --out 再跑，只问没答上的，答过的不再付钱）" : ""}`,
      ].join("\n"),
    );
    return { asked, left, stopReason, spent: after, failures };
  } finally {
    process.off("SIGTERM", onSignal).off("SIGINT", onSignal);
    await lock`SELECT pg_advisory_unlock_all()`;
    lock.release();
  }
}

// ---- sheet and score: files only -----------------------------------------------------------------------------------

const readItems = (file: string) => parseLines(readFileSync(file, "utf8"), (v) => Item.parse(v), file);
const linesOf = (files: readonly string[]) => files.flatMap((file) => parseLines(readFileSync(file, "utf8"), (v) => v as ResultLine, file));

async function main() {
  const [command = ""] = process.argv.slice(2);
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: {
      items: { type: "string" },
      sample: { type: "string" },
      results: { type: "string", multiple: true },
      labels: { type: "string", multiple: true },
      out: { type: "string" },
      limit: { type: "string" },
      "yuan-cap": { type: "string" },
    },
  });
  const need = <N extends "items" | "sample" | "results" | "labels" | "out">(name: N) => {
    const value = values[name];
    if (!value) throw new Error(`${command} 要给 --${name}`);
    return value as NonNullable<(typeof values)[N]>;
  };
  if (command === "sheet") {
    const lines = sheetOf(readItems(need("items")), linesOf(need("results")));
    writeFileSync(need("out"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { flag: "wx" });
    console.log(`判定表 ${lines.length} 题：${values.out}`);
    return;
  }
  if (command === "score") {
    const labels = need("labels").flatMap((file) => parseLines(readFileSync(file, "utf8"), (v) => Label.parse(v), file));
    writeFileSync(need("out"), renderReading(readItems(need("items")), linesOf(need("results")), labels), { flag: "wx" });
    console.log(`读数：${values.out}`);
    return;
  }
  if (command !== "freeze" && command !== "run") throw new Error("usage: node scripts/eval-dossier.ts freeze|run|sheet|score …");
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) throw new Error("--limit 要是正整数");
  await initializeDb("worker");
  try {
    if (command === "freeze") await freeze({ items: need("items"), out: need("out") });
    else
      await run({
        sample: need("sample"),
        out: need("out"),
        cap: values["yuan-cap"] === undefined ? null : parseYuanCap(values["yuan-cap"]),
        limit,
      });
  } finally {
    await closeDb();
  }
}
if (import.meta.main) await main();
