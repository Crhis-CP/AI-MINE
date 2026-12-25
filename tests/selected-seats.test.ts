import { tag } from "./setup.ts";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { sql, closeDb } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { publishArticle } from "@amp/backend/publication/publish";
import { loadSiteStats } from "@amp/backend/site/stats";
import { loadPool } from "@amp/backend/publication/pool";
import { pushSelected } from "../packages/backend/src/notify/selected.ts";
import { setVisibility, detachFromFact } from "@amp/backend/admin/content";
import { encodeCursor, InvalidCursorError, queryBinding } from "@amp/backend/lib/cursor";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { stopBoss } from "@amp/backend/jobs/queue";
import { buildApp } from "./site-app.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
import { confirmGroupingFixture } from "./grouping-fixture.ts";
import { scopeVersion, scopeOutput, scopeReceipt } from "./scope-fixture.ts";

const app = await buildApp();
after(async () => {
  await app.close();
  await stopBoss();
  await closeDb();
});

async function material(tier: "T1" | "T2", fact: number) {
  const sourceId = `seat-${tag()}`;
  const url = `https://example.com/${sourceId}`;
  await sql`INSERT INTO sources(id,name,kind,tier,first_party,site_fulltext,syndicate_fulltext) VALUES(${sourceId},${tier === "T1" ? "合成官方" : "合成媒体"},'rss',${tier},${tier === "T1"},true,true)`;
  await grantDateFixture(sourceId, [url]);
  const { articleId } = await upsertMaterial({
    sourceId,
    url,
    title: `合成铜矿项目 ${sourceId}`,
    bodyText: "合成铜矿建设披露了设计产能和投产日期。",
    language: "zh",
    via: "fetch",
    publishedAt: new Date(Date.now() - 60000),
  });
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,category,title_zh,summary_zh,score,selected,prompt_version,receipt_ids,output)
    VALUES(${articleId},1,'rule','pass','project_development',${`合成铜矿项目 ${sourceId}`},'合成项目公布新的建设计划',${tier === "T1" ? 70 : 72},true,${scopeVersion},${[await scopeReceipt(articleId)]},${sql.json(scopeOutput)})`;
  await sql`INSERT INTO fact_articles(fact_id,article_id,role,input_revision) VALUES(${fact},${articleId},'report',1)`;
  await confirmGroupingFixture(articleId);
  return articleId;
}
async function fact() {
  const [story] = await sql`INSERT INTO stories(public_id,title) VALUES(${crypto.randomUUID()},'合成铜矿进展') RETURNING id`;
  const [row] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES(${`f${tag()}`},${story!.id},'合成铜矿建设') RETURNING id`;
  return Number(row!.id);
}
async function seats(ids: string[]) {
  return (await sql<{ article_id: string }[]>`SELECT article_id FROM publications WHERE article_id=ANY(${ids}) AND seat`).map((r) => r.article_id).sort();
}

test("a better representative replaces the prior selected seat across API, RSS, ledger and website", async () => {
  const f = await fact(),
    media = await material("T2", f),
    official = await material("T1", f);
  await publishArticle(media);
  const snapshot = (await app.inject("/api/v1/selected/snapshot")).json();
  assert.ok(snapshot.items.some((item: { id: string }) => item.id === media));
  await publishArticle(official);
  assert.deepEqual(await seats([media, official]), [official]);
  assert.equal((await pushSelected(media)).status, "skipped", "a non-representative cannot send a second selected push");
  const items = (await app.inject("/api/v1/items?mode=selected&limit=100")).json().items as { id: string }[];
  assert.deepEqual(
    items.filter((r) => [media, official].includes(r.id)).map((r) => r.id),
    [official],
  );
  const feed = await app.inject("/feed.xml");
  assert.ok(feed.body.includes(official));
  assert.ok(!feed.body.includes(media));
  const state = await sql<{ article_id: string; in_set: boolean }[]>`SELECT article_id,in_set FROM selected_state WHERE article_id=ANY(${[media, official]})`;
  assert.equal(state.find((r) => r.article_id === media)?.in_set, false);
  assert.equal(state.find((r) => r.article_id === official)?.in_set, true);
  const delta = (await app.inject(`/api/v1/selected/changes?cursor=${encodeURIComponent(snapshot.cursor)}&limit=100`)).json();
  assert.ok(JSON.stringify(delta).includes(media) && JSON.stringify(delta).includes(official));
  const cards = (await loadTimeline({ channel: "all", category: null, tag: null })).cards;
  assert.deepEqual(
    cards.filter((c) => [media, official].includes(c.item.id)).map((c) => c.item.id),
    [official],
  );
  assert.deepEqual(cards.find((c) => c.item.id === official)?.group?.memberIds?.sort(), [media, official].sort());
  const revisions = (await sql`SELECT revision FROM publications WHERE article_id=${official}`)[0]!.revision;
  await publishArticle(official);
  assert.equal((await sql`SELECT revision FROM publications WHERE article_id=${official}`)[0]!.revision, revisions, "reprojection is idempotent");
  await setVisibility(official, { visibility: "withdrawn", reason: "合成撤回", version: 0 }, "synthetic-owner");
  assert.deepEqual(await seats([media, official]), [media]);
  assert.equal((await app.inject(`/api/site/items/${official}`)).statusCode, 404);
  await setVisibility(official, { visibility: "public", reason: "合成恢复", version: 1 }, "synthetic-owner");
  assert.deepEqual(await seats([media, official]), [official]);
  await detachFromFact(official, "合成人工独立报道", "synthetic-owner");
  assert.deepEqual(await seats([media, official]), [media, official].sort(), "moving a representative releases its old fact seat");
});

test("simultaneous publications choose one stable seat and record both results without deadlock", { timeout: 10000 }, async () => {
  const f = await fact(),
    media = await material("T2", f),
    official = await material("T1", f);
  await Promise.all([publishArticle(media), publishArticle(official)]);
  assert.deepEqual(await seats([media, official]), [official]);
  const rows = await sql`SELECT article_id FROM selected_state WHERE article_id=ANY(${[media, official]}) AND in_set`;
  assert.deepEqual(
    rows.map((r) => r.article_id),
    [official],
  );
});

test("different developments retain separate selected cards while duplicate reports keep the fact's original day", async () => {
  const first = await fact();
  const [parent] = await sql`SELECT story_id FROM facts WHERE id=${first}`;
  const [second] = await sql`INSERT INTO facts(public_id,story_id,title) VALUES(${`f${tag()}`},${parent!.story_id},'合成项目正式投产') RETURNING id`;
  const initial = await material("T2", first),
    official = await material("T1", first),
    development = await material("T2", Number(second!.id));
  await publishArticle(initial);
  await publishArticle(official);
  await publishArticle(development);
  const firstAt = new Date(Date.now() - 86400000),
    nextAt = new Date();
  await sql`UPDATE publications SET sort_at=${firstAt} WHERE article_id=${initial}`;
  await sql`UPDATE publications SET sort_at=${nextAt} WHERE article_id=ANY(${[official, development]})`;
  const query = { channel: "all" as const, category: null, tag: null, now: new Date() };
  const timeline = await loadTimeline(query);
  const cards = timeline.cards.filter((card) => [initial, official, development].includes(card.item.id));
  assert.equal(cards.length, 2, "the new fact is not hidden behind the earlier fact's representative");
  assert.equal(cards.find((card) => card.item.id === official)?.anchorAt, firstAt.toISOString(), "a better representative cannot redate a fact");
  assert.deepEqual((await seats([initial, official, development])).sort(), [official, development].sort());
  const api = (await app.inject("/api/v1/items?mode=selected&limit=100")).json().items as { id: string }[];
  assert.deepEqual(
    api
      .filter((item) => [initial, official, development].includes(item.id))
      .map((item) => item.id)
      .sort(),
    [official, development].sort(),
  );
  const oldCursor = encodeCursor("tl1", {
    a: nextAt.getTime(),
    g: `s${parent!.story_id}`,
    b: queryBinding({ scope: "selected", c: "all", k: null, t: null, p: null }),
  });
  await assert.rejects(() => loadTimeline({ ...query, cursor: oldCursor }), InvalidCursorError);
});

test("a fact found holding two seats goes back to one, and its members share the earliest day", async () => {
  const f = await fact(),
    kept = await material("T1", f),
    joined = await material("T2", f);
  for (const id of [kept, joined]) await publishArticle(id);
  const early = new Date(Date.now() - 3 * 3600000);
  await sql`UPDATE publications SET timeline_at=${early},sort_at=${early},seat=true WHERE article_id=${joined}`;
  assert.deepEqual(await seats([kept, joined]), [kept, joined].sort());
  await publishArticle(kept);
  assert.deepEqual(await seats([kept, joined]), [kept]);
  const days = await sql`SELECT sort_at FROM publications WHERE article_id=ANY(${[kept, joined]})`;
  assert.deepEqual(new Set(days.map((row) => row.sort_at.toISOString())), new Set([early.toISOString()]));
});

test("legacy nominations stay readable without a selected badge until the confirmed projection is rebuilt", async () => {
  const id = await material("T1", await fact());
  await publishArticle(id);
  await sql`UPDATE articles SET grouping_status='pending',grouping_input_revision=NULL WHERE id=${id}`;
  await sql`UPDATE publications SET selected=true,selection_candidate=false,seat=false,title='人工保留的合成标题' WHERE article_id=${id}`;
  const source = (await sql`SELECT source_id FROM publications WHERE article_id=${id}`)[0]!.source_id;
  const selectedResponse = await app.inject("/api/v1/items?mode=selected&limit=100");
  assert.equal(selectedResponse.statusCode, 200);
  const v1 = selectedResponse.json();
  const v3Response = await app.inject(`/api/v3/items?view=featured&source=${source}&limit=100`);
  assert.equal(v3Response.statusCode, 200);
  const v3 = v3Response.json();
  const rss = await app.inject("/feed.xml");
  const timeline = await loadTimeline({ channel: "all", category: null, tag: null, now: new Date() });
  const about = await loadSiteStats();
  const selectedPool = await loadPool({ channel: "all", category: null, tag: null, source, selected: true, now: new Date() });
  console.log(
    JSON.stringify({
      legacy: {
        v1: JSON.stringify(v1).includes(id),
        v3: JSON.stringify(v3).includes(id),
        rss: rss.body.includes(id),
        timeline: timeline.cards.some((c) => c.item.id === id),
        about: (about.latest ?? []).some((item) => item.id === id),
      },
    }),
  );
  assert.ok(!JSON.stringify(v1).includes(id));
  assert.ok(!JSON.stringify(v3).includes(id));
  assert.ok(!rss.body.includes(id));
  assert.ok(!timeline.cards.some((card) => card.item.id === id));
  assert.ok(!(about.latest ?? []).some((item) => item.id === id));
  assert.equal(selectedPool.total, 0);
  const allResponse = await app.inject("/api/v1/items?mode=all&limit=100");
  assert.equal(allResponse.statusCode, 200);
  const all = allResponse.json().items;
  assert.equal(all.find((item: { id: string }) => item.id === id)?.selected, false);
  const detail = (await app.inject(`/api/site/items/${id}`)).json();
  assert.equal(detail.selected, false);
  assert.equal(detail.title, "人工保留的合成标题");
  assert.equal(detail.score, 70);
  await confirmGroupingFixture(id);
  await publishArticle(id);
  assert.ok((await loadTimeline({ channel: "all", category: null, tag: null, now: new Date() })).cards.some((card) => card.item.id === id));
  assert.ok(((await loadSiteStats()).latest ?? []).some((item) => item.id === id));
});
