import "./setup.ts";
// 运维总览 (TASK-0775): the admin's first page shows what is wrong (the worker's last alert check, with its time), how long
// the model money lasts, whether the worker beats, and what reached readers today and on the stored days; it needs a
// signed-in operator and still answers when a part cannot be read.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { getBoss, recordRun, stopBoss } from "@amp/backend/jobs/queue";
import { checkAlerts, checkedFindings } from "@amp/backend/operations/alerts";
import { overviewVerdict } from "../modules/site-admin/web/admin/overview-verdict.ts";
import { beijingDate } from "@amp/contracts/time";
import { OpsOverview } from "@amp/contracts/http/private";
import { buildApp } from "./site-app.ts";
import { opsOverview } from "../modules/site-admin/backend/overview.ts";

before(async () => void (await getBoss())); // the alert check reads the job tables
const original = { admin: config.devAdmin, host: config.privateHost };
after(async () => {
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
    { service: "deepseek", name: o.balance!.accounts[0]!.name, yuan: 4, at: o.balance!.accounts[0]!.at, stale: false, days: 2 },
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
