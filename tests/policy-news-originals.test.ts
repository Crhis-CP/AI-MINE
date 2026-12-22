// 新闻反查官方原文 (TASK-0923): an official original a news report links becomes a material of the policy source
// whose single-object pattern accepts it; it is queued for acquisition and is current even outside the source directory.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import {
  collectNewsOriginals,
  NEWS_ORIGINALS_RETRIES,
  NEWS_ORIGINALS_START,
  type NewsOriginalsRetry,
} from "../modules/policy/backend/pipeline/news-originals.ts";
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
/** A cursor past every report stored so far: the test reads only its own. */
async function cursorNow() {
  const [row] = await sql<{ updated_at: string; article_id: string }[]>`SELECT updated_at::text AS updated_at,article_id FROM publication.news_links
    WHERE urls IS NOT NULL ORDER BY publication.news_links.updated_at DESC,article_id DESC LIMIT 1`;
  return row ? { updatedAt: row.updated_at, articleId: row.article_id } : NEWS_ORIGINALS_START;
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

test("a link that could not be recorded is retried after the cursor has moved on, until it is stored", async () => {
  const f = await fixture();
  const broken = `https://source.invalid/laws/broken-${f.sourceId}`,
    fine = `https://source.invalid/laws/fine-${f.sourceId}`;
  const start = await cursorNow();
  await report([broken, fine]);
  await sql.unsafe(`CREATE OR REPLACE FUNCTION test_refuse_material() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.url LIKE '%/laws/broken-%' THEN RAISE EXCEPTION 'synthetic storage failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_refuse_material BEFORE INSERT ON articles FOR EACH ROW EXECUTE FUNCTION test_refuse_material()`);
  const mine = (rows: NewsOriginalsRetry[]) => rows.filter((row) => row.sourceId === f.sourceId);
  const t0 = new Date("2026-12-01T00:00:00Z"),
    later = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
  try {
    const first = await collectNewsOriginals(start, { now: t0 });
    assert.notDeepEqual(first.cursor, start, "the other links of the batch are not held up");
    assert.equal(first.bySource[f.sourceId], 1);
    assert.deepEqual(
      mine(first.retry).map((row) => row.url),
      [broken],
    );
    // Not due yet: kept as it is, not tried.
    const early = await collectNewsOriginals(first.cursor, { retry: first.retry, now: later(1) });
    assert.equal(early.failed, 0);
    assert.deepEqual(early.retry, first.retry);
    // Due and still failing: waits longer.
    const second = await collectNewsOriginals(first.cursor, { retry: first.retry, now: later(6) });
    assert.equal(mine(second.retry)[0]!.attempts, 2);
    assert.ok(mine(second.retry)[0]!.nextAt > mine(first.retry)[0]!.nextAt);
    // The fault is gone: the next batch finds it, though the cursor passed its report long ago.
    await sql`DROP TRIGGER test_refuse_material ON articles`;
    const third = await collectNewsOriginals(second.cursor, { retry: second.retry, now: later(60) });
    assert.deepEqual(third.retry, []);
    assert.equal(third.bySource[f.sourceId], 1);
    assert.ok((await discoveries(broken)).some((row) => row.source_id === f.sourceId && row.via === "news_link"));
  } finally {
    await sql`DROP TRIGGER IF EXISTS test_refuse_material ON articles`;
  }
});

test("a full retry list holds the cursor instead of dropping links; a link that never succeeds is given up and counted", async () => {
  const f = await fixture();
  const start = await cursorNow();
  await report([`https://source.invalid/laws/held-${f.sourceId}`]);
  const now = new Date("2026-12-01T00:00:00Z"),
    waiting = Array.from({ length: NEWS_ORIGINALS_RETRIES }, (_, i) => ({
      sourceId: f.sourceId,
      url: `https://source.invalid/laws/waiting-${i}`,
      attempts: 1,
      nextAt: "2026-12-02T00:00:00.000Z",
    }));
  const held = await collectNewsOriginals(start, { retry: waiting, now });
  assert.deepEqual(held.cursor, start);
  assert.equal(held.retry.length, NEWS_ORIGINALS_RETRIES);
  assert.equal(held.reports, 0);
  assert.equal((await collectNewsOriginals(start, { now })).bySource[f.sourceId], 1, "read as soon as there is room");
  // Its source no longer takes it (disabled, or its rule changed): attempts run out, the row leaves, and it is counted.
  const gone = await collectNewsOriginals(await cursorNow(), {
    retry: [{ sourceId: "no-such-source", url: "https://source.invalid/laws/x", attempts: 11, nextAt: now.toISOString() }],
    now,
  });
  assert.deepEqual([gone.retry.length, gone.abandoned], [0, 1]);
});

test("with no policy source able to take a link, the cursor waits for one", async () => {
  const start = await cursorNow();
  await report(["https://source.invalid/laws/no-source-yet"]);
  await sql`UPDATE sources SET enabled=false WHERE lane='policy'`;
  const none = await collectNewsOriginals(start);
  assert.deepEqual([none.cursor, none.reports], [start, 0]);
});
