import { completeMaterialGrouping } from "../packages/backend/src/content/grouping.ts";
import { ensureModelSourceFixture } from "./model-source-fixture.ts";
import { confirmedManualEdit } from "./confirmed-manual-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
// The judging and writing steps (editorial/analyze.ts): the prefilter decides relevance, two scores
// against the tier threshold decide 精选, selected and near-selected items are written by the content
// understanding and the rest by the title/summary prompts, a structure step gives the category, subjects
// and fact. Material with only a feed summary has its page fetched first. The steps run on the models the
// upstream project assigns them (set through the environment here); every prompt in the pack renders.
import { READER_WORDING } from "@amp/industry/wording";
import { gate, Reply, DROP_RESPONSE, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial } from "@amp/backend/content/materials";
import { SCORE_SYSTEM, tierThreshold, StructureSchema, normalizeAnalysis, loadAnalyzeInput } from "@amp/backend/editorial/analyze";
import { analyzeArticle, runAnalysis } from "@amp/backend/editorial/analyze-article";
import { afterFailure, incompleteCopyCandidates, processArticle, queueProcessing, resumeIncompleteCopy } from "@amp/backend/jobs/content";
import { articleObserveEnabled, observeQueue } from "../packages/backend/src/pipeline/understand/observe.ts";
import { QUEUES, stopBoss } from "@amp/backend/jobs/queue";
import { enforceIdentity, parseTranslateOutput, PREFILTER_SYSTEM } from "@amp/backend/editorial/writing";
import { promptText } from "@amp/backend/editorial/prompts";
import { config } from "@amp/backend/config";
import { BudgetExceededError } from "@amp/backend/providers/receipts";
import { publishArticle, republishSource, withdrawUnjudgedPublications } from "@amp/backend/publication/publish";
import { setVisibility } from "@amp/backend/admin/content";
import { buildApp } from "./site-app.ts";
import { SITE } from "@amp/industry/site";
import { CATEGORY_TAGS, ENTITY_TAGS, TAG_SYNONYMS, TOPIC_TAGS } from "@amp/industry/taxonomy";
import { scoreAxes } from "./score-axes.ts";
import { recordJudgement } from "./judgement-fixture.ts";

const publicApp = await buildApp();
const T = tag();
let SOURCE = `test-analyze-${T}`;

type Step = "prefilter" | "score" | "understand" | "summarize" | "structure" | "wording";
interface Req {
  step: Step;
  marker: string;
  system: string;
  user: string;
  body: Record<string, any>;
}
const requests: Req[] = [];
// A test can hold a marker's score answer: `asked` fires when the request arrives, the answer waits for `release`.
// Empty-summary answers the title/summary prompt still gives a marker (TASK-0594); Infinity for every answer.
const emptySummaries = new Map<string, number>();
const scoreHolds = new Map<string, { asked: () => void; release: Promise<void> }>();
// A test can make the prefilter answer a marker differently on a later judgement.
const prefilterLabels = new Map<string, string>();
// A test can make a marker's score requests fail like an outage.
// Prescribed fake labels test the admission plumbing, not the model's mining judgement quality.
const mining = [
  ["COPPER", "铜矿产量公告", "PASS"],
  ["FERRUM", "铁矿项目建设进展", "PASS"],
  ["ALUMINUM", "铝矿资源调查", "PASS"],
  ["SALTLAKE", "盐湖卤水提锂扩建", "PASS"],
  ["ORELITHIUM", "锂矿石选矿试验", "PASS"],
  ["MIXEDCOAL", "煤炭集团铜矿项目投产", "PASS"],
  ["LAW", "适用于金属矿山的通用安全规定", "PASS"],
  ["COAL", "独立煤矿生产公告", "BLOCK"],
  ["URANIUM", "独立铀矿勘探公告", "BLOCK"],
  ["GRAVEL", "独立砂石开采公告", "BLOCK"],
  ["UNCERTAIN", "矿企一般活动，缺少经营信息", "UNKNOWN"],
] as const;
const MARKERS = [
  "CLEAR",
  "RESCUE",
  "LOW",
  "OFFTOPIC",
  "BARE",
  "VAGUE",
  "THIN",
  "SENSITIVE",
  "SCFAIL",
  "SCREFUSED",
  "TITLEONLY",
  "EMPTYCASE",
  "STFAIL",
  "FIGSCALE",
  "WMEND",
  "WNUMBER",
  "WIDENTITY",
  "WBAD",
  "WKEEP",
  "WREFUSE",
  "TRIMMED",
  "EARLY",
  "REJUDGE",
  "COPYGAP",
  "COPYDEAD",
  "COPYZH",
  "COPYLEGACY",
  "COPYHELD",
  "COPYOPEN",
  ...mining.map(([m]) => m),
];
const scoreAnswers: Record<string, number[]> = {
  CLEAR: [78, 72],
  RESCUE: [56, 50],
  LOW: [45, 40],
  THIN: [70, 70],
  SENSITIVE: [80, 80],
  BARE: [30, 34],
  VAGUE: [62, 64],
  TITLEONLY: [80, 80],
  REJUDGE: [80, 80, 80, 80],
};

const stepOf = (system: string, user: string): Step =>
  system.includes("其中几处用词")
    ? "wording"
    : system.includes("宽召回的金属矿业范围预筛")
      ? "prefilter"
      : system.includes("事件注意力评分器")
        ? "score"
        : system.includes("内容理解编辑")
          ? "understand"
          : system.includes("资料结构化助手")
            ? "structure"
            : user.includes("title_zh")
              ? "summarize"
              : (() => {
                  throw new Error("unknown request");
                })();

// One stub stands in for DashScope (prefilter, structure), Zhipu (score, understand) and DeepSeek (summarize).
const provider = await stub(async (_hit, req) => {
  const body = JSON.parse(req.body) as { messages: Array<{ role: string; content: unknown }> } & Record<string, any>;
  const system = body.messages[0]!.role === "system" ? String(body.messages[0]!.content) : "";
  const last = body.messages[body.messages.length - 1]!.content;
  const user = typeof last === "string" ? last : JSON.stringify(last);
  const step = stepOf(system, user);
  const marker = MARKERS.find((m) => user.includes(m)) ?? "";
  requests.push({ step, marker, system, user, body });
  const answer = (content: unknown) => ({
    id: `stub-${requests.length}`,
    model: "stub",
    choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
  if (step === "wording" && marker === "WREFUSE") return { ...answer(""), choices: [{ message: { content: "" }, finish_reason: "content_filter" }] };
  if (step === "wording") {
    const copy = JSON.parse(user.split("中文稿：\n")[1]!.split("\n\n问题：")[0]!);
    if (marker === "WBAD") return answer({ titleZh: "", summaryZh: "", reasonZh: null });
    if (marker !== "WKEEP") {
      copy.titleZh = copy.titleZh.replaceAll("翻译", "整理");
      copy.summaryZh = copy.summaryZh.replaceAll("翻译", "整理");
    }
    if (marker === "WNUMBER") copy.summaryZh += "新增3万吨。";
    if (marker === "WIDENTITY") copy.titleZh = "紫金矿业扩大产能";
    return answer(copy);
  }
  if (step === "prefilter")
    return answer({
      label:
        prefilterLabels.get(marker) ??
        (marker === "TRIMMED"
          ? " pass "
          : (mining.find(([m]) => m === marker)?.[2] ?? (marker === "OFFTOPIC" || marker === "BARE" ? "BLOCK" : marker === "VAGUE" ? "UNKNOWN" : "PASS"))),
      reason: "合成预筛",
    });
  if (step === "score") {
    const hold = scoreHolds.get(marker);
    if (hold) {
      hold.asked();
      await hold.release;
    }
    if (marker === "SCFAIL") return DROP_RESPONSE;
    if (marker === "SCREFUSED") return { ...answer(""), choices: [{ message: { content: "" }, finish_reason: "content_filter" }] };
    return answer(scoreAxes(marker === "EMPTYCASE" ? 80 : (scoreAnswers[marker]?.shift() ?? 10)));
  }
  if (step === "understand") {
    if (marker === "SENSITIVE") return { ...answer(""), choices: [{ message: { content: "" }, finish_reason: "content_filter" }] };
    return answer({
      itemType: "policy_regulation",
      authorRole: "principal",
      tags: ["法规政策", "铜", "不存在的标签"],
      editorialJudgment: `理由 ${marker}`,
      titleZh: `理解标题 ${marker}`,
      summaryZh: `理解摘要 ${marker}。第二句补充一个关键数字。`,
    });
  }
  if (step === "structure" && marker === "STFAIL") return new Reply(400, { error: { message: "synthetic invalid structure request" } });
  if (step === "structure")
    return answer({
      category: "project_development",
      tags: ["项目建设", "锂"],
      subjects: ["zijin", "unknown-co"],
      fact: { title: `事实 ${marker}`, subject: "某公司", action: "发布", object: "模型", occurredAt: null },
    });
  if (marker === "FIGSCALE") return answer(`title_zh: 收购 ${marker} 锂项目被否决\nsummary_zh: 该交易价值US$ 175亿美元，进度 90,6%。`);
  const empty = emptySummaries.get(marker) ?? 0;
  if (empty > 0) {
    emptySummaries.set(marker, empty - 1);
    return answer(`title_zh: 翻译标题 ${marker}\nsummary_zh:`);
  }
  return answer(`title_zh: 翻译标题 ${marker}\nsummary_zh: 翻译摘要 ${marker}。第二句补充影响。`);
});
for (const env of ["DASHSCOPE_BASE_URL", "ZHIPU_BASE_URL", "DEEPSEEK_BASE_URL"]) process.env[env] = `${provider.url}/v1`;
for (const env of ["DASHSCOPE_API_KEY", "ZHIPU_API_KEY", "DEEPSEEK_API_KEY"]) process.env[env] = "test-key";
// The upstream project's own assignment of models to steps (the open-source default is one model for all
// of them).
Object.assign(process.env, {
  PREFILTER_MODEL: "qwen3.7-flash",
  SCORE_MODEL: "glm-5.3-flash-selection",
  UNDERSTAND_MODEL: "glm-5.3-flash",
  SUMMARIZE_MODEL: "deepseek-flash",
  WORDING_MODEL: "deepseek-flash",
  STRUCTURE_MODEL: "qwen3.8-flash",
});

before(async () => {
  for (const model of ["qwen3.7-flash", "glm-5.3-flash-selection", "glm-5.3-flash", "deepseek-flash", "qwen3.8-flash"])
    await installUsageFixtureForModel(model);
  // The file makes more than a minute's worth of stubbed requests in under a minute on a fast machine.
  await sql`UPDATE budgets SET per_minute = 1000 WHERE service IN ('dashscope', 'zhipu', 'deepseek')`;
});
beforeEach(async () => {
  // Each scenario owns its source; a deliberate repeat breaker in one scenario must not suppress another.
  SOURCE = `test-analyze-${T}-${tag()}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES
    (${SOURCE}, 'Test analyze source', 'rss', 'T1', 'editorial', '2100-01-01')`;
  await ensureModelSourceFixture(SOURCE, ["https://example.com/source", "http://127.0.0.1/source"]);
});
after(async () => {
  await publicApp.close();
  await provider.close();
  await stopBoss();
  await closeDb();
});

// The tag keeps each material unique: identical input would reuse an earlier run's paid answers.
const LONG = "a lab released a model with a benchmark table and pricing details. ".repeat(8);
const article = async (marker: string, extra: Record<string, unknown> = {}) =>
  (
    await upsertMaterial({
      sourceId: SOURCE,
      url: `https://example.com/${marker}-${T}`,
      title: `${marker} model release ${T}`,
      language: "en",
      bodyText: `${marker}: ${LONG} (${T})`,
      bodyStatus: "ok",
      via: "fetch",
      publishedAt: new Date("2026-09-28T01:02:03Z"),
      ...extra,
    } as never)
  ).articleId;
const calls = (marker: string) => requests.filter((r) => r.marker === marker).map((r) => r.step);
const row = async (id: string) =>
  (
    await sql<
      {
        selected: boolean;
        relevance: string;
        score: string | null;
        title_zh: string;
        reason_zh: string | null;
        category: string | null;
        tags: string[];
        subjects: string[];
        receipt_ids: string[];
        output: Record<string, any>;
      }[]
    >`
    SELECT selected, relevance, score, title_zh, reason_zh, category, tags, subjects, receipt_ids, output FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`
  )[0]!;

test("every prompt in the pack renders, and carries the site's own name", () => {
  const dir = new URL("../industry/prompts/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  // Every value any prompt asks for, so each renders on its own.
  const names = new Set(files.flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/\{\{\s*([A-Za-z][\w.-]*)\s*\}\}/g)].map((m) => m[1]!)));
  const values = Object.fromEntries([...names].map((n) => [n, "x"]));
  for (const file of files) {
    const text = promptText(file.slice(0, -3), values);
    assert.ok(text.length > 20 && !/\{\{/.test(text), file);
  }
  assert.ok(PREFILTER_SYSTEM.startsWith(`为${SITE.name}做宽召回的金属矿业范围预筛`));
});

test("a selected item: prefilter, two scores, the content understanding and the structure", async () => {
  assert.equal(tierThreshold("T1"), 62);
  const id = await article("CLEAR");
  const res = await analyzeArticle(id);
  assert.deepEqual([res!.output!.selected, res!.output!.score], [true, 75], "78 + 72 = 150 >= 124");
  assert.deepEqual(calls("CLEAR").sort(), ["prefilter", "score", "score", "structure", "understand"]);
  const r = await row(id);
  assert.deepEqual([r.title_zh, r.reason_zh, r.category, r.receipt_ids.length], ["理解标题 CLEAR", "理由 CLEAR", "project_development", 5]);
  assert.deepEqual(r.tags, ["项目建设", "铜", "紫金矿业"], "vocabulary tags (synonyms mapped, unknown dropped) and the subject's tag");
  assert.deepEqual(r.subjects, ["zijin"]);
  assert.deepEqual(
    [r.output.writer, r.output.itemType, r.output.prefilter.label, r.output.fact.title],
    ["understand", "policy_regulation", "PASS", "事实 CLEAR"],
  );
  const score = requests.find((q) => q.marker === "CLEAR" && q.step === "score")!;
  assert.match(score.user, /【标题】\nCLEAR model release/, "the score reads the original title, before any writing");
  assert.deepEqual([score.body.temperature, score.body.reasoning_effort, score.body.max_tokens], [1, "high", 65536]);
  const understand = requests.find((q) => q.marker === "CLEAR" && q.step === "understand")!;
  assert.ok(understand.user.startsWith("请按系统规则理解以下单篇材料，一次返回全部六个字段。"));
  assert.ok(understand.system.includes("【摘要答案前置规则") && understand.system.includes("【标题自洽规则"));
  const prefilter = requests.find((q) => q.marker === "CLEAR" && q.step === "prefilter")!;
  assert.ok(JSON.parse(prefilter.user).includes("【材料质量】"), "the material context, sent as a JSON string");
});

test("a near-selected item is written like a selected one; below the floor it is translated", async () => {
  const near = await analyzeArticle(await article("RESCUE"));
  assert.deepEqual([near!.output!.selected, near!.output!.reasonZh], [false, "理由 RESCUE"], "56 + 50 = 106 > 100");
  const lowId = await article("LOW");
  const low = await analyzeArticle(lowId);
  assert.deepEqual([low!.output!.selected, low!.output!.titleZh, low!.output!.reasonZh], [false, "翻译标题 LOW", null]);
  assert.deepEqual(calls("LOW").sort(), ["prefilter", "score", "score", "structure", "summarize"]);
  const summarize = requests.find((q) => q.marker === "LOW" && q.step === "summarize")!;
  assert.equal(summarize.body.messages.length, 1, "the title/summary prompt is one user message");
  assert.equal(summarize.body.response_format, undefined, "answered in its own text format");
  assert.deepEqual((await row(lowId)).tags, ["项目建设", "锂", "紫金矿业"], "structure tags");
});

test("the prefilter's BLOCK stops everything; UNKNOWN goes on like PASS", async () => {
  const off = await analyzeArticle(await article("OFFTOPIC"));
  assert.deepEqual([off!.output!.relevance, off!.output!.selected], ["block", false]);
  assert.deepEqual(calls("OFFTOPIC"), ["prefilter"]);
  // An UNKNOWN with material is judged and written like a PASS, up to 精选 (62 + 64 ≥ 2 × 62).
  const vagueId = await article("VAGUE");
  const vague = await analyzeArticle(vagueId);
  assert.deepEqual([vague!.output!.relevance, vague!.output!.selected, vague!.output!.titleZh], ["pass", true, "理解标题 VAGUE"]);
  assert.equal((await row(vagueId)).output.prefilter.label, "UNKNOWN", "the prefilter's own answer stays on record");
  // Nothing but a title: no model step is purchased before a material revision arrives.
  const bareId = await article("BARE", { bodyText: null, excerpt: null, bodyStatus: "none" });
  const bare = await analyzeArticle(bareId);
  assert.deepEqual([bare!.output!.relevance, bare!.output!.selected, bare!.output!.score], ["unknown", false, null]);
  assert.deepEqual(calls("BARE"), []);
  assert.deepEqual(bare!.receiptIds, []);
  const waiting = await runAnalysis((await loadAnalyzeInput(bareId))!);
  assert.deepEqual(waiting, { prefilter: null, scores: null, writing: null, structure: null });
  assert.deepEqual(calls("BARE"), [], "the direct analysis entry also waits before the first request");
  prefilterLabels.set("BARE", "PASS");
  await sql`UPDATE articles SET body_text=${`BARE: ${LONG}`},body_status='ok',revision=revision+1 WHERE id=${bareId}`;
  const resumed = await analyzeArticle(bareId);
  assert.equal(resumed!.output!.score, 32);
  assert.equal(resumed!.output!.titleZh, "翻译标题 BARE");
  assert.deepEqual(calls("BARE").sort(), ["prefilter", "score", "score", "structure", "summarize"]);
});

test("a feed summary alone: the article page is fetched first, then the whole article is judged", async () => {
  const id = await article("THIN", { bodyText: null, bodyStatus: "pending", excerpt: `THIN: a short feed summary (${T}).` });
  // The queue sends it to extraction although its source does not ask for full text (the safety net
  // does the same after a failed fetch, so extraction failures add up to "unconfirmed" and end).
  await queueProcessing(id);
  const [job] = await sql<{ name: string }[]>`SELECT name FROM pgboss.job WHERE data->>'articleId' = ${id}`;
  assert.equal(job?.name, QUEUES.extractBody);
  const first = await analyzeArticle(id);
  assert.deepEqual([first!.needsBody, first!.output], [true, null]);
  assert.deepEqual(calls("THIN"), [], "no model call before the page");
  assert.equal((await sql`SELECT 1 FROM analyses WHERE article_id = ${id}`).length, 0, "nothing committed");
  // What extraction does: the body lands as a new revision.
  await sql`UPDATE articles SET body_text = ${`THIN: ${LONG} (${T}) full page`}, body_status = 'ok', revision = revision + 1 WHERE id = ${id}`;
  const second = await analyzeArticle(id);
  assert.deepEqual([second!.needsBody ?? false, second!.output!.selected], [false, true]);
});

test("a content-filter refusal of the content understanding is translated instead", async () => {
  const sensitive = await analyzeArticle(await article("SENSITIVE"));
  assert.deepEqual([sensitive!.output!.selected, sensitive!.output!.titleZh], [true, "翻译标题 SENSITIVE"]);
  assert.deepEqual(
    calls("SENSITIVE").filter((s) => s === "understand" || s === "summarize"),
    ["understand", "summarize"],
  );
});

test("an amount the writer put at the wrong scale is stored as the source has it, with no further model call", async () => {
  const id = await article("FIGSCALE", {
    language: "es",
    bodyText: `FIGSCALE: una operación valuada en US$ 175 millones, con un avance de 90,6% y una deuda de US$ 13.011.503. (${T})`.repeat(2),
  });
  const result = await analyzeArticle(id);
  assert.equal(result!.output!.summaryZh, "该交易价值1.75亿美元，进度 90.6%。");
  assert.deepEqual((await row(id)).output.figureChanges, [
    { field: "summary", from: "US$ 175亿美元", to: "1.75亿美元" },
    { field: "summary", from: "90,6", to: "90.6" },
  ]);
  assert.deepEqual(
    calls("FIGSCALE").filter((s) => s !== "score"),
    ["prefilter", "structure", "summarize"],
  );
});

test("guards: a company the input does not name is not written in; long summaries are cut at sentences", () => {
  const input = { title: "某矿企公布扩产计划", text: "某矿企公布了一座铜矿的扩产计划，产能和投资额都有说明。", sourceKind: "rss" };
  const guarded = enforceIdentity(input, { titleZh: "紫金矿业公布扩产计划", summaryZh: "某矿企公布扩产计划。" });
  assert.deepEqual([guarded.titleZh, guarded.summaryZh, guarded.identityGuard.outcome], ["某矿企公布扩产计划", "某矿企公布扩产计划。", "fallback"]);
  // The identity lexicon: a Chinese rendering of a company the input names in English is no invention.
  const zijin = { title: "Zijin Mining raises copper output", text: "Zijin Mining raised copper output at its mines in the third quarter.", sourceKind: "rss" };
  assert.equal(enforceIdentity(zijin, { titleZh: "紫金矿业提高铜产量", summaryZh: "紫金矿业第三季度提高了旗下矿山的铜产量。" }).identityGuard.outcome, "pass");
  assert.deepEqual(parseTranslateOutput("title_zh: 标题\nsummary_zh: 第一句。\n第二句。"), { titleZh: "标题", summaryZh: "第一句。\n第二句。", bodyZh: "" });
  assert.equal(
    parseTranslateOutput("title_zh: 标题\nbody_zh: 我们懂你。\n\n来源：X：PixVerse (@PixVerse)").bodyZh,
    "我们懂你。",
    "a repeated prompt line is dropped",
  );
});

test("guards: everyday Chinese that contains a short company name names no company; other renderings of a named company count", () => {
  const rss = (title: string, text: string) => ({ title, text, sourceKind: "rss" });
  // 大力拓展 (力拓), 其中铝产量 (中铝), 黑龙江铜山 and 长江铜价 (江铜): a summary is not emptied for them.
  const everyday: Array<[ReturnType<typeof rss>, string]> = [
    [rss("Aluminium output rises", "Aluminium output rose, mostly in Yunnan."), "铝产量上升，其中铝产量增长主要来自云南。"],
    [rss("Ivanhoe expands Kamoa-Kakula", "Ivanhoe Mines is expanding the Kamoa-Kakula copper complex."), "艾芬豪矿业大力拓展卡莫阿-卡库拉铜矿。"],
    [rss("Zijin buys a copper mine in Heilongjiang", "Zijin Mining bought the Tongshan copper mine in Heilongjiang."), "紫金矿业收购黑龙江铜山铜矿。"],
    [rss("Copper prices in China", "Spot copper on the Changjiang market rose."), "长江铜价上涨，市场中铝库存下降。"],
    [rss("Base metals rise", "LME base metals rose, led by aluminium."), "LME基本金属普遍上涨，其中铝价领涨。"],
    [rss("New steel grade", "A new steel grade lowers its aluminium content."), "新钢种降低钢中铝含量。"],
    [rss("Copper fabricators cut runs", "Copper fabricators in Zhejiang cut operating rates."), "浙江铜加工企业下调开工率。"],
    [rss("Shandong gold output", "Gold output in Shandong province rose in the first half."), "上半年山东黄金产量增长。"],
    // Round 2: the same kinds of phrase, found again (力拓 by the next character, the others by context).
    [rss("Ivanhoe steps up", "Ivanhoe Mines stepped up its expansion."), "艾芬豪矿业发力拓展业务。"],
    [rss("Port capacity", "Port capacity is being expanded."), "港口运力拓展，实力拓展，影响力拓展。"],
    [rss("Bauxite quality", "The bauxite's alumina-silica ratio is low."), "这批铝土矿中铝硅比偏低，矿石中铝的品位不高。"],
    [rss("Copper belt", "Copper industry along the river grows."), "沿江铜产业带与三江铜矿带、丽江铜矿的勘查进展。"],
    [rss("Gold demand in Shandong", "Gold consumption in Shandong rose."), "山东黄金消费量上升。"],
  ];
  for (const [input, summaryZh] of everyday) assert.equal(enforceIdentity(input, { titleZh: "", summaryZh }).summaryZh, summaryZh, summaryZh);
  // A real mention the input does not support is still caught, in each company's usual short forms.
  assert.equal(enforceIdentity(rss("Aluminium output rises", "Aluminium output rose."), { titleZh: "", summaryZh: "据中铝消息，铝产量上升。" }).summaryZh, "");
  for (const named of ["股东江铜集团称铜产量上升。", "龙头企业中铝集团扩产。", "力拓宣布扩产。", "力拓展示新的选矿技术。", "山东黄金产能提升。"])
    assert.equal(enforceIdentity(rss("Metal output rises", "Metal output rose."), { titleZh: "", summaryZh: named }).summaryZh, "", named);
  // 雅保 is a common rendering of Albemarle: the input's 雅保 supports a summary's 雅宝.
  assert.equal(
    enforceIdentity(
      { title: "雅保锂业务调整", text: "雅保宣布调整锂业务。", sourceKind: "web_list" },
      { titleZh: "雅宝调整锂业务", summaryZh: "雅宝宣布调整锂业务。" },
    ).identityGuard.outcome,
    "pass",
  );
  // The input's own rendering of a company supports the common Chinese name the summary uses.
  const codelco = { title: "智利国营铜业公司上调产量指引", text: "智利国营铜业公司上调了全年铜产量指引。", sourceKind: "web_list" };
  const copy = { titleZh: "智利国家铜业公司上调产量指引", summaryZh: "智利国家铜业公司上调全年铜产量指引。" };
  assert.equal(enforceIdentity(codelco, copy).identityGuard.outcome, "pass");
  assert.equal(
    enforceIdentity(rss("Rio-Tinto and Anglo-American", "Rio-Tinto and Anglo-American agreed terms."), { titleZh: "力拓与英美资源达成协议", summaryZh: "" })
      .identityGuard.outcome,
    "pass",
  );
  // Common other spellings map to a vocabulary tag instead of being dropped.
  const vocabulary = new Set<string>([...TOPIC_TAGS, ...ENTITY_TAGS]);
  for (const [spelling, tag] of [
    ["黄金", "金"],
    ["刚果(金)", "刚果（金）"],
    ["澳洲", "澳大利亚"],
    ["钯", "铂族金属"],
    ["rio tinto", "力拓"],
  ]) {
    assert.equal(TAG_SYNONYMS[spelling!], tag, spelling);
    assert.ok(vocabulary.has(tag!), tag);
  }
  assert.ok(
    Object.values(TAG_SYNONYMS).every((tag) => vocabulary.has(tag) || (CATEGORY_TAGS as readonly string[]).includes(tag)),
    "every synonym lands on a vocabulary tag",
  );
});

test("analysing the same revision again reuses every paid answer", async () => {
  scoreAnswers.CLEAR = [80, 70];
  const id = await article("CLEAR", { url: `https://example.com/CLEAR-again-${T}`, title: `CLEAR model release again ${T}` });
  const first = await analyzeArticle(id);
  assert.equal(first!.reused, false);
  await completeMaterialGrouping(id, 1, { addsValue: true, reason: "合成归组已完成" }, null);
  const hits = provider.hits();
  const again = await analyzeArticle(id);
  assert.equal(provider.hits(), hits, "no new requests");
  assert.deepEqual([again!.reused, again!.receiptIds], [true, first!.receiptIds]);
  assert.equal(
    (await sql`SELECT grouping_status FROM articles WHERE id=${id}`)[0]!.grouping_status,
    "complete",
    "reusing the same analysis preserves grouping",
  );
  const complete = await row(id);
  await sql`UPDATE receipts SET status = 'unknown' WHERE id = ${again!.receiptIds[1]!}`;
  await assert.rejects(analyzeArticle(id), /unknown outcome/);
  assert.deepEqual(await row(id), complete, "a same-receipt checkpoint must not hide complete analysis when scoring stops");
  assert.equal(provider.hits(), hits, "unknown score is not resent and prefilter evidence is reused");
});

const projection = async (id: string) =>
  (await sql`SELECT visibility, eligible, selected, score, summary, source_excerpt FROM publications WHERE article_id = ${id}`)[0]!;

test("mining labels control public admission independently of source tier, keywords or manual visibility", async () => {
  for (const [marker, title, label] of mining) {
    const id = await article(marker, { title, language: "zh", bodyText: `${marker}：${title}，附原始条件与数据，供核对。`.repeat(4) });
    await analyzeArticle(id);
    await publishArticle(id);
    const p = await projection(id);
    assert.deepEqual([p.visibility, p.eligible, p.selected], label === "BLOCK" ? ["withdrawn", false, false] : ["public", true, false], marker);
    assert.equal((await publicApp.inject(`/api/site/items/${id}`)).statusCode, label === "BLOCK" ? 404 : 200, marker);
    if (label === "BLOCK") {
      await setVisibility(id, { visibility: "public", reason: "synthetic override", version: 0 }, "test");
      assert.equal((await projection(id)).visibility, "withdrawn", "a visibility override cannot manufacture admission");
    }
  }
});

test("the manual 收录 choice outranks the prefilter both ways (AI-01 人工覆盖)", async () => {
  const text = (m: string, t: string) => `${m}：${t}，附原始条件与数据，供核对。${T}`.repeat(4);
  const blocked = await article("COAL", {
    url: `https://example.com/COAL-manual-${T}`,
    title: "独立煤矿复核公告",
    language: "zh",
    bodyText: text("COAL", "独立煤矿复核公告"),
  });
  await analyzeArticle(blocked);
  await publishArticle(blocked);
  assert.equal((await projection(blocked)).visibility, "withdrawn");
  await confirmedManualEdit(
    blocked,
    { fields: { relevance: "pass", summary: "人工导读：负责人复核后恢复收录。" }, reason: "synthetic 恢复收录", version: 0 },
    "test",
  );
  assert.equal((await projection(blocked)).visibility, "public", "恢复收录 outranks the model's BLOCK");
  assert.equal((await processArticle(blocked, { attemptTag: `manual-${T}` })).state, "block");
  assert.equal((await projection(blocked)).visibility, "public", "judging it again does not override 恢复收录");
  const passed = await article("COPPER", {
    url: `https://example.com/COPPER-manual-${T}`,
    title: "铜矿复核公告",
    language: "zh",
    bodyText: text("COPPER", "铜矿复核公告"),
  });
  await analyzeArticle(passed);
  await publishArticle(passed);
  assert.equal((await projection(passed)).visibility, "public");
  await confirmedManualEdit(passed, { fields: { relevance: "block" }, reason: "synthetic 不收录", version: 0 }, "test");
  assert.equal((await projection(passed)).visibility, "withdrawn", "不收录 outranks the model's PASS");
  assert.equal((await processArticle(passed, { attemptTag: `manual-${T}` })).state, "pass");
  assert.equal((await republishSource(SOURCE)).failed, 0);
  assert.equal((await projection(passed)).visibility, "withdrawn", "judging it again or republishing the source does not override 不收录");
  assert.equal((await projection(blocked)).visibility, "public", "nor 恢复收录");
  await assert.rejects(confirmedManualEdit(passed, { fields: { relevance: "unknown" }, reason: "synthetic", version: 1 }, "test"));
});

test("TASK-0780: a Chinese original stays off the site until its judgement is complete, through score failure, model stop and paused paid calls; a refused score still counts as judged", async () => {
  const body = "铜矿扩大产能的原始公告，附产量、地点和建设条件，供读者核对。".repeat(8);
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const id = await article("SCFAIL", { title: "铜矿扩产公告", language: "zh", bodyText: `SCFAIL：${body} (${T})` });
  assert.equal((await processArticle(id)).state, "unknown-receipt", "a lost score response remains unknown");
  const p = await projection(id);
  assert.equal(p?.visibility ?? "withdrawn", "withdrawn", "a prefilter PASS alone does not publish it");
  assert.equal((await publicApp.inject(`/api/site/items/${id}`)).statusCode, 404);
  for (const url of ["/feed/all.xml", "/api/v1/items?mode=all"]) {
    const exported = await publicApp.inject(url);
    assert.equal(exported.statusCode, 200);
    assert.ok(!exported.body.includes("SCFAIL"), "an unjudged item is in no public exit: " + url);
  }
  const [receipt] = await sql`SELECT r.status FROM analyses a JOIN receipts r ON r.id = a.receipt_ids[1] WHERE a.article_id = ${id}`;
  assert.equal(receipt!.status, "completed", "the scope receipt is applied even though scoring failed");
  await sql`UPDATE receipts SET status = 'unknown' WHERE subject = ${`article:${id}@1`} AND purpose = 'score_article'`;
  assert.equal((await processArticle(id)).state, "unknown-receipt");
  assert.equal((await projection(id))?.visibility ?? "withdrawn", "withdrawn", "unknown billing/score is still not a judgement");
  assert.equal((await sql`SELECT status FROM receipts WHERE subject = ${`article:${id}@1`} AND purpose = 'score_article'`)[0]!.status, "unknown");
  const refused = await article("SCREFUSED", { title: `钼矿公告 ${T}`, language: "zh", bodyText: `SCREFUSED：${body} (${T})` });
  await processArticle(refused);
  const refusal = await projection(refused);
  assert.deepEqual([refusal.visibility, refusal.selected, refusal.score], ["public", false, null], "a refused score is a finished judgement");
  const titleOnly = await article("TITLEONLY", { title: `TITLEONLY 铁矿许可 ${T}`, language: "zh", bodyText: null, excerpt: null, bodyStatus: "none" });
  await analyzeArticle(titleOnly);
  await publishArticle(titleOnly);
  assert.equal((await projection(titleOnly)).visibility, "withdrawn", "high scores and generated copy cannot publish title-only input");
  const before = provider.hits();
  const wasEnabled = config.modelCallsEnabled;
  config.modelCallsEnabled = false;
  const coal = await article("COAL", { url: `https://example.com/COAL-paused-${T}`, title: "独立煤矿生产公告", language: "zh", bodyText: `COAL：${body}` });
  try {
    await assert.rejects(processArticle(refused, { attemptTag: `off-${T}` }), /disabled/i);
    assert.equal((await projection(refused)).visibility, "public", "a model stop withdraws nothing already judged");
    const unknown = await article("UNKNOWN-NO-MODEL", { title: "铜矿标题", language: "zh", bodyText: body });
    await assert.rejects(processArticle(unknown), /disabled/i);
    assert.equal((await projection(unknown))?.visibility ?? "withdrawn", "withdrawn", "a Chinese original waits for its judgement");
    await assert.rejects(processArticle(coal), /disabled/i);
    assert.equal((await projection(coal))?.visibility ?? "withdrawn", "withdrawn", "not judged yet: not public");
    const off = new Error("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
    for (let i = 0; i < 12; i++) assert.equal((await afterFailure(coal, off, 1)).state, "waiting");
    const [waiting] = await sql`SELECT processing_state, processing_attempts FROM articles WHERE id = ${coal}`;
    assert.deepEqual({ ...waiting }, { processing_state: "new", processing_attempts: 0 }, "switched-off model calls wait without using up attempts");
    assert.equal(provider.hits(), before);
  } finally {
    config.modelCallsEnabled = wasEnabled;
  }
  const coalCalls = calls("COAL").length;
  assert.equal((await processArticle(coal)).state, "block");
  assert.equal((await projection(coal))?.visibility ?? "withdrawn", "withdrawn", "the BLOCK given after recovery keeps it out");
  assert.deepEqual(calls("COAL").slice(coalCalls), ["prefilter"]);
  const budgets = await sql<{ service: string; per_minute: number }[]>`SELECT service, per_minute FROM budgets`;
  await sql`UPDATE budgets SET per_minute = 0`;
  try {
    const paused = await article("PAUSED", { title: "钼矿公告", language: "zh", bodyText: `PAUSED：${body}` });
    const error = await processArticle(paused).then(
      () => assert.fail("paused paid calls cannot finish a judgement"),
      (e: unknown) => e,
    );
    assert.ok(error instanceof BudgetExceededError);
    assert.equal((await projection(paused))?.visibility ?? "withdrawn", "withdrawn", "paused paid calls (BR-COST-20) hold an unjudged item back");
    assert.equal((await afterFailure(paused, error, 1)).state, "waiting");
    const [held] = await sql`SELECT processing_state, processing_attempts FROM articles WHERE id = ${paused}`;
    assert.deepEqual({ ...held }, { processing_state: "new", processing_attempts: 0 }, "paused paid calls wait without using up attempts");
  } finally {
    for (const b of budgets) await sql`UPDATE budgets SET per_minute = ${b.per_minute} WHERE service = ${b.service}`;
  }
  // Judged, but the model's copy is missing: public on the source's own excerpt, only with full-text permission.
  await sql`UPDATE analyses SET summary_zh = NULL WHERE article_id = ${refused}`;
  await publishArticle(refused);
  const excerpted = await projection(refused);
  assert.equal(excerpted.visibility, "public");
  assert.ok(excerpted.source_excerpt.startsWith("来源摘录：SCREFUSED：") && excerpted.source_excerpt.includes("根据来源正文整理"));
  await sql`UPDATE sources SET site_fulltext = false WHERE id = ${SOURCE}`;
  await publishArticle(refused);
  assert.equal((await projection(refused)).visibility, "withdrawn", "no unlicensed source-text fallback");
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  await sql`UPDATE analyses SET prompt_version = 'prefilter@old-scope' WHERE article_id = ${refused}`;
  await publishArticle(refused);
  assert.equal((await projection(refused)).visibility, "public", "a prompt edit does not withdraw an admitted item");
  const known = await article("CURRENT-REVISION", { title: "锂矿公告", language: "zh", bodyText: body });
  await analyzeArticle(known);
  await publishArticle(known);
  assert.equal((await projection(known)).visibility, "public");
  await sql`UPDATE articles SET body_text = NULL, excerpt = NULL WHERE id = ${known}`;
  await publishArticle(known);
  assert.equal((await projection(known)).visibility, "withdrawn", "a title plus model copy cannot stand in for source material");
  await sql`UPDATE articles SET body_text = ${body}, revision = revision + 1 WHERE id = ${known}`;
  await publishArticle(known);
  const revised = await projection(known);
  assert.equal(revised.visibility, "public", "an item judged once stays public on its excerpt until its new revision is judged");
  assert.ok(revised.source_excerpt.startsWith("来源摘录："), "the old revision's copy is not reused");
});

test("TASK-0780: a Chinese original is not public while its scores are being bought; the finished judgement publishes it", async () => {
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const body = "铜矿扩建项目的原始公告，列明产能、地点与建设条件，供读者核对。".repeat(6);
  const id = await article("EARLY", { title: "铜矿扩建公告", language: "zh", bodyText: `EARLY：${body} (${T})` });
  const asked = gate();
  const release = gate();
  scoreHolds.set("EARLY", { asked: asked.open, release: release.promise });
  try {
    const run = processArticle(id);
    await Promise.race([asked.promise, run.then(() => assert.fail("finished before its score was answered"))]);
    assert.equal((await projection(id))?.visibility ?? "withdrawn", "withdrawn", "not public while its scores are still being bought");
    release.open();
    assert.equal((await run).state, "pass");
  } finally {
    release.open();
    scoreHolds.delete("EARLY");
  }
  const done = await projection(id);
  assert.equal(done.visibility, "public");
  assert.notEqual(done.score, null, "it goes public with its score");
  assert.match(done.summary, /EARLY/, "and with the model's summary");
});

test("TASK-0780: items the old rule published unjudged are taken down by the sweep and come back once judged; judged and manual items are left alone", async () => {
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const body = "铜矿扩建项目的原始公告，列明产能、地点与建设条件，供读者核对。".repeat(6);
  const wasEnabled = config.modelCallsEnabled;
  const legacy = await article("SWEEP", { title: "铜矿扩建公告", language: "zh", bodyText: `SWEEP：${body} (${T})` });
  const manual = await article("SWEEPMANUAL", { title: "铜矿复核公告", language: "zh", bodyText: `SWEEPMANUAL：${body} (${T})` });
  config.modelCallsEnabled = false;
  try {
    await assert.rejects(processArticle(legacy), /disabled/i);
    await assert.rejects(processArticle(manual), /disabled/i);
  } finally {
    config.modelCallsEnabled = wasEnabled;
  }
  const judged = await article("SWEEPJUDGED", { title: "锂矿扩建公告", language: "zh", bodyText: `SWEEPJUDGED：${body} (${T})` });
  await recordJudgement(judged);
  await publishArticle(judged);
  await confirmedManualEdit(manual, { fields: { relevance: "pass", summary: "人工导读：负责人核对后收录。" }, reason: "synthetic 收录", version: 0 }, "test");
  assert.equal((await projection(manual)).visibility, "public", "a person's 收录 stands in for the judgement");
  // What the old rule left behind: an unjudged Chinese original public on its excerpt.
  await sql`UPDATE publications SET visibility = 'public' WHERE article_id = ${legacy}`;
  const swept = await withdrawUnjudgedPublications(100);
  assert.equal(swept.withdrawn, 1);
  assert.deepEqual(
    [(await projection(legacy)).visibility, (await projection(judged)).visibility, (await projection(manual)).visibility],
    ["withdrawn", "public", "public"],
  );
  assert.deepEqual(await withdrawUnjudgedPublications(100), { checked: 0, withdrawn: 0, waiting: false }, "nothing left to take down");
  assert.equal((await processArticle(legacy)).state, "pass");
  const back = await projection(legacy);
  assert.equal(back.visibility, "public", "its finished judgement publishes it again");
  assert.notEqual(back.score, null);
});

test("TASK-0780 (Codex review #639): only a standing manual 收录 or rewrite replaces the judgement; the latest complete judgement decides; the sweep exempts what publishing exempts", async () => {
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const body = "铜矿扩建项目的原始公告，列明产能、地点与建设条件，供读者核对。".repeat(6);
  const judgement = (id: string, relevance: "pass" | "block", output: Record<string, unknown>) =>
    sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, selected, output)
      SELECT id, revision, 'model', 'fixture', 'fixture', ${relevance}, false, ${sql.json(output as never)} FROM articles WHERE id=${id}`;
  // A push mute alone is no 收录.
  const muted = await article("MUTED", { title: "铜矿扩建公告", language: "zh", bodyText: `MUTED：${body} (${T})` });
  await confirmedManualEdit(muted, { fields: { silent: true }, reason: "synthetic 静默", version: 0 }, "test");
  assert.equal((await projection(muted)).visibility, "withdrawn", "muting pushes does not admit an unjudged item");
  // A person's rewrite that conflicts with a new source revision no longer stands for that revision.
  const rewritten = await article("REWRITTEN", { title: "铜矿改写公告", language: "zh", bodyText: `REWRITTEN：${body} (${T})` });
  await confirmedManualEdit(rewritten, { fields: { summary: "人工导读：负责人核对后改写。" }, reason: "synthetic 改写", version: 0 }, "test");
  assert.equal((await projection(rewritten)).visibility, "public", "a standing rewrite admits");
  const standing = await article("STANDING", { title: "铜矿扩建公告", language: "zh", bodyText: `STANDING：${body} (${T})` });
  await confirmedManualEdit(standing, { fields: { summary: "人工导读：负责人核对后改写。" }, reason: "synthetic 改写", version: 0 }, "test");
  // The source changes under the rewrite; the old rule's item stays public until something publishes it again.
  await sql`UPDATE articles SET body_text = ${`REWRITTEN：原文已更新，产能与地点均有改动。(${T})`}, revision = revision + 1 WHERE id = ${rewritten}`;
  // PASS, then BLOCK, then a third round only prefiltered: the BLOCK stands until that round finishes.
  const rounds = await article("ROUNDS", { title: "铜矿扩建公告", language: "zh", bodyText: `ROUNDS：${body} (${T})` });
  await judgement(rounds, "pass", { scores: null, writer: "fixture" });
  await publishArticle(rounds);
  assert.equal((await projection(rounds)).visibility, "public");
  await judgement(rounds, "block", { scores: null, writer: "fixture" });
  await publishArticle(rounds);
  assert.equal((await projection(rounds)).visibility, "withdrawn");
  await judgement(rounds, "pass", { prefilter: { relevance: "pass" } });
  await publishArticle(rounds);
  assert.equal((await projection(rounds)).visibility, "withdrawn", "an old PASS does not stand in for an unfinished round after a BLOCK");
  // The old rule left an unjudged item public with an override row that only records a visibility click.
  const clicked = await article("CLICKED", { title: "铜矿扩建公告", language: "zh", bodyText: `CLICKED：${body} (${T})` });
  await publishArticle(clicked);
  await sql`INSERT INTO editorial_overrides (article_id, visibility, reason, version, updated_by) VALUES (${clicked}, 'public', 'synthetic click', 1, 'test')`;
  await sql`UPDATE publications SET visibility = 'public' WHERE article_id IN (${clicked}, ${muted})`;
  const swept = await withdrawUnjudgedPublications(100);
  assert.ok(swept.withdrawn >= 3);
  assert.deepEqual(
    [
      (await projection(clicked)).visibility,
      (await projection(muted)).visibility,
      (await projection(rewritten)).visibility,
      (await projection(standing)).visibility,
    ],
    ["withdrawn", "withdrawn", "withdrawn", "public"],
    "a visibility click, a mute and a rewrite in conflict with its source are swept; a standing rewrite is not",
  );
  // A finished judgement stored before relevance was (NULL) still counts; a later prefilter PASS does not undo it.
  const legacy = await article("LEGACYNULL", { title: "铜矿扩建公告", language: "zh", bodyText: `LEGACYNULL：${body} (${T})` });
  await sql`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, selected, score, output)
    SELECT id, revision, 'model', 'fixture', 'fixture', NULL, false, 82, ${sql.json({ scores: { total: 82 }, writer: "fixture" } as never)} FROM articles WHERE id=${legacy}`;
  await publishArticle(legacy);
  assert.equal((await projection(legacy)).visibility, "public");
  await judgement(legacy, "pass", { prefilter: { relevance: "pass" } });
  await publishArticle(legacy);
  assert.equal((await projection(legacy)).visibility, "public", "an old finished judgement with no stored relevance is not a BLOCK");
  assert.equal((await withdrawUnjudgedPublications(100)).withdrawn, 0, "nor does the sweep take it down");
});

test("BR-PUB-08: judging a selected Chinese original again keeps its last complete projection until the new judgement commits", async () => {
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const body = "铜矿扩建项目的原始公告，列明产能、地点与建设条件，供读者核对。".repeat(6);
  const id = await article("REJUDGE", { title: "铜矿扩建公告", language: "zh", bodyText: `REJUDGE：${body} (${T})` });
  assert.equal((await processArticle(id)).state, "pass");
  await completeMaterialGrouping(id, 1, { addsValue: true, reason: "合成已完成归组" }, null);
  await publishArticle(id);
  const first = await projection(id);
  assert.deepEqual([first.visibility, first.selected], ["public", true]);
  assert.match(first.summary, /理解摘要 REJUDGE/);
  const ledger = async () => (await sql<{ op: string }[]>`SELECT op FROM selected_ledger WHERE article_id = ${id} ORDER BY seq`).map((r) => r.op);
  const judgements = async () => (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM analyses WHERE article_id = ${id}`)[0]!.n;
  const committed = await judgements();
  const asked = gate();
  const release = gate();
  scoreHolds.set("REJUDGE", { asked: asked.open, release: release.promise });
  let run: Promise<{ state: string }> | undefined;
  try {
    run = processArticle(id, { attemptTag: `rejudge-${T}` });
    await Promise.race([asked.promise, run.then(() => assert.fail("finished before its score was answered"))]);
    const during = await projection(id);
    assert.deepEqual(
      [during.visibility, during.selected, during.score, during.summary],
      [first.visibility, first.selected, first.score, first.summary],
      "no half-finished copy while the same revision is judged again",
    );
    assert.equal(await judgements(), committed, "no scope-only judgement is committed over a complete one");
    release.open();
    assert.equal((await run).state, "pass");
  } finally {
    release.open();
    await run?.catch(() => undefined); // a failed assertion must not leave the judgement running into the next test
    scoreHolds.delete("REJUDGE");
  }
  assert.equal(calls("REJUDGE").filter((step) => step === "prefilter").length, 2, "the second judgement bought its own answers");
  const done = await projection(id);
  assert.deepEqual([done.visibility, done.selected], ["public", true]);
  assert.ok(!(await ledger()).includes("remove"), "the selected set never lost it");
  // Exercise the actual service request gate; cumulative amount no longer stops a rejudgement.
  const savedBudgets = await sql<{ service: string; per_minute: number }[]>`SELECT service,per_minute FROM budgets`;
  await sql`UPDATE budgets SET per_minute=0`;
  try {
    await assert.rejects(processArticle(id, { attemptTag: `outage-${T}` }), BudgetExceededError);
  } finally {
    for (const budget of savedBudgets) await sql`UPDATE budgets SET per_minute=${budget.per_minute} WHERE service=${budget.service}`;
  }
  const failed = await projection(id);
  assert.deepEqual(
    [failed.visibility, failed.selected, failed.score, failed.summary],
    [done.visibility, done.selected, done.score, done.summary],
    "a failed judgement of the same revision keeps the last complete one",
  );
  assert.ok(!(await ledger()).includes("remove"), "nor does a failed one take it out of the selected set");
  prefilterLabels.set("REJUDGE", "BLOCK");
  try {
    assert.equal((await processArticle(id, { attemptTag: `block-${T}` })).state, "block");
  } finally {
    prefilterLabels.delete("REJUDGE");
  }
  assert.equal((await projection(id)).visibility, "withdrawn", "a BLOCK on a later judgement still withdraws it");
  assert.equal((await ledger()).at(-1), "remove");
});

test("material a hot_signal source never had judged stays out once the source becomes editorial", async () => {
  const signal = `${SOURCE}-signal`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, site_fulltext, next_fetch_at)
    VALUES (${signal}, 'Test signal source', 'rss', 'T1', 'hot_signal', true, '2100-01-01')`;
  await ensureModelSourceFixture(signal, ["https://example.com/source"]);
  const { articleId: id } = await upsertMaterial({
    sourceId: signal,
    url: `https://example.com/COAL-signal-${T}`,
    title: "独立煤矿生产公告",
    language: "zh",
    bodyText: `COAL：独立煤矿生产公告，附产量与地点，供核对。${T}`.repeat(4),
    bodyStatus: "ok",
    via: "fetch",
    publishedAt: new Date("2026-09-28T01:02:03Z"),
  } as never);
  const hits = provider.hits();
  assert.equal((await processArticle(id)).state, "skipped");
  await publishArticle(id);
  await sql`UPDATE sources SET participation_mode = 'editorial' WHERE id = ${signal}`;
  assert.equal((await republishSource(signal)).failed, 0);
  assert.equal((await projection(id)).visibility, "withdrawn", "nothing will ever judge it, so it is not admitted");
  assert.equal((await publicApp.inject(`/api/site/items/${id}`)).statusCode, 404);
  assert.equal(provider.hits(), hits, "nothing was judged or paid for");
});

test("empty, punctuation-only and under-20-character source text cannot be replaced by high-score model writing", async () => {
  // Under 20 characters as the writer reads it is a title-only card: it waits for material (Owner 2026-11-08, TASK-0598).
  const texts = [null, " \n\t", "。！？……", "产能10万吨", "产能10万吨，铜矿建设公告已获批准并开工建设"];
  for (const [i, text] of texts.entries()) {
    const usable = i === 4;
    const id = await article(`empty-${i}`, { title: `EMPTYCASE 铜矿建设公告 ${T}-${i}`, bodyText: text, excerpt: null, language: "zh", bodyStatus: "none" });
    const before = calls("EMPTYCASE").length;
    const analyzed = await analyzeArticle(id);
    assert.equal(analyzed!.output!.score, usable ? 80 : null, "no paid score without usable evidence");
    assert.equal(!!analyzed!.output!.summaryZh, usable, "no generated copy without usable evidence");
    assert.equal(!!analyzed!.awaitingBody, !usable, "the content job reads the body again");
    if (!usable) assert.deepEqual([analyzed!.receiptIds, calls("EMPTYCASE").length], [[], before], "no model request");
    await publishArticle(id);
    assert.equal((await publicApp.inject(`/api/site/items/${id}`)).statusCode, usable ? 200 : 404);
  }
});

test("a trimmed lowercase PASS is parsed as PASS", async () => {
  const id = await article("TRIMMED", { title: `TRIMMED 铜矿许可 ${T}`, language: "zh" });
  await analyzeArticle(id);
  await publishArticle(id);
  assert.equal((await row(id)).output.prefilter.label, "PASS");
  assert.equal((await publicApp.inject(`/api/site/items/${id}`)).statusCode, 200);
});

test("current input metadata keeps its new scope receipt after score failure", async () => {
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const id = await article("SCFAIL", {
    url: `https://example.com/SCFAIL-metadata-${T}`,
    title: "铜矿扩产公告",
    language: "zh",
    bodyText: `SCFAIL：铜矿项目扩大产能，公告说明地点、产量和原始条件。${T}`.repeat(4),
  });
  assert.equal((await processArticle(id)).state, "unknown-receipt", "a lost response remains unknown");
  assert.equal((await projection(id))?.visibility ?? "withdrawn", "withdrawn", "not judged: not public (TASK-0780)");
  try {
    await sql`UPDATE sources SET name = '来源名称已核正' WHERE id = ${SOURCE}`;
    const hits = provider.hits();
    await publishArticle(id);
    assert.equal((await projection(id))?.visibility ?? "withdrawn", "withdrawn", "a rename alone publishes nothing and pays nothing");
    assert.equal(provider.hits(), hits);
    assert.equal((await processArticle(id)).state, "unknown-receipt", "a lost response remains unknown");
    const [material] = await sql`SELECT revision FROM articles WHERE id = ${id}`;
    const receipts = await sql`SELECT id, status, request->>'userHash' AS input_hash FROM receipts
      WHERE purpose = 'prefilter_article' AND subject = ${`article:${id}@1`} ORDER BY id`;
    assert.equal(material!.revision, 1);
    assert.equal(receipts.length, 2);
    assert.notEqual(receipts[0]!.input_hash, receipts[1]!.input_hash);
    assert.ok(receipts.every((receipt) => receipt.status === "completed"));
    assert.ok((await row(id)).receipt_ids.includes(receipts[1]!.id));
    const current = await projection(id);
    assert.deepEqual([current?.visibility ?? "withdrawn", current?.selected ?? false, current?.score ?? null], ["withdrawn", false, null]);
  } finally {
    await sql`UPDATE sources SET name = 'Test analyze source' WHERE id = ${SOURCE}`;
  }
});

test("structure distinguishes composite scope and legacy missing scope stays unknown", () => {
  assert.equal(StructureSchema.parse({}).scope, "unknown");
  assert.equal(StructureSchema.parse({ scope: "single" }).scope, "single");
  const run = {
    prefilter: { label: "PASS" as const, reason: "", model: "fixture", receiptId: 1, reused: false },
    scores: null,
    writing: null,
    structure: {
      model: "fixture",
      scope: "composite" as const,
      category: null,
      tags: [],
      subjects: [],
      fact: { title: "不可当作单一事件" },
      geography: null as never,
      company_context: [],
      receiptId: 1,
      reused: false,
    },
  };
  const normalized = normalizeAnalysis(run);
  assert.equal(normalized.scope, "composite");
  assert.equal(normalized.fact, null);
});

test("structure failure settles its receipt without starting a writing request", async () => {
  const id = await article("STFAIL");
  await assert.rejects(analyzeArticle(id), /HTTP 400.*invalid structure request/);
  assert.equal((await sql`SELECT status FROM receipts WHERE subject=${`article:${id}@1`} AND purpose='structure_article'`)[0].status, "failed");
  assert.deepEqual(calls("STFAIL").sort(), ["prefilter", "score", "score", "structure"]);
});

test("wording only runs for configured matches, reuses its paid result and retains the accounting", async (t) => {
  const rules = READER_WORDING as Array<readonly [RegExp, string]>;
  rules.push([/翻译/u, "改为整理"]);
  t.after(() => {
    rules.length = 0;
  });
  const id = await article("WMEND");
  await analyzeArticle(id);
  const result = await row(id);
  assert.equal(result.title_zh, "整理标题 WMEND");
  assert.equal(calls("WMEND").filter((s) => s === "wording").length, 1);
  const [receipt] = await sql`SELECT id,status FROM receipts WHERE subject=${`article:${id}@1`} AND purpose='mend_wording'`;
  assert.equal(receipt!.status, "completed");
  assert.ok(result.receipt_ids.map(String).includes(String(receipt!.id)));
  const before = provider.hits();
  const reused = (await analyzeArticle(id))!;
  assert.equal(reused.output!.titleZh, "整理标题 WMEND");
  assert.equal(reused.reused, true);
  assert.equal(provider.hits(), before, "all received outputs are reused, including the one wording request");
});

for (const marker of ["WNUMBER", "WIDENTITY", "WBAD", "WKEEP", "WREFUSE"])
  test(`wording ${marker} keeps the qualified first copy without another correction`, async (t) => {
    const rules = READER_WORDING as Array<readonly [RegExp, string]>;
    rules.push([/翻译/u, "改为整理"]);
    t.after(() => {
      rules.length = 0;
    });
    const id = await article(marker);
    await analyzeArticle(id);
    assert.equal((await row(id)).title_zh, `翻译标题 ${marker}`);
    assert.equal(calls(marker).filter((s) => s === "wording").length, 1);
    assert.equal((await sql`SELECT id FROM receipts WHERE subject=${`article:${id}@1`} AND purpose='mend_wording'`).length, 1);
  });

test("an unrun analysis has no model judgement or invented score", () => {
  const out = normalizeAnalysis({ prefilter: null, scores: null, writing: null, structure: null });
  assert.deepEqual([out.relevance, out.selected, out.score, out.scoreModel], ["unknown", false, null, null]);
  assert.deepEqual([out.titleZh, out.summaryZh, out.geography], ["", "", null]);
});

// TASK-0594: copy that came back without a summary used to end as "analyzed" and never reached readers.
const processing = async (id: string) =>
  (
    await sql<{ processing_state: string; processing_error: string | null; processing_retry_at: Date | null }[]>`
    SELECT processing_state, processing_error, processing_retry_at FROM articles WHERE id = ${id}`
  )[0]!;

test("TASK-0594: empty model copy is written again under a new receipt; the judging steps are reused", async () => {
  assert.deepEqual(parseTranslateOutput("title_zh: 标题\nsummary_zh:"), { titleZh: "标题", summaryZh: "", bodyZh: "" }, "an empty label is no summary");
  emptySummaries.set("COPYGAP", 1);
  const id = await article("COPYGAP");
  const first = await processArticle(id);
  assert.equal(first.state, "copy-retry");
  const waiting = await processing(id);
  assert.equal(waiting.processing_state, "new", "not settled as analyzed: the safety net picks it up again");
  assert.match(waiting.processing_error!, /^copy_incomplete: /);
  const wait = waiting.processing_retry_at!.getTime() - Date.now();
  assert.ok(wait > 25 * 60_000 && wait <= 30 * 60_000, "the rewrite waits its own time");
  assert.equal((await projection(id)).visibility, "withdrawn", "a foreign item without a summary stays off the site meanwhile");
  const judged = calls("COPYGAP").filter((s) => s !== "summarize");
  assert.equal(calls("COPYGAP").filter((s) => s === "summarize").length, 1);
  const second = await processArticle(id);
  assert.equal(second.state, "pass");
  assert.deepEqual(
    calls("COPYGAP").filter((s) => s !== "summarize"),
    judged,
    "only the writing is asked again",
  );
  assert.equal(calls("COPYGAP").filter((s) => s === "summarize").length, 2);
  const r = await row(id);
  assert.deepEqual([r.relevance, r.title_zh, r.output.copyAttempt], ["pass", "翻译标题 COPYGAP", 1]);
  assert.equal((await projection(id)).visibility, "public");
  const writes = await sql`SELECT logical_key FROM receipts WHERE subject = ${`article:${id}@1`} AND purpose = 'summarize_article'`;
  assert.equal(new Set(writes.map((w) => w.logical_key)).size, 2, "the rewrite does not reuse the empty answer");
  const hits = provider.hits();
  assert.equal((await analyzeArticle(id))!.output!.relevance, "pass");
  assert.equal(provider.hits(), hits, "judging the revision again reuses the copy that worked");
});

test("TASK-0594: copy that stays empty ends in failed with its reason, after two rewrites", async () => {
  emptySummaries.set("COPYDEAD", Number.POSITIVE_INFINITY);
  const id = await article("COPYDEAD");
  assert.equal((await processArticle(id)).state, "copy-retry");
  assert.equal((await processArticle(id)).state, "copy-retry");
  assert.ok((await processing(id)).processing_retry_at!.getTime() - Date.now() > 170 * 60_000, "the second rewrite waits longer");
  assert.equal((await processArticle(id)).state, "copy-failed");
  const failed = await processing(id);
  assert.equal(failed.processing_state, "failed");
  assert.match(failed.processing_error!, /^copy_incomplete: 模型 3 次/);
  assert.equal(calls("COPYDEAD").filter((s) => s === "summarize").length, 3);
  emptySummaries.delete("COPYDEAD");
});

test("TASK-0594: a Chinese original read from a PDF goes public on its own excerpt when the copy comes back empty", async () => {
  emptySummaries.set("COPYZH", Number.POSITIVE_INFINITY);
  await sql`UPDATE sources SET site_fulltext = true WHERE id = ${SOURCE}`;
  const body = "山东黄金矿业股份有限公司关于子公司金矿扩产项目获得批复的公告，附产量与投资额。".repeat(6);
  // content/extract.ts keeps PDF text "unconfirmed": not shown as the full body, but the source's own words.
  const id = await article("COPYZH", { title: `山东黄金：关于金矿扩产的公告 ${T}`, language: "zh-CN", bodyText: `COPYZH：${body}`, bodyStatus: "unconfirmed" });
  assert.equal((await processArticle(id)).state, "copy-retry");
  const p = await projection(id);
  assert.equal(p.visibility, "public");
  assert.equal(p.summary, null);
  assert.ok(p.source_excerpt.startsWith("来源摘录：COPYZH：山东黄金"));
  const [pub] = await sql`SELECT body_mode FROM publications WHERE article_id = ${id}`;
  assert.equal(pub!.body_mode, "summary", "the PDF text itself is still not shown as the full body");
  // Without full-text permission there is no excerpt: it waits for the rewrite.
  await sql`UPDATE sources SET site_fulltext = false WHERE id = ${SOURCE}`;
  await publishArticle(id);
  assert.equal((await projection(id)).visibility, "withdrawn");
  emptySummaries.delete("COPYZH");
});

test("TASK-0594: items left behind before rewrites existed are found and handed back once", async () => {
  emptySummaries.set("COPYLEGACY", 1);
  const id = await article("COPYLEGACY");
  await processArticle(id);
  // What the old program left: analyzed, with the empty copy as its last judgement.
  await sql`UPDATE articles SET processing_state='analyzed', processing_error=NULL, processing_retry_at=NULL WHERE id=${id}`;
  const found = async () => {
    for (let after: string | null = null; ; ) {
      const page = await incompleteCopyCandidates(after, 500);
      if (!page.length) return undefined;
      const hit = page.find((c) => c.id === id);
      if (hit) return hit;
      after = page[page.length - 1]!.id;
    }
  };
  assert.equal((await found())?.writer, "summarize");
  assert.equal(await resumeIncompleteCopy(id), true);
  assert.equal((await processing(id)).processing_state, "new");
  assert.equal(await found(), undefined, "a queued item is not found again");
  assert.equal(await resumeIncompleteCopy(id), false);
  assert.equal((await processArticle(id)).state, "pass", "the rewrite writes the copy");
});

test("TASK-0594: an item an operator withdrew is skipped without ending the scan for later items", async () => {
  emptySummaries.set("COPYHELD", 1);
  emptySummaries.set("COPYOPEN", 1);
  const first = await article("COPYHELD");
  const second = await article("COPYOPEN");
  for (const id of [first, second]) {
    await processArticle(id);
    await sql`UPDATE articles SET processing_state='analyzed', processing_error=NULL, processing_retry_at=NULL WHERE id=${id}`;
  }
  // Ids are random. The bug only shows when the withdrawn item sorts first, so withdraw the smaller id.
  const [held, open] = first < second ? [first, second] : [second, first];
  await sql`INSERT INTO editorial_overrides(article_id, visibility) VALUES(${held}, 'withdrawn')
    ON CONFLICT (article_id) DO UPDATE SET visibility='withdrawn'`;
  // Limit 1: before the fix a page whose only match was the held item came back empty after filtering, and the
  // caller took that as the end of the scan.
  let foundOpen = false;
  for (let after: string | null = null; ; ) {
    const page = await incompleteCopyCandidates(after, 1);
    if (!page.length) break;
    assert.notEqual(page[0]!.id, held, "a withdrawn item is never handed back");
    if (page[0]!.id === open) foundOpen = true;
    after = page[page.length - 1]!.id;
  }
  assert.ok(foundOpen, "the scan reaches the open item that sorts after the withdrawn one");
  emptySummaries.delete("COPYHELD");
  emptySummaries.delete("COPYOPEN");
});

test("after a judgement is committed its per-article shadow is queued once, never for a BLOCK; switched off or refused by the queue, the article goes on as before", async (t) => {
  const shadowJobs = async (id: string) =>
    (await sql<{ data: Record<string, unknown> }[]>`SELECT data FROM pgboss.job WHERE name = ${observeQueue.name} AND data->>'articleId' = ${id}`).map(
      (j) => j.data,
    );
  const lowArticle = (name: string) => article("LOW", { url: `https://example.com/LOW-${name}-${T}`, title: `LOW ${name} ${T}` });
  const settled = async (id: string) =>
    (
      await sql<
        { state: string; analyses: number }[]
      >`SELECT a.processing_state AS state, (SELECT count(*)::int FROM analyses WHERE article_id = a.id) AS analyses
      FROM articles a WHERE a.id = ${id}`
    )[0];

  const id = await lowArticle("observe");
  assert.equal((await processArticle(id)).state, "pass");
  const [latest] = await sql<{ id: number }[]>`SELECT id FROM analyses WHERE article_id = ${id} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(await shadowJobs(id), [{ lane: "news", articleId: id, analysisId: latest!.id, language: "en" }]);
  assert.equal((await sql`SELECT 1 FROM enrichment.analysis_checks WHERE article_id = ${id}`).length, 0, "the content job only queues it");

  const blocked = await article("OFFTOPIC", { url: `https://example.com/OFFTOPIC-observe-${T}`, title: `OFFTOPIC observe ${T}` });
  assert.equal((await processArticle(blocked)).state, "block");
  assert.deepEqual(await shadowJobs(blocked), [], "a BLOCK is not checked");

  await sql`INSERT INTO settings (key, value, updated_by) VALUES ('observe.articles', ${sql.json("off" as never)}, 'test')`;
  try {
    assert.equal(await articleObserveEnabled({ maxAgeMs: 0 }), false);
    const off = await lowArticle("observe-off");
    assert.equal((await processArticle(off)).state, "pass");
    assert.deepEqual(await shadowJobs(off), [], "nothing is queued while it is switched off");
    assert.deepEqual(await settled(off), { state: "analyzed", analyses: 2 });
  } finally {
    await sql`DELETE FROM settings WHERE key = 'observe.articles'`;
    assert.equal(await articleObserveEnabled({ maxAgeMs: 0 }), true);
  }

  const warned = t.mock.method(console, "warn", () => {});
  await sql.unsafe(`CREATE FUNCTION analyze_test_refuse_shadow() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'synthetic queue refusal'; END$$;
    CREATE TRIGGER analyze_test_refuse_shadow BEFORE INSERT ON pgboss.job FOR EACH ROW
      WHEN (NEW.name = '${observeQueue.name}') EXECUTE FUNCTION analyze_test_refuse_shadow()`);
  try {
    const refused = await lowArticle("observe-refused");
    assert.equal((await processArticle(refused)).state, "pass", "a refused shadow job does not fail the article");
    assert.deepEqual(await shadowJobs(refused), []);
    assert.deepEqual(await settled(refused), { state: "analyzed", analyses: 2 });
    assert.equal((await sql`SELECT 1 FROM publications WHERE article_id = ${refused}`).length, 1, "it was published as usual");
  } finally {
    await sql.unsafe("DROP TRIGGER analyze_test_refuse_shadow ON pgboss.job; DROP FUNCTION analyze_test_refuse_shadow()");
  }
  assert.ok(warned.mock.calls.some((call) => String(call.arguments[0]).includes("article observe not queued")));
});
