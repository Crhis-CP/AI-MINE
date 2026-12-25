// News full text and its Chinese translation on our own pages (TASK-0569; Owner 2026-11-07, DEC-78补充·新闻原文全文与中文译文).
// Opening a source is a permission edit; closing it withdraws the text and its translation. Translation covers every
// admitted public item: selected at once, the rest when a reader opens them.
import { completeMaterialGrouping } from "../packages/backend/src/content/grouping.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { scopeVersion, scopeOutput, scopeReceipt } from "./scope-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { sourcePolicyExample } from "./permission-fixture.ts";
import { tag, stub } from "./setup.ts";
import { runBodyTranslation } from "../packages/backend/src/editorial/translation-runtime.ts";
import { TRANSLATION_MANIFEST_FORMAT } from "../packages/backend/src/editorial/translation-readiness.ts";
import { promptVersion, promptText } from "@amp/backend/editorial/prompts";
import { translatePending } from "@amp/backend/editorial/translate";
import { openedItems } from "../packages/backend/src/visits/count.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { saveSourcePolicy, updateSource } from "@amp/backend/admin/sources";
import { upsertMaterial } from "@amp/backend/content/materials";
import { stopBoss } from "@amp/backend/jobs/queue";
import { publishArticle, republishSource } from "@amp/backend/publication/publish";
import { machineItemDetail } from "@amp/backend/publication/detail";
import { SOURCE_PURPOSES } from "@amp/contracts/source-policy";
import { buildApp } from "./site-app.ts";
import { translationAnswer } from "./translation-stub.ts";

const T = tag();
const ACTOR = "ops:news-fulltext-test";
const provider = await stub((_hit, req) => {
  const content = translationAnswer(req.body, (text) => `${[...text.matchAll(/⟦\d+⟧/g)].map((m) => m[0]).join(" ")} 合成中文译文 ZH-${T}`);
  return {
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
});
process.env.DEEPSEEK_BASE_URL = `${provider.url}/v1`;
process.env.DEEPSEEK_API_KEY = "synthetic-news-fulltext-fixture";
const app = await buildApp();

const scope = { hosts: ["example.com"], path_prefixes: ["/"], document_types: [], excluded_content: [] };
/** A policy like the one intake writes: every purpose declared by the Owner, full text and translation as given. */
function policy(sourceId: string, fulltext: "allow" | "deny") {
  return {
    ...structuredClone(sourcePolicyExample),
    source_id: sourceId,
    scope,
    evidence: sourcePolicyExample.evidence.map((e) => ({ ...e, scope })),
    permissions: Object.fromEntries(SOURCE_PURPOSES.map((p) => [p, p === "public_original_fulltext" || p === "public_translation" ? fulltext : "allow"])),
  };
}
async function source(id: string, opts: { lane?: "news" | "policy"; mode?: string; fulltext: boolean }) {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at, lane)
    VALUES (${id}, ${`合成来源 ${id}`}, 'rss', 'T1', ${opts.mode ?? "editorial"}, ${opts.fulltext}, false, '2100-01-01', ${opts.lane ?? "news"})`;
  await saveSourcePolicy(id, { policy: policy(id, opts.fulltext ? "allow" : "deny"), expectedVersion: null, reason: "synthetic intake policy" }, "test");
}
const version = async (id: string) => ((await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id=${id}`)[0]!.updated_at as Date).toISOString();

let n = 0;
async function article(sourceId: string, opts: { language?: string; selected?: boolean; daysAgo?: number } = {}) {
  await ensureModelSourceFixture(sourceId, ["https://example.com/source"]);
  n += 1;
  const body = `BODY-${T}-${n} copper project text. `.repeat(20);
  const { articleId } = await upsertMaterial({
    sourceId,
    url: `https://example.com/${T}-${n}`,
    title: `Copper ${n}`,
    bodyText: body,
    bodyHtml: `<p>${body}</p>`,
    language: opts.language ?? "en",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date(Date.now() - (opts.daysAgo ?? 0) * 86_400_000),
  });
  if (opts.daysAgo) await sql`UPDATE articles SET discovered_at = now() - make_interval(days => ${opts.daysAgo}) WHERE id=${articleId}`;
  const selected = opts.selected ?? true;
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh, reason_zh, score, selected, prompt_version, receipt_ids, output)
    VALUES (${articleId}, 1, 'rule', 'pass', 'project_development', ${`铜矿标题${n}-${T}`}, ${`合成导读 GUIDE-${n}-${T}`}, '理由', ${selected ? 90 : 40}, ${selected},
      ${scopeVersion}, ${[await scopeReceipt(articleId)]}, ${sql.json(scopeOutput)})`;
  await completeMaterialGrouping(articleId, 1, { addsValue: selected, reason: "合成归组" }, null);
  return articleId;
}
async function translate(id: string) {
  const v = promptVersion("translate-body");
  const result = await runBodyTranslation(id, {
    id: `${TRANSLATION_MANIFEST_FORMAT}:${v}`,
    model: "deepseek-flash",
    promptVersion: v,
    system: promptText("translate-body"),
  });
  assert.equal(result.status, "translated");
}
const released = () => ({ releasedAt: new Date(Date.now() - 60_000) });
const detail = async (path: string) => {
  const res = await app.inject({ method: "GET", url: path });
  return { status: res.statusCode, json: res.statusCode === 200 ? res.json() : null };
};
const jobs = (id: string) =>
  sql<{ singleton_key: string; priority: number; start_after: Date }[]>`
    SELECT singleton_key, priority, start_after FROM pgboss.job WHERE name='content.translate' AND data->>'articleId'=${id} ORDER BY created_on`;

before(async () => {
  await installUsageFixtureForModel("deepseek-flash");
});
after(async () => {
  await app.close();
  await provider.close();
  await stopBoss();
  await closeDb();
});

test("full text allowed for a source reaches its page, never the machine exits; closing it again withdraws text and translation", async () => {
  const A = `nf-open-${T}`;
  await source(A, { fulltext: false });
  const item = await article(A);
  await publishArticle(item, released());
  const restricted = (await detail(`/api/site/items/${item}`)).json;
  assert.equal(restricted.readingState, "restricted");
  assert.equal(restricted.body, null);
  assert.match(restricted.summary, /合成导读/, "the AI guide is there either way");

  // The switch alone does not open it: the permission record comes first, with its grounds.
  const open = async () => updateSource(A, { patch: { site_fulltext: true }, version: await version(A), reason: "合成：来源方同意" }, ACTOR);
  await assert.rejects(open, /须正式编辑权限/);
  await saveSourcePolicy(A, { policy: { ...policy(A, "allow"), permission_version: 2 }, expectedVersion: 1, reason: "合成：来源方同意" }, ACTOR);
  await open();
  const opened = (await readCurrentSourcePolicy(A))!;
  assert.equal(opened.permissions.public_original_fulltext, "allow");
  assert.equal(opened.permissions.public_translation, "allow");
  const [queued] = await sql<{ value: { status: string } }[]>`SELECT value FROM settings WHERE key=${`republish.source:${A}`}`;
  assert.equal(queued?.value.status, "queued", "the source's articles are republished");

  // Republished: the body is now readable on our page, the original while the translation is made.
  await republishSource(A);
  const pending = (await detail(`/api/site/items/${item}`)).json;
  assert.equal(pending.readingState, "pending");
  assert.equal(pending.bodyLanguage, "original");
  assert.equal(pending.hasTranslation, false);
  assert.match(pending.body.original, new RegExp(`BODY-${T}`));
  assert.match(pending.summary, /合成导读/);
  await translate(item);
  await publishArticle(item, released());
  const available = (await detail(`/api/site/items/${item}`)).json;
  assert.equal(available.readingState, "available");
  assert.equal(available.bodyLanguage, "zh");
  assert.equal(available.hasTranslation, true);
  assert.match(available.body.zh, new RegExp(`ZH-${T}`));
  assert.equal(available.body.complete, true);
  const original = (await detail(`/api/site/items/${item}/original`)).json;
  assert.match(original.body.original, new RegExp(`BODY-${T}`));
  // Machine exits still carry no full text: redistribution is a separate, closed permission.
  const machine = (await machineItemDetail(item))!;
  assert.equal(machine.item.body, null);
  assert.equal(machine.reading.redistribution, "restricted");
  const feed = (await app.inject({ method: "GET", url: "/feed/full.xml" })).body;
  assert.ok(!feed.includes(`BODY-${T}`) && !feed.includes(`ZH-${T}`), "the full feed carries neither the original nor the translation");

  await updateSource(A, { patch: { site_fulltext: false }, version: await version(A), reason: "来源方异议" }, "fixture-owner");
  const closed = (await readCurrentSourcePolicy(A))!;
  assert.equal(closed.permissions.public_original_fulltext, "deny");
  assert.equal(closed.permissions.public_translation, "deny");
  await republishSource(A);
  const withdrawn = (await detail(`/api/site/items/${item}`)).json;
  assert.equal(withdrawn.readingState, "restricted");
  assert.equal(withdrawn.body, null);
  assert.equal((await detail(`/api/site/items/${item}/original`)).json.body, null);
});

test("translation covers every admitted public item: selected at once, the rest once a reader opens them", async () => {
  const S = `nf-translate-${T}`;
  await source(S, { fulltext: true });
  const selected = await article(S);
  const later = await article(S, { selected: false });
  const chinese = await article(S, { language: "zh-CN", selected: false });
  const old = await article(S, { selected: false, daysAgo: 10 });
  const ancient = await article(S, { selected: false, daysAgo: 120 });
  for (const id of [selected, later, chinese, old, ancient]) await publishArticle(id, released());
  const visibility = await sql<{ article_id: string; visibility: string; selected: boolean; eligible: boolean }[]>`
    SELECT article_id,visibility,selected,eligible FROM publications WHERE article_id=ANY(${[selected, later, chinese, old]}::text[])`;
  for (const row of visibility) assert.equal(row.visibility, "public", JSON.stringify(row));
  assert.equal(visibility.find((r) => r.article_id === selected)!.selected, true);
  assert.equal(visibility.find((r) => r.article_id === later)!.selected, false);

  assert.deepEqual(
    (await jobs(selected)).map((j) => [j.singleton_key, j.priority]),
    [[selected, 0]],
    "a selected item is queued at once, as before",
  );
  // TASK-0769: about two in three non-selected items were never opened, so none is translated up front.
  assert.equal((await jobs(later)).length, 0, "a non-selected item waits for a reader");
  assert.equal((await jobs(chinese)).length, 0, "a Chinese original is not translated");
  assert.equal((await jobs(old)).length, 0, "republishing an older item does not queue paid work on its own");
  await translatePending({ limit: 1000 });
  assert.equal((await jobs(later)).length, 0, "the cron repair does not start what no reader asked for");

  // The non-selected page shows the original with the translation pending; the guide is unchanged.
  const page = (await detail(`/api/site/items/${later}`)).json;
  assert.equal(page.readingState, "pending");
  assert.equal(page.bodyLanguage, "original");
  assert.match(page.summary, /合成导读/);
  const native = (await detail(`/api/site/items/${chinese}`)).json;
  assert.equal(native.readingState, "available");
  assert.equal(native.body.zhKind, "original");
  assert.equal(native.hasTranslation, false);

  // Readers open the items (first-party page views): the minute job asks once for each that still needs a
  // translation, ahead of the backlog; asking again within the hour queues nothing more.
  await sql`INSERT INTO ops.visit_pages(day, path, route, views)
    SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date, '/items/' || id, '/items/:id', 1 FROM unnest(${[later, old, ancient, chinese, selected]}::text[]) AS id
    ON CONFLICT (day, path) DO UPDATE SET views = ops.visit_pages.views + 1`;
  const mine = [later, old, ancient, chinese, selected];
  const opened = (await openedItems()).filter((id) => mine.includes(id));
  assert.deepEqual(opened.sort(), [...mine].sort());
  assert.equal((await translatePending({ opened })).enqueued, 2);
  assert.equal((await translatePending({ opened })).enqueued, 0, "one job per item per hour");
  assert.deepEqual(
    (await jobs(later)).map((j) => [j.singleton_key, j.priority]),
    [[`demand:${later}`, 0]],
    "an opened item is queued once at the selected priority",
  );
  assert.equal((await sql<{ data: { onDemand?: boolean } }[]>`SELECT data FROM pgboss.job WHERE singleton_key=${`demand:${later}`}`)[0]!.data.onDemand, true);
  assert.deepEqual(
    (await jobs(old)).map((j) => j.singleton_key),
    [`demand:${old}`],
    "an older item inside the ninety days too",
  );
  assert.equal((await jobs(ancient)).length, 0, "past ninety days nothing is queued");
  assert.equal((await jobs(chinese)).length, 0, "a Chinese original needs none");
  assert.deepEqual(
    (await jobs(selected)).map((j) => j.singleton_key),
    [selected],
    "a selected item keeps its publication job",
  );
  // pg-boss throttles by clock-hour slot: once the job's slot is the previous hour, the item may be asked again.
  await sql`UPDATE pgboss.job SET state='completed', singleton_on = singleton_on - interval '1 hour' WHERE singleton_key=${`demand:${old}`}`;
  assert.equal((await translatePending({ opened: [old] })).enqueued, 1, "the next slot asks again");
  assert.equal((await translatePending({ opened: [old] })).enqueued, 0);

  // Items that stay due without being queued never keep a later opening out: ids are scanned `limit` at a time.
  const extra = [await article(S, { selected: false }), await article(S, { selected: false }), await article(S, { selected: false })];
  for (const id of extra) await publishArticle(id, released());
  const [first, second, third] = [...extra].sort();
  assert.equal((await translatePending({ opened: [first!, second!] })).enqueued, 2);
  const chunked = await translatePending({ opened: [first!, second!, third!], limit: 2 });
  assert.equal(chunked.enqueued, 1, "the third opening is queued although the first two fill a page");
  assert.equal(chunked.done, true);
  assert.deepEqual(
    (await jobs(third!)).map((j) => j.singleton_key),
    [`demand:${third}`],
  );

  // All chunks share one time budget. A synthetic clock moves one millisecond each time the scan reads it: a run that
  // runs out of time returns where it got to and the next run goes on after it; a chunk cut short is read again.
  const late = [await article(S, { selected: false }), await article(S, { selected: false }), await article(S, { selected: false })];
  for (const id of late) await publishArticle(id, released());
  const [l1, l2] = [...late].sort() as [string, string, string];
  let t = 0;
  const clock = () => ++t;
  const run1 = await translatePending({ opened: late, limit: 1, budgetMs: 3, clock });
  assert.deepEqual([run1.enqueued, run1.done, run1.cursor.afterId], [1, false, l1], "out of time after the first chunk");
  const run2 = await translatePending({ opened: late, limit: 1, budgetMs: 3, clock, afterId: run1.cursor.afterId });
  assert.deepEqual([run2.enqueued, run2.done, run2.cursor.afterId], [1, false, l2]);
  const run3 = await translatePending({ opened: late, limit: 1, budgetMs: 3, clock, afterId: run2.cursor.afterId });
  assert.deepEqual([run3.enqueued, run3.done, run3.cursor.afterId], [1, true, null]);
  for (const id of late)
    assert.deepEqual(
      (await jobs(id)).map((j) => j.singleton_key),
      [`demand:${id}`],
      "each opened item queued once",
    );
  // A chunk of two cut short after its first item: the next run, with the same budget, goes on after it.
  const more = [await article(S, { selected: false }), await article(S, { selected: false })];
  for (const id of more) await publishArticle(id, released());
  const [m1, m2] = [...more].sort() as [string, string];
  const cut = await translatePending({ opened: more, limit: 2, budgetMs: 3, clock });
  assert.deepEqual([cut.enqueued, cut.done, cut.cursor.afterId], [1, false, m1]);
  assert.equal((await jobs(m1)).length, 1);
  assert.equal((await jobs(m2)).length, 0);
  const rest = await translatePending({ opened: more, limit: 2, budgetMs: 3, clock, afterId: cut.cursor.afterId });
  assert.deepEqual([rest.enqueued, rest.done], [1, true]);
  assert.equal((await jobs(m1)).length, 1, "not queued twice");

  // A complete translation of the current text is not asked for again, even in the next hour.
  await sql`INSERT INTO translations (article_id, lang, revision, body_html, complete, origin)
    VALUES (${later}, 'zh', 1, '<p>合成译文</p>', true, 'model') ON CONFLICT (article_id, lang) DO UPDATE SET complete=true, revision=1`;
  await sql`DELETE FROM pgboss.job WHERE name='content.translate' AND singleton_key=${`demand:${later}`}`;
  assert.equal((await translatePending({ opened: [later] })).enqueued, 0);
});
