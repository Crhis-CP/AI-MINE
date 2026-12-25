import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { randomUUID } from "node:crypto";
import { closeDb, sql } from "@amp/backend/db";
import { loadPool } from "@amp/backend/publication/pool";
import { promptVersion } from "../packages/backend/src/editorial/prompts.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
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
  return { key, groupId, ids, sources };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds every list computation at its first read of the report-group table until the returned release is called. */
async function holdComputations() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const ready = new Promise<void>((resolve) => (locked = resolve));
  const holder = sql.begin(async (tx) => {
    await tx`LOCK TABLE publication.report_group_members IN ACCESS EXCLUSIVE MODE`;
    locked();
    await released;
  });
  await ready;
  return async () => {
    release();
    await holder;
  };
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

test("a request arriving after a release does not take a list still being computed for before it", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  const releaseAt = Date.now() + 600;
  await sql`UPDATE publications SET selected=true,selection_candidate=true,visible_after=${new Date(releaseAt)} WHERE article_id=${f.ids[2]!}`;
  const release = await holdComputations();
  const before = loadPool(query); // computed for an instant before the release, held mid-computation
  await wait(Math.max(0, releaseAt - Date.now()) + 200);
  const after = loadPool(query); // same scope and watermark, but its own instant is past the release
  await wait(100);
  await release();
  assert.equal((await before).total, 1);
  assert.equal((await after).total, 2);
});

test("a shared list ends when a member's source permission expires, before the shared list would expire", async () => {
  const f = await fixture(),
    query = { ...filters, tag: f.key };
  const current = (await readCurrentSourcePolicy(f.sources[1]!))!;
  const until = new Date(Date.now() + 700).toISOString();
  // An owner declaration never expires by itself; a licence with an end date does.
  const policy = {
    ...structuredClone(current),
    permission_version: current.permission_version + 1,
    expires_at: until,
    evidence: current.evidence.map((e) => ({ ...e, kind: "open_license" as const, url: "https://example.invalid/licence", valid_until: until })),
  };
  await saveSourcePolicy(f.sources[1]!, { policy, expectedVersion: current.permission_version, reason: "Synthetic expiring permission" }, "test");
  // The pair needs its member's current permission version to stand: rebind the member to the new version.
  await sql`UPDATE publication.report_group_members SET article_binding=jsonb_set(article_binding,'{permissionVersion}',to_jsonb(${policy.permission_version}::int))
    WHERE article_id=${f.ids[1]!}`;
  const grouped = await loadPool(query);
  assert.equal(grouped.total, 2, "the pair stands while both permissions hold");
  await wait(900);
  assert.equal((await loadPool(query)).total, 3, "an expired permission splits the pair without waiting for the shared list");
});
