// The local demo API serves contract-valid synthetic data, answers only reads, and shows no filing numbers.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { schemas } from "@amp/contracts/http/public";
import { V3Feed, V3ItemDetail, V3Milestones, V3NewsMap, V3Problem, V3Timeline } from "@amp/contracts/http/v3";
import type { HotResponse, StoryDetail } from "@amp/contracts/site";
import { V3LawBrief, V3LawChanges, V3LawDates, V3LawDocuments, V3LawProgress, V3LawRuleSet, V3LawRuleSets } from "@amp/contracts/http/laws";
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

  // 接下来的日子: the day the demo's event names; the step it dates by a month alone names none.
  const coming = V3Milestones.parse(await get("/api/v3/milestones?days=75&limit=40"));
  assert.deepEqual(
    coming.items.map((item) => [item.event.id, item.day.start]),
    [["demo-story-guidance", "2026-10-20"]],
  );
  assert.deepEqual(V3Milestones.parse(await get("/api/v3/milestones?days=10")).items, []);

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

// 法律法规各页（TASK-1070）：演示接口用真实底账，每一种回答都合契约，列出来的每一份都打得开。
test("demo API answers the law reads from the register and the demo policies", async (t) => {
  const api = await startDemoReaderApi(0);
  t.after(api.close);
  const get = async (path: string) => (await fetch(`${api.url}/api/v3/policies/${path}`)).json();
  const changes = V3LawChanges.parse(await get("changes"));
  assert.ok(changes.lead && changes.recent.length > 0 && changes.earlier.length > 0);
  assert.ok(V3LawDates.parse(await get("dates")).total > 0);
  const sets = V3LawRuleSets.parse(await get("rule-sets"));
  for (const set of sets.items) assert.equal(V3LawRuleSet.parse(await get(`rule-sets/${set.id}`)).set.id, set.id);
  const rigi = V3LawRuleSet.parse(await get("rule-sets/ar-rigi?on=2025-01-01"));
  assert.equal(rigi.on, "2025-01-01");
  const documents = V3LawDocuments.parse(await get("documents?page_size=100"));
  assert.ok(documents.items.length > 0 && documents.items.some((row) => row.basis === "automatic"));
  for (const row of documents.items.slice(0, 20)) assert.equal(V3LawBrief.parse(await get(`${row.id}/brief`)).id, row.id);
  const progress = V3LawProgress.parse(await get("progress?ids=ar-rigi,ar-decreto-1366-2026,none"));
  assert.deepEqual([progress.items.map((item) => item.kind), progress.unavailable_ids], [["rule_set", "document"], ["none"]]);
  for (const path of ["changes?days=1", "documents?status=unheard"]) assert.equal((await fetch(`${api.url}/api/v3/policies/${path}`)).status, 400, path);
  for (const path of ["rule-sets/none", "none/brief"]) assert.equal((await fetch(`${api.url}/api/v3/policies/${path}`)).status, 404, path);
});

// 新版页面要读的固定地址，演示接口都得答得上来：少一个，演示页上那一块就写着“没读到”，截图脚本（e2e/demo-shots.ts）也等不到页面读完。
test("demo API has every fixed address the reader reads", async (t) => {
  const api = await startDemoReaderApi(0);
  t.after(api.close);
  const reader = new URL("../apps/web/reader/", import.meta.url).pathname;
  const asked = new Set(
    globSync("**/*.{ts,tsx}", { cwd: reader }).flatMap((file) =>
      [...readFileSync(reader + file, "utf8").matchAll(/["`](\/api\/(?:v3|site)\/[\w/-]+)(?:["`?]|\$\{search)/g)].map((match) => match[1]!),
    ),
  );
  assert.ok(asked.has("/api/v3/timeline") && asked.has("/api/v3/milestones"));
  const missing: string[] = [];
  // The laws' reports ask for a kind; what the pages send (a visit, a message) is no read.
  const sent = ["/api/site/visit", "/api/site/feedback"];
  for (const path of asked)
    if (!sent.includes(path) && (await fetch(`${api.url}${path}${path.endsWith("/reports") ? "?kind=weekly" : ""}`)).status === 404) missing.push(path);
  assert.deepEqual(missing.sort(), [
    "/api/site/items/availability", // asked only once the content version has moved, and the demo's never does
    "/api/v3/brief", // the preview on /agent, said in .claude/skills/verify/SKILL.md
  ]);
});
