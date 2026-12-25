// From the exam to the reader (TASK-1061): what a paper comes to decides whether a document of a registered source is shown
// with its full interpretation or with its basic facts, and what an earlier program told is told anew by today's.
import { listed, provider, sat, shown, SOURCE, state, tellWrongDays, useThePaper, work, workflow } from "./policy-exam-site.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readSourceDateContext } from "@amp/backend/admin/sources";
import { sql } from "@amp/backend/db";
import { examinedProgram, interpretingProgram } from "../modules/policy/backend/pipeline/exam/program.ts";
import { examQualification, holdExam, liftExam } from "../modules/policy/backend/pipeline/exam/releases.ts";
import { ANOTHER_PROGRAM, asAnotherProgram, askedOtherwise, examinedAnother, later, rewritten } from "./policy-another-program.ts";

const material = await listed();
test("a full interpretation is shown once the exam has passed, gone when it is taken back, and back when it passes again", async () => {
  const row = await work(material);
  assert.deepEqual([row.status, row.reason], ["semantic_verified", "quality"], "interpreted and checked, waiting for a qualification");
  assert.equal(await state(material), "basic_facts");

  await useThePaper();
  assert.equal(await sat(), "full passed issued");
  // The document was woken by it, and no model is asked about it again.
  const asked = provider.hits();
  assert.equal((await workflow(material)).stage, "publish");
  assert.equal((await work(material)).status, "semantic_verified");
  assert.equal(provider.hits(), asked);
  const policy = (await shown(material))!;
  assert.equal(policy.interpretation_state, "complete");
  assert.match(JSON.stringify(policy), /提交宣誓声明/u);

  const version = async () => (await sql`SELECT version::text FROM publication.read_watermarks WHERE lane='policy'`)[0]!.version;
  const before = await version();
  await holdExam("AR", "合成操作人", "先停着");
  assert.equal(await state(material), "basic_facts", "at the next look");
  assert.notEqual(await version(), before, "what readers have cached is asked for again");
  await liftExam("AR", "合成操作人", "查过了");
  assert.equal(await sat(), "full passed issued");
  await work(material);
  assert.equal(await state(material), "complete");

  // The program begins to tell a wrong day: this week's check finds it, and then the whole paper.
  await later(8);
  tellWrongDays(true);
  assert.equal(await sat(), "spot failed shortened");
  assert.equal(await state(material), "complete", "for three days at most");
  assert.equal(await sat(), "full failed withdrawn");
  assert.equal(await state(material), "basic_facts");
  assert.equal((await work(material)).status, "semantic_verified");
  assert.equal(await state(material), "basic_facts");
  tellWrongDays(false);
  await liftExam("AR", "合成操作人", "程序改好了");
  assert.equal(await sat(), "full passed issued");
  await work(material);
  assert.equal(await state(material), "complete");
});

test("what an earlier program told, today's tells by itself once it has passed, and pays only for what it asks in another way", async () => {
  const run = (await workflow(material)).fulltext_run_id!;
  const told = async () => /旧程序写的话|提交宣誓声明/u.exec(JSON.stringify(await shown(material)))![0];
  /** Whose interpretation is stored. */
  const by = async () => (await sql`SELECT output->>'program' AS program FROM policy.interpretation_runs WHERE fulltext_run_id=${run}`)[0]!.program;
  // As if an earlier program had passed, and made the page.
  await examinedAnother();
  await asAnotherProgram(run);
  await askedOtherwise(run);
  await sql`UPDATE publication.policy_ids SET internal_id='earlier '||internal_id WHERE kind='edition'`;
  await sql`UPDATE publication.policy_editions SET content_hash='earlier '||content_hash,
    complete_detail=replace(complete_detail::text,'提交宣誓声明','旧程序写的话')::jsonb`;

  const stage = async () => (await workflow(material)).stage;
  let asked = provider.hits();
  await work(material);
  assert.deepEqual(
    [await state(material), await told(), await by()],
    ["complete", "旧程序写的话", ANOTHER_PROGRAM],
    "it stays until today's program has passed",
  );
  assert.equal(provider.hits(), asked);
  assert.equal(await sat(), "full passed issued");
  assert.equal(await stage(), "triage");
  asked = provider.hits();
  assert.equal((await work(material)).status, "semantic_verified");
  assert.deepEqual([await state(material), await told(), await by()], ["complete", "提交宣誓声明", interpretingProgram()]);
  assert.equal(provider.hits(), asked + 1);

  // What it may not be asked about yet waits, for a switch, for a person, or because other models have been examined
  // than answered then, or in other parts: to have all of it written anew by these is a decision to pay.
  await asAnotherProgram(run);
  await later(1.5);
  const { expression_id: expression } = await workflow(material);
  const stages = (on: boolean) => {
    process.env.POLICY_MODEL_STAGES_ENABLED = String(on);
  };
  const held = (paused: boolean) => sql`UPDATE policy.processing_controls SET paused=${paused} WHERE expression_id=${expression}`;
  for (const [no, yes] of [
    [() => stages(false), () => stages(true)],
    [() => held(true), () => held(false)],
    [
      () => rewritten((tx) => tx`UPDATE policy.exam_releases SET models=${[`policy-interpret=pmodel1:${"f".repeat(64)}`]}`),
      () =>
        rewritten((tx) => tx`UPDATE policy.exam_releases given SET models=sitting.models FROM policy.exam_sittings sitting WHERE sitting.id=given.sitting_id`),
    ],
  ]) {
    await no!();
    assert.equal(await sat(), "confirmed");
    assert.equal(await stage(), "acquire");
    await yes!();
  }
  assert.equal(await sat(), "confirmed");
  assert.equal((await work(material)).status, "semantic_verified");
  assert.deepEqual([await state(material), await by()], ["complete", interpretingProgram()]);
  assert.equal(await sat(), "confirmed");
  assert.equal(await stage(), "acquire", "once");
  assert.equal(provider.hits(), asked + 1);
});

test("a release holds for what was examined and nothing else", async () => {
  const [given] = await sql`SELECT id,fulltext_recipe,interpretation_recipe,models FROM policy.exam_releases
      WHERE revoked_at IS NULL AND program=${examinedProgram()}`,
    source = (await readSourceDateContext(SOURCE))!;
  const own = {
    sourceId: SOURCE,
    language: "es",
    fulltextRecipe: given!.fulltext_recipe,
    interpretationRecipe: given!.interpretation_recipe,
    models: given!.models as string[],
  };
  const under = async (input: Partial<typeof own> = {}, row: Parameters<typeof examQualification>[1] = source) =>
    (await sql.begin((tx) => examQualification({ ...own, ...input }, row, tx)))?.id ?? null;
  assert.equal(await under(), given!.id);
  const { policyProfile: profile, ...rest } = source.config as { policyProfile: object };
  const others: [string, string | null][] = [
    ["another source of the country, with these settings", await under({ sourceId: "policy-ar-007" })],
    ["a source of another country", await under({ sourceId: "policy-cn-002" })],
    ["another language", await under({ language: "en" })],
    ["another recipe of the full text", await under({ fulltextRecipe: "policy-fulltext-0" })],
    ["another recipe of the interpretation", await under({ interpretationRecipe: "policy-interpretation-0" })],
    ["a model that was not examined beside the one that was", await under({ models: [...own.models, `policy-verify=pmodel1:${"0".repeat(64)}`] })],
    ["the one that was, in another part", await under({ models: [own.models[0]!.replace(/^[^=]+/u, "policy-other")] })],
    ["no model named", await under({ models: [] })],
    ["settings that are not the registry's", await under({}, { ...source, config: { ...rest, policyProfile: { ...profile, titleSelector: "h1" } } })],
    ["no source", await under({}, null)],
  ];
  assert.deepEqual(
    others.filter(([, id]) => id),
    [],
  );
  process.env.POLICY_TRIAGE_ENFORCE = "false";
  assert.equal(await under(), null, "the exam was sat with the 初筛 deciding");
  process.env.POLICY_TRIAGE_ENFORCE = "true";
  await examinedAnother();
  assert.equal(await under(), null, "another program");
});
