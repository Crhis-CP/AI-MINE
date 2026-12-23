// What the back office, the alerts and the public health answer say about the server's automatic update (TASK-1052). The
// rows here are exactly what deploy/auto_update.py writes and reads; its own tests cover the other side.
import { buildApp } from "./site-app.ts";
import "./setup.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { SESSION_COOKIE } from "@amp/backend/admin/auth";
import { config } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { sha256 } from "@amp/backend/lib/ids";
import { checkAlerts } from "@amp/backend/operations/alerts";
import { autoUpdateFindings, autoUpdateHealth, readAutoUpdate } from "../packages/backend/src/operations/auto-update.ts";
import { createDatabaseAccess } from "../packages/backend/src/process-config.ts";

const NOW = Date.now();
const MINUTE = 60_000;
const iso = (hours: number) => new Date(NOW + hours * 60 * MINUTE).toISOString().replace(/\.\d+Z$/, "Z");
const candidate = { release: "bbbbbbbbbbbb", sha: "b".repeat(40), install_after: iso(1), review: "https://example.invalid/1", irreversible: [] };
const returned = { at: iso(-1), release: "bbbbbbbbbbbb", from: "aaaaaaaaaaaa", outcome: "rolled_back", reason: "新版本反复重启", attempt: "1" };
const waiting = {
  version: 1,
  at: iso(0),
  updater: 1,
  live: "aaaaaaaaaaaa",
  candidate,
  last: null,
  note: null,
  read_at: iso(0),
  ill_since: null,
  behind_since: null,
  tools: "ok",
  mode: "on",
  reason: null,
  phase: "waiting",
  message: "bbbbbbbbbbbb 已下载",
};
const idle = { ...waiting, phase: "idle", reason: "current", candidate: null, message: "线上已经是最新签发的版本" };

const status = (value: unknown, minutesAgo = 1) =>
  sql`INSERT INTO settings(key,value,updated_by,updated_at) VALUES('auto_update.status',${JSON.stringify(value)}::text::jsonb,'auto-update',${new Date(NOW - minutesAgo * MINUTE)})
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at`;
const control = (value: unknown, minutesAgo = 0) =>
  sql`INSERT INTO settings(key,value,updated_by,updated_at) VALUES('auto_update.control',${JSON.stringify(value)}::text::jsonb,'x',${new Date(NOW - minutesAgo * MINUTE)})
    ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at`;
const keys = async () => (await autoUpdateFindings(NOW)).map((finding) => `${finding.level} ${finding.key}`);
/** The health answer tells what was read a moment ago, so it is asked until the read it sent for has come back. */
let clock = NOW;
async function health(expected: (value: ReturnType<typeof autoUpdateHealth>) => boolean) {
  clock += 10_000;
  for (let i = 0; i < 100; i++) {
    const value = autoUpdateHealth(clock);
    if (expected(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return assert.fail(`the health answer never came to this: ${JSON.stringify(autoUpdateHealth(clock))}`);
}

before(getBoss); // checkAlerts reads the job tables
after(async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'auto_update.%' OR key = 'alerts.state'`;
  await stopBoss();
  await closeDb();
});
beforeEach(() => sql`DELETE FROM settings WHERE key LIKE 'auto_update.%' OR key = 'alerts.state'`);

test("a deployment without an updater shows, says and alerts nothing", async () => {
  assert.equal(await readAutoUpdate(NOW), null);
  assert.equal(await health((value) => value === undefined), undefined);
  assert.deepEqual(await keys(), []);
});

test("a waiting version is shown with its time; silence shows as a standstill", async () => {
  await status(waiting);
  const view = await readAutoUpdate(NOW);
  assert.deepEqual(
    [view?.state, view?.message, view?.release, view?.candidate, view?.pause],
    ["waiting", waiting.message, "aaaaaaaaaaaa", { release: "bbbbbbbbbbbb", install_after: iso(1) }, null],
  );
  assert.deepEqual(await keys(), []);
  await status(waiting, 31);
  assert.equal((await readAutoUpdate(NOW))?.state, "silent");
  assert.equal((await health((value) => value?.phase === "stale"))?.candidate, "bbbbbbbbbbbb");
  assert.deepEqual(await keys(), ["today auto-update.silent"]);
});

test("nobody is told that all is well while the site may be ill", async () => {
  const words = async () => {
    const [finding] = await autoUpdateFindings(NOW);
    return `${(await readAutoUpdate(NOW))?.message} ${finding?.impact}`;
  };
  for (const phase of ["installing", "observing", "rolling_back", "error"]) {
    await status({ ...waiting, phase }, 40);
    assert.deepEqual(await keys(), ["now auto-update.trouble"], phase);
    assert.doesNotMatch(await words(), /正常的|照常/, phase);
    assert.equal((await health((value) => value?.phase === phase))?.phase, phase, "whoever waits for the new version sees that nothing has ended");
  }
  await status({ ...idle, ill_since: iso(-1) }, 40);
  assert.deepEqual([(await readAutoUpdate(NOW))?.state, await keys()], ["trouble", ["now auto-update.trouble"]]);
  assert.doesNotMatch(await words(), /正常的|照常/);
  await status({ ...waiting, phase: "verifying" }, 40);
  assert.equal((await readAutoUpdate(NOW))?.state, "silent");
  assert.doesNotMatch(await words(), /正常的|照常/, "a word of a newer updater proves nothing");
  await status({ ...idle, ill_since: iso(-0.1) });
  assert.equal((await readAutoUpdate(NOW))?.state, "trouble", "seen at once,");
  assert.deepEqual(await keys(), [], "and sent when the next run finds it so as well");
  await status({ ...waiting, phase: "error", message: "服务器硬盘满了" });
  assert.deepEqual([(await readAutoUpdate(NOW))?.state, await keys()], ["stuck", ["today auto-update.stuck"]]);
  assert.match(await words(), /^服务器硬盘满了。它上次检查时网站是正常的.*网站是正常的，但新版本不会自动上线$/, "the updater's own trouble is not the site's");
});

test("an alert closes when the updater says so after looking, never because of silence or a switch under way", async (t) => {
  t.mock.method(console, "log", () => {});
  let minutes = 0;
  const check = async (value: unknown, silent = 0) => {
    minutes += 10;
    await status(value, 1 + silent - minutes);
    return (await checkAlerts(NOW + minutes * MINUTE)).sent.filter((key) => key.startsWith("auto-update.")).map((key) => key.slice(12));
  };
  const ill = { ill_since: iso(0) };
  assert.deepEqual(await check(waiting), []);
  assert.deepEqual(await check({ ...waiting, phase: "error", ...ill }), ["trouble"]);
  for (const value of [
    { ...waiting, phase: "rolling_back" },
    { ...waiting, phase: "observing" },
    { ...waiting, phase: "blocked", reason: "failed", ...ill },
    { ...waiting, phase: "verifying" },
    "unreadable",
  ])
    assert.deepEqual(await check(value), [], JSON.stringify(value));
  assert.deepEqual(await check(waiting, 40), ["silent"], "silence is news of its own and closes nothing");
  assert.deepEqual(
    (await check({ ...waiting, phase: "error" })).sort(),
    ["silent:recovered", "stuck", "trouble:recovered"],
    "the site is well, only the updater is not",
  );
  assert.deepEqual(await check(idle), ["stuck:recovered"]);
  assert.deepEqual(await check({ ...idle, last: { ...returned, at: iso(1) } }), [`returned.${iso(1)}`]);
  minutes += 23 * 60;
  assert.deepEqual(await check({ ...idle, last: { ...returned, at: iso(1) } }), []);
  minutes += 60;
  assert.deepEqual(await check({ ...idle, last: { ...returned, at: iso(1) } }), [], "a version that was taken back does not recover");
  assert.equal(
    Object.keys((await sql`SELECT value FROM settings WHERE key='alerts.state'`)[0]!.value).filter((key) => key.startsWith("auto-update.")).length,
    0,
  );
});

test("a day behind is told once with its reason, whatever is signed meanwhile; what is meant to be so is not", async () => {
  const held = async (value: object) => {
    await status({ ...waiting, phase: "blocked", behind_since: iso(-25), ...value });
    return (await autoUpdateFindings(NOW)).map((finding) => [finding.key, finding.title, finding.heals].join("｜"));
  };
  const line = (title: string, heals: string) => [`auto-update.held｜${title}｜${heals}`];
  assert.deepEqual(await held({ reason: "host", candidate: { ...candidate, install_after: iso(1) } }), line("有新版本等了一天多还没装上", "不会，要有人处理"));
  assert.deepEqual(await held({ reason: "retry" }), line("有新版本等了一天多还没装上", "会，条件满足后自己接着装"));
  assert.deepEqual(await held({ reason: "failed" }), line("上一个新版本退回一天多了，修好的还没有来", "不会，要有人处理"));
  assert.deepEqual(await held({ reason: "unreachable", candidate: null }), line("一天多查不到有没有新版本", "会，条件满足后自己接着装"));
  assert.deepEqual(await held({ reason: "mixed", candidate: null }), line("一天多没法自动更新了", "不会，要有人处理"));
  assert.deepEqual(await held({ reason: "disk", behind_since: iso(-23) }), []);
  for (const reason of ["revoked", "shadow"]) assert.deepEqual(await held({ reason, behind_since: null }), []);
  assert.deepEqual(await held({ reason: "unreachable", candidate: null, mode: "shadow" }), [], "it would not install anything anyway");
  await control({ paused: true, reason: "先不更新", actor: "x", at: iso(-25) });
  assert.deepEqual(await held({ phase: "paused", reason: "paused" }), line("有新版本等了一天多，自动更新还暂停着", "不会"));
  assert.deepEqual(await held({ ...idle, behind_since: null }), [], "a pause while nothing waits is nobody's trouble");
  assert.deepEqual(await held({ ...idle, behind_since: null, recalled: true }), ["auto-update.recalled｜线上这一版已经作废，但没有退回｜不会"]);
});

test("somebody at work on the server is no standstill; after a day it is said that nothing updates by itself", async () => {
  const hand = { ...idle, phase: "paused", reason: "handover", message: "有人在服务器上接手，自动更新已停下", behind_since: iso(-30) };
  let seen = 0;
  const after = async (minutes: number, value: object = hand) => {
    await status(value, minutes);
    seen = 0;
    const findings = await autoUpdateFindings(NOW, () => seen++);
    const view = await readAutoUpdate(NOW);
    return [view?.state, view?.message === hand.message, findings.map((finding) => `${finding.level} ${finding.key}`).join(), seen];
  };
  assert.deepEqual(await after(1), ["paused", true, "", 0], "nothing that was open is settled by it");
  assert.deepEqual(await after(23 * 60), ["paused", true, "", 0]);
  assert.deepEqual((await health((value) => value?.reason === "handover"))?.phase, "paused");
  assert.deepEqual(await after(25 * 60), ["paused", true, "today auto-update.handover", 0]);
  await control({ paused: false, reason: "看过了", at: iso(0) });
  assert.deepEqual(await after(60), ["paused", true, "", 0], "the back office cannot hand it back");
  const ill = { ...hand, ill_since: iso(-1) };
  assert.deepEqual(await after(5, ill), ["trouble", false, "now auto-update.trouble", 0]);
  assert.deepEqual(await after(40, ill), ["paused", true, "", 0], "how it was then says nothing about now, neither good nor bad");
  // What was under way could not be brought to an end, and the timer is off.
  assert.deepEqual(await after(2, { ...hand, phase: "error", behind_since: null }), ["stuck", false, "today auto-update.stuck", 0]);
  assert.equal((await autoUpdateFindings(NOW))[0]?.heals, "不会");
});

test("a pause is whatever does not plainly say otherwise, as the updater reads it; a lifted one is not shown as a pause", async () => {
  await status({ ...waiting, phase: "paused", reason: "paused", message: "自动更新已暂停（后台）" }, 3);
  for (const value of [{ paused: true }, { paused: "no", reason: "r", at: iso(0) }, { paused: 0 }, {}, [], "off", null]) {
    await control(value);
    const view = await readAutoUpdate(NOW);
    assert.deepEqual([view?.state, !!view?.pause], ["paused", true], JSON.stringify(value));
  }
  await control({ paused: true, reason: "先看一眼", at: iso(0) });
  assert.match((await readAutoUpdate(NOW))?.message ?? "", /^已暂停：先看一眼（/);
  await status({ ...waiting, phase: "observing", message: "已装上" }, 2);
  assert.deepEqual([(await readAutoUpdate(NOW))?.state, (await readAutoUpdate(NOW))?.message], ["observing", "已装上"], "what is under way comes first");
  await status({ ...waiting, phase: "error" });
  assert.equal((await health((value) => value?.phase === "error"))?.reason, null, "nor is a pause the reason of an error");
  await status({ ...waiting, phase: "paused", reason: "paused", message: "自动更新已暂停（后台）" }, 3);
  await control({ paused: false, reason: "看过了", at: iso(0) });
  assert.deepEqual([(await readAutoUpdate(NOW))?.state, (await readAutoUpdate(NOW))?.pause], ["resumed", null]);
  await control({ paused: false, reason: "看过了", at: iso(-1) }, 60);
  assert.equal((await readAutoUpdate(NOW))?.state, "paused", "still so after a run: a pause set on the server itself");
});

test("rows of another shape never break the page or the alerts, and nothing but codes reaches the public answer", async () => {
  for (const value of [
    null,
    "hello",
    [],
    7,
    {},
    { ...waiting, phase: "verifying", candidate: 7, last: { at: 1 } },
    { ...waiting, message: 5, candidate: { ...candidate, install_after: "2026-12-23 09:00" }, last: { ...returned, outcome: "odd" } },
    {
      ...waiting,
      reason: "/opt/x: a detail",
      live: "y",
      candidate: { ...candidate, release: "<b>" },
      last: { ...returned, at: "yesterday" },
      ill_since: 4,
      recalled: "x",
    },
  ]) {
    await status(value);
    const [view, said] = [await readAutoUpdate(NOW), await health((answer) => answer !== undefined && !answer.candidate)];
    assert.ok(view && ["blocked", "waiting"].includes(view.state), JSON.stringify(value));
    assert.deepEqual([said?.reason, view.candidate, view.last], [null, null, null], JSON.stringify(value));
    assert.deepEqual(await keys(), [], JSON.stringify(value));
    await sql`DELETE FROM settings WHERE key='auto_update.status'`;
    await health((answer) => answer === undefined);
  }
});

test("a locked table neither holds the health answer nor uses up the connections", async () => {
  const app = await buildApp();
  try {
    await status(waiting);
    await health((value) => value?.phase === "waiting");
    let release = () => {};
    const locked = Promise.withResolvers<void>();
    const holding = sql.begin(async (tx) => {
      await tx`LOCK TABLE settings IN ACCESS EXCLUSIVE MODE`;
      locked.resolve();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await locked.promise;
    const start = performance.now();
    for (let i = 0; i < 30; i++) {
      clock += 10_000;
      autoUpdateHealth(clock); // Each time it is due to be read again.
      const answer = await app.inject({ url: "/api/health" });
      assert.deepEqual([answer.statusCode, answer.json().update.phase], [200, "waiting"]);
    }
    assert.ok(performance.now() - start < 1_500, `${performance.now() - start} ms`);
    release();
    await holding;
    await status(idle);
    await health((value) => value?.phase === "idle");
  } finally {
    await app.close();
  }
});

test("PostgreSQL going away during the look behind the scenes ends nothing", async () => {
  await status(waiting);
  await health((value) => value?.phase === "waiting");
  let release = () => {};
  const locked = Promise.withResolvers<void>();
  const holding = sql.begin(async (tx) => {
    await tx`LOCK TABLE settings IN ACCESS EXCLUSIVE MODE`;
    locked.resolve();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  await locked.promise;
  let cut = 0;
  for (let i = 0; i < 200 && !cut; i++) {
    clock += 10_000;
    autoUpdateHealth(clock);
    await new Promise((resolve) => setTimeout(resolve, 5));
    cut = (await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length;
  }
  assert.equal(cut, 1);
  await new Promise((resolve) => setTimeout(resolve, 200)); // An error nobody catches would come now; it ended the whole process.
  release();
  await holding;
  await status(idle);
  // The driver hands the old error on to the next query as well, so this takes a look more.
  for (let i = 0; i < 100 && autoUpdateHealth(clock)?.phase !== "idle"; i++) {
    clock += 10_000;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(autoUpdateHealth(clock)?.phase, "idle");
});

test("a new connection for the look behind the scenes that gets no answer in time ends nothing either", async () => {
  const access = createDatabaseAccess("test", process.env, () => {});
  try {
    const glance = access.glanceFor("worker");
    await sql.begin(async (tx) => {
      // The driver's own question about types came first here, and nobody caught its error.
      await tx`LOCK TABLE pg_catalog.pg_type IN ACCESS EXCLUSIVE MODE`;
      await assert.rejects(glance`SELECT value FROM settings`, { code: "55P03" });
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    assert.deepEqual([...(await glance`SELECT count(*)::int AS rows FROM settings WHERE key = 'auto_update.status'`)], [{ rows: 0 }]);
  } finally {
    await access.close();
  }
});

test("only the owner pauses and resumes, with a reason and an audit record; health tells codes only", async () => {
  const previous = { admin: config.devAdmin, host: config.privateHost };
  config.privateHost = "private.update.test";
  config.devAdmin = null;
  const app = await buildApp();
  try {
    await status({ ...waiting, note: "secret-looking detail" });
    const url = "/api/admin/auto-update";
    assert.equal((await app.inject({ url, headers: { "x-forwarded-host": config.privateHost } })).statusCode, 401);
    config.devAdmin = { displayName: "Synthetic operator" };
    const pause = { method: "POST" as const, url: `${url}/actions`, payload: { action: "pause", reason: "看一眼再说" } };
    assert.equal((await app.inject({ ...pause, headers: { "x-forwarded-host": config.privateHost, "x-csrf-token": "dev" } })).statusCode, 403);
    config.devAdmin = null;
    const [user] = await sql`INSERT INTO admin_users(email,display_name) VALUES('update-owner@synthetic.test','Synthetic Owner') RETURNING id`;
    await sql`INSERT INTO identity.account_access(user_id,role) VALUES(${user!.id},'owner')`;
    await sql`INSERT INTO admin_sessions(id_hash,user_id,csrf_token,expires_at) VALUES(${sha256("update-token")},${user!.id},'update-csrf',now()+interval '1 hour')`;
    const headers = { "x-forwarded-host": config.privateHost, cookie: `${SESSION_COOKIE}=update-token` };
    const shown = async () => (await app.inject({ url, headers })).json().update;
    assert.equal((await shown()).candidate.release, "bbbbbbbbbbbb");
    assert.equal((await app.inject({ ...pause, headers })).statusCode, 403, "a request without the CSRF token");
    const signed = { ...headers, "x-csrf-token": "update-csrf" };
    for (const payload of [
      { action: "pause", reason: " " },
      { action: "pause", reason: "长".repeat(501) },
      { action: "rollback", reason: "x" },
    ])
      assert.equal((await app.inject({ ...pause, headers: signed, payload })).statusCode, 400);
    assert.equal((await sql`SELECT 1 FROM settings WHERE key='auto_update.control'`).length, 0);
    const paused = await app.inject({ ...pause, headers: signed });
    assert.deepEqual([paused.statusCode, paused.json()], [200, { paused: true }], paused.body);
    assert.equal((await shown()).pause.reason, "看一眼再说");
    const [row] = await sql`SELECT value FROM settings WHERE key='auto_update.control'`;
    assert.equal(row!.value.paused, true, "the one field deploy/auto_update.py reads");
    await health((value) => value?.reason === "paused");
    const answer = (await app.inject({ url: "/api/health" })).json();
    assert.deepEqual([answer.ok, answer.update.phase, answer.update.candidate], [true, "waiting", "bbbbbbbbbbbb"]);
    assert.deepEqual(Object.keys(answer.update).sort(), ["at", "candidate", "phase", "reason"]);
    const resumed = await app.inject({ ...pause, headers: signed, payload: { action: "resume", reason: "看过了" } });
    assert.deepEqual([resumed.json(), (await shown()).pause], [{ paused: false }, null]);
    assert.equal((await sql`SELECT value FROM settings WHERE key='auto_update.control'`)[0]!.value.paused, false);
    assert.deepEqual(
      (await sql`SELECT action, reason FROM audit_log WHERE action LIKE 'auto_update.%' ORDER BY id`).map((line) => [line.action, line.reason]),
      [
        ["auto_update.pause", "看一眼再说"],
        ["auto_update.resume", "看过了"],
      ],
    );
  } finally {
    config.devAdmin = previous.admin;
    config.privateHost = previous.host;
    await app.close();
  }
});

/** deploy/release_offer.py follow() as the publishing run calls it, on a clock of its own: [minutes, what /api/health answers meanwhile]. */
const FOLLOW = `
import json, sys, time
import release_offer as offer
periods, began, spent = json.load(sys.stdin), time.time(), 0

def ask(url, headers):
    left = spent
    for minutes, body in periods:
        if left < minutes * 60:
            break
        left -= minutes * 60
    return 200, {}, body.encode()

def sleep(seconds):
    global spent
    spent += seconds

offer.ask = ask
try:
    offer.follow("a" * 40, "b" * 40, 4, clock=lambda: spent, sleep=sleep, now=lambda: began + spent)
    print(f"there to stay after {spent / 60:.0f} minutes")
except offer.Refused as error:
    print(f"{error} ({spent / 60:.0f} minutes)")
`;
function follow(...periods: [minutes: number, body: string][]) {
  const run = spawnSync("python3", ["-B", "-c", FOLLOW], {
    cwd: path.join(import.meta.dirname, "..", "deploy"),
    encoding: "utf8",
    input: JSON.stringify(periods),
    timeout: 60_000,
  });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim().split("\n").at(-1);
}

test("the run that published a version understands what the health answer says about it", async () => {
  const [app, own] = [await buildApp(), process.env.AMP_RELEASE];
  const answer = async (live: string, value: Record<string, unknown>) => {
    process.env.AMP_RELEASE = live;
    await status(value);
    await health((said) => said?.phase === value.phase && said?.reason === value.reason);
    return (await app.inject({ url: "/api/health" })).body;
  };
  try {
    const before = await answer("aaaaaaaaaaaa", waiting);
    const during = await answer("bbbbbbbbbbbb", { ...waiting, live: "bbbbbbbbbbbb", phase: "observing" });
    const done = await answer("bbbbbbbbbbbb", { ...idle, live: "bbbbbbbbbbbb" });
    assert.equal(follow([30, before], [25, during], [0, done]), "there to stay after 55 minutes", "as soon as the server says that it is done");
    const halted = await answer("aaaaaaaaaaaa", { ...waiting, phase: "paused", reason: "paused" });
    assert.equal(follow([5, before], [0, halted]), "服务器停在这里 15 分钟了：自动更新被暂停了 (20 minutes)");
  } finally {
    if (own === undefined) delete process.env.AMP_RELEASE;
    else process.env.AMP_RELEASE = own;
    await app.close();
  }
});
