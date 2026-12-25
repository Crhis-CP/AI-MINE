// The category re-cut (ADR-0031, Owner 2026-11-05): nine classes cut by article volume replace the ADR-0022 nine.
// Retired keys still work in links, feeds and the public API and are answered with the new classes; an item analysed
// under a retired key is published with its successor (or without a category for 企业与项目, which split in two) and
// leads its tags with the current category name.
import { confirmedManualEdit } from "./confirmed-manual-fixture.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { scopeOutput, scopeReceipt, scopeVersion } from "./scope-fixture.ts";
import { stub, tag } from "./setup.ts";
import { buildApp } from "./site-app.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { upsertMaterial } from "@amp/backend/content/materials";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { loadPool } from "@amp/backend/publication/pool";
import { publishArticle } from "@amp/backend/publication/publish";

const T = tag();
const SOURCE = `test-category-recut-${T}`;
// The body names the metals the analyses tag: company and mineral tags must be in the material (TASK-0584).
const BODY = "合成的矿业稿件正文，涉及铜矿、锂矿和金矿，用于检验分类重切以后，旧分类的稿件在网站上显示新分类，内容足够长。".repeat(3);

let structureCalls = 0;
const provider = await stub((_hit, req) => {
  const { messages } = JSON.parse(req.body);
  const system = String(messages[0].content),
    user = String(messages.at(-1).content);
  if (!system.includes("资料结构化助手")) throw new Error("only the structure step may be asked");
  structureCalls += 1;
  const marker = /MARK=([a-z_]+)/.exec(user)?.[1] ?? "none";
  // MARK=cutoff: an answer cut off at the length limit (the case that stopped the production run on 2026-11-06).
  if (marker === "cutoff")
    return {
      choices: [{ message: { content: '{"scope":"single","category":' }, finish_reason: "length" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
  const output = { scope: "single", category: marker === "none" ? null : marker, tags: [], subjects: [], fact: null };
  return { choices: [{ message: { content: JSON.stringify(output) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
});
for (const name of ["DASHSCOPE", "ZHIPU", "DEEPSEEK"]) {
  process.env[`${name}_BASE_URL`] = `${provider.url}/v1`;
  process.env[`${name}_API_KEY`] = "synthetic-test-key";
}
for (const model of ["qwen3.8-flash", "deepseek-flash"]) await installUsageFixtureForModel(model);
const app = await buildApp();

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, syndicate_fulltext, next_fetch_at)
    VALUES (${SOURCE}, '分类重切测试', 'rss', 'T1', 'editorial', true, true, '2100-01-01')`;
  await ensureModelSourceFixture(SOURCE, ["https://example.com/source"]);
});
after(async () => {
  await app.close();
  await provider.close();
  await stopBoss();
  await closeDb();
});

let n = 0;
/** A Chinese item with a complete judgement under the given (possibly retired) category, then published. */
async function analysed(category: string | null, tags: string[], mark = "none"): Promise<string> {
  n += 1;
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE,
    url: `https://example.com/${SOURCE}/${n}`,
    title: `合成稿件${n} MARK=${mark} ${T}`,
    bodyText: `MARK=${mark} ${BODY}`,
    bodyHtml: `<p>MARK=${mark} ${BODY}</p>`,
    language: "zh-CN",
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date(),
  });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, tags, title_zh, summary_zh, reason_zh, score, selected, prompt_version, receipt_ids, output)
    VALUES (${articleId}, 1, 'rule', 'pass', ${category}, ${tags}, ${`合成标题${n} ${T}`}, ${`合成导读${n}，说明一座矿山的情况。`}, '理由', 40, false,
      ${scopeVersion}, ${[await scopeReceipt(articleId)]}, ${sql.json({ ...scopeOutput, scores: [40], threshold: 62 })})`;
  await publishArticle(articleId, { releasedAt: new Date(Date.now() - 1000) });
  return articleId;
}
const published = async (id: string) =>
  (await sql<{ category: string | null; tags: string[] }[]>`SELECT category, tags FROM publications WHERE article_id = ${id}`)[0]!;
const judgement = async (id: string) =>
  (
    await sql<{ category: string | null; tags: string[]; output: Record<string, unknown> }[]>`
      SELECT category, tags, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`
  )[0]!;
const pooled = async (category: string) => (await loadPool({ channel: "all", category, tag: null, topicTags: null } as never)).items.map((i) => i.id);
const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
  return res;
};

test("an item analysed under a retired key is published with its successor and the current category name", async () => {
  const safety = await analysed("safety_incident", ["矿山安全", "铜", "人身与生产安全"]);
  const market = await analysed("commodity_market", ["商品与市场", "锂"]);
  const split = await analysed("company_project", ["企业与项目", "金"]);
  assert.deepEqual(await published(safety), { category: "safety_environment", tags: ["安全环境", "铜"] });
  assert.deepEqual(await published(market), { category: "commodity_market", tags: ["市场价格", "锂"] }, "a kept key shows its new name");
  assert.deepEqual(await published(split), { category: null, tags: ["金"] }, "企业与项目 has no single successor: no category until reclassified");
  assert.equal((await judgement(safety)).category, "safety_incident", "publishing does not rewrite the private judgement");
  assert.ok((await pooled("safety_environment")).includes(safety));

  const manual = await analysed("safety_incident", ["矿山安全"]);
  await confirmedManualEdit(manual, { fields: { tags: ["矿山安全", "人工标签"] }, reason: "合成：人工改标签", version: 0 }, "test");
  assert.deepEqual((await published(manual)).tags, ["矿山安全", "人工标签"], "tags set by hand stay as they are");
});

test("old category links, feeds and API filters keep working and answer with the new classes", async () => {
  const esg = await analysed("safety_environment", ["安全环境"]);
  const ops = await analysed("operations_output", ["生产经营"]);
  const project = await analysed("project_development", ["项目建设"]);
  const pool = (await get("/api/site/pool?category=esg_community_labor")).json();
  assert.equal(pool.filters.category, "safety_environment", "a retired key with one successor becomes it");
  assert.ok(pool.items.some((i: { id: string }) => i.id === esg));
  const both = (await get("/api/site/pool?category=company_project")).json();
  assert.equal(both.filters.category, "company_project", "企业与项目 filters both of its successors");
  const ids = both.items.map((i: { id: string }) => i.id);
  assert.ok(ids.includes(ops) && ids.includes(project) && !ids.includes(esg));
  assert.ok(both.items.every((i: { category: string | null }) => i.category === "operations_output" || i.category === "project_development"));
  const v1 = (await get("/api/v1/items?mode=all&category=safety_incident&limit=100")).json();
  assert.equal(v1.query.category, "safety_environment");
  assert.ok(v1.items.some((i: { id: string; category: string }) => i.id === esg && i.category === "safety_environment"));
  const v3 = (await get("/api/v3/items?category=esg_community_labor")).json();
  assert.ok(v3.items.some((i: { id: string; category: { code: string; label: string } }) => i.id === esg && i.category.code === "safety_environment"));
  assert.ok(v3.items.every((i: { category: { code: string } | null }) => i.category?.code === "safety_environment"));
  const feed = await get("/feed/category/company_project.xml");
  assert.match(feed.body, /生产经营、项目建设/);
  assert.match((await get("/feed/category/events_opinion.xml")).body, /会议观点/);
  for (const url of ["/api/site/pool?category=tip", "/api/v1/items?category=company", "/feed/category/opinion.xml"])
    assert.ok([400, 404].includes((await app.inject({ method: "GET", url })).statusCode), url);
});
