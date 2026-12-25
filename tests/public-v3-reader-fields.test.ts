// TASK-0797: /api/v3/items/:id carries every reader-visible field the old reading page reads from
// /api/site/items/:id?readingGroups=reports-v1, under v3 names, with the same values; the list card stays as it was.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadItemDetail, siteItemDetail } from "@amp/backend/publication/detail";
import { readItemReportGroup } from "@amp/backend/publication/report-group-reading";
import { v3Item } from "@amp/backend/publication/v3";
import { v3ReaderFields } from "../packages/backend/src/publication/v3-detail-reader.ts";
import { V3ItemCard, V3ItemDetail } from "@amp/contracts/http/v3";
import type { ItemDetail } from "@amp/contracts/site";

after(closeDb);
const source = `v3-reader-${tag()}`;
const now = new Date("2030-10-12T04:00:00Z");
const READER_KEYS = [
  "author",
  "english",
  "indexable",
  "discovered_at",
  "manual_revision_label",
  "social_post",
  "story",
  "related_stories",
  "coverage",
  "fact_group",
  "report_group",
  "tags",
  "license",
  "legal_url",
  "reading_page",
  "source_excerpt",
] as const;

async function seed(id: string, at: string, opts: { author?: string; indexable?: boolean; english?: boolean; firstParty?: boolean } = {}) {
  const when = new Date(at);
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,body_status,body_html,body_text,discovered_at,timeline_at,author,raw)
    VALUES(${id},${source},${id},${`https://example.invalid/${id}`},${id},'zh','ok','<p>中文正文。</p>','中文正文。',${when},${when},${opts.author ?? null},'{}')`;
  await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,body_mode,first_party,representative_priority,indexable,title_en,summary_en)
    VALUES(${id},${`标题 ${id}`},'当前导读',${source},'news',${`https://example.invalid/${id}`},${when},${when},${when},${when},'public',true,'full',${opts.firstParty ?? false},${opts.firstParty ? 0 : 3},${opts.indexable ?? true},
      ${opts.english ? "English title" : null},${opts.english ? "English summary" : null})`;
}

async function both(id: string) {
  const found = await loadItemDetail(id, now);
  assert.equal(found.kind, "found");
  if (found.kind !== "found") throw new Error("fixture missing");
  const site = { ...siteItemDetail(found.detail), reportGroup: await readItemReportGroup(id, now) };
  const v3 = V3ItemDetail.parse(await v3Item(id, true, now));
  return { site, v3 };
}

/** The old page's fields, renamed to v3's: what the rewritten page must find to show the same thing. */
function expected(site: ItemDetail & { reportGroup: Awaited<ReturnType<typeof readItemReportGroup>> }, machineSummary: string | null = "当前导读") {
  return v3ReaderFields(site, site.reportGroup, machineSummary);
}

test("detail carries the reader fields with the old page's values; the list card does not", async () => {
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES(${source},'合成来源','rss','editorial',true)`;
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(gen_random_uuid(),'合成事件') RETURNING id`;
  const [factA] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${`${source}-fa`},${story!.id},'第一进展') RETURNING id`;
  const [factB] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${`${source}-fb`},${story!.id},'第二进展') RETURNING id`;
  const official = `${source}-official`,
    other = `${source}-other`,
    plain = `${source}-plain`;
  await seed(official, "2026-10-01T00:00:00Z", { firstParty: true, author: "记者甲", english: true });
  await seed(other, "2026-10-02T00:00:00Z", { indexable: false });
  await seed(plain, "2026-10-03T00:00:00Z");
  for (const [id, fact] of [
    [official, factA!],
    [other, factB!],
  ] as const) {
    await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact.id} WHERE article_id=${id}`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact.id},${id},true)`;
  }

  const a = await both(official);
  assert.deepEqual(Object.fromEntries(READER_KEYS.map((k) => [k, a.v3[k]])), expected(a.site));
  assert.equal(a.v3.author, "记者甲");
  assert.deepEqual(a.v3.english, { title: "English title", summary: "English summary" });
  assert.equal(a.v3.indexable, true);
  assert.ok(a.v3.story, "an item in an event names it");
  assert.equal(a.v3.coverage?.report_count, 2);
  assert.equal(a.v3.coverage?.representative.id, official);
  assert.equal(a.v3.coverage?.representative.publisher.first_party, true);
  assert.equal(a.v3.coverage?.latest.id, other);
  assert.equal(a.v3.social_post, null);

  const b = await both(other);
  assert.deepEqual(Object.fromEntries(READER_KEYS.map((k) => [k, b.v3[k]])), expected(b.site));
  assert.equal(b.v3.indexable, false);
  assert.equal(b.v3.author, null);
  assert.equal(b.v3.english, null);

  const c = await both(plain);
  assert.deepEqual(Object.fromEntries(READER_KEYS.map((k) => [k, c.v3[k]])), expected(c.site));
  assert.equal(c.v3.story, null);
  assert.equal(c.v3.coverage, null);
  assert.equal(c.v3.discovered_at, new Date("2026-10-03T00:00:00Z").toISOString());

  const card = await v3Item(official, false, now);
  V3ItemCard.parse(card);
  for (const key of READER_KEYS) assert.ok(!(key in card!), `${key} stays out of the list card`);
});

test("social post, fact group and report group map one to one, and the result satisfies the v3 schema", () => {
  const detail = {
    author: null,
    english: undefined,
    indexable: true,
    discoveredAt: "2026-10-01T00:00:00.000Z",
    manualRevisionLabel: "已人工修订",
    tags: ["锂", "阿根廷"],
    readingState: "pending",
    readingMode: "full",
    body: { zh: null, original: "<p>Original body.</p>", zhKind: null, complete: false },
    attribution: {
      publishers: [{ name: "Mining Co", url: "https://mining.example/" }],
      license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
      notice: null,
      legalUrl: "https://mining.example/legal",
    },
    x: {
      authorName: "Mining Co",
      handle: "miningco",
      avatarUrl: "/media/avatar.jpg",
      avatarSrcSet: "/media/avatar.jpg 1x, /media/avatar@2x.jpg 2x",
      quoted: { authorName: "Gov", handle: "gov", text: "quoted text", url: "https://x.com/gov/status/1", translation: "引用译文" },
      media: [
        { kind: "image", url: "/media/a.jpg", fullUrl: "/media/a-full.jpg", width: 800, height: 600, alt: "图", poster: null, srcSet: "/media/a.jpg 800w" },
        { kind: "video", url: "https://video.example/v.mp4", width: null, height: null, alt: null, poster: "/media/p.jpg" },
      ],
    },
    story: { publicId: "s1", title: "事件" },
    relatedStories: [{ publicId: "s2", title: "相关事件" }],
    eventCoverage: null,
    group: {
      factId: "f1",
      story: { publicId: "s1", title: "事件" },
      additionalSourceCount: 2,
      reportCount: 3,
      developmentCount: 2,
      latestDevelopment: { factId: "f2", title: "新进展", at: "2026-10-02T00:00:00.000Z" },
    },
  } as unknown as ItemDetail;
  const reportGroup = { id: "7b0c2f6e-3d2a-4c55-9b7e-1f6f7a9e0c11", memberIds: ["a", "b"], reportCount: 3, additionalSourceCount: 1 };
  const fields = v3ReaderFields(detail, reportGroup, "导读");
  assert.deepEqual(fields.social_post, {
    author_name: "Mining Co",
    handle: "miningco",
    avatar_url: "/media/avatar.jpg",
    avatar_srcset: "/media/avatar.jpg 1x, /media/avatar@2x.jpg 2x",
    media: [
      { kind: "image", url: "/media/a.jpg", full_url: "/media/a-full.jpg", width: 800, height: 600, alt: "图", poster: null, srcset: "/media/a.jpg 800w" },
      { kind: "video", url: "https://video.example/v.mp4", full_url: null, width: null, height: null, alt: null, poster: "/media/p.jpg", srcset: null },
    ],
    quoted: { author_name: "Gov", handle: "gov", url: "https://x.com/gov/status/1" },
  });
  assert.doesNotMatch(JSON.stringify(fields), /quoted text|引用译文/, "quoted text only travels in the reading blocks, under their permission");
  assert.deepEqual(fields.fact_group, {
    id: "f1",
    story: { id: "s1", title: "事件" },
    additional_source_count: 2,
    report_count: 3,
    development_count: 2,
    latest_development: { id: "f2", title: "新进展", at: "2026-10-02T00:00:00.000Z" },
  });
  assert.deepEqual(fields.report_group, { id: reportGroup.id, member_ids: ["a", "b"], report_count: 3, additional_source_count: 1 });
  assert.deepEqual(fields.story, { id: "s1", title: "事件" });
  assert.deepEqual(fields.related_stories, [{ id: "s2", title: "相关事件" }]);
  assert.equal(fields.english, null);
  assert.equal(fields.manual_revision_label, "已人工修订");
  // TASK-0900: what the reading page shows around the body, never the body text itself.
  assert.deepEqual(fields.tags, ["锂", "阿根廷"]);
  assert.deepEqual(fields.license, { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" });
  assert.equal(fields.legal_url, "https://mining.example/legal");
  assert.deepEqual(fields.reading_page, {
    state: "pending",
    mode: "full",
    body: { zh: false, original: true, zh_kind: null, complete: false },
    quote_translated: true,
  });
  assert.doesNotMatch(JSON.stringify(fields), /Original body/, "body text only travels to the site page");
  V3ItemDetail.pick(Object.fromEntries(READER_KEYS.map((k) => [k, true])) as Record<(typeof READER_KEYS)[number], true>).parse(fields);
  assert.throws(
    () =>
      V3ItemDetail.pick({ social_post: true }).parse({
        social_post: { ...fields.social_post, quoted: { ...fields.social_post!.quoted, text: "restricted", translation: null } },
      }),
    "the schema has no place for quoted text outside the permission-gated reading",
  );
  assert.throws(
    () => V3ItemDetail.pick({ social_post: true }).parse({ social_post: { ...fields.social_post, avatar_url: "//evil.example/a.jpg" } }),
    "a protocol-relative media address is refused as on /api/site",
  );
});

// TASK-0911: five public reports had no guide in production (#348 7515084575). The old page showed the source's
// excerpt in its place, under the source's site full-text permission; v3 keeps `guide` the machine's own and carries
// the excerpt beside it, so the new page can show it under the source's name.
test("a report without a guide carries the permitted source excerpt beside an empty guide", async () => {
  const open = `${source}-x-open`,
    closed = `${source}-x-closed`,
    closedSource = `${source}-closed`;
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES(${closedSource},'不许全文','rss','editorial',false) ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES(${source},'合成来源','rss','editorial',true) ON CONFLICT DO NOTHING`;
  await seed(open, "2026-10-04T00:00:00Z");
  await seed(closed, "2026-10-05T00:00:00Z");
  await sql`UPDATE articles SET source_id=${closedSource} WHERE id=${closed}`;
  await sql`UPDATE publications SET source_id=${closedSource} WHERE article_id=${closed}`;
  await sql`UPDATE publications SET summary=NULL, source_excerpt='来源自己的摘录。' WHERE article_id IN (${open},${closed})`;

  const a = await both(open);
  assert.equal(a.v3.guide, "", "the guide stays the machine's own");
  assert.equal(a.v3.source_excerpt, "来源自己的摘录。");
  assert.equal(a.site.summary, "来源自己的摘录。", "the same text the old page showed");
  assert.deepEqual(Object.fromEntries(READER_KEYS.map((k) => [k, a.v3[k]])), expected(a.site, null));

  const b = await both(closed);
  assert.equal(b.v3.guide, "");
  assert.equal(b.v3.source_excerpt, null, "no excerpt where the source does not allow its text");
  assert.equal(b.site.summary ?? null, null);

  const card = await v3Item(open, false, now);
  assert.ok(!("source_excerpt" in card!), "the list card stays as it was");
});
