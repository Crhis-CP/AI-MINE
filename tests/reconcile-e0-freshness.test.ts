import "./setup.ts";
// TASK-0782: the daily reconciliation counts E0 (items on the site without a judgement) and, on Mondays, tells the
// week's lateness by cause. No network, no model. The platform's bill against ours is TASK-1000 (ops overview).
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { type Freshness, freshnessOf, JUDGEMENT_STEPS, type Reconciliation, reconcile, reconcileLines } from "@amp/backend/operations/reconcile";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { accountOutHours } from "../packages/backend/src/providers/receipts.ts";
import { freshnessRows } from "../packages/backend/src/publication/items.ts";
import { countUnjudgedPublications } from "../packages/backend/src/publication/publish.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

const H = 3600_000;
const DAY = "2026-11-18";
const DAY_START = Date.parse("2026-11-17T16:00:00Z");

async function attempt(key: string, fields: { status: string; cost?: number; at: Date; error?: string; lane?: "news" | "policy"; step?: string }) {
  const [r] = await sql<{ id: number }[]>`INSERT INTO receipts(logical_key,service,purpose,status) VALUES(${key},'deepseek','test','completed') RETURNING id`;
  const [a] = await sql<{ id: number }[]>`INSERT INTO receipt_attempts(receipt_id,attempt,service,quota_service,origin,status,cost,currency,error,started_at)
    VALUES(${r!.id},1,'deepseek','deepseek','live',${fields.status},${fields.cost ?? null},${fields.cost === undefined ? null : "CNY"},${fields.error ?? null},${fields.at})
    RETURNING id`;
  await sql`INSERT INTO ai.usage_attempts(attempt_id,receipt_id,logical_key,lane,capability,source_ids,reserved_micros,state,quote,occurred_at)
    VALUES(${a!.id},${r!.id},${key},${fields.lane ?? "news"},${fields.step ?? "score_article"},'{}',0,'reserved','{}',${fields.at})`;
}

test("the hours a news report's judgement was refused for want of money; other lanes, other steps and other errors do not count", async () => {
  await sql`DELETE FROM ai.usage_attempts WHERE logical_key LIKE 'out-%'`;
  await sql`DELETE FROM receipts WHERE purpose = 'test'`;
  const at = (h: number) => new Date(DAY_START + h * H);
  const broke = "deepseek HTTP 402: Insufficient Balance";
  await attempt("out-1", { status: "failed", at: at(5), error: broke });
  await attempt("out-2", { status: "failed", at: at(7), error: "deepseek HTTP 500: busy" });
  await attempt("out-3", { status: "received", cost: 1, at: at(9) });
  await attempt("out-4", { status: "failed", at: at(11), error: broke, lane: "policy", step: "policy_triage" });
  await attempt("out-5", { status: "failed", at: at(13), error: broke, step: "translate_body" });
  const hours = await accountOutHours(at(0), at(24), { lane: "news", capabilities: JUDGEMENT_STEPS });
  assert.deepEqual([...hours], [DAY_START + 5 * H]);
});

function bare(): Reconciliation {
  return {
    day: DAY,
    sources: { enabled: 0, withNew: 0, silent: { failing: 0, waiting: 0, unstable: 0, overdue: 0, unknown: 0, quiet: 0 } },
    flow: { collected: 0, public: 0, selected: 0, scoredNotPublic: 0 },
    translation: { due: 0, missing: 0 },
    balance: [],
  };
}

test("lateness by cause: imported and money-bound items are told but not counted; date-less items are left out", () => {
  const src = new Date("2026-11-10T00:00:00Z");
  const after = (h: number) => new Date(src.getTime() + h * H);
  const rows = [
    { sourceAt: src, discoveredAt: after(1), publicAt: after(2), imported: false },
    { sourceAt: src, discoveredAt: after(1), publicAt: after(47), imported: false },
    { sourceAt: src, discoveredAt: after(60), publicAt: after(61), imported: false },
    { sourceAt: src, discoveredAt: after(2), publicAt: after(80), imported: false },
    { sourceAt: src, discoveredAt: after(3), publicAt: after(90), imported: false },
    { sourceAt: src, discoveredAt: after(500), publicAt: after(501), imported: true },
    { sourceAt: null, discoveredAt: after(1), publicAt: after(2), imported: false },
  ];
  // The account was empty in the 50th hour after the source: the 90-hour item waited on it, so did the 80-hour one.
  const out = new Set([src.getTime() + 50 * H]);
  const f = freshnessOf(rows, out, "2026-11-16", "2026-11-22");
  assert.deepEqual(f.late, { imported: 1, foundLate: 1, balance: 2, slow: 0 });
  assert.equal(f.unknownTime, 1);
  assert.equal(f.onTime, 2);
  // Counted: 2h, 47h, 61h; two of three on time.
  assert.equal(Math.round(f.share! * 1000), 667);
  assert.equal(f.medianHours, 47);
  const slow = freshnessOf(rows, new Set(), "2026-11-16", "2026-11-22");
  assert.deepEqual(slow.late, { imported: 1, foundLate: 1, balance: 0, slow: 2 });
  assert.deepEqual(reconcileLines({ ...bare(), freshness: f }).slice(-2), [
    "时效周报（11月16日～11月22日）：新公开 7 条，66.7% 在原发布后两天内上站（目标 95%），一般晚 47 小时",
    "晚于两天的 4 条：我们发现时已过两天 1，发现及时但处理慢 0，模型欠费积压 2（不算），新信源首次导入旧稿 1（不算）；来源没写日期 1 条不算",
  ]);
  const empty: Freshness = freshnessOf([], new Set(), "2026-11-16", "2026-11-22");
  assert.deepEqual(reconcileLines({ ...bare(), freshness: empty }).slice(-1), ["时效周报（11月16日～11月22日）：这周没有新公开的资讯"]);
});

const configHash = "b".repeat(64);
const time = (date: string, utc: string | null) =>
  normalizeSourceTime(
    {
      meaning: "published",
      raw: utc ?? date,
      local_date: date,
      local_time: utc ? utc.slice(11, 19) : null,
      utc,
      timezone: utc ? "UTC" : null,
      precision: utc ? "second" : "date",
      basis: "Synthetic original date",
      condition_text: null,
    },
    { instantBasis: utc ? "explicit" : null, timezoneEvidence: utc ? "UTC fixture" : null },
  );

async function item(id: string, sourceId: string, discovered: Date, publicAt: Date, sourceTime: ReturnType<typeof time> | null, judged = false) {
  const url = `https://fixture.invalid/${id}`;
  await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at,language,body_text,raw,source_date_version)
    VALUES(${id},${sourceId},${id},${url},${id},${discovered},${discovered},'zh','正文','{}',1)`;
  await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,visibility,eligible,first_publication_observed,first_public_at,
      source_time,source_date_version,source_time_material_revision,source_date_config_hash)
    VALUES(${id},${id},${sourceId},'news',${url},${discovered},${discovered},${discovered},'public',true,true,${publicAt},
      ${sourceTime ? sql.json(sourceTime) : null},1,1,${configHash})`;
  if (judged) await sql`INSERT INTO analyses(article_id,input_revision,origin,relevance,score,selected,output) VALUES(${id},1,'model','pass',70,false,'{}')`;
}

beforeEach(async () => {
  await sql`UPDATE sources SET enabled=false`;
});

test("rows: the source's stated moment, the end of its stated day, or none; a new source's first week is an import", async () => {
  await sql`INSERT INTO sources(id,name,kind,config,lane,enabled,participation_mode,health,site_fulltext,source_date_config_hash,created_at)
    VALUES('fresh-old','fresh-old','rss','{}','news',true,'editorial','ok',true,${configHash},'2026-10-01Z'),
          ('fresh-new','fresh-new','rss','{}','news',true,'editorial','ok',true,${configHash},'2026-11-15Z')`;
  const disc = new Date("2026-11-17T02:00:00Z");
  await item("fresh-clock", "fresh-old", disc, disc, time("2026-11-16", "2026-11-16T03:00:00Z"), true);
  await item("fresh-date", "fresh-old", disc, disc, time("2026-11-16", null), true);
  await item("fresh-none", "fresh-old", disc, disc, null, true);
  await item("fresh-import", "fresh-new", disc, disc, time("2026-01-02", null), true);
  const rows = await freshnessRows(new Date("2026-11-17T00:00:00Z"), new Date("2026-11-18T00:00:00Z"));
  const by = (s: string | null) => rows.find((r) => (r.sourceAt?.toISOString() ?? null) === s);
  assert.equal(rows.length, 4);
  assert.equal(by("2026-11-16T03:00:00.000Z")?.imported, false);
  // End of 16 November, Beijing.
  assert.equal(by("2026-11-16T16:00:00.000Z")?.imported, false);
  assert.equal(by(null)?.imported, false);
  assert.equal(by("2026-01-02T16:00:00.000Z")?.imported, true);
});

test("E0 counts what the unjudged sweep would take down, and the morning message tells it", async () => {
  await sql`INSERT INTO sources(id,name,kind,config,lane,enabled,participation_mode,health,site_fulltext,source_date_config_hash)
    VALUES('e0-src','e0-src','rss','{}','news',true,'editorial','ok',true,${configHash})`;
  const before = await countUnjudgedPublications();
  const at = new Date("2026-11-18T04:00:00Z");
  await item("e0-judged", "e0-src", at, at, null, true);
  await item("e0-bare", "e0-src", at, at, null);
  assert.equal((await countUnjudgedPublications()) - before, 1);
  const r = await reconcile(Date.parse("2026-11-19T02:00:00Z"));
  assert.equal(r.unjudgedPublic, before + 1);
  assert.ok(reconcileLines(r).some((line) => line.startsWith("⚠️ 未判断就公开（E0）：")));
  assert.deepEqual(reconcileLines({ ...bare(), unjudgedPublic: 0 }).slice(-1), ["未判断就公开（E0）：0 条"]);
  // Wednesday: no weekly lateness in the message.
  assert.equal(r.freshness, undefined);
  // Monday 23 November: the week of 16–22 November comes along.
  const monday = await reconcile(Date.parse("2026-11-23T02:00:00Z"));
  assert.equal(monday.freshness?.from, "2026-11-16");
  assert.equal(monday.freshness?.to, "2026-11-22");
});
