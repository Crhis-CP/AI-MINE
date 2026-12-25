// TASK-0905: the reader's list pages as /api/v3 reads. Each equals the old /api/site read under the same filters, under
// v3 names; the list groups of an opened card keep the list's filters, and without any they read as the reading page.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { closeDb, sql } from "@amp/backend/db";
import { loadDevelopments, loadGroupReports } from "@amp/backend/publication/groups";
import { loadPool } from "@amp/backend/publication/pool";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { loadNewsMap } from "@amp/backend/site/stats";
import { v3FactReports } from "@amp/backend/publication/v3-group-lists";
import { v3Feed, v3ListCard, v3NewsMap, v3StoryDevelopments, v3Timeline } from "@amp/backend/publication/v3-lists";
import { V3ReadError } from "@amp/backend/publication/v3-error";
import { InvalidCursorError } from "@amp/backend/lib/cursor";
import { V3Feed, V3GroupReports, V3NewsMap, V3StoryDevelopments, V3Timeline } from "@amp/contracts/http/v3";
import type { ReportGroupedTimelineCard } from "@amp/contracts/site";
import { grantDateFixture } from "./source-date-fixture.ts";
import { buildApp } from "./site-app.ts";

after(closeDb);
const now = new Date();

/** Three public reports of one event from three outlets, two facts; the first is featured. */
async function fixture() {
  const key = `v3-feed-${tag()}`,
    ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const source = `${key}-s${n}`;
    await sql`INSERT INTO sources(id,name,kind,config,participation_mode) VALUES(${source},${source},'rss','{}','editorial')`;
    await grantDateFixture(source, ["https://example.invalid/article"]);
    const id = `${key}-${n}`,
      at = new Date(now.getTime() - (n + 1) * 60000),
      url = `https://example.invalid/${id}`,
      title = `合成列表矿业报道 第${n + 1}篇`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw)
      VALUES(${id},${source},${id},${url},${title},${at},${at},'zh','合成正文','{}')`;
    await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,selection_candidate,visible_after,tags,representative_priority,category)
      VALUES(${id},${title},'合成公开导读',${source},'news',${url},${at},${at},${at},'public',true,${n === 0},${n === 0},${n === 0 ? at : null},${[key, "铜"]},${n === 0 ? 0 : 3},'operations_output')`;
    ids.push(id);
  }
  const storyId = randomUUID();
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${storyId},'合成列表事件') RETURNING id`;
  const factIds = [`${key}-f0`, `${key}-f1`],
    facts: number[] = [];
  for (const [n, factId] of factIds.entries()) {
    const [fact] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${factId},${story!.id},${`列表进展 ${n + 1}`}) RETURNING id`;
    facts.push(fact!.id);
  }
  for (const [n, id] of ids.entries()) {
    const fact = facts[n === 2 ? 1 : 0]!;
    await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact} WHERE article_id=${id}`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact},${id},true)`;
  }
  return { key, ids, storyId, factIds };
}
const f = await fixture();
const FILTERS = { channel: "all" as const, category: null, tag: f.key, topic: null, topicTags: null };
// The second report carries a person's revision of its current material: its list item says so (DEC-38).
await sql`INSERT INTO publication.manual_copies(article_id,material_revision,body_html,label,state) SELECT ${f.ids[1]!},revision,'<p>人工修订正文</p>','人工修订','active' FROM articles WHERE id=${f.ids[1]!}`;
const label = (id: string) => (id === f.ids[1] ? ("ai_assisted_human_edited" as const) : ("ai_generated" as const));
const mapped = (cards: unknown[] | undefined) => (cards ?? []).map((card) => v3ListCard(card as ReportGroupedTimelineCard, label));

test("全部动态 equals the site pool under the same filters, page and search, renamed", async () => {
  const site = await loadPool({ ...FILTERS, readingGroups: "reports-v1", q: null, tab: "time", page: 1, now });
  const v3 = V3Feed.parse(await v3Feed({ tag: f.key, tab: "time", page: 1 }, now));
  assert.ok(v3.cards.length > 0);
  assert.deepEqual(v3.cards, mapped(site.cards));
  assert.deepEqual(
    { page: v3.page, page_count: v3.page_count, total: v3.total, today_count: v3.today_count, report_total: v3.report_total, facets: v3.facets },
    {
      page: site.page,
      page_count: site.pageCount,
      total: site.total,
      today_count: site.todayCount,
      report_total: site.reportTotal ?? null,
      facets: site.facets ?? null,
    },
  );
  const card = v3.cards.find((c) => c.item.id === f.ids[0])!;
  assert.equal(card.item.publisher_name, `${f.key}-s0`);
  assert.deepEqual(card.item.minerals, [{ code: "铜", label: "铜" }]);
  assert.equal(card.item.category?.code, "operations_output");
  assert.ok(card.item.category?.label);
  assert.equal(card.item.featured, true);
  assert.equal(card.item.ai_label, "ai_generated");
  const edited = v3.cards.find((c) => c.item.id === f.ids[1]);
  if (edited) assert.equal(edited.item.ai_label, "ai_assisted_human_edited");
  assert.ok(
    v3.cards.every((c) => c.item.ai_label),
    "every list item carries its AI label",
  );

  const featured = V3Feed.parse(await v3Feed({ tag: f.key, tab: "time", page: 1, featured: "true" }, now));
  const siteFeatured = await loadPool({ ...FILTERS, selected: true, readingGroups: "reports-v1", q: null, tab: "time", page: 1, now });
  assert.deepEqual(featured.cards, mapped(siteFeatured.cards));
  assert.ok(featured.cards.every((c) => c.item.featured));

  const lean = V3Feed.parse(await v3Feed({ jurisdiction: "CL", tab: "time", page: 1, lean: "true" }, now));
  assert.equal(lean.facets, null, "lean pages carry no source facets, as the site's");
  await assert.rejects(v3Feed({ topic: `${f.key}-missing`, tab: "time", page: 1 }, now), (e: unknown) => e instanceof V3ReadError && e.status === 400);
  await assert.rejects(v3Feed({ jurisdiction: "ZZ-NOWHERE", tab: "time", page: 1 }, now), (e: unknown) => e instanceof V3ReadError && e.status === 400);
});

test("精选时间线 equals the site timeline; featured_started answers only for an empty unfiltered first page", async () => {
  const site = await loadTimeline({ ...FILTERS, readingGroups: "reports-v1", cursor: null, limit: 20 });
  const v3 = V3Timeline.parse(await v3Timeline({ tag: f.key, limit: 20 }, now));
  assert.deepEqual(v3.cards, mapped(site.cards));
  assert.deepEqual(v3.day_counts, site.dayCounts);
  assert.equal(v3.refresh_at, site.refreshAt);
  assert.equal(v3.featured_started, null, "filtered: not asked");
  assert.ok(v3.cards.some((c) => c.item.id === f.ids[0]));
  assert.ok(v3.cards.every((c) => c.item.featured));
  const unfiltered = V3Timeline.parse(await v3Timeline({ limit: 20 }, now));
  assert.equal(unfiltered.featured_started, unfiltered.cards.length ? null : true);
  assert.equal(JSON.stringify(v3).match(/"(?:heat|trend)"/), null, "no heat in a public answer (AC-OUT-22)");
});

test("an event's developments equal the site read and page with a cursor bound to the event", async () => {
  const site = await loadDevelopments({ storyPublicId: f.storyId, ...FILTERS, tag: null, cursor: null, take: 10, revision: null, scope: "all" }, now);
  assert.equal(site.kind, "ok");
  if (site.kind !== "ok") return;
  const all = V3StoryDevelopments.parse(await v3StoryDevelopments(f.storyId, { limit: 10, scope: "all" }, now));
  assert.deepEqual(
    all.developments.map((d) => [d.fact_id, d.representative.id, d.report_count]),
    site.body.developments.map((d) => [d.factId, d.representative.id, d.reportCount]),
  );
  assert.equal(all.developments.length, 2);
  const first = V3StoryDevelopments.parse(await v3StoryDevelopments(f.storyId, { limit: 1, scope: "all" }, now));
  assert.ok(first.next_cursor);
  const second = V3StoryDevelopments.parse(await v3StoryDevelopments(f.storyId, { limit: 1, scope: "all", cursor: first.next_cursor! }, now));
  assert.deepEqual([...first.developments, ...second.developments], all.developments);
  await assert.rejects(v3StoryDevelopments(randomUUID(), { limit: 1, scope: "all", cursor: first.next_cursor! }, now), InvalidCursorError);
  assert.equal(await v3StoryDevelopments(randomUUID(), { limit: 1 }, now), null);
});

test("an opened group keeps the list's filters; without any it reads as the reading page", async () => {
  const none = V3GroupReports.parse(await v3FactReports(f.factIds[0]!, { limit: 40 }, now));
  const site = await loadGroupReports({ factPublicId: f.factIds[0]!, ...FILTERS, tag: null, cursor: null, take: 40, revision: null }, now);
  assert.equal(site.kind, "ok");
  assert.deepEqual(
    none.reports.map((r) => r.id),
    (site as { body: { reports: { id: string }[] } }).body.reports.map((r) => r.id),
  );
  const filtered = V3GroupReports.parse(await v3FactReports(f.factIds[0]!, { limit: 40, category: "operations_output" }, now));
  const siteFiltered = await loadGroupReports(
    { factPublicId: f.factIds[0]!, ...FILTERS, tag: null, category: "operations_output", cursor: null, take: 40, revision: null },
    now,
  );
  assert.deepEqual(
    filtered.reports.map((r) => r.id),
    (siteFiltered as { body: { reports: { id: string }[] } }).body.reports.map((r) => r.id),
  );
  assert.ok(filtered.reports.length > 0);
  assert.equal(await v3FactReports(f.factIds[0]!, { limit: 40, category: "policy_regulation" }, now), null, "no member under the list's filter");
});

test("the news map equals the site map, and the routes answer with v3 problems", async () => {
  const site = await loadNewsMap("30d");
  const v3 = V3NewsMap.parse(await v3NewsMap({ window: "30d" }, now));
  assert.deepEqual({ window: v3.window, from: v3.from, to: v3.to, countries: v3.countries }, site);

  const app = await buildApp();
  try {
    const get = (url: string) => app.inject({ url, method: "GET" });
    const page = await get(`/api/v3/feed?tag=${encodeURIComponent(f.key)}&page=2`);
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(JSON.parse(page.body).page, 2, "a page number is not a signed cursor");
    for (const url of [
      // A filter the group read cannot apply is refused, not silently ignored.
      "/api/v3/facts/x/reports?jurisdiction=CL",
      "/api/v3/facts/x/reports?q=copper",
      `/api/v3/stories/${f.storyId}/developments?source=s1`,
      "/api/v3/feed?from=2026-12-02&to=2026-12-01",
      "/api/v3/feed?tab=other",
      "/api/v3/timeline?limit=41",
      "/api/v3/news-map?window=2d",
    ]) {
      const response = await get(url);
      assert.equal(response.statusCode, 400, url);
      assert.equal(JSON.parse(response.body).code, "invalid_request");
    }
    const timeline = await get(`/api/v3/timeline?tag=${encodeURIComponent(f.key)}&limit=1`);
    assert.equal(timeline.statusCode, 200, timeline.body);
    const body = V3Timeline.parse(JSON.parse(timeline.body));
    assert.match(body.next_cursor ?? "cv3.", /^cv3\./, "the timeline cursor is signed like every v3 cursor");
    const developments = await get(`/api/v3/stories/${f.storyId}/developments?scope=all`);
    assert.equal(developments.statusCode, 200, developments.body);
    assert.equal((await get(`/api/v3/stories/${randomUUID()}/developments`)).statusCode, 404);
  } finally {
    await app.close();
  }
});
