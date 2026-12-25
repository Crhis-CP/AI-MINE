// What readers are shown of a document while what its source prints now has no page yet (TASK-1065): the page before it,
// whether the new one waits for its turn, for a provider or for the person who stopped it. A page goes only when somebody
// takes it down, the gate or the permission says so, or its source lists the document no more.
import { due, listed, passed, provider, recheckNow, reprinted, shown, SOURCE, turn, useThePaper, work, workflow } from "./policy-exam-site.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readCurrentSourcePolicy, saveSourcePolicy } from "@amp/backend/admin/sources";
import { sql } from "@amp/backend/db";
import { LawDatesQuery } from "@amp/contracts/http/laws";
import { processingControl, setPolicyProcessingPaused } from "../modules/policy/backend/core/processing-control.ts";
import { discoverPolicyWorkflows } from "../modules/policy/backend/domain/automation.ts";
import { lawBrief, lawDates } from "../modules/policy/backend/laws/read.ts";
import { policyPublicationControl, setPolicyPublicationPaused, setPolicyPublicationState } from "../modules/policy/backend/publication/policies-publish.ts";
import { regatePolicyDocuments } from "../modules/policy/backend/publication/policy-regate.ts";
import { policyHistory, policyPublicVersions } from "../modules/policy/backend/read.ts";

const WHO = { reason: "合成", actor: "合成操作人" };
const AMENDED = { force: "2026-11-27", due: "2028-02-17", first: "Sustitúyese por el Decreto N° 800/26 el régimen de fomento minero de ensayo." };
/** Its source prints this now, and the document is due for a look. */
async function prints(material: string, words: Parameters<typeof reprinted>[1]) {
  const former = reprinted(material, words);
  await recheckNow(material);
  return former;
}
/** A document that readers have, whose page at its source reads otherwise by now and is due for a look. */
async function changed(words: Parameters<typeof reprinted>[1] = AMENDED) {
  const material = await listed();
  await work(material);
  const before = (await shown(material))!;
  assert.ok(before);
  const former = await prints(material, words);
  const { expression_id: expression, document_revision_id: revision } = await workflow(material);
  return { material, before, former, expression: expression!, revision: revision! };
}
/** What tells one text of a document from another on its page: the sentences it quotes, and the days things are due. */
const told = async (material: string) => {
  const { evidence, legal_state } = (await shown(material))!;
  return [evidence.map(({ excerpt }) => excerpt), legal_state.deadlines.map(({ time }) => time?.local_date)];
};
/** Whether its history and the reports tell of the versions of a document as the present one, the newest first; said once for those in a row. */
const present = async (id: string) => {
  const { items } = await policyHistory(id, { limit: 20 }),
    reported = (await policyPublicVersions()).filter(({ policy }) => policy.id === id).sort((a, b) => (a.releasedAt < b.releasedAt ? 1 : -1));
  return [items, reported.flatMap(({ versions }) => versions)].map((versions) =>
    versions.map(({ current }) => current).filter((current, i, all) => current !== all[i - 1]),
  );
};
/** The operator writes another version of the permission, with these uses and one host more. */
async function permit(uses: Partial<Record<"public_summary" | "public_excerpt", "allow" | "deny">>, host: string) {
  const current = (await readCurrentSourcePolicy(SOURCE))!,
    policy = { ...current, scope: { ...current.scope, hosts: [...current.scope.hosts, host] }, permissions: { ...current.permissions, ...uses } };
  await saveSourcePolicy(SOURCE, { policy, expectedVersion: current.permission_version, reason: "合成" }, "test");
}
const [{ config }] = await sql<[{ config: { policyProfile: object } }]>`SELECT config FROM sources WHERE id=${SOURCE}`;
/** The source tells versions of a regulation apart by what this place on its pages says; null is as it is registered, and as it was examined. */
const versionsBy = (versionSelector: string | null) =>
  sql`UPDATE sources SET config=${sql.json({ ...config, policyProfile: { ...config.policyProfile, versionSelector } })} WHERE id=${SOURCE}`;
await useThePaper();
await passed();

for (const [what, selector, state] of [
  ["whose text has changed", null, "complete"],
  ["whose page has another version of the regulation", "div.itemFullText > p:nth-of-type(2)", "basic_facts"],
] as const) {
  test(`a document ${what} keeps its page until the new one has a page`, async () => {
    await versionsBy(selector);
    const { material, before, expression, revision } = await changed();
    await turn(material);
    const archived = await workflow(material);
    assert.deepEqual([archived.stage, archived.document_revision_id === revision], ["triage", false], "it is in the archive and waits for its first judgement");
    assert.equal(archived.expression_id === expression, selector === null);
    assert.equal(before.interpretation_state, state);
    assert.deepEqual(await shown(material), before);
    assert.deepEqual(await present(before.id), [[true], [true]]);
    await due(material);
    assert.notDeepEqual(await shown(material), before);
    assert.deepEqual(await present(before.id), [
      [true, false],
      [true, false],
    ]);
  });

  test(`a document ${what} stays as readers have it while a person has stopped it, whatever is printed meanwhile`, async () => {
    const { material, before, former, revision } = await changed(),
      first = await told(material),
      asked = provider.hits();
    await setPolicyPublicationState(before.id, { paused: true, ...WHO });
    await due(material);
    const { status, document_revision_id: archived } = await workflow(material);
    assert.deepEqual([status, archived === revision, provider.hits() - asked], ["paused", false, 0]);
    assert.deepEqual(await shown(material), before);
    assert.deepEqual(await present(before.id), [[true], [true]]);
    await setPolicyPublicationState(before.id, { paused: false, ...WHO });
    await discoverPolicyWorkflows();
    await due(material);
    const amended = await shown(material);
    assert.notDeepEqual(await told(material), first);
    // The former text is printed again, which had a page once.
    await setPolicyPublicationState(before.id, { paused: true, ...WHO });
    await prints(material, former);
    await due(material);
    assert.deepEqual(await shown(material), amended);
    assert.deepEqual((await present(before.id))[0], [true, false]);
    await setPolicyPublicationState(before.id, { paused: false, ...WHO });
    await discoverPolicyWorkflows();
    await due(material);
    assert.deepEqual(await told(material), first);
    assert.equal((await present(before.id))[0]!.filter(Boolean).length, 1);
  });

  test(`a document ${what} stays as readers have it while nothing at all is to be published`, async () => {
    const { material, before } = await changed(),
      everything = async (paused: boolean) => setPolicyPublicationPaused({ expectedVersion: (await policyPublicationControl()).version, paused, ...WHO });
    await everything(true);
    await due(material);
    assert.deepEqual([(await workflow(material)).reason, await shown(material)], ["公开已暂停", before]);
    await everything(false);
    await recheckNow(material);
    await due(material);
    assert.notDeepEqual(await shown(material), before);
  });

  test(`a document ${what} has no page any more where it has no place on the site`, async () => {
    const gone: [string, (material: string, id: string) => Promise<unknown>][] = [
      ["somebody takes it down", (_, id) => setPolicyPublicationState(id, { withdrawn: true, ...WHO })],
      ["its source lists it no more", (material) => sql`UPDATE policy.material_discoveries SET is_current=false WHERE material_id=${material}`],
    ];
    for (const [why, happens] of gone) {
      const { material, before } = await changed();
      await turn(material);
      assert.deepEqual(await shown(material), before);
      await happens(material, before.id);
      assert.equal(await shown(material), null, why);
    }
    // It is about something else by now: the gate has none of it, and nothing older stands in for it.
    const { material } = await changed({ first: "Desígnase a Juana Ensayo en el cargo de Directora Provincial de Minería." });
    await due(material);
    assert.deepEqual([(await workflow(material)).status, await shown(material)], ["not_instrument", null]);
    assert.equal((await regatePolicyDocuments({ mode: "apply" })).skipped.newerText >= 1, true, "the text that was refused is not the one of its newest page");
    await due(material);
    assert.equal(await shown(material), null);
  });
}

test("a document held by a rule of before, and archived anew since, is looked at again when the published are cleaned, and is back", async () => {
  await versionsBy(null);
  const material = await listed();
  await work(material);
  const before = (await shown(material))!,
    hold = { kind: "decree", final: true, mining: false, reason: "not_mining", detail: "合成", recipe: "a rule of before" };
  await permit({}, "cero.example.gob.ar");
  await discoverPolicyWorkflows();
  await turn(material);
  await sql`UPDATE publication.policy_documents SET automatic_excluded=true,instrument_gate_hold=${sql.json(hold)} WHERE id=${before.id}`;
  await sql`UPDATE policy.material_workflows SET stage='acquire',status='not_instrument',next_check_at=now()+interval '30 days' WHERE material_id=${material}`;
  await due(material);
  await regatePolicyDocuments({ mode: "apply" });
  assert.equal(await shown(material), null, "the text of today has not been judged yet");
  await due(material);
  assert.deepEqual((await shown(material))?.title, before.title);
});

test("a document of which a person has stopped the processing alone stays as readers have it, and goes on once they let it", async () => {
  await versionsBy(null);
  const { material, before, expression } = await changed(),
    processing = async (paused: boolean) =>
      setPolicyProcessingPaused(expression, { expectedVersion: (await processingControl(expression)).version, paused, ...WHO });
  await processing(true);
  await due(material);
  assert.deepEqual([(await workflow(material)).status, await shown(material)], ["paused", before]);
  await processing(false);
  await discoverPolicyWorkflows();
  await due(material);
  assert.notDeepEqual(await shown(material), before);
});

test("another version of the permission counts for readers at once, and brings every document one look and no question", async () => {
  const material = await listed();
  await work(material);
  const before = (await shown(material))!,
    { document_revision_id: revision } = await workflow(material),
    asked = provider.hits();
  await permit({ public_summary: "deny", public_excerpt: "deny" }, "uno.example.gob.ar");
  assert.equal(await shown(material), null, "nobody has to look at the document for that");
  await permit({ public_summary: "allow", public_excerpt: "allow" }, "dos.example.gob.ar");
  assert.deepEqual(await shown(material), before);
  await discoverPolicyWorkflows();
  await turn(material);
  assert.notEqual((await workflow(material)).document_revision_id, revision, "it is archived under the permission of today");
  assert.deepEqual(await shown(material), before);
  await due(material);
  const rested = await workflow(material);
  assert.deepEqual(
    [rested.stage, (await shown(material))?.interpretation_state, await told(material), provider.hits() - asked],
    ["acquire", "complete", [before.evidence.map(({ excerpt }) => excerpt), before.legal_state.deadlines.map(({ time }) => time?.local_date)], 0],
  );
  await discoverPolicyWorkflows();
  assert.deepEqual(await workflow(material), rested, "one look is all it brings");
});

test("a page quotes nothing from the moment its source may not be quoted, nor do the law pages, whether or not anybody works on it", async () => {
  // A source that forbids quotes may still have the basic facts of its documents, one that is in force in a month here.
  await versionsBy("div.itemFullText > p:nth-of-type(2)");
  const material = await listed();
  reprinted(material, { force: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) });
  await work(material);
  const before = (await shown(material))!,
    { document_revision_id: revision } = await workflow(material),
    quotes = before.evidence.flatMap(({ excerpt }) => excerpt ?? []),
    register = { sets: [], documents: [], coverage: [] };
  /** Whether each of these quotes the document: its page, what the reports are made from, its page among the laws, and the days to come. */
  const quoting = async () => {
    const reported = (await policyPublicVersions()).filter(({ policy }) => policy.id === before.id);
    const laws = [await lawBrief(before.id, { register }), await lawDates(LawDatesQuery.parse({ projects: "true" }), { register })];
    return [
      ...[(await shown(material))!.evidence, reported.flatMap((one) => one.evidence_references)].map((all) => all.some(({ excerpt }) => excerpt !== null)),
      ...laws.map((page) => quotes.some((quote) => JSON.stringify(page).includes(JSON.stringify(quote).slice(1, -1)))),
    ];
  };
  assert.deepEqual([before.interpretation_state, quotes.length > 0, await quoting()], ["basic_facts", true, [true, true, true, true]]);
  await permit({ public_excerpt: "deny" }, "tres.example.gob.ar");
  assert.deepEqual([(await workflow(material)).document_revision_id, (await shown(material))?.title], [revision, before.title]);
  assert.deepEqual(await quoting(), [false, false, false, false]);
  await permit({ public_excerpt: "allow" }, "cuatro.example.gob.ar");
  assert.deepEqual(await shown(material), before);
  await versionsBy(null);
});
