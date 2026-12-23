import "./setup.ts";
// The library's relations (entities.relations, pipeline/entities/relations.ts and admin.ts): each fact has a public
// page, the table refuses a shape its kind does not allow, a load of the seed adds what is absent and never brings
// back or stands beside what a person settled, and an index built from the table reads only what holds today. The
// tests run in order on one database.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { addRelation, closeRelation, mergeEntities, RelationRefused } from "../packages/backend/src/pipeline/entities/admin.ts";
import { assetRoot } from "../packages/backend/src/pipeline/entities/assets.ts";
import type { RelationRow } from "../packages/backend/src/pipeline/entities/model.ts";
import { addableRelations, COMPANY_OR_ASSET, currentRelations, personFirst, withoutOverruled } from "../packages/backend/src/pipeline/entities/relations.ts";
import { seedRows } from "../packages/backend/src/pipeline/entities/seed.ts";
import { articleLinkCoverage, loadEntityIndex, seedEntityLibrary } from "../packages/backend/src/pipeline/entities/store.ts";

after(closeDb);

const seed = seedRows();
const PAGE = "https://example.org/mine";
const base = { sourceUrl: PAGE, checkedOn: "2026-12-22", reason: "核对年报", actor: "test" };
const refused = (reason: string) => (error: unknown) => error instanceof RelationRefused && error.reason === reason;
const idOf = async (entityId: string, kind: string) =>
  (await sql<{ id: number }[]>`SELECT id FROM entities.relations WHERE entity_id = ${entityId} AND kind = ${kind} AND status = 'active' ORDER BY id`).map(
    (r) => r.id,
  );
const row = (extra: Partial<RelationRow>): RelationRow => ({
  entityId: "a",
  kind: "owned_by",
  targetId: "firm",
  value: null,
  share: null,
  sourceUrl: PAGE,
  checkedOn: "2026-12-22",
  effectiveOn: null,
  expiresOn: null,
  origin: "seed",
  status: "active",
  ...extra,
});

test("every seed relation joins the right kinds of entity, once, and carries a public page", () => {
  const kinds = new Map(seed.entities.map((e) => [e.id, e.kind]));
  const facts = new Set<string>();
  const places = new Map<string, number>();
  for (const r of seed.relations) {
    const label = `${r.entityId} ${r.kind} ${r.targetId ?? r.value}`;
    assert.ok(!facts.has(label), label);
    facts.add(label);
    assert.equal(new URL(r.sourceUrl).protocol, "https:", label);
    assert.equal(kinds.get(r.entityId), "asset", label);
    if (COMPANY_OR_ASSET.has(r.kind)) assert.equal(kinds.get(r.targetId!), r.kind === "part_of" ? "asset" : "company", label);
    if (r.kind === "located_in") places.set(r.entityId, (places.get(r.entityId) ?? 0) + 1);
    assert.ok(r.share === null || (r.kind === "owned_by" && r.share > 0 && r.share <= 100), label);
  }
  assert.ok(
    [...places.values()].every((n) => n === 1),
    "one place each: a mine on a border is entered by a person",
  );
  const held = new Map<string, number>();
  for (const r of seed.relations) if (r.share) held.set(r.entityId, (held.get(r.entityId) ?? 0) + r.share);
  for (const [id, share] of held) assert.ok(share <= 100, `${id}: ${share}%`);
});

test("a relation holds from its first day until the day it ended, unless revoked", () => {
  const rows = [
    row({ entityId: "open" }),
    row({ entityId: "ended", expiresOn: "2026-12-22" }),
    row({ entityId: "ending", expiresOn: "2026-12-23" }),
    row({ entityId: "later", effectiveOn: "2026-12-23" }),
    row({ entityId: "today", effectiveOn: "2026-12-22" }),
    row({ entityId: "wrong", status: "revoked" }),
  ];
  assert.deepEqual(
    currentRelations(rows, "2026-12-22").map((r) => r.entityId),
    ["open", "ending", "today"],
  );
});

test("the seed adds only absent facts, and nothing of a kind a person has settled for that entity", () => {
  const partner = row({ targetId: "partner" });
  const place = row({ kind: "located_in", targetId: null, value: "CL" });
  const wanted = [row({}), partner, place];
  assert.deepEqual(addableRelations(wanted, []), wanted);
  assert.deepEqual(addableRelations(wanted, [row({})]), [partner, place], "the seed's own rows leave room for more");
  for (const touched of [row({ targetId: "other", origin: "admin" }), row({ status: "revoked" }), row({ expiresOn: "2026-01-01" })])
    assert.deepEqual(addableRelations(wanted, [touched]), [place]);
  const merged = (id: string) => (id === "gone" ? null : id === "old" ? "a" : id);
  assert.deepEqual(
    addableRelations([row({ entityId: "old" }), row({ entityId: "gone" })], [row({ status: "revoked" })], merged),
    [],
    "merges and retirements count",
  );
});

test("once two entities are one, what a person did on either wins over the seed's row for the other", () => {
  const revoked = row({ status: "revoked" });
  const ended = row({ targetId: "sold", expiresOn: "2026-01-01" });
  const partner = row({ targetId: "partner" });
  const again = row({ origin: "admin" });
  assert.deepEqual(withoutOverruled([revoked, row({}), ended, row({ targetId: "sold" }), partner]), [revoked, ended, partner]);
  assert.deepEqual(withoutOverruled([revoked, again]), [revoked, again], "a person may enter it anew");

  const part = (targetId: string, extra: Partial<RelationRow> = {}) => row({ kind: "part_of", targetId, ...extra });
  const place = (value: string, extra: Partial<RelationRow> = {}) => row({ kind: "located_in", targetId: null, value, ...extra });
  const mine = [part("x", { origin: "admin" }), place("CL-AN", { origin: "admin" }), place("AR"), partner, again];
  assert.deepEqual(personFirst([part("y"), place("CL"), ...mine]), mine, "one larger asset, one place in each country, any number of owners");
});

test("the table refuses a relation without a page or with the wrong shape for its kind", async () => {
  await seedEntityLibrary({ ...seed, relations: [] }, "test", { apply: true });
  const insert = (v: Record<string, unknown>) => {
    const r = {
      entity_id: "escondida",
      kind: "owned_by",
      target_id: null,
      value: null,
      share: null,
      source_url: PAGE,
      checked_on: "2026-12-22",
      origin: "seed",
      updated_by: "test",
      ...v,
    };
    return sql`INSERT INTO entities.relations ${sql(r)}`;
  };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["an owner is an entity", { value: "bhp" }],
    ["a place is a code", { kind: "located_in", target_id: "bhp" }],
    ["a place needs its code", { kind: "located_in" }],
    ["a country code is two capitals", { kind: "located_in", value: "Chile" }],
    ["never both", { target_id: "bhp", value: "CL" }],
    ["nothing belongs to itself", { kind: "part_of", target_id: "escondida" }],
    ["only an owner holds a share", { kind: "operated_by", target_id: "bhp", share: 57.5 }],
    ["a share is at most all of it", { target_id: "bhp", share: 101 }],
    ["the source is a web page", { target_id: "bhp", source_url: "annual report" }],
    ["it ends after it began", { target_id: "bhp", effective_on: "2026-02-01", expires_on: "2026-02-01" }],
    ["a revoked row says who and why", { target_id: "bhp", status: "revoked", revoked_at: new Date(), revoked_by: "test" }],
    ["an active row was not revoked", { target_id: "bhp", revoked_reason: "?" }],
  ];
  for (const [label, v] of cases) await assert.rejects(insert(v), (e: { code?: string }) => e.code === "23514", label);
  await assert.rejects(insert({ target_id: "nobody" }), (e: { code?: string }) => e.code === "23503");
  assert.equal((await sql`SELECT 1 FROM entities.relations`).length, 0);
});

test("with no relation stored the index uses the code seed's; loading twice adds nothing the second time", async () => {
  const before = await loadEntityIndex();
  assert.equal(before.source, "database");
  assert.equal(assetRoot(before.index, "josemaria"), "vicuna");
  await assert.rejects(
    addRelation({ ...base, entityId: "vicuna", kind: "part_of", object: "josemaria" }),
    refused("circular"),
    "a seed row counts before it is loaded",
  );
  const total = seed.relations.length;
  assert.deepEqual((await seedEntityLibrary(seed, "test", { apply: false })).relations, { seed: total, present: 0, added: total, kept: 0 });
  assert.deepEqual((await seedEntityLibrary(seed, "test", { apply: true })).relations, { seed: total, present: 0, added: total, kept: 0 });
  assert.deepEqual((await seedEntityLibrary(seed, "test", { apply: true })).relations, { seed: total, present: total, added: 0, kept: 0 });
  const { relations, index } = await loadEntityIndex();
  assert.deepEqual(relations, seed.relations, "a row comes back as it went in, dates and shares included");
  assert.equal(assetRoot(index, "josemaria"), "vicuna");
});

test("what a person revokes, ends or adds takes effect at once and survives the next load", async () => {
  const [part] = await idOf("josemaria", "part_of");
  await closeRelation({ relationId: part!, reason: "测试：拆出来", actor: "test" });
  assert.equal(assetRoot((await loadEntityIndex()).index, "josemaria"), "josemaria");
  await assert.rejects(closeRelation({ relationId: part!, reason: "再撤一次", actor: "test" }), refused("already_closed"));

  const owners = await idOf("veladero", "owned_by");
  assert.ok(owners.length > 0);
  await closeRelation({ relationId: owners[0]!, endedOn: "2026-12-01", reason: "已卖出", actor: "test" });
  await assert.rejects(closeRelation({ relationId: owners[0]!, endedOn: "2026-12-02", reason: "改日子", actor: "test" }), refused("already_closed"));
  const added = await addRelation({ ...base, entityId: "veladero", kind: "owned_by", object: "zijin", share: 50, effectiveOn: "2026-12-01" });
  assert.ok(added.relationId > 0);

  const snapshot = () => sql`SELECT * FROM entities.relations ORDER BY id`;
  const before = [...(await snapshot())];
  const again = (await seedEntityLibrary(seed, "test", { apply: true })).relations;
  assert.equal(again.added, 0);
  assert.deepEqual([...(await snapshot())], before, "the load changes no row a person touched, and no other");

  const { relations } = await loadEntityIndex();
  const now = relations.filter((r) => r.entityId === "veladero" && r.kind === "owned_by").map((r) => r.targetId);
  assert.ok(now.includes("zijin"));
  assert.equal(now.length, owners.length, "one owner went, one came");
  const actions = await sql<{ action: string }[]>`SELECT action FROM audit_log WHERE action LIKE 'entities.relation.%' ORDER BY action`;
  assert.deepEqual(
    actions.map((a) => a.action),
    ["entities.relation.add", "entities.relation.end", "entities.relation.revoke"],
  );
});

test("a person's relation is refused when it repeats one, joins the wrong kinds or names nobody", async () => {
  const add = (extra: Partial<Parameters<typeof addRelation>[0]>) =>
    addRelation({ ...base, entityId: "escondida", kind: "part_of", object: "spence", ...extra });
  await assert.rejects(add({ kind: "located_in", object: "CL" }), refused("exists"));
  await assert.rejects(add({ kind: "located_in", object: "CL-AN" }), refused("only_one"));
  await add({ kind: "located_in", object: "AR", expiresOn: "2030-01-01" });
  await assert.rejects(add({ kind: "located_in", object: "AR" }), refused("exists"), "a fact that ends later still holds now");
  await add({});
  await assert.rejects(add({ object: "centinela" }), refused("only_one"));
  await assert.rejects(add({ entityId: "spence", object: "escondida" }), refused("circular"));
  await assert.rejects(add({ kind: "owned_by", object: "spence" }), refused("wrong_kind"));
  await assert.rejects(add({ object: "bhp" }), refused("wrong_kind"));
  await assert.rejects(add({ entityId: "bhp", kind: "parent", object: "spence" }), refused("wrong_kind"));
  await assert.rejects(add({ object: "escondida" }), refused("wrong_kind"));
  await assert.rejects(add({ object: "nobody" }), refused("missing"));
  await assert.rejects(add({ reason: "  " }), refused("no_reason"));
  // Who controls whom may turn round: only a circle that holds on some day is refused.
  await add({ entityId: "bhp", kind: "parent", object: "zijin", expiresOn: "2025-01-01" });
  await assert.rejects(add({ entityId: "zijin", kind: "parent", object: "bhp", effectiveOn: "2024-12-31" }), refused("circular"));
  await add({ entityId: "zijin", kind: "parent", object: "bhp", effectiveOn: "2025-01-01" });
});

test("what a person undid on an entity is not brought back through one merged into it", async () => {
  await mergeEntities({ loserId: "valeriano", winnerId: "josemaria", reason: "测试", actor: "test" });
  const relations = [...seed.relations, row({ entityId: "valeriano", kind: "part_of", targetId: "vicuna" })];
  const { added } = (await seedEntityLibrary({ ...seed, relations }, "test", { apply: true })).relations;
  assert.equal(added, 0);
  const loaded = await loadEntityIndex();
  assert.equal(assetRoot(loaded.index, "josemaria"), "josemaria");
  assert.ok(!loaded.relations.some((r) => r.entityId === "valeriano"), "relations carry the winner's id");
  // Filo del Sol's own row says Vicuña too, and it was loaded before the merge.
  assert.equal(assetRoot(loaded.index, "filo-del-sol"), "vicuna");
  await mergeEntities({ loserId: "filo-del-sol", winnerId: "josemaria", reason: "测试", actor: "test" });
  assert.equal(assetRoot((await loadEntityIndex()).index, "josemaria"), "josemaria");
  // spence stands for caserones once merged into it, so what spence belonged to is caserones' one larger asset.
  await addRelation({ ...base, entityId: "spence", kind: "part_of", object: "centinela" });
  await mergeEntities({ loserId: "spence", winnerId: "caserones", reason: "测试", actor: "test" });
  await assert.rejects(addRelation({ ...base, entityId: "caserones", kind: "part_of", object: "escondida" }), refused("only_one"));
  await assert.rejects(addRelation({ ...base, entityId: "centinela", kind: "part_of", object: "caserones" }), refused("circular"));
});

test("a login the table is not yet granted to still gets the index, with the code seed's relations", async () => {
  const role = `rel_reader_${process.pid}`;
  const own = await sql.reserve();
  try {
    await own.unsafe(`CREATE ROLE ${role}; GRANT USAGE ON SCHEMA entities TO ${role}`);
    await own.unsafe(`GRANT SELECT ON entities.entities, entities.statements, entities.article_links TO ${role}; SET ROLE ${role}`);
    const db = own as unknown as typeof sql;
    const { source, relations } = await loadEntityIndex(db, Date.now() + 11 * 60_000);
    assert.equal(source, "database");
    assert.ok(relations.length > 0);
    assert.equal((await articleLinkCoverage([], db)).relationsReadable, false, "and the daily reconciliation says so");
  } finally {
    await own.unsafe(`RESET ROLE; DROP OWNED BY ${role}; DROP ROLE ${role}`);
    own.release();
  }
});
