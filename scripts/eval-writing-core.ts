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
  // A long run of digits passes the format yet reads as Infinity.
  if (![miss, hit, out].every(Number.isFinite)) throw new RangeError("--price is miss,hit,out in CNY per million tokens");
  // The bound prices every input token at the miss rate, so a cache hit may not cost more than a miss.
  if (hit > miss) throw new RangeError("--price: the cache-hit price is above the miss price");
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
/**
 * The request tag of a comparison, a run model and a price: both go into every receipt's logical key, so each attempt
 * carries the model it was run as and the price it was reserved at, wherever the sample or result files are later copied.
 * `tool` names the comparison script the tag belongs to.
 */
export function pricedTag(comparison: string, runModel: string, p: Price, tool = "eval-writing") {
  if (!/^[\w.-]+$/.test(runModel)) throw new Error(`model key ${runModel} cannot go into a request tag`);
  return `${tool}-${comparison}-${runModel}-p${p.miss}_${p.hit}_${p.out}`;
}
/**
 * The run model and price a receipt's logical key carries for this comparison, or null when it carries none readable.
 * `suffix` is what follows the tag in the key (the analysis steps append their own name).
 */
export function keyTag(logicalKey: string, comparison: string, tool = "eval-writing", suffix = ":understand"): { runModel: string; price: Price } | null {
  const m = new RegExp(`:${tool}-${comparison}-([\\w.-]+)-p([^_:]+)_([^_:]+)_([^_:]+)${suffix}$`).exec(logicalKey);
  if (!m) return null;
  const [miss, hit, out] = m.slice(2).map(Number) as [number, number, number];
  return [miss, hit, out].every((n) => Number.isFinite(n) && n >= 0) && hit <= miss ? { runModel: m[1]!, price: { miss, hit, out } } : null;
}
/** One provider attempt of this comparison, as receipt_attempts records it, with the bounds recorded at sending. */
export interface LedgerAttempt {
  /** The run model and price its receipt's key carries (keyTag); null when the key carries none this comparison can read. */
  tagged: { runModel: string; price: Price } | null;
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
/** The comparison's spend: what finished attempts billed, and the most the others can still bill. */
export interface LedgerSpend {
  settled: number;
  unsettled: number;
  total: number;
  /** The same, by the model key each request was run as. */
  byModel: Record<string, { settled: number; unsettled: number }>;
}
/**
 * What the comparison has spent, from every attempt the receipts hold for it (any process, any earlier run), each at
 * the price its own receipt carries. A finished attempt with a whole usage counts at it, at the peak price when its time from
 * start to finish touched the provider's peak hours. Any other (pending, unknown, without usage or with part of it)
 * keeps holding what was reserved when it was sent, the most its own request could cost at the peak price, from the
 * bounds recorded then: neither the clock, a later revision of the material nor a restart shrinks it; only a whole
 * usage releases the difference. An attempt without a price or without recorded bounds stops the run.
 */
export function ledgerYuan(attempts: readonly LedgerAttempt[], isPeak: (at: Date) => boolean): LedgerSpend {
  let settled = 0,
    unsettled = 0;
  const byModel: LedgerSpend["byModel"] = {};
  for (const a of attempts) {
    if (!a.tagged) throw new Error(`有一次 ${a.model ?? "未知模型"} 的请求读不出价格，不能核算这个比较已花的钱`);
    const p = a.tagged.price;
    byModel[a.tagged.runModel] ??= { settled: 0, unsettled: 0 };
    const row = byModel[a.tagged.runModel]!;
    const usage = a.finished_at ? settledUsage(a) : null;
    if (usage) {
      const factor = touchesPeak(new Date(a.started_at), new Date(a.finished_at!), isPeak) ? PEAK_FACTOR : 1;
      const yuan = factor * usageYuan(usage, p);
      settled += yuan;
      row.settled += yuan;
      continue;
    }
    if (!a.bounds || !count(a.bounds.input_tokens) || !count(a.bounds.output_tokens))
      throw new Error("有一次请求没有发出时记下的上界，不能核算这个比较已花的钱");
    const held = PEAK_FACTOR * callBound(a.bounds.input_tokens, a.bounds.output_tokens, p);
    unsettled += held;
    row.unsettled += held;
  }
  return { settled, unsettled, total: settled + unsettled, byModel };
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
  /** Of spentAfter, what finished attempts billed (known), and what the unfinished still hold at their most. */
  settledAfter: number | null;
  unsettledAfter: number | null;
  /** The same by run model, as the receipts stood when this run ended (the summary takes the latest run's). */
  byModelAfter: LedgerSpend["byModel"] | null;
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
/**
 * One row per model. The cost is the model's in the latest receipts any run read (the last finished run's ledger):
 * what settled, plus what unfinished requests still hold; without such a run, the sum of what each article added when
 * it ran.
 */
export function writingSummary(files: readonly WritingResultFile[]) {
  const ledger = lastLedger(files);
  const models = [...new Set(files.map((f) => f.model))].sort();
  return models.map((model) => {
    const cases = files.filter((f) => f.model === model).flatMap((f) => f.cases);
    const ok = cases.filter((c) => writtenCopy(c.copy));
    const calls = cases.reduce((s, c) => s + c.usage.calls, 0);
    const fromLedger = ledger?.byModel?.[model] ?? (ledger?.byModel ? { settled: 0, unsettled: 0 } : null);
    const yuan = fromLedger ? fromLedger.settled + fromLedger.unsettled : cases.reduce((s, c) => s + c.yuan, 0);
    const tokensIn = cases.reduce((s, c) => s + c.usage.tokensIn, 0);
    return {
      model,
      articles: cases.length,
      written: ok.length,
      failed: cases.length - ok.length,
      yuan: round(yuan),
      unsettled: fromLedger ? round(fromLedger.unsettled) : null,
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
/**
 * Why the last finished run's ledger cannot stand for the comparison, or null when it can: there is none, or a run
 * started after it (one interrupted, say, whose articles and requests that ledger never saw).
 */
export function ledgerGap(files: readonly WritingResultFile[]): string | null {
  const ledger = lastLedger(files);
  if (!ledger) return "还没有跑完的运行，回执还没核过账";
  const later = files.filter((f) => f.startedAt > ledger.at);
  return later.length ? `最后一次核账（${ledger.at}）之后又开始了 ${later.length} 次运行，可能中断了` : null;
}
/** The comparison's spend as the last finished run read it from the receipts, for the summary page. */
export function lastLedger(files: readonly WritingResultFile[]) {
  const last = files
    .filter((f) => f.finishedAt && f.settledAfter !== null && f.unsettledAfter !== null)
    .sort((a, b) => (a.finishedAt! < b.finishedAt! ? -1 : 1))
    .at(-1);
  return last
    ? { settled: last.settledAfter!, unsettled: last.unsettledAfter!, byModel: last.byModelAfter ?? null, cap: last.yuanCap, at: last.finishedAt! }
    : null;
}
export function renderWritingSummary(rows: ReturnType<typeof writingSummary>, ledger: ReturnType<typeof lastLedger> = null): string {
  const n = (v: number | null) => (v === null ? "—" : String(Math.round(v * 10) / 10));
  return [
    "# 精选文字比较：客观数字",
    "",
    "盲评前不要看这一页。费用按最新一次运行读到的回执、每次请求自己的价格算：已结算的按用量，没结算的按高峰价上界占用。",
    "",
    ledger
      ? `整个比较按回执（${ledger.at}）：已结算 ${round(ledger.settled)} 元；还没结算的请求最多 ${round(ledger.unsettled)} 元（按高峰价上界占用）；上限 ${ledger.cap} 元。`
      : "整个比较的回执核账：没有跑完的运行。",
    "",
    "| 模型 | 篇数 | 写成 | 失败 | 总费用（元） | 其中未结占用（元） | 每篇（元） | 缓存命中 | 每次推理 token | 每次秒数 | 标题字数 | 导读字数 | 禁用词次数 |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.model} | ${r.articles} | ${r.written} | ${r.failed} | ${r.yuan} | ${r.unsettled ?? "—"} | ${r.yuanPerArticle ?? "—"} | ${r.cacheHit ?? "—"} | ${r.reasoningTokensPerCall ?? "—"} | ${r.secondsPerCall ?? "—"} | ${n(r.titleChars)} | ${n(r.summaryChars)} | ${r.wordingProblems} |`,
    ),
    "",
  ].join("\n");
}
