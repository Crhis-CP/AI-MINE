// 新闻反查官方原文 (TASK-0923): an official original a news report links becomes a material of the policy source
// whose single-object pattern accepts it; it is queued for acquisition and is current even outside the source directory.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { collectNewsOriginals, NEWS_ORIGINALS_START } from "../modules/policy/backend/pipeline/news-originals.ts";
import { discoverPolicyWorkflows, queueNewsLinkedMaterial } from "../modules/policy/backend/domain/automation.ts";
import { fixture } from "./policy-automation-fixture.ts";

after(async () => {
  await closeDb();
});

const NEWS = "news-originals-source";
let serial = 0;
/** A news report with stored links; public unless said otherwise. */
async function report(urls: string[], visibility: "public" | "withdrawn" = "public") {
  const id = `news-originals-${++serial}`,
    at = new Date(`2026-11-01T08:00:${String(serial).padStart(2, "0")}Z`);
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_html,body_text,raw)
    VALUES(${id},${NEWS},${id},${`https://news.example.invalid/${id}`},${id},'en',${at},${at},${at},'<p>body</p>','body','{}')`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
    VALUES(${id},${`Title ${id}`},${NEWS},'news',${`https://news.example.invalid/${id}`},${at},${at},${at},${at},${visibility},true,false,${[]},${id})`;
  await sql`UPDATE publication.news_links SET article_revision=1,urls=${urls},updated_at=clock_timestamp() WHERE article_id=${id}`;
  return id;
}
const discoveries = async (url: string) =>
  (
    await sql<
      { source_id: string; via: string }[]
    >`SELECT d.source_id,d.via FROM articles a JOIN article_discoveries d ON d.article_id=a.id WHERE a.url=${url} ORDER BY d.source_id,d.via`
  ).map((row) => ({ source_id: row.source_id, via: row.via }));

test("a linked official original becomes a news_link material of the matching policy source, once", async () => {
  await sql`INSERT INTO sources(id,name,kind,config) VALUES(${NEWS},'News','rss','{}')`;
  const f = await fixture();
  const linked = "https://source.invalid/laws/linked-by-news";
  await report([linked, "https://elsewhere.invalid/laws/x", "https://news.example.invalid/other"]);
  // A report not public yet (or no longer): its links count too, since a later change of its public state does not
  // move the links' timestamp and the cursor would pass it for good. The original is judged on its own.
  const notPublic = "https://source.invalid/laws/not-public-report";
  await report([notPublic], "withdrawn");
  const first = await collectNewsOriginals(NEWS_ORIGINALS_START);
  assert.equal(first.reports, 2);
  assert.equal(first.created, 2);
  assert.deepEqual(first.bySource, { [f.sourceId]: 2 });
  assert.deepEqual(await discoveries(linked), [{ source_id: f.sourceId, via: "news_link" }]);
  assert.deepEqual(await discoveries(notPublic), [{ source_id: f.sourceId, via: "news_link" }]);
  assert.equal((await discoveries("https://elsewhere.invalid/laws/x")).length, 0, "no source accepts another site");
  // Queued for acquisition at once.
  assert.equal(await queueNewsLinkedMaterial(f.sourceId, first.materials[0]!.materialId), true);
  const [row] = await sql`SELECT stage,status FROM policy.material_workflows WHERE source_id=${f.sourceId} AND material_id=${first.materials[0]!.materialId}`;
  assert.deepEqual([row!.stage, row!.status], ["acquire", "pending"]);
  // From the start again: idempotent, no second material.
  const again = await collectNewsOriginals(NEWS_ORIGINALS_START);
  assert.equal(again.created, 0);
  assert.equal(again.matched, 2);
  // From the returned cursor: nothing new to read.
  assert.equal((await collectNewsOriginals(first.cursor)).reports, 0);
  // The material the source already listed only gains a discovery: not created again, title and revision untouched.
  const before = await sql`SELECT title,revision,content_hash FROM articles WHERE source_id=${f.sourceId} AND url=${f.url}`;
  await report([f.url]);
  const listed = await collectNewsOriginals(first.cursor);
  assert.equal(listed.created, 0);
  assert.deepEqual(
    (await sql`SELECT title,revision,content_hash FROM articles WHERE source_id=${f.sourceId} AND url=${f.url}`).map((r) => ({ ...r })),
    before.map((r) => ({ ...r })),
  );
  assert.deepEqual(await discoveries(f.url), [
    { source_id: f.sourceId, via: "fetch" },
    { source_id: f.sourceId, via: "news_link" },
  ]);
});

test("in a directory-managed source, a news-linked material is current; one its directory does not list is not", async () => {
  const f = await fixture();
  await sql`UPDATE sources SET config=config||${sql.json({ directoryProfile: { version: 1 } })} WHERE id=${f.sourceId}`;
  const linked = "https://source.invalid/laws/directory-outside";
  await report([linked]);
  const result = await collectNewsOriginals(NEWS_ORIGINALS_START);
  // Every report linking an address this source accepts gave it a material: this one and the earlier test's three
  // (its two linked originals and the first fixture's own law, all under the same synthetic pattern).
  const linkedIds = result.materials.filter((m) => m.sourceId === f.sourceId).map((m) => m.materialId);
  assert.equal(linkedIds.length, 4);
  await sql`DELETE FROM policy.material_workflows`;
  await discoverPolicyWorkflows(100);
  const rows = await sql<{ material_id: string }[]>`SELECT material_id FROM policy.material_workflows WHERE source_id=${f.sourceId}`;
  assert.deepEqual(
    rows.map((r) => r.material_id).sort(),
    linkedIds.sort(),
    "the directory-listed check passes the news-linked material and still refuses the unlisted fetched one",
  );
});
