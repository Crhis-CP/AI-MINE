// The role of each place a news item names (TASK-1042): projected with the countries from the same checked answer, kept
// out of anything that means "the article changed", and filled in for older rows without a model call.
import "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { stopBoss } from "@amp/backend/jobs/queue";
import { repairNewsPlaces } from "@amp/backend/publication/news-geography";
import { V3ItemCard } from "@amp/contracts/http/v3";
import { validateGeography } from "../packages/backend/src/editorial/geography.ts";
import { v3Item } from "../packages/backend/src/publication/v3.ts";
import { publishJudged, recordJudgement } from "./judgement-fixture.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

const BODY = "公司总部在加拿大。矿山项目位于阿根廷，阿根廷政府同时修改了适用于全国的规则。本文为合成原文，不访问真实模型。";
const place = (code: string, mention: string, quote: string, role: string) => ({ code, role, mention, segment: "body_head", quote });
const ANSWER = [
  place("CA", "加拿大", "公司总部在加拿大", "headquarters"),
  place("AR", "阿根廷", "矿山项目位于阿根廷", "event_location"),
  place("AR", "阿根廷", "阿根廷政府同时修改了适用于全国的规则", "rule_scope"),
];

async function fixture(assignments: unknown[], status = "identified") {
  const sourceId = `places-${randomUUID()}`,
    url = `https://example.invalid/${sourceId}`,
    title = "矿山项目获批";
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,config,site_fulltext) VALUES(${sourceId},'合成来源','rss','T1','editorial','{}',true)`;
  const { articleId } = await upsertMaterial({
    sourceId,
    url,
    title,
    bodyText: BODY,
    language: "zh",
    bodyStatus: "ok",
    via: "fetch",
    discoveredAt: new Date(),
  });
  await recordJudgement(articleId);
  await answer(articleId, assignments, status);
  await publishJudged(articleId);
  return articleId;
}
async function answer(articleId: string, assignments: unknown[], status = "identified") {
  const [a] = await sql<{ title: string; body_text: string }[]>`SELECT title,body_text FROM articles WHERE id=${articleId}`;
  const geography = validateGeography(
    { status, primary: null, assignments, reason: "synthetic answer" },
    { title: a!.title, bodyText: a!.body_text, excerpt: null, bodyStatus: "ok" },
  );
  await sql`UPDATE analyses SET output=jsonb_set(output,'{geography}',${sql.json(geography as never)}) WHERE article_id=${articleId}`;
}
const card = async (articleId: string) => V3ItemCard.parse(await v3Item(articleId));
const stored = async (articleId: string) => (await sql`SELECT * FROM publication.news_geography WHERE article_id=${articleId}`)[0]!;
const roles = async (articleId: string) => (await card(articleId)).places?.map((p) => [p.code, p.roles]) ?? null;
const EXPECTED = [
  ["CA", ["headquarters"]],
  ["AR", ["event_location", "rule_scope"]],
];

test("an item gives every place with its roles, and its countries stay the active ones", async () => {
  const id = await fixture(ANSWER),
    item = await card(id);
  assert.deepEqual(
    item.jurisdictions.map((j) => j.code),
    ["AR"],
  );
  assert.deepEqual(await roles(id), EXPECTED);
  assert.deepEqual(item.places![0], { code: "CA", label: "加拿大", kind: "country", roles: ["headquarters"] });
});

test("no place named is an empty list; not known is null", async () => {
  assert.deepEqual((await card(await fixture([], "none"))).places, []);
  assert.equal((await card(await fixture([], "unknown"))).places, null);
});

test("a change of the roles alone is stored without counting as a change of the article", async () => {
  const id = await fixture(ANSWER),
    before = await stored(id);
  await answer(id, ANSWER.slice(1));
  assert.equal((await publishJudged(id))!.changed, false);
  assert.deepEqual(await roles(id), EXPECTED.slice(1));
  assert.deepEqual((await stored(id)).updated_at, before.updated_at);
});

test("rows from before the roles, or written by an older release, read as not known until the repair fills them in", async () => {
  const [old, rolledBack] = [await fixture(ANSWER), await fixture(ANSWER)];
  await sql`UPDATE publication.news_geography SET places=NULL,places_at=NULL WHERE article_id=${old}`;
  // What a release without these columns does when it projects again: its roles are left behind.
  await sql`UPDATE publication.news_geography SET updated_at=now() WHERE article_id=${rolledBack}`;
  assert.equal(await roles(old), null);
  assert.equal(await roles(rolledBack), null);
  const countries = async () => [old, rolledBack].map(async (id) => ({ ...(await stored(id)), places: null, places_at: null }));
  const before = await Promise.all(await countries());
  assert.deepEqual(await repairNewsPlaces(1), { read: 2 });
  assert.deepEqual(await roles(old), EXPECTED);
  assert.deepEqual(await roles(rolledBack), EXPECTED);
  assert.deepEqual(await Promise.all(await countries()), before, "countries, state and updated_at stay as they were");
  assert.deepEqual(await repairNewsPlaces(), { read: 0 });
});

test("the repair leaves the roles unknown when the answer no longer gives the stored countries", async () => {
  const id = await fixture(ANSWER);
  await sql`UPDATE publication.news_geography SET jurisdictions=ARRAY['CL'],updated_at=now() WHERE article_id=${id}`;
  assert.deepEqual(await repairNewsPlaces(), { read: 1 });
  const row = await stored(id);
  assert.deepEqual([row.jurisdictions, row.places], [["CL"], null]);
  assert.equal(await roles(id), null);
  assert.deepEqual(await repairNewsPlaces(), { read: 0 }, "the row is marked as read, so the run ends");
});

test("a person's geography gives the roles, also in the repair", async () => {
  const id = await fixture(ANSWER);
  const value = { status: "identified", primary: "AR", assignments: [ANSWER[1]], reason: "checked by a person" };
  await sql`INSERT INTO editorial_overrides(article_id,fields) VALUES(${id},${sql.json({ geography: { revision: 1, value } } as never)})`;
  await publishJudged(id);
  assert.deepEqual(await roles(id), [["AR", ["event_location"]]]);
  await sql`UPDATE publication.news_geography SET places=NULL,places_at=NULL WHERE article_id=${id}`;
  await repairNewsPlaces();
  assert.deepEqual(await roles(id), [["AR", ["event_location"]]]);
});

test("one article that fails is reported, does not hold up the others, and is left alone for longer each time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const [bad, good] = [await fixture(ANSWER), await fixture(ANSWER)].sort() as [string, string];
  await sql`UPDATE publication.news_geography SET places=NULL,places_at=NULL WHERE article_id=ANY(${[bad, good]}::text[])`;
  await sql.unsafe(`CREATE FUNCTION places_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
    CREATE TRIGGER places_fail BEFORE UPDATE ON publication.news_geography FOR EACH ROW WHEN (NEW.article_id='${bad}') EXECUTE FUNCTION places_fail()`);
  try {
    await assert.rejects(repairNewsPlaces(1), new RegExp(`1 articles failed, 1 read; first ${bad}: .*synthetic failure`));
    // The next run tries it again, in case the failure was a passing one.
    await assert.rejects(repairNewsPlaces(), /1 articles failed, 0 read/);
    assert.deepEqual(await repairNewsPlaces(), { read: 0, resting: 1 });
    t.mock.timers.tick(5 * 60_000);
    await assert.rejects(repairNewsPlaces(), /1 articles failed, 0 read/);
    t.mock.timers.tick(5 * 60_000);
    assert.deepEqual(await repairNewsPlaces(), { read: 0, resting: 1 });
  } finally {
    await sql.unsafe("DROP TRIGGER places_fail ON publication.news_geography; DROP FUNCTION places_fail()");
  }
  assert.equal(await roles(bad), null);
  assert.deepEqual(await roles(good), EXPECTED);
  t.mock.timers.tick(5 * 60_000);
  assert.deepEqual(await repairNewsPlaces(), { read: 1 });
  assert.deepEqual(await roles(bad), EXPECTED);
});
