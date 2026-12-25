import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { stub, gate, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { translate } from "./policy-automation-provider.ts";
import { after, test } from "node:test";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { closeDb, sql, initializeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { readPolicyResponse } from "@amp/backend/providers/receipts";
import { recordPolicyOriginal, readPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { validatePolicyFulltextCandidate } from "../modules/policy/backend/domain/fulltext-candidate.ts";
import { runPolicyFulltext } from "../modules/policy/backend/domain/fulltext-runtime.ts";
import { provenFulltextCandidates } from "../modules/policy/backend/domain/translation-memory.ts";
import { setPolicyProcessingPaused } from "../modules/policy/backend/core/processing-control.ts";
import { readPolicyFulltextRun } from "../modules/policy/backend/domain/fulltext-store.ts";
import type { PolicyOriginalInput } from "../modules/policy/backend/core/types.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

const root = await initializeDb("test");
// Requests name sources by hash only (translation memory); replies are {sourceHash, zh}.
type Part = { sourceHash: string; source: string; format: string };
let transform = (part: Part): Record<string, unknown> => ({ sourceHash: part.sourceHash, zh: translate(part) });
let beforeResponse = async () => {};
let extraParts: Part[] = [];
let usage: { prompt_tokens: number; completion_tokens: number } | null = { prompt_tokens: 50, completion_tokens: 20 };
const requests: { parts: Part[] }[] = [];
const provider = await stub(async (_hit, req) => {
  const body = JSON.parse(req.body),
    input = JSON.parse(body.messages.at(-1).content);
  requests.push(input);
  await beforeResponse();
  return {
    id: `synthetic-${requests.length}`,
    choices: [{ message: { content: JSON.stringify({ parts: [...input.parts, ...extraParts].map(transform) }) }, finish_reason: "stop" }],
    usage,
  };
});
Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "synthetic-test-only", LLM_MODEL: "unchanged-policy-fixture-model" });
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
const profile = { bodySelector: "article", attachmentSelector: null, maxBytes: 2_000_000, maxResources: 8, maxPages: 40, maxTextBytes: 2_000_000 };
async function original(count = 1, fullText: "allow" | "deny" = "allow") {
  const id = `runtime-${tag()}`,
    url = `https://source.invalid/${id}`;
  await sql`INSERT INTO sources(id,name,kind,lane,enabled) VALUES(${id},${id},'external','policy',false)`;
  await grantDateFixture(id, [url], fullText);
  const value: PolicyOriginalInput = {
    sourceId: id,
    permissionVersion: 1,
    identity: { jurisdiction: "AR", authority: id, documentType: "decree", documentNumber: "fixture-1", officialUrl: url },
    versionKey: "official-1",
    language: "en",
    kind: "original",
    officialTitle: "Synthetic mining decree",
    expectedHead: null,
    catalogueClosed: true,
    resources: [
      {
        url,
        mediaType: "text/html; charset=utf-8",
        attachment: false,
        required: true,
        state: "acquired",
        // The source id keeps every fixture's text distinct, so translation memory does not answer across tests.
        body: Buffer.from(`<article>${Array.from({ length: count }, (_, i) => `<p>Permit ${id} applies at ${i + 10} kg.</p>`).join("")}</article>`),
        reason: null,
      },
    ],
  };
  return { value, record: await recordPolicyOriginal(value) };
}
after(async () => {
  await provider.close();
  await closeDb();
});

test("complete originals resume by checkpoint and real responses; actual resource sequence is never fabricated", async () => {
  const f = await original(13),
    before = requests.length;
  const first = await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 1 });
  assert.equal(first.status, "incomplete");
  assert.equal("acceptedParts" in first && first.acceptedParts, 12);
  const second = await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 1 });
  assert.equal(second.status, "program_validated");
  assert.equal("acceptedParts" in second && second.acceptedParts, 13);
  assert.equal(requests.length - before, 2);
  const [checkpoint] = await sql`SELECT receipt_id,attempt_id FROM policy.fulltext_parts WHERE source_hash=${requests[before]!.parts[0]!.sourceHash}`;
  const receipt = await readPolicyResponse({ receiptId: checkpoint!.receipt_id, attemptId: checkpoint!.attempt_id });
  assert.equal(receipt?.purpose, "policy_fulltext");
  assert.equal(receipt?.knownUsage, true);
  assert.equal(await readPolicyResponse({ receiptId: checkpoint!.receipt_id, attemptId: "not-an-attempt" }), null);
  const reused = await runPolicyFulltext(f.record.expressionId, profile, { root });
  assert.equal(reused.status, "program_validated");
  assert.ok("runId" in reused && (await readPolicyFulltextRun(reused.runId))?.run.snapshot.sequence === 1);
  assert.equal(requests.length - before, 2);
  const rows = await sql`SELECT request FROM receipts WHERE request->'sourceIds' ? ${f.value.sourceId}`;
  for (const row of rows)
    for (const material of row.request.manifest.materials) {
      assert.equal(material.revision, 1);
      assert.match(material.material_id, /^[a-f0-9]{64}$/);
      assert.equal(material.content_hash, (await readPolicyOriginal(f.record.expressionId))!.resources[0]!.sha256);
    }
  assert.equal(
    (
      await sql`SELECT count(*)::int n FROM policy.fulltext_parts WHERE source_hash IN ${sql(requests.slice(before).flatMap((r) => r.parts.map((p) => p.sourceHash)))}`
    )[0]!.n,
    13,
  );
  assert.equal("semantic_verified" in reused && reused.semantic_verified, false);
  assert.equal("runtime_authorization" in reused && reused.runtime_authorization, "none");
});

test("a translation that may not be shown is not bought: the original is read as it is, until the source permits one", async () => {
  const f = await original(3, "deny"),
    before = requests.length;
  const asItIs = await runPolicyFulltext(f.record.expressionId, profile, { root });
  assert.deepEqual([asItIs.status, "requestsAttempted" in asItIs && asItIs.requestsAttempted, requests.length], ["program_validated", 0, before]);
  if (!("runId" in asItIs) || !asItIs.runId) return assert.fail("no run");
  const stored = (await readPolicyFulltextRun(asItIs.runId))!;
  assert.equal(stored.run.plan.context.translation, "none");
  const { candidates } = await provenFulltextCandidates(stored.run);
  assert.equal(validatePolicyFulltextCandidate(stored.run.plan, candidates).status, "program_validated");
  // A run that is to be translated takes no original for its translation.
  const { translation: _, ...context } = stored.run.plan.context;
  assert.equal(validatePolicyFulltextCandidate({ ...stored.run.plan, context }, candidates).status, "incomplete");

  const current = (await readCurrentSourcePolicy(f.value.sourceId))!;
  await saveSourcePolicy(
    f.value.sourceId,
    {
      policy: { ...current, permission_version: 2, permissions: { ...current.permissions, public_translation: "allow" } },
      expectedVersion: 1,
      reason: "Permitted now",
    },
    "test",
  );
  const next = await recordPolicyOriginal({ ...f.value, permissionVersion: 2, expectedHead: f.record.revisionId });
  assert.equal(next.created, true);
  assert.equal((await runPolicyFulltext(next.expressionId, profile, { root })).status, "program_validated");
  assert.equal(requests.length - before, 1);
});

test("a checkpoint write crash reuses the received raw response without buying another call", async () => {
  const f = await original(),
    before = requests.length;
  await sql.unsafe(
    `CREATE FUNCTION policy.fixture_fail_part() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture checkpoint crash'; END $$; CREATE TRIGGER fixture_fail_part BEFORE INSERT ON policy.fulltext_parts FOR EACH ROW EXECUTE FUNCTION policy.fixture_fail_part();`,
  );
  try {
    await assert.rejects(runPolicyFulltext(f.record.expressionId, profile, { root }), /fixture checkpoint crash/);
  } finally {
    await sql.unsafe("DROP TRIGGER fixture_fail_part ON policy.fulltext_parts; DROP FUNCTION policy.fixture_fail_part();");
  }
  const recovered = await runPolicyFulltext(f.record.expressionId, profile, { root });
  assert.equal(recovered.status, "program_validated");
  assert.equal(requests.length - before, 1);
});

test("two known paid failures remain capped after regrouping and another original revision", async () => {
  const f = await original(),
    before = requests.length,
    normal = transform;
  transform = (p) => ({ ...normal(p), sourceHash: "0".repeat(64) });
  try {
    await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 2 });
    assert.equal(requests.length - before, 2);
    const revision = await recordPolicyOriginal({
      ...f.value,
      expectedHead: f.record.revisionId,
      resources: [
        {
          ...f.value.resources[0]!,
          body: Buffer.from(`<article><p>Permit ${f.value.sourceId} applies at 10 kg.</p><p>Permit ${f.value.sourceId} applies at 30 kg.</p></article>`),
        },
      ],
    });
    assert.equal((await readPolicyOriginal(revision.expressionId))!.sequence, 2);
    const capped = await runPolicyFulltext(revision.expressionId, profile, { root, maxRequests: 2 });
    assert.equal(capped.status, "blocked_retry_limit");
    assert.equal(requests.length - before, 2);
  } finally {
    transform = normal;
  }
});

test("pause while paid work is in flight leaves receipts but no promoted checkpoint; explicit resume reuses it", async () => {
  const f = await original(),
    started = gate(),
    finish = gate(),
    before = requests.length;
  beforeResponse = async () => {
    started.open();
    await finish.promise;
  };
  const pending = runPolicyFulltext(f.record.expressionId, profile, { root });
  await started.promise;
  await setPolicyProcessingPaused(f.record.expressionId, { expectedVersion: 1, paused: true, reason: "synthetic pause", actor: "test" });
  finish.open();
  assert.equal((await pending).status, "stale");
  beforeResponse = async () => {};
  assert.equal((await runPolicyFulltext(f.record.expressionId, profile, { root })).status, "paused");
  assert.equal(
    (await sql`SELECT count(*)::int n FROM policy.fulltext_parts WHERE source_hash IN ${sql(requests[before]!.parts.map((p) => p.sourceHash))}`)[0]!.n,
    0,
  );
  await setPolicyProcessingPaused(f.record.expressionId, { expectedVersion: 2, paused: false, reason: "synthetic resume", actor: "test" });
  assert.equal((await runPolicyFulltext(f.record.expressionId, profile, { root })).status, "program_validated");
  assert.equal(requests.length - before, 1);
});

test("open extraction gaps never reach the paid gateway; a list of attachments nobody closed is none", async () => {
  const f = await original(),
    before = requests.length;
  const [page] = f.value.resources;
  const broken = await recordPolicyOriginal({
    ...f.value,
    expectedHead: f.record.revisionId,
    resources: [{ ...page!, body: Buffer.from("<article><p>Permit applies at \uFFFD kg.</p></article>") }],
  });
  assert.equal((await runPolicyFulltext(broken.expressionId, profile, { root })).status, "incomplete");
  assert.equal(requests.length, before);
  const open = await recordPolicyOriginal({ ...f.value, expectedHead: broken.revisionId, catalogueClosed: false });
  assert.equal((await runPolicyFulltext(open.expressionId, profile, { root })).status, "program_validated");
});

test("received parts without usage remain reusable and their cost stays unknown", async () => {
  const f = await original(13),
    before = requests.length;
  usage = null;
  try {
    const blocked = await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 2 });
    assert.equal(blocked.status, "program_validated");
    assert.equal(requests.length - before, 2);
    assert.equal((await runPolicyFulltext(f.record.expressionId, profile, { root })).status, "program_validated");
    assert.equal(requests.length - before, 2);
  } finally {
    usage = { prompt_tokens: 50, completion_tokens: 20 };
  }
});

test("a newer immutable original rejects the in-flight old result and uses the actual next sequence", async () => {
  const f = await original(),
    started = gate(),
    finish = gate();
  beforeResponse = async () => {
    started.open();
    await finish.promise;
  };
  const pending = runPolicyFulltext(f.record.expressionId, profile, { root });
  await started.promise;
  const next = await recordPolicyOriginal({
    ...f.value,
    expectedHead: f.record.revisionId,
    resources: [{ ...f.value.resources[0]!, body: Buffer.from(`<article><p>Permit ${f.value.sourceId} applies at 25 kg.</p></article>`) }],
  });
  finish.open();
  assert.equal((await pending).status, "stale");
  beforeResponse = async () => {};
  const current = await runPolicyFulltext(next.expressionId, profile, { root });
  assert.equal(current.status, "program_validated");
  const rows = await sql`SELECT request FROM receipts WHERE request->'sourceIds' ? ${f.value.sourceId} ORDER BY id`;
  assert.deepEqual(
    rows.map((r) => r.request.manifest.materials[0].revision),
    [1, 2],
  );
  assert.equal(rows[0]!.request.manifest.materials[0].material_id, rows[1]!.request.manifest.materials[0].material_id);
});

test("a model cannot smuggle an unrequested part of the same plan into a paid checkpoint", async () => {
  const f = await original(13),
    before = requests.length;
  beforeResponse = async () => {
    const [row] = await sql`SELECT plan FROM policy.fulltext_runs WHERE expression_id=${f.record.expressionId}`;
    extraParts = [row!.plan.parts[12]];
  };
  try {
    const partial = await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 1 });
    assert.equal(partial.status, "incomplete");
    assert.equal("acceptedParts" in partial && partial.acceptedParts, 12);
    assert.equal((await sql`SELECT count(*)::int n FROM policy.fulltext_parts WHERE source_hash=${extraParts[0]!.sourceHash}`)[0]!.n, 0);
  } finally {
    beforeResponse = async () => {};
    extraParts = [];
  }
  const complete = await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 1 });
  assert.equal(complete.status, "program_validated");
  assert.equal(requests.length - before, 2);
  assert.equal(requests[before + 1]!.parts.length, 1);
});

test("two returned bad responses without token usage still exhaust the per-part request limit", async () => {
  const f = await original(),
    before = requests.length,
    normal = transform;
  usage = null;
  transform = (p) => ({ ...normal(p), sourceHash: "0".repeat(64) });
  try {
    await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 2 });
    assert.equal(requests.length - before, 2);
    assert.equal((await runPolicyFulltext(f.record.expressionId, profile, { root, maxRequests: 2 })).status, "blocked_retry_limit");
    assert.equal(requests.length - before, 2);
  } finally {
    transform = normal;
    usage = { prompt_tokens: 50, completion_tokens: 20 };
  }
});
