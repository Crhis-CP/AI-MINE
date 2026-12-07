// TASK-0907: the answers the rewritten home page's browser test serves (apps/web/tests/fixtures/reader-home/), made by
// the real reads from seeded reports: 26 public reports over three days, 23 of them featured (two timeline pages), one
// event of two developments whose first fact has two sources, tags and categories, a post that quotes another, and
// Argentina and Chile named by the reports' geography (the country block and the map). Each list holds the site's answer
// (for the old page) and v3's (for the new one); "waiting" is the same reports before any was featured. The hotspot
// board and the post are written in, as the 全部动态 fixtures do.
// The test fails when the reads answer differently from the files; UPDATE_READER_FIXTURES=1 writes them again (then
// `npx biome format --write` them).
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadDevelopments, loadGroupReports } from "@amp/backend/publication/groups";
import { loadPool } from "@amp/backend/publication/pool";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { v3FactReports, v3Feed, v3ListCard, v3StoryDevelopments, v3Timeline } from "@amp/backend/publication/v1";
import { queryNewsMap } from "../packages/backend/src/site/stats.ts";
import { geographyRecipe } from "../packages/backend/src/editorial/geography.ts";
import { V3Feed, V3GroupReports, V3StoryDevelopments, V3Timeline } from "@amp/contracts/http/v3";
import { SiteStats, XPostFeedView } from "@amp/contracts/http/public";
import type { ReportGroupedTimelineCard } from "@amp/contracts/site";

after(closeDb);
const DIR = new URL("../apps/web/tests/fixtures/reader-home/", import.meta.url);
const STORY = "00000000-0000-4000-8000-000000000907";
const ENVELOPE = { content_version: "fixture", generated_at: "2026-12-07T08:00:00.000Z" };
const FRESHNESS = "2026-12-07T08:00:00.000Z";
const NOW = new Date("2026-12-07T08:00:00.000Z");

function check(name: string, value: unknown) {
  const file = new URL(`${name}.json`, DIR);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_READER_FIXTURES === "1") return writeFileSync(file, text);
  assert.deepStrictEqual(
    JSON.parse(text),
    JSON.parse(readFileSync(file, "utf8")),
    `${name}: the reads answer differently; run with UPDATE_READER_FIXTURES=1 and check the page`,
  );
}

const CATEGORIES = ["operations_output", "capital_ma", "project_development", "exploration_resource"] as const;
/** Reports the geography places: five in Argentina (the country block), two in Chile. */
const PLACES: Record<number, string> = { 2: "AR", 6: "AR", 7: "AR", 12: "AR", 20: "AR", 8: "CL", 13: "CL" };
/** Reports never featured: the country block and the map count them, the timeline does not. */
const UNFEATURED = new Set([5, 11, 17]);

async function seed(n: number) {
  const id = `fx-home-${String(n).padStart(2, "0")}`;
  // Three Beijing days, newest first by number: 01–09 on Dec 6, 10–18 on Dec 5, 19–26 on Dec 4.
  const day = n <= 9 ? 6 : n <= 18 ? 5 : 4;
  const when = new Date(Date.UTC(2026, 11, day, 10, 0) - n * 600_000);
  const selected = !UNFEATURED.has(n);
  const title = `阿根廷锂矿动态 ${id}`;
  const source = n % 3 === 0 ? "fx-home-b" : "fx-home-a";
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,body_status,body_html,body_text,discovered_at,timeline_at,raw)
    VALUES(${id},${source},${id},${`https://news.example.org/${id}`},${title},'zh','ok','<p>正文。</p>','正文。',${when},${when},'{}')`;
  await sql`INSERT INTO publications(article_id,title,summary,reason,tags,score,category,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,first_public_at,first_publication_observed,visibility,eligible,selected,selection_candidate,visible_after,body_mode,indexable,title_en,summary_en)
    VALUES(${id},${title},'一座锂矿公布新进展。',${n === 1 ? "全球前十锂矿扩产，影响明年供应。" : null},${n % 4 === 0 ? ["锂", "电池金属"] : ["铜"]},${n % 5 === 0 ? null : 60 + n},${CATEGORIES[n % CATEGORIES.length]!},${source},'news',${`https://news.example.org/${id}`},${when},${when},${when},${when},${when},true,'public',true,${selected},${selected},${selected ? when : null},'full',true,
      ${n === 2 ? "Argentine lithium mine update" : null},${n === 2 ? "An Argentine lithium mine reports progress." : null})`;
  const place = PLACES[n];
  if (place)
    await sql`INSERT INTO publication.news_geography(article_id,article_revision,analysis_id,recipe,state,jurisdictions)
      VALUES(${id},1,NULL,${geographyRecipe()},'identified',ARRAY[${place}]::text[])`;
}

const HOT_STRIP = [
  { rank: 1, title: "阿根廷锂矿扩产引发关注", heat: 87.6, trend: "up" as const, storyPublicId: STORY, itemId: "fx-home-01" },
  { rank: 2, title: "智利矿区运输受阻", heat: 41.2, trend: "new" as const, storyPublicId: null, itemId: "fx-home-08" },
  { rank: 3, title: "锂价回落", heat: 0, trend: "unknown" as const, storyPublicId: null, itemId: null },
];
const SITE_HOT = {
  computedAt: "2026-12-07T07:00:00.000Z",
  ruleVersion: "fixture",
  windowHours: 72,
  entries: HOT_STRIP.map((e) => ({
    rank: e.rank,
    story: { publicId: e.storyPublicId, title: e.title },
    heat: e.heat,
    trend: e.trend,
    representative: e.itemId ? { id: e.itemId, url: `https://news.example.org/${e.itemId}`, sourceName: "矿业周刊" } : null,
  })),
};
const POST = {
  authorName: "Codelco",
  handle: "codelco",
  avatarUrl: "/media/fx-avatar.jpg",
  avatarSrcSet: "/media/fx-avatar.jpg 1x",
  quoted: { authorName: "Ministerio de Minería", handle: "mineriacl", text: "La producción subirá.", translation: "产量将上升。" },
  media: [
    {
      kind: "image",
      url: "/media/fx-a.jpg",
      fullUrl: "/media/fx-a-full.jpg",
      width: 800,
      height: 600,
      alt: "矿区",
      poster: null,
      srcSet: "/media/fx-a.jpg 800w",
    },
  ],
};
/** The post: on the first timeline page, so the server reads its quote; another on the second, read by the browser. */
const POSTS = ["fx-home-10", "fx-home-25"];

const label = () => "ai_generated" as const;
/** The posts written into both answers through the mapping v3 uses. */
function withPosts(site: { cards?: unknown[] }, v3: { cards: Array<{ item: { id: string } }> }) {
  const cards = (site.cards ?? []) as ReportGroupedTimelineCard[];
  for (const card of cards) if (POSTS.includes(card.item.id)) card.item.x = XPostFeedView.parse(POST);
  return v3.cards.map((card) => (POSTS.includes(card.item.id) ? v3ListCard(cards.find((c) => c.item.id === card.item.id)!, label) : card));
}

const noFilters = { channel: "all" as const, category: null, tag: null, topic: null, topicTags: null };

test("the home page fixtures are what the site and v3 reads answer for the seeded reports", async () => {
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES('fx-home-a','矿业周刊','rss','editorial',true),('fx-home-b','Mining Daily（RSS）','rss','editorial',true)`;
  for (let n = 1; n <= 26; n++) await seed(n);
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${STORY},'阿根廷锂矿扩产') RETURNING id`;
  const [factA] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-home-fact-a',${story!.id},'宣布扩产') RETURNING id`;
  const [factB] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-home-fact-b',${story!.id},'扩产进展') RETURNING id`;
  for (const [id, fact] of [
    ["fx-home-01", factA!],
    ["fx-home-03", factA!],
    ["fx-home-04", factB!],
  ] as const) {
    await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact.id} WHERE article_id=${id}`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact.id},${id},true)`;
  }

  // The timeline: its first page (with the board), the page after it by the cursor, a category, and an empty category.
  const timelines: Record<string, { site: unknown; v3: unknown }> = {};
  const read = async (name: string, filters: { category?: string; cursor?: string }) => {
    const site = await loadTimeline({
      ...noFilters,
      category: (filters.category ?? null) as never,
      readingGroups: "reports-v1",
      cursor: filters.cursor ?? null,
      limit: 20,
      now: NOW,
    });
    const v3 = V3Timeline.parse(
      await v3Timeline(
        { limit: 20, ...(filters.category ? { category: filters.category as never } : {}), ...(filters.cursor ? { cursor: filters.cursor } : {}) },
        NOW,
      ),
    );
    assert.deepEqual(
      v3.cards.map((card) => card.item.id),
      site.cards.map((card) => card.item.id),
      name,
    );
    const { total: _total, ...page } = site;
    const unfiltered = !filters.category && !filters.cursor;
    timelines[name] = {
      site: { ...page, hot: unfiltered ? HOT_STRIP : null, generatedAt: ENVELOPE.generated_at },
      v3: { ...v3, ...ENVELOPE, cards: withPosts(site, v3) },
    };
    return site;
  };
  const first = await read("first", {});
  assert.ok(first.nextCursor, "two pages");
  await read("second", { cursor: first.nextCursor! });
  await read("category", { category: "capital_ma" });
  await read("empty", { category: "safety_environment" });
  check("timeline", timelines);

  // The country block: Argentina's newest five (the lean read), and the map over each window.
  const lean = await loadPool({ ...noFilters, jurisdiction: "AR", readingGroups: "reports-v1", q: null, tab: "time", page: 1, lean: true, now: NOW });
  const leanV3 = V3Feed.parse(await v3Feed({ jurisdiction: "AR", lean: "true", tab: "time", page: 1 }, NOW));
  assert.equal(leanV3.cards.length, 5);
  const maps: Record<string, unknown> = {};
  for (const window of ["1d", "7d", "30d"] as const) {
    const map = await queryNewsMap(window, NOW);
    maps[`/api/site/news-map?window=${window}`] = map;
    maps[`/api/v3/news-map?window=${window}`] = { ...ENVELOPE, window: map.window, from: map.from, to: map.to, countries: map.countries };
  }
  assert.ok((maps["/api/site/news-map?window=7d"] as { countries: Array<{ code: string }> }).countries.some((c) => c.code === "AR"));

  // The lists a card opens: the fact's other source and the event's developments, featured ones as the timeline reads them.
  const groupFrom = "2026-09-07";
  const featured = { ...noFilters, scope: "selected" as const, from: groupFrom };
  const sources = await loadGroupReports({ factPublicId: "fx-home-fact-a", ...featured, cursor: null, take: 20, revision: null }, NOW);
  const developments = await loadDevelopments({ storyPublicId: STORY, ...featured, cursor: null, take: 10, revision: null }, NOW);
  assert.ok(sources.kind === "ok" && developments.kind === "ok");
  check("side", {
    "/api/site/hot": SITE_HOT,
    "/api/site/jurisdictions": [
      { code: "AR", label: "阿根廷", kind: "country", news_scope: true, policy_scope: false, news_count: 5, policy_count: 0 },
      { code: "CL", label: "智利", kind: "country", news_scope: true, policy_scope: false, news_count: 2, policy_count: 0 },
    ],
    ...Object.fromEntries(
      POSTS.map((id) => [`/api/site/items/${id}`, { id, x: { ...POST, quoted: { ...POST.quoted, url: "https://x.com/mineriacl/status/1" } } }]),
    ),
    "/api/site/pool?jurisdiction=AR": { ...lean, freshness: FRESHNESS },
    "/api/v3/feed?jurisdiction=AR": { ...leanV3, ...ENVELOPE, freshness: FRESHNESS },
    ...maps,
    "/api/site/groups/fx-home-fact-a/reports": sources.kind === "ok" ? sources.body : null,
    [`/api/site/stories/${STORY}/developments`]: developments.kind === "ok" ? developments.body : null,
    "/api/v3/facts/fx-home-fact-a/reports": { ...V3GroupReports.parse(await v3FactReports("fx-home-fact-a", { limit: 20 }, NOW)), ...ENVELOPE },
    [`/api/v3/stories/${STORY}/developments`]: {
      ...V3StoryDevelopments.parse(await v3StoryDevelopments(STORY, { limit: 10, scope: "selected" }, NOW)),
      ...ENVELOPE,
    },
  });

  // Before the first pick: the same reports, none featured. The home page shows the newest of 全部动态 instead.
  await sql`UPDATE publications SET selected=false, selection_candidate=false, visible_after=NULL WHERE article_id LIKE 'fx-home-%'`;
  const empty = await loadTimeline({ ...noFilters, readingGroups: "reports-v1", cursor: null, limit: 20, now: NOW });
  const emptyV3 = V3Timeline.parse(await v3Timeline({ limit: 20 }, NOW));
  assert.deepEqual([empty.cards.length, emptyV3.cards.length], [0, 0]);
  const pool = await loadPool({ ...noFilters, readingGroups: "reports-v1", q: null, tab: "time", page: 1, now: NOW });
  const poolV3 = V3Feed.parse(await v3Feed({ tab: "time", page: 1 }, NOW));
  const { total: _total, ...emptyPage } = empty;
  check("waiting", {
    "/api/site/timeline": { ...emptyPage, hot: HOT_STRIP, generatedAt: ENVELOPE.generated_at },
    // What the old page asks when its list is empty; the v3 timeline answers it itself.
    "/api/site/stats": SiteStats.parse({
      sources: 2,
      sourceKinds: { rss: 2 },
      heatOnlySources: 0,
      items: 26,
      selected: 0,
      dailies: 0,
      day: { collected: 0, selected: 0 },
    }),
    "/api/v3/timeline": { ...emptyV3, ...ENVELOPE, featured_started: false },
    "/api/site/pool": { ...pool, freshness: FRESHNESS, generatedAt: ENVELOPE.generated_at },
    "/api/v3/feed": { ...poolV3, ...ENVELOPE, cards: withPosts(pool, poolV3), freshness: FRESHNESS },
  });
});
