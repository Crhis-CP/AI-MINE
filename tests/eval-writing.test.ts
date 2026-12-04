// TASK-0766 精选 writing comparison: the yuan cap and the blind sheet (pure), and, with an isolated database and a
// local DeepSeek stub, a draw of selected items and runs that call only the named model, stop at the cap, skip what a
// model already wrote and write no analysis.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { REPO_ROOT } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { isProviderPeak, outputAllowance } from "@amp/backend/providers/llm";
import { emptyUsage } from "../scripts/eval-model-steps-core.ts";
import {
  callBound,
  keyTag,
  ledgerGap,
  ledgerYuan,
  OFF_PEAK_PRICES,
  parsePrice,
  parseYuanCap,
  pricedTag,
  requestBytesOf,
  touchesPeak,
  usageYuan,
  writingSheet,
  writingSummary,
  writtenCopy,
  type WritingResult,
  type WritingResultFile,
} from "../scripts/eval-writing-core.ts";
import { upsertMaterial } from "@amp/backend/content/materials";
import { loadAnalyzeInput, UNDERSTAND_MAX_TOKENS } from "@amp/backend/editorial/analyze";
import { SHARED_ANALYSIS_SYSTEM, sharedMaterial } from "../packages/backend/src/editorial/analysis-layout.ts";
import { UNDERSTAND_SYSTEM, understandUser } from "../packages/backend/src/editorial/writing.ts";
import { boundEvaluationFixture } from "./bound-eval-fixture.ts";
import { DROP_RESPONSE, stub, tag } from "./setup.ts";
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
  assert.throws(() => parsePrice("1,,4"), RangeError, "an empty field is not a zero price");
  assert.throws(() => parsePrice("1,0.02,Infinity"), RangeError);
  assert.throws(() => parsePrice(`1,0.02,${"9".repeat(320)}`), RangeError, "digits that read as Infinity");
  assert.throws(() => parsePrice("1,2,4"), /cache-hit/, "the bound prices input at the miss rate");
  assert.equal(parseYuanCap("3"), 3);
  for (const bad of ["Infinity", "", "0", "-1", "1e9999", "3 yuan", undefined]) assert.throws(() => parseYuanCap(bad), RangeError, String(bad));
  assert.equal(callBound(1_000, 16_384, pro), (1_000 * 4.5 + 16_384 * 13.5) / 1e6);
  assert.equal(requestBytesOf(["ab", "中\n"]), 4 + 7 + 16_384, "UTF-8 bytes as the JSON body carries them, escapes included");
  // The ledger: a finished attempt with a whole usage at it; anything else at the bounds recorded when it was sent.
  // Each request's price rides in its receipt's key.
  const tagged = `article:a@1:${pricedTag("0123456789abcdef", "deepseek-v4-pro", pro)}:understand`;
  assert.deepEqual(keyTag(tagged, "0123456789abcdef"), { runModel: "deepseek-v4-pro", price: pro });
  assert.equal(keyTag(tagged, "fedcba9876543210"), null, "another comparison's request");
  assert.equal(keyTag(tagged.replace("_0.15_", "_9_"), "0123456789abcdef"), null, "a hit price above the miss price");
  assert.throws(() => pricedTag("0123456789abcdef", "a:b", pro), /request tag/);
  const bounds = { input_tokens: 1_000, output_tokens: 16_384 };
  const most = callBound(1_000, 16_384, pro);
  const settled = {
    tagged: { runModel: "deepseek-v4-pro", price: pro } as { runModel: string; price: typeof pro } | null,
    model: "deepseek-v4-pro",
    status: "received",
    usage: { prompt_tokens: 10_000, completion_tokens: 2_000 } as Record<string, unknown> | null,
    bounds,
    started_at: "2026-12-05T12:00:00Z",
    finished_at: "2026-12-05T12:00:30Z" as string | null,
  };
  const total = (attempts: Parameters<typeof ledgerYuan>[0]) => Math.round(ledgerYuan(attempts, isProviderPeak).total * 1e6);
  // Saturday: no peak hours.
  assert.equal(total([settled]), 72_000);
  assert.equal(total([{ ...settled, usage: { ...settled.usage, prompt_cache_hit_tokens: 4_000 } }]), 54_600);
  // A finished attempt that touched peak hours (Friday 06:00 UTC) counts at the peak price.
  const friday = { ...settled, started_at: "2026-12-04T05:59:59Z", finished_at: "2026-12-04T06:00:30Z" };
  assert.equal(total([friday]), 2 * 72_000);
  assert.equal(total([{ ...friday, finished_at: "2026-12-04T05:59:59.900Z" }]), 72_000);
  // An unfinished one holds what was reserved at sending, the most at the peak price, whatever the hour (Codex review of
  // #628: six unknowns of 12 000 in and 16 384 out held 1.651 yuan at 05:30 and 3.302 at 06:01).
  const unknowns = Array.from({ length: 6 }, () => ({
    ...friday,
    status: "unknown",
    usage: null,
    finished_at: null,
    bounds: { input_tokens: 12_000, output_tokens: 16_384 },
  }));
  const held = ledgerYuan(unknowns, isProviderPeak);
  assert.equal(Math.round(held.unsettled * 1e6), Math.round(6 * 2 * callBound(12_000, 16_384, pro) * 1e6));
  assert.equal(held.settled, 0);
  assert.deepEqual(
    ledgerYuan(unknowns, () => false),
    held,
    "the clock does not change what an unfinished attempt holds",
  );
  assert.deepEqual(
    ledgerYuan(unknowns, () => true),
    held,
  );
  // A late whole answer releases the difference: settled at its usage.
  const mixed = ledgerYuan([settled, { ...settled, status: "pending", usage: null }], isProviderPeak);
  assert.equal(Math.round(mixed.settled * 1e6), 72_000);
  assert.equal(mixed.unsettled, 2 * most);
  assert.equal(touchesPeak(new Date("2026-12-04T04:00:00Z"), new Date("2026-12-04T05:59:59Z"), isProviderPeak), false);
  assert.equal(touchesPeak(new Date("2026-12-04T03:59:00Z"), new Date("2026-12-04T05:00:00Z"), isProviderPeak), true);
  for (const odd of [
    { ...settled, status: "pending" },
    { ...settled, status: "unknown" },
    { ...settled, usage: null },
    { ...settled, status: "failed", usage: {} },
    // Input alone is not a settled usage: the output could have been the whole allowance (Codex review of #628).
    { ...settled, usage: { prompt_tokens: 1_000 } },
    { ...settled, usage: { prompt_tokens: 1_000, completion_tokens: -1 } },
    { ...settled, usage: { prompt_tokens: 1_000, completion_tokens: 2.5 } },
    { ...settled, usage: { prompt_tokens: 1_000, completion_tokens: 10, prompt_cache_hit_tokens: 1_001 } },
  ])
    assert.equal(ledgerYuan([odd], isProviderPeak).total, 2 * most, JSON.stringify(odd.usage));
  assert.throws(() => ledgerYuan([{ ...settled, status: "unknown", bounds: null }], isProviderPeak), /上界/);
  assert.throws(() => ledgerYuan([{ ...settled, tagged: null }], isProviderPeak), /读不出价格/);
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
  spentBefore: 0,
  spentAfter: 0,
  settledAfter: 0,
  unsettledAfter: 0,
  byModelAfter: null,
  startedAt: "",
  finishedAt: "",
  cases,
});

test("the blind sheet names no model, keeps the article order and leaves out an article a model did not write", () => {
  const files = [
    file("m1", [result("a1", "一号甲", "m1"), result("a2", "二号甲", "m1"), result("a3", "三号甲", "m1")]),
    file("m2", [result("a1", "一号乙", "m2"), result("a2", "二号乙", "m2"), { ...result("a3", "三号乙", "m2"), copy: null }]),
  ];
  // A copy the identity guard emptied is not written: it is left out of the sheet and counted as failed.
  files[0]!.cases.push({ ...result("a4", "", "m1") }, { ...result("a5", "五号甲", "m1"), copy: { titleZh: "五号甲", summaryZh: " ", reasonZh: null } });
  files[1]!.cases.push(result("a4", "四号乙", "m2"), result("a5", "五号乙", "m2"));
  assert.equal(writtenCopy({ titleZh: "", summaryZh: "x", reasonZh: null }), false);
  const { markdown, key, missing } = writingSheet(files, "seed");
  assert.equal(missing, 3);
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
  assert.equal(m1!.failed, 2);
  assert.equal(m2!.failed, 1);
  assert.equal(m2!.wordingProblems, 4);
  assert.equal(m1!.cacheHit, 0.5);
  assert.equal(m1!.secondsPerCall, 2);
  assert.equal(m1!.yuan, 0.05, "without a ledger, what each article added when it ran");
  // With one, the latest ledger by model: a hold that settled later shows at its settled amount (Codex review of #628).
  const later = {
    ...files[0]!,
    cases: [],
    finishedAt: "2026-12-05T13:00:00Z",
    settledAfter: 0.27,
    unsettledAfter: 0,
    byModelAfter: { m1: { settled: 0.27, unsettled: 0 } },
  };
  const earlier = { ...later, finishedAt: "2026-12-05T12:00:00Z", byModelAfter: { m1: { settled: 0, unsettled: 0.550368 } } };
  const [n1, n2] = writingSummary([...files, later, earlier]);
  assert.equal(n1!.yuan, 0.27);
  assert.equal(n1!.unsettled, 0);
  assert.equal(n2!.yuan, 0, "a model with no request in the ledger cost nothing");
  // A run started after the last ledger (interrupted with articles written) keeps the sheet from being made.
  assert.match(ledgerGap(files)!, /还没有跑完/);
  assert.equal(ledgerGap([...files.map((f) => ({ ...f, startedAt: "2026-12-05T11:00:00Z" })), later, earlier]), null);
  assert.match(ledgerGap([later, { ...files[1]!, startedAt: "2026-12-05T13:30:00Z", finishedAt: null }])!, /之后又开始了 1 次运行/);
});

// The provider stub listens on 127.0.0.1; executors' proxies must not route it.
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|EGRESS_PROXY_URL)$/i.test(name)));
/** Shifts the run's peak-hour clock so that now reads as `at` (isolated test databases only). */
const shiftTo = (at: string) => String(Date.parse(at) - Date.now());
// Runs judge peak hours by the clock whatever OFF_PEAK_DEFERRAL says, so they run on a Saturday unless a test says otherwise.
const node = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  exec(process.execPath, args, {
    cwd: REPO_ROOT,
    env: { ...inherited, MODEL_CALLS_ENABLED: "true", EVAL_WRITING_CLOCK_SHIFT_MS: shiftTo("2026-12-05T12:00:00Z"), ...env },
    timeout: 60_000,
  });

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
  let withUsage = true;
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
      ...(withUsage ? { usage: { prompt_tokens: 10_000, completion_tokens: 2_000, prompt_tokens_details: { cached_tokens: 0 } } } : {}),
    };
  });
  const env = { DEEPSEEK_BASE_URL: `${provider.url}/v1`, DEEPSEEK_API_KEY: "test-key" };
  try {
    Object.assign(process.env, env);
    await installUsageFixtureForModel("deepseek-v4-pro");
    await installUsageFixtureForModel("deepseek-flash");
    const before = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ANY(${ids}::text[])`;
    // The most one request can cost, as the run computes it: the request's bytes as uncached tokens, full output.
    const bytes = await Promise.all(
      ids.map(async (id) => {
        const input = (await loadAnalyzeInput(id))!;
        return requestBytesOf([SHARED_ANALYSIS_SYSTEM, sharedMaterial(input).text, UNDERSTAND_SYSTEM, understandUser(input)]);
      }),
    );
    const worst = (p: { miss: number; hit: number; out: number }) => callBound(Math.max(...bytes), UNDERSTAND_MAX_TOKENS, p);
    const pro = OFF_PEAK_PRICES["deepseek-v4-pro"]!,
      flash = OFF_PEAK_PRICES["deepseek-flash"]!;
    // Pro bills 0.072 yuan a call here (10 000 uncached in, 2 000 out). A request goes only if what the receipts show
    // spent plus its own most at the peak price fits: the first (0 + 2 most) and the second (0.072 + 2 most) fit; the
    // third (0.144 + 2 most) not.
    const cap = (0.072 + 2 * worst(pro) + 0.0005).toFixed(6);
    const first = await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", cap], env);
    assert.equal(provider.hits(), 2, first.stdout);
    assert.deepEqual(models, ["deepseek-v4-pro", "deepseek-v4-pro"]);
    const resultFile = readdirSync(folder).find((f) => f.startsWith("writing-deepseek-v4-pro-"))!;
    const written = JSON.parse(readFileSync(path.join(folder, resultFile), "utf8"));
    assert.equal(written.stopReason, "yuan_cap");
    assert.equal(written.cases.length, 2);
    assert.equal(written.cases[0].copy?.titleZh, "deepseek-v4-pro 写的标题", written.cases[0].error);
    assert.equal(Math.round(written.cases[0].yuan * 1e6), 72_000);
    assert.equal(Math.round(written.spentAfter * 1e6), 144_000, "the spend is read back from the receipts");
    const after = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ANY(${ids}::text[])`;
    assert.equal(after[0]!.n, before[0]!.n, "no analysis is written");
    const receipts = await sql<{ purpose: string | null }[]>`
      SELECT request->>'usage_purpose' AS purpose FROM receipts WHERE id = ANY(${written.cases.flatMap((c: { receiptIds: number[] }) => c.receiptIds)}::bigint[])`;
    assert.equal(receipts.length, 2);
    assert.ok(receipts.every((r) => r.purpose === "evaluation"));

    // A second run, with its result files gone too, starts from the receipts: no room for another pro call.
    const again = await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", cap], env);
    assert.equal(provider.hits(), 2, again.stdout);
    // One process at a time runs a comparison.
    const tag = `eval-writing-${sample.comparison}`;
    const comparisonKey = `%:${tag}-%:understand`;
    const holder = await sql.reserve();
    try {
      await holder`SELECT pg_advisory_lock(hashtext(${tag}))`;
      await assert.rejects(node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5"], env), /另一个进程/);
    } finally {
      await holder`SELECT pg_advisory_unlock_all()`;
      holder.release();
    }
    assert.equal(provider.hits(), 2);
    // A larger cap writes only the article pro has not written yet.
    await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5"], env);
    assert.equal(provider.hits(), 3);
    // Every attempt carries the bounds the gateway recorded in the transaction that started it: the request body's
    // bytes (within the run's own estimate before sending, and more than the material) and the output allowance.
    const recorded = (model: string) => sql<{ id: string; input: number; output: number }[]>`
      SELECT a.id::text, (u.quote->'bounds'->>'input_tokens')::int AS input, (u.quote->'bounds'->>'output_tokens')::int AS output
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id JOIN ai.usage_attempts u ON u.attempt_id = a.id
      WHERE r.logical_key LIKE ${comparisonKey} AND a.model = ${model} ORDER BY a.id`;
    const material = Buffer.byteLength(sharedMaterial((await loadAnalyzeInput(ids[0]!))!).text);
    const proBounds = await recorded("deepseek-v4-pro");
    assert.equal(proBounds.length, 3);
    for (const b of proBounds) {
      assert.equal(b.output, UNDERSTAND_MAX_TOKENS);
      assert.ok(b.input > material && b.input <= Math.max(...bytes), `${b.input} bytes`);
    }
    // Answers without usage count at the most their own request could cost.
    withUsage = false;
    await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-flash", "--sample", samples, "--yuan-cap", "5"], env);
    assert.equal(provider.hits(), 6);
    assert.deepEqual(models.slice(3), ["deepseek-flash", "deepseek-flash", "deepseek-flash"]);
    const flashFile = JSON.parse(readFileSync(path.join(folder, readdirSync(folder).find((f) => f.startsWith("writing-deepseek-flash-"))!), "utf8"));
    // Each holds the most its request could cost at the peak price, as reserved when it was sent.
    const flashMost = (await recorded("deepseek-flash")).reduce((n, b) => n + 2 * callBound(b.input, b.output, flash), 0);
    const micro = (yuan: number) => Math.round(yuan * 1e6);
    assert.equal(micro(flashFile.spentAfter), micro(0.216 + flashMost));
    assert.equal(micro(flashFile.settledAfter), micro(0.216), "known spend and the unsettled hold are told apart");
    assert.equal(micro(flashFile.unsettledAfter), micro(flashMost));
    // Each article's own cost in the result is what it added to the same ledger, held amounts included.
    assert.equal(micro(flashFile.cases.reduce((n: number, c: { yuan: number }) => n + c.yuan, 0)), micro(flashMost));
    // One set of prices per comparison: another --price for a model already priced is refused, before any request.
    await assert.rejects(
      node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5", "--price", "1,0.02,4"], env),
      /一套价格/,
    );
    // The sample copied to another folder: the prices ride in the receipts, so another one is still refused there,
    // and without --price the comparison goes on at its prices (a cap already spent: no request goes).
    const moved = path.join(dir, "moved");
    mkdirSync(moved);
    writeFileSync(path.join(moved, "samples.json"), readFileSync(samples));
    const movedRun = (...extra: string[]) =>
      node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", path.join(moved, "samples.json"), ...extra], env);
    await assert.rejects(movedRun("--yuan-cap", "5", "--price", "4.5,0.15,6.75"), /一套价格/);
    const resumedRun = await movedRun("--yuan-cap", "0.001");
    assert.match(resumedRun.stdout, /已结算 0\.216 元/);
    const latestSpentBefore = async () => {
      await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-flash", "--sample", samples, "--yuan-cap", "5"], env);
      const last = readdirSync(folder)
        .filter((f) => f.startsWith("writing-deepseek-flash-"))
        .sort()
        .at(-1)!;
      return micro(JSON.parse(readFileSync(path.join(folder, last), "utf8")).spentBefore);
    };
    // A paid request whose outcome is unknown (a run stopped after sending) counts at the most its request could
    // cost, and a later, shorter revision of its material changes nothing: the bound is the one recorded at sending.
    const early = proBounds[0]!;
    await sql`UPDATE receipt_attempts SET status = 'unknown', usage = NULL WHERE id = ${early.id}`;
    const old = (await loadAnalyzeInput(ids[0]!))!;
    const [{ source_id: sourceId }] = await sql<{ source_id: string }[]>`SELECT source_id FROM articles WHERE id = ${ids[0]!}`;
    await upsertMaterial({
      sourceId,
      url: old.url,
      title: old.title,
      bodyText: "Short.",
      language: "en",
      bodyStatus: "ok",
      publishedAt: new Date(),
      via: "fetch",
    });
    assert.notEqual((await loadAnalyzeInput(ids[0]!))!.revision, old.revision);
    const unknownSpend = micro(0.144 + 2 * callBound(early.input, early.output, pro) + flashMost);
    assert.equal(await latestSpentBefore(), unknownSpend);
    assert.equal(provider.hits(), 6, "everything is written; nothing is asked again");
    // A late answer with input but no output is still not a whole usage; one with both settles at it.
    await sql`UPDATE receipt_attempts SET status = 'received', usage = ${sql.json({ prompt_tokens: 1_000 })} WHERE id = ${early.id}`;
    assert.equal(await latestSpentBefore(), unknownSpend);
    await sql`UPDATE receipt_attempts SET usage = ${sql.json({ prompt_tokens: 10_000, completion_tokens: 2_000 })} WHERE id = ${early.id}`;
    assert.equal(await latestSpentBefore(), micro(0.216 + flashMost));
    assert.equal(provider.hits(), 6);
    // The flash holds settle later: the next run's ledger, and so the summary, shows them at their usage (3 × 0.018).
    await sql`UPDATE receipt_attempts a SET usage = ${sql.json({ prompt_tokens: 10_000, completion_tokens: 2_000 })}
      FROM receipts r WHERE r.id = a.receipt_id AND r.logical_key LIKE ${comparisonKey} AND a.model = 'deepseek-flash'`;
    assert.equal(await latestSpentBefore(), micro(0.27));

    const sheet = await node(["scripts/eval-writing.ts", "sheet", "--results", folder]);
    assert.match(sheet.stdout, /3 articles, 0 left out/);
    const markdown = readFileSync(path.join(folder, "sheet.md"), "utf8");
    assert.match(markdown, /写的标题/);
    assert.doesNotMatch(markdown.replace(/deepseek-(v4-pro|flash) 写的/g, ""), /deepseek/, "only the stub's copy names a model");
    const key = JSON.parse(readFileSync(path.join(folder, "sheet-key.json"), "utf8"));
    assert.equal(key.length, 3);
    const summary = readFileSync(path.join(folder, "summary.md"), "utf8");
    assert.match(summary, /\| deepseek-v4-pro \| 3 \| 3 \| 0 \| 0\.216 \| 0 \|/);
    assert.match(summary, /\| deepseek-flash \| 3 \| 3 \| 0 \| 0\.054 \| 0 \|/);
    assert.match(summary, /已结算 \d+(\.\d+)? 元；还没结算的请求最多 \d+(\.\d+)? 元/);
  } finally {
    await provider.close();
  }
});

test("a run stopped while its first request is out leaves a readable result, and the next run counts that request from the receipts", async () => {
  const run = tag();
  const { analysisInput } = await boundEvaluationFixture({
    title: `writing-stop-${run} lithium brine permit`,
    body: `writing-stop-${run} received a water permit for its lithium brine project in Salta. `.repeat(6),
    source: `Writing stop source ${run}`,
    tier: "T2",
    kind: "rss",
    firstParty: false,
    publishedAt: new Date().toISOString(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, category, subjects, score, selected,
      title_zh, summary_zh, reason_zh, output)
    VALUES (${analysisInput.id}, ${analysisInput.revision}, 'model', 'deepseek-flash', 'v', 'pass', 'production', '{}', 70, true,
      '线上标题', '线上导读', null, ${sql.json({ writer: "understand" })})`;
  const folder = path.join(dir, "stopped");
  const samples = path.join(folder, "samples.json");
  await node(["scripts/eval-writing.ts", "draw", "--n", "100", "--out", samples]);
  const sample = JSON.parse(readFileSync(samples, "utf8"));
  sample.cases = sample.cases.filter((c: { articleId: string }) => c.articleId === analysisInput.id);
  assert.equal(sample.cases.length, 1);
  writeFileSync(samples, JSON.stringify(sample));
  let child: { kill: (signal: NodeJS.Signals) => boolean } | undefined;
  const provider = await stub(() => {
    // The process dies with the request out: no answer, no result written for the article.
    child!.kill("SIGKILL");
    return DROP_RESPONSE;
  });
  const env = { DEEPSEEK_BASE_URL: `${provider.url}/v1`, DEEPSEEK_API_KEY: "test-key" };
  try {
    Object.assign(process.env, env);
    await installUsageFixtureForModel("deepseek-v4-pro");
    // A -think model asks for 4,000 more output tokens, for reasoning, and is reserved for them: a cap between the most
    // at the plain allowance and at the think one sends nothing.
    const thinkOut = outputAllowance("deepseek-flash-think", UNDERSTAND_MAX_TOKENS);
    assert.equal(thinkOut, UNDERSTAND_MAX_TOKENS + 4_000);
    const input = (await loadAnalyzeInput(analysisInput.id))!;
    const est = requestBytesOf([SHARED_ANALYSIS_SYSTEM, sharedMaterial(input).text, UNDERSTAND_SYSTEM, understandUser(input)]);
    const flash = OFF_PEAK_PRICES["deepseek-flash"]!;
    const between = (callBound(est, UNDERSTAND_MAX_TOKENS, flash) + callBound(est, thinkOut, flash)).toFixed(6);
    await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-flash-think", "--sample", samples, "--yuan-cap", between], env);
    assert.equal(provider.hits(), 0);
    const thinkRun = readdirSync(folder).find((f) => f.startsWith("writing-deepseek-flash-think-"))!;
    assert.equal(JSON.parse(readFileSync(path.join(folder, thinkRun), "utf8")).stopReason, "yuan_cap");
    // Peak hours, or the quarter hour before them, send nothing, with the production deferral switch off (as in tests).
    assert.equal(process.env.OFF_PEAK_DEFERRAL, "off");
    for (const at of ["2026-12-04T05:50:00Z", "2026-12-04T07:00:00Z"]) {
      await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5"], {
        ...env,
        EVAL_WRITING_CLOCK_SHIFT_MS: shiftTo(at),
      });
      assert.equal(provider.hits(), 0, at);
    }
    const proRuns = () => readdirSync(folder).filter((f) => f.startsWith("writing-deepseek-v4-pro-"));
    const peakRuns = proRuns();
    assert.equal(peakRuns.length, 2);
    for (const f of peakRuns) assert.equal(JSON.parse(readFileSync(path.join(folder, f), "utf8")).stopReason, "peak_hours");
    const stopped = node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5"], env);
    child = stopped.child;
    await assert.rejects(stopped);
    assert.equal(provider.hits(), 1);
    const files = proRuns().filter((f) => !peakRuns.includes(f));
    assert.equal(files.length, 1, files.join());
    const left = JSON.parse(readFileSync(path.join(folder, files[0]!), "utf8"));
    assert.equal(left.format, "writing-bakeoff-result-v1");
    assert.deepEqual(left.cases, []);
    // No sheet from a folder whose last run stopped before its ledger.
    await assert.rejects(node(["scripts/eval-writing.ts", "sheet", "--results", folder]), /先用 run 把每个模型续跑一次/);
    // The next run reads that file and starts from the receipts, where the request counts at its recorded most.
    const [b] = await sql<{ input: number; output: number; status: string }[]>`
      SELECT (u.quote->'bounds'->>'input_tokens')::int AS input, (u.quote->'bounds'->>'output_tokens')::int AS output, a.status
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id JOIN ai.usage_attempts u ON u.attempt_id = a.id
      WHERE r.logical_key LIKE ${`%:eval-writing-${sample.comparison}-%:understand`}`;
    assert.equal(b!.status, "pending");
    const next = await node(["scripts/eval-writing.ts", "run", "--model", "deepseek-v4-pro", "--sample", samples, "--yuan-cap", "5", "--limit", "1"], env);
    const latest = proRuns().sort().at(-1)!;
    assert.notEqual(latest, files[0], next.stdout);
    const resumed = JSON.parse(readFileSync(path.join(folder, latest), "utf8"));
    assert.equal(Math.round(resumed.spentBefore * 1e6), Math.round(2 * callBound(b!.input, b!.output, OFF_PEAK_PRICES["deepseek-v4-pro"]!) * 1e6));
    // The request still out is not sent again while the gateway holds it; its article is retried once it settles.
    assert.equal(provider.hits(), 1);
    assert.match(resumed.cases[0].error, /in flight/);
    // Once a run has finished after it, the gap is closed (no article written by both models here: an empty sheet).
    const sheet = await node(["scripts/eval-writing.ts", "sheet", "--results", folder]);
    assert.match(sheet.stdout, /0 articles/);
  } finally {
    await provider.close();
  }
});
