import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { confirmedManualEdit } from "./confirmed-manual-fixture.ts";
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { upsertMaterial } from "@amp/backend/content/materials";
import { analyzePromptVersion } from "@amp/backend/editorial/analyze";
import { analyzeArticle } from "@amp/backend/editorial/analyze-article";
import { setVisibility } from "@amp/backend/admin/content";
import { stopBoss } from "@amp/backend/jobs/queue";
import { prepareGeographyBackfill } from "@amp/backend/jobs/content";
import { loadPool } from "@amp/backend/publication/pool";
import { loadTimeline } from "@amp/backend/publication/timeline";
import { queryNewsMap } from "@amp/backend/site/stats";
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { currentNewsJurisdictionCounts } from "../packages/backend/src/publication/news-geography.ts";
import {
  validateGeography,
  geographyMaterial,
  geographyRecipe,
  compatibleGeographyRecipes,
  needsGeographyAnalysis,
  readAnalyzedGeography,
} from "../packages/backend/src/editorial/geography.ts";
import { publicItemMetadata } from "@amp/backend/publication/detail";
import { buildApp } from "./site-app.ts";
import { publicRoleFixture } from "./public-role-fixture.ts";
import { installModules, serverModules } from "@amp/backend/modules";
import { publishJudged } from "./judgement-fixture.ts";

const app = await buildApp(),
  requests: { system: string; user: string }[] = [];
const provider = await stub((_hit, req) => {
  const body = JSON.parse(req.body),
    system = body.messages[0]?.role === "system" ? body.messages[0].content : "",
    user = body.messages.at(-1).content;
  requests.push({ system, user });
  let output: unknown;
  if (system.includes("资料结构化助手")) {
    const input = JSON.parse(user),
      segment = input.segments.find((s: { id: string }) => s.id === "body_head");
    const province = segment.text.includes("British Columbia");
    output = {
      category: "mineral-development",
      tags: [],
      subjects: [],
      fact: null,
      geography: {
        status: "identified",
        primary: province ? "CA" : "AR",
        assignments: [
          {
            code: province ? "CA" : "AR",
            role: "event_location",
            mention: province ? "British Columbia" : "阿根廷",
            segment: "body_head",
            quote: segment.text,
          },
        ],
        reason: "原文明确矿区所在地",
      },
    };
  } else if (system.includes("宽召回")) output = { label: "PASS", reason: "合成矿业消息" };
  else output = "title_zh: 合成矿山项目动态\nsummary_zh: 这是合成测试矿山项目的完整中文导读，仅用于本地验证。\nbody_zh: ";
  return {
    choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 10 },
  };
});
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "unchanged-synthetic-model",
  PREFILTER_MODEL: "default",
  STRUCTURE_MODEL: "default",
  SUMMARIZE_MODEL: "default",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default");
after(async () => {
  await app.close();
  await provider.close();
  await stopBoss();
  await closeDb();
});
const material = (body: string) => ({ title: "合成矿业消息", bodyText: body, excerpt: null, bodyStatus: "ok" });
const assignment = (code: string, mention: string, quote: string, role = "event_location") => ({ code, mention, quote, role, segment: "body_head" });
const candidate = (assignments: unknown[], status = "identified") => ({ status, primary: null, assignments, reason: "合成原文作用关系" });
test("explicit unambiguous province evidence keeps all actual project countries without promoting headquarters", () => {
  const body =
    "A copper project expanded in British Columbia. Output rose in Northern Territory and New South Wales. A permit changed in Catamarca. Headquarters are in Salta.";
  const result = validateGeography(
    candidate([
      assignment("CA", "British Columbia", body),
      assignment("AU", "Northern Territory", body),
      assignment("AU", "New South Wales", body),
      assignment("AR", "Catamarca", body),
      assignment("AR", "Salta", body, "headquarters"),
    ]),
    material(body),
  );
  assert.deepEqual(new Set(result.codes), new Set(["CA", "AU", "AR"]));
  assert.equal(result.state, "identified");
  const hq = validateGeography(candidate([assignment("AR", "Salta", body, "headquarters")]), material(body));
  assert.deepEqual(hq.codes, []);
  assert.deepEqual(validateGeography(candidate([assignment("CA", "Catamarca", body)]), material(body)).codes, []);
  assert.deepEqual(validateGeography(candidate([assignment("AR", "San Juan", "Project in San Juan")]), material("Project in San Juan")).codes, []);
});

test("Argentina province aliases support their own subdivision and the existing country assignment", () => {
  for (const [code, names] of [
    ["AR-A", ["Salta", "萨尔塔", "萨尔塔省"]],
    ["AR-Y", ["Jujuy", "胡胡伊", "胡胡伊省"]],
    ["AR-K", ["Catamarca", "卡塔马卡", "卡塔马卡省"]],
    ["AR-M", ["Mendoza", "门多萨", "门多萨省"]],
  ] as const)
    for (const name of names) {
      const body = `Project in ${name}.`;
      assert.deepEqual(validateGeography(candidate([assignment(code, name, body)]), material(body)).codes, [code]);
      assert.deepEqual(validateGeography(candidate([assignment("AR", name, body)]), material(body)).codes, ["AR"]);
    }
});

test("Argentina country assignments accept a short province mention inside its full Chinese name", () => {
  for (const name of ["萨尔塔", "胡胡伊", "卡塔马卡"]) {
    const body = `${name}省矿区获批。`;
    assert.deepEqual(validateGeography(candidate([assignment("AR", name, body)]), material(body)).codes, ["AR"]);
  }
});

test("San Juan and Santa Cruz require Argentina to be chosen and never infer it from their names", () => {
  for (const [code, name] of [
    ["AR-J", "San Juan"],
    ["AR-Z", "Santa Cruz"],
    ["AR-J", "圣胡安省"],
    ["AR-Z", "圣克鲁斯"],
  ]) {
    const body = `Project in ${name}.`;
    for (const primary of [null, "PE", "AR"])
      for (const assignedCode of [code, "AR"]) {
        const result = validateGeography({ ...candidate([assignment(assignedCode!, name!, body)]), primary }, material(body));
        assert.deepEqual(result.codes, primary === "AR" ? [assignedCode] : []);
      }
    const explicit = `Argentina project in ${name}.`;
    assert.deepEqual(validateGeography(candidate([assignment(code!, name!, explicit), assignment("AR", "Argentina", explicit)]), material(explicit)).codes, [
      code,
      "AR",
    ]);
  }
});
async function fixture(body: string, geo: unknown = undefined) {
  const id = tag(),
    sourceId = `geo-${id}`,
    url = `https://source.invalid/${id}`;
  await sql`INSERT INTO sources(id,name,kind,lane,tier,enabled,participation_mode,site_fulltext) VALUES(${sourceId},${sourceId},'external','news','EXCLUDE_MP',false,'editorial',true)`;
  await ensureModelSourceFixture(sourceId, [url]);
  const input = {
    sourceId,
    url,
    title: `合成矿业消息 ${id}`,
    language: "zh",
    bodyText: body,
    bodyHtml: `<p>${body}</p>`,
    bodyStatus: "ok" as const,
    via: "ingest" as const,
    publishedAt: new Date(),
  };
  const result = await upsertMaterial(input),
    articleId = result.articleId;
  if (geo !== undefined) {
    const checked = validateGeography(geo, { ...material(body), title: input.title });
    await sql`INSERT INTO analyses(article_id,input_revision,origin,model,prompt_version,relevance,title_zh,summary_zh,selected,output)
      VALUES(${articleId},1,'model','synthetic-only',${analyzePromptVersion()},'pass',${input.title},'合成测试导读，说明矿业项目与经营活动，仅供本地工程验证。',false,${sql.json({ scores: null, geography: checked })})`;
  }
  await publishJudged(articleId);
  return { articleId, input };
}
test("geography saved before the Argentina province addition keeps its country assignment without reanalysis", async () => {
  const body = "A permit changed in Salta.";
  const f = await fixture(body, candidate([assignment("AR", "Salta", body)]));
  const [analysis] =
    await sql`UPDATE analyses SET output=jsonb_set(output,'{geography,recipe}',${sql.json("58dde75df5e5e2cf52ced36c4ba7351e006a1a8a8364bcf9315e88c7bbff1f08")})
    WHERE article_id=${f.articleId} RETURNING id`;
  const stored = await readAnalyzedGeography(f.articleId, 1, Number(analysis.id), { ...material(body), title: f.input.title });
  assert.equal(stored.state, "identified");
  assert.deepEqual(stored.codes, ["AR"]);
  assert.equal(await needsGeographyAnalysis(f.articleId, 1), false);
});
test("a geography-only correction emits transactionally without changing the article copy or buying a model call", async (t) => {
  const body = "加拿大公司总部发布消息，阿根廷矿区发生生产变化。";
  const f = await fixture(body, candidate([assignment("CA", "加拿大", body, "headquarters")], "none"));
  const [before] = await sql`SELECT title,summary,score FROM publications WHERE article_id=${f.articleId}`;
  const geography = validateGeography(candidate([assignment("AR", "阿根廷", body)]), { ...material(body), title: f.input.title });
  await sql`UPDATE analyses SET output=jsonb_set(output,'{geography}',${sql.json(geography as never)}) WHERE article_id=${f.articleId}`;
  const prior = serverModules(),
    calls = requests.length;
  t.after(() => installModules(prior));
  let events = 0,
    fail = true;
  installModules([
    ...prior,
    {
      name: "fixture-geography-event",
      on: {
        articleChanged: async (change, tx) => {
          assert.equal(change.id, f.articleId);
          assert.deepEqual((await tx`SELECT jurisdictions FROM publication.news_geography WHERE article_id=${f.articleId}`)[0].jurisdictions, ["AR"]);
          events++;
          if (fail) throw Error("synthetic geography event failure");
        },
      },
    },
  ]);
  await assert.rejects(publishJudged(f.articleId), /synthetic geography event failure/);
  assert.deepEqual((await sql`SELECT jurisdictions FROM publication.news_geography WHERE article_id=${f.articleId}`)[0].jurisdictions, []);
  fail = false;
  assert.equal((await publishJudged(f.articleId))!.changed, true);
  assert.equal((await publishJudged(f.articleId))!.changed, false);
  assert.equal(events, 2);
  assert.deepEqual((await sql`SELECT title,summary,score FROM publications WHERE article_id=${f.articleId}`)[0], before);
  assert.equal(requests.length, calls);
});

test("geography keeps exact evidence and roles, rejects currency/substrings/HQ shortcuts, and distinguishes unknown from none", () => {
  const body = "公司总部在加拿大，矿山项目位于阿根廷，规则适用于云南省。融资为 US$ 10 million，与 Indian lands 无关。";
  const result = validateGeography(
    candidate([
      assignment("CA", "加拿大", "公司总部在加拿大", "headquarters"),
      assignment("AR", "阿根廷", "矿山项目位于阿根廷"),
      assignment("CN-YN", "云南省", "规则适用于云南省", "rule_scope"),
    ]),
    material(body),
  );
  assert.equal(result.state, "identified");
  assert.deepEqual(result.codes, ["AR", "CN-YN"]);
  assert.equal(result.primary, null);
  for (const value of [
    assignment("US", "US", "融资为 US$ 10 million"),
    assignment("US", "us", "a mine for us"),
    assignment("IN", "Indian", "Indian lands"),
    assignment("MN", "蒙古", "内蒙古矿区"),
    assignment("AR", "加拿大", "公司总部在加拿大"),
    assignment("AR", "阿根廷", "不在输入中的阿根廷"),
  ]) {
    assert.equal(validateGeography(candidate([value]), material(`${body} a mine for us 内蒙古矿区`)).state, "unknown");
  }
  assert.equal(validateGeography(undefined, material(body)).state, "unknown");
  assert.equal(validateGeography(candidate([], "none"), material("全球金属市场综述，未限定具体地区。".repeat(3))).state, "none");
  const long = material("无地名的合成原文。".repeat(3000));
  assert.equal(geographyMaterial(long).complete, false);
  assert.equal(validateGeography(candidate([], "none"), long).state, "unknown");
});
test("additive aliases preserve valid earlier country evidence without accepting unrelated versions", async () => {
  const body = "矿山项目位于阿根廷。",
    f = await fixture(body, candidate([assignment("AR", "阿根廷", body)])),
    legacy = compatibleGeographyRecipes()[1]!;
  await sql`UPDATE analyses SET output=jsonb_set(output,'{geography,recipe}',${sql.json(legacy)}) WHERE article_id=${f.articleId}`;
  await sql`UPDATE publication.news_geography SET recipe=${legacy} WHERE article_id=${f.articleId}`;
  assert.deepEqual((await publicItemMetadata(f.articleId))?.jurisdictions, ["AR"]);
  assert.equal(
    (await loadPool({ channel: "news", category: null, tag: null, jurisdiction: "AR" })).items.some((v) => v.id === f.articleId),
    true,
  );
  assert.equal(await needsGeographyAnalysis(f.articleId, 1), false, "valid old proof does not purchase another answer");
  await sql`UPDATE publication.news_geography SET recipe='unrelated-geography-version' WHERE article_id=${f.articleId}`;
  assert.equal((await publicItemMetadata(f.articleId))?.jurisdictions, null);
});
test("pre-scope evidence is revalidated against current material without trusting its old complete or none status", async () => {
  const body = "公司总部在加拿大，矿山项目位于阿根廷。",
    f = await fixture(body, candidate([assignment("CA", "加拿大", body, "headquarters"), assignment("AR", "阿根廷", body)])),
    [analysis] = await sql`SELECT id,output FROM analyses WHERE article_id=${f.articleId}`,
    evidence = { ...analysis.output.geography, recipe: "7a01753546527fc23e0fc7d276a3d573fec29c50b5843bb078735e5c053f2514" },
    bound = { ...material(body), title: f.input.title },
    before = requests.length;
  const save = (value: unknown) => sql`UPDATE analyses SET output=jsonb_set(output,'{geography}',${sql.json(value as never)}) WHERE id=${analysis.id}`;
  await save(evidence);
  const checked = await readAnalyzedGeography(f.articleId, 1, analysis.id, bound);
  assert.deepEqual(checked.codes, ["AR"]);
  assert.equal(checked.state, "partial", "old completeness is not upgraded into a current conclusion");
  assert.equal(compatibleGeographyRecipes().includes(evidence.recipe), false, "public queries cannot trust old projections without revalidation");
  assert.deepEqual((await readAnalyzedGeography(f.articleId, 2, analysis.id, bound)).codes, []);
  assert.deepEqual((await readAnalyzedGeography("another-article", 1, analysis.id, bound)).codes, []);
  for (const value of [
    { ...evidence, sourceHash: "stale-material" },
    { ...evidence, bodyBudget: 1 },
    { ...evidence, recipe: "unreviewed-recipe" },
    { ...evidence, assignments: [assignment("AR", "阿根廷", "阿根廷不在这个输入中")] },
    { ...evidence, state: "none", assignments: [], codes: [], primary: null },
  ]) {
    await save(value);
    const rejected = await readAnalyzedGeography(f.articleId, 1, analysis.id, bound);
    assert.deepEqual(rejected.codes, []);
    assert.equal(rejected.state, "unknown");
  }
  await save(evidence);
  await publishJudged(f.articleId);
  assert.deepEqual((await publicItemMetadata(f.articleId))?.jurisdictions, ["AR"]);
  assert.equal((await sql`SELECT state FROM publication.news_geography WHERE article_id=${f.articleId}`)[0].state, "partial");
  assert.deepEqual(
    (await sql`SELECT output->'geography' AS geography FROM analyses WHERE id=${analysis.id}`)[0].geography,
    evidence,
    "source analysis stays intact",
  );
  assert.equal(requests.length, before);
});

test("a previous rejected province is recovered from the received structure answer without another model request", async () => {
  const f = await fixture("合成铜矿扩建项目位于 British Columbia，原文提供本次建设进展，供独立测试使用。"),
    first = await analyzeArticle(f.articleId);
  assert.deepEqual(first?.output?.geography?.codes, ["CA"]);
  const legacy = { ...first!.output!.geography!, recipe: compatibleGeographyRecipes()[1]!, state: "unknown", codes: [], assignments: [], primary: null };
  await sql`UPDATE analyses SET output=jsonb_set(output,'{geography}',${sql.json(legacy)}) WHERE id=${first!.analysisId!}`;
  assert.equal(await needsGeographyAnalysis(f.articleId, 1), true);
  const before = requests.length,
    repaired = await analyzeArticle(f.articleId);
  assert.deepEqual(repaired?.output?.geography?.codes, ["CA"]);
  assert.equal(requests.length, before, "same material, prompts and model reuse the actual saved replies");
  assert.equal(repaired?.reused, true);
  assert.equal(await needsGeographyAnalysis(f.articleId, 1), false);
});
test("the same AI02 call supplies geography and existing receipt reuse does not buy another geography call", async () => {
  const body = "合成铜矿项目位于阿根廷，正在建设一条新的选矿生产线，并按公告推进施工。",
    f = await fixture(body),
    before = requests.length;
  const result = await analyzeArticle(f.articleId);
  assert.equal(result?.output?.geography?.state, "identified");
  assert.deepEqual(result?.output?.geography?.codes, ["AR"]);
  assert.equal(requests.slice(before).filter((r) => r.system.includes("资料结构化助手")).length, 1);
  assert.equal(requests.length - before, 3);
  const count = requests.length;
  await analyzeArticle(f.articleId);
  assert.equal(requests.length, count);
  await publishJudged(f.articleId);
  const pool = await loadPool({ channel: "all", category: null, tag: null, jurisdiction: "AR", now: new Date() });
  assert.ok(pool.items.some((i) => i.id === f.articleId));
});
test("current public counts include child jurisdictions once, never HQ context, hidden releases, withdrawals or old source revisions", async () => {
  const before = await currentNewsJurisdictionCounts(),
    body = "云南省矿山项目适用中国新的规定。",
    f = await fixture(body, candidate([assignment("CN-YN", "云南省", body), assignment("CN", "中国", body, "rule_scope")]));
  let counts = await currentNewsJurisdictionCounts();
  assert.equal(counts.counts.CN, before.counts.CN! + 1);
  assert.equal(counts.counts["CN-YN"], before.counts["CN-YN"]! + 1);
  const filters = { channel: "all" as const, category: null, tag: null, jurisdiction: "CN", now: new Date() };
  assert.ok((await loadPool(filters)).items.some((i) => i.id === f.articleId));
  const response = await app.inject({ method: "GET", url: "/api/site/pool?jurisdiction=CN" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().filters.jurisdiction, "CN");
  assert.equal((await app.inject({ method: "GET", url: "/api/site/pool?jurisdiction=not-country" })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/site/pool?jurisdiction=other" })).statusCode, 200);
  await sql`UPDATE publications SET selected=true,visible_after=now()+interval '1 day' WHERE article_id=${f.articleId}`;
  assert.equal((await currentNewsJurisdictionCounts()).counts.CN, before.counts.CN);
  await sql`UPDATE publications SET selected=false WHERE article_id=${f.articleId}`;
  await setVisibility(f.articleId, { version: 0, visibility: "withdrawn", reason: "synthetic withdrawal" }, "test");
  assert.equal((await currentNewsJurisdictionCounts()).counts.CN, before.counts.CN);
  await setVisibility(f.articleId, { version: 1, visibility: "public", reason: "synthetic restore" }, "test");
  await upsertMaterial({ ...f.input, bodyText: `${body} 本文修订。`, bodyHtml: `<p>${body} 本文修订。</p>` });
  counts = await currentNewsJurisdictionCounts();
  assert.equal(counts.counts.CN, before.counts.CN);
  assert.ok(counts.unknown > before.unknown);
  assert.ok(!(await loadPool({ ...filters, now: new Date() })).items.some((i) => i.id === f.articleId));
});
test("the news map counts a country inside its archive-time window and moves it to the previous window as it ages", async () => {
  const body = "智利铜矿扩建项目获批，适用智利新的环境许可规定。",
    now = new Date();
  const before = (await queryNewsMap("7d", now)).countries.find((c) => c.code === "CL") ?? { count: 0, previous: 0 };
  const f = await fixture(body, candidate([assignment("CL", "智利", body)]));
  await sql`UPDATE publications SET timeline_at=${new Date(now.getTime() - 2 * 86_400_000)} WHERE article_id=${f.articleId}`;
  let chile = (await queryNewsMap("7d", new Date())).countries.find((c) => c.code === "CL")!;
  assert.equal(chile.count, before.count + 1);
  assert.equal(chile.previous, before.previous);
  await sql`UPDATE publications SET timeline_at=${new Date(now.getTime() - 10 * 86_400_000)} WHERE article_id=${f.articleId}`;
  chile = (await queryNewsMap("7d", new Date())).countries.find((c) => c.code === "CL")!;
  assert.equal(chile.count, before.count);
  assert.equal(chile.previous, before.previous + 1);
  // TASK-0568: a window starts at a Beijing midnight, so a country's count is what 全部动态 lists from that date on.
  const week = await queryNewsMap("7d", now);
  assert.equal(week.from, beijingMidnight(addDays(beijingDate(now), -6)).toISOString());
  const start = new Date(week.from).getTime();
  await sql`UPDATE publications SET timeline_at=${new Date(start + 60_000)} WHERE article_id=${f.articleId}`;
  chile = (await queryNewsMap("7d", now)).countries.find((c) => c.code === "CL")!;
  assert.equal(chile.count, before.count + 1, "the first minute of the window's first day counts");
  const pool = () => loadPool({ channel: "all", category: null, tag: null, now: new Date(), jurisdiction: "CL", from: beijingDate(week.from) });
  assert.ok(
    (await pool()).items.some((i) => i.id === f.articleId),
    "全部动态 from that date lists it",
  );
  await sql`UPDATE publications SET timeline_at=${new Date(start - 60_000)} WHERE article_id=${f.articleId}`;
  chile = (await queryNewsMap("7d", now)).countries.find((c) => c.code === "CL")!;
  assert.equal(chile.count, before.count, "the minute before it belongs to the window before");
  assert.ok(!(await pool()).items.some((i) => i.id === f.articleId), "全部动态 from that date leaves it out too");
  const map = await app.inject({ method: "GET", url: "/api/site/news-map?window=30d" });
  assert.equal(map.statusCode, 200);
  assert.ok(map.json().countries.some((c: { code: string }) => c.code === "CL"));
  assert.equal((await app.inject({ method: "GET", url: "/api/site/news-map?window=2d" })).statusCode, 400);
});
test("unknown, explicit none, old cache coverage, low-priority dry-run and manual evidence remain separate", async () => {
  const none = await fixture("全球金属市场供求综述，不限定具体国家。".repeat(2), candidate([], "none")),
    unknown = await fixture("合成矿业项目正在施工，材料未说明具体地点。".repeat(2));
  const query = { channel: "all" as const, category: null, tag: null, now: new Date() };
  assert.ok((await loadPool({ ...query, jurisdiction: "none" })).items.some((i) => i.id === none.articleId));
  assert.ok(!(await loadPool({ ...query, jurisdiction: "unknown" })).items.some((i) => i.id === none.articleId));
  assert.ok((await loadPool({ ...query, jurisdiction: "unknown" })).items.some((i) => i.id === unknown.articleId));
  const other = (await loadPool({ ...query, jurisdiction: "other" })).items.map((i) => i.id);
  assert.ok(other.includes(none.articleId) && other.includes(unknown.articleId), "what belongs to no country and what is not established, together");
  await sql`UPDATE articles SET processing_state='analyzed',processing_queued_at=NULL WHERE id=${unknown.articleId}`;
  const oldRequests = requests.length,
    backfill = await prepareGeographyBackfill();
  assert.equal(backfill.enqueued, 0);
  assert.ok(backfill.candidates.some((i) => i.id === unknown.articleId));
  assert.equal(requests.length, oldRequests);
  const body = "加拿大公司总部发布消息，阿根廷矿区发生生产变化。",
    f = await fixture(body, candidate([assignment("CA", "加拿大", body, "headquarters")], "none"));
  await confirmedManualEdit(
    f.articleId,
    { version: 0, reason: "synthetic geography correction", fields: { geography: { revision: 1, value: candidate([assignment("AR", "阿根廷", body)]) } } },
    "test",
  );
  assert.ok((await loadPool({ ...query, jurisdiction: "AR" })).items.some((i) => i.id === f.articleId));
  assert.ok(!(await loadPool({ ...query, jurisdiction: "CA" })).items.some((i) => i.id === f.articleId));
  const [row] = await sql`SELECT recipe,state FROM publication.news_geography WHERE article_id=${f.articleId}`;
  assert.equal(row.recipe, geographyRecipe());
  assert.equal(row.state, "identified");
});
test("selected timeline country scope binds cursors and never leaks representatives from another country", async () => {
  const body = "合成矿山位于智利。".repeat(3),
    a = await fixture(body, candidate([assignment("CL", "智利", body)])),
    b = await fixture(body, candidate([assignment("CL", "智利", body)]));
  await sql`UPDATE publications SET selected=true,selection_candidate=true,visible_after=now()-interval '1 minute' WHERE article_id IN (${a.articleId},${b.articleId})`;
  const page = await loadTimeline({ channel: "all", category: null, tag: null, jurisdiction: "CL", limit: 1, now: new Date() });
  assert.equal(page.cards.length, 1);
  assert.ok(page.nextCursor);
  await assert.rejects(
    () => loadTimeline({ channel: "all", category: null, tag: null, jurisdiction: "AR", cursor: page.nextCursor, now: new Date() }),
    /cursor/,
  );
});

test("country scope uses current evidenced locations across lists, counts and APIs while mention search remains available", async () => {
  const before = await currentNewsJurisdictionCounts(),
    body = "公司总部位于加拿大，矿山位于秘鲁，产量排名超过阿根廷的矿山。",
    f = await fixture(
      body,
      candidate([
        assignment("PE", "秘鲁", "矿山位于秘鲁"),
        assignment("CA", "加拿大", "公司总部位于加拿大", "headquarters"),
        assignment("AR", "阿根廷", "产量排名超过阿根廷的矿山", "background"),
        assignment("CL", "智利", "不存在的智利证据"),
      ]),
    );
  await sql`UPDATE publications SET summary=${body},search_text=${body},tags=ARRAY['秘鲁','阿根廷','加拿大'] WHERE article_id=${f.articleId}`;
  await sql`INSERT INTO pool_search(article_id,direct,body) VALUES(${f.articleId},${body},${body})
    ON CONFLICT(article_id) DO UPDATE SET direct=EXCLUDED.direct,body=EXCLUDED.body`;
  const query = { channel: "all" as const, category: null, tag: null, source: f.input.sourceId, now: new Date() };
  const peru = await loadPool({ ...query, jurisdiction: "PE" }),
    argentina = await loadPool({ ...query, jurisdiction: "AR" }),
    canada = await loadPool({ ...query, jurisdiction: "CA" });
  assert.equal(peru.total, 1);
  assert.equal(argentina.total, 0, "a ranking comparison is not an event location");
  assert.equal(canada.total, 0, "headquarters alone is not an event location");
  assert.ok(peru.facets && argentina.facets && canada.facets);
  assert.equal(peru.facets.sources.find((source) => source.id === f.input.sourceId)?.count, 1);
  assert.ok(!argentina.facets.sources.some((source) => source.id === f.input.sourceId), "source facets use the same country scope");
  assert.ok(!canada.facets.sources.some((source) => source.id === f.input.sourceId));
  assert.equal((await loadPool({ ...query, jurisdiction: "unknown" })).total, 1, "partial evidence keeps its review status");
  assert.equal((await loadPool({ ...query, jurisdiction: "other" })).total, 1, "and is among the others too");
  assert.equal((await loadPool({ ...query, q: "阿根廷" })).total, 1, "explicit mention search remains broad");
  const counts = await currentNewsJurisdictionCounts();
  assert.equal(counts.counts.AR, before.counts.AR);
  assert.equal(counts.counts.CA, before.counts.CA);
  assert.equal(counts.counts.PE, before.counts.PE! + 1);
  const storyId = "dd1b2c27-3cdd-441d-80cb-32a576e4ed80";
  const [story] = await sql<{ id: number }[]>`INSERT INTO stories(public_id,title) VALUES(${storyId},'合成秘鲁矿山排名') RETURNING id`;
  const [fact] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title) VALUES(${tag()},${story!.id},'合成矿山排名公布') RETURNING id`;
  await sql`INSERT INTO fact_articles(fact_id,article_id) VALUES(${fact!.id},${f.articleId})`;
  await sql`UPDATE publications SET story_id=${story!.id},fact_id=${fact!.id} WHERE article_id=${f.articleId}`;
  for (const endpoint of ["/api/v3/items", "/api/v3/events"]) {
    for (const [country, expected] of [
      ["PE", 1],
      ["AR", 0],
      ["CA", 0],
    ] as const) {
      const response = await app.inject({ method: "GET", url: `${endpoint}?source=${f.input.sourceId}&jurisdiction=${country}` });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().items.length, expected, `${endpoint} ${country}`);
    }
  }
  await sql`UPDATE publications SET selected=true,selection_candidate=true,visible_after=now()-interval '1 minute' WHERE article_id=${f.articleId}`;
  const timeline = { channel: "all" as const, category: null, tag: null, limit: 50, now: new Date() };
  assert.ok((await loadTimeline({ ...timeline, jurisdiction: "PE" })).cards.some((card) => card.item.id === f.articleId));
  assert.ok(!(await loadTimeline({ ...timeline, jurisdiction: "AR" })).cards.some((card) => card.item.id === f.articleId));
  await sql`UPDATE publication.news_geography SET recipe='obsolete-recipe' WHERE article_id=${f.articleId}`;
  assert.equal((await loadPool({ ...query, jurisdiction: "PE", now: new Date() })).total, 0, "stale evidence cannot qualify a country");
});

test("the cross-lane count port executes using only the actual public_read identity", async (t) => {
  const f = await publicRoleFixture(t),
    code = `import {initializeDb,closeDb} from '@amp/backend/db';
    import {currentNewsJurisdictionCounts} from './packages/backend/src/publication/news-geography.ts';
    await initializeDb('public-api');console.log(JSON.stringify(await currentNewsJurisdictionCounts()));await closeDb();`;
  const result = await f.run(process.execPath, ["--input-type=module", "-e", code], {
    API_ROLE: "public-api",
    DATABASE_URL_PUBLIC_READ: f.urlFor("public_read"),
    DATABASE_URL_FEEDBACK_WRITE: f.urlFor("feedback_write"),
  });
  const value = JSON.parse(result.stdout.trim());
  assert.ok(value.unknown > 0);
  assert.equal(value.counts.CN, 0);
});
