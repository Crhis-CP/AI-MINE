// TASK-0766 精选 writing comparison: the yuan cap and the blind sheet (pure), and, with an isolated database and a
// local DeepSeek stub, a draw of selected items and runs that call only the named model, stop at the cap, skip what a
// model already wrote and write no analysis.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { REPO_ROOT } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { emptyUsage } from "../scripts/eval-model-steps-core.ts";
import {
  OFF_PEAK_PRICES,
  parsePrice,
  usageYuan,
  writingSheet,
  writingSummary,
  YuanBudget,
  type WritingResult,
  type WritingResultFile,
} from "../scripts/eval-writing-core.ts";
import { boundEvaluationFixture } from "./bound-eval-fixture.ts";
import { stub, tag } from "./setup.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

const exec = promisify(execFile);
const dir = mkdtempSync(path.join(tmpdir(), "eval-writing-"));
after(async () => {
  rmSync(dir, { recursive: true, force: true });
  await stopBoss();
  await closeDb();
});

test("cost: uncached input at the miss rate, cached at the hit rate, output at the output rate", () => {
  const pro = OFF_PEAK_PRICES["deepseek-v4-pro"]!;
  assert.equal(usageYuan({ tokensIn: 10_000, cached: 4_000, tokensOut: 2_000 }, pro), (6_000 * 4.5 + 4_000 * 0.15 + 2_000 * 13.5) / 1e6);
  assert.deepEqual(parsePrice("1,0.02,4"), { miss: 1, hit: 0.02, out: 4 });
  assert.throws(() => parsePrice("1,2"), RangeError);
  const budget = new YuanBudget(0.25, 0.05, 0.1);
  const first = budget.reserve()!;
  assert.equal(budget.reserve(), 0.1, "0.05 spent + 0.1 in flight + 0.1 more fits 0.25");
  assert.equal(budget.reserve(), null);
  budget.settle(first, 0.12);
  assert.equal(Math.round(budget.spent * 100), 17);
  assert.throws(() => new YuanBudget(0, 0, 1), RangeError);
});

const result = (articleId: string, title: string, model: string): WritingResult => ({
  articleId,
  revision: 1,
  fingerprint: "f",
  title: `Original ${articleId}`,
  url: `https://example.invalid/${articleId}`,
  sourceName: "Source",
  language: "en",
  stored: { titleZh: "线上", summaryZh: "线上导读", reasonZh: null },
  copy: { titleZh: title, summaryZh: `${title}的导读`, reasonZh: "理由" },
  wordingProblems: model === "m2" ? 1 : 0,
  error: null,
  receiptIds: [],
  usage: { ...emptyUsage(), calls: 1, tokensIn: 1_000, cached: 500, tokensOut: 100, latencyMs: 2_000 },
  yuan: 0.01,
});
const file = (model: string, cases: WritingResult[]): WritingResultFile => ({
  format: "writing-bakeoff-result-v1",
  model,
  price: { miss: 1, hit: 0.02, out: 4 },
  stopReason: null,
  yuanCap: 1,
  priorYuan: 0,
  startedAt: "",
  finishedAt: "",
  cases,
});

test("the blind sheet names no model, keeps the article order and leaves out an article a model did not write", () => {
  const files = [
    file("m1", [result("a1", "一号甲", "m1"), result("a2", "二号甲", "m1"), result("a3", "三号甲", "m1")]),
    file("m2", [result("a1", "一号乙", "m2"), result("a2", "二号乙", "m2"), { ...result("a3", "三号乙", "m2"), copy: null }]),
  ];
  const { markdown, key, missing } = writingSheet(files, "seed");
  assert.equal(missing, 1);
  assert.deepEqual(
    key.map((k) => k.articleId),
    ["a1", "a2"],
  );
  assert.doesNotMatch(markdown, /m1|m2/);
  for (const k of key) assert.deepEqual(Object.values(k.versions).sort(), ["m1", "m2"]);
  // Each version letter shows the copy of the model the key names for it.
  const a1 = markdown.slice(markdown.indexOf("## 第 1 篇"), markdown.indexOf("## 第 2 篇"));
  const shownA = /### A\n\n标题：(\S+)/.exec(a1)![1];
  assert.equal(shownA, key[0]!.versions.A === "m1" ? "一号甲" : "一号乙");
  assert.deepEqual(writingSheet([...files].reverse(), "seed").key, key, "the order of the files does not change the sheet");
  assert.throws(() => writingSheet([files[0]!], "seed"), /2 to 5 models/);
  const [m1, m2] = writingSummary(files);
  assert.equal(m1!.written, 3);
  assert.equal(m2!.failed, 1);
  assert.equal(m2!.wordingProblems, 2);
  assert.equal(m1!.cacheHit, 0.5);
  assert.equal(m1!.secondsPerCall, 2);
});

// The provider stub listens on 127.0.0.1; executors' proxies must not route it.
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|EGRESS_PROXY_URL)$/i.test(name)));
const node = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  exec(process.execPath, args, { cwd: REPO_ROOT, env: { ...inherited, MODEL_CALLS_ENABLED: "true", ...env }, timeout: 60_000 });

test("draw takes selected items the content understanding wrote; run calls only the named model within one yuan cap and writes no analysis", async () => {
  const run = tag();
  const ids: string[] = [];
  for (const n of [1, 2, 3]) {
    const { analysisInput } = await boundEvaluationFixture({
      title: `writing-${n}-${run} copper mine expansion approved`,
      body: `writing-${n}-${run} received approval to expand its copper mine, adding 40,000 tonnes a year from 2027. `.repeat(6),
      source: `Writing source ${run}`,
      tier: "T2",
      kind: "rss",
      firstParty: false,
      publishedAt: new Date().toISOString(),
    });
    ids.push(analysisInput.id);
    await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, category, subjects, score, selected,
        title_zh, summary_zh, reason_zh, output)
      VALUES (${analysisInput.id}, ${analysisInput.revision}, 'model', 'deepseek-flash', 'v', 'pass', 'production', '{}', 70, true,
        ${`线上标题${n}`}, ${`线上导读${n}`}, null, ${sql.json({ writer: "understand" })})`;
  }
  // A selected item the summarizer wrote, and an unselected one, are not drawn.
  const other = await boundEvaluationFixture({
    title: `writing-other-${run} copper`,
    body: `writing-other-${run} copper mine news. `.repeat(20),
    source: `Writing source ${run}`,
    tier: "T2",
    kind: "rss",
    firstParty: false,
    publishedAt: new Date().toISOString(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, category, subjects, score, selected, title_zh, summary_zh, output)
    VALUES (${other.analysisInput.id}, ${other.analysisInput.revision}, 'model', 'deepseek-flash', 'v', 'pass', 'production', '{}', 70, true, '标题', '导读',
      ${sql.json({ writer: "summarize" })})`;

  const folder = path.join(dir, "run");
  const samples = path.join(folder, "samples.json");
  const drawn = await node(["scripts/eval-writing.ts", "draw", "--n", "100", "--out", samples]);
  const sample = JSON.parse(readFileSync(samples, "utf8"));
  const ours = sample.cases.filter((c: { articleId: string }) => ids.includes(c.articleId));
  assert.equal(ours.length, 3, drawn.stdout);
  assert.ok(!sample.cases.some((c: { articleId: string }) => c.articleId === other.analysisInput.id));
  assert.deepEqual(ours.map((c: { stored: { titleZh: string } }) => c.stored.titleZh).sort(), ["线上标题1", "线上标题2", "线上标题3"]);
  // Only our items in this run's sample, so the stub sees exactly them, in id order.
  sample.cases = ours.sort((a: { articleId: string }, b: { articleId: string }) => (a.articleId < b.articleId ? -1 : 1));
  writeFileSync(samples, JSON.stringify(sample));

  const models: string[] = [];
  const provider = await stub((_hit, req) => {
    const body = JSON.parse(req.body);
    models.push(body.model);
    return {
      model: body.model,
      choices: [
        {
          message: {
            content: JSON.stringify({
              itemType: "project_development",
              authorRole: "relayer",
              tags: [],
              editorialJudgment: "值得看",
              titleZh: `${body.model} 写的标题`,
              summaryZh: `${body.model} 写的导读：铜矿扩建获批，每年增加 40,000 吨。`,
            }),
          },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 10_000, completion_tokens: 2_000, prompt_tokens_details: { cached_tokens: 0 } },
    };
  });
  const env = { DEEPSEEK_BASE_URL: `${provider.url}/v1`, DEEPSEEK_API_KEY: "test-key" };
  try {
    Object.assign(process.env, env);
    await installUsageFixtureForModel("deepseek-v4-pro");
    await installUsageFixtureForModel("deepseek-flash");
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ANY(${ids}::text[])`;
    // Pro at 0.072 yuan a call (10 000 uncached in, 2 000 out); the first estimate is 0.126. With a 0.25 cap two calls
    // fit (0 + 0.126, then 0.072 + 0.126); a third would reach 0.144 + 0.126.
    const first = await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "0.25"], env);
    assert.equal(provider.hits(), 2, first.stdout);
    assert.deepEqual(models, ["deepseek-v4-pro", "deepseek-v4-pro"]);
    const resultFile = readdirSync(folder).find((f) => f.startsWith("writing-deepseek-v4-pro-"))!;
    const written = JSON.parse(readFileSync(path.join(folder, resultFile), "utf8"));
    assert.equal(written.stopReason, "yuan_cap");
    assert.equal(written.cases.length, 2);
    assert.equal(written.cases[0].copy?.titleZh, "deepseek-v4-pro 写的标题", written.cases[0].error);
    assert.equal(Math.round(written.cases[0].yuan * 1e6), 72_000);
    const after = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ANY(${ids}::text[])`;
    assert.equal(after[0]!.n, before[0]!.n, "no analysis is written");
    const receipts = await sql<{ purpose: string | null }[]>`
      SELECT request->>'usage_purpose' AS purpose FROM receipts WHERE id = ANY(${written.cases.flatMap((c: { receiptIds: number[] }) => c.receiptIds)}::bigint[])`;
    assert.equal(receipts.length, 2);
    assert.ok(receipts.every((r) => r.purpose === "evaluation"));

    // The cap covers the folder's earlier spend: no room for another pro call.
    const again = await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "0.25"], env);
    assert.equal(provider.hits(), 2, again.stdout);
    // A larger cap writes only the article pro has not written yet.
    await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "1"], env);
    assert.equal(provider.hits(), 3);
    await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-flash", "--sample", samples, "--yuan-cap", "1"], env);
    assert.equal(provider.hits(), 6);
    assert.deepEqual(models.slice(3), ["deepseek-flash", "deepseek-flash", "deepseek-flash"]);

    const sheet = await node(["scripts/eval-writing.ts", "sheet", "--results", folder]);
    assert.match(sheet.stdout, /3 articles, 0 left out/);
    const markdown = readFileSync(path.join(folder, "sheet.md"), "utf8");
    assert.match(markdown, /写的标题/);
    assert.doesNotMatch(markdown.replace(/deepseek-(v4-pro|flash) 写的/g, ""), /deepseek/, "only the stub's copy names a model");
    const key = JSON.parse(readFileSync(path.join(folder, "sheet-key.json"), "utf8"));
    assert.equal(key.length, 3);
    assert.match(readFileSync(path.join(folder, "summary.md"), "utf8"), /\| deepseek-v4-pro \| 3 \| 3 \| 0 \| 0\.216 \|/);
  } finally {
    await provider.close();
  }
});
