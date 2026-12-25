// TASK-0907, TASK-1043: the answers the rewritten home page's browser test serves (apps/web/tests/fixtures/reader-home/),
// made by the real public v3 reads from seeded reports: 26 public reports over three days, 23 of them featured (two
// timeline pages); an event picked on two days, whose last step has two sources and whose digest names days ahead, and
// a second event with a deadline; a post that quotes another; Argentina and Chile named by the reports' geography (the
// reader's own country and the map). "waiting" is the same reports before any was featured. The hot ranking and the
// post are written in, as the 全部动态 fixtures do; the page test moves the days to its own.
// The test fails when the reads answer differently from the files; UPDATE_READER_FIXTURES=1 writes them again (then
// `npx biome format --write` them).
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import type { z } from "zod";
import { closeDb, sql } from "@amp/backend/db";
import { v3Feed, v3Timeline } from "@amp/backend/publication/v3-lists";
import { v3Milestones, v3Stories } from "@amp/backend/publication/v3-stories";
import { queryNewsMap } from "../packages/backend/src/site/stats.ts";
import { geographyRecipe } from "../packages/backend/src/editorial/geography.ts";
import { V3Feed, V3Milestones, V3Stories, V3Timeline } from "@amp/contracts/http/v3";

after(closeDb);
const DIR = new URL("../apps/web/tests/fixtures/reader-home/", import.meta.url);
const STORY = "00000000-0000-4000-8000-000000000907",
  OTHER = "00000000-0000-4000-8000-000000001043";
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
/** Reports the geography places: five in Argentina, two in Chile. */
const PLACES: Record<number, string> = { 2: "AR", 6: "AR", 7: "AR", 12: "AR", 20: "AR", 8: "CL", 13: "CL" };
/** Reports never featured: the reader's own country and the map count them, the timeline does not. */
const UNFEATURED = new Set([5, 11, 17]);
/** Why a report was picked: the best of each event, one of which leads the page and the other opens in its row. */
const REASONS: Record<number, string> = { 9: "全球前十锂矿扩产，影响明年供应。", 14: "铜精矿外运的主要通道，停多久影响到港。" };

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
    VALUES(${id},${title},'一座锂矿公布新进展。',${REASONS[n] ?? null},${n % 4 === 0 ? ["锂", "电池金属"] : ["铜"]},${n % 5 === 0 ? null : 60 + n},${CATEGORIES[n % CATEGORIES.length]!},${source},'news',${`https://news.example.org/${id}`},${when},${when},${when},${when},${when},true,'public',true,${selected},${selected},${selected ? when : null},'full',true,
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
/** A post that quotes another, as a list gives it, and its text as the site's reading answer does. */
const POST = {
  author_name: "Codelco",
  handle: "codelco",
  avatar_url: "/media/fx-avatar.jpg",
  avatar_srcset: "/media/fx-avatar.jpg 1x",
  media: [
    {
      kind: "image" as const,
      url: "/media/fx-a.jpg",
      full_url: "/media/fx-a-full.jpg",
      width: 800,
      height: 600,
      alt: "矿区",
      poster: null,
      srcset: "/media/fx-a.jpg 800w",
    },
  ],
  quoted: { author_name: "Ministerio de Minería", handle: "mineriacl" },
};
const QUOTED = { text: "La producción subirá.", translation: "产量将上升。" };
/** One on the first timeline page, so the server reads its quote; another on the second, read by the browser. */
const POSTS = ["fx-home-10", "fx-home-25"];
const withPosts = <T extends { item: { id: string } }>(cards: T[]): T[] =>
  cards.map((card) => (POSTS.includes(card.item.id) ? { ...card, item: { ...card.item, social_post: POST } } : card));

/** An event of the seeded reports: its steps by the reports that tell them, and the days its digest names. */
async function event(
  publicId: string,
  title: string,
  steps: Array<[id: string, title: string, reports: number[]]>,
  digest: { latest: string; next: Array<{ what: string; when: string }> },
) {
  const reports = steps.flatMap(([, , own]) => own);
  const [span] = await sql<{ first: Date; last: Date }[]>`SELECT min(timeline_at) AS first, max(timeline_at) AS last FROM publications
    WHERE article_id = ANY(${reports.map((n) => `fx-home-${String(n).padStart(2, "0")}`)})`;
  const [story] = await sql<
    { id: number }[]
  >`INSERT INTO stories(public_id,title,summary,origin,version,first_report_at,latest_at,digest,latest,digest_detail,digest_updated_at,updated_at)
    VALUES(${publicId},${title},'一件事的说明。','model',2,${span!.first},${span!.last},'一件事的综述。',${digest.latest},${sql.json({ keyChanges: [], next: digest.next })},${NOW},${span!.last}) RETURNING id`;
  for (const [step, name, own] of steps) {
    const [fact] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${`fx-home-${step}`},${story!.id},${name}) RETURNING id`;
    for (const n of own) {
      const id = `fx-home-${String(n).padStart(2, "0")}`;
      await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact!.id} WHERE article_id=${id}`;
      await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact!.id},${id},true)`;
    }
  }
}

test("the home page fixtures are what the v3 reads answer for the seeded reports", async () => {
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES('fx-home-a','矿业周刊','rss','editorial',true),('fx-home-b','Mining Daily（RSS）','rss','editorial',true)`;
  for (let n = 1; n <= 26; n++) await seed(n);
  await event(
    STORY,
    "阿根廷锂矿扩产",
    [
      ["approved", "环评获批", [12]],
      ["announced", "宣布扩产", [9]],
      ["funded", "融资到位", [4]],
      ["started", "开工", [1, 3]],
    ],
    {
      latest: "开工",
      next: [
        { what: "环评听证会", when: "12月20日" },
        { what: "投产", when: "2027年第一季度" },
      ],
    },
  );
  await event(
    OTHER,
    "智利矿区运输受阻",
    [
      ["blocked", "运输受阻", [14]],
      ["talks", "开始谈判", [13]],
    ],
    { latest: "开始谈判", next: [{ what: "谈判截止", when: "12月31日前" }] },
  );

  // The timeline: its first page, the page after it by the cursor, a category, and an empty category.
  const timelines: Record<string, z.infer<typeof V3Timeline>> = {};
  const read = async (name: string, query: { category?: "capital_ma" | "safety_environment"; cursor?: string }) => {
    const answer = V3Timeline.parse(await v3Timeline({ limit: 20, ...query }, NOW));
    timelines[name] = { ...answer, ...ENVELOPE, cards: withPosts(answer.cards) };
    return answer;
  };
  const first = await read("first", {});
  assert.ok(first.next_cursor, "two pages");
  await read("second", { cursor: first.next_cursor! });
  await read("category", { category: "capital_ma" });
  await read("empty", { category: "safety_environment" });
  check("timeline", timelines);

  // The events of the list, the days ahead; the reader's own country (the lean read), and the map over each window.
  const stories = V3Stories.parse(await v3Stories([STORY, OTHER], NOW));
  assert.deepEqual(
    stories.items.map((story) => [story.id, story.development_count, story.next.filter((next) => next.day).length]),
    [
      [STORY, 4, 1],
      [OTHER, 2, 1],
    ],
  );
  const milestones = V3Milestones.parse(await v3Milestones({ days: 75, limit: 40 }, NOW));
  assert.equal(milestones.items.length, 2);
  const lean = V3Feed.parse(await v3Feed({ jurisdiction: "AR", lean: "true", tab: "time", page: 1 }, NOW));
  assert.equal(lean.cards.length, 5);
  const maps: Record<string, unknown> = {};
  for (const window of ["1d", "7d", "30d"] as const) {
    const map = await queryNewsMap(window, NOW);
    maps[`/api/v3/news-map?window=${window}`] = { ...ENVELOPE, window: map.window, from: map.from, to: map.to, countries: map.countries };
  }
  assert.ok((maps["/api/v3/news-map?window=7d"] as { countries: Array<{ code: string }> }).countries.some((c) => c.code === "AR"));

  check("side", {
    "/api/site/hot": SITE_HOT,
    "/api/site/jurisdictions": [
      { code: "AR", label: "阿根廷", kind: "country", news_scope: true, policy_scope: false, news_count: 5, policy_count: 0 },
      { code: "CL", label: "智利", kind: "country", news_scope: true, policy_scope: false, news_count: 2, policy_count: 0 },
    ],
    "/api/site/items/saved": { items: POSTS.map((id) => ({ id, x: { quoted: QUOTED } })), unavailableIds: [] },
    "/api/v3/stories": { ...stories, ...ENVELOPE },
    "/api/v3/milestones": { ...milestones, ...ENVELOPE },
    "/api/v3/feed?jurisdiction=AR": { ...lean, ...ENVELOPE, freshness: FRESHNESS },
    ...maps,
  });

  // Before the first pick: the same reports, none featured. The home page shows the newest of 全部动态 instead.
  await sql`UPDATE publications SET selected=false, selection_candidate=false, visible_after=NULL WHERE article_id LIKE 'fx-home-%'`;
  const empty = V3Timeline.parse(await v3Timeline({ limit: 20 }, NOW));
  assert.equal(empty.cards.length, 0);
  const pool = V3Feed.parse(await v3Feed({ tab: "time", page: 1 }, NOW));
  check("waiting", {
    "/api/v3/timeline": { ...empty, ...ENVELOPE, featured_started: false },
    "/api/v3/feed": { ...pool, ...ENVELOPE, cards: withPosts(pool.cards), freshness: FRESHNESS },
  });
});
