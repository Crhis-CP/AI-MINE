// The local demo API serves contract-valid synthetic data, answers only reads, and shows no filing numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { schemas } from "@amp/contracts/http/public";
import { V3Feed, V3ItemDetail, V3NewsMap, V3Problem, V3Timeline } from "@amp/contracts/http/v3";
import type { HotResponse, StoryDetail } from "@amp/contracts/site";
import { startDemoReaderApi } from "../e2e/demo-api.ts";

test("demo API answers the reader reads with contract-valid synthetic data and refuses writes", async (t) => {
  const api = await startDemoReaderApi(0);
  t.after(api.close);
  const get = async (path: string) => (await fetch(api.url + path)).json();
  assert.deepEqual(schemas.SiteMeta.parse(await get("/api/site/meta")).filings, { icp: null, publicSecurity: null, newsLicense: null });
  const timeline = schemas.ReportGroupedTimelineResponse.parse(await get("/api/site/timeline?category=policy_regulation"));
  assert.ok(timeline.cards.length > 0 && timeline.cards.every((card) => card.item.category === "policy_regulation"));
  // The demo pick that continues a story carries its place on the story's line.
  const picks = schemas.ReportGroupedTimelineResponse.parse(await get("/api/site/timeline"));
  const progress = picks.cards.find((card) => card.storyProgress)?.storyProgress;
  assert.equal(progress?.story.publicId, "demo-story-guidance");
  assert.equal(progress?.position, 3);
  assert.ok(progress?.previous);
  // The demo story: three developments, background, key changes and dated milestones, all contract-valid.
  const story = (await get("/api/site/stories/demo-story-guidance")) as StoryDetail;
  assert.equal(story.developments.length, 3);
  assert.ok(story.title.startsWith("示例："));
  assert.ok(story.digest!.length <= 200);
  for (const entry of story.background!) schemas.StoryBackground.parse(entry);
  const detail = schemas.StoryDigestFields.parse({ keyChanges: story.keyChanges, next: story.next });
  assert.equal(detail.keyChanges?.length, 3);
  assert.equal(detail.next?.length, 2);
  for (const d of story.developments)
    assert.equal(d.reportCount, story.timeline.filter((r) => r.factId === d.factId).length, "each development lists its reports");
  assert.ok(((await get("/api/site/hot")) as HotResponse).entries.some((entry) => entry.story.publicId === "demo-story-guidance"));
  assert.equal((await fetch(`${api.url}/api/site/stories/not-in-demo`)).status, 404);
  schemas.PoolResponse.parse(await get("/api/site/pool"));
  schemas.SiteStats.parse(await get("/api/site/stats"));
  assert.equal((await fetch(`${api.url}/api/site/unknown`)).status, 404);
  assert.equal((await fetch(`${api.url}/api/site/meta`, { method: "POST" })).status, 405);
});

// The rewritten home page, 全部动态 and article page read /api/v3 (apps/web/reader): the demo answers them from the
// same demo items, under the filters those pages send, and refuses what the real API refuses.
test("demo API answers the rewritten reader's v3 reads from the same demo items", async (t) => {
  const api = await startDemoReaderApi(0);
  t.after(api.close);
  const get = async (path: string) => (await fetch(api.url + path)).json();
  const ids = (list: { cards: Array<{ item: { id: string } }> }) => list.cards.map((card) => card.item.id);
  const site = schemas.ReportGroupedTimelineResponse.parse(await get("/api/site/timeline"));

  // 首页: the picks only, each the site list's card under its v3 names.
  const picks = V3Timeline.parse(await get("/api/v3/timeline"));
  assert.deepEqual(
    ids(picks),
    site.cards.filter((card) => card.item.selected).map((card) => card.item.id),
  );
  assert.ok(picks.cards.length > 0 && picks.cards.every((card) => card.item.featured));
  assert.equal(picks.cards.find((card) => card.story_progress)?.story_progress?.story.id, "demo-story-guidance");
  assert.equal(picks.cards.find((card) => card.fact_group)?.fact_group?.additional_source_count, 2);
  assert.equal(
    Object.values(picks.day_counts).reduce((sum, count) => sum + count, 0),
    picks.cards.length,
  );
  const policy = V3Timeline.parse(await get("/api/v3/timeline?category=policy_regulation"));
  assert.ok(policy.cards.length > 0 && policy.cards.every((card) => card.item.category?.code === "policy_regulation"));
  assert.deepEqual(ids(V3Timeline.parse(await get(`/api/v3/timeline?tag=${encodeURIComponent("稀土")}`))), ["demo-export"]);

  // 全部动态: every demo report; each filter the page sends narrows the list.
  const all = V3Feed.parse(await get("/api/v3/feed"));
  assert.deepEqual(
    ids(all),
    site.cards.map((card) => card.item.id),
  );
  assert.equal(all.total, all.cards.length);
  const feed = async (query: string) => V3Feed.parse(await get(`/api/v3/feed?${query}`));
  const copperPicks = await feed(`featured=true&mineral=${encodeURIComponent("铜")}`);
  assert.ok(copperPicks.cards.length > 0 && copperPicks.cards.every((card) => card.item.featured && card.item.tags.includes("铜")));
  assert.ok(copperPicks.cards.length < all.cards.length);
  const source = all.facets!.sources[1]!;
  assert.deepEqual(
    (await feed(`source=${source.id}`)).cards.map((card) => card.item.publisher_name),
    [source.name],
  );
  assert.deepEqual(ids(await feed(`q=${encodeURIComponent("锂")}`)), ["demo-royalty", "demo-brine"]);
  assert.equal((await feed("on=2026-10-04")).total, all.total);
  // An honest empty list, never the unfiltered items: a day, a search and a place the demo has nothing for.
  for (const query of ["from=2026-12-01", `q=${encodeURIComponent("没有这个词")}`, "jurisdiction=ZZ"]) {
    const empty = await feed(query);
    assert.deepEqual([empty.cards.length, empty.total, empty.page_count], [0, 0, 0], query);
  }
  // The home page's country block: the place's own items, five at most, without facets.
  const local = await feed("jurisdiction=AR&lean=true");
  assert.equal(local.cards.length, 5);
  assert.equal(local.facets, null);
  assert.ok(local.cards.every((card) => card.item.id.startsWith("demo-AR-")));

  // What the real API refuses is refused, in its problem shape.
  for (const path of [
    "/api/v3/feed?on=2026-10-04&from=2026-10-01",
    "/api/v3/feed?page=0",
    "/api/v3/timeline?cursor=x",
    "/api/v3/timeline?q=x",
    "/api/v3/news-map?window=1y",
  ]) {
    const response = await fetch(api.url + path);
    assert.equal(response.status, 400, path);
    V3Problem.parse(await response.json());
  }

  // The map's window ends at the demo's fixed time, so a circle's list (from the window's first day) holds the place's items.
  const map = V3NewsMap.parse(await get("/api/v3/news-map?window=7d"));
  assert.ok(map.countries.some((country) => country.code === "AR" && country.count > 0));
  assert.ok((await feed(`jurisdiction=AR&from=${map.from.slice(0, 10)}`)).total > 0);

  // Every listed card opens: the article page's v3 detail exists for each, the country block's items included.
  for (const id of [...ids(all), ...ids(local)]) assert.equal(V3ItemDetail.parse(await get(`/api/v3/items/${id}`)).id, id);
  assert.equal((await fetch(`${api.url}/api/v3/items/not-in-demo`)).status, 404);
});
