// TASK-0901: the answers the rewritten article page's browser test serves (apps/web/tests/fixtures/reader-item/),
// made by the real reading reads from five seeded items: a translated report (both languages, featured, scored,
// English copy, company notes, an editor's revision), a report whose translation is pending, a Chinese original, a
// summary-only report and a report without a body. Each file holds the site's two reading answers
// (/api/site/items/:id and /original, with the reading group) and /api/v3/items/:id. The test fails when the reads
// answer differently from the files; UPDATE_READER_FIXTURES=1 writes them again (then `npx biome format --write` them).
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadItemDetail, siteItemDetail } from "@amp/backend/publication/detail";
import { readItemReportGroup } from "@amp/backend/publication/groups";
import { v3Item } from "@amp/backend/publication/v1";
import { V3ItemDetail } from "@amp/contracts/http/v3";

after(closeDb);
const DIR = new URL("../apps/web/tests/fixtures/reader-item/", import.meta.url);
// Each test file runs in a database of its own (tests/setup.ts), so the names are fixed and the files stable.
const source = "fx-source";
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
async function seed(id: string, at: string, o: Opts) {
  const when = new Date(at);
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
  await sql`INSERT INTO sources(id,name,kind,participation_mode,site_fulltext) VALUES(${source},'矿业周刊','rss','editorial',true)`;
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
  for (const id of ["fx-translated", "fx-pending", "fx-chinese", "fx-summary-only", "fx-no-body"]) {
    const found = await loadItemDetail(id);
    if (found.kind !== "found") throw new Error(`${id} not found`);
    const reportGroup = await readItemReportGroup(id);
    const site = { ...siteItemDetail(found.detail), reportGroup };
    const siteOriginal = { ...siteItemDetail(found.detail, true), reportGroup };
    const v3 = V3ItemDetail.parse(await v3Item(id, true));
    // The envelope's version and time change with every read; the page does not show them.
    const text = `${JSON.stringify({ site, siteOriginal, v3: { ...v3, content_version: "fixture", generated_at: "2026-12-07T00:00:00.000Z" } }, null, 2)}\n`;
    const file = new URL(`${id}.json`, DIR);
    if (process.env.UPDATE_READER_FIXTURES === "1") writeFileSync(file, text);
    // Compared as data: the repository's formatter lays the files out its own way.
    else
      assert.deepStrictEqual(
        JSON.parse(text),
        JSON.parse(readFileSync(file, "utf8")),
        `${id}: the reading answers changed; run with UPDATE_READER_FIXTURES=1 and check the page`,
      );
  }
});
