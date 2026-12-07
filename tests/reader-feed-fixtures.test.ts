// TASK-0906: the answers the rewritten 全部动态's browser test serves (apps/web/tests/fixtures/reader-feed/), made by the
// real reads from seeded reports: 23 public reports over three days (two pages), one event of two developments whose
// first fact has two sources, a featured report, tags and categories, and a social post that quotes another. Each
// list address holds the site's answer (/api/site/pool, for the old page) and v3's (/api/v3/feed, for the new one);
// groups.json the lists a card opens from both exits, side.json the side reads both pages share. The hotspot board
// and the post are written in, as the reader fixtures do: a ranking and a post's permission are not seeded here.
// The test fails when the reads answer differently from the files; UPDATE_READER_FIXTURES=1 writes them again (then
// `npx biome format --write` them).
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadDevelopments, loadGroupReports } from "@amp/backend/publication/groups";
import { loadPool } from "@amp/backend/publication/pool";
import { v3FactReports, v3Feed, v3ListCard, v3StoryDevelopments } from "@amp/backend/publication/v1";
import { listPolicies } from "../modules/policy/backend/read.ts";
import { V3Feed, V3GroupReports, V3StoryDevelopments } from "@amp/contracts/http/v3";
import { XPostFeedView } from "@amp/contracts/http/public";
import type { ReportGroupedTimelineCard } from "@amp/contracts/site";

after(closeDb);
const DIR = new URL("../apps/web/tests/fixtures/reader-feed/", import.meta.url);
const STORY = "00000000-0000-4000-8000-000000000906";
const ENVELOPE = { content_version: "fixture", generated_at: "2026-12-07T00:00:00.000Z" };
/** What changes with every read and the page shows nowhere a test can hold still (the search's "更新于" is fixed here). */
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

async function seed(
  id: string,
  at: string,
  o: { source: string; category: string; tags: string[]; selected?: boolean; reason?: string; score?: number | null; english?: boolean },
) {
  const when = new Date(at);
  const title = `智利铜矿动态 ${id}`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,body_status,body_html,body_text,discovered_at,timeline_at,raw)
    VALUES(${id},${o.source},${id},${`https://news.example.org/${id}`},${title},'zh','ok','<p>正文。</p>','正文。',${when},${when},'{}')`;
  await sql`INSERT INTO publications(article_id,title,summary,reason,tags,score,category,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,first_public_at,first_publication_observed,visibility,eligible,selected,selection_candidate,visible_after,body_mode,indexable,title_en,summary_en)
    VALUES(${id},${title},'智利一座铜矿公布新进展。',${o.reason ?? null},${o.tags},${o.score ?? null},${o.category},${o.source},'news',${`https://news.example.org/${id}`},${when},${when},${when},${when},${when},true,'public',true,${o.selected ?? false},${o.selected ?? false},${o.selected ? when : null},'full',true,
      ${o.english ? "Chilean copper mine update" : null},${o.english ? "A Chilean copper mine reports progress." : null})`;
  // What publishing writes for search: the title and guide, and the text.
  const direct = `${title} 智利一座铜矿公布新进展。`.toLowerCase();
  await sql`INSERT INTO pool_search(article_id,direct,body) VALUES(${id},${direct},'正文。')`;
  await sql`UPDATE publications SET search_text=${direct} WHERE article_id=${id}`;
}

/** The site pool as the API answers it: the hotspot board joins an unfiltered list. */
const HOT_STRIP = [
  { rank: 1, title: "智利铜矿扩产引发关注", heat: 87.6, trend: "up" as const, storyPublicId: STORY, itemId: "fx-feed-01" },
  { rank: 2, title: "秘鲁矿区运输受阻", heat: 41.2, trend: "new" as const, storyPublicId: null, itemId: "fx-feed-05" },
  { rank: 3, title: "锂价回落", heat: 0, trend: "unknown" as const, storyPublicId: null, itemId: null },
];
/** /api/site/hot carrying the same ranking, as much of it as the board reads (plus what the hot page shows). */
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
/** The post the last report is, with a quote: its list view in the site pool, and the quoted text the new page reads. */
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
    { kind: "video", url: "https://video.example/fx.mp4", width: null, height: null, alt: null, poster: null },
  ],
};
const POST_ID = "fx-feed-23";

/** The addresses the browser test opens, by their list conditions. */
export const LISTS: Record<string, Record<string, string>> = {
  first: {},
  second: { page: "2" },
  category: { category: "capital_ma" },
  tag: { tag: "锂" },
  search: { q: "铜矿" },
  relevance: { q: "铜矿", tab: "relevance" },
  featured: { selected: "true" },
  empty: { category: "safety_environment" },
};

test("the 全部动态 fixtures are what the site and v3 reads answer for the seeded reports", async () => {
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES('fx-feed-a','矿业周刊','rss','editorial',true),('fx-feed-b','Mining Daily（RSS）','rss','editorial',true)`;
  for (let n = 1; n <= 23; n++) {
    const id = `fx-feed-${String(n).padStart(2, "0")}`;
    // Three Beijing days, newest first by number: 01–08 on Dec 6, 09–16 on Dec 5, 17–23 on Dec 4.
    const day = n <= 8 ? 6 : n <= 16 ? 5 : 4;
    const at = new Date(Date.UTC(2026, 11, day, 10, 0) - n * 600_000).toISOString();
    await seed(id, at, {
      source: n % 3 === 0 ? "fx-feed-b" : "fx-feed-a",
      category: CATEGORIES[n % CATEGORIES.length]!,
      tags: n % 4 === 0 ? ["锂", "电池金属"] : ["铜"],
      selected: n === 1 || n === 9,
      reason: n === 1 ? "全球前十铜矿扩产，影响明年供应。" : undefined,
      score: n % 5 === 0 ? null : 60 + n,
      english: n === 2,
    });
  }
  // One event of two developments: report 01 and a second source of it (fact A), and report 04 (fact B).
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${STORY},'智利铜矿扩产') RETURNING id`;
  const [factA] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-feed-fact-a',${story!.id},'宣布扩产') RETURNING id`;
  const [factB] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-feed-fact-b',${story!.id},'扩产进展') RETURNING id`;
  for (const [id, fact] of [
    ["fx-feed-01", factA!],
    ["fx-feed-03", factA!],
    ["fx-feed-04", factB!],
  ] as const) {
    await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact.id} WHERE article_id=${id}`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact.id},${id},true)`;
  }

  const label = () => "ai_generated" as const;
  const answers: Record<string, { site: unknown; v3: unknown }> = {};
  for (const [name, list] of Object.entries(LISTS)) {
    const page = Number(list.page ?? 1);
    const filters = {
      channel: "all" as const,
      category: (list.category ?? null) as never,
      tag: list.tag ?? null,
      topic: null,
      topicTags: null,
      ...(list.selected ? { selected: true } : {}),
    };
    const site = await loadPool({
      ...filters,
      readingGroups: "reports-v1",
      q: list.q ?? null,
      tab: (list.tab ?? "time") as "time" | "relevance",
      page,
      now: NOW,
    });
    const v3 = V3Feed.parse(
      await v3Feed(
        {
          page,
          tab: (list.tab ?? "time") as "time" | "relevance",
          ...(list.category ? { category: list.category as never } : {}),
          ...(list.tag ? { tag: list.tag } : {}),
          ...(list.q ? { q: list.q } : {}),
          ...(list.selected ? { featured: "true" as const } : {}),
        },
        NOW,
      ),
    );
    // The two exits list the same reports.
    assert.deepEqual(
      v3.cards.map((card) => card.item.id),
      (site.cards ?? []).map((card) => card.item.id),
      name,
    );
    // The post and its quote, written into both answers through the mapping v3 uses.
    const cards = (site.cards ?? []) as ReportGroupedTimelineCard[];
    for (const card of cards) if (card.item.id === POST_ID) card.item.x = XPostFeedView.parse(POST);
    const v3Cards = v3.cards.map((card) => (card.item.id === POST_ID ? v3ListCard(cards.find((c) => c.item.id === POST_ID)!, label) : card));
    const unfiltered = Object.keys(list).every((key) => key === "page");
    answers[name] = {
      site: { ...site, ...(unfiltered ? { hot: HOT_STRIP } : {}), freshness: FRESHNESS, generatedAt: ENVELOPE.generated_at },
      v3: { ...v3, ...ENVELOPE, cards: v3Cards, freshness: FRESHNESS },
    };
  }
  check("lists", answers);

  // The lists a card opens, on the unfiltered page: the fact's other source and the event's developments.
  const noFilters = { channel: "all", category: null, tag: null, topic: null, topicTags: null, scope: "all" } as const;
  const sources = await loadGroupReports({ factPublicId: "fx-feed-fact-a", ...noFilters, cursor: null, take: 20, revision: null }, NOW);
  const developments = await loadDevelopments({ storyPublicId: STORY, ...noFilters, cursor: null, take: 10, revision: null }, NOW);
  assert.ok(sources.kind === "ok" && developments.kind === "ok");
  check("groups", {
    "/api/site/groups/fx-feed-fact-a/reports": sources.kind === "ok" ? sources.body : null,
    [`/api/site/stories/${STORY}/developments`]: developments.kind === "ok" ? developments.body : null,
    "/api/v3/facts/fx-feed-fact-a/reports": { ...V3GroupReports.parse(await v3FactReports("fx-feed-fact-a", { limit: 20 }, NOW)), ...ENVELOPE },
    [`/api/v3/stories/${STORY}/developments`]: {
      ...V3StoryDevelopments.parse(await v3StoryDevelopments(STORY, { limit: 10, scope: "all" }, NOW)),
      ...ENVELOPE,
    },
  });

  // What both pages read beside the list.
  const policies = await listPolicies({ q: "铜矿", page: 1, page_size: 5 });
  check("side", {
    "/api/site/hot": SITE_HOT,
    "/api/site/policies": { ...policies, generated_at: ENVELOPE.generated_at, content_version: ENVELOPE.content_version },
    [`/api/site/items/${POST_ID}`]: { id: POST_ID, x: { ...POST, quoted: { ...POST.quoted, url: "https://x.com/mineriacl/status/1" } } },
    "/api/site/jurisdictions": [
      { code: "CL", label: "智利", kind: "country", news_scope: true, policy_scope: false, news_count: 12, policy_count: 0 },
      { code: "PE", label: "秘鲁", kind: "country", news_scope: true, policy_scope: false, news_count: 3, policy_count: 0 },
    ],
  });
});
