// What the documents the site has already come to once something they were made with has changed (TASK-1061): the program,
// a prompt, a model, or the reading of the originals. They are made again from their archive, whatever their source does
// meanwhile, and for nothing where the words are the same.
import {
  by,
  due,
  listed,
  madeEarlier,
  noLimits,
  passed,
  provider,
  recheckNow,
  runOf,
  sat,
  shown,
  SOURCE,
  state,
  told,
  turn,
  useThePaper,
  work,
  workflow,
} from "./policy-exam-site.ts";
import { Reply, stub } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { CrawlDeferred } from "@amp/backend/acquisition/crawl";
import { readCurrentSourcePolicy, saveSourcePolicy } from "@amp/backend/admin/sources";
import { sql } from "@amp/backend/db";
import { discoverPolicyWorkflows, policyWorkflowFailed } from "../modules/policy/backend/domain/automation.ts";
import { runPolicyInterpretation } from "../modules/policy/backend/domain/interpretation-runtime.ts";
import { resumePolicyAfterReceipt } from "../modules/policy/backend/domain/receipt-recovery.ts";
import { examinedRecipes } from "../modules/policy/backend/exam-chain.ts";
import { interpretingProgram } from "../modules/policy/backend/pipeline/exam/program.ts";
import { holdExam, leftWithout, standingReleases } from "../modules/policy/backend/pipeline/exam/releases.ts";
import {
  anEarlierRunBeside,
  asAnotherProgram,
  askedOtherwise,
  examinedAnother,
  judgedBefore,
  later,
  misread,
  readBefore,
  rewritten,
  textOfTheRecipeBefore,
  underTheRecipeBefore,
} from "./policy-another-program.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

const outage = await stub(() => new Reply(503, { error: { message: "synthetic outage" } }));
after(() => outage.close());
const inFull = ["complete", "提交宣誓声明"];
/** Its source puts the look at its page off, for this reason. */
const putOff = (reason: string) => () => {
  throw new CrawlDeferred(new Date(Date.now() + 60_000), "synthetic", reason);
};
const fromItsArchive = () => assert.fail("its archive has all it takes");
await useThePaper();
await passed();

test("an original that was read wrongly is read again, although its page is no longer had", async () => {
  const material = await listed(),
    readRightly = await misread();
  await work(material);
  await readRightly();
  const wrongDay = async () => JSON.stringify(await shown(material)).includes("2027-03-05");
  assert.deepEqual([await state(material), await wrongDay()], ["complete", true]);
  // Only what reads is put right. What interprets stays as it was, and so does its name on the interpretation.
  await readBefore(material);
  await examinedAnother();
  await due(material, true);
  await passed();
  await due(material, fromItsArchive);
  assert.deepEqual([await state(material), await wrongDay()], ["complete", false]);
});

test("an interpretation that breaks off, its text prepared anew, is taken up a day later and asks nothing again", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  await textOfTheRecipeBefore(material);
  await rewritten((tx) => tx`UPDATE policy.exam_releases SET fulltext_recipe='the text recipe before'`);
  await due(material, true);
  await passed();
  const asked = provider.hits();
  while ((await workflow(material)).stage !== "interpret") await turn(material);
  await policyWorkflowFailed({ lane: "policy", sourceId: SOURCE, materialId: material }, "interpret");
  assert.deepEqual([(await workflow(material)).status, await told(material)], ["failed", "旧程序写的话"]);
  await later(1.1);
  assert.equal(await sat(), "confirmed");
  await due(material, true);
  assert.deepEqual([await state(material), await told(material)], inFull);
  assert.equal(provider.hits(), asked);
});

test("a site that does not answer holds up nothing that can be made from the archive; one whose turn has not come is waited for", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  await judgedBefore(material);
  await passed();
  await assert.rejects(due(material, putOff("host_pacing")), CrawlDeferred);
  // The sweep may come before its turn does, and finds that the recipe is another one.
  await discoverPolicyWorkflows();
  assert.deepEqual([(await workflow(material)).stage, await told(material)], ["triage", "旧程序写的话"]);
  await due(material, putOff("transport_unavailable"));
  assert.deepEqual([await state(material), await told(material)], inFull);
  // At rest it is asked for like any other, and a site that is silent then is asked again later.
  await recheckNow(material);
  await assert.rejects(due(material, putOff("transport_unavailable")), CrawlDeferred);
});

test("new settings of its source and a changed entry of its list ask for the page itself: until it is had nothing is made or paid for", async () => {
  for (const change of [{ profile_hash: "the settings before" }, { material_revision: 0 }]) {
    const material = await listed();
    await work(material);
    await madeEarlier(material);
    await sql`UPDATE policy.material_workflows SET ${sql(change)} WHERE material_id=${material}`;
    await passed();
    const asked = provider.hits();
    await assert.rejects(due(material, putOff("transport_unavailable")), CrawlDeferred);
    assert.deepEqual([(await workflow(material)).stage, await told(material), provider.hits() - asked], ["triage", "旧程序写的话", 0]);
    await due(material);
    assert.deepEqual([await state(material), await told(material)], inFull);
  }
});

test("nothing is asked about a document that was last had under other settings and is gone since: what its page prints is not known", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  await sql`UPDATE policy.metadata_observations SET metadata=jsonb_set(metadata,'{provenance,profileHash}','"the settings before"') WHERE material_id=${material}`;
  // A new one that is gone is looked for within a day.
  await sql`UPDATE articles SET discovered_at=now()-interval '5 days' WHERE id=${material}`;
  await recheckNow(material);
  assert.equal((await due(material, true)).status, "metadata_unavailable");
  await passed();
  const asked = provider.hits(),
    looksAgain = () => assert.fail("its next look is weeks away"),
    without = async () => leftWithout((await standingReleases("AR"))[0]!, examinedRecipes()),
    others = await without();
  for (const page of ["旧程序写的话", "旧程序写的话", undefined]) {
    await later(1.1);
    assert.equal(await sat(), "confirmed");
    assert.equal((await due(material, looksAgain)).status, "metadata_unavailable", "until its page is had it cannot be shown, whatever is made of its archive");
    assert.deepEqual(
      [await told(material), (await without()) - others],
      [page, page ? 0 : 1],
      "the release before is good for three days, then the operator is told",
    );
  }
  const { signal } = new AbortController();
  assert.equal((await runPolicyInterpretation(await runOf(material), { root: signal })).status, "stale");
  assert.equal(provider.hits(), asked);
  await sql`UPDATE policy.material_discoveries SET is_current=false WHERE material_id=${material}`;
  assert.deepEqual([await state(material), (await without()) - others], ["not shown", 0], "readers are not shown what its source lists no more");
  await sql`UPDATE policy.material_discoveries SET is_current=true WHERE material_id=${material}`;
  await recheckNow(material);
  await due(material);
  assert.deepEqual([await state(material), await told(material), (await without()) - others], [...inFull, 0]);
});

test("another version of its source's permission asks for the page itself; until it is had the page before stands, as long as its release does", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  const current = (await readCurrentSourcePolicy(SOURCE))!,
    policy = { ...current, scope: { ...current.scope, hosts: [...current.scope.hosts, "anexos.example.gob.ar"] } };
  await saveSourcePolicy(SOURCE, { policy, expectedVersion: current.permission_version, reason: "合成：多一个主机" }, "test");
  await passed();
  const without = async () => leftWithout((await standingReleases("AR"))[0]!, examinedRecipes()),
    others = await without(),
    asked = provider.hits();
  await discoverPolicyWorkflows();
  for (const page of ["旧程序写的话", "旧程序写的话", undefined]) {
    await later(1.1);
    assert.equal(await sat(), "confirmed");
    await assert.rejects(due(material, putOff("transport_unavailable")), CrawlDeferred);
    assert.equal(await told(material), page);
    if (page) assert.equal(await without(), others);
  }
  assert.deepEqual([(await without()) > others, provider.hits() - asked], [true, 0]);
  await due(material);
  assert.deepEqual([await state(material), await told(material), provider.hits() - asked], [...inFull, 0]);
});

test("a document that was interpreted under settings nobody examined is not left out while it waits for its look under those of the registry", async () => {
  await passed();
  const [{ config }] = await sql<[{ config: { policyProfile: { recheckMinutes: number } } }]>`SELECT config FROM sources WHERE id=${SOURCE}`,
    { recheckMinutes: registered } = config.policyProfile,
    set = (recheckMinutes: number) =>
      sql`UPDATE sources SET config=${sql.json({ ...config, policyProfile: { ...config.policyProfile, recheckMinutes } })} WHERE id=${SOURCE}`,
    without = async () => leftWithout((await standingReleases("AR"))[0]!, examinedRecipes()),
    others = await without(),
    material = await listed();
  await set(registered + 60);
  await work(material);
  assert.deepEqual([await state(material), (await without()) - others], ["basic_facts", 1]);
  await set(registered);
  assert.equal((await without()) - others, 0, "it has its look today");
  await later(1.1);
  const late = await without();
  await discoverPolicyWorkflows();
  await due(material);
  assert.deepEqual([await state(material), await told(material), late - (await without())], [...inFull, 1], "a day later it counts until it has it");
});

test("an interpretation whose question is turned away asks it again the next day, long before the release before ends", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  await askedOtherwise(await runOf(material));
  await passed();
  while ((await workflow(material)).stage !== "interpret") await turn(material);
  const answers = process.env.LLM_BASE_URL;
  process.env.LLM_BASE_URL = `${outage.url}/v1`;
  await turn(material).finally(() => {
    process.env.LLM_BASE_URL = answers;
  });
  assert.equal((await due(material)).status, "provider_unavailable");
  await later(1.1);
  await due(material);
  assert.deepEqual([await state(material), await told(material)], inFull);
});

test("a document that is made again from its archive is asked for when it would have been, not later", async () => {
  const material = await listed();
  await work(material);
  await madeEarlier(material);
  const days = async () => Math.round(((await workflow(material)).next_check_at.getTime() - Date.now()) / 86_400_000);
  assert.equal(await days(), 30);
  await later(12);
  await passed();
  await due(material, fromItsArchive);
  assert.deepEqual([await state(material), await told(material), await days()], [...inFull, 18]);
});

test("a document goes on once it is settled what became of a call that was made for it", async () => {
  const material = await listed();
  await work(material);
  // One of each kind, as they are stored: judged, interpreted, checked.
  const calls = await sql<{ purpose: string; request: unknown }[]>`SELECT DISTINCT ON (receipt.purpose) receipt.purpose,receipt.request FROM receipts receipt
    WHERE receipt.id IN (SELECT stage.receipt_id FROM policy.interpretation_stages stage JOIN policy.interpretation_runs made ON made.id=stage.run_id
        WHERE made.fulltext_run_id=${await runOf(material)}
      UNION SELECT judged.receipt_id FROM policy.triage_results judged WHERE judged.revision_id=${(await workflow(material)).document_revision_id})
    ORDER BY receipt.purpose,receipt.id`;
  assert.deepEqual(
    calls.map(({ purpose }) => purpose),
    ["policy_interpret", "policy_triage", "policy_verify"],
  );
  for (const { purpose, request } of calls) {
    assert.equal(await resumePolicyAfterReceipt(request), false, `${purpose}: nothing waits for it`);
    await sql`UPDATE policy.material_workflows SET status='blocked_unknown',next_check_at=now()+interval '7 days' WHERE material_id=${material}`;
    assert.equal(await resumePolicyAfterReceipt(request), true, purpose);
    assert.equal((await due(material, fromItsArchive)).status, "semantic_verified", purpose);
  }
});

test("once everything is to be written anew, other models judge and interpret it, from the archive where its page is not had", async (t) => {
  await holdExam("AR", "合成操作人", "先停着");
  await passed();
  const [had, notHad] = [await listed(), await listed()];
  for (const material of [had, notHad]) {
    await work(material);
    assert.equal(await state(material), "complete");
  }
  t.after(() => {
    process.env.LLM_MODEL = "synthetic-model";
  });
  process.env.LLM_MODEL = "synthetic-model-2";
  await installUsageFixtureForModel("default", sql);
  await noLimits();
  await holdExam("AR", "合成操作人", "先停着");
  await passed();
  for (const material of [had, notHad]) {
    assert.equal(await state(material), "basic_facts", "what the first model wrote is not covered");
    await underTheRecipeBefore(material);
    await recheckNow(material);
  }
  const asked = provider.hits();
  await due(had);
  assert.equal((await due(notHad, true)).status, "metadata_unavailable");
  assert.deepEqual([await state(had), await state(notHad)], ["complete", "basic_facts"]);
  await later(1.5);
  assert.equal(await sat(), "confirmed");
  await due(notHad, true);
  assert.equal(await state(notHad), "complete");
  const paid = provider.hits() - asked;
  await later(1.5);
  assert.equal(await sat(), "confirmed");
  for (const material of [had, notHad]) await due(material);
  assert.equal(provider.hits() - asked, paid, "once");
});

test("what is changed about a document whose page is not had reaches it all the same, from the archive", async () => {
  await holdExam("AR", "合成操作人", "先停着");
  await passed();
  /** What was changed, and the questions that have other words since. */
  const cases: [string, (material: string) => Promise<unknown>, number][] = [
    ["nothing but the program", async () => {}, 0],
    ["its entry in the list", (material) => sql`UPDATE policy.material_workflows SET material_revision=0 WHERE material_id=${material}`, 0],
    ["the prompt of the translation", textOfTheRecipeBefore, 0],
    ["the prompt of the 初筛", judgedBefore, 1],
    ["the reading of its original, which reads the same", readBefore, 0],
  ];
  for (const [what, change, questions] of cases) {
    const material = await listed();
    await work(material);
    assert.equal(await state(material), "complete", what);
    await madeEarlier(material);
    await change(material);
    if (change === textOfTheRecipeBefore) await rewritten((tx) => tx`UPDATE policy.exam_releases SET fulltext_recipe='the text recipe before'`);
    await recheckNow(material);
    assert.equal((await due(material, true)).status, "metadata_unavailable", what);
    await passed();
    const asked = provider.hits();
    // Its source is not asked for it once more on the way.
    const done = await due(material, () => assert.fail(`${what}: its archive has all it takes`));
    assert.deepEqual(
      [done.status, await state(material), await told(material), await by(material)],
      ["semantic_verified", "complete", "提交宣誓声明", interpretingProgram()],
      what,
    );
    assert.equal(provider.hits() - asked, questions, what);
  }
});

test("after a change of model nothing is asked about what another one wrote, whatever else it was interpreted by before", async (t) => {
  await holdExam("AR", "合成操作人", "先停着");
  await passed();
  const [alone, beside, before, failed] = [await listed(), await listed(), await listed(), await listed()];
  for (const material of [alone, beside, before, failed]) {
    await work(material);
    assert.equal(await state(material), "complete");
    await asAnotherProgram(await runOf(material));
    await askedOtherwise(await runOf(material));
  }
  for (const material of [beside, failed]) await anEarlierRunBeside(await runOf(material));
  await sql`UPDATE policy.interpretation_runs SET recipe_version='an earlier recipe' WHERE fulltext_run_id=${await runOf(before)}`;
  await sql`UPDATE policy.interpretation_runs SET status='semantic_failed' WHERE fulltext_run_id=${await runOf(failed)} AND recipe_version<>'an earlier recipe'`;
  await examinedAnother();
  t.after(() => {
    process.env.LLM_MODEL = "synthetic-model";
  });
  process.env.LLM_MODEL = "synthetic-model-2";
  await installUsageFixtureForModel("default", sql);
  await noLimits();
  await passed();
  const stages = async () => Promise.all([alone, beside, before, failed].map(async (material) => (await workflow(material)).stage));
  assert.deepEqual(await stages(), ["acquire", "acquire", "triage", "acquire"], "only what no run of today's recipe has told yet");
  // Nor does the operator hear of one that today's recipe did not get through.
  const told = async () => leftWithout((await standingReleases("AR"))[0]!, examinedRecipes());
  await sql`UPDATE publication.policy_quality_windows SET revoked=true WHERE issued_by='exam' AND id<>${(await standingReleases("AR"))[0]!.id}`;
  await later(1.5);
  const count = await told();
  await sql`UPDATE policy.interpretation_runs SET status='semantic_verified' WHERE fulltext_run_id=${await runOf(failed)}`;
  assert.equal(await told(), count + 1);
});
