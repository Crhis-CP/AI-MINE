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
// the most its open requests can cost at the peak price still fits. One process at a time (a database lock), one item at
// a time, off-peak hours only. A contender's answer is read from its receipt, whenever it was given: what was answered
// never goes near the gateway again. Given several result files, sheet and score take the last line of an item and contender.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { credential } from "@amp/backend/config";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { loadAnalyzeInput } from "@amp/backend/editorial/analyze";
import { shutdownSignal } from "@amp/backend/jobs/queue";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { accountDaysLeft, recentDailySpend } from "@amp/backend/operations/reconcile";
import { chatJson, environmentModelMetadata, extractJson, isProviderPeak, MODELS, modelPresetReady, outputAllowance } from "@amp/backend/providers/llm";
import { ProviderRejectedError } from "@amp/backend/providers/receipts";
import { analysisInputIdentity, postEvidenceText, type AnalyzeInputArticle } from "../packages/backend/src/editorial/input.ts";
import { reportSignalExclusions } from "../packages/backend/src/editorial/report-exclusions.ts";
import { modelSourceDate } from "../packages/backend/src/editorial/source-time.ts";
import { BALANCE_WARN_DAYS } from "../packages/backend/src/providers/account-balance.ts";
import { prepareNewsFallback } from "../packages/backend/src/providers/news-fallback.ts";
import { rateMicros } from "../packages/backend/src/providers/usage-pricing.ts";
import { UsagePrice } from "../packages/contracts/src/http/private.ts";
import { addDays, beijingDate } from "../packages/contracts/src/time.ts";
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
  PRICES_CHECKED,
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
  type Report,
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
  articles: string[];
  /** The request made from them, hashed: corrected material, or another way of laying it out, is another question. */
  request: string;
  stored: Answer | null;
}
export interface Sample {
  format: typeof FORMAT;
  comparison: string;
  /** Who is asked what, at which price (recipe): answers given under another one do not belong to this comparison. */
  recipe: string;
  frozenAt: string;
  /** Off-peak yuan the whole run should cost, from the real lengths and the expected output (ARMS). */
  estimate: number;
  items: FrozenItem[];
  skipped: { item: string; reason: string }[];
}
class Skip extends Error {}
const messageOf = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 300);
const priceOf = (arm: Arm) => OFF_PEAK_PRICES[MODELS[arm.key]!.model]!;
const recipe = () => sha256(stableJson([QUESTION, ARMS.map((a) => [a.key, MODELS[a.key]!.model, MODELS[a.key]!.extra ?? null, a.maxTokens, priceOf(a)])]));
/** The last day the prices may be used without looking at DeepSeek's page again: 45 days, the longest the spend ledger takes. */
const PRICES_UNTIL = addDays(PRICES_CHECKED, 45);
/**
 * A contender's price as the site's spend ledger keeps one. Nobody has registered these models there, and a call without
 * a price would leave the month's spend unknown: every spending notice of the site would fall silent.
 */
export function ledgerPrice(arm: Arm) {
  const { service, model, configuration_hash } = environmentModelMetadata(arm.key)!,
    { miss, hit, out } = priceOf(arm);
  return UsagePrice.parse({
    service,
    model,
    configuration_hash,
    currency: "CNY",
    input_per_million_micros: rateMicros(String(miss)),
    cache_hit_input_per_million_micros: rateMicros(String(hit)),
    output_per_million_micros: rateMicros(String(out)),
    per_request_micros: null,
    max_request_micros: null,
    image_input_token_bound: null,
    protocol_input_token_allowance: 0,
    basis_url: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing",
    observed_on: PRICES_CHECKED,
    valid_until: PRICES_UNTIL,
  });
}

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
  if ((await reportSignalExclusions([...ids])).size) throw new Skip("稿件已被人工下架或拦下");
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
  const request = { system: QUESTION, user: renderReports(reports) };
  // What the gateway asks before every send, asked once here: a source closed to models is no contender's failure.
  try {
    (await permit(request).authorize({ modelKey: TOOL, configurationHash: sha256(TOOL) })).close();
  } catch (error) {
    throw new Skip(`来源现在不许交给模型：${messageOf(error)}`);
  }
  return {
    reports,
    permit,
    request,
    hash: sha256(stableJson(request)),
    sourceIds: [...new Set(inputs.map((a) => a.sourceId!))],
    revisions: inputs.map((a) => a.revision),
  };
}
type Material = Awaited<ReturnType<typeof material>>;

// ---- freeze --------------------------------------------------------------------------------------------------------

/** Pin the questions to the material as it is now, in one random order, and say what the run should cost. No model call. */
export async function freeze(opts: { items: string; out: string; seed?: string }): Promise<Sample> {
  const text = readFileSync(opts.items, "utf8"),
    items = parseLines(text, (v) => Item.parse(v), opts.items);
  if (new Set(items.map((i) => i.item)).size !== items.length) throw new Error("题目文件里有重复的编号");
  const sample: Sample = {
    format: FORMAT,
    comparison: "",
    recipe: recipe(),
    frozenAt: new Date().toISOString(),
    estimate: 0,
    items: [],
    skipped: [],
  };
  const perArm = new Map<string, number>(ARMS.map((a) => [a.key, 0]));
  let chars = 0;
  // Articles and events in one random order: wherever the money runs out, what was asked is a fair sample of both.
  for (const { item, kind, articles: ids } of seededOrder(items, opts.seed ?? "20261222", (i) => i.item)) {
    try {
      const { request, hash, revisions } = await material(ids);
      // One request has one receipt: the same material under two numbers is one question.
      const same = sample.items.find((i) => i.request === hash);
      if (same) throw new Skip(`材料和 ${same.item} 一模一样`);
      const [row] =
        kind === "article"
          ? await sql<{ geography: { assignments?: { code: string; role: string; quote: string }[] } | null }[]>`
              SELECT output->'geography' AS geography FROM analyses WHERE article_id = ${ids[0]!} AND input_revision = ${revisions[0]!}
              ORDER BY id DESC LIMIT 1`
          : [];
      sample.items.push({
        item,
        kind,
        articles: ids,
        request: hash,
        stored: row?.geography?.assignments ? storedAnswer(row.geography.assignments) : null,
      });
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
  sample.comparison = sha256(`${text}:${sample.frozenAt}`).slice(0, 16);
  sample.estimate = Math.round([...perArm.values()].reduce((a, b) => a + b, 0) * 100) / 100;
  writeFileSync(opts.out, JSON.stringify(sample, null, 1), { flag: "wx" });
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
/** A request of this comparison, as its receipt holds it. */
interface Held {
  id: number;
  status: string;
  finish: string | null;
  content: string | null;
  usage: Record<string, unknown> | null;
  latency_ms: number | null;
}
/**
 * By item and contender. Under another address the same request has another receipt: the one that came to something counts,
 * else one that is still out, else the last.
 */
async function heldRequests(comparison: string, item: string | null = null): Promise<Map<string, Held>> {
  const rows = await sql<(Held & { logical_key: string; subject: string })[]>`
    SELECT r.id, r.logical_key, r.subject, r.status, a.usage, a.latency_ms,
      r.response->'choices'->0->>'finish_reason' AS finish, r.response->'choices'->0->'message'->>'content' AS content
    FROM receipts r LEFT JOIN receipt_attempts a ON a.id = r.response_attempt_id
    WHERE r.purpose = ${PURPOSE} AND r.logical_key LIKE ${`%:${TOOL}-${comparison}-%`}
      AND (${item}::text IS NULL OR r.subject = ${item && subjectOf(item)})
    ORDER BY r.id`;
  const known = new Map<string, Held>(),
    rank = (held: Held | undefined) => (cameTo(held) ? 2 : isOut(held) ? 1 : 0);
  for (const { logical_key, subject, ...held } of rows) {
    const key = `${subject}\n${keyTag(logical_key, comparison, TOOL, "")?.runModel}`;
    if (rank(held) >= rank(known.get(key))) known.set(key, held);
  }
  return known;
}
/** Sent, and nobody knows yet what came of it. */
const isOut = (held: Held | undefined) => held?.status === "pending" || held?.status === "unknown";
/**
 * What a request came to, read as the gateway reads an answer (providers/llm.ts chatJson), or null when it came to
 * nothing: never sent, refused, still out, or broken off by DeepSeek itself (finish_reason insufficient_system_resource
 * or aborted). Only then may it be made again. An answer nobody can read is an answer, and it stays the contender's.
 */
function cameTo(held: Held | undefined): { answer: Answer | null; error: string | null } | null {
  if (!held || isOut(held)) return null;
  if (held.finish === "length") return { answer: null, error: "回答达到长度上限" };
  if (held.finish === "content_filter") return { answer: null, error: "对方的内容审查拦下了回答" };
  try {
    return { answer: AnswerSchema.parse(extractJson(held.content ?? "")), error: null };
  } catch (error) {
    return held.finish === "stop" ? { answer: null, error: messageOf(error) } : null;
  }
}

/** No request goes in peak hours or the quarter hour before them; the longest call allowed is ten minutes. */
const PEAK_MARGIN_MS = 15 * 60_000,
  CALL_TIMEOUT_MS = 10 * 60_000;
/** The same contender failing on so many items in a row stops the run: over their texts (an unreadable answer, a request turned down) or without an answer. */
const TEXT_FAILURES_IN_A_ROW = 3,
  FAILURES_IN_A_ROW = 2;
export interface Clock {
  now(): Date;
  isPeak(at: Date): boolean;
}

export async function run(opts: { sample: string; out: string; cap?: number | null; limit?: number; clock?: Clock }) {
  const sample = JSON.parse(readFileSync(opts.sample, "utf8")) as Sample;
  if (sample.format !== FORMAT || !/^[0-9a-f]{16}$/.test(sample.comparison)) throw new Error("--sample 不是 freeze 的结果");
  if (sample.recipe !== recipe()) throw new Error("定题之后提示词、型号、长度上限或价格改过：没有开始，先在看板上告诉 Claude");
  const cap = yuanCap(opts.cap ?? null),
    limit = opts.limit ?? Number.POSITIVE_INFINITY,
    clock = opts.clock ?? { now: () => new Date(), isPeak: isProviderPeak };
  if (beijingDate(clock.now()) > PRICES_UNTIL) throw new Error(`官方价格是 ${PRICES_CHECKED} 核对的，过了 45 天：没有开始，先在看板上告诉 Claude`);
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
    const known = await heldRequests(sample.comparison),
      of = (item: string, arm: Arm) => known.get(askedKey(item, arm.key)),
      spent = async () => ledgerYuan(await ledger(), clock.isPeak),
      before = (await spent()).total;
    // A comparison starts only if the whole of it should fit: the questions frozen again after a full run would not.
    if (!known.size && before + sample.estimate > cap)
      throw new Error(`已花 ${before.toFixed(2)} 元，预计还要 ${sample.estimate} 元，超过上限 ${cap} 元：没有开始，先在看板上告诉 Claude`);
    // The money comes from the account that runs the site: it keeps more than the days the low-balance warning asks for.
    const account = (await accountDaysLeft()).find((a) => a.service === "deepseek");
    if (!account || account.stale) throw new Error("读不到 DeepSeek 账户的最新余额，没有开始");
    if (account.yuan - Math.max(0, cap - before) < BALANCE_WARN_DAYS * ((await recentDailySpend()) ?? 0))
      throw new Error(`账户余额扣掉这次的上限，不够线上再用 ${BALANCE_WARN_DAYS} 天：没有开始，先在看板上告诉 Claude`);
    writeFileSync(opts.out, "", { flag: "wx" });
    const write = (line: ResultLine) => appendFileSync(opts.out, `${JSON.stringify(line)}\n`);
    const inARow = new Map<string, number>();
    const skipped = [...sample.skipped],
      failures: string[] = [];
    let asked = 0;

    const current = async (c: FrozenItem) => {
      const m = await material(c.articles);
      if (m.hash !== c.request) throw new Skip("材料在定题之后改过");
      return m;
    };
    /** Whether these contenders may be asked about this item now; if not, the run stops. */
    const mayAsk = async (m: Material, open: readonly Arm[]) => {
      const now = await runtimeControlSnapshot("news", ["processing"]);
      if (now.paused || now.version !== controls.version) stop("processing_control_changed");
      // Reserved at the peak price, whatever the hour, with each contender's whole output allowance.
      const bytes = requestBytesOf([m.request.system, m.request.user]);
      const most = open.reduce((n, a) => n + PEAK_FACTOR * callBound(bytes, outputAllowance(a.key, a.maxTokens), priceOf(a)), 0);
      if ((await spent()).total + most > cap) stop("yuan_cap");
      // Judged last: by the clock, not the production deferral switch.
      const at = clock.now();
      if (touchesPeak(at, new Date(at.getTime() + PEAK_MARGIN_MS), clock.isPeak)) stop("peak_hours");
      return !stopReason;
    };
    /** Makes one contender's request. Its receipt says what came of it, whatever the gateway thought of the answer. */
    const ask = (arm: Arm, item: string, m: Material): Promise<unknown> =>
      chatJson({
        model: arm.key,
        purpose: PURPOSE,
        subject: subjectOf(item),
        lane: "news",
        sourceIds: m.sourceIds,
        usagePurpose: "evaluation",
        evaluationPrice: ledgerPrice(arm),
        promptVersion: QUESTION_VERSION,
        ...m.request,
        fallbackPermit: m.permit(m.request),
        schema: AnswerSchema,
        temperature: 0.2,
        maxTokens: arm.maxTokens,
        timeoutMs: CALL_TIMEOUT_MS,
        attemptTag: pricedTag(sample.comparison, arm.key, priceOf(arm), TOOL),
        runtimeControl: controls,
      }).then(
        () => null,
        (error: unknown) => error,
      );
    /** Counts what one request came to, and stops the run when its contender keeps failing or the provider refuses. */
    const count = (arm: Arm, item: string, error: unknown) => {
      const read = cameTo(of(item, arm));
      if (read?.answer) {
        inARow.delete(arm.key);
        return;
      }
      if (!read) failures.push(`${item}（${armLabel(arm.key)}）：${messageOf(error)}`);
      if (error instanceof ProviderRejectedError && [401, 402, 403, 429].includes(error.status ?? 0)) stop("provider_refused");
      const overText = !!read || (error instanceof ProviderRejectedError && [400, 422].includes(error.status ?? 0)),
        times = (inARow.get(arm.key) ?? 0) + 1;
      inARow.set(arm.key, times);
      if (times >= (overText ? TEXT_FAILURES_IN_A_ROW : FAILURES_IN_A_ROW)) stop("repeated_error");
    };
    const lineOf = (arm: Arm, item: string, reports: readonly Report[]): ResultLine | null => {
      const held = of(item, arm),
        read = cameTo(held);
      if (!held || !read) return null;
      const { tokensIn, cached, tokensOut, reasoning } = usageOf(held.usage, 0, null);
      return {
        item,
        arm: arm.key,
        ...read,
        checks: read.answer && checkAnswer(read.answer, reports),
        receiptId: held.id,
        usage: held.usage && { tokensIn, cached, tokensOut, reasoning },
        seconds: held.latency_ms === null ? null : held.latency_ms / 1000,
      };
    };

    // What an earlier run asked in vain comes last: an item that fails every time holds up no other.
    const inVain = (c: FrozenItem) => ARMS.some((a) => of(c.item, a) && !cameTo(of(c.item, a))),
      items = sample.items.slice(0, limit);
    for (const c of [...items.filter((c) => !inVain(c)), ...items.filter(inVain)]) {
      const open = ARMS.filter((a) => !cameTo(of(c.item, a)));
      // After a stop only stored answers are still written, so a run that reached its cap leaves every answer it has.
      if (stopReason && open.length === ARMS.length) continue;
      if (open.some((a) => isOut(of(c.item, a)))) {
        failures.push(`${c.item}：上次的请求还没有结果，这次不重发`);
        continue;
      }
      let lines: ResultLine[];
      try {
        let m = await current(c);
        if (open.length && !stopReason && (await mayAsk(m, open))) {
          const asking = m,
            errors = await Promise.all(open.map((arm) => ask(arm, c.item, asking)));
          for (const [key, held] of await heldRequests(sample.comparison, c.item)) known.set(key, held);
          for (const [i, arm] of open.entries()) count(arm, c.item, errors[i]);
          // Answers take minutes. They count only if this is still the material, and still ours to put to a model.
          m = await current(c);
        }
        lines = ARMS.map((arm) => lineOf(arm, c.item, m.reports)).filter((l) => l !== null);
      } catch (error) {
        if (!(error instanceof Skip)) throw error;
        skipped.push({ item: c.item, reason: error.message });
        continue;
      }
      for (const line of lines) write(line);
      if (c.stored && lines.length)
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
    return { asked, left, stopReason, spent: after, skipped, failures };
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
