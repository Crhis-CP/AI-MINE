import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { POLICY_MODEL_BINDING_VERSION } from "../modules/policy/backend/core/quality-binding.ts";
import { policyInterpretationQualityRecipe } from "../modules/policy/backend/domain/references.ts";
import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test, type TestContext } from "node:test";
import { beijingDate, isoWeekLabel } from "@amp/contracts/time";
import { closeDb, sql } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { getBoss, stopBoss, recordRun } from "@amp/backend/jobs/queue";
import { publishPolicyPublication } from "../modules/policy/backend/publication/policies-publish.ts";
import { listPolicies, policyDetail, policyReading } from "../modules/policy/backend/read.ts";
import { installPolicyQualityRelease } from "../modules/policy/backend/domain/quality.ts";
import { sha256 } from "../packages/backend/src/lib/ids.ts";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import {
  readPolicyWorkflow,
  advancePolicyMaterial,
  discoverPolicyWorkflows,
  policyWorkflowFailed,
  type PolicyAutomationPorts,
  type PolicyStage,
  type PublishResult,
} from "../modules/policy/backend/domain/automation.ts";
import { loadPolicyInterpretation } from "../modules/policy/backend/domain/interpretation-runtime.ts";
import { CrawlDeferred } from "@amp/backend/acquisition/crawl";
import { policyQueues, registerPolicyJobs, sweepPolicyMaterials } from "../modules/policy/backend/jobs.ts";
import { discovered, fixture } from "./policy-automation-fixture.ts";
import { answer } from "./policy-automation-provider.ts";
const requests: unknown[] = [];
const provider = await stub(async (_hit, req) => {
  const input = JSON.parse(JSON.parse(req.body).messages.at(-1).content);
  requests.push(input);
  return {
    id: `synthetic-${requests.length}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(answer(input)) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
});
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  COLLECT_ENABLED: "true",
  COLLECT_POLICY_ENABLED: "true",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
after(async () => {
  await stopBoss();
  await provider.close();
  await closeDb();
});
const published: { expressionId: string; fulltextRunId?: string }[] = [];
const publish: PolicyAutomationPorts["publish"] = async (input) => {
  published.push(input);
  if (input.fulltextRunId) assert.equal((await loadPolicyInterpretation(input.fulltextRunId))?.status, "semantic_verified");
  return publishPolicyPublication(input);
};
const root = new AbortController().signal;
/** The stage tests below exercise the mechanics of archive, full text and recognition; triage itself is covered in policy-triage.test.ts. */
const noTriage: PolicyAutomationPorts["triage"] = {
  needed: async () => false,
  run: async () => ({ status: "not_needed", triage: null, requestsAttempted: 0 }),
  wantsComplete: async () => true,
};

test("a document with nothing left to do is asked for again after half its age, one that waits for its exam at its source's interval", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  let result: PublishResult = { status: "pending", reason: "not_instrument" };
  const ports: PolicyAutomationPorts = {
    publish: async () => result,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    triage: { ...noTriage, wantsComplete: async () => false },
  };
  await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision) VALUES(${f.sourceId},${f.materialId},1)`;
  /** The hours until the document is due again, had it been found so many days ago. The fixture's source asks hourly. */
  const due = async (days: number) => {
    await sql`UPDATE articles SET discovered_at=now()-${days}*interval '1 day' WHERE id=${f.materialId}`;
    await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
    return Math.round(((await readPolicyWorkflow(f.sourceId, f.materialId))!.next_check_at.getTime() - Date.now()) / 3_600_000);
  };
  assert.deepEqual([await due(0), await due(20), await due(400)], [1, 240, 4800]);
  result = { status: "published", mode: "basic_facts", policyId: "", editionId: "", pending: "quality" };
  assert.equal(await due(20), 240, "basic facts are all there will be");
  await sql`UPDATE policy.material_workflows SET status='semantic_verified' WHERE material_id=${f.materialId}`;
  assert.equal(await due(20), 1);
});

test("a provider that turns a question away is asked again after a whole interval, however long ago the page was had", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  let status: "provider_unavailable" | "blocked_unknown" | "blocked_retry_limit";
  const ports: PolicyAutomationPorts = {
    publish,
    triage: noTriage,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    fulltext: async () => ({ status, runId: "synthetic-run", requestsAttempted: 1, semantic_verified: false, runtime_authorization: "none" }),
  };
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  /** The step it stays at and the hours until its next turn. The fixture's source asks hourly, and was asked five hours ago. */
  const after = async (answer: typeof status) => {
    status = answer;
    await sql`UPDATE policy.material_workflows SET stage='fulltext',status='pending',looked_at=now()-interval '5 hours' WHERE material_id=${f.materialId}`;
    await advancePolicyMaterial(job, "fulltext", ports, { root, collectionEnabled: true });
    const row = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
    return [row.stage, Math.max(0, Math.round((row.next_check_at.getTime() - Date.now()) / 3_600_000))];
  };
  assert.deepEqual(await after("blocked_retry_limit"), ["acquire", 0], "only another original helps, and its look is due");
  assert.deepEqual(await after("provider_unavailable"), ["fulltext", 1]);
  assert.deepEqual(await after("blocked_unknown"), ["acquire", 1], "until it is settled what became of the call");
});

test("pg-boss lane jobs progress acquired HTML through actual fulltext receipts and verified interpretation before calling publication", async () => {
  const f = await fixture();
  f.setText("Published Regulation: Mining threshold at 10 kg.");
  const ports = { publish, capture: (sourceId: string, materialId: string) => capturePolicyMaterial(sourceId, materialId, f.get) };
  const boss = await getBoss();
  // A fixed off-peak clock (Saturday) so the run never waits for the provider's off-peak window.
  await registerPolicyJobs(boss, ports, { now: () => new Date("2026-11-07T12:00:00Z") });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    await recordRun("policy.pipeline.sweep", sweepPolicyMaterials);
    const row = await readPolicyWorkflow(f.sourceId, f.materialId);
    if (row?.status === "semantic_verified") break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const final = await readPolicyWorkflow(f.sourceId, f.materialId);
  assert.equal(final?.status, "semantic_verified");
  assert.equal(final.reason, "quality");
  const publicList = await listPolicies({ page: 1, page_size: 20 });
  const visible = publicList.items.find((item) => item.original_url === f.url);
  assert.equal(visible?.interpretation_state, "basic_facts", "synthetic execution does not grant real quality qualification");
  assert.equal(visible?.summary, null);
  assert.ok(final.fulltext_run_id);
  assert.ok(published.some((input) => input.fulltextRunId === final.fulltext_run_id));
  // One triage (TASK-0921), one translation; the interpretation and the headline, each read a second time (TASK-1064).
  assert.equal(requests.length, 6);
  assert.equal((await sql`SELECT verdict FROM policy.triage_results WHERE revision_id=${final.document_revision_id}`)[0]?.verdict, "mining_instrument");
  const rows = await sql`SELECT job,detail FROM job_runs WHERE job LIKE 'policy.pipeline.%' AND status='ok'`;
  assert.ok(rows.some((row) => row.job === "policy.pipeline.fulltext"));
  assert.ok(rows.some((row) => row.job === "policy.pipeline.interpret"));
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${f.materialId}`)[0].processing_state, "new");
  await boss.offWork("policy.acquire");
  await boss.offWork("policy.triage");
  await boss.offWork("policy.fulltext");
  await boss.offWork("policy.vision");
  await boss.offWork("policy.interpret");
  await boss.offWork("policy.publish");
  const before = requests.length;
  await advancePolicyMaterial({ lane: "policy", sourceId: f.sourceId, materialId: f.materialId }, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(requests.length, before, "periodic unchanged recheck only republishes trusted saved output");
  // Nor does one after a page that could not be had: the stages it goes through again find what they paid for.
  const turn = (stage: PolicyStage, capture: PolicyAutomationPorts["capture"] = ports.capture) =>
    advancePolicyMaterial({ lane: "policy", sourceId: f.sourceId, materialId: f.materialId }, stage, { ...ports, capture }, { root, collectionEnabled: true });
  assert.equal((await turn("acquire", async () => ({ status: "identity" }))).status, "identity");
  for (const stage of ["acquire", "fulltext", "interpret", "publish"] as const) await turn(stage);
  assert.deepEqual((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "semantic_verified");
  assert.equal(requests.length, before);
  const loaded = (await loadPolicyInterpretation(final.fulltext_run_id))!;
  const qualityInput = {
    sourceIds: [f.sourceId],
    languages: [loaded.run.snapshot.language],
    fulltextRecipe: loaded.run.plan.context.recipeVersion,
    interpretationRecipe: policyInterpretationQualityRecipe(loaded.recipeVersion),
    models: loaded.models,
    reviewedBy: "owner",
    reviewEvidence: "SYNTHETIC isolated test qualification only; no actual Owner quality approval",
    evaluationHash: sha256(`synthetic-only:${loaded.contentHash}`),
    reviewedAt: new Date(Date.now() - 1000).toISOString(),
    validUntil: new Date(Date.now() + 3600_000).toISOString(),
  };
  const qualityId = await installPolicyQualityRelease(qualityInput);
  await advancePolicyMaterial({ lane: "policy", sourceId: f.sourceId, materialId: f.materialId }, "acquire", ports, { root, collectionEnabled: true });
  const complete = await publishPolicyPublication({ expressionId: final.expression_id!, fulltextRunId: final.fulltext_run_id });
  assert.equal(complete.status, "published");
  if (complete.status !== "published") return;
  assert.equal(complete.mode, "complete");
  const detail = await policyDetail(complete.policyId, {});
  assert.equal(detail.interpretation_state, "complete");
  assert.ok(detail.guide);
  assert.ok(detail.impacts.length);
  assert.ok(detail.reading?.next_cursor);
  const reading = await policyReading(complete.policyId, {
    expression_id: detail.reading!.expression_id,
    document_revision_id: detail.reading!.document_revision_id,
    cursor: detail.reading!.next_cursor!,
    limit: 20,
  });
  assert.ok(reading.blocks.length);
  const original = detail.expressions.find((e) => e.kind === "original")!;
  const originalDetail = await policyDetail(complete.policyId, { expression_id: original.id });
  const originalPage = await policyReading(complete.policyId, {
    expression_id: original.id,
    document_revision_id: original.document_revision_id,
    cursor: originalDetail.reading!.next_cursor!,
    limit: 20,
  });
  assert.deepEqual(
    reading.blocks.map((b) => b.block_id),
    originalPage.blocks.map((b) => b.block_id),
    "actual publisher aligns both reading streams by the source part",
  );
  const { policyPublicVersions } = await import("../modules/policy/backend/read.ts");
  const { planPolicyReport } = await import("../modules/policy/backend/publication/policy-report-plan.ts");
  const { savePolicyReport } = await import("../modules/policy/backend/publication/policy-report-store.ts");
  const { policyReport } = await import("../modules/policy/backend/reports.ts");
  const draft = planPolicyReport(
    "weekly",
    isoWeekLabel(beijingDate(discovered.getTime())),
    await policyPublicVersions(),
    [],
    { name: "Synthetic report", url: "https://source.invalid/" },
    new Date(),
  );
  const reportRef = await savePolicyReport(draft);
  const report = await policyReport(reportRef.id!, { limit: 50 });
  const referenced = report.groups.flatMap((g) => g.documents).find((d) => d.policy.id === complete.policyId)!;
  assert.ok(referenced.versions[0]!.main_points?.length);
  assert.ok(referenced.versions[0]!.impacts?.length);
  assert.ok(referenced.versions[0]!.evidence_references?.length);
  assert.deepEqual(referenced.versions[0]!.impacts, detail.impacts, "report uses the exact qualified edition, including its conditions and exceptions");
  const retry = await publishPolicyPublication({ expressionId: final.expression_id! });
  assert.equal(retry.status, "published");
  assert.equal("editionId" in retry && retry.editionId, complete.editionId);
  assert.equal("mode" in retry && retry.mode, "complete");
  const [timeBefore] = await sql`SELECT released_at,discovered_at FROM publication.policy_editions WHERE id=${complete.editionId}`;
  // A pre-upgrade window has no physical binding. Reading and the metadata-preservation branch must downgrade it immediately.
  await sql`UPDATE publication.policy_quality_windows SET binding_version=NULL WHERE id=${qualityId}`;
  await sql`UPDATE policy.quality_releases SET models=ARRAY['synthetic-model'] WHERE id=${qualityId}`;
  assert.equal((await policyDetail(complete.policyId, {})).interpretation_state, "basic_facts");
  const legacyRetry = await publishPolicyPublication({ expressionId: final.expression_id! });
  assert.equal("mode" in legacyRetry && legacyRetry.mode, "basic_facts");
  const replacement = await installPolicyQualityRelease(qualityInput);
  const restored = await publishPolicyPublication({ expressionId: final.expression_id!, fulltextRunId: final.fulltext_run_id });
  assert.equal("mode" in restored && restored.mode, "complete");
  assert.equal((await policyDetail(complete.policyId, {})).interpretation_state, "complete");
  assert.equal(
    (await sql`SELECT binding_version FROM publication.policy_quality_windows WHERE id=${replacement}`)[0].binding_version,
    POLICY_MODEL_BINDING_VERSION,
  );
  assert.equal("editionId" in restored && restored.editionId, complete.editionId);
  assert.deepEqual((await sql`SELECT released_at,discovered_at FROM publication.policy_editions WHERE id=${complete.editionId}`)[0], timeBefore);
  assert.equal(requests.length, before, "quality recheck and reading must never call a model");
});

test("unknown paid outcomes stay blocked across unchanged reacquisition, while a changed original starts from its current revision", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  let attempts = 0;
  const ports: PolicyAutomationPorts = {
    publish,
    triage: noTriage,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    fulltext: async () => {
      attempts++;
      return { status: "blocked_unknown", runId: "synthetic-run", requestsAttempted: 1, semantic_verified: false, runtime_authorization: "none" };
    },
  };
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  await advancePolicyMaterial(job, "fulltext", ports, { root, collectionEnabled: true });
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(attempts, 1);
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "blocked_unknown");
  f.setText("Changed original 11 kg.");
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.stage, "fulltext");
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "pending");
});

const withRecognition = (t: TestContext) => {
  process.env.POLICY_VISION_ENABLED = "true";
  t.after(() => {
    delete process.env.POLICY_VISION_ENABLED;
  });
};

test("recognition is resumed until it is done and goes back to the full text; what is missing after it stops the loop", async (t) => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  withRecognition(t);
  const asked: (boolean | undefined)[] = [];
  const ports: PolicyAutomationPorts = {
    publish,
    triage: noTriage,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    fulltext: async () => ({
      status: "incomplete",
      revisionId: "synthetic",
      gaps: ["scan"],
      requests: [],
      ...(asked.length < 2 ? { waits: true as const } : {}),
    }),
    recognise: async (_id, _profile, { mainOnly }) => ({ status: asked.push(mainOnly) === 1 ? "partial" : "recognised" }),
  };
  for (const stage of ["acquire", "fulltext", "vision", "vision", "fulltext"] as const)
    await advancePolicyMaterial(job, stage, ports, { root, collectionEnabled: true });
  assert.deepEqual(asked, [false, false], "after the triage the attachments are recognised with the rest");
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "incomplete");
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(asked.length, 2);
});

test("a scan is recognised before the triage, and only the document itself; without the switch it waits for a person", async (t) => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  let triaged = false,
    recognised = false;
  const asked: (boolean | undefined)[] = [],
    stages: string[] = [],
    structured: string[] = [];
  const ports: PolicyAutomationPorts = {
    publish,
    triage: {
      needed: async () => !triaged,
      run: async () => {
        triaged = true;
        return { status: "not_needed", triage: null, requestsAttempted: 0 };
      },
      wantsComplete: async () => true,
    },
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    structure: async (expressionId) => {
      structured.push(expressionId);
      return recognised ? null : "unrecognised";
    },
    fulltext: async () => ({ status: "incomplete", revisionId: "synthetic", gaps: ["scan"], requests: [], waits: true }),
    recognise: async (_id, _profile, { mainOnly }) => {
      asked.push(mainOnly);
      recognised = true;
      return { status: "recognised" };
    },
  };
  const turn = async () => {
    const { stage } = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
    stages.push(stage);
    await advancePolicyMaterial(job, stage, ports, { root, collectionEnabled: true });
  };
  withRecognition(t);
  for (let i = 0; i < 5; i++) await turn();
  // It is not fetched again in between: other bytes would be another payment.
  assert.deepEqual(stages, ["acquire", "vision", "triage", "fulltext", "vision"]);
  assert.deepEqual(asked, [true, false]);
  assert.equal(structured.length, 2, "its provisions are read once its words are known");
  delete process.env.POLICY_VISION_ENABLED;
  await turn();
  const row = await readPolicyWorkflow(f.sourceId, f.materialId);
  assert.deepEqual([row?.stage, row?.status], ["acquire", "needs_manual"]);
  assert.equal(asked.length, 2, "nothing more is recognised once the switch is off");
  await turn();
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "needs_manual");
  process.env.POLICY_VISION_ENABLED = "true";
  await turn();
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.stage, "fulltext", "once it is allowed again the document goes on by itself");
});

/** The fixture's page names a PDF as the original. */
async function linkedPdf(file: string) {
  const f = await fixture(),
    url = `${f.url}.pdf`,
    pdf = readFileSync(`tests/fixtures/policy/${file}`);
  f.profile.originalLinkSelector = "a.original";
  await sql`UPDATE sources SET config=${sql.json({ policyProfile: f.profile })} WHERE id=${f.sourceId}`;
  const get = async (address: string) => {
    if (address === url) return { status: 200, url, headers: new Headers({ "content-type": "application/pdf" }), body: pdf, text: () => "" };
    const response = await f.get(address);
    response.body = Buffer.from(response.body.toString().replace("</html>", `<a class="original" href="${url}">Original</a></html>`));
    return response;
  };
  await discoverPolicyWorkflows();
  const ports: PolicyAutomationPorts = { publish, triage: noTriage, capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, get) };
  const run = async (...stages: PolicyStage[]) => {
    for (const stage of stages)
      await advancePolicyMaterial({ lane: "policy", sourceId: f.sourceId, materialId: f.materialId }, stage, ports, { root, collectionEnabled: true });
    return (await readPolicyWorkflow(f.sourceId, f.materialId))!;
  };
  return { run };
}

test("official landing-page metadata binds the linked PDF, whose text layer is read like a page", async () => {
  const { run } = await linkedPdf("text.pdf"),
    before = requests.length;
  const row = await run("acquire", "fulltext");
  assert.deepEqual([row.stage, row.status], ["interpret", "pending"]);
  assert.match(JSON.stringify(requests.slice(before)), /"phase"|"parts"/u);
});

test("a scan stops for a person when no account pays for recognition, and no model is asked about it", async (t) => {
  withRecognition(t);
  const { run } = await linkedPdf("scan.pdf"),
    before = requests.length;
  const row = await run("acquire", "fulltext", "vision");
  assert.deepEqual([row.stage, row.status], ["acquire", "needs_manual"]);
  assert.match(row.reason ?? "", /没有可用的文字识别账户/);
  assert.equal(requests.length, before);
});

test("collection and model switches leave resumable work without making a new network or model request", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  let modelCalls = 0;
  const ports: PolicyAutomationPorts = {
    publish,
    triage: noTriage,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    fulltext: async () => {
      modelCalls++;
      throw new Error("model switch must be checked before runtime dispatch");
    },
  };
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: false });
  assert.equal(f.hits(), 0);
  assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.status, "collection_paused");
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  config.modelCallsEnabled = false;
  try {
    await advancePolicyMaterial(job, "fulltext", ports, { root, collectionEnabled: true });
    const row = await readPolicyWorkflow(f.sourceId, f.materialId);
    assert.equal(row?.stage, "fulltext");
    assert.equal(row?.status, "pending");
    assert.equal(modelCalls, 0);
  } finally {
    config.modelCallsEnabled = true;
    await installUsageFixtureForModel("default", sql);
  }
});

test("provider and receipt waits resume their original stage without changing the original or losing checkpoints", async () => {
  for (const waiting of ["provider_unavailable", "waiting_receipt"] as const) {
    const f = await fixture(),
      job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
    await discoverPolicyWorkflows();
    let attempts = 0;
    const ports: PolicyAutomationPorts = {
      publish,
      triage: noTriage,
      capture: (s, m) => capturePolicyMaterial(s, m, f.get),
      fulltext: async () => {
        attempts++;
        return { status: waiting, runId: "synthetic-run", requestsAttempted: 0, semantic_verified: false, runtime_authorization: "none" };
      },
    };
    await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
    await advancePolicyMaterial(job, "fulltext", ports, { root, collectionEnabled: true });
    const before = await readPolicyWorkflow(f.sourceId, f.materialId);
    assert.equal(before?.stage, "fulltext");
    assert.equal(before?.status, waiting);
    await advancePolicyMaterial(job, "fulltext", ports, { root, collectionEnabled: true });
    assert.equal(attempts, 2);
    assert.equal((await readPolicyWorkflow(f.sourceId, f.materialId))?.document_revision_id, before!.document_revision_id);
    const visible = (await listPolicies({})).items.find((p) => p.original_url === f.url)!;
    const gaps = (await policyDetail(visible.id)).gaps;
    assert.ok(gaps.includes("完整解读暂不可用，可先查看基本事实和官方原文。"));
    assert.doesNotMatch(gaps.join("\n"), /自动复查|回执|处理服务/);
  }
});

test("the bounded discovery sweep wakes completed old recipes without forging an acquisition revision", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  const ports: PolicyAutomationPorts = { publish, triage: noTriage, capture: (s, m) => capturePolicyMaterial(s, m, f.get) };
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  const before = await readPolicyWorkflow(f.sourceId, f.materialId);
  await sql`UPDATE policy.material_workflows SET status='published',stage='acquire',processing_recipe_hash='older-recipe',next_check_at=now()+interval '10 days' WHERE source_id=${f.sourceId} AND material_id=${f.materialId}`;
  await discoverPolicyWorkflows(100);
  const due = await readPolicyWorkflow(f.sourceId, f.materialId);
  assert.ok(due!.next_check_at.getTime() <= Date.now());
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  const after = await readPolicyWorkflow(f.sourceId, f.materialId);
  assert.equal(after!.stage, "fulltext");
  assert.equal(after!.document_revision_id, before!.document_revision_id);
  assert.notEqual(after!.processing_recipe_hash, "older-recipe");
});

test("a page that cannot be had is asked for once for new settings or a new recipe, not in every sweep, and goes on once it is there", async () => {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId },
    row = async () => (await readPolicyWorkflow(f.sourceId, f.materialId))!,
    due = async () => {
      await discoverPolicyWorkflows(200);
      return (await row()).next_check_at.getTime() <= Date.now();
    };
  let answer: "page" | "identity" | "refused" = "page";
  const ports: PolicyAutomationPorts = {
    publish,
    triage: noTriage,
    capture: async (sourceId, materialId) => {
      if (answer === "refused") throw new Error("crawl_http_403");
      return answer === "identity" ? { status: "identity" } : capturePolicyMaterial(sourceId, materialId, f.get);
    },
  };
  const ask = async () => {
    try {
      await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
    } catch {
      await policyWorkflowFailed(job, "acquire");
    }
    return (await row()).status;
  };
  // A document at rest: the next time it would be asked for is a month away.
  await sql`UPDATE sources SET config=${sql.json({ policyProfile: { ...f.profile, recheckMinutes: 43_200 } } as never)} WHERE id=${f.sourceId}`;
  await sql`UPDATE articles SET discovered_at=now()-interval '10 days' WHERE id=${f.materialId}`;
  await discoverPolicyWorkflows(200);
  assert.deepEqual([await ask(), (await row()).stage], ["pending", "fulltext"]);
  for (const [refusal, status] of [
    ["identity", "identity"],
    ["refused", "metadata_unavailable"],
  ] as const) {
    answer = refusal;
    await sql`UPDATE policy.material_workflows SET processing_recipe_hash='older-recipe' WHERE material_id=${f.materialId}`;
    assert.equal(await due(), true);
    assert.equal(await ask(), status);
    assert.equal(await due(), false, "asked with this recipe already");
    await sql`UPDATE sources SET config=jsonb_set(config,'{policyProfile,printed}','{"title":[{"selector":"h1"}]}') WHERE id=${f.sourceId}`;
    assert.equal(await due(), true, "its source says something else of it now");
    assert.equal(await ask(), status);
    assert.equal(await due(), false);
    answer = "page";
    assert.deepEqual([await ask(), (await row()).stage], ["pending", "fulltext"], "what stopped it has gone, so it goes on");
    await sql`UPDATE sources SET config=config #- '{policyProfile,printed}' WHERE id=${f.sourceId}`;
  }
});

test("a site that does not answer is asked again after half the time the run has waited, at most a day, however long it wants to rest; the pace of a site is kept as it is", async () => {
  const f = await fixture();
  await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision) VALUES(${f.sourceId},${f.materialId},1)`;
  const minutes = async () => Math.round(((await readPolicyWorkflow(f.sourceId, f.materialId))!.next_check_at.getTime() - Date.now()) / 60_000);
  /** The minutes until the document is asked for again, by a run that began so many hours ago; the site wants to rest for so many minutes. */
  const wait = async (reason: string, hours: number, rest = 1) => {
    const error = new CrawlDeferred(new Date(Date.now() + rest * 60_000), `${reason}-${hours}-${rest}`, reason),
      [acquire] = policyQueues({
        publish,
        capture: async () => {
          throw Object.assign(error, { runningSince: new Date(Date.now() - hours * 3_600_000) });
        },
      });
    await acquire!.run([{ lane: "policy", sourceId: f.sourceId, materialId: f.materialId }]);
    return minutes();
  };
  assert.deepEqual(
    [await wait("transport_unavailable", 0), await wait("transport_unavailable", 1), await wait("HTTP 503", 10), await wait("robots_unavailable", 1000)],
    [1, 30, 300, 1440],
  );
  for (const reason of ["HTTP 429", "host_pacing"]) {
    assert.equal(await wait(reason, 0, 3 * 1440), 1440, reason);
    await discoverPolicyWorkflows(200);
    assert.equal(await minutes(), 1440, "the sweep in between leaves the document its time");
  }
  assert.equal(await wait("host_pacing", 1000), 1);
});
