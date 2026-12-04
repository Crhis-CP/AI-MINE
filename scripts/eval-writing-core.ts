// Pure parts of scripts/eval-writing.ts (TASK-0766): the yuan cap, the blind sheet and the objective summary of the
// 精选 writing comparison. No database, network or clock.
import { createHash } from "node:crypto";
import type { Usage } from "./eval-model-steps-core.ts";

/** CNY per million tokens, off-peak (the run refuses peak hours): cache-miss input, cache-hit input, output. */
export interface Price {
  miss: number;
  hit: number;
  out: number;
}
/**
 * By the model name the provider is asked for (what a receipt attempt records). DeepSeek's official pricing page
 * (api-docs.deepseek.com/zh-cn/quick_start/pricing), off-peak column, checked 2026-12-04; peak is twice these.
 * Check the page again before a run; `--price` sets the price of the model being run.
 */
export const OFF_PEAK_PRICES: Readonly<Record<string, Price>> = {
  "deepseek-flash": { miss: 1, hit: 0.02, out: 4 },
  "deepseek-v4-pro": { miss: 4.5, hit: 0.15, out: 13.5 },
};
export function parsePrice(text: string): Price {
  const fields = text.split(",").map((f) => f.trim());
  // Each field a plain non-negative decimal: an empty field is not a zero price.
  if (fields.length !== 3 || fields.some((f) => !/^\d+(\.\d+)?$/.test(f))) throw new RangeError("--price is miss,hit,out in CNY per million tokens");
  const [miss, hit, out] = fields.map(Number) as [number, number, number];
  return { miss, hit, out };
}
/** A yuan cap: a finite positive amount (Infinity or an empty value would lift the cap). */
export function parseYuanCap(text: string | undefined): number {
  const cap = /^\d+(\.\d+)?$/.test(text?.trim() ?? "") ? Number(text) : Number.NaN;
  if (!Number.isFinite(cap) || cap <= 0) throw new RangeError("--yuan-cap must be a finite positive number of yuan");
  return cap;
}
/** Peak hours bill every price twice over (providers/peak-hours.ts). */
export const PEAK_FACTOR = 2;
const STEP = 15 * 60_000;
/** Whether any instant from `from` to `to` falls in the provider's peak hours (windows are whole hours, so 15-minute steps see each one). */
export function touchesPeak(from: Date, to: Date, isPeak: (at: Date) => boolean): boolean {
  for (let t = from.getTime(); t < to.getTime(); t += STEP) if (isPeak(new Date(t))) return true;
  return isPeak(to);
}
/** What one usage cost: uncached input at the miss rate, cached input at the hit rate, all output (reasoning included). */
export const usageYuan = (u: Pick<Usage, "tokensIn" | "tokensOut" | "cached">, p: Price) =>
  (Math.max(0, u.tokensIn - u.cached) * p.miss + Math.min(u.cached, u.tokensIn) * p.hit + u.tokensOut * p.out) / 1e6;
/**
 * An upper bound of a request's bytes before it is built: each text (system prompt, material and step text of either
 * layout) as the JSON request body carries it, escapes included, plus room for the body's other fields.
 */
export const requestBytesOf = (texts: readonly string[]) => texts.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t)), 0) + 16_384;
/**
 * The most one request can cost: a token covers at least one byte, so the request body's bytes bound its input
 * tokens, all billed as uncached; the output is bounded by the request's max_tokens.
 */
export const callBound = (inputBytes: number, maxTokens: number, p: Price) => (inputBytes * p.miss + maxTokens * p.out) / 1e6;

/** The bounds the gateway recorded for an attempt when it was sent: the request body's bytes and its max_tokens. */
export interface AttemptBounds {
  input_tokens: unknown;
  output_tokens: unknown;
}
/** One provider attempt of this comparison, as receipt_attempts records it, with the bounds recorded at sending. */
export interface LedgerAttempt {
  model: string | null;
  status: string;
  usage: Record<string, unknown> | null;
  bounds: AttemptBounds | null;
  started_at: Date | string;
  finished_at: Date | string | null;
}
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
/**
 * The billed usage of a finished attempt, or null unless input and output are both non-negative integers and the
 * cached part (when given) is one no larger than the input: a missing or odd field is not taken as zero.
 */
export function settledUsage(a: Pick<LedgerAttempt, "status" | "usage">) {
  if ((a.status !== "received" && a.status !== "failed") || !a.usage) return null;
  const details = (a.usage.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const tokensIn = a.usage.prompt_tokens ?? a.usage.input_tokens,
    tokensOut = a.usage.completion_tokens ?? a.usage.output_tokens,
    cached = details.cached_tokens ?? a.usage.prompt_cache_hit_tokens ?? 0;
  if (!count(tokensIn) || !count(tokensOut) || !count(cached) || cached > tokensIn) return null;
  return { tokensIn, tokensOut, cached };
}
/**
 * What the comparison has spent, from every attempt the receipts hold for it (any process, any earlier run). A
 * finished attempt with a whole usage counts at it; any other (pending, unknown, without usage or with part of it)
 * counts at the most its own request could cost, from the bounds recorded when it was sent, so neither a later
 * revision of the material nor a restart shrinks it. An attempt whose time from start to finish (to `now` while it has
 * not finished) touches the provider's peak hours counts at the peak price. An attempt without a price or without
 * recorded bounds stops the run.
 */
export function ledgerYuan(
  attempts: readonly LedgerAttempt[],
  priceOf: (model: string | null) => Price | null,
  clock: { now: Date; isPeak: (at: Date) => boolean },
): number {
  let total = 0;
  for (const a of attempts) {
    const listed = priceOf(a.model);
    if (!listed) throw new Error(`没有 ${a.model ?? "未知模型"} 的价格，不能核算这个比较已花的钱`);
    const end = a.status === "pending" || a.status === "unknown" || !a.finished_at ? clock.now : new Date(a.finished_at);
    const factor = touchesPeak(new Date(a.started_at), end, clock.isPeak) ? PEAK_FACTOR : 1;
    const p = { miss: listed.miss * factor, hit: listed.hit * factor, out: listed.out * factor };
    const usage = settledUsage(a);
    if (usage) {
      total += usageYuan(usage, p);
      continue;
    }
    if (!a.bounds || !count(a.bounds.input_tokens) || !count(a.bounds.output_tokens))
      throw new Error("有一次请求没有发出时记下的上界，不能核算这个比较已花的钱");
    total += callBound(a.bounds.input_tokens, a.bounds.output_tokens, p);
  }
  return total;
}

export interface WritingCopy {
  titleZh: string;
  summaryZh: string;
  reasonZh: string | null;
}
/** A copy the blind read can judge: a title and a summary, both non-empty. Anything else counts as not written. */
export const writtenCopy = (copy: WritingCopy | null | undefined): copy is WritingCopy => !!copy && !!copy.titleZh.trim() && !!copy.summaryZh.trim();

export interface WritingCase {
  articleId: string;
  revision: number;
  fingerprint: string;
  title: string;
  url: string;
  sourceName: string;
  language: string | null;
  /** What readers see now (after the wording mend); kept for reference, not shown on the blind sheet. */
  stored: WritingCopy;
}
export interface WritingResult extends WritingCase {
  copy: WritingCopy | null;
  /** Uses of the words the site keeps from readers (industry/wording.ts); production mends these with one more call. */
  wordingProblems: number;
  error: string | null;
  receiptIds: number[];
  usage: Usage;
  yuan: number;
}
export interface WritingResultFile {
  format: "writing-bakeoff-result-v1";
  model: string;
  price: Price;
  stopReason: string | null;
  yuanCap: number;
  /** The comparison's spend from the receipts when this run started, and when it ended. */
  spentBefore: number;
  spentAfter: number | null;
  startedAt: string;
  finishedAt: string | null;
  cases: WritingResult[];
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const LETTERS = ["A", "B", "C", "D", "E"];
/** A fixed order of the models for one article and seed, independent of the order the result files were read in. */
export const blindOrder = (models: readonly string[], articleId: string, seed: string | number) =>
  [...models].sort().sort((a, b) => (sha(`${seed}:${articleId}:${a}`) < sha(`${seed}:${articleId}:${b}`) ? -1 : 1));

/**
 * One section per article that every model wrote (in the sample's order), the versions in a seeded order per article;
 * the key that names them is returned separately so the reader judges the text alone.
 */
export function writingSheet(files: readonly WritingResultFile[], seed: string | number) {
  const models = [...new Set(files.map((f) => f.model))].sort();
  if (models.length < 2 || models.length > LETTERS.length) throw new Error(`a sheet compares 2 to ${LETTERS.length} models, got ${models.length}`);
  const byModel = new Map(models.map((m) => [m, new Map<string, WritingResult>()]));
  for (const f of files) for (const c of f.cases) if (writtenCopy(c.copy)) byModel.get(f.model)!.set(`${c.articleId}@${c.revision}`, c);
  const order = [...new Set(files.flatMap((f) => f.cases.map((c) => `${c.articleId}@${c.revision}`)))];
  const complete = order.filter((k) => models.every((m) => byModel.get(m)!.has(k)));
  const key: Array<{ n: number; articleId: string; revision: number; versions: Record<string, string> }> = [];
  const lines = [
    "# 精选文字盲评表",
    "",
    `每篇有 ${models.length} 个版本（${LETTERS.slice(0, models.length).join("、")}），顺序每篇随机。看原题和来源，选出最好的一个；哪个有错（事实、数字、公司名、读不通）也写上。`,
    "",
  ];
  complete.forEach((k, i) => {
    const cases = models.map((m) => byModel.get(m)!.get(k)!);
    const c = cases[0]!;
    const ordered = blindOrder(models, c.articleId, seed);
    key.push({
      n: i + 1,
      articleId: c.articleId,
      revision: c.revision,
      versions: Object.fromEntries(ordered.map((m, j) => [LETTERS[j]!, m])),
    });
    lines.push(`## 第 ${i + 1} 篇`, "", `原题：${c.title}`, "", `来源：${c.sourceName}（${c.language ?? "未知语言"}） ${c.url}`, "");
    ordered.forEach((m, j) => {
      const copy = byModel.get(m)!.get(k)!.copy!;
      lines.push(`### ${LETTERS[j]}`, "", `标题：${copy.titleZh}`, "", `导读：${copy.summaryZh}`, "");
      if (copy.reasonZh) lines.push(`推荐理由：${copy.reasonZh}`, "");
    });
    lines.push(`最好：${LETTERS.slice(0, models.length).join(" / ")}　　有错的：`, "");
  });
  return { markdown: lines.join("\n"), key, missing: order.length - complete.length };
}

const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
/** Per model: what it cost, how long it took, how often it failed and how long and clean its copy is. No article text. */
export function writingSummary(files: readonly WritingResultFile[]) {
  const models = [...new Set(files.map((f) => f.model))].sort();
  return models.map((model) => {
    const cases = files.filter((f) => f.model === model).flatMap((f) => f.cases);
    const ok = cases.filter((c) => writtenCopy(c.copy));
    const calls = cases.reduce((s, c) => s + c.usage.calls, 0);
    const yuan = cases.reduce((s, c) => s + c.yuan, 0);
    const tokensIn = cases.reduce((s, c) => s + c.usage.tokensIn, 0);
    return {
      model,
      articles: cases.length,
      written: ok.length,
      failed: cases.length - ok.length,
      yuan: round(yuan),
      yuanPerArticle: ok.length ? round(yuan / ok.length) : null,
      cacheHit: tokensIn ? round(cases.reduce((s, c) => s + c.usage.cached, 0) / tokensIn, 3) : null,
      reasoningTokensPerCall: calls ? Math.round(cases.reduce((s, c) => s + c.usage.reasoning, 0) / calls) : null,
      secondsPerCall: calls ? round(cases.reduce((s, c) => s + c.usage.latencyMs, 0) / calls / 1000, 1) : null,
      titleChars: avg(ok.map((c) => [...c.copy!.titleZh].length)),
      summaryChars: avg(ok.map((c) => [...c.copy!.summaryZh].length)),
      wordingProblems: ok.reduce((s, c) => s + c.wordingProblems, 0),
    };
  });
}
export function renderWritingSummary(rows: ReturnType<typeof writingSummary>): string {
  const n = (v: number | null) => (v === null ? "—" : String(Math.round(v * 10) / 10));
  return [
    "# 精选文字比较：客观数字",
    "",
    "盲评前不要看这一页。费用按非高峰价从回执用量算出。",
    "",
    "| 模型 | 篇数 | 写成 | 失败 | 总费用（元） | 每篇（元） | 缓存命中 | 每次推理 token | 每次秒数 | 标题字数 | 导读字数 | 禁用词次数 |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.model} | ${r.articles} | ${r.written} | ${r.failed} | ${r.yuan} | ${r.yuanPerArticle ?? "—"} | ${r.cacheHit ?? "—"} | ${r.reasoningTokensPerCall ?? "—"} | ${r.secondsPerCall ?? "—"} | ${n(r.titleChars)} | ${n(r.summaryChars)} | ${r.wordingProblems} |`,
    ),
    "",
  ].join("\n");
}
