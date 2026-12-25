// 法规初筛 (TASK-0921): one cheap model answer per revision decides mining relevance and importance before publication.
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { closeDb, sql } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { stopBoss } from "@amp/backend/jobs/queue";
import { publishPolicyPublication } from "../modules/policy/backend/publication/policies-publish.ts";
import { listPolicies } from "../modules/policy/backend/read.ts";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { readPolicyWorkflow, advancePolicyMaterial, discoverPolicyWorkflows, type PolicyAutomationPorts } from "../modules/policy/backend/domain/automation.ts";
import { policyQueues } from "../modules/policy/backend/jobs.ts";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { regatePolicyDocuments, triageShadowReport } from "../modules/policy/backend/publication/policy-regate.ts";
import { checkTriage, gateWithTriage, triageParts, triageWantsComplete, TRIAGE_CHARS, type TriageResult } from "../modules/policy/backend/domain/triage.ts";
import { fixture } from "./policy-automation-fixture.ts";
import { answer, triageReply } from "./policy-automation-provider.ts";

type Payload = ReturnType<typeof JSON.parse>;
let verdict = "mining_instrument",
  importance: number | null = 4,
  quote: ((input: Payload) => string) | null = null;
const requests: Payload[] = [];
const provider = await stub(async (_hit, req) => {
  const input = JSON.parse(JSON.parse(req.body).messages.at(-1).content);
  requests.push(input);
  let reply = answer(input);
  if (input.document && !input.phase) {
    reply = { ...triageReply(input, verdict), importance: verdict === "mining_instrument" ? importance : null };
    if (quote && input.parts.length) reply.evidence = [{ part: input.parts[0].ref, quote: quote(input) }];
  }
  return {
    id: `synthetic-${requests.length}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
});
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  COLLECT_ENABLED: "true",
  COLLECT_POLICY_ENABLED: "true",
  POLICY_TRIAGE_ENFORCE: "true",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
after(async () => {
  await stopBoss();
  await provider.close();
  await closeDb();
});
const root = new AbortController().signal;
const triageCalls = () => requests.filter((input) => input.document && !input.phase).length;
const reset = () => {
  verdict = "mining_instrument";
  importance = 4;
  quote = null;
};
async function setup() {
  const f = await fixture(),
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  await discoverPolicyWorkflows();
  const ports: PolicyAutomationPorts = {
    publish: publishPolicyPublication,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
    fulltext: async () => ({
      status: "blocked_unknown",
      runId: "synthetic-run",
      requestsAttempted: 0,
      semantic_verified: false,
      runtime_authorization: "none",
    }),
  };
  const visible = async () => (await listPolicies({ page: 1, page_size: 100 })).items.some((item) => item.original_url === f.url);
  return { f, job, ports, visible, row: () => readPolicyWorkflow(f.sourceId, f.materialId) };
}

const parts = [
  { ref: "p1", text: "ARTÍCULO 1°.- Apruébase el régimen de regalías mineras." },
  { ref: "p2", text: "ARTÍCULO 2°.- Comuníquese." },
];
const reply = (extra: Record<string, unknown> = {}) => ({
  verdict: "mining_instrument",
  importance: 5,
  title_zh: "批准矿业权益金制度",
  summary_zh: "批准新的矿业权益金制度，影响全部矿企。",
  themes: ["tax_finance", "tax_finance"],
  evidence: [{ part: "p1", quote: "Apruébase el régimen   de regalías mineras." }],
  reason_zh: "规定矿业权益金",
  ...extra,
});

test("answers are checked against their own request: schema, quotes word for word, importance only for mining instruments", () => {
  const ok = checkTriage(reply(), parts, "r1");
  assert.equal(ok.verdict, "mining_instrument");
  assert.deepEqual(ok.themes, ["tax_finance"], "duplicate themes collapse");
  assert.equal(checkTriage(reply({ evidence: [{ part: "p1", quote: "régimen de impuestos" }] }), parts, "r1").verdict, "uncertain");
  assert.equal(checkTriage(reply({ evidence: [{ part: "p9", quote: "Comuníquese." }] }), parts, "r1").verdict, "uncertain");
  assert.equal(checkTriage(reply({ evidence: [] }), parts, "r1").verdict, "uncertain", "a verdict needs a quote when there is text");
  assert.equal(checkTriage(reply({ importance: null }), parts, "r1").verdict, "uncertain");
  assert.equal(checkTriage(reply({ verdict: "not_mining", importance: 2, summary_zh: null }), parts, "r1").verdict, "uncertain");
  assert.equal(checkTriage("not json", parts, "r1").verdict, "uncertain");
  const title = checkTriage(reply({ evidence: [] }), [], "r1");
  assert.equal(title.verdict, "mining_instrument", "a title-only request may answer without quotes");
});

test("the text head is cut into numbered parts within the character budget", () => {
  const cut = triageParts(`${"a".repeat(1500)}\n\nsegundo párrafo\n${"b".repeat(9000)}`);
  assert.deepEqual(
    cut.slice(0, 4).map((p) => p.ref),
    ["p1", "p2", "p3", "p4"],
  );
  assert.ok(cut.every((p) => p.text.length <= 600));
  assert.equal(
    cut.reduce((n, p) => n + p.text.length, 0),
    TRIAGE_CHARS,
  );
  assert.deepEqual(triageParts("  \n "), []);
  // Where recitals go on for pages, their opening and what the instrument lays down.
  const long = triageParts(
    `Salta, 3 de noviembre de 2026\n${"Que consta en autos.\n".repeat(600)}EL MINISTRO RESUELVE:\nARTÍCULO 1°.- Fíjase el canon minero.\n${"x".repeat(9000)}`,
  );
  const shown = long.map((p) => p.text).join("\n");
  assert.match(shown, /^Salta, 3 de noviembre de 2026\nQue consta/);
  assert.match(shown, /RESUELVE:\nARTÍCULO 1°\.- Fíjase el canon minero\.\nx{600}/);
  assert.ok(shown.replaceAll("\n", "").length <= TRIAGE_CHARS);
});

test("the answer replaces only the keyword reading of mining relevance; structural refusals and uncertain answers leave the gate alone", () => {
  const triage = (v: TriageResult["verdict"]): TriageResult => ({
    verdict: v,
    importance: v === "mining_instrument" ? 3 : null,
    title_zh: "标题",
    summary_zh: null,
    themes: [],
    evidence: [],
    reason_zh: "理由",
    recipe: "policy-triage-2/x",
  });
  const housing = classifyInstrument({
    title: "RESOLUCIÓN N° 0839/2026",
    number: "0839/2026",
    issuer: "Instituto de Desarrollo Urbano y Vivienda",
    text: "VISTO el expediente; RESUELVE: ARTÍCULO 1°.- Adjudícase la vivienda. La Secretaría de Minería toma conocimiento. Minería.",
    language: "es",
  });
  const draft = classifyInstrument({ title: "Proyecto de ley de minería", number: null, issuer: null, text: "", language: "es" });
  assert.equal(draft.reason, "not_final");
  assert.equal(gateWithTriage(draft, triage("mining_instrument")).publishable, false, "a draft stays out whatever the answer");
  const mining = gateWithTriage(housing, triage("not_mining"));
  assert.equal(mining.publishable, false);
  assert.equal(mining.reason, "not_mining");
  assert.match(mining.detail, /^AI 初筛：/);
  assert.match(mining.recipe, /\+policy-triage-2\//);
  assert.equal(gateWithTriage(housing, triage("uncertain")), housing);
  assert.equal(gateWithTriage(housing, null), housing);
  assert.equal(gateWithTriage(housing, triage("not_instrument")).reason, "not_normative");
  // A decision on one mining company that weighs as much as a rule is shown, and stays marked as what it is.
  const permit = classifyInstrument({
    title: "RESOLUCIÓN N° 0840/2026",
    number: "0840/2026",
    issuer: "Secretaría de Minería",
    text: "RESUELVE: ARTÍCULO 1°.- Otórgase a la empresa Cobre Andino S.A. el permiso.",
    language: "es",
  });
  assert.deepEqual([permit.publishable, permit.particular], [false, true]);
  const shown = gateWithTriage(permit, triage("mining_instrument"));
  assert.deepEqual([shown.publishable, shown.particular], [true, true]);
  assert.equal(triageWantsComplete(triage("mining_instrument")), true);
  assert.equal(triageWantsComplete({ ...triage("mining_instrument"), importance: 2 }), false);
  assert.equal(triageWantsComplete(triage("not_mining")), false);
  assert.equal(triageWantsComplete(triage("uncertain")), true, "an undecided answer keeps the earlier path");
  assert.equal(triageWantsComplete(null), true, "no answer keeps the earlier path");
});

test("with the model stages off nothing is triaged and the keyword gate publishes as before", async (t) => {
  reset();
  process.env.POLICY_MODEL_STAGES_ENABLED = "false";
  t.after(() => {
    process.env.POLICY_MODEL_STAGES_ENABLED = "true";
  });
  const { job, ports, visible, row } = await setup();
  const before = triageCalls();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before);
  assert.equal((await row())?.status, "structured");
  assert.equal(await visible(), true);
  assert.equal((await sql`SELECT count(*)::int AS n FROM policy.triage_results WHERE revision_id=${(await row())!.document_revision_id}`)[0]!.n, 0);
});

test("a never-public document waits for triage; “not mining” keeps it hidden, reversibly, and is never bought twice", async () => {
  reset();
  verdict = "not_mining";
  const { job, ports, visible, row } = await setup();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.deepEqual([(await row())?.stage, (await row())?.status], ["triage", "pending"]);
  assert.equal(await visible(), false, "not public before the answer");
  const before = triageCalls();
  await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before + 1);
  const after = (await row())!;
  assert.deepEqual([after.stage, after.status], ["acquire", "not_instrument"]);
  assert.match(after.reason ?? "", /AI 初筛/);
  assert.equal(await visible(), false);
  const [doc] = await sql`SELECT d.automatic_excluded,d.instrument_gate_hold FROM publication.policy_documents d
    JOIN publication.policy_ids i ON i.public_id=d.id WHERE i.kind='material' AND i.internal_id=${job.materialId}`;
  assert.equal(doc!.automatic_excluded, true);
  assert.match(doc!.instrument_gate_hold.recipe, /policy-triage-2\//, "the hold names the triage, so it can be found and undone");
  // The re-gate agrees with the publisher once enforced: --apply does not lift the triage hold.
  await regatePolicyDocuments({ mode: "apply" });
  const [still] = await sql`SELECT d.automatic_excluded FROM publication.policy_documents d
    JOIN publication.policy_ids i ON i.public_id=d.id WHERE i.kind='material' AND i.internal_id=${job.materialId}`;
  assert.equal(still!.automatic_excluded, true);
  // A recheck of the unchanged original reuses the stored answer.
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before + 1);
  assert.equal((await row())?.status, "not_instrument");
});

test("a mining instrument is published; importance below 3 stops at basic facts, 3 and above goes on to the complete interpretation", async () => {
  for (const [level, stage] of [
    [2, "acquire"],
    [4, "fulltext"],
  ] as const) {
    reset();
    importance = level;
    const { f, job, ports, visible, row } = await setup();
    await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
    await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
    assert.equal(await visible(), true);
    assert.equal((await row())?.stage, stage);
    // TASK-0922: the card carries the Chinese title, the one-line summary, the themes and the importance.
    const card = (await listPolicies({ page: 1, page_size: 100 })).items.find((item) => item.original_url === f.url)!;
    assert.equal(card.title, "合成矿业规章");
    assert.equal(card.original_title, "Official mining decree");
    assert.equal(card.summary, "合成说明：规定矿业门槛。");
    assert.deepEqual(card.themes, [{ code: "mineral_rights", label: "矿权" }]);
    assert.equal(card.importance, level);
    if (level === 2) {
      assert.equal((await row())?.status, "triaged");
      // The unchanged recheck republishes and stays at basic facts without a new request.
      const before = requests.length;
      await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
      assert.deepEqual([(await row())?.stage, (await row())?.status, requests.length], ["acquire", "triaged", before]);
    }
  }
});

test("a document archived anew, as after a change of its source's permission, is not judged for money again; one in other words is", async () => {
  reset();
  const { f, job, ports, row } = await setup();
  /** How many answers its next recheck buys, and the receipt behind the one that counts for its newest archive. */
  const rechecked = async () => {
    const before = triageCalls();
    await sql`UPDATE policy.material_workflows SET stage='acquire' WHERE material_id=${job.materialId}`;
    await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
    assert.equal((await row())!.stage, "triage");
    await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
    const revision = (await row())!.document_revision_id!;
    const [stored] = await sql`SELECT verdict,receipt_id FROM policy.triage_results WHERE revision_id=${revision}`;
    assert.equal(stored!.verdict, "mining_instrument");
    return { bought: triageCalls() - before, revision, receipt: stored!.receipt_id };
  };
  const first = await rechecked(),
    current = (await readCurrentSourcePolicy(f.sourceId))!;
  await saveSourcePolicy(f.sourceId, { policy: { ...current, permission_version: 2 }, expectedVersion: 1, reason: "Synthetic: confirmed once more" }, "test");
  const second = await rechecked();
  assert.notEqual(second.revision, first.revision);
  assert.deepEqual([first.bought, second.bought, second.receipt], [1, 0, first.receipt]);
  f.setText("Permit applies at 12 kg.");
  assert.equal((await rechecked()).bought, 1);
});

test("an answer whose quote is not in the text is uncertain: the keyword decision stands and the complete interpretation runs as before", async () => {
  reset();
  quote = () => "invented sentence that the original never says";
  const { f, job, ports, visible, row } = await setup();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
  const [stored] = await sql`SELECT verdict FROM policy.triage_results WHERE revision_id=${(await row())!.document_revision_id}`;
  assert.equal(stored!.verdict, "uncertain");
  assert.equal(await visible(), true, "the keyword gate passes this synthetic mining decree");
  assert.deepEqual([(await row())?.stage, (await row())?.status], ["fulltext", "pending"], "an undecided triage never costs the interpretation");
  const card = (await listPolicies({ page: 1, page_size: 100 })).items.find((item) => item.original_url === f.url)!;
  assert.equal(card.summary, null, "an uncertain answer adds nothing to the card");
  assert.equal(card.importance ?? null, null);
});

test("a public document stays public while its triage waits, and the answer then decides", async () => {
  reset();
  verdict = "not_mining";
  const { job, ports, visible, row } = await setup();
  process.env.POLICY_MODEL_STAGES_ENABLED = "false";
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  process.env.POLICY_MODEL_STAGES_ENABLED = "true";
  assert.equal(await visible(), true);
  // The recipe now includes triage: the recheck routes to it without taking the public edition down.
  await sql`UPDATE policy.material_workflows SET processing_recipe_hash='older-recipe',next_check_at=now() WHERE source_id=${job.sourceId}`;
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal((await row())?.stage, "triage");
  assert.equal(await visible(), true);
  await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
  assert.equal(await visible(), false);
});

test("triage does not wait for the provider's off-peak window; fulltext still does", async () => {
  reset();
  const { job, ports, row } = await setup();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal((await row())?.stage, "triage");
  const peak = () => new Date("2026-11-05T07:30:00Z");
  const queues = policyQueues(ports, { now: peak });
  const triaged = (await queues.find((q) => q.name === "policy.triage")!.run([job])) as Payload;
  assert.notEqual(triaged.status, "deferred");
  assert.equal((await row())?.stage, "fulltext");
  const fulltext = (await queues.find((q) => q.name === "policy.fulltext")!.run([job])) as Payload;
  assert.equal(fulltext.status, "deferred");
});

test("shadow (POLICY_TRIAGE_ENFORCE off): triage is stored but publication is exactly the keyword gate's; the report shows what enforcing would hide", async (t) => {
  reset();
  verdict = "not_mining";
  process.env.POLICY_TRIAGE_ENFORCE = "false";
  t.after(() => {
    process.env.POLICY_TRIAGE_ENFORCE = "true";
  });
  const { f, job, ports, visible, row } = await setup();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(await visible(), true, "published at once, as the keyword gate decides");
  assert.deepEqual([(await row())?.stage, (await row())?.status], ["triage", "pending"]);
  const before = triageCalls();
  await advancePolicyMaterial(job, "triage", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before + 1);
  assert.equal(await visible(), true, "the stored “not mining” answer changes nothing public");
  const card = (await listPolicies({ page: 1, page_size: 100 })).items.find((item) => item.original_url === f.url)!;
  assert.equal(card.title, "Official mining decree");
  assert.equal(card.importance ?? null, null);
  assert.deepEqual([(await row())?.stage, (await row())?.status], ["acquire", "triaged"], "no complete interpretation for a “not mining” answer");
  const [id] = await sql`SELECT public_id FROM publication.policy_ids WHERE kind='material' AND internal_id=${job.materialId}`;
  const report = await triageShadowReport({ samples: 1000 });
  const sample = report.samples.hide.find((item) => item.policyId === id!.public_id);
  assert.ok(sample, "listed among what enforcing would hide");
  assert.equal(sample.verdict, "not_mining");
  assert.equal((await sql`SELECT count(*)::int AS n FROM publication.policy_documents WHERE id=${id!.public_id} AND automatic_excluded`)[0]!.n, 0);
  // Enforcing then decides on the next recheck, without buying the answer again.
  process.env.POLICY_TRIAGE_ENFORCE = "true";
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before + 1);
  assert.equal(await visible(), false);
});

test("a revision triage did not run for keeps the earlier path to the complete interpretation", async (t) => {
  reset();
  const { job, ports, row } = await setup();
  config.modelCallsEnabled = false;
  t.after(() => {
    config.modelCallsEnabled = true;
  });
  const before = triageCalls();
  await advancePolicyMaterial(job, "acquire", ports, { root, collectionEnabled: true });
  assert.equal(triageCalls(), before);
  assert.deepEqual([(await row())?.stage, (await row())?.status], ["fulltext", "pending"], "not parked as a finished low-importance triage");
});
