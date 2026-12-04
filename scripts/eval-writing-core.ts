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
 * DeepSeek's official pricing page (api-docs.deepseek.com/zh-cn/quick_start/pricing), off-peak column, checked
 * 2026-12-04. Peak is twice these. Check the page again before a run; `--price` overrides a row.
 */
export const OFF_PEAK_PRICES: Readonly<Record<string, Price>> = {
  "deepseek-flash": { miss: 1, hit: 0.02, out: 4 },
  "deepseek-flash-think": { miss: 1, hit: 0.02, out: 4 },
  "deepseek-v4-pro": { miss: 4.5, hit: 0.15, out: 13.5 },
};
export function parsePrice(text: string): Price {
  const parts = text.split(",").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) throw new RangeError("--price is miss,hit,out in CNY per million tokens");
  return { miss: parts[0]!, hit: parts[1]!, out: parts[2]! };
}
/** What one usage cost: uncached input at the miss rate, cached input at the hit rate, all output (reasoning included). */
export const usageYuan = (u: Pick<Usage, "tokensIn" | "tokensOut" | "cached">, p: Price) =>
  (Math.max(0, u.tokensIn - u.cached) * p.miss + Math.min(u.cached, u.tokensIn) * p.hit + u.tokensOut * p.out) / 1e6;

/** Before the first measurement: a long article's whole material uncached and a reasoning model's output. */
export const FIRST_CALL = { tokensIn: 16_000, tokensOut: 4_000, cached: 0 };

/**
 * One cap in yuan for the whole comparison: a call starts only while what was spent (every model's earlier results in
 * the folder included), what is in flight and one more call at the dearest size seen so far stay within the cap.
 */
export class YuanBudget {
  readonly cap: number;
  spent: number;
  private inFlight = 0;
  private largest: number;
  constructor(cap: number, prior: number, firstCall: number) {
    if (!Number.isFinite(cap) || cap <= 0) throw new RangeError("--yuan-cap must be a positive number");
    this.cap = cap;
    this.spent = prior;
    this.largest = firstCall;
  }
  reserve(): number | null {
    const size = this.largest;
    if (this.spent + this.inFlight + size > this.cap) return null;
    this.inFlight += size;
    return size;
  }
  settle(reserved: number, actual: number) {
    this.inFlight -= reserved;
    this.spent += actual;
    if (actual > this.largest) this.largest = actual;
  }
}

export interface WritingCopy {
  titleZh: string;
  summaryZh: string;
  reasonZh: string | null;
}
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
  priorYuan: number;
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
  for (const f of files) for (const c of f.cases) if (c.copy) byModel.get(f.model)!.set(`${c.articleId}@${c.revision}`, c);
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
    const ok = cases.filter((c) => c.copy);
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
