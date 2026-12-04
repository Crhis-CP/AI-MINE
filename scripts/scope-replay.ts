// Read-only replay of the rule layer in front of the model prefilter (TASK-0786): runs
// packages/backend/src/pipeline/scope/rules.ts over the articles the model prefilter judged in the last N days and
// counts, rule by rule, how often the rule's block agrees with the model's stored verdict. It writes no row, calls no
// model and imports no model client; everything runs in one read-only transaction. Runbook: docs/runbooks/scope-replay.md.
//   docker compose exec -T api node scripts/scope-replay.ts [--days 14] [--out <dir>]
// Prints counts only. The disagreements (rule blocks the model passed or left unknown: public titles, source names,
// the model's label and reason) go to <out>/scope-replay-<time>/report.{md,json}, by default under the temp directory.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { closeDb, initializeDb, sql, type Sql, type Tx } from "@amp/backend/db";
import { wilson } from "../packages/backend/src/pipeline/accuracy/metrics.ts";
import { BODY_HEAD_CHARS, SCOPE_RULES_VERSION, type ScopeRule, scopeVerdict } from "../packages/backend/src/pipeline/scope/rules.ts";

export type ModelLabel = "PASS" | "BLOCK" | "UNKNOWN";
export interface ReplayRow {
  article_id: string;
  label: ModelLabel;
  reason: string | null;
  source_name: string;
  title: string;
  excerpt: string | null;
  body_head: string | null;
  /** The article changed after this verdict: the stored material is not what the model judged, so it is not replayed. */
  stale?: boolean;
}

export interface RuleTally {
  rule: ScopeRule;
  blocks: number;
  modelBlock: number;
  modelPass: number;
  modelUnknown: number;
  /** Share of this rule's blocks the model also blocked, with its one-sided 95% Wilson bounds. */
  agreement: { rate: number; lower: number; upper: number };
}

export interface ScopeReplayReport {
  version: string;
  generatedAt: string;
  windowDays: number;
  judged: number;
  /** Verdicts left out because the article was revised after them (counted, never replayed against newer material). */
  stale: number;
  byLabel: Record<ModelLabel, number>;
  rules: RuleTally[];
  /** Model calls the rules would have saved: every rule block is one prefilter request not made. */
  savedCalls: number;
  /** Rule blocks the model did not block: the cases that would become false blocks (E1) if the rule were switched on. */
  disagreements: ReplayCase[];
  /**
   * A fixed sample (by hash of the article id, at most AGREED_SAMPLE per rule) of the rule blocks the model blocked too.
   * Agreeing with the model is not being right: both can block an in-scope article, so these are judged as well, and a
   * rule's false-block rate is estimated over both strata (disagreements judged in full, agreements by this sample).
   */
  agreedSample: ReplayCase[];
}

export interface ReplayCase {
  articleId: string;
  rule: ScopeRule;
  label: ModelLabel;
  reason: string | null;
  source: string;
  title: string;
}

/** Agreed blocks sampled per rule: 300 clean cases bound a stratum's false-block rate under 1% (one-sided 95%). */
export const AGREED_SAMPLE = 300;
const sampleKey = (articleId: string) => createHash("sha256").update(articleId).digest("hex");

const RULES: ScopeRule[] = ["general-department", "adjacent-department", "routine-admin"];

/** The tallies, pure, so the test can hold them against fixtures without a database. */
export function tallyScope(rows: Iterable<ReplayRow>, meta: { generatedAt: string; windowDays: number }): ScopeReplayReport {
  const byLabel: Record<ModelLabel, number> = { PASS: 0, BLOCK: 0, UNKNOWN: 0 };
  const counts = new Map(RULES.map((rule) => [rule, { blocks: 0, modelBlock: 0, modelPass: 0, modelUnknown: 0 }]));
  const disagreements: ReplayCase[] = [];
  const agreed = new Map<ScopeRule, { key: string; c: ReplayCase }[]>(RULES.map((rule) => [rule, []]));
  let judged = 0;
  let stale = 0;
  for (const row of rows) {
    if (row.stale) {
      stale++;
      continue;
    }
    judged++;
    byLabel[row.label]++;
    const v = scopeVerdict({ sourceName: row.source_name, title: row.title, excerpt: row.excerpt, body: row.body_head });
    if (v.verdict !== "block") continue;
    const c = counts.get(v.rule)!;
    c.blocks++;
    const one: ReplayCase = { articleId: row.article_id, rule: v.rule, label: row.label, reason: row.reason, source: row.source_name, title: row.title };
    if (row.label === "BLOCK") {
      c.modelBlock++;
      agreed.get(v.rule)!.push({ key: sampleKey(row.article_id), c: one });
    } else {
      if (row.label === "PASS") c.modelPass++;
      else c.modelUnknown++;
      disagreements.push(one);
    }
  }
  const agreedSample = RULES.flatMap((rule) =>
    agreed
      .get(rule)!
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, AGREED_SAMPLE)
      .map((x) => x.c),
  );
  const rules = RULES.map((rule) => {
    const c = counts.get(rule)!;
    const { rate, lower, upper } = wilson(c.modelBlock, c.blocks);
    return { rule, ...c, agreement: { rate, lower, upper } };
  });
  return {
    version: SCOPE_RULES_VERSION,
    ...meta,
    judged,
    stale,
    byLabel,
    rules,
    savedCalls: rules.reduce((sum, r) => sum + r.blocks, 0),
    disagreements,
    agreedSample,
  };
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

export function summaryLines(r: ScopeReplayReport): string[] {
  return [
    `规则层预筛回放（${r.version}，只读事务：是，生成于 ${r.generatedAt}，近 ${r.windowDays} 天）`,
    `模型预筛判过：${r.judged} 篇（PASS ${r.byLabel.PASS}、BLOCK ${r.byLabel.BLOCK}、UNKNOWN ${r.byLabel.UNKNOWN}）${r.stale ? `；判定后稿件又改过、不回放 ${r.stale} 篇` : ""}`,
    ...r.rules.map(
      (t) =>
        `  ${t.rule}：规则挡 ${t.blocks}，模型也挡 ${t.modelBlock}，模型放 ${t.modelPass}，模型 UNKNOWN ${t.modelUnknown}；` +
        `一致 ${t.blocks ? pct(t.agreement.rate) : "—"}（95% 下界 ${t.blocks ? pct(t.agreement.lower) : "—"}）`,
    ),
    `合计可省预筛调用：${r.savedCalls}（占判过的 ${r.judged ? pct(r.savedCalls / r.judged) : "—"}）；不一致 ${r.disagreements.length} 篇、共同挡下抽查 ${r.agreedSample.length} 篇，标题见报告（不公开）`,
    "  一致只是和模型比，不是准确率：要两方按手册判过不一致的全部和共同挡下的抽样，才能算误挡率",
  ];
}

const cell = (text: string) => text.replace(/[|\r\n]+/g, " ");
const tableRows = (cases: ReplayCase[]) =>
  cases.map((d) => `| ${d.articleId} | ${d.rule} | ${d.label} | ${cell(d.source)} | ${cell(d.title)} | ${cell(d.reason ?? "")} |`);

/** The detailed report: titles of unpublished articles and the model's free-text reasons, so it never goes on a public page. */
export function renderReport(r: ScopeReplayReport): string {
  const head = ["| 稿件 | 规则 | 模型 | 信源 | 标题 | 模型理由 |", "| --- | --- | --- | --- | --- | --- |"];
  return [
    "# 规则层预筛回放",
    "",
    ...summaryLines(r).map((line) => `    ${line}`),
    "",
    "内部材料：含未发布稿的标题和模型理由，只走私下渠道，不贴公开看板。",
    "",
    "## 规则挡下、模型没挡的稿（全部）",
    "",
    ...head,
    ...tableRows(r.disagreements),
    "",
    `## 规则和模型都挡下的稿（每条规则按稿件编号哈希固定抽 ${AGREED_SAMPLE} 篇）`,
    "",
    ...head,
    ...tableRows(r.agreedSample),
    "",
  ].join("\n");
}

/** Runs `read` in a transaction PostgreSQL itself refuses to write in, each query bounded (as scripts/eval-replay.ts). */
function readOnly<T>(db: Sql, read: (tx: Tx) => Promise<T>): Promise<T> {
  return db.begin(async (tx) => {
    await tx`SET TRANSACTION READ ONLY`;
    await tx`SET LOCAL statement_timeout = '120s'`;
    await tx`SET LOCAL lock_timeout = '2s'`;
    await tx`SET LOCAL idle_in_transaction_session_timeout = '60s'`;
    return read(tx);
  }) as Promise<T>;
}

/**
 * The latest prefilter verdict of every article judged in [since, now), with what the rule layer reads. Only judgements
 * that carry a prefilter answer count (a judgement written before any prefilter request has none).
 */
export async function runScopeReplay(db: Sql, opts: { days: number; now?: Date }): Promise<ScopeReplayReport> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.days * 86_400_000);
  return readOnly(db, async (tx) => {
    const [{ read_only } = { read_only: "" }] = await tx<{ read_only: string }[]>`SELECT current_setting('transaction_read_only') AS read_only`;
    if (read_only !== "on") throw new Error("scope replay: the transaction is not read-only; nothing read");
    const rows = await tx<ReplayRow[]>`
      SELECT j.article_id, j.label, j.reason, s.name AS source_name, ar.title, ar.excerpt, left(ar.body_text, ${BODY_HEAD_CHARS}) AS body_head,
        ar.revision <> j.input_revision AS stale
      FROM (
        SELECT DISTINCT ON (a.article_id) a.article_id, a.input_revision, a.output->'prefilter'->>'label' AS label, a.output->'prefilter'->>'reason' AS reason
        FROM analyses a
        WHERE a.created_at >= ${since} AND a.created_at < ${now} AND jsonb_typeof(a.output->'prefilter') = 'object'
        ORDER BY a.article_id, a.input_revision DESC, a.id DESC
      ) j
      JOIN articles ar ON ar.id = j.article_id
      JOIN sources s ON s.id = ar.source_id
      WHERE j.label IN ('PASS', 'BLOCK', 'UNKNOWN')`;
    return tallyScope(rows, { generatedAt: now.toISOString(), windowDays: opts.days });
  });
}

async function main() {
  const { values } = parseArgs({ options: { days: { type: "string", default: "14" }, out: { type: "string" } } });
  const days = Number(values.days);
  if (!Number.isInteger(days) || days < 1 || days > 45) {
    console.error("usage: scope-replay.ts [--days 1..45] [--out <dir>]; nothing read");
    process.exit(2);
  }
  await initializeDb("api");
  try {
    const report = await runScopeReplay(sql, { days });
    const dir = path.join(path.resolve(values.out ?? path.join(tmpdir(), "aimine-eval")), `scope-replay-${report.generatedAt.replace(/[:.]/g, "-")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(path.join(dir, "report.md"), renderReport(report));
    console.log([...summaryLines(report), `报告：${dir}/report.{md,json}`].join("\n"));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
