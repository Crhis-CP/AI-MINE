import "./setup.ts";
// TASK-0782: the daily reconciliation compares the platform's bill (read off the balance, the only figure DeepSeek
// offers) with our receipts, counts E0 (items on the site without a judgement), and on Mondays tells the week's
// lateness by cause. No network, no model.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { compareBills, type Freshness, freshnessOf, type Reconciliation, reconcile, reconcileLines } from "@amp/backend/operations/reconcile";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { readAccountBalances } from "../packages/backend/src/providers/account-balance.ts";
import { type AccountLedger, accountId, addReading, LEDGER_SETTING, platformBill } from "../packages/backend/src/providers/balance-ledger.ts";
import { accountOutHours, recordedSpend } from "../packages/backend/src/providers/receipts.ts";
import { freshnessRows } from "../packages/backend/src/publication/items.ts";
import { countUnjudgedPublications } from "../packages/backend/src/publication/publish.ts";

after(async () => {
  await stopBoss();
  await closeDb();
});

const H = 3600_000;
// Readings every half hour across the Beijing day 2026-11-18 (16:00Z on the 17th to 16:00Z on the 18th).
const DAY = "2026-11-18";
const DAY_START = Date.parse("2026-11-17T16:00:00Z");

function readDay(yuanAt: (i: number) => number, from = DAY_START - H / 2, to = DAY_START + 24 * H, step = H / 2, prev?: AccountLedger) {
  let ledger = prev;
  for (let t = from, i = 0; t <= to; t += step, i++) ledger = addReading(ledger, yuanAt(i), new Date(t));
  return ledger!;
}

test("the platform's bill is the sum of the balance's drops; a top-up is a rise, never money spent", () => {
  // 100 yuan, 0.10 a half hour, topped up by 50 at noon: 4.80 spent over the 48 half hours of the day.
  const ledger = readDay((i) => 100 - 0.1 * i + (i >= 25 ? 50 : 0));
  const bill = platformBill({ a: ledger }, DAY);
  assert.equal(bill.gap, null);
  // The half hour of the top-up shows +49.90: its 0.10 of spending is hidden, as the message says.
  assert.equal(bill.spent, 4.7);
  assert.equal(bill.topped, 49.9);
  // Fen, not floating yuan: no drift over many readings.
  assert.ok(Number.isInteger(ledger.days[DAY]!.spentFen));
});

test("a day with a gap of over two hours, with no reading late in the evening, or with no reading before it is not compared", () => {
  const holed = readDay((i) => 100 - i, DAY_START - H / 2, DAY_START + 24 * H, H / 2);
  const gapped: AccountLedger = { ...holed, days: { ...holed.days, [DAY]: { ...holed.days[DAY]!, maxGapMs: 3 * H } } };
  assert.equal(platformBill({ a: gapped }, DAY).spent, null);
  assert.match(platformBill({ a: gapped }, DAY).gap!, /两小时/);
  // Readings stop at 20:00 Beijing: the rest of the evening's spending would land on the next day.
  const early = readDay((i) => 100 - i, DAY_START - H / 2, DAY_START + 20 * H);
  assert.equal(platformBill({ a: early }, DAY).spent, null);
  // The very first reading has nothing before it: the day has no start.
  const fresh = readDay((i) => 100 - i, DAY_START + H, DAY_START + 24 * H);
  assert.equal(platformBill({ a: fresh }, DAY).spent, null);
  assert.deepEqual(platformBill(undefined, DAY), { spent: null, topped: 0, gap: "那天没有余额读数" });
});

test("several accounts add up; an account retired before the day is left out; a late answer never rewinds the ledger", () => {
  const a = readDay((i) => 100 - 0.1 * i);
  const b = readDay((i) => 50 - 0.05 * i);
  const retired = addReading(undefined, 10, new Date(DAY_START - 3 * 86400_000));
  assert.equal(platformBill({ a, b, retired }, DAY).spent, 7.2);
  // An account still in use that missed the day stops the comparison.
  const missed = addReading(undefined, 10, new Date(DAY_START + 25 * H));
  assert.equal(platformBill({ a, missed }, DAY).spent, null);
  assert.equal(addReading(a, 1, new Date(DAY_START)), a);
});

test("the ledger keeps a month and a half of days", () => {
  let ledger: AccountLedger | undefined;
  for (let d = 0; d < 60; d++) ledger = addReading(ledger, 100 - d, new Date(DAY_START + d * 86400_000 + H));
  assert.equal(Object.keys(ledger!.days).length, 46);
});

const answer = (total: string) => ({ ok: true, json: async () => ({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: total }] }) });

test("each balance reading goes into the ledger under a hash of the key, never the key", async () => {
  process.env.LLM_BASE_URL = "https://api.deepseek.com/v1";
  process.env.LLM_API_KEY = "sk-test-ledger";
  await sql`DELETE FROM settings WHERE key IN ('models.balance', ${LEDGER_SETTING})`;
  await readAccountBalances({ now: DAY_START - H / 2, fetch: async () => answer("30.00") });
  await readAccountBalances({ now: DAY_START + H, fetch: async () => answer("29.40") });
  const [row] = await sql<{ value: Record<string, Record<string, AccountLedger>> }[]>`SELECT value FROM settings WHERE key = ${LEDGER_SETTING}`;
  const account = row!.value.deepseek![accountId("sk-test-ledger")]!;
  assert.equal(account.fen, 2940);
  assert.equal(account.days[DAY]!.spentFen, 60);
  assert.doesNotMatch(JSON.stringify(row), /sk-test/);
});

async function attempt(
  key: string,
  fields: { service?: string; quota?: string | null; status: string; cost?: number; currency?: string; at: Date; error?: string },
) {
  const [r] = await sql<
    { id: number }[]
  >`INSERT INTO receipts(logical_key,service,purpose,status) VALUES(${key},${fields.service ?? "deepseek"},'test','completed') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,quota_service,origin,status,cost,currency,error,started_at)
    VALUES(${r!.id},1,${fields.service ?? "deepseek"},${fields.quota === undefined ? "deepseek" : fields.quota},'live',${fields.status},${fields.cost ?? null},${fields.currency ?? (fields.cost === undefined ? null : "CNY")},${fields.error ?? null},${fields.at})`;
}

test("our side: billed live calls by the paying account, calls with no known outcome counted apart", async () => {
  await sql`DELETE FROM receipts WHERE purpose = 'test'`;
  const at = new Date(DAY_START + 5 * H);
  await attempt("bill-1", { status: "received", cost: 1.25, at });
  await attempt("bill-2", { status: "received", cost: 0.75, at, service: "deepseek-chat", quota: null });
  await attempt("bill-3", { status: "unknown", at });
  await attempt("bill-4", { status: "failed", at, error: "deepseek HTTP 402: Insufficient Balance" });
  await attempt("bill-5", { status: "received", cost: 9, at: new Date(DAY_START - H) });
  const spend = await recordedSpend(new Date(DAY_START), new Date(DAY_START + 24 * H));
  assert.deepEqual(spend.deepseek, { yuan: 1.25, unknownCalls: 1, otherCurrency: 0 });
  assert.deepEqual(spend["deepseek-chat"], { yuan: 0.75, unknownCalls: 0, otherCurrency: 0 });
  const hours = await accountOutHours(new Date(DAY_START), new Date(DAY_START + 24 * H));
  assert.deepEqual([...hours], [DAY_START + 5 * H]);
});

test("the two bills agree within 5% or half a yuan; otherwise the line says which side is higher", () => {
  const checks = compareBills(
    {
      deepseek: { spent: 20, topped: 0, gap: null },
      mimo: { spent: 10, topped: 5, gap: null },
      zhipu: { spent: 1, topped: 0, gap: null },
      dashscope: { spent: null, topped: 0, gap: "余额读数有超过两小时的空档" },
    },
    {
      deepseek: { yuan: 19.2, unknownCalls: 2 },
      mimo: { yuan: 8, unknownCalls: 0 },
      zhipu: { yuan: 0.6, unknownCalls: 0 },
      other: { yuan: 3, unknownCalls: 0 },
    },
  );
  assert.deepEqual(
    checks.map((c) => [c.service, c.verdict]),
    [
      ["dashscope", "unread"],
      ["deepseek", "match"],
      ["mimo", "mismatch"],
      ["zhipu", "match"],
    ],
  );
  const r = { ...bare(), bill: checks };
  assert.deepEqual(reconcileLines(r).slice(-4), [
    "模型账单 dashscope：平台扣了多少今天算不出（余额读数有超过两小时的空档），我们记账 0.00 元",
    "模型账单 DeepSeek：平台扣 20.00 元，我们记账 19.20 元，对得上；另有 2 次调用不知道是否扣费，没算进我们的数",
    "⚠️ 模型账单 mimo 对不上：平台扣 10.00 元，我们记账 8.00 元，平台多扣 2.00 元，差 20%；请到服务商后台核对单价和调用次数；当天充值 5.00 元，充值那半小时的扣费看不出来，平台数可能偏少",
    "模型账单 zhipu：平台扣 1.00 元，我们记账 0.60 元，对得上",
  ]);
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
