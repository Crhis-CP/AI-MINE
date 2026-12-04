import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
// Exercise the real queue callback and process shutdown: already sent model answers must settle
// before the DB closes, and the next process must recover using those receipts.
import { gate, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { getBoss, stopBoss, QUEUES } from "@amp/backend/jobs/queue";
import { upsertMaterial } from "@amp/backend/content/materials";
import { scoreAxes } from "./score-axes.ts";

const T = tag();
const SOURCE = `test-analyze-stop-${T}`;
type Step = "prefilter" | "score" | "structure" | "understand";
let active: {
  calls: Step[];
  scoreAsked: ReturnType<typeof gate<void>>;
  structureAsked: ReturnType<typeof gate<void>>;
  scoreAnswer: ReturnType<typeof gate<void>>;
  structureAnswer: ReturnType<typeof gate<void>>;
  writingAsked?: ReturnType<typeof gate<void>>;
  writingAnswer?: ReturnType<typeof gate<void>>;
  failScore: boolean;
};
const provider = await stub(async (_hit, request) => {
  const body = JSON.parse(request.body);
  const system = String(body.messages[0]?.content ?? "");
  const step: Step = system.includes("宽召回的金属矿业范围预筛")
    ? "prefilter"
    : system.includes("事件注意力评分器")
      ? "score"
      : system.includes("资料结构化助手")
        ? "structure"
        : "understand";
  active.calls.push(step);
  const count = active.calls.filter((s) => s === step).length;
  if (step === "score" && count === 1) {
    active.scoreAsked.open();
    await active.scoreAnswer.promise;
    // A received, billed invalid score can be retried; an ambiguous HTTP failure cannot.
    if (active.failScore)
      return { choices: [{ message: { content: '{"attentionScore":"invalid"}' } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
  }
  if (step === "structure" && count === 1) {
    active.structureAsked.open();
    await active.structureAnswer.promise;
  }
  if (step === "understand" && active.writingAnswer) {
    active.writingAsked!.open();
    await active.writingAnswer.promise;
  }
  const content =
    step === "prefilter"
      ? { label: "PASS", reason: "AI model release" }
      : step === "score"
        ? scoreAxes(70)
        : step === "structure"
          ? { category: "ai-models", tags: ["模型发布"], subjects: [], fact: { title: "新模型发布" } }
          : {
              itemType: "policy_regulation",
              authorRole: "principal",
              tags: ["模型发布"],
              editorialJudgment: "模型有明确的能力提升",
              titleZh: `新模型发布 ${T}`,
              summaryZh: "模型发布并提供了评测和价格。",
            };
  return {
    id: `stub-${active.calls.length}`,
    choices: [{ message: { content: JSON.stringify(content) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  };
});
const children = new Set<ReturnType<typeof spawn>>();

function worker() {
  const script = `
    import { getBoss, stopBoss, shutdownSignal, QUEUES } from '@amp/backend/jobs/queue';
    import { registerContentJobs } from '@amp/backend/jobs/content';
    import { closeDb, initializeDb } from '@amp/backend/db';
    await initializeDb('test');
    let stopping = false;
    process.on('SIGTERM', async () => {
      if (stopping) return;
      stopping = true;
      shutdownSignal.abort();
      process.send({ stopping: true });
      await stopBoss();
      await closeDb();
      process.disconnect();
    });
    await registerContentJobs(await getBoss(), 1);
    process.send({ ready: true });
  `;
  const env = {
    ...process.env,
    MODEL_CALLS_ENABLED: "true",
    AMP_CREDENTIALS_DIR: "/nonexistent-test-credentials",
    PREFILTER_MODEL: "qwen3.7-flash",
    SCORE_MODEL: "glm-5.3-flash-selection",
    STRUCTURE_MODEL: "qwen3.8-flash",
    UNDERSTAND_MODEL: "glm-5.3-flash",
  };
  for (const name of ["DASHSCOPE_BASE_URL", "ZHIPU_BASE_URL", "DEEPSEEK_BASE_URL"]) (env as Record<string, string>)[name] = `${provider.url}/v1`;
  for (const name of ["DASHSCOPE_API_KEY", "ZHIPU_API_KEY", "DEEPSEEK_API_KEY"]) (env as Record<string, string>)[name] = "test-key";
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  children.add(child);
  const ready = gate();
  const stopping = gate();
  let stderr = "";
  child.stderr!.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.on("message", (message: any) => {
    if (message.ready) ready.open();
    if (message.stopping) stopping.open();
  });
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      children.delete(child);
      code === 0 ? resolve() : reject(new Error(`analysis worker exited ${code}: ${stderr}`));
    });
  });
  return { child, ready: ready.promise, stopping: stopping.promise, done };
}
async function until(check: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 12_000;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timeout waiting for ${label}`);
    await delay(20);
  }
}

before(async () => {
  for (const prefix of ["DASHSCOPE", "ZHIPU", "DEEPSEEK"]) {
    process.env[`${prefix}_BASE_URL`] = `${provider.url}/v1`;
    process.env[`${prefix}_API_KEY`] = "test-key";
  }
  for (const model of ["qwen3.7-flash", "glm-5.3-flash-selection", "glm-5.3-flash", "deepseek-flash", "qwen3.8-flash"])
    await installUsageFixtureForModel(model);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at)
    VALUES (${SOURCE},'Analysis shutdown','rss','T1','editorial','2100-01-01')`;
  await ensureModelSourceFixture(SOURCE, ["https://example.org/source"]);
});
after(async () => {
  active?.scoreAnswer.open();
  active?.structureAnswer.open();
  active?.writingAnswer?.open();
  for (const child of children) child.kill("SIGTERM");
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("SIGTERM during the final paid writing call and the structure beside it still commits the complete analysis and publication", async () => {
  active = {
    calls: [],
    scoreAsked: gate(),
    structureAsked: gate(),
    scoreAnswer: gate(),
    structureAnswer: gate(),
    writingAsked: gate(),
    writingAnswer: gate(),
    failScore: false,
  };
  // The structure runs after the scores, beside the writing (TASK-0767): both are in flight when the worker stops.
  active.scoreAnswer.open();
  const queue = QUEUES.analyze;
  const boss = await getBoss();
  await boss.createQueue(queue, { policy: "short", retryLimit: 4, retryDelay: 1, expireInSeconds: 120 });
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE,
    url: `https://example.org/analyze-stop-${T}/final`,
    title: `Final model release ${T}`,
    bodyText: `A lab released a new AI model with benchmarks and prices. ${T} ` + "The release explains model capabilities and evaluation results. ".repeat(10),
    bodyStatus: "ok",
    language: "en",
    via: "fetch",
    publishedAt: new Date(),
  });
  const jobId = await boss.send(queue, { articleId, lane: "news" }, { singletonKey: articleId, retryDelay: 1, retryBackoff: false });
  const running = worker();
  await Promise.race([
    Promise.all([running.ready, active.writingAsked!.promise, active.structureAsked.promise]),
    running.done.then(() => assert.fail("worker exited before writing")),
  ]);
  running.child.kill("SIGTERM");
  await running.stopping;
  active.writingAnswer!.open();
  await delay(200);
  assert.equal(running.child.exitCode, null, "the process stays alive while the structure owns a paid response");
  active.structureAnswer.open();
  await running.done;
  assert.deepEqual(active.calls.slice().sort(), ["prefilter", "score", "score", "structure", "understand"]);
  assert.equal((await sql`SELECT state FROM pgboss.job WHERE id=${jobId}`)[0]!.state, "completed");
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${articleId}`)[0]!.processing_state, "analyzed");
  const [analysis] = await sql`SELECT selected,score,receipt_ids FROM analyses WHERE article_id=${articleId} ORDER BY id DESC LIMIT 1`;
  assert.equal(analysis!.selected, true);
  assert.equal(analysis!.score, 70);
  assert.equal(analysis!.receipt_ids.length, 5);
  const [projection] = await sql`SELECT visibility,selected FROM publications WHERE article_id=${articleId}`;
  assert.deepEqual(
    { ...projection },
    { visibility: "public", selected: false },
    "completed Chinese copy is public while selection waits for its separate grouping job",
  );
  assert.equal((await sql`SELECT 1 FROM receipts WHERE subject=${`article:${articleId}@1`} AND status='completed'`).length, 5);
});

for (const failScore of [false, true])
  test(`SIGTERM during ${failScore ? "failed" : "successful"} first score starts no structure or writing and leaves a retryable job`, async () => {
    active = { calls: [], scoreAsked: gate(), structureAsked: gate(), scoreAnswer: gate(), structureAnswer: gate(), failScore };
    const queue = QUEUES.analyze;
    const boss = await getBoss();
    // The harness gives this file its own database; exercise the real typed engine queue.
    await boss.createQueue(queue, { policy: "short", retryLimit: 4, retryDelay: 1, expireInSeconds: 120 });
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE,
      url: `https://example.org/analyze-stop-${T}/${failScore}`,
      title: `A new model released ${T} ${failScore}`,
      bodyText:
        `A lab released a new AI model with benchmarks and prices. ${T} ${failScore} ` +
        "The release explains model capabilities and evaluation results. ".repeat(10),
      bodyStatus: "ok",
      language: "en",
      via: "fetch",
      publishedAt: new Date(),
    });
    await sql`UPDATE articles SET processing_attempts=2,processing_error='prior temporary failure',processing_queued_at=now() WHERE id=${articleId}`;
    const jobId = await boss.send(queue, { articleId, lane: "news" }, { singletonKey: articleId, retryDelay: 1, retryBackoff: false });
    const first = worker();
    // The structure waits for the scores (TASK-0767), so only the first score is in flight.
    active.structureAnswer.open();
    await Promise.race([Promise.all([first.ready, active.scoreAsked.promise]), first.done.then(() => assert.fail("worker exited before the score"))]);
    first.child.kill("SIGTERM");
    await first.stopping;
    active.scoreAnswer.open();
    await until(
      async () =>
        !!(await sql`SELECT 1 FROM receipts WHERE subject=${`article:${articleId}@1`} AND purpose='score_article' AND status IN ('received','failed')`)[0],
      "score receipt",
    );
    await first.done;
    assert.deepEqual(
      active.calls.filter((s) => s !== "prefilter"),
      ["score"],
      "no second score, structure or writing starts during shutdown",
    );
    const [article] = await sql`SELECT processing_state,processing_attempts,processing_error FROM articles WHERE id=${articleId}`;
    assert.deepEqual({ ...article }, { processing_state: "new", processing_attempts: 2, processing_error: "prior temporary failure" });
    const partial = await sql`SELECT selected, score, output FROM analyses WHERE article_id=${articleId}`;
    assert.equal(partial.length, 1, "only completed scope evidence survives the interrupted chain");
    assert.deepEqual([partial[0]!.selected, partial[0]!.score, partial[0]!.output.prefilter.label], [false, null, "PASS"]);
    assert.equal((await sql`SELECT 1 FROM publications WHERE article_id=${articleId}`).length, 0);
    const receipts = await sql`SELECT purpose,status FROM receipts WHERE subject=${`article:${articleId}@1`} ORDER BY purpose`;
    assert.deepEqual(
      receipts.map((r) => [r.purpose, r.status]),
      [
        ["prefilter_article", "completed"],
        ["score_article", failScore ? "failed" : "received"],
      ],
    );
    assert.equal((await sql`SELECT state FROM pgboss.job WHERE id=${jobId}`)[0]!.state, "retry", "pg-boss owns restart recovery");
    const restarted = worker();
    await restarted.ready;
    await until(async () => (await sql`SELECT state FROM pgboss.job WHERE id=${jobId}`)[0]?.state === "completed", "completed retry");
    restarted.child.kill("SIGTERM");
    await restarted.done;
    assert.equal(active.calls.filter((s) => s === "prefilter").length, 1);
    assert.equal(active.calls.filter((s) => s === "structure").length, 1);
    assert.equal(active.calls.filter((s) => s === "score").length, failScore ? 3 : 2, "two ordered successful scores, only a rejected request repeats");
    assert.equal(active.calls.filter((s) => s === "understand").length, 1);
    const [result] = await sql`SELECT selected,score,receipt_ids FROM analyses WHERE article_id=${articleId} ORDER BY id DESC LIMIT 1`;
    assert.equal(result!.selected, true);
    assert.equal(result!.score, 70);
    assert.equal(result!.receipt_ids.length, 5);
    assert.equal((await sql`SELECT processing_attempts FROM articles WHERE id=${articleId}`)[0]!.processing_attempts, 0);
  });
