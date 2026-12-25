import { boundEvaluationFixture } from "./bound-eval-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { closeDb, sql } from "@amp/backend/db";
import { config, REPO_ROOT } from "@amp/backend/config";
import { scoreAxes } from "./score-axes.ts";

const exec = promisify(execFile);

interface GoldRow {
  caseId: string;
  material: { title: string; originalTitle: null; publishedAt: string; sourceName: string; bodyZh: null; bodyOriginal: string };
  sourceFacts: { sourceKind: "rss"; sourceTier: string; firstParty: boolean; language: "en" };
  samplingContext?: { benchmarkSplit?: string; samplingStratum?: string };
  gold: { decision: "select" | "reject" };
}

const row = (caseId: string, marker: string, tier: string, decision: "select" | "reject", split?: string): GoldRow => ({
  caseId,
  material: {
    title: `${marker} model release`,
    originalTitle: null,
    publishedAt: "2026-09-30T09:00:00+08:00",
    sourceName: `Source ${caseId}`,
    bodyZh: null,
    bodyOriginal: `${marker} released a model with benchmark, pricing and availability details. `.repeat(8),
  },
  sourceFacts: { sourceKind: "rss", sourceTier: tier, firstParty: tier === "T1", language: "en" },
  ...(split ? { samplingContext: { benchmarkSplit: split, samplingStratum: tier } } : {}),
  gold: { decision },
});

interface Result {
  meta: { split: string; promptVersion: string };
  model: string;
  reportPath: string;
  summary: { decisive: number; errors: number; accuracy: number; tokensIn: number; tokensOut: number; wallSeconds: number };
  cases: Array<{ caseId: string; decision: string | null; error: string | null }>;
}

async function evaluate(
  rows: GoldRow[],
  providers: { prefilter: string; score: string },
  opts: { split?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Result> {
  const dir = mkdtempSync(path.join(tmpdir(), "selection-eval-"));
  let reportPath: string | undefined;
  try {
    const gold = path.join(dir, "gold.jsonl");
    const boundRows = await Promise.all(
      rows.map(async (item) => ({
        ...item,
        ...(await boundEvaluationFixture({
          title: item.material.originalTitle ?? item.material.title,
          body: item.material.bodyOriginal ?? item.material.bodyZh,
          source: item.material.sourceName,
          tier: item.sourceFacts.sourceTier,
          kind: item.sourceFacts.sourceKind,
          firstParty: item.sourceFacts.firstParty,
          publishedAt: item.material.publishedAt,
          language: item.sourceFacts.language,
        })),
      })),
    );
    process.env.DASHSCOPE_BASE_URL = `${providers.prefilter}/v1`;
    process.env.DASHSCOPE_API_KEY = "test-key";
    process.env.ZHIPU_BASE_URL = `${providers.score}/v1`;
    process.env.ZHIPU_API_KEY = "test-key";
    await installUsageFixtureForModel("qwen3.7-flash");
    await installUsageFixtureForModel("glm-5.3-flash-selection");
    writeFileSync(gold, boundRows.map((item) => JSON.stringify(item)).join("\n"));
    const args = ["scripts/eval-selection.ts", "--gold", gold, "--concurrency", "6", "--no-import"];
    if (opts.split) args.push("--split", opts.split);
    // The model stubs listen on 127.0.0.1, so the child needs no proxy. Production still refuses
    // HTTP_PROXY, HTTPS_PROXY and ALL_PROXY. EGRESS_PROXY_URL is allowed for collectors; strip it here
    // too so scoring does not depend on an executor's egress proxy.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|EGRESS_PROXY_URL)$/i.test(name)));
    const { stdout } = await exec(process.execPath, args, {
      cwd: REPO_ROOT,
      env: {
        ...inherited,
        MODEL_CALLS_ENABLED: "true",
        SCORE_MODEL: "glm-5.3-flash-selection",
        PREFILTER_MODEL: "qwen3.7-flash",
        DASHSCOPE_BASE_URL: `${providers.prefilter}/v1`,
        DASHSCOPE_API_KEY: "test-key",
        ZHIPU_BASE_URL: `${providers.score}/v1`,
        ZHIPU_API_KEY: "test-key",
        ...opts.env,
      },
      timeout: 20_000,
    });
    reportPath = stdout
      .split("\n")
      .find((line) => line.startsWith("report: "))
      ?.slice(8);
    assert.ok(reportPath, stdout);
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      meta: { split: string; promptVersion: string };
      models: Record<string, { summary: Result["summary"]; cases: Result["cases"] }>;
    };
    const model = Object.keys(report.models)[0]!;
    return { meta: report.meta, model, reportPath, summary: report.models[model]!.summary, cases: report.models[model]!.cases };
  } finally {
    if (reportPath) rmSync(reportPath, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withoutModelOverrides<T>(run: () => Promise<T>): Promise<T> {
  const saved = await sql<{ key: string; value: unknown; updated_by: string | null; updated_at: Date }[]>`
    SELECT key, value, updated_by, updated_at FROM settings WHERE key IN ('models.score', 'models.prefilter')`;
  await sql`DELETE FROM settings WHERE key IN ('models.score', 'models.prefilter')`;
  try {
    return await run();
  } finally {
    await sql`DELETE FROM settings WHERE key IN ('models.score', 'models.prefilter')`;
    for (const row of saved) {
      await sql`
        INSERT INTO settings (key, value, updated_by, updated_at)
        VALUES (${row.key}, ${sql.json(row.value as never)}, ${row.updated_by}, ${row.updated_at})`;
    }
  }
}

after(async () => {
  await closeDb();
});

test("default evaluation follows the production score route and shares duplicate score inputs without changing tier decisions", async (t) => {
  await withoutModelOverrides(async () => {
    const prefilter = await stub(() => ({
      choices: [{ message: { content: JSON.stringify({ label: "PASS", reason: "relevant" }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
    const score = await stub(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return {
        choices: [{ message: { content: JSON.stringify(scoreAxes(65)) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      };
    });
    t.after(async () => {
      await Promise.all([prefilter.close(), score.close()]);
    });

    const marker = tag();
    const rows = [row(`${marker}-t1`, marker, "T1", "select"), row(`${marker}-t2`, marker, "T2", "reject")];
    const cold = await evaluate(rows, { prefilter: prefilter.url, score: score.url });
    const warm = await evaluate(rows, { prefilter: prefilter.url, score: score.url });

    assert.equal(cold.model, "glm-5.3-flash-selection", "no --models follows SCORE_MODEL / production routing");
    const { wallSeconds: coldWallSeconds, ...coldMetrics } = cold.summary;
    const { wallSeconds: warmWallSeconds, ...warmMetrics } = warm.summary;
    assert.ok(Number.isInteger(coldWallSeconds) && coldWallSeconds >= 0);
    assert.ok(Number.isInteger(warmWallSeconds) && warmWallSeconds >= 0);
    assert.deepEqual(coldMetrics, warmMetrics, "cold and cached evaluations keep the same coverage and receipt metrics");
    assert.deepEqual(
      cold.cases.map((item) => item.decision),
      ["select", "reject"],
      "the shared score still uses each tier's threshold",
    );
    assert.deepEqual([cold.summary.decisive, cold.summary.errors, cold.summary.accuracy], [2, 0, 1]);
    assert.deepEqual([prefilter.hits(), score.hits()], [2, 2], "two per-case prefilters, two shared score calls across both runs");
    assert.deepEqual([cold.summary.tokensIn, cold.summary.tokensOut], [220, 50], "shared score receipts count once");
  });
});

test("a shared unusable score fails every matching case once, then retry usage includes every provider attempt", async (t) => {
  await withoutModelOverrides(async () => {
    const prefilter = await stub(() => ({
      choices: [{ message: { content: JSON.stringify({ label: "PASS", reason: "relevant" }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
    const score = await stub((hit) => ({
      choices: [{ message: { content: hit === 1 ? "not JSON" : JSON.stringify(scoreAxes(65)) } }],
      usage: { prompt_tokens: hit === 1 ? 100 : 300, completion_tokens: 20 },
    }));
    t.after(async () => {
      await Promise.all([prefilter.close(), score.close()]);
    });

    const marker = tag();
    const rows = [row(`${marker}-t1`, marker, "T1", "select"), row(`${marker}-t2`, marker, "T2", "reject")];
    const failed = await evaluate(rows, { prefilter: prefilter.url, score: score.url });
    assert.deepEqual([failed.summary.decisive, failed.summary.errors], [0, 2]);
    assert.equal(score.hits(), 1, "matching cases share the failed score result within one run");
    assert.equal(failed.summary.tokensIn, 120, "both prefilters plus the unusable paid score are accounted");

    const retried = await evaluate(rows, { prefilter: prefilter.url, score: score.url });
    assert.deepEqual([retried.summary.decisive, retried.summary.errors, retried.summary.accuracy], [2, 0, 1]);
    assert.equal(score.hits(), 3, "the next run retries once, then performs score-2 once");
    assert.deepEqual([retried.summary.tokensIn, retried.summary.tokensOut], [720, 70], "usage includes the unusable attempt and both successful retries");
  });
});

test("custom split names cannot escape the evaluation output directory", async (t) => {
  await withoutModelOverrides(async () => {
    const prefilter = await stub(() => ({
      choices: [{ message: { content: JSON.stringify({ label: "BLOCK", reason: "irrelevant" }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
    const score = await stub(() => {
      throw new Error("score should not run for blocked input");
    });
    t.after(async () => {
      await Promise.all([prefilter.close(), score.close()]);
    });

    const marker = tag();
    const split = "../../../../outside";
    const result = await evaluate([row(`${marker}-blocked`, marker, "T1", "reject", split)], { prefilter: prefilter.url, score: score.url }, { split });
    assert.equal(path.dirname(result.reportPath), path.join(config.dataDir, "eval"));
    assert.ok(path.basename(result.reportPath).startsWith("selection-outside-1-"));
    assert.equal(result.meta.split, split, "metadata keeps the original user-supplied split");
    assert.equal(score.hits(), 0);
  });
});

test("in a production environment the evaluation still scores the draft, before any Owner confirmation", async (t) => {
  // A production child still refuses HTTP_PROXY, HTTPS_PROXY and ALL_PROXY, so evaluate() must drop
  // them. EGRESS_PROXY_URL would be allowed and is dropped with them. Set them here (pointing at a port
  // with nothing behind it) so that step is exercised on every executor (TASK-0059).
  const proxies = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "EGRESS_PROXY_URL"];
  const saved = proxies.map((name) => [name, process.env[name]] as const);
  for (const name of proxies) process.env[name] = "http://127.0.0.1:9";
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  await withoutModelOverrides(async () => {
    const prefilter = await stub(() => ({
      choices: [{ message: { content: JSON.stringify({ label: "PASS", reason: "relevant" }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }));
    const score = await stub(() => ({
      choices: [{ message: { content: JSON.stringify(scoreAxes(65)) } }],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    }));
    t.after(async () => {
      await Promise.all([prefilter.close(), score.close()]);
    });

    const marker = tag();
    const rows = [row(`${marker}-t1`, marker, "T1", "select"), row(`${marker}-t2`, marker, "T2", "reject")];
    // Production with no confirmed scoring prompt: the site scores nothing, the evaluation still runs the draft.
    const result = await evaluate(rows, { prefilter: prefilter.url, score: score.url }, { env: { NODE_ENV: "production", SELECTION_CONFIRMED_VERSION: "" } });
    assert.deepEqual(
      result.cases.map((item) => item.decision),
      ["select", "reject"],
    );
    assert.deepEqual([result.summary.decisive, result.summary.errors], [2, 0]);
    assert.equal(score.hits(), 2, "two score calls, shared by the two cases");
  });
});

test("missing evaluation material waits without buying a judgement or counting a correct rejection", async (t) => {
  await withoutModelOverrides(async () => {
    const prefilter = await stub(() => ({ choices: [{ message: { content: JSON.stringify({ label: "PASS", reason: "relevant" }) } }] }));
    const score = await stub(() => ({ choices: [{ message: { content: JSON.stringify(scoreAxes(10)) } }] }));
    t.after(async () => {
      await Promise.all([prefilter.close(), score.close()]);
    });
    const marker = tag();
    const sample = row(`${marker}-empty`, marker, "T1", "reject");
    sample.material.bodyOriginal = "";
    const result = await evaluate([sample], { prefilter: prefilter.url, score: score.url });
    assert.deepEqual([prefilter.hits(), score.hits()], [0, 0]);
    assert.equal(result.cases[0]!.decision, null);
    assert.match(result.cases[0]!.error ?? "", /等待材料/);
    assert.deepEqual([result.summary.decisive, result.summary.errors], [0, 1]);
  });
});
