import { confirmGroupingFixture } from "./grouping-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { confirmedManualEdit } from "./confirmed-manual-fixture.ts";
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { CATEGORY_KEYS } from "@amp/contracts/taxonomy";
import { MCP_TOOL_NAMES } from "@amp/contracts/mcp";
import { CATEGORIES, CATEGORY_LABELS, ITEM_TYPES } from "@amp/industry/taxonomy";
import { MINING_CATEGORY_KEYS } from "@amp/contracts/mining-taxonomy";
import { SELECTION } from "@amp/industry/selection";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { PROMPT_VERSIONS } from "@amp/backend/editorial/analysis-versions";
import { promptVersionsFor } from "@amp/backend/editorial/analysis-layout";
import { analyzeArticle } from "@amp/backend/editorial/analyze-article";
import { configuredPromptVersion, promptVersion } from "@amp/backend/editorial/prompts";
import { UNDERSTAND_CONFIG } from "@amp/backend/editorial/writing";
import { normalizeTags } from "../packages/backend/src/editorial/vocabulary.ts";
import { publishArticle } from "@amp/backend/publication/publish";

import { stopBoss } from "@amp/backend/jobs/queue";
import { buildApp } from "./site-app.ts";
import { scoreAxes } from "./score-axes.ts";

const source = `mining-category-${tag()}`;
const app = await buildApp();
const provider = await stub((_hit, req) => {
  const { messages } = JSON.parse(req.body);
  const system = String(messages[0].content),
    user = String(messages.at(-1).content);
  const category = /CATEGORY=([a-z_-]+)/.exec(user)?.[1] ?? "invalid";
  const output = system.includes("范围预筛")
    ? { label: "PASS", reason: "合成矿业范围" }
    : system.includes("事件注意力评分器")
      ? scoreAxes(80)
      : system.includes("资料结构化助手")
        ? { category: category === "null" ? null : category, tags: [], subjects: [], fact: null }
        : {
            itemType: "policy_regulation",
            authorRole: "principal",
            tags: ["法规政策"],
            editorialJudgment: "原文说明了铜矿扩建工程的建设进度。",
            titleZh: `铜矿扩建 ${category}`,
            summaryZh: "合成矿业材料：项目公布扩建工程进度与设计产能，说明了施工范围。",
          };
  return { choices: [{ message: { content: JSON.stringify(output) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
});
for (const name of ["DASHSCOPE", "ZHIPU", "DEEPSEEK"]) {
  process.env[`${name}_BASE_URL`] = `${provider.url}/v1`;
  process.env[`${name}_API_KEY`] = "synthetic-test-key";
}
for (const model of ["qwen3.7-flash", "glm-5.3-flash-selection", "glm-5.3-flash", "deepseek-flash", "qwen3.8-flash"]) await installUsageFixtureForModel(model);
after(async () => {
  await app.close();
  await provider.close();
  await stopBoss();
  await closeDb();
});
const get = async (url: string) => {
  const res = await app.inject({ method: "GET", url });
  assert.equal(res.statusCode, 200, `${url}: ${res.body}`);
  return res;
};

test("actual classification, publication and public exits agree on nine keys and nullable unknowns", async () => {
  const score = readFileSync(new URL("../industry/prompts/selection-score.md", import.meta.url), "utf8");
  const understand = readFileSync(new URL("../industry/prompts/content-understanding.md", import.meta.url), "utf8");
  assert.deepEqual(
    ITEM_TYPES,
    CATEGORIES.map((category) => category.key),
  );
  // The public contract keeps its own copy (contracts do not depend on industry data): it must stay the same list.
  assert.deepEqual([...MINING_CATEGORY_KEYS], [...ITEM_TYPES]);
  for (const category of CATEGORIES) {
    const line = `- \`${category.key}\`：${category.label}`;
    assert.ok(score.includes(line), line);
    assert.ok(understand.includes(line), line);
  }
  // The weight table lives in code (industry/selection.ts); the prompt only defines types and axes.
  assert.deepEqual(Object.keys(SELECTION.weights), [...ITEM_TYPES]);
  for (const row of Object.values(SELECTION.weights))
    assert.equal(
      row.reduce((sum, value) => sum + value, 0),
      10,
    );
  // The per-step layout (ANALYSIS_PROMPT_LAYOUT=separate; these tests' layout, tests/setup.ts).
  const separate = promptVersionsFor("separate");
  assert.equal(PROMPT_VERSIONS.prefilter, separate.prefilter);
  assert.equal(separate.prefilter, "prefilter@f1a5eca242");
  assert.equal(
    separate.score,
    "selection-score@9881743a29+weights@20542a669a",
    "axis output with code weights over the re-cut nine types (Owner 2026-11-05, ADR-0031); production still waits for SELECTION_CONFIRMED_VERSION",
  );
  assert.equal(separate.understand, configuredPromptVersion("understand", UNDERSTAND_CONFIG));
  assert.notEqual(separate.structure, promptVersion("structure"));
  // The production default (ANALYSIS_PROMPT_LAYOUT=shared): the same rules in one shared system prompt, its own versions.
  const shared = promptVersionsFor("shared");
  assert.equal(shared.prefilter, "prefilter-shared@ad2688121e");
  assert.equal(
    shared.score,
    "selection-score-shared@868be169a7+weights@20542a669a",
    "the score rules as the shared layout sends them (recorded on receipts); SELECTION_CONFIRMED_VERSION names the score standard instead (TASK-0710)",
  );
  for (const step of Object.keys(shared) as Array<keyof typeof shared>) assert.notEqual(shared[step], separate[step], step);
  assert.deepEqual(normalizeTags([]), []);
  assert.deepEqual(normalizeTags(["模型发布", "其他", "invalid"]), []);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,site_fulltext,syndicate_fulltext,next_fetch_at)
    VALUES (${source},'Synthetic mining','rss','T1','editorial',true,true,'2100-01-01')`;
  await ensureModelSourceFixture(source, ["https://example.com/source"]);
  const cursors = new Map<string, string>();
  for (const fields of ["default", "minimal"]) cursors.set(fields, (await get(`/api/v1/selected/snapshot?fields=${fields}`)).json().cursor);
  const ids = new Map<string, string>();
  for (const value of [...CATEGORY_KEYS, "ai-models", "invalid", "null"]) {
    const category = CATEGORY_KEYS.find((key) => key === value) ?? null;
    const { articleId: id } = await upsertMaterial({
      sourceId: source,
      url: `https://example.com/${source}/${value}`,
      title: `铜矿扩建 CATEGORY=${value}`,
      bodyText: `CATEGORY=${value} 铜矿扩建工程公布建设进展、设计产能与施工范围。`.repeat(10),
      bodyStatus: "ok",
      language: "zh",
      via: "fetch",
      publishedAt: new Date(),
    });
    ids.set(value, id);
    const analysed = await analyzeArticle(id);
    assert.equal(analysed!.output!.category, category);
    assert.deepEqual(analysed!.output!.tags, category ? [CATEGORY_LABELS[category]] : [], "writing tags cannot overwrite structure");
    await confirmGroupingFixture(id);
    await publishArticle(id, { releasedAt: new Date(Date.now() - 1000) });
    assert.equal((await get(`/api/site/items/${id}`)).json().category, category);
    assert.equal((await get("/api/v1/items?mode=all&limit=100")).json().items.find((item: { id: string }) => item.id === id).category, category);
    if (category) {
      assert.ok((await get(`/api/site/pool?category=${category}`)).body.includes(id));
      const feed = await get(`/feed/category/${category}.xml`);
      assert.ok(feed.body.includes(id) && feed.body.includes(CATEGORY_LABELS[category]));
      const res = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { accept: "application/json, text/event-stream" },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: MCP_TOOL_NAMES.latest, arguments: { category, mode: "all" } } },
      });
      assert.equal(res.statusCode, 200);
      assert.ok(res.body.includes(id) && res.body.includes(category));
    }
  }
  // The raw legacy analysis/ledger are immutable historical evidence; normalize only the exit.
  const id = ids.get("ai-models")!;
  await sql`UPDATE publications SET category='ai-models' WHERE article_id=${id}`;
  await sql`UPDATE selected_ledger SET payload=jsonb_set(payload,'{category}','"ai-models"'::jsonb) WHERE article_id=${id} AND op='upsert'`;
  for (const fields of ["default", "minimal"]) {
    const snapshot = (await get(`/api/v1/selected/snapshot?fields=${fields}&limit=1000`)).json();
    assert.equal(snapshot.items.find((item: { id: string }) => item.id === id).category, null);
    const changes = (await get(`/api/v1/selected/changes?cursor=${cursors.get(fields)}&limit=100`)).json();
    assert.equal(changes.changes.find((entry: { item?: { id: string } }) => entry.item?.id === id).item.category, null);
  }
  assert.equal((await get(`/api/site/items/${id}`)).json().category, null);
  assert.equal((await sql`SELECT payload->>'category' AS category FROM selected_ledger WHERE article_id=${id} AND op='upsert'`)[0].category, "ai-models");
  const chosen = ids.get(CATEGORY_KEYS[0])!;
  await confirmedManualEdit(chosen, { fields: { category: null }, reason: "证据不足", version: 0 }, "synthetic");
  assert.equal((await get(`/api/site/items/${chosen}`)).json().category, null);
  await assert.rejects(confirmedManualEdit(chosen, { fields: { category: "tip" }, reason: "旧键", version: 1 }, "synthetic"));
  for (const url of ["/api/site/pool?category=tip", "/api/v1/items?category=tip", "/feed/category/tip.xml"])
    assert.ok([400, 404].includes((await app.inject({ method: "GET", url })).statusCode));
});
