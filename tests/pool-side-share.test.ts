import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { loadPool, clearPoolSideCache } from "@amp/backend/publication/pool";
import { clearReadingPlansCache, readWatermark } from "../packages/backend/src/publication/report-group-reading.ts";
import { watermarkCache } from "../packages/backend/src/publication/watermark-cache.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

// Browsing list pages share their source facets and today's count like the grouped list (TASK-0756).
after(closeDb);
beforeEach(() => {
  clearReadingPlansCache();
  clearPoolSideCache();
});
const filters = { channel: "all" as const, category: null, tag: null };

async function fixture(count = 3) {
  const key = `side-${tag()}`,
    ids: string[] = [],
    sources: string[] = [],
    base = Date.now();
  for (let n = 0; n < count; n++) {
    const source = `${key}-s${n}`,
      id = `${key}-${n}`,
      at = new Date(base - (n + 1) * 60000),
      url = `https://example.invalid/${id}`,
      title = `合成共用计数报道 第${n + 1}篇`;
    await sql`INSERT INTO sources(id,name,kind,config) VALUES(${source},${source},'rss','{}')`;
    await grantDateFixture(source, ["https://example.invalid/article"]);
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw)
      VALUES(${id},${source},${id},${url},${title},${at},${at},'zh','合成正文','{}')`;
    await sql`INSERT INTO publications(article_id,title,summary,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,selected,search_text,tags)
      VALUES(${id},${title},'合成公开导读',${source},'news',${url},${at},${at},${at},'public',true,false,${key},${[key]})`;
    ids.push(id);
    sources.push(source);
  }
  return { key, ids, sources };
}
const facetIds = (pool: Awaited<ReturnType<typeof loadPool>>) => (pool.facets?.sources ?? []).map((s) => s.id).sort();

test("source facets follow a reader-visible change on the very next read", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  assert.deepEqual(facetIds(await loadPool(query)), [...f.sources].sort());
  // Withdrawing moves the news read watermark in the same transaction, so the shared facets are not used again.
  await sql`UPDATE publications SET visibility='withdrawn' WHERE article_id=${f.ids[2]!}`;
  assert.deepEqual(facetIds(await loadPool(query)), [f.sources[0]!, f.sources[1]!].sort());
});

test("facets are shared within their validity; a different filter or an explicit clock reads its own", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  assert.equal(facetIds(await loadPool(query)).length, 3);
  // A change that bypasses every watermarked table (a source renamed) is not seen while the shared value is fresh.
  await sql`UPDATE sources SET name=${`${f.key}-renamed`} WHERE id=${f.sources[0]!}`;
  const shared = await loadPool({ ...query, page: 2 });
  assert.equal(shared.facets?.sources.find((s) => s.id === f.sources[0])?.name, f.sources[0]);
  const own = await loadPool({ ...query, now: new Date() });
  assert.equal(own.facets?.sources.find((s) => s.id === f.sources[0])?.name, `${f.key}-renamed`);
  const lean = await loadPool({ ...query, lean: true });
  assert.equal(lean.facets, undefined);
  clearPoolSideCache();
  assert.equal((await loadPool(query)).facets?.sources.find((s) => s.id === f.sources[0])?.name, `${f.key}-renamed`);
});

test("the shared helper ends a value at its validity, the next release, a watermark change or a time before it", async () => {
  const cache = watermarkCache<number>({ watermark: readWatermark, ttlMs: 60_000, maxEntries: 10, maxRows: 100 });
  let computed = 0;
  const compute = (validUntil?: number) => async () => ({ value: ++computed, rows: 1, ...(validUntil ? { validUntil } : {}) });
  const t = Date.now(),
    key = `helper-${tag()}`;
  assert.equal(await cache.read(key, new Date(t), sql, compute(t + 1000)), 1);
  assert.equal(await cache.read(key, new Date(t + 999), sql, compute()), 1);
  assert.equal(await cache.read(key, new Date(t + 1000), sql, compute()), 2, "its own validity ends it");
  assert.equal(await cache.read(key, new Date(t + 999), sql, compute()), 3, "a request before the value's instant reads its own");
  await sql`UPDATE publication.read_watermarks SET version=version+1 WHERE lane='news'`;
  assert.equal(await cache.read(key, new Date(t + 999), sql, compute()), 4, "a watermark change ends it");
  // Concurrent identical reads share one computation.
  const [a, b] = await Promise.all([cache.read(`${key}-c`, new Date(t), sql, compute()), cache.read(`${key}-c`, new Date(t), sql, compute())]);
  assert.deepEqual([a, b], [5, 5]);
  // A held pick's release ends it, though nothing writes at that instant.
  const f = await fixture(1);
  await sql`UPDATE publications SET selected=true,selection_candidate=true,visible_after=${new Date(t + 30_000)} WHERE article_id=${f.ids[0]!}`;
  assert.equal(await cache.read(`${key}-r`, new Date(t), sql, compute()), 6);
  assert.equal(await cache.read(`${key}-r`, new Date(t + 29_999), sql, compute()), 6);
  assert.equal(await cache.read(`${key}-r`, new Date(t + 30_000), sql, compute()), 7);
});

test("a reader who joins a computation that fails computes for itself", async () => {
  const watermark = async () => ({ version: "1", releaseAt: Number.POSITIVE_INFINITY }),
    cache = watermarkCache<string>({ watermark, ttlMs: 60_000, maxEntries: 10, maxRows: 100 }),
    at = new Date();
  let fail!: (error: Error) => void;
  const started = new Promise<void>((resolve) => {
    const failing = () =>
      new Promise<never>((_, reject) => {
        fail = reject;
        resolve();
      });
    void assert.rejects(cache.read("all", at, sql, failing), /first failed/);
  });
  await started;
  const joined = cache.read("all", at, sql, async () => ({ value: "own", rows: 1 }));
  await new Promise(setImmediate); // The second reader now waits for the first.
  fail(new Error("first failed"));
  assert.equal(await joined, "own");
});

test("the shared helper keeps to its size limits", async () => {
  const cache = watermarkCache<string>({ watermark: readWatermark, ttlMs: 60_000, maxEntries: 2, maxRows: 10 });
  let computed = 0;
  const read = (key: string, rows: number) => cache.read(key, new Date(), sql, async () => ({ value: `${key}:${++computed}`, rows }));
  await read("a", 1);
  await read("b", 1);
  await read("c", 1); // a leaves: two entries at most
  assert.equal(await read("b", 1), "b:2");
  assert.equal(await read("a", 1), "a:4");
  assert.equal(await read("big", 11), "big:5");
  assert.equal(await read("big", 11), "big:6", "a value larger than the row limit is never kept");
});
