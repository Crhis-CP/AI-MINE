import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { closeDb, sql } from "@amp/backend/db";
import { loadPool } from "@amp/backend/publication/pool";
import { promptVersion } from "../packages/backend/src/editorial/prompts.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
import { clearReadingPlansCache } from "../packages/backend/src/publication/report-group-reading.ts";

// List pages reuse one computed grouped list per scope for a few seconds (TASK-0750). These reads use the real clock,
// as production does: reads with an explicit `now` are never shared.
after(closeDb);
beforeEach(clearReadingPlansCache);
const filters = { channel: "all" as const, category: null, tag: null, readingGroups: "reports-v1" as const };

async function fixture() {
  const key = `plans-${tag()}`,
    groupId = randomUUID(),
    sources: string[] = [],
    ids: string[] = [],
    base = Date.now();
  for (let n = 0; n < 3; n++) {
    const source = `${key}-s${n}`;
    await sql`INSERT INTO sources(id,name,kind,config) VALUES(${source},${source},'rss','{}')`;
    await grantDateFixture(source, ["https://example.invalid/article"]);
    sources.push(source);
  }
  for (let n = 0; n < 3; n++) {
    const id = `${key}-${n}`,
      at = new Date(base - (n + 1) * 60000),
      url = `https://example.invalid/${id}`,
      title = `合成缓存矿业报道 第${n + 1}篇`;
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw)
      VALUES(${id},${sources[n]!},${id},${url},${title},${at},${at},'zh','合成正文','{}')`;
    await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,search_text,tags,representative_priority)
      VALUES(${id},${title},'合成公开导读',${sources[n]!},'news',${url},${at},${at},${at},'public',true,false,${key},${[key]},${n === 0 ? 0 : 3})`;
    ids.push(id);
  }
  const binding = (n: number) => ({
    articleId: ids[n]!,
    sourceId: sources[n]!,
    materialRevision: 1,
    contentHash: "a".repeat(64),
    sourceDateVersion: 0,
    permissionVersion: 1,
    manualStateHash: "b".repeat(64),
  });
  for (const n of [0, 1]) {
    await sql`INSERT INTO publication.report_group_members(lane,article_id,group_id,anchor_article_id,article_binding,anchor_binding,article_publication_revision,anchor_publication_revision,recipe,input_fingerprint)
      VALUES('news',${ids[n]!},${groupId},${ids[0]!},${sql.json(binding(n))},${sql.json(binding(0))},1,1,${promptVersion("report-group-identity")},${"c".repeat(64)})`;
  }
  return { key, groupId, ids };
}

test("a reader-visible change shows on the very next list read, without waiting for the shared list to expire", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  const first = await loadPool(query);
  assert.equal(first.total, 2);
  assert.equal(first.cards!.find((c) => c.reportGroup)?.reportGroup?.reportCount, 2);
  // Withdrawing a report changes the publications table, which moves the news read watermark in the same transaction.
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${f.ids[2]!}`;
  assert.equal((await loadPool(query)).total, 1);
  // Removing the pair through the projection also moves it: the two reports are two cards again at once.
  await sql`DELETE FROM publication.report_group_members WHERE article_id=${f.ids[1]!}`;
  await sql`UPDATE publication.read_watermarks SET version=version+1 WHERE lane='news'`;
  const split = await loadPool(query);
  assert.equal(split.total, 2);
  assert.equal(
    split.cards!.some((c) => c.reportGroup),
    false,
  );
});

test("a held pick appears when its release time passes, before the shared list would expire", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  await sql`UPDATE publications SET selected=true,selection_candidate=true,visible_after=${new Date(Date.now() + 1200)} WHERE article_id=${f.ids[2]!}`;
  assert.equal((await loadPool(query)).total, 1);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal((await loadPool(query)).total, 2);
});

test("an unchanged scope is computed once and shared; a different filter or an explicit clock is computed on its own", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  assert.equal((await loadPool(query)).total, 2);
  // A write that bypasses every reader-visible table (here: removing the pair without the projection) is not seen while
  // the shared list is fresh: this is the bound the cache accepts, at most a few seconds.
  await sql`DELETE FROM publication.report_group_members WHERE article_id=${f.ids[1]!}`;
  assert.equal((await loadPool(query)).total, 2);
  const [a, b] = await Promise.all([loadPool({ ...query, page: 1 }), loadPool({ ...query, page: 1 })]);
  assert.equal(a.total, b.total);
  assert.equal((await loadPool({ ...query, now: new Date() })).total, 3);
  clearReadingPlansCache();
  assert.equal((await loadPool(query)).total, 3);
});
