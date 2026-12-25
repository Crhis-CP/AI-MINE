import "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, closeDb } from "@amp/backend/db";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { installModules } from "@amp/backend/modules";
import { checkAlerts, collectFindings, sendDigest } from "@amp/backend/operations/alerts";
import { sourceHealthWeekly } from "@amp/backend/operations/reports";
import { mockFeishuAlerts } from "./feishu-alert-fixture.ts";

const internal = process.env.FEISHU_INTERNAL_ENABLED;
process.env.FEISHU_INTERNAL_ENABLED = "false";
before(async () => {
  await getBoss();
});
after(async () => {
  installModules([]);
  if (internal === undefined) delete process.env.FEISHU_INTERNAL_ENABLED;
  else process.env.FEISHU_INTERNAL_ENABLED = internal;
  await stopBoss();
  await closeDb();
});

test("module alert failures stay visible while other alerts still run once", async () => {
  const calls: string[] = [];
  installModules([
    {
      name: "broken",
      alerts: async () => {
        throw new Error("synthetic unavailable");
      },
    },
    {
      name: "working",
      alerts: async () => {
        calls.push("alert");
        return [{ key: "fixture.alert", title: "合成即时检查", level: "now" }];
      },
    },
  ]);
  const findings = await collectFindings();
  assert.deepEqual(calls, ["alert"]);
  for (const key of ["module.broken.alerts", "fixture.alert"]) assert.equal(findings.filter((finding) => finding.key === key).length, 1);
});

test("an incomplete module check cannot close existing immediate or digest incidents", async (t) => {
  mockFeishuAlerts(t);
  const log = t.mock.method(console, "log", () => {});
  const now = Date.now();
  let phase: "open" | "failed" | "healthy" = "open";
  const modules = [
    {
      name: "fixture",
      alerts: async () => {
        if (phase === "failed") throw new Error("synthetic unavailable");
        return phase === "healthy"
          ? []
          : [
              { key: "metals.fixture-now", title: "合成立即异常", level: "now" as const },
              { key: "metals.fixture-digest", title: "合成跟进异常", level: "digest" as const },
            ];
      },
    },
    {
      name: "other",
      alerts: async () => (phase === "open" ? [{ key: "metals.other-now", title: "其他扩展异常", level: "now" as const }] : []),
    },
  ];
  installModules(modules);
  await checkAlerts(now);
  await sendDigest(now);
  for (const installed of [[], [{ name: "fixture" }]]) {
    installModules(installed);
    log.mock.resetCalls();
    const skipped = await checkAlerts(now + 30_000);
    await sendDigest(now + 30_000);
    assert.ok(skipped.open.includes("metals.fixture-now"), "an uninstalled or absent hook supplies no recovery evidence");
    assert.ok(!skipped.sent.includes("metals.fixture-now:recovered"));
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复：合成跟进异常")));
    const [retained] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
    assert.ok(retained.value["digest:metals.fixture-digest"]);
  }
  installModules(modules);
  phase = "failed";
  log.mock.resetCalls();
  const failed = await checkAlerts(now + 60_000);
  await sendDigest(now + 60_000);
  assert.ok(failed.open.includes("metals.fixture-now"));
  assert.ok(failed.sent.includes("metals.other-now:recovered"), "a successful independent module can still recover");
  assert.ok(!failed.sent.includes("metals.fixture-now:recovered"));
  assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复：合成跟进异常")));
  const [held] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  assert.ok(held.value["digest:metals.fixture-digest"]);
  installModules([]);
  const removedAfterFailure = await checkAlerts(now + 90_000);
  assert.ok(removedAfterFailure.open.includes("metals.fixture-now"));
  assert.ok(!removedAfterFailure.sent.includes("metals.fixture-now:recovered"));
  await sendDigest(now + 90_000);
  const [uninstalled] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  assert.ok(uninstalled.value["digest:metals.fixture-digest"], "removing a failed hook must retain its existing incident");
  installModules(modules);
  phase = "healthy";
  assert.ok((await checkAlerts(now + 120_000)).sent.includes("metals.fixture-now:recovered"));
  await sendDigest(now + 120_000);
  const [closed] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  assert.equal(closed.value["digest:metals.fixture-digest"], undefined);
});

test("unchanged legacy digest incidents persist their check ownership without sending another message", async (t) => {
  mockFeishuAlerts(t);
  const log = t.mock.method(console, "log", () => {});
  const now = Date.now();
  const key = "digest:metals.fixture-legacy";
  const legacy = {
    title: "合成旧摘要异常",
    level: "digest",
    since: new Date(now - 86400_000).toISOString(),
    sentAt: new Date(now - 3600_000).toISOString(),
    fingerprint: '["digest","合成旧摘要异常",null,null,null,null]',
  };
  const [previous] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  try {
    await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json({ [key]: legacy })})
      ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
    installModules([{ name: "fixture", alerts: async () => [{ key: "metals.fixture-legacy", title: legacy.title, level: "digest" }] }]);
    assert.deepEqual(await sendDigest(now), { items: 0 });
    assert.equal(log.mock.calls.length, 0);
    const [adopted] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
    assert.deepEqual(adopted.value[key], { ...legacy, check: "module.fixture.alerts" }, "persist ownership without moving the original reminder clock");
    installModules([]);
    assert.deepEqual(await sendDigest(now + 60_000), { items: 0 });
    const [retained] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
    assert.deepEqual(retained.value[key], adopted.value[key]);
    assert.equal(log.mock.calls.length, 0);
    installModules([{ name: "fixture", alerts: async () => [] }]);
    assert.deepEqual(await sendDigest(now + 120_000), { items: 1 });
    assert.equal(log.mock.calls.filter((call) => String(call.arguments[0]).includes("已恢复：合成旧摘要异常")).length, 1);
    assert.deepEqual(await sendDigest(now + 180_000), { items: 0 });
  } finally {
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    if (previous) await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json(previous.value)})`;
    installModules([]);
  }
});

test("the weekly source report has a line on the source pipeline, also when it cannot be read", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const weekly = async () => {
    log.mock.resetCalls();
    await sourceHealthWeekly();
    return log.mock.calls.map((call) => String(call.arguments[0])).find((value) => value.includes("信源周报")) ?? "";
  };
  assert.doesNotMatch(await weekly(), /信源流水线/, "nothing about it while it is off");
  await sql`INSERT INTO settings (key,value,updated_by) VALUES ('sources.pipeline',${sql.json("trial")},'test')`;
  t.after(() => sql`DELETE FROM settings WHERE key='sources.pipeline'`);
  assert.match(await weekly(), /信源流水线：候选 \d+ 个/);
  await sql`ALTER TABLE sources.source_candidates RENAME TO source_candidates_away`;
  try {
    assert.match(await weekly(), /信源流水线状态暂时无法核对/);
  } finally {
    await sql`ALTER TABLE sources.source_candidates_away RENAME TO source_candidates`;
  }
});
