import "./setup.ts";
// 运维总览 (TASK-0775): the admin's first page shows what is wrong (the worker's last alert check, with its time), how long
// the model money lasts, whether the worker beats, and what reached readers today and on the stored days; it needs a
// signed-in operator and still answers when a part cannot be read. The source part (TASK-0776) counts the running sources
// and the candidates per country.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { getBoss, recordRun, stopBoss } from "@amp/backend/jobs/queue";
import { checkAlerts, checkedFindings } from "@amp/backend/operations/alerts";
import { overviewVerdict } from "../modules/site-admin/web/admin/overview-verdict.ts";
import { troubledSources } from "../modules/site-admin/web/admin/overview-sources-read.ts";
import { beijingDate } from "@amp/contracts/time";
import { OpsOverview } from "@amp/contracts/http/private";
import { buildApp } from "./site-app.ts";
import { opsOverview } from "../modules/site-admin/backend/overview.ts";
import { addBalanceReadings, balanceDayComplete, readAccountBalances, type BalanceDays } from "../packages/backend/src/providers/account-balance.ts";
import { agrees, spendSummary } from "../modules/site-admin/web/admin/overview-spend-read.ts";

before(async () => void (await getBoss())); // the alert check reads the job tables
const original = { admin: config.devAdmin, host: config.privateHost };
after(async () => {
  // Leave no settings behind for the other suites that read them (reconcile, balance).
  await sql`DELETE FROM settings WHERE key IN ('reconcile.daily', 'models.balance', 'models.balance_days', 'heartbeat.worker', 'heartbeat.api')`;
  config.devAdmin = original.admin;
  config.privateHost = original.host;
  await stopBoss();
  await closeDb();
});

const setting = (key: string, value: unknown, updatedAt = new Date()) =>
  sql`INSERT INTO settings(key, value, updated_at) VALUES(${key}, ${sql.json(value as never)}, ${updatedAt})
    ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`;

test("money running out shows as a problem with what to do, next to the days left, the worker and the stored days", async () => {
  const now = Date.now();
  // ¥4 left, and ¥2 spent on each of the last seven days: two days left, under the alerts' three.
  await setting("models.balance", { deepseek: { yuan: 4, at: new Date(now - 60_000).toISOString(), accounts: 1 } });
  await sql`DELETE FROM ai.usage_sums WHERE kind = 'day'`;
  for (let days = 1; days <= 7; days++)
    await sql`INSERT INTO ai.usage_sums(kind, key, context, settled_micros, unknown_micros)
      VALUES('day', ${beijingDate(now - days * 86_400_000)}, '{}'::jsonb, 2000000, 0)`;
  await setting("heartbeat.worker", { release: "r-test", pid: 1 }, new Date(now - 30_000));
  await setting("heartbeat.api", { release: "r-test", pid: 2 }, new Date(now - 10 * 60_000));
  await setting("reconcile.daily", [
    { day: "2026-11-20", sources: { enabled: 40, withNew: 30, silent: {} }, flow: { collected: 120, public: 30, selected: 8, scoredNotPublic: 0 }, sent: true },
    { day: "2026-11-19", sources: { enabled: 38, withNew: 29, silent: {} }, flow: { collected: 100, public: 25, selected: 6, scoredNotPublic: 0 }, sent: true },
  ]);

  // The api never runs the check: before the worker's first completed check there is nothing to show.
  await sql`DELETE FROM job_runs WHERE job = 'ops.alerts'`;
  const before = await opsOverview(now);
  assert.deepEqual(before.problems, { checked: false, checked_at: null, items: [] });
  // The worker's round, recorded the way its schedule records it.
  await recordRun("ops.alerts", () => checkAlerts(now));

  const o = OpsOverview.parse(await opsOverview(now));
  assert.equal(o.today, beijingDate(now));
  assert.equal(o.problems.checked, true);
  assert.ok(o.problems.checked_at);
  const low = o.problems.items.find((p) => p.key === "provider.balance.deepseek");
  assert.ok(low, "a low balance is listed among the problems");
  assert.equal(low.level, "today");
  assert.match(low.title, /余额只剩 ¥4\.00/);
  assert.match(low.action ?? "", /充值/);
  assert.deepEqual(o.balance!.accounts, [
    { service: "deepseek", name: o.balance!.accounts[0]!.name, yuan: 4, at: o.balance!.accounts[0]!.at, stale: false, days: 2, granted: null, topped_up: null },
  ]);
  assert.equal(o.balance!.daily_spend, 2);
  assert.deepEqual(
    o.processes!.map((p) => [p.role, p.alive, p.release]),
    [
      ["api", false, "r-test"],
      ["worker", true, "r-test"],
    ],
  );
  assert.deepEqual(o.flow_today, { collected: 0, public: 0, selected: 0 });
  assert.deepEqual(
    o.days!.map((d) => [d.day, d.collected, d.public, d.sources_with_new]),
    [
      ["2026-11-19", 100, 25, 29],
      ["2026-11-20", 120, 30, 30],
    ],
    "oldest first",
  );
  // Problems are ordered by urgency: readers affected first, then the Owner's own, then follow-ups.
  const order = { now: 0, today: 1, digest: 2 };
  const levels = o.problems.items.map((p) => order[p.level]);
  assert.deepEqual(
    levels,
    [...levels].sort((a, b) => a - b),
  );
});

test("a check older than thirty minutes, or one recorded before findings were kept, is not shown as current", async () => {
  const now = Date.now();
  await sql`DELETE FROM job_runs WHERE job = 'ops.alerts'`;
  const old = new Date(now - 40 * 60_000);
  await sql`INSERT INTO job_runs(job, started_at, finished_at, status, detail)
    VALUES('ops.alerts', ${old}, ${old}, 'ok', ${sql.json({ open: [], sent: [], opened: [], findings: [] } as never)})`;
  const stale = await opsOverview(now);
  assert.equal(stale.problems.checked, false);
  assert.equal(stale.problems.checked_at, old.toISOString());
  const recent = new Date(now - 60_000);
  await sql`INSERT INTO job_runs(job, started_at, finished_at, status, detail)
    VALUES('ops.alerts', ${recent}, ${recent}, 'ok', ${sql.json({ open: [], sent: [], opened: [] } as never)})`;
  assert.equal((await opsOverview(now)).problems.checked, false, "a run from before the findings were kept says nothing");
  // A failed round does not hide the last completed one.
  await sql`INSERT INTO job_runs(job, started_at, finished_at, status, error) VALUES('ops.alerts', ${new Date(now - 30_000)}, ${new Date(now - 30_000)}, 'failed', 'x')`;
  assert.equal((await opsOverview(now)).problems.checked_at, recent.toISOString());
});

test("a stale reading is the last known figure, with no days estimated from it", async () => {
  const now = Date.now();
  await setting("models.balance", { deepseek: { yuan: 80, at: new Date(now - 5 * 3600_000).toISOString(), accounts: 1 } });
  const o = await opsOverview(now);
  assert.deepEqual(
    o.balance!.accounts.map((a) => [a.yuan, a.stale, a.days]),
    [[80, true, null]],
  );
});

test("a part that cannot be read is null on its own; the rest of the overview still answers", async () => {
  const now = Date.now();
  // A stored day without its numbers cannot be read; the balance and heartbeats are unaffected.
  await setting("reconcile.daily", [{ day: "2026-11-20", sent: true }]);
  await setting("models.balance", { deepseek: { yuan: 50, at: new Date(now - 60_000).toISOString(), accounts: 1 } });
  const o = OpsOverview.parse(await opsOverview(now));
  assert.equal(o.days, null);
  assert.equal(o.balance?.accounts[0]?.yuan, 50);
  assert.ok(o.processes);
});

test("a round with more findings than are kept keeps the urgent ones, even one found last", () => {
  const digests = Array.from({ length: 200 }, (_, i) => ({ key: `sources.x.${i}`, level: "digest" as const, title: `信源 ${i}` }));
  const kept = checkedFindings([...digests, { key: "hot.late", level: "now", title: "热点榜超过 20 分钟没有更新" }]);
  assert.equal(kept.length, 200);
  assert.deepEqual(kept[0], { key: "hot.late", level: "now", title: "热点榜超过 20 分钟没有更新", impact: null, heals: null, action: null, since: null });
  assert.equal(kept.at(-1)!.key, "sources.x.198", "the follow-ups keep their order; the last one is dropped");
});

test("the verdict never says all is well while the worker or its check is unknown", () => {
  const at = new Date().toISOString();
  const alive = [{ role: "worker", alive: true, at, release: null }];
  const clean = { checked: true, checked_at: at, items: [] };
  const alert = { key: "hot.late", level: "now" as const, title: "t", impact: null, heals: null, action: null, since: null };
  assert.equal(overviewVerdict({ problems: clean, processes: alive }).tone, "ok");
  assert.deepEqual(overviewVerdict({ problems: clean, processes: null }), {
    tone: "warn",
    text: "后台任务的心跳暂时读不到，现在是否在跑未知；其余见下方",
  });
  assert.equal(overviewVerdict({ problems: { ...clean, checked: false }, processes: alive }).tone, "warn");
  assert.match(overviewVerdict({ problems: clean, processes: [{ ...alive[0]!, alive: false }] }).text, /后台任务停了/);
  assert.match(overviewVerdict({ problems: clean, processes: [] }).text, /没有心跳/);
  assert.deepEqual(overviewVerdict({ problems: { ...clean, items: [alert] }, processes: null }), { tone: "bad", text: "有 1 件事需要你处理" });
});

test("the overview is behind sign-in on the admin host", async () => {
  config.privateHost = "overview.private.test";
  config.devAdmin = null;
  const app = await buildApp();
  after(() => app.close());
  const read = () => app.inject({ url: "/api/admin/overview", headers: { "x-forwarded-host": config.privateHost! } });
  assert.equal((await read()).statusCode, 401);
  assert.equal((await app.inject({ url: "/api/admin/overview" })).statusCode, 404, "hidden without the admin host");
  config.devAdmin = { displayName: "Synthetic operator" };
  const response = await read();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "no-store");
  OpsOverview.parse(response.json());
});

test("the source part counts running sources by use and fetch health, each country next to its candidates", async () => {
  const now = Date.now();
  await sql`DELETE FROM sources.source_candidates WHERE country = 'ZZ'`;
  await sql`DELETE FROM sources WHERE id LIKE 'ov-zz-%'`;
  const before = (await opsOverview(now)).sources!;
  const source = (id: string, jurisdiction: string, mode: string, health: string, enabled = true) =>
    sql`INSERT INTO sources(id, name, kind, config, jurisdiction, participation_mode, health, enabled)
      VALUES(${id}, ${`合成信源 ${id}`}, 'rss', ${sql.json({ feedUrl: `https://${id}.invalid/feed` })}, ${jurisdiction}, ${mode}, ${health}, ${enabled})`;
  await source("ov-zz-1", "ZZ", "editorial", "ok");
  await source("ov-zz-2", "ZZ-A", "editorial", "failing"); // a province counts under its country
  await source("ov-zz-3", "ZZ", "hot_signal", "unknown");
  await source("ov-zz-4", "ZZ", "isolated", "ok"); // a trial: collected only
  await source("ov-zz-5", "ZZ", "editorial", "ok", false); // switched off: not counted
  const candidate = (n: number, state: string, reason: string | null, decidedAt: Date | null = null) =>
    sql`INSERT INTO sources.source_candidates(id, url, country, region, publisher, name, hint_hash, state, reason, decided_at)
      VALUES(${`ov-zz-c${n}`}, ${`https://c${n}.zz.invalid/news`}, 'ZZ', 'ZZ', 'government', ${`候选 ${n}`}, 'h', ${state}, ${reason}, ${decidedAt})`;
  await candidate(1, "pending", null);
  await candidate(2, "pending", null);
  await candidate(3, "parked", "no_config");
  await candidate(4, "parked", "unreachable");
  await candidate(5, "rejected", "silent", new Date(now - 86_400_000));
  await candidate(6, "promoted", null, new Date(now - 10 * 86_400_000));
  // Promoted three days ago, then taken over by a person: still this week's promotion.
  await sql`INSERT INTO sources.source_candidates(id, url, country, region, publisher, name, hint_hash, state, decided_at, promoted_at)
    VALUES('ov-zz-c7', 'https://c7.zz.invalid/news', 'ZZ', 'ZZ', 'media', '候选 7', 'h', 'released', ${new Date(now - 60_000)}, ${new Date(now - 3 * 86_400_000)})`;

  const o = OpsOverview.parse(await opsOverview(now));
  const s = o.sources!;
  assert.deepEqual(s.uses, { editorial: before.uses.editorial + 2, hot_signal: before.uses.hot_signal + 1, isolated: before.uses.isolated + 1 });
  assert.deepEqual(s.health, { ok: before.health.ok + 1, failing: before.health.failing + 1, other: before.health.other + 1 });
  assert.deepEqual(
    s.countries.find((c) => c.country === "ZZ"),
    { country: "ZZ", name: "ZZ", running: 3, ok: 1, failing: 1, trial: 1, pending: 2, parked: 2 },
  );
  const grew = (key: keyof typeof s.pipeline.states) => s.pipeline.states[key] - before.pipeline.states[key];
  assert.deepEqual([grew("pending"), grew("parked"), grew("rejected"), grew("promoted")], [2, 2, 1, 1]);
  assert.equal(s.pipeline.rejected_week - before.pipeline.rejected_week, 1);
  assert.equal(s.pipeline.promoted_week - before.pipeline.promoted_week, 1, "the released one counts; a promotion ten days ago does not");
  assert.ok(s.pipeline.parked_reasons.some((r) => r.label === "需要人工写采集配置"));
  await sql`DELETE FROM sources.source_candidates WHERE country = 'ZZ'`;
  await sql`DELETE FROM sources WHERE id LIKE 'ov-zz-%'`;
});

test("the sources with problems are read from the worker's check, most serious first, and not while it is stale", () => {
  const at = new Date().toISOString();
  const item = (key: string, title: string) => ({ key, level: "digest" as const, title, impact: null, heals: null, action: null, since: null });
  const items = [
    item("sources.quality.ar-mining", "编辑内容信源「矿业部」文章质量待核实"),
    item("hot.late", "热点榜超过 20 分钟没有更新"),
    item("sources.failing.auto-AR-x1.v2", "编辑内容信源「萨尔塔」连续抓取失败"),
    item("sources.details.ar-mining", "编辑内容信源「矿业部」详情补全失败"),
  ];
  assert.deepEqual(
    troubledSources({ checked: true, checked_at: at, items }).map((s) => [s.id, s.name, s.problems.map((p) => p.label)]),
    [
      ["auto-AR-x1.v2", "萨尔塔", ["连续抓取失败"]],
      ["ar-mining", "矿业部", ["详情补全失败", "文章质量待核实"]],
    ],
    "one source with two problems is listed once",
  );
  assert.deepEqual(troubledSources({ checked: false, checked_at: at, items }), []);
});

test("what DeepSeek charged each day is measured from its balance: down is a charge, up is a top-up, a gap is marked", () => {
  const at = (h: number) => Date.parse("2026-12-08T00:00:00+08:00") + h * 3600_000;
  const reading = (sum: number, h: number, accounts = 1) => ({ deepseek: { yuan: sum, sum, accounts, at: new Date(at(h)).toISOString() } });
  const totals = (d: { spent: number; topped: number; readings: number; gaps: number }) => ({
    spent: d.spent,
    topped: d.topped,
    readings: d.readings,
    gaps: d.gaps,
  });
  let ledger = addBalanceReadings({ deepseek: { "2026-10-01": { spent: 9, topped: 0, readings: 1, gaps: 0 } } }, {}, reading(100, 1), at(1));
  assert.deepEqual(
    ledger.deepseek,
    { "2026-12-08": { spent: 0, topped: 0, readings: 0, gaps: 1 } },
    "the first reading has nothing to compare; old days are dropped",
  );
  ledger = addBalanceReadings(ledger, reading(100, 1), reading(97.5, 1.5), at(1.5));
  ledger = addBalanceReadings(ledger, reading(97.5, 1.5), reading(597.5, 2), at(2)); // ¥500 topped up
  ledger = addBalanceReadings(ledger, reading(597.5, 2), reading(596.25, 5), at(5)); // three hours apart: a gap
  assert.deepEqual(totals(ledger.deepseek!["2026-12-08"]!), { spent: 3.75, topped: 500, readings: 3, gaps: 2 });
  ledger = addBalanceReadings(ledger, reading(596.25, 5), reading(590, 5.5, 2), at(5.5));
  assert.equal(ledger.deepseek!["2026-12-08"]!.spent, 3.75, "a change of accounts is not a charge");
});

test("a day is complete only when its readings cover it from midnight to midnight; the last half hour stays on its day", () => {
  const at = (h: number) => Date.parse("2026-12-07T00:00:00+08:00") + h * 3600_000 + 5_000; // the job runs 5 s after :00/:30
  const reading = (sum: number, h: number) => ({ deepseek: { yuan: sum, sum, accounts: 1, at: new Date(at(h)).toISOString() } });
  const run = (from: number, to: number, start: BalanceDays = {}) => {
    let ledger = start;
    for (let h = from; h < to; h += 0.5) ledger = addBalanceReadings(ledger, reading(1000 - h * 2, h), reading(1000 - (h + 0.5) * 2, h + 0.5), at(h + 0.5));
    return ledger;
  };
  // The whole of 12-07 read every half hour, from just after its midnight to just after the next one.
  const full = run(0, 24.5).deepseek!;
  assert.equal(full["2026-12-07"]!.spent, 48, "23:30–00:00 is charged to 12-07, not to 12-08");
  assert.equal(balanceDayComplete("2026-12-07", full["2026-12-07"]!, "2026-12-08"), true);
  assert.equal(balanceDayComplete("2026-12-08", full["2026-12-08"]!, "2026-12-09"), false, "12-08 has only its first half hour");
  assert.equal(balanceDayComplete("2026-12-07", full["2026-12-07"]!, "2026-12-07"), false, "today is never complete");

  // The job stopped at 10:00 on 12-07 and is not back yet: 12-07 has no gap recorded but does not reach midnight.
  const stopped = run(0, 10).deepseek!;
  assert.equal(stopped["2026-12-07"]!.gaps, 0);
  assert.equal(balanceDayComplete("2026-12-07", stopped["2026-12-07"]!, "2026-12-08"), false);

  // It comes back at 10:00 on 12-08: the one long interval marks both days, and neither is complete.
  const back = addBalanceReadings(run(0, 10), reading(980, 10), reading(900, 34), at(34)).deepseek!;
  assert.equal(back["2026-12-07"]!.gaps, 1);
  assert.equal(back["2026-12-08"]!.gaps, 1);
  assert.equal(balanceDayComplete("2026-12-07", back["2026-12-07"]!, "2026-12-09"), false);

  // A reading that crosses midnight by more than a few minutes cannot be split: both days are marked.
  const late = addBalanceReadings(
    {},
    reading(500, 23.5),
    { deepseek: { yuan: 499, sum: 499, accounts: 1, at: new Date(at(24) + 10 * 60_000).toISOString() } },
    at(24) + 10 * 60_000,
  ).deepseek!;
  assert.equal(late["2026-12-07"]!.gaps, 1);
  assert.equal(late["2026-12-08"]!.gaps, 1);
});

test("the balance job keeps the day ledger, and the overview shows it next to our record of the calls", async () => {
  const now = Date.now();
  process.env.LLM_BASE_URL = "https://api.deepseek.com/v1";
  process.env.LLM_API_KEY = "sk-test-spend";
  process.env.LLM_MODEL = "deepseek-flash";
  await sql`DELETE FROM settings WHERE key IN ('models.balance', 'models.balance_days')`;
  const answer = (total: string, granted: string) => async () => ({
    ok: true,
    json: async () => ({
      balance_infos: [{ currency: "CNY", total_balance: total, granted_balance: granted, topped_up_balance: String(Number(total) - Number(granted)) }],
    }),
  });
  await readAccountBalances({ now: now - 60 * 60_000, fetch: answer("50.00", "2.00") });
  await readAccountBalances({ now: now - 30 * 60_000, fetch: answer("48.80", "0.80") });
  // Where the ledger puts what the second reading found: up to five minutes past midnight in Beijing, still the day before.
  const charged = now - 35 * 60_000;
  const [receipt] = await sql<{ id: string }[]>`INSERT INTO receipts(logical_key, service, model, purpose, status)
    VALUES(${`ov-spend-${now}`}, 'llm', 'deepseek-flash', 'analyze', 'received') RETURNING id::text`;
  await sql`INSERT INTO receipt_attempts(receipt_id, attempt, service, model, status, usage, cost, currency, cost_basis, started_at)
    VALUES(${receipt!.id}, 1, 'llm', 'deepseek-flash', 'received',
      ${sql.json({ prompt_cache_hit_tokens: 9000, prompt_cache_miss_tokens: 1000, completion_tokens: 500 } as never)}, 1.18, 'CNY', 'estimated', ${new Date(charged)})`;

  const o = OpsOverview.parse(await opsOverview(now));
  const deepseek = o.model_spend!.find((p) => p.service === "deepseek")!;
  assert.equal(deepseek.days.length, 14);
  const today = deepseek.days.find((d) => d.day === beijingDate(charged))!;
  assert.deepEqual(today.platform, { spent: 1.2, topped_up: 0, complete: false });
  assert.ok(today.ledger.spent >= 1.18 && today.ledger.calls >= 1 && today.ledger.cache_hit_tokens >= 9000);
  assert.equal(o.balance!.accounts[0]!.granted, 0.8);
  assert.equal(o.balance!.accounts[0]!.topped_up, 48);
  await sql`DELETE FROM receipts WHERE id = ${receipt!.id}`;
});

test("our record agrees with the charge within 5% or ¥0.30; the week needs seven days with a charge", () => {
  const day = (d: string, platform: number | null, ledger: number, complete = true) => ({
    day: d,
    platform: platform === null ? null : { spent: platform, topped_up: 0, complete },
    ledger: { spent: ledger, calls: 10, cache_hit_tokens: 80, cache_miss_tokens: 20, output_tokens: 5 },
  });
  assert.equal(agrees(day("2026-12-01", 10, 10.4)), true);
  assert.equal(agrees(day("2026-12-01", 10, 11)), false);
  assert.equal(agrees(day("2026-12-01", 1, 1.25)), true, "small days are compared in yuan");
  assert.equal(agrees(day("2026-12-01", 10, 20, false)), null, "an incomplete day is not judged");
  const days = ["01", "02", "03", "04", "05", "06", "07", "08"].map((n) => day(`2026-12-${n}`, 2, 2.1));
  const s = spendSummary(days, "2026-12-08");
  assert.deepEqual(s.week, { platform: 14, complete: true, ledger: 14.7, calls: 70, hit_rate: 0.8 });
  assert.equal(s.today!.day, "2026-12-08");
  assert.equal(spendSummary([day("2026-12-07", null, 1), ...days.slice(1)], "2026-12-08").week.platform, null);
});
