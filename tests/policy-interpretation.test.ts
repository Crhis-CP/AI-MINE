import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { policyModelQualification } from "../modules/policy/backend/domain/model-evidence.ts";
import { stub, gate, tag } from "./setup.ts";
import { answer, verifyReply } from "./policy-automation-provider.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { sql, closeDb, initializeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { recordPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { runPolicyFulltext } from "../modules/policy/backend/domain/fulltext-runtime.ts";
import { setPolicyProcessingPaused } from "../modules/policy/backend/core/processing-control.ts";
import { runPolicyInterpretation, loadPolicyInterpretation } from "../modules/policy/backend/domain/interpretation-runtime.ts";
import { interpretingProgram } from "../modules/policy/backend/pipeline/exam/program.ts";
import { sha256 } from "../packages/backend/src/lib/ids.ts";
import { asAnotherProgram, askedOtherwise } from "./policy-another-program.ts";
import { lookedAt } from "./policy-automation-fixture.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

const root = await initializeDb("test");
type Payload = ReturnType<typeof JSON.parse>;
const requests: Payload[] = [];
/** What a test makes of the usual reply; a string is sent as it is. */
let alter = (_input: Payload, output: Payload): Payload => output;
let model: string | null = "reported-test-model",
  usage: { prompt_tokens: number; completion_tokens: number } | null = { prompt_tokens: 50, completion_tokens: 20 };
let beforeResponse = async (_input: Payload) => {};
const provider = await stub(async (_hit, req) => {
  const input = JSON.parse(JSON.parse(req.body).messages.at(-1).content);
  requests.push(input);
  await beforeResponse(input);
  const output = alter(input, answer(input));
  return {
    id: `synthetic-${requests.length}`,
    ...(model ? { model } : {}),
    choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }],
    usage,
  };
});
Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "synthetic-test-only", LLM_MODEL: "unchanged-stage-model" });
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
beforeEach(() => {
  alter = (_input, output) => output;
  model = "reported-test-model";
  usage = { prompt_tokens: 50, completion_tokens: 20 };
  beforeResponse = async () => {};
});
after(async () => {
  await provider.close();
  await closeDb();
});
const profile = { bodySelector: "article", attachmentSelector: null, maxBytes: 2_000_000, maxResources: 8, maxPages: 40, maxTextBytes: 2_000_000 };
async function fixture(count = 1) {
  // No digits in the ID: it is quoted in the provisions, and a number there would found one of ours.
  const sourceId = `interpret-${tag().replace(/\d/g, (d) => "abcdefghij"[Number(d)]!)}`,
    url = `https://source.invalid/laws/${sourceId}`;
  await sql`INSERT INTO sources(id,name,kind,lane,enabled) VALUES(${sourceId},${sourceId},'external','policy',false)`;
  await grantDateFixture(sourceId, [url]);
  const value = {
    sourceId,
    permissionVersion: 1,
    identity: { jurisdiction: "AR", authority: sourceId, documentType: "regulation", documentNumber: "fixture-1", officialUrl: url },
    versionKey: "official-1",
    language: "en",
    kind: "original",
    officialTitle: "Synthetic Mining Regulation",
    expectedHead: null,
    catalogueClosed: true,
    resources: [
      {
        url,
        mediaType: "text/html; charset=utf-8",
        attachment: false,
        required: true,
        state: "acquired",
        reason: null,
        body: Buffer.from(
          `<article>${Array.from({ length: count }, (_, i) => `<p>${i === count - 1 && count > 1 ? `Exception: mining above 50 kg is prohibited in ${sourceId}.` : `Published Regulation ${sourceId}: Mining threshold at ${i + 10} kg.`}</p>`).join("")}</article>`,
        ),
      },
    ],
  };
  const original = await recordPolicyOriginal(value);
  await lookedAt(value, original);
  const fulltext = await runPolicyFulltext(original.expressionId, profile, { root, maxRequests: 1000 });
  assert.equal(fulltext.status, "program_validated");
  assert.ok("runId" in fulltext);
  return { sourceId, original, runId: fulltext.runId, value };
}
const phases = (from: number) => requests.slice(from).map((r) => r.phase ?? "fulltext");
const run = (runId: string, maxRequests = 100) => runPolicyInterpretation(runId, { root, maxRequests });
const says = (result: Awaited<ReturnType<typeof run>>) => ("candidate" in result ? result.candidate.items.map((item) => item.says) : []);
const reasons = (result: Awaited<ReturnType<typeof run>>) => ("dropped" in result ? result.dropped.map(({ reason }) => reason) : []);

test("a first version is asked about part by part, over several jobs if need be, replayed without sends, and never grants publication", async () => {
  const f = await fixture(300),
    before = requests.length;
  assert.equal((await run(f.runId, 1)).status, "partial");
  assert.deepEqual(phases(before), ["interpret"]);
  const complete = await run(f.runId);
  assert.equal(complete.status, "semantic_verified");
  assert.equal(complete.publication_authorized, false);
  assert.ok("candidate" in complete);
  const asked = requests.slice(before).filter(({ phase }) => phase === "interpret");
  assert.ok(asked.length >= 2);
  assert.deepEqual(
    asked.map(({ chunk }) => chunk),
    asked.map((_, at) => ({ index: at + 1, count: asked.length })),
    "each part once, also the one asked about before the pause",
  );
  assert.deepEqual([asked[0].already_told.length, asked[1].already_told.length > 0], [0, true], "the second part is told what the first gave");
  assert.ok(asked.every(({ provisions }) => Buffer.byteLength(JSON.stringify(provisions)) < 20_000));
  assert.deepEqual([...new Set(phases(before))], ["interpret", "verify", "headline", "verify_headline"]);
  assert.deepEqual(phases(before).slice(-2), ["headline", "verify_headline"]);
  assert.ok(complete.candidate.items.length > 2 && complete.candidate.headline_zh);
  assert.ok(complete.candidate.items.every(({ kind, evidence_ids }) => kind === "title" || evidence_ids.length > 0));
  const after = requests.length,
    loaded = await loadPolicyInterpretation(f.runId);
  assert.equal(loaded!.semantic_verified, true);
  assert.equal(loaded!.contentHash, complete.contentHash);
  assert.equal(requests.length, after);
  assert.deepEqual(loaded!.models, policyModelQualification(loaded!.modelEvidence).models);
  assert.ok(loaded!.models.length > 0 && loaded!.models.every((key) => /^pmodel1:[a-f0-9]{64}$/u.test(key)));
  assert.equal(loaded!.modelEvidenceComplete, true);
  assert.ok(loaded!.modelEvidence.every((m) => m.requestedModel === "unchanged-stage-model"));
  const physical = loaded!.modelEvidence.at(-1)!;
  await sql`UPDATE receipts SET request=request||${sql.json({ configuration_hash: sha256("logical request is not proof") })} WHERE id=${physical.receiptId}`;
  await sql`DELETE FROM ai.model_attempt_snapshots WHERE attempt_id=${physical.attemptId}::bigint`;
  const missing = await loadPolicyInterpretation(f.runId);
  assert.equal(missing?.semantic_verified, true);
  assert.equal(missing?.modelEvidenceComplete, false);
  assert.equal(requests.length, after, "missing physical evidence does not trigger a paid retry");
});

test("what is not in the original or not upheld is left out alone, with its reason; everything else stays", async () => {
  const f = await fixture(3),
    before = requests.length;
  alter = (input, output) => {
    if (input.phase === "interpret") {
      const [point] = output.points;
      output.points.push(
        { ...point, text: "上限提高到99吨" },
        { text: "引文是编的", quotes: [{ part: point.quotes[0].part, quote: "Invented text of nobody" }] },
        { text: "段落写错了，引文是对的", quotes: [{ part: "p99999", quote: point.quotes[0].quote }] },
        { ...point, text: "许可永久有效" },
      );
    }
    return input.phase === "verify" ? verifyReply(input, ({ says }: Payload) => (says.includes("永久") ? "not_found" : "supports")) : output;
  };
  const result = await run(f.runId);
  assert.equal(result.status, "semantic_verified");
  assert.deepEqual(phases(before), ["interpret", "verify", "headline", "verify_headline"]);
  assert.deepEqual(
    says(result).filter((line) => !line.startsWith("矿业规定要点")),
    ["矿权人必须遵守规定乙；什么情况下：符合原文条件；例外：保留原文例外", "段落写错了，引文是对的", "中文标题：合成矿业规章"],
  );
  assert.deepEqual(reasons(result), ["“99”在所引的原文里没有", "引文在原文里找不到", "核对没有通过（原文没有这样说）：合成 provider 的判断"]);
  const [stored] = await sql`SELECT output->'dropped' AS dropped FROM policy.interpretation_runs WHERE fulltext_run_id=${f.runId}`;
  assert.equal(stored!.dropped.length, 3, "kept for the operator");
});

test("a document is hidden as none of ours only after a second reading agrees", async () => {
  for (const [verdict, expected] of [
    ["contradicts", "uncertain"],
    ["supports", "excluded"],
  ] as const) {
    const f = await fixture(5),
      before = requests.length;
    alter = (input, output) =>
      input.phase === "interpret" ? { relevance: "excluded" } : input.phase === "verify" ? verifyReply(input, () => verdict) : output;
    const result = await run(f.runId);
    assert.equal(result.status, expected);
    assert.deepEqual(phases(before), ["interpret", "verify"]);
    assert.equal(result.semantic_verified, expected === "excluded");
  }
});

test("a reply nobody can use is asked for once more and never bought a third time", async () => {
  const f = await fixture(3);
  alter = (input, output) => (input.phase === "interpret" ? "not-json" : output);
  const before = requests.length,
    failed = await run(f.runId);
  assert.equal(failed.status, "semantic_failed");
  assert.deepEqual(phases(before), ["interpret", "interpret"]);
  assert.match(requests.at(-1)!.again, /不是 JSON/);
  assert.equal((await run(f.runId)).status, "semantic_failed");
  assert.equal(requests.length, before + 2, "the stored replies are read again, not bought again");
  const next = await fixture(3),
    at = requests.length;
  alter = (input, output) => (input.phase === "interpret" && !input.again ? "not-json" : output);
  assert.equal((await run(next.runId)).status, "semantic_verified");
  assert.deepEqual(phases(at), ["interpret", "interpret", "verify", "headline", "verify_headline"]);
});

test("of what another program made only the replies count: they are read anew, and only what is put differently is paid for", async () => {
  const f = await fixture(3),
    before = requests.length,
    own = await run(f.runId);
  assert.ok("candidate" in own);
  assert.deepEqual(phases(before), ["interpret", "verify", "headline", "verify_headline"]);
  await asAnotherProgram(f.runId, (output) => ({
    ...output,
    document: { ...output.document, known: ["旧程序读出的事"] },
    candidate: { ...output.candidate, items: [] },
  }));
  const loaded = await loadPolicyInterpretation(f.runId);
  assert.equal(loaded?.contentHash, own.contentHash, "told what this program reads in the text, and made of the replies by itself");
  assert.equal(requests.length, before + 4);

  await askedOtherwise(f.runId);
  assert.equal(await loadPolicyInterpretation(f.runId), null, "a page is made without asking");
  const again = await run(f.runId);
  assert.ok("candidate" in again);
  assert.deepEqual(phases(before + 4), ["verify"]);
  assert.deepEqual([again.candidate, again.program], [own.candidate, interpretingProgram()]);
  assert.equal((await loadPolicyInterpretation(f.runId))?.contentHash, again.contentHash);
  assert.equal(requests.length, before + 5);
});

test("missing usage does not erase valid proof; missing provider identity remains missing evidence", async () => {
  const f = await fixture();
  usage = null;
  assert.equal((await run(f.runId)).status, "semantic_verified");
  const at = requests.length;
  assert.equal((await run(f.runId)).status, "semantic_verified");
  assert.equal(requests.length, at);
  usage = { prompt_tokens: 50, completion_tokens: 20 };
  const next = await fixture();
  model = null;
  const output = await run(next.runId);
  assert.equal(output.status, "semantic_verified");
  assert.ok("modelEvidenceComplete" in output && !output.modelEvidenceComplete);
  assert.ok(output.modelEvidence.some((item) => item.reportedModel === null));
  assert.equal(output.publication_authorized, false);
});

test("a pause during a real local request keeps its receipt and resumes it without a second paid send", async () => {
  const f = await fixture(),
    started = gate(),
    finish = gate(),
    before = requests.length;
  beforeResponse = async (input) => {
    if (input.phase === "interpret") {
      started.open();
      await finish.promise;
    }
  };
  const pending = run(f.runId);
  await started.promise;
  await setPolicyProcessingPaused(f.original.expressionId, { expectedVersion: 1, paused: true, reason: "synthetic pause", actor: "test" });
  finish.open();
  assert.equal((await pending).status, "stale");
  beforeResponse = async () => {};
  await setPolicyProcessingPaused(f.original.expressionId, { expectedVersion: 2, paused: false, reason: "synthetic resume", actor: "test" });
  const resumed = await runPolicyFulltext(f.original.expressionId, profile, { root, maxRequests: 10 });
  assert.equal(resumed.status, "program_validated");
  assert.ok("runId" in resumed && typeof resumed.runId === "string");
  assert.equal((await run(resumed.runId)).status, "semantic_verified");
  assert.equal(phases(before).filter((phase) => phase === "interpret").length, 1);
});
