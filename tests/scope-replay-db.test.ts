// The rule layer's read-only replay (TASK-0786, scripts/scope-replay.ts) on a seeded database: it reads only the latest
// prefilter verdict of each article in the window, tallies agreement per rule, lists the disagreements, writes nothing
// and refuses to run outside a read-only transaction.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { AGREED_SAMPLE, renderReport, runScopeReplay, summaryLines, tallyScope } from "../scripts/scope-replay.ts";

after(closeDb);

const now = new Date("2026-12-04T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

async function source(id: string, name: string) {
  await sql`INSERT INTO sources(id,name,kind) VALUES(${id},${name},'rss')`;
}
async function judged(id: string, sourceId: string, title: string, label: string | null, at: Date, body: string | null = null) {
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,body_text,raw)
    VALUES(${id},${sourceId},${`k-${id}`},${`https://example.invalid/${id}`},${title},${at},${at},${body},'{}'::jsonb)`;
  const output = label ? { prefilter: { label, reason: `理由-${id}` } } : { scores: null };
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,selected,output,created_at)
    VALUES(${id},1,'model',${label === "BLOCK" ? "block" : "pass"},false,${sql.json(output)},${at})`;
}

test("the replay tallies the latest prefilter verdict per rule and lists every disagreement, writing nothing", async () => {
  await source("scope-agri", "合成省农业农村厅 · 要闻");
  await source("scope-env", "合成省生态环境厅 · 要闻");
  await source("scope-media", "合成有色网 · 行业资讯");
  // general department, no mining word: two the model also blocked, one it passed
  await judged("sr-1", "scope-agri", "全省秋粮收购工作会议召开", "BLOCK", hoursAgo(5));
  await judged("sr-2", "scope-agri", "农机购置补贴公示", "BLOCK", hoursAgo(6));
  await judged("sr-3", "scope-agri", "高标准农田建设推进会", "PASS", hoursAgo(7));
  // general department with a mining word in the body head: left to the model, whatever it said
  await judged("sr-4", "scope-agri", "取水许可审批公示", "PASS", hoursAgo(8), "某铅锌矿选矿厂取水");
  // adjacent department, no mining word: model UNKNOWN is a disagreement too
  await judged("sr-5", "scope-env", "生态文明思想研讨会举行", "UNKNOWN", hoursAgo(9));
  // routine title from a trade source, no mining word
  await judged("sr-6", "scope-media", "党支部开展主题教育", "BLOCK", hoursAgo(10));
  // outside the window, and an article whose latest judgement has no prefilter answer: neither counts
  await judged("sr-7", "scope-agri", "老新闻", "BLOCK", hoursAgo(24 * 20));
  await judged("sr-8", "scope-agri", "尚未预筛", null, hoursAgo(3));
  // sr-2 was revised and judged again: the later judgement of the current revision supersedes the earlier one
  await sql`UPDATE articles SET revision = 2 WHERE id = 'sr-2'`;
  await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,selected,output,created_at)
    VALUES('sr-2',2,'model','pass',false,${sql.json({ prefilter: { label: "PASS", reason: "复判" } })},${hoursAgo(1)})`;

  // judged, then the article was revised before any new verdict: the stored material is not what the model saw
  await judged("sr-9", "scope-agri", "全省春耕备耕工作部署", "PASS", hoursAgo(4));
  await sql`UPDATE articles SET revision = 2 WHERE id = 'sr-9'`;

  // judged after the window's end: a replay pinned to `now` never sees it
  await judged("sr-10", "scope-agri", "明天的会议", "UNKNOWN", hoursAgo(-24));

  const before = await sql`SELECT (SELECT count(*) FROM analyses)::int AS analyses, (SELECT count(*) FROM articles)::int AS articles`;
  const report = await runScopeReplay(sql, { days: 14, now });
  const afterCounts = await sql`SELECT (SELECT count(*) FROM analyses)::int AS analyses, (SELECT count(*) FROM articles)::int AS articles`;
  assert.deepEqual(afterCounts, before);

  assert.equal(report.judged, 6);
  assert.equal(report.stale, 1);
  // Agreed blocks are sampled for judging too: agreeing with the model is not being right.
  assert.deepEqual(report.agreedSample.map((d) => d.articleId).sort(), ["sr-1", "sr-6"]);
  assert.deepEqual(report.byLabel, { PASS: 3, BLOCK: 2, UNKNOWN: 1 });
  const general = report.rules.find((r) => r.rule === "general-department")!;
  assert.deepEqual([general.blocks, general.modelBlock, general.modelPass, general.modelUnknown], [3, 1, 2, 0]);
  const adjacent = report.rules.find((r) => r.rule === "adjacent-department")!;
  assert.deepEqual([adjacent.blocks, adjacent.modelUnknown], [1, 1]);
  const routine = report.rules.find((r) => r.rule === "routine-admin")!;
  assert.deepEqual([routine.blocks, routine.modelBlock], [1, 1]);
  assert.equal(report.savedCalls, 5);
  assert.deepEqual(report.disagreements.map((d) => d.articleId).sort(), ["sr-2", "sr-3", "sr-5"]);
  assert.equal(report.disagreements.find((d) => d.articleId === "sr-2")!.reason, "复判");
  assert.match(summaryLines(report).join("\n"), /只读事务：是/);
  assert.match(summaryLines(report).join("\n"), /不回放 1 篇/);
  assert.match(renderReport(report), /高标准农田建设推进会/);
  assert.match(renderReport(report), /全省秋粮收购工作会议召开/);
  assert.match(renderReport(report), /不贴公开看板/);
});

test("the replay refuses a transaction that is not read-only", async () => {
  // Simulate a server that ignores SET TRANSACTION READ ONLY: the check inside the transaction must stop the read.
  const fake = {
    begin: async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = (strings: TemplateStringsArray) =>
        strings.join("").includes("transaction_read_only") ? Promise.resolve([{ read_only: "off" }]) : Promise.resolve([]);
      return fn(tx);
    },
  };
  await assert.rejects(() => runScopeReplay(fake as never, { days: 1, now }), /not read-only/);
});

test("agreement bounds are Wilson bounds and an empty rule reports no agreement", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    article_id: `x${i}`,
    label: i === 0 ? ("PASS" as const) : ("BLOCK" as const),
    reason: null,
    source_name: "合成省卫生健康委员会 · 要闻",
    title: `卫生健康工作会议 ${i}`,
    excerpt: null,
    body_head: null,
  }));
  const r = tallyScope(rows, { generatedAt: now.toISOString(), windowDays: 1 });
  const general = r.rules.find((t) => t.rule === "general-department")!;
  assert.equal(general.blocks, 200);
  assert.equal(general.agreement.rate, 0.995);
  assert.ok(general.agreement.lower > 0.97 && general.agreement.lower < 0.995);
  assert.equal(r.rules.find((t) => t.rule === "routine-admin")!.blocks, 0);
  assert.match(summaryLines(r).join("\n"), /routine-admin：规则挡 0.*一致 —/);
});

test("the agreed-block sample is capped per rule and does not depend on row order", () => {
  const rows = Array.from({ length: AGREED_SAMPLE + 100 }, (_, i) => ({
    article_id: `y${i}`,
    label: "BLOCK" as const,
    reason: null,
    source_name: "合成省交通运输厅 · 要闻",
    title: `交通运输工作会议 ${i}`,
    excerpt: null,
    body_head: null,
  }));
  const meta = { generatedAt: now.toISOString(), windowDays: 1 };
  const forward = tallyScope(rows, meta).agreedSample.map((d) => d.articleId);
  const backward = tallyScope([...rows].reverse(), meta).agreedSample.map((d) => d.articleId);
  assert.equal(forward.length, AGREED_SAMPLE);
  assert.deepEqual(backward, forward);
});
