// TASK-0901/0902: the answers the rewritten article page's browser test serves (apps/web/tests/fixtures/reader-item/),
// made by the real reads from seeded items: a translated report (both languages, featured, scored, English copy,
// company notes, an editor's revision, a second source, one development of a two-development event), a report whose
// translation is pending (the event's other development), a Chinese original, a summary-only report, a report without
// a body, a social post and a report without a guide (TASK-0911). Each item file holds the site's two reading answers (/api/site/items/:id and /original,
// with the reading group) and /api/v3/items/:id; lists.json the lists beside the page from both exits. The test fails
// when the reads answer differently from the files; UPDATE_READER_FIXTURES=1 writes them again (then
// `npx biome format --write` them).
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadItemDetail, siteItemDetail } from "@amp/backend/publication/detail";
import { readItemReportGroup } from "@amp/backend/publication/groups";
import { v3Item } from "@amp/backend/publication/v1";
import { V3GroupReports, V3ItemDetail, V3StoryFollowups } from "@amp/contracts/http/v3";
import { loadStoryFollowups } from "@amp/backend/publication/followups";
import { loadGroupReports } from "@amp/backend/publication/groups";
import { XPostDetailFields } from "@amp/contracts/http/public";
import type { ItemDetail } from "@amp/contracts/site";
import { v3ReaderFields } from "../packages/backend/src/publication/v3-detail-reader.ts";
import { v3FactReports, v3StoryFollowups } from "../packages/backend/src/publication/v3-group-lists.ts";

after(closeDb);
const DIR = new URL("../apps/web/tests/fixtures/reader-item/", import.meta.url);
// Each test file runs in a database of its own (tests/setup.ts), so the names are fixed and the files stable.
const SOURCE = "fx-source";
const STORY = "00000000-0000-4000-8000-000000000901";
const ENVELOPE = { content_version: "fixture", generated_at: "2026-12-07T00:00:00.000Z" };
/** The envelope's version and time change with every read; the page does not show them. */
const stable = <T extends object>(value: T) => ({ ...value, ...ENVELOPE });
function check(name: string, value: unknown) {
  const file = new URL(`${name}.json`, DIR);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (process.env.UPDATE_READER_FIXTURES === "1") return writeFileSync(file, text);
  // Compared as data: the repository's formatter lays the files out its own way.
  assert.deepStrictEqual(
    JSON.parse(text),
    JSON.parse(readFileSync(file, "utf8")),
    `${name}: the reads answer differently; run with UPDATE_READER_FIXTURES=1 and check the page`,
  );
}
type Opts = {
  lang: string;
  body: string | null;
  status?: string;
  visibility?: string;
  manual?: string;
  selected?: boolean;
  english?: boolean;
  author?: string | null;
  reason?: string | null;
  tags?: string[];
  score?: number | null;
  company?: unknown;
};
async function seed(id: string, at: string, o: Opts & { source?: string }) {
  const when = new Date(at);
  const source = o.source ?? SOURCE;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,body_status,body_html,body_text,discovered_at,timeline_at,author,raw)
    VALUES(${id},${source},${id},${`https://news.example.org/${id}`},${`Original title ${id}`},${o.lang},${o.status ?? "ok"},${o.body},${o.body ? o.body.replace(/<[^>]+>/g, "") : null},${when},${when},${o.author ?? null},'{}')`;
  await sql`INSERT INTO publications(article_id,title,original_title,summary,reason,tags,score,category,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,first_public_at,first_publication_observed,visibility,eligible,selected,selection_candidate,body_mode,indexable,title_en,summary_en,company_context)
    VALUES(${id},${`智利铜矿扩产 ${id}`},${o.lang === "zh" ? null : `Original title ${id}`},'智利一座大型铜矿宣布扩产计划，预计明年投产。',${o.reason ?? null},${o.tags ?? []},${o.score ?? null},'operations_output',${source},'news',${`https://news.example.org/${id}`},${when},${when},${when},${when},${new Date(when.getTime() + 3600_000)},true,${o.visibility ?? "public"},true,${o.selected ?? false},${o.selected ?? false},'full',true,
      ${o.english ? "Chile copper mine expands" : null},${o.english ? "A large Chilean copper mine plans to expand output next year." : null},${sql.json((o.company ?? []) as never)})`;
  if (o.selected) await sql`UPDATE publications SET visible_after=${when} WHERE article_id=${id}`;
  if (o.manual)
    await sql`INSERT INTO publication.manual_copies(article_id,material_revision,body_html,label,state) SELECT ${id},revision,${o.manual},'人工修订 12-01','active' FROM articles WHERE id=${id}`;
}
test("the article page fixtures are what the site and v3 reads answer for the seeded items", async () => {
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES(${SOURCE},'矿业周刊','rss','editorial',true),('fx-source-2','Mining Daily（RSS）','rss','editorial',true)`;
  const EN_BODY =
    "<h2>Background</h2><p>The mine produced 300,000 tonnes last year.</p><h2>Plan</h2><p>The expansion adds a new concentrator.</p><h2>Outlook</h2><p>Output should rise in 2027.</p>";
  await seed("fx-translated", "2026-12-01T02:30:00Z", {
    lang: "en",
    body: EN_BODY,
    manual: "<h2>背景</h2><p>该矿去年产铜 30 万吨。</p><h2>计划</h2><p>扩产新增一座选矿厂。</p><h2>展望</h2><p>2027 年产量将上升。</p>",
    selected: true,
    english: true,
    author: "Jane Roe",
    reason: "全球前十铜矿扩产，影响明年供应。",
    tags: ["生产运营", "铜"],
    score: 88.4,
    company: [
      {
        name: "智利国家铜业",
        originalName: "Codelco",
        description: "智利国有铜矿企业。",
        sources: [{ name: "公司官网", url: "https://www.codelco.example/" }],
      },
    ],
  });
  await seed("fx-pending", "2026-12-02T08:00:00Z", { lang: "en", body: EN_BODY, tags: ["铜"], score: 64.2, reason: "供应面消息。" });
  await seed("fx-chinese", "2026-12-03T01:00:00Z", { lang: "zh", body: "<p>这是一篇中文原文报道。</p>", author: "记者乙", score: 71.0 });
  await seed("fx-summary-only", "2026-12-04T01:00:00Z", { lang: "en", body: EN_BODY, visibility: "summary-only" });
  await seed("fx-no-body", "2026-12-05T01:00:00Z", { lang: "en", body: null, status: "none", score: null });
  // One event of two developments: the translated report and a second source of it (fact A), and the pending one (fact B).
  await seed("fx-other", "2026-12-01T05:00:00Z", { lang: "en", body: EN_BODY, source: "fx-source-2" });
  await seed("fx-post", "2026-12-06T01:00:00Z", { lang: "zh", body: "<p>帖子正文。</p>" });
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${STORY},'智利铜矿扩产') RETURNING id`;
  const [factA] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-fact-a',${story!.id},'宣布扩产') RETURNING id`;
  const [factB] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES('fx-fact-b',${story!.id},'扩产进展') RETURNING id`;
  for (const [id, fact] of [
    ["fx-translated", factA!],
    ["fx-other", factA!],
    ["fx-pending", factB!],
  ] as const) {
    await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact.id} WHERE article_id=${id}`;
    await sql`INSERT INTO fact_articles(fact_id,article_id,manual) VALUES(${fact.id},${id},true)`;
  }
  // TASK-0911: a report the model has not guided yet; the site shows the source's own excerpt in its place.
  await seed("fx-excerpt", "2026-12-06T03:00:00Z", { lang: "en", body: EN_BODY });
  await sql`UPDATE publications SET summary=NULL, source_excerpt='A large Chilean copper mine said it would expand output.' WHERE article_id='fx-excerpt'`;
  for (const id of ["fx-translated", "fx-pending", "fx-chinese", "fx-summary-only", "fx-no-body", "fx-post", "fx-excerpt"]) {
    const found = await loadItemDetail(id);
    if (found.kind !== "found") throw new Error(`${id} not found`);
    const reportGroup = await readItemReportGroup(id);
    const v3 = V3ItemDetail.parse(await v3Item(id, true));
    let detail: ItemDetail = found.detail;
    if (id === "fx-post") {
      // A social post with a translated quote and two pictures. Posts need a source permission the seed cannot grant
      // here, so the post is added to the detail both answers are made from, through the same mapping v3 uses.
      detail = {
        ...detail,
        x: {
          authorName: "Codelco",
          handle: "codelco",
          avatarUrl: "/media/fx-avatar.jpg",
          avatarSrcSet: "/media/fx-avatar.jpg 1x",
          quoted: {
            authorName: "Ministerio de Minería",
            handle: "mineriacl",
            text: "La producción subirá.",
            url: "https://x.com/mineriacl/status/1",
            translation: "产量将上升。",
          },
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
        },
      } as ItemDetail;
      XPostDetailFields.parse({ x: detail.x });
      Object.assign(v3, v3ReaderFields(detail, reportGroup, v3.guide || null));
    }
    const site = { ...siteItemDetail(detail), reportGroup };
    const siteOriginal = { ...siteItemDetail(detail, true), reportGroup };
    check(id, { site, siteOriginal, v3: stable(V3ItemDetail.parse(v3)) });
  }
  // The lists beside the page, as the old page reads them from the site and the new one from v3.
  const noFilters = { channel: "all", category: null, tag: null, topic: null, topicTags: null, scope: "all" } as const;
  const groups = await loadGroupReports({ factPublicId: "fx-fact-a", ...noFilters, cursor: null, take: 20, revision: null });
  assert.equal(groups.kind, "ok");
  const followups = await loadStoryFollowups(STORY);
  assert.ok(followups && followups.items.length > 0);
  check("lists", {
    "/api/site/groups/fx-fact-a/reports": groups.kind === "ok" ? groups.body : null,
    [`/api/site/stories/${STORY}/followups`]: followups,
    "/api/v3/facts/fx-fact-a/reports": stable(V3GroupReports.parse(await v3FactReports("fx-fact-a", { limit: 20 }))),
    [`/api/v3/stories/${STORY}/followups`]: stable(V3StoryFollowups.parse(await v3StoryFollowups(STORY))),
  });
});
