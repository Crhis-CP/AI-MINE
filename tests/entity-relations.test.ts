import "./setup.ts";
// The library's relations (entities.relations, pipeline/entities/relations.ts and admin.ts): each fact has a public
// page, the table refuses a shape its kind does not allow, a load of the seed adds what is absent and never brings
// back or stands beside what a person settled, and an index built from the table reads only what holds today. The
// tests run in order on one database.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { addRelation, closeRelation, mergeEntities, RelationRefused, undoMerge } from "../packages/backend/src/pipeline/entities/admin.ts";
import { assetRoot } from "../packages/backend/src/pipeline/entities/assets.ts";
import type { RelationRow } from "../packages/backend/src/pipeline/entities/model.ts";
import { addableRelations, COMPANY_OR_ASSET, currentRelations, mergedRelations } from "../packages/backend/src/pipeline/entities/relations.ts";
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

test("once two entities are one, what a person did on either wins over the seed's rows for the other", () => {
  // b was merged into a; x and y are owners, x2 was merged into x.
  const resolve = (id: string) => (id === "b" ? "a" : id === "x2" ? "x" : id);
  const left = (rows: RelationRow[], seedOnly: RelationRow[] = []) =>
    mergedRelations(seedOnly, rows, resolve)
      .filter((r) => r.status === "active" && r.expiresOn === null)
      .map((r) => `${r.origin} ${r.targetId ?? r.value} ${r.share ?? ""}`.trim())
      .sort();
  const own = (entityId: string, targetId: string, extra: Partial<RelationRow> = {}) => row({ entityId, targetId, ...extra });
  const part = (entityId: string, targetId: string, extra: Partial<RelationRow> = {}) => row({ entityId, kind: "part_of", targetId, ...extra });
  const place = (entityId: string, value: string, extra: Partial<RelationRow> = {}) => row({ entityId, kind: "located_in", targetId: null, value, ...extra });
  const admin = { origin: "admin" } as const;
  const revoked = { status: "revoked" } as const;
  const ended = { expiresOn: "2026-01-01" };

  assert.deepEqual(left([own("a", "x"), own("b", "y")]), ["seed x", "seed y"], "untouched rows of both stand");
  for (const [mine, other] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    assert.deepEqual(left([own(mine, "x", revoked), own(mine, "y"), own(other, "x")]), ["seed y"], "the other owner stays");
    assert.deepEqual(left([own(mine, "x", ended), own(other, "x")]), []);
    assert.deepEqual(left([own(mine, "x", { ...admin, share: 33 }), own(other, "x", { share: 49 })]), ["admin x 33"]);
    assert.deepEqual(left([part(mine, "p", admin), part(other, "q")]), ["admin p"]);
    assert.deepEqual(left([part(mine, "p", { ...admin, ...ended }), part(other, "q")]), [], "and the seed's does not come back when it ends");
    assert.deepEqual(left([part(mine, "p", revoked), part(other, "q")]), ["seed q"], "that it is not in p says nothing of q");
    // What a person did stays in force when the thing it names is merged into the entity itself.
    assert.deepEqual(left([part(mine, mine === "a" ? "b" : "a", admin), part(other, "q")]), []);
    // Working on the merged entity's list changes the row it names, and hides or brings back no other.
    const both = [own(mine, "x"), own(mine, "y"), own(other, "z")];
    assert.deepEqual(left([own(mine, "x", ended), ...both.slice(1)]), ["seed y", "seed z"]);
    assert.deepEqual(left([...both, own(mine, "w", admin)]), ["admin w", "seed x", "seed y", "seed z"]);
  }
  assert.deepEqual(
    left([place("a", "AR", admin), place("a", "CL"), place("b", "PE", revoked), place("b", "AR-J"), place("b", "BO")]),
    ["admin AR", "seed BO", "seed CL"],
    "one place in each country",
  );
  assert.deepEqual(left([own("a", "x", revoked), own("a", "x2")]), [], "merged owners are one fact too");
  assert.deepEqual(left([own("a", "x", { ...admin, ...ended }), own("a", "x", { effectiveOn: "2026-06-01" })]), ["seed x"], "a past share beside a later one");
  assert.deepEqual(left([own("a", "x", { ...admin, ...ended }), own("b", "x", { effectiveOn: "2026-06-01" })]), ["seed x"], "also across a merge");
  assert.deepEqual(left([own("a", "x", revoked), own("a", "x", admin)]), ["admin x"], "a person may enter it anew");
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
  const { mergeId } = await mergeEntities({ loserId: "filo-del-sol", winnerId: "josemaria", reason: "测试", actor: "test" });
  assert.equal(assetRoot((await loadEntityIndex()).index, "josemaria"), "josemaria");
  await undoMerge({ mergeId, reason: "测试", actor: "test" });
  assert.equal(assetRoot((await loadEntityIndex()).index, "filo-del-sol"), "vicuna", "undoing the merge gives each its own again");
  // The other way round the winner's own row is the one set aside, for the checks too, and a person may enter it anew.
  await mergeEntities({ loserId: "josemaria", winnerId: "filo-del-sol", reason: "测试", actor: "test" });
  const back = await addRelation({ ...base, entityId: "vicuna", kind: "part_of", object: "filo-del-sol" });
  await closeRelation({ relationId: back.relationId, reason: "测试", actor: "test" });
  await addRelation({ ...base, entityId: "filo-del-sol", kind: "part_of", object: "vicuna" });
  assert.equal(assetRoot((await loadEntityIndex()).index, "josemaria"), "vicuna");
  // spence stands for caserones once merged into it, so what spence belonged to is caserones' one larger asset.
  await addRelation({ ...base, entityId: "spence", kind: "part_of", object: "centinela" });
  await mergeEntities({ loserId: "spence", winnerId: "caserones", reason: "测试", actor: "test" });
  await assert.rejects(addRelation({ ...base, entityId: "caserones", kind: "part_of", object: "escondida" }), refused("only_one"));
  await assert.rejects(addRelation({ ...base, entityId: "centinela", kind: "part_of", object: "caserones" }), refused("circular"));
});

test("what a person enters on a merged entity stays in force after the merge is undone", async () => {
  // gualcamayo and hualilan stand in for any two mines: the first gets a seed row, the second a person's.
  await sql`INSERT INTO entities.relations (entity_id, kind, target_id, source_url, checked_on, origin, updated_by)
    VALUES ('gualcamayo', 'part_of', 'los-azules', ${PAGE}, '2026-12-22', 'seed', 'test'), ('gualcamayo', 'owned_by', 'bhp', ${PAGE}, '2026-12-22', 'seed', 'test')`;
  const own = await addRelation({ ...base, entityId: "hualilan", kind: "part_of", object: "cerro-vanguardia", expiresOn: "2026-06-01" });
  const owner = await addRelation({ ...base, entityId: "hualilan", kind: "owned_by", object: "bhp" });
  const { mergeId } = await mergeEntities({ loserId: "hualilan", winnerId: "gualcamayo", reason: "测试", actor: "test" });
  await addRelation({ ...base, entityId: "gualcamayo", kind: "part_of", object: "cerro-moro", effectiveOn: "2026-06-01" });
  await closeRelation({ relationId: own.relationId, reason: "测试", actor: "test" });
  const now = async (kind: string) =>
    (await loadEntityIndex()).relations.filter((r) => r.entityId === "gualcamayo" && r.kind === kind).map((r) => `${r.origin} ${r.targetId}`);
  assert.deepEqual(await now("part_of"), ["admin cerro-moro"]);
  assert.deepEqual(await now("owned_by"), ["admin bhp"]);
  await closeRelation({ relationId: owner.relationId, endedOn: "2026-06-01", reason: "测试", actor: "test" });
  await addRelation({ ...base, entityId: "gualcamayo", kind: "owned_by", object: "bhp", effectiveOn: "2026-06-01", expiresOn: "2026-12-01" });
  await undoMerge({ mergeId, reason: "测试", actor: "test" });
  assert.deepEqual(await now("part_of"), ["admin cerro-moro"]);
  assert.deepEqual(await now("owned_by"), [], "a person said when it ended");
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
