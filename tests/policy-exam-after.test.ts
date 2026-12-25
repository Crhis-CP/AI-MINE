// What a release of the exam does to the documents the site has already (TASK-1061): their pages are brought up to date
// from whatever state they were left in, those a person has taken down are left alone, and what the Owner takes back
// stays back. Nothing here may pay for an answer the site has.
import {
  by,
  due,
  listed,
  madeEarlier,
  noLimits,
  passed,
  provider,
  putOffByItsQueue,
  recheckNow,
  runOf,
  sat,
  shown,
  SOURCE,
  state,
  told,
  useThePaper,
  work,
  workflow,
} from "./policy-exam-site.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@amp/backend/db";
import { processingControl, setPolicyProcessingPaused } from "../modules/policy/backend/core/processing-control.ts";
import { POLICY_MODEL_BINDING_VERSION } from "../modules/policy/backend/core/quality-binding.ts";
import { discoverPolicyWorkflows } from "../modules/policy/backend/domain/automation.ts";
import { installPolicyQualityRelease, revokePolicyQualityRelease } from "../modules/policy/backend/domain/quality.ts";
import { examinedRecipes } from "../modules/policy/backend/exam-chain.ts";
import { interpretingProgram } from "../modules/policy/backend/pipeline/exam/program.ts";
import { holdExam, leftWithout, standingReleases } from "../modules/policy/backend/pipeline/exam/releases.ts";
import { setPolicyPublicationState } from "../modules/policy/backend/publication/policies-publish.ts";
import { ANOTHER_PROGRAM, asAnotherProgram, askedOtherwise, examinedAnother, later, underTheRecipeBefore } from "./policy-another-program.ts";
import { pauseLine } from "./policy-line-pause.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

const WHO = { reason: "合成", actor: "合成操作人" };
/** A person's word about one document: its processing, or its page. */
async function processing(material: string, paused: boolean) {
  const { expression_id: expression } = await workflow(material);
  await setPolicyProcessingPaused(expression!, { expectedVersion: (await processingControl(expression!)).version, paused, ...WHO });
}
const pageOf = async (material: string) =>
  (await sql<{ id: string }[]>`SELECT public_id AS id FROM publication.policy_ids WHERE kind='material' AND internal_id=${material}`)[0]!.id;
const page = async (material: string, change: { withdrawn?: boolean; paused?: boolean }) =>
  setPolicyPublicationState(await pageOf(material), { ...change, ...WHO });
await useThePaper();
await passed();

test("a page follows a release whatever became of the last look at its document", async (t) => {
  const { config } = (await sql`SELECT config FROM sources WHERE id=${SOURCE}`)[0]!;
  const lists = (it: boolean) => sql`UPDATE sources SET config=${sql.json(it ? config : { ...config, directoryProfile: {} })} WHERE id=${SOURCE}`;
  /** Its turn comes while somebody keeps it, or the line, from going on; then they let it go on. */
  const meanwhile = (keep: (material: string, it: boolean) => Promise<unknown>) => async (material: string) => {
    await keep(material, true);
    await recheckNow(material);
    await due(material);
    await keep(material, false);
  };
  const cases: [string, string, (material: string) => Promise<unknown>][] = [
    [
      "its source did not hand it out",
      "metadata_unavailable",
      async (material) => {
        await recheckNow(material);
        await due(material, true);
      },
    ],
    [
      "its source lists it no more",
      "not_current",
      async (material) => {
        await lists(false);
        t.after(() => lists(true));
        await recheckNow(material);
        await due(material);
        await lists(true);
      },
    ],
    [
      "publishing was paused when its turn came",
      "published",
      async (material) => {
        await sql`UPDATE policy.material_workflows SET stage='publish',status='pending',reason='semantic_verified',next_check_at=now() WHERE material_id=${material}`;
        await pauseLine("publication", true);
        await due(material);
        assert.equal((await workflow(material)).stage, "publish");
        await pauseLine("publication", false);
        await recheckNow(material);
        await due(material);
      },
    ],
    [
      "a person paused it and let it go on",
      "semantic_verified",
      async (material) => {
        for (const paused of [true, false]) await processing(material, paused);
      },
    ],
    ["a person had paused it when its turn came", "paused", meanwhile(processing)],
    ["a person had stopped its publication when its turn came", "paused", meanwhile((material, paused) => page(material, { paused }))],
    ["a person had taken it down when its turn came, and put it back", "withdrawn", meanwhile((material, withdrawn) => page(material, { withdrawn }))],
    ["the collection was paused when its turn came", "semantic_verified", meanwhile((_material, paused) => pauseLine("collection", paused))],
  ];
  for (const [what, status, leave] of cases) {
    const material = await listed();
    await work(material);
    assert.deepEqual([await state(material), await told(material)], ["complete", "提交宣誓声明"], what);
    await madeEarlier(material);
    await leave(material);
    assert.deepEqual([(await workflow(material)).status, await told(material)], [status, "旧程序写的话"], what);
    await passed();
    const asked = provider.hits();
    assert.equal((await workflow(material)).stage, "triage", what);
    await due(material);
    assert.deepEqual([await state(material), await told(material), await by(material)], ["complete", "提交宣誓声明", interpretingProgram()], what);
    assert.equal(provider.hits(), asked, `${what}: every answer was bought before`);
  }
});

test("while a person has stopped publishing no page is made, and all of them are once it goes on", async () => {
  const material = await listed();
  await holdExam("AR", "合成操作人", "先停着");
  assert.equal((await work(material)).status, "semantic_verified");
  assert.equal(await state(material), "basic_facts");
  await pauseLine("publication", true);
  await passed();
  assert.equal((await workflow(material)).stage, "acquire");
  await putOffByItsQueue(material);
  await pauseLine("publication", false);
  assert.equal(await sat(), "confirmed");
  await due(material);
  assert.equal(await state(material), "complete");
  const [log] = await sql`SELECT after FROM audit_log WHERE action='policy.exam.follow' ORDER BY id DESC LIMIT 1`;
  assert.ok(log!.after.projected >= 1, "what the exam wakes is on record");
});

test("a document that a person has taken down is not worked on, and nothing is paid for it", async () => {
  const material = await listed();
  await work(material);
  await page(material, { withdrawn: true });
  await madeEarlier(material);
  await askedOtherwise(await runOf(material));
  await passed();
  assert.equal((await workflow(material)).stage, "acquire");
  const asked = provider.hits();
  await recheckNow(material);
  assert.equal((await due(material)).status, "withdrawn");
  await later(2);
  assert.equal(await sat(), "confirmed");
  assert.equal((await workflow(material)).stage, "acquire");
  assert.deepEqual([await state(material), await by(material), provider.hits() - asked], ["not shown", ANOTHER_PROGRAM, 0]);
});

test("a person's stop of one document ends what is paid for it, and their word lets it go on at once, exam or not", async () => {
  const cases = ["withdrawn", "paused"] as const;
  for (const stop of cases) {
    const material = await listed();
    await work(material);
    await underTheRecipeBefore(material);
    await page(material, { [stop]: true });
    const asked = provider.hits();
    await discoverPolicyWorkflows();
    assert.deepEqual([(await due(material)).status, provider.hits() - asked], [stop, 0], "every question would be a new one");
    await discoverPolicyWorkflows();
    assert.ok((await workflow(material)).next_check_at.getTime() > Date.now());
    await page(material, { [stop]: false });
    await discoverPolicyWorkflows();
    assert.equal((await due(material)).status, "semantic_verified");
    assert.ok(provider.hits() > asked);
  }
  // Stopped between two steps: the next one is not begun.
  const material = await listed();
  await work(material);
  await underTheRecipeBefore(material);
  await sql`UPDATE policy.material_workflows SET processing_recipe_hash=(SELECT processing_recipe_hash FROM policy.material_workflows WHERE processing_recipe_hash<>'the recipe before' LIMIT 1),
    stage='interpret',status='pending',next_check_at=now() WHERE material_id=${material}`;
  await page(material, { paused: true });
  const asked = provider.hits();
  assert.deepEqual([(await due(material)).status, provider.hits() - asked], ["paused", 0]);
  await page(material, { paused: false });
});

test("a document that is new while publishing is paused is interpreted all the same, and shown in full once it goes on", async () => {
  const material = await listed();
  await pauseLine("publication", true);
  await discoverPolicyWorkflows();
  assert.equal((await due(material)).reason, "公开已暂停");
  assert.deepEqual([(await workflow(material)).stage, await state(material), await by(material)], ["publish", "not shown", interpretingProgram()]);
  await pauseLine("publication", false);
  await recheckNow(material);
  await due(material);
  assert.equal(await state(material), "complete");
});

test("a program that is put back finds the page it had made, and readers are shown it again", async () => {
  const material = await listed();
  await work(material);
  // The program that came after it made a page of its own, which is newer, and whose release has ended since.
  await sql`UPDATE publication.policy_editions SET released_at=released_at-interval '1 day'`;
  await sql`INSERT INTO publication.policy_quality_windows(id,valid_until,revoked,binding_version)
    VALUES('pq_of_another',now()+interval '1 hour',false,${POLICY_MODEL_BINDING_VERSION})`;
  await sql`INSERT INTO publication.policy_editions SELECT (jsonb_populate_record(edition,jsonb_build_object('id',edition.id||'2','content_hash','another '||edition.content_hash,
      'quality_id','pq_of_another','released_at',now()-interval '1 hour',
      'complete_detail',replace(edition.complete_detail::text,'提交宣誓声明','旧程序写的话')::jsonb))).*
    FROM publication.policy_editions edition WHERE edition.native_expression_id=${(await workflow(material)).expression_id} AND edition.complete_detail IS NOT NULL`;
  await asAnotherProgram(await runOf(material));
  await examinedAnother();
  assert.equal(await told(material), "旧程序写的话");
  await sql`UPDATE publication.policy_quality_windows SET valid_until=now()-interval '1 minute' WHERE id='pq_of_another'`;
  assert.equal(await state(material), "basic_facts");
  await passed();
  await due(material);
  assert.deepEqual([await state(material), await told(material)], ["complete", "提交宣誓声明"]);

  // So is a page of basic facts.
  await holdExam("AR", "合成操作人", "先停着");
  const other = await listed();
  await work(other);
  const basic = async () => [await state(other), /另一套程序写的摘要/u.test(JSON.stringify(await shown(other)))];
  assert.deepEqual(await basic(), ["basic_facts", false]);
  await sql`UPDATE publication.policy_editions SET released_at=released_at-interval '1 day'`;
  await sql`INSERT INTO publication.policy_editions SELECT (jsonb_populate_record(edition,jsonb_build_object('id',edition.id||'2','content_hash','another '||edition.content_hash,
      'released_at',now()-interval '1 hour','basic_detail',jsonb_set(edition.basic_detail,'{summary}','"另一套程序写的摘要"')))).*
    FROM publication.policy_editions edition WHERE edition.native_expression_id=${(await workflow(other)).expression_id}`;
  assert.deepEqual(await basic(), ["basic_facts", true]);
  await recheckNow(other);
  await due(other);
  assert.deepEqual(await basic(), ["basic_facts", false]);

  // And what a later prompt of the 初筛 said of a document counts for nothing once that has been taken back.
  await sql`INSERT INTO policy.triage_results SELECT (jsonb_populate_record(judged,jsonb_build_object('recipe','a later prompt','verdict','not_mining',
      'importance',null,'result',judged.result||'{"verdict":"not_mining","importance":null,"summary_zh":null}','created_at',now()+interval '1 second'))).*
    FROM policy.triage_results judged WHERE judged.expression_id=${(await workflow(other)).expression_id}`;
  await recheckNow(other);
  await due(other);
  assert.equal(await state(other), "basic_facts");
  await passed();

  // Nor does it hide one whose page is no longer had.
  await due(other);
  assert.equal(await state(other), "complete");
  await sql`UPDATE publication.policy_documents SET automatic_excluded=true,instrument_gate_hold='{"reason":"not_mining"}'
    WHERE id=(SELECT public_id FROM publication.policy_ids WHERE kind='material' AND internal_id=${other})`;
  await recheckNow(other);
  assert.equal((await due(other, true)).status, "metadata_unavailable");
  assert.equal(await state(other), "not shown");
  await later(1.1);
  assert.equal(await leftWithout((await standingReleases("AR"))[0]!, examinedRecipes()), 0, "as far as is known it is none of ours");
  assert.equal(await sat(), "confirmed");
  await due(other, () => assert.fail("its archive has all it takes"));
  assert.equal(await state(other), "complete");
});

test("what the Owner takes back stays back: the exam gives it no more until a person lets it go on", async () => {
  const material = await listed();
  await work(material);
  const [made] = await sql`SELECT output->'models' AS models FROM policy.interpretation_runs WHERE fulltext_run_id=${await runOf(material)}`,
    [given] = await sql`SELECT fulltext_recipe,interpretation_recipe FROM policy.exam_releases LIMIT 1`;
  // Also while an operator holds the exam for a reason of their own: whoever lets it go on has to know of both.
  for (const own of ["", "模型服务在检修"]) {
    const signed = await installPolicyQualityRelease({
      sourceIds: [SOURCE],
      languages: ["es"],
      fulltextRecipe: given!.fulltext_recipe,
      interpretationRecipe: given!.interpretation_recipe,
      models: made!.models,
      reviewedBy: "owner",
      reviewEvidence: "合成，不是 Owner 的认可",
      evaluationHash: "a".repeat(64),
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      validUntil: new Date(Date.now() + 20 * 86_400_000).toISOString(),
    });
    await recheckNow(material);
    await due(material);
    if (own) await holdExam("AR", "合成操作人", own);
    assert.equal(await state(material), "complete");
    await revokePolicyQualityRelease(signed);
    assert.equal(await state(material), "basic_facts", "at the next look");
    assert.equal(await sat(), "held");
    await recheckNow(material);
    await due(material);
    assert.equal(await state(material), "basic_facts", "and at the next recheck");
    assert.deepEqual(await standingReleases("AR"), []);
    const [held] = await sql`SELECT held_by,held_reason FROM policy.exam_papers WHERE replaced_at IS NULL`,
      why = `Owner 撤回了自己签的资格 ${signed}`;
    assert.deepEqual([held!.held_by, held!.held_reason], ["owner", own ? `合成操作人：${own}；${why}` : why]);
    const [log] = await sql`SELECT actor,action,reason FROM audit_log WHERE subject='policy-exam:AR' ORDER BY id DESC LIMIT 1`;
    assert.deepEqual([log!.actor, log!.action, log!.reason], ["owner", "policy.exam.hold", why]);
    await assert.rejects(passed(), /是 Owner 停的（.*Owner 撤回了自己签的资格 .*），Owner 同意后写 --by owner/u);
    assert.equal(await sat(), "held");
    await passed("owner");
    const [lifted] = await sql`SELECT before FROM audit_log WHERE action='policy.exam.lift' ORDER BY id DESC LIMIT 1`;
    assert.deepEqual(lifted!.before, { ...held }, "whose word it was stays on record");
    await due(material);
    assert.equal(await state(material), "complete");
  }
});

test("a page that another model has checked than the one that was examined is not shown in full, and the operator is told", async (t) => {
  const material = await listed();
  await work(material);
  assert.equal(await state(material), "complete");
  for (const name of ["GLM", "ZHIPU"]) Object.assign(process.env, { [`${name}_BASE_URL`]: process.env.LLM_BASE_URL, [`${name}_API_KEY`]: "synthetic-only" });
  process.env.POLICY_VERIFY_MODEL = "glm-5.3-flash";
  t.after(() => {
    for (const name of ["POLICY_VERIFY_MODEL", "GLM_BASE_URL", "GLM_API_KEY", "ZHIPU_BASE_URL", "ZHIPU_API_KEY"]) delete process.env[name];
  });
  await installUsageFixtureForModel("glm-5.3-flash", sql);
  await noLimits();
  await holdExam("AR", "合成操作人", "先停着");
  await passed();
  const asked = provider.hits(),
    [release] = await standingReleases("AR");
  await later(1.5);
  assert.equal(await sat(), "confirmed");
  await recheckNow(material);
  assert.equal((await due(material)).reason, "quality");
  assert.deepEqual([await state(material), provider.hits() - asked], ["basic_facts", 0]);
  assert.ok((await leftWithout(release!, examinedRecipes())) >= 1);
});
