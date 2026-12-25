// Ops alerts reach the site owner: a problem is announced once, repeated no more than its level allows
// (hourly for reader impact), closed with one recovery message; entries from before the levels existed
// close without a message. Metal prices not fetched for over a day wait for the 09:00 digest (TASK-0071).
// The request meter's automatic stops (hourly and daily) are announced as such, not as a used-up quota, and
// the days they happened are counted for the weekly usage report (TASK-0063).
import { confirmGroupingFixture } from "./grouping-fixture.ts";
import { mockFeishuAlerts } from "./feishu-alert-fixture.ts";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { closeDb, sql as runtimeSql } from "@amp/backend/db";
import { installModules, serverModules } from "@amp/backend/modules";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { upsertMaterial } from "@amp/backend/content/materials";
import { autoStopsBetween, checkAlerts, collectFindings, dueReports, sendDigest } from "@amp/backend/operations/alerts";
import { readMetalPriceRuns } from "@amp/backend/operations/metal-price-runs";

const sql = runtimeSql;

const T = tag();
const SOURCE = `test-alerts-${T}`;
let saved: { key: string; value: unknown }[] = [];
const ids: string[] = [];
const priorReaderKey = process.env.JINA_API_KEY;

test("unknown receipt digest reports observed attempts without inventing retries or dismissing processing impact", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const previous = process.env.FEISHU_INTERNAL_ENABLED;
  process.env.FEISHU_INTERNAL_ENABLED = "false";
  const key = `test-unknown-digest-${T}`;
  try {
    await sql`INSERT INTO receipts(logical_key,service,purpose,status,attempts)
      VALUES (${key},'llm','score_article','unknown',1)`;
    let finding = (await collectFindings()).find((f) => f.key === "receipts.unknown");
    assert.equal(finding?.title, "1 个付费请求结果未知，需核对");
    assert.match(finding?.detail ?? "", /仅尝试1次：1；已尝试多次：0/);
    assert.doesNotMatch(finding?.detail ?? "", /核对后放行/);
    await sendDigest();
    const line = log.mock.calls.map((call) => String(call.arguments[0])).find((text) => text.includes("系统日报"));
    const digest = JSON.parse(line ?? "{}");
    assert.match(digest.lines?.[0] ?? "", /可能阻塞新内容处理/);
    assert.doesNotMatch(digest.lines?.[0] ?? "", /不影响读者|不用处理/);

    await sql`UPDATE receipts SET attempts=2 WHERE logical_key=${key}`;
    finding = (await collectFindings()).find((f) => f.key === "receipts.unknown");
    assert.match(finding?.detail ?? "", /仅尝试1次：0；已尝试多次：1/);
    assert.doesNotMatch(finding?.title ?? "", /自动重试/);
  } finally {
    await sql`DELETE FROM receipts WHERE logical_key=${key}`;
    if (previous === undefined) delete process.env.FEISHU_INTERNAL_ENABLED;
    else process.env.FEISHU_INTERNAL_ENABLED = previous;
  }
});

before(async () => {
  process.env.JINA_API_KEY = "synthetic-reader-config-not-a-secret";
  installModules([(await import("@amp/metals/server")).default]);
  await getBoss(); // collectFindings reads the job tables
  saved = await sql`SELECT key, value FROM settings WHERE key IN ('alerts.state', 'heartbeat.worker')`;
  await sql`DELETE FROM settings WHERE key = 'heartbeat.worker'`;
  await sql`INSERT INTO sources (id, name, kind, next_fetch_at) VALUES (${SOURCE}, 'Test alerts', 'rss', '2100-01-01')`;
  // Ten new articles that have waited three hours: new content is stuck, readers see nothing new.
  for (let i = 0; i < 10; i++) {
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE,
      url: `https://example.com/${T}-${i}`,
      title: `stuck ${i}`,
      bodyStatus: "none",
      via: "fetch",
    } as never);
    ids.push(articleId);
  }
  await sql`UPDATE articles SET discovered_at = now() - interval '3 hours', processing_state = 'new' WHERE id IN ${sql(ids)}`;
});
after(async () => {
  if (priorReaderKey === undefined) delete process.env.JINA_API_KEY;
  else process.env.JINA_API_KEY = priorReaderKey;
  installModules([]);
  await sql`DELETE FROM articles WHERE source_id = ${SOURCE}`;
  await sql`DELETE FROM sources WHERE id = ${SOURCE}`;
  await sql`DELETE FROM settings WHERE key = 'alerts.state'`;
  for (const s of saved)
    await sql`INSERT INTO settings (key, value, updated_by) VALUES (${s.key}, ${sql.json(s.value as never)}, 'test') ON CONFLICT (key) DO NOTHING`;
  await stopBoss();
  await closeDb();
});

test("an outage is announced once, repeated hourly, and closed with one recovery", async () => {
  process.env.COLLECT_ENABLED = "true";
  process.env.MODEL_CALLS_ENABLED = "true";
  const t0 = Date.now();
  await sql`INSERT INTO settings (key, value, updated_by) VALUES ('alerts.state', ${sql.json({ "receipts.unknown": { title: "付费请求结果未知", since: new Date(t0 - 86400_000).toISOString(), sentAt: new Date(t0 - 3600_000).toISOString() } })}, 'test')
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  const stuck = (sent: string[]) => sent.filter((k) => k.startsWith("content.process"));
  await sql`UPDATE articles SET processing_error = 'extract: crawl_deferred: transport_unavailable' WHERE id IN ${sql(ids)}`;
  const recorded = (await collectFindings(t0)).find((f) => f.key === "content.process");
  assert.match(recorded?.detail ?? "", /extract: crawl_deferred: transport_unavailable（10）/);
  assert.doesNotMatch(recorded?.detail ?? "", /没有记录错误/);
  await sql`UPDATE articles SET processing_error = NULL WHERE id IN ${sql(ids)}`;

  let r = await checkAlerts(t0);
  assert.deepEqual(stuck(r.sent), ["content.process"]);
  assert.ok(!r.sent.some((k) => k.startsWith("receipts.unknown")), "an entry from before the levels closes silently");
  assert.ok(!r.open.includes("receipts.unknown"));
  r = await checkAlerts(t0 + 50 * 60_000);
  assert.deepEqual(stuck(r.sent), [], "no repeat within the hour");
  r = await checkAlerts(t0 + 61 * 60_000);
  assert.deepEqual(stuck(r.sent), ["content.process"], "hourly reminder while it lasts");

  await sql`UPDATE articles SET processing_state = 'analyzed' WHERE id IN ${sql(ids)}`;
  r = await checkAlerts(t0 + 70 * 60_000);
  assert.deepEqual(stuck(r.sent), ["content.process:recovered"]);
  r = await checkAlerts(t0 + 80 * 60_000);
  assert.deepEqual(stuck(r.sent), []);
});

// ---- First-discovery silence (TASK-0115) -------------------------------------------------------------------------
const INTAKE_NOW = Date.parse("2100-03-01T01:00:00Z");
const INTAKE_QUIET_MS = 360 * 60_000;
const intakeKeys = (keys: string[]) => keys.filter((key) => key.startsWith("content.collect"));

async function withIntakeFixture(run: () => Promise<void>) {
  const settingRows = await sql`SELECT key, value FROM settings WHERE key IN ('alerts.state', 'heartbeat.worker')`;
  const articles = await sql<{ id: string; discovered_at: Date }[]>`SELECT id, discovered_at FROM articles WHERE source_id = ${SOURCE}`;
  const [source] = await sql`SELECT enabled FROM sources WHERE id = ${SOURCE}`;
  const env = Object.fromEntries(["COLLECT_ENABLED", "MODEL_CALLS_ENABLED", "FEISHU_INTERNAL_ENABLED"].map((key) => [key, process.env[key]]));
  try {
    process.env.COLLECT_ENABLED = "true";
    process.env.MODEL_CALLS_ENABLED = "false";
    process.env.FEISHU_INTERNAL_ENABLED = "false";
    await sql`DELETE FROM settings WHERE key IN ('alerts.state', 'heartbeat.worker')`;
    await sql`UPDATE sources SET enabled = true WHERE id = ${SOURCE}`;
    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - INTAKE_QUIET_MS - 60_000)} WHERE source_id = ${SOURCE}`;
    await run();
  } finally {
    for (const article of articles) await sql`UPDATE articles SET discovered_at = ${article.discovered_at} WHERE id = ${article.id}`;
    await sql`UPDATE sources SET enabled = ${source!.enabled} WHERE id = ${SOURCE}`;
    await sql`DELETE FROM settings WHERE key IN ('alerts.state', 'heartbeat.worker')`;
    for (const row of settingRows) await sql`INSERT INTO settings (key, value) VALUES (${row.key}, ${sql.json(row.value as never)})`;
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("intake silence reports only discovery evidence, retaining its threshold and hourly reminder", async () => {
  await withIntakeFixture(async () => {
    const finding = async (now = INTAKE_NOW) => (await collectFindings(now)).find((f) => f.key === "content.collect");
    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - INTAKE_QUIET_MS)} WHERE source_id = ${SOURCE}`;
    assert.equal(await finding(), undefined, "exactly the existing threshold is not overdue");
    const f = await finding(INTAKE_NOW + 1);
    assert.equal(f?.title, "新文章入库长时间无新增");
    assert.equal(f?.level, "now");
    assert.match(f?.impact ?? "", /最近一次新文章入库于.+采集或公开是否异常仍需核查/);
    assert.equal(f?.heals, "尚不能判断，需核对采集及处理记录");
    assert.equal(f?.since?.getTime(), INTAKE_NOW - INTAKE_QUIET_MS);
    assert.doesNotMatch(JSON.stringify(f), /网站停止|不会出现新内容|"heals":"没有"/);

    const [fetch] = await sql<{ id: number }[]>`
      INSERT INTO fetch_runs (source_id, status, found_count, new_count, started_at, finished_at)
      VALUES (${SOURCE}, 'ok', 20, 0, ${new Date(INTAKE_NOW)}, ${new Date(INTAKE_NOW)}) RETURNING id`;
    try {
      assert.ok(await finding(INTAKE_NOW + 1), "a successful fetch with no new discovery must not hide the reminder");
    } finally {
      await sql`DELETE FROM fetch_runs WHERE id = ${fetch!.id}`;
    }
    assert.deepEqual(intakeKeys((await checkAlerts(INTAKE_NOW + 1)).sent), ["content.collect"]);
    assert.deepEqual(intakeKeys((await checkAlerts(INTAKE_NOW + 50 * 60_000)).sent), []);
    assert.deepEqual(intakeKeys((await checkAlerts(INTAKE_NOW + 61 * 60_000)).sent), ["content.collect"]);
    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - 5 * INTAKE_QUIET_MS)} WHERE source_id = ${SOURCE}`;
    assert.equal((await finding())?.impact, "检查窗口内没有新文章首次入库记录；采集或公开是否异常仍需核查");
  });
});

test("intake recovery needs a new discovery, surviving switches, warmup and legacy titles", async (t) => {
  await withIntakeFixture(async () => {
    const messages: { title?: string }[] = [];
    t.mock.method(console, "log", (line: string) => messages.push(JSON.parse(line)));
    const since = new Date(INTAKE_NOW - INTAKE_QUIET_MS - 60_000).toISOString();
    const previous = { title: "网站停止收录新内容", level: "now", since, sentAt: new Date(INTAKE_NOW).toISOString() };
    await sql`INSERT INTO settings (key, value) VALUES ('alerts.state', ${sql.json({ "content.collect": previous } as never)})`;
    const unchanged = async () => {
      const result = await checkAlerts(INTAKE_NOW);
      assert.deepEqual(intakeKeys(result.sent), []);
      assert.ok(result.open.includes("content.collect"));
      const [row] = await sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = 'alerts.state'`;
      assert.deepEqual(row!.value["content.collect"], previous, "keep the original silence and repeat clock");
    };

    // Progress exists, but skipped checks still must not claim recovery.
    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - 30_000)} WHERE id = ${ids[0]!}`;
    process.env.COLLECT_ENABLED = "false";
    await unchanged();
    process.env.COLLECT_ENABLED = "true";
    await sql`UPDATE sources SET enabled = false WHERE id = ${SOURCE}`;
    await unchanged();
    await sql`UPDATE sources SET enabled = true WHERE id = ${SOURCE}`;
    await sql`INSERT INTO settings (key, value) VALUES ('heartbeat.worker', ${sql.json({ startedAt: new Date(INTAKE_NOW).toISOString() })})`;
    await unchanged();
    await sql`DELETE FROM settings WHERE key = 'heartbeat.worker'`;

    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - 5 * INTAKE_QUIET_MS)} WHERE source_id = ${SOURCE}`;
    await unchanged();
    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW + 60_000)} WHERE id = ${ids[0]!}`;
    await unchanged();
    // A recent timestamp equal to the saved observation is not evidence of progress either.
    previous.since = new Date(INTAKE_NOW - 60_000).toISOString();
    await sql`UPDATE settings SET value = ${sql.json({ "content.collect": previous } as never)} WHERE key = 'alerts.state'`;
    await sql`UPDATE articles SET discovered_at = ${new Date(previous.since)} WHERE id = ${ids[0]!}`;
    await unchanged();
    assert.equal(messages.filter((m) => m.title?.startsWith("✅")).length, 0);

    await sql`UPDATE articles SET discovered_at = ${new Date(INTAKE_NOW - 30_000)} WHERE id = ${ids[0]!}`;
    const recovered = await checkAlerts(INTAKE_NOW);
    assert.deepEqual(intakeKeys(recovered.sent), ["content.collect:recovered"]);
    assert.ok(!recovered.open.includes("content.collect"));
    assert.ok(messages.some((m) => m.title === "✅ 已恢复：新文章入库"));
    assert.ok(!messages.some((m) => m.title?.includes("网站停止")));
    assert.deepEqual(intakeKeys((await checkAlerts(INTAKE_NOW + 60_000)).sent), []);
  });
});

test("skipped processing and hot checks retain incidents until an actual healthy check", async () => {
  await withIntakeFixture(async () => {
    const previous = { title: "合成异常", level: "now", since: new Date(INTAKE_NOW - 3600_000).toISOString(), sentAt: new Date(INTAKE_NOW).toISOString() };
    const keys = ["content.process", "hot.rank", "hot.page"];
    await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json(Object.fromEntries(keys.map((key) => [key, previous])))}),
      ('heartbeat.worker',${sql.json({ startedAt: new Date(INTAKE_NOW).toISOString() })})`;
    const [ranking] = await sql<{ id: number }[]>`INSERT INTO hot_rankings(computed_at,rule_version,entries,published)
      VALUES(${new Date(INTAKE_NOW - 60_000)},'heat-v1-48h-halflife24h','[]',true) RETURNING id`;
    const [job] = await sql<{ id: number }[]>`INSERT INTO job_runs(job,started_at,finished_at,status)
      VALUES('hot.rank',${new Date(INTAKE_NOW - 60_000)},${new Date(INTAKE_NOW - 60_000)},'ok') RETURNING id`;
    try {
      const warming = await checkAlerts(INTAKE_NOW);
      for (const key of keys) {
        assert.ok(warming.open.includes(key), `${key} must survive a skipped warm-up check`);
        assert.ok(!warming.sent.includes(`${key}:recovered`));
      }
      await sql`DELETE FROM settings WHERE key='heartbeat.worker'`;
      const disabled = await checkAlerts(INTAKE_NOW);
      assert.ok(disabled.open.includes("content.process"), "disabled models supply no processing recovery evidence");
      assert.deepEqual(disabled.sent.filter((key) => key.startsWith("hot.")).sort(), ["hot.page:recovered", "hot.rank:recovered"]);
      process.env.MODEL_CALLS_ENABLED = "true";
      const recovered = await checkAlerts(INTAKE_NOW + 60_000);
      assert.ok(recovered.sent.includes("content.process:recovered"));
      assert.ok(!recovered.open.includes("content.process"));
      assert.ok(!(await checkAlerts(INTAKE_NOW + 120_000)).sent.some((key) => keys.some((incident) => key === `${incident}:recovered`)));
    } finally {
      await sql`DELETE FROM hot_rankings WHERE id=${ranking!.id}`;
      await sql`DELETE FROM job_runs WHERE id=${job!.id}`;
    }
  });
});

// ---- Metal prices (TASK-0071) -------------------------------------------------------------------------------------
// These metals.prices runs are this file's own, at a fixed far-future hour, and removed after each test: no run another
// test writes falls in the 30 days the reader looks back from NOW.
const NOW = Date.parse("2100-01-10T01:00:00Z"); // 09:00 in Beijing, when the digest goes out
const WHERE = "看 job_runs 里 metals.prices 的运行记录，或在 worker 容器里跑 scripts/metal-prices-check.ts";
const seeded: number[] = [];

/** A period of a source's entry, as the refresh writes it. */
const period = (label: string, held: string | null = null, heldSeries?: { key: string; reason: string }[]) => ({
  period: label,
  version: `${label}的价格`,
  inserted: held || heldSeries ? 0 : 10,
  touched: 0,
  changed: [],
  held,
  notes: [],
  ...(heldSeries ? { heldSeries } : {}),
});
/** A source's entry, ok worked out as the refresh does; no period and no error is TASK-0046's note. */
const entry = (periods: ReturnType<typeof period>[], error: string | null = null) => ({
  ok: !error && periods.every((p) => p.held === null && !p.heldSeries),
  at: "",
  error,
  inserted: 0,
  touched: 0,
  periods,
  ...(!error && !periods.length ? { note: "这次一期都没有返回" } : {}),
});

/** This file's runs become exactly these, each `hours` before NOW; one without a record failed with `error`. */
async function seed(...runs: { hours: number; record?: Record<string, ReturnType<typeof entry>>; error?: string; job?: string }[]) {
  if (seeded.length) await sql`DELETE FROM job_runs WHERE id IN ${sql(seeded.splice(0))}`;
  for (const run of runs) {
    const at = new Date(NOW - run.hours * 3600_000);
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status, detail, error)
      VALUES (${run.job ?? "metals.prices"}, ${at}, ${at}, ${run.record ? "ok" : "failed"}, ${run.record ? sql.json(run.record as never) : null}, ${run.error ?? null})
      RETURNING id`;
    seeded.push(row!.id);
  }
}

test("metal prices: a source not fetched for over a day is in the digest, with its latest reason and last success", async () => {
  process.env.COLLECT_ENABLED = "true";
  const metals = async () => (await collectFindings(NOW)).find((f) => f.key === "metals.fetch");
  const listed = (...lines: string[]) => ({
    key: "metals.fetch",
    level: "digest",
    title: `金属价格有 ${lines.length} 个来源超过一天没抓到，暂用上一期数据`,
    detail: [...lines, WHERE].join("；"),
  });
  const stopped = (detail: string) => ({ key: "metals.fetch", level: "digest", title: "金属价格超过一天没有抓取成功，暂用上一期数据", detail });
  const stored = entry([period("2099年12月下旬")]);
  const failed = entry([], "列表页返回 HTTP 503");
  try {
    // The last success within 26 hours: nothing, though the latest run failed; a source no longer in the runs (stopped
    // in the registry) is not looked at.
    await seed({ hours: 40, record: { imf: failed } }, { hours: 25, record: { nbs: stored } }, { hours: 2, record: { nbs: failed } });
    assert.equal(await metals(), undefined);
    // Exactly 26 hours is not over it; a minute more is.
    await seed({ hours: 26, record: { nbs: stored } }, { hours: 2, record: { nbs: failed } });
    assert.equal(await metals(), undefined);
    await seed({ hours: 26 + 1 / 60, record: { nbs: stored } }, { hours: 2, record: { nbs: failed } });
    assert.deepEqual(await metals(), listed("nbs：列表页返回 HTTP 503（上次成功 1月9日 06:59）"));
    // Over 26 hours: the source, its latest reason (an error before any period held back) and its last success in
    // Beijing time.
    await seed(
      { hours: 30, record: { nbs: stored } },
      { hours: 10, record: { nbs: entry([period("2100年1月上旬", "发布页读不到标题")], "写库出错：连接断开") } },
    );
    assert.deepEqual(await metals(), listed("nbs：写库出错：连接断开（上次成功 1月9日 03:00）"));
    // Never a success: listed once it first appeared over 26 hours ago, not before.
    await seed({ hours: 30, record: { nbs: failed } }, { hours: 10, record: { nbs: failed } });
    assert.deepEqual(await metals(), listed("nbs：列表页返回 HTTP 503（还没有成功过）"));
    await seed({ hours: 20, record: { nbs: failed } }, { hours: 10, record: { nbs: failed } });
    assert.equal(await metals(), undefined);
    // A period held back, one waiting for it and a series held back alone are no success (a period held back whole is
    // the reason before a series); the runs after them that returned no period (TASK-0046's note) keep that outcome.
    const held = period("2100年1月上旬", "nbs.copper 是 128000，是上一期 80000 的 1.60 倍，超出 0.67–1.5 倍");
    const holding = [
      { hours: 30, record: { imf: entry([period("2099年11月")]), nbs: stored, worldbank: entry([period("2099年11月")]) } },
      {
        hours: 10,
        record: {
          imf: entry([period("2099年12月", null, [{ key: "imf.copper", reason: "说明对不上" }])]),
          nbs: entry([held, period("2100年1月中旬", "等 2100年1月上旬")]),
          worldbank: entry([period("2099年11月", "表头对不上"), period("2099年12月", null, [{ key: "wb.copper", reason: "说明对不上" }])]),
        },
      },
    ];
    const reasons = [
      "imf：2099年12月按品种扣下：imf.copper（说明对不上）（上次成功 1月9日 03:00）",
      `nbs：2100年1月上旬被扣下：${held.held}（上次成功 1月9日 03:00）`,
      "worldbank：2099年11月被扣下：表头对不上（上次成功 1月9日 03:00）",
    ];
    await seed(...holding);
    assert.deepEqual(await metals(), listed(...reasons));
    const nothing = { imf: entry([]), nbs: entry([]), worldbank: entry([]) };
    await seed(...holding, { hours: 5, record: nothing }, { hours: 1, record: nothing });
    assert.deepEqual(await metals(), listed(...reasons));
    // "No new version" (the stored newest period read again) is a success, and so is a note after one, at its own time,
    // or with no period returned in the 30 days.
    await seed(
      { hours: 30, record: { imf: entry([]), nbs: stored, worldbank: entry([period("2099年11月")]) } },
      { hours: 10, record: { imf: entry([]), nbs: entry([{ ...period("2099年12月下旬"), inserted: 0, touched: 10 }]), worldbank: entry([]) } },
    );
    assert.equal(await metals(), undefined);
    // A period stored by force (TASK-0076's metals.prices.manual) clears its hold: the scheduled runs after it that return
    // no period (World Bank's same version within 7 days) keep the forced outcome.
    await seed(
      { hours: 40, record: { worldbank: entry([period("2099年11月", "wb.copper 是上一期的 2.10 倍，超出 0.67–1.5 倍")]) } },
      { hours: 30, job: "metals.prices.manual", record: { worldbank: entry([period("2099年11月")]) } },
      { hours: 20, record: { worldbank: entry([]) } },
      { hours: 10, record: { worldbank: entry([]) } },
    );
    assert.equal(await metals(), undefined);
    // Runs on record but none ok for over 26 hours (a bad registry throws, or the schedule stopped): said whether or not
    // a source is known; a failed latest run's error is said once, first.
    const broken = { hours: 10, error: "Error: 登记文件不合格" };
    await seed({ hours: 26, record: { nbs: stored } }, broken);
    assert.equal(await metals(), undefined);
    await seed({ hours: 26 + 1 / 60, record: { nbs: stored } }, broken);
    assert.deepEqual(await metals(), stopped(`定时任务出错：Error: 登记文件不合格；nbs：定时任务之后没有跑成功（上次成功 1月9日 06:59）；${WHERE}`));
    await seed({ hours: 50, record: { nbs: stored } });
    assert.deepEqual(await metals(), stopped(`nbs：定时任务之后没有跑成功（上次成功 1月8日 07:00）；${WHERE}`));
    await seed(broken);
    assert.deepEqual(await metals(), stopped(`定时任务出错：Error: 登记文件不合格；${WHERE}`));
    // The error is said whenever the latest run failed, also when an ok run within 26 hours leaves only a source late.
    await seed({ hours: 30, record: { nbs: stored, worldbank: stored } }, { hours: 20, record: { nbs: stored, worldbank: failed } }, broken);
    const late = "worldbank：列表页返回 HTTP 503（上次成功 1月9日 03:00）";
    assert.deepEqual(await metals(), { ...listed(late), detail: `定时任务出错：Error: 登记文件不合格；${late}；${WHERE}` });
    // A source's older reason stays its own; errors are cut to 200 characters like the other alerts.
    await seed({ hours: 50, record: { nbs: failed } }, { hours: 30, error: "Error: 登记文件不合格" }, broken);
    assert.deepEqual(await metals(), stopped(`定时任务出错：Error: 登记文件不合格；nbs：列表页返回 HTTP 503（还没有成功过）；${WHERE}`));
    await seed({ hours: 50, record: { nbs: entry([], "错".repeat(300)) } }, { hours: 10, error: "误".repeat(300) });
    assert.deepEqual(await metals(), stopped(`定时任务出错：${"误".repeat(200)}；nbs：${"错".repeat(200)}（还没有成功过）；${WHERE}`));
    // At most 6 sources are written out; the title counts them all.
    const seven = Object.fromEntries(["s1", "s2", "s3", "s4", "s5", "s6", "s7"].map((key) => [key, failed]));
    await seed({ hours: 30, record: seven }, { hours: 10, record: seven });
    const many = await metals();
    assert.equal(many?.title, "金属价格有 7 个来源超过一天没抓到，暂用上一期数据");
    assert.deepEqual(many?.detail?.split("；"), [...["s1", "s2", "s3", "s4", "s5", "s6"].map((key) => `${key}：列表页返回 HTTP 503（还没有成功过）`), WHERE]);
    // A record it cannot read (an entry without periods) becomes the item instead of stopping every other alert.
    await seed({ hours: 10, record: { nbs: { ...stored, periods: undefined } as never } });
    const unread = await metals();
    assert.equal(unread?.title, "金属价格的运行记录读不出来，没法判断有没有抓到");
    assert.match(unread?.detail ?? "", /^TypeError: .+；看 job_runs 里 metals\.prices 的运行记录，或在 worker 容器里跑 scripts\/metal-prices-check\.ts$/);
    // No run at all (not deployed yet), or collection off (the schedule does not run): nothing.
    await seed();
    assert.equal(await metals(), undefined);
    await seed(broken);
    process.env.COLLECT_ENABLED = "false";
    assert.equal(await metals(), undefined);
  } finally {
    process.env.COLLECT_ENABLED = "true";
    await seed();
  }
});

test("metal prices: the reminder goes out in the 09:00 digest only, never as an immediate alert", async (t) => {
  process.env.COLLECT_ENABLED = "true";
  process.env.FEISHU_INTERNAL_ENABLED = "false";
  const log = t.mock.method(console, "log", () => {});
  try {
    await seed({ hours: 30, record: { nbs: entry([period("2099年12月下旬")]) } }, { hours: 10, record: { nbs: entry([], "列表页返回 HTTP 503") } });
    const r = await checkAlerts(NOW);
    // The fetch reminder stays in the digest. An empty price table while those runs exist is a separate immediate alert.
    assert.ok(!r.sent.includes("metals.fetch") && !r.open.includes("metals.fetch"));
    assert.ok(r.sent.includes("metals.table"));
    log.mock.resetCalls();
    await sendDigest(NOW);
    // Until Feishu is on, the worker log keeps it: the line saying it was not sent, titled 系统日报.
    const line = log.mock.calls.map((call) => String(call.arguments[0])).find((text) => text.includes("系统日报"));
    const digest = JSON.parse(line ?? "{}") as { msg?: string; lines?: string[] };
    assert.equal(digest.msg, "alert (not sent: FEISHU_INTERNAL_ENABLED is off)");
    const item = `金属价格有 1 个来源超过一天没抓到，暂用上一期数据\n   nbs：列表页返回 HTTP 503（上次成功 1月9日 03:00）；${WHERE}`;
    assert.ok(digest.lines?.some((text) => text.endsWith(item)));
  } finally {
    await seed();
  }
});

test("metal prices: a source's periods held back come from its latest run that returned periods, waiting ones left out", async () => {
  try {
    await seed(
      { hours: 30, record: { nbs: entry([period("2099年12月中旬", "发布页读不到标题（<h1> 的脚本里没有 title1）")]) } },
      {
        hours: 20,
        record: {
          nbs: entry([period("2099年12月下旬", "nbs.copper 出现 0 次"), period("2100年1月上旬", "等 2099年12月下旬")]),
          worldbank: entry([period("2099年11月", "说明对不上")]),
        },
      },
      { hours: 10, record: { nbs: entry([], "列表页返回 HTTP 503"), worldbank: entry([]) } },
      // Not read: another job, and runs outside the 30 days up to NOW.
      { hours: 5, job: "reports.daily", record: { nbs: entry([period("2099年12月下旬")]) } },
      { hours: 31 * 24, record: { nbs: entry([period("2099年12月上旬")]) } },
      { hours: -1, record: { nbs: entry([period("2100年1月中旬", "发布页读不到标题")]) } },
    );
    const runs = await readMetalPriceRuns(new Date(NOW));
    assert.deepEqual(runs.sources.nbs?.held, ["2099年12月下旬"]);
    assert.deepEqual(runs.sources.worldbank?.held, ["2099年11月"]);
    const hours = (n: number) => new Date(NOW - n * 3600_000);
    assert.deepEqual(
      [runs.latest?.at, runs.lastOkRunAt, runs.sources.nbs?.firstSeenAt, runs.sources.nbs?.lastOkAt, runs.sources.worldbank?.lastOkAt],
      [hours(10), hours(10), hours(30), null, null],
    );
    // TASK-0076's manual runs count for their source (a period stored by force), never for the schedule.
    await seed(
      { hours: 20, record: { nbs: entry([period("2099年12月下旬", "nbs.copper 是上一期的 2.10 倍，超出 0.67–1.5 倍")]) } },
      { hours: 10, job: "metals.prices.manual", record: { nbs: entry([period("2099年12月下旬")]) } },
    );
    const forced = await readMetalPriceRuns(new Date(NOW));
    assert.deepEqual([forced.sources.nbs?.held, forced.sources.nbs?.lastOkAt, forced.latest?.at, forced.lastOkRunAt], [[], hours(10), hours(20), hours(20)]);
  } finally {
    await seed();
  }
});

// ---- Automatic stops (TASK-0063) -------------------------------------------------------------------------------------
// Each test meters its own service (a budgets row and live attempts in database time) and removes it afterwards.
const gateway = runtimeSql;

/** A service of this file's own with these limits and `calls` live attempts `minutesAgo` minutes ago. */
async function meter(service: string, limits: { perMinute: number; perHour: number; perDay: number }, calls: number, minutesAgo = 10) {
  await gateway`
    INSERT INTO budgets (service, per_minute, per_hour, per_day, note) VALUES (${service}, ${limits.perMinute}, ${limits.perHour}, ${limits.perDay}, 'test')
    ON CONFLICT (service) DO UPDATE SET per_minute = EXCLUDED.per_minute, per_hour = EXCLUDED.per_hour, per_day = EXCLUDED.per_day`;
  const [receipt] = await gateway<{ id: number }[]>`
    INSERT INTO receipts (logical_key, service, purpose, status, origin) VALUES (${`test-meter:${randomUUID()}`}, ${service}, 'test', 'received', 'live')
    RETURNING id`;
  for (let attempt = 1; attempt <= calls; attempt++)
    await gateway`
      INSERT INTO receipt_attempts (receipt_id, attempt, service, origin, status, started_at)
      VALUES (${receipt!.id}, ${attempt}, ${service}, 'live', 'received', now() - ${minutesAgo}::int * interval '1 minute')`;
}
async function unmeter(service: string) {
  await gateway`DELETE FROM receipts WHERE service = ${service}`;
  await gateway`DELETE FROM budgets WHERE service = ${service}`;
  await sql`UPDATE settings SET value = value - ${`budget.hour.${service}`}::text - ${`budget.day.${service}`}::text WHERE key = 'alerts.state'`;
}
const stopsOf = async (service: string) => (await collectFindings()).filter((f) => f.key.endsWith(`.${service}`));

test("auto-stops: the hourly and the daily meter each open their own alert, never worded as a used-up quota", async () => {
  const service = `test-meter-${T}`;
  try {
    await meter(service, { perMinute: 1000, perHour: 3, perDay: 1000 }, 3);
    const [hour, ...rest] = await stopsOf(service);
    assert.deepEqual([hour?.key, rest.length], [`budget.hour.${service}`, 0], "the hourly window alone");
    assert.deepEqual(
      [hour!.title, hour!.impact, hour!.heals, hour!.detail],
      [
        `${service} 过去 1 小时的调用次数异常，已自动暂停付费调用（不是总额上限）`,
        "相关功能停了，直到调用次数回落",
        "会，过去 1 小时的调用次数回落到限额以下就自动恢复；降到限额的八成以下时再发“已恢复”",
        "1 小时内 3 次，限额 3（budgets 表 per_hour）",
      ],
    );
    assert.match(
      hour!.action!,
      /先看后台“用量与模型密钥”里的“通知与请求频率”，这项服务近 1 小时、近 24 小时各用了多少次；这不是总额上限.*“通知与请求频率”里调高限额/,
    );
    for (const text of [hour!.title, hour!.impact, hour!.heals, hour!.action, hour!.detail]) assert.ok(!text!.includes("额度"), text);
    await gateway`UPDATE budgets SET per_day = 3 WHERE service = ${service}`;
    const both = await stopsOf(service);
    assert.deepEqual(both.map((f) => f.key).sort(), [`budget.day.${service}`, `budget.hour.${service}`], "both windows, one alert each");
    assert.equal(both.find((f) => f.key.startsWith("budget.day."))!.detail, "24 小时内 3 次，限额 3（budgets 表 per_day）");
    assert.equal(both.find((f) => f.key.startsWith("budget.day."))!.title, `${service} 过去 24 小时的调用次数异常，已自动暂停付费调用（不是总额上限）`);
    await gateway`UPDATE receipt_attempts SET model = 'm' WHERE service = ${service}`;
    assert.match((await stopsOf(service))[0]!.action!, /先看后台“用量与模型密钥”里的“模型与近期用量”，是哪一步调用变多；这不是总额上限/);
  } finally {
    await unmeter(service);
  }
});

test("auto-stops: a service with any limit at 0 or below was stopped by hand and gets no automatic-stop alert", async () => {
  const service = `test-meter-off-${T}`;
  try {
    await meter(service, { perMinute: 0, perHour: 1, perDay: 1 }, 3);
    assert.deepEqual(await stopsOf(service), []);
  } finally {
    await unmeter(service);
  }
});

test("auto-stops: opened lists a key only in the round it opens, and the recovery follows once the calls leave the hour", async () => {
  const service = `test-meter-run-${T}`;
  const mine = (keys: string[]) => keys.filter((k) => k.includes(`.${service}`));
  try {
    await meter(service, { perMinute: 1000, perHour: 2, perDay: 1000 }, 2);
    const t0 = Date.now();
    let r = await checkAlerts(t0);
    assert.deepEqual([mine(r.sent), mine(r.opened)], [[`budget.hour.${service}`], [`budget.hour.${service}`]]);
    r = await checkAlerts(t0 + 10 * 60_000);
    assert.ok(Array.isArray(r.opened));
    assert.deepEqual([mine(r.sent), mine(r.opened)], [[], []], "still open: neither repeated within the day nor opened again");
    await gateway`UPDATE receipt_attempts SET started_at = now() - interval '2 hours' WHERE service = ${service}`;
    r = await checkAlerts(t0 + 20 * 60_000);
    assert.deepEqual([mine(r.sent), mine(r.opened)], [[`budget.hour.${service}:recovered`], []]);
  } finally {
    await unmeter(service);
  }
});

test("auto-stops: an announced stop stays open between 80% and the limit, and recovers only below 80%", async () => {
  const service = `test-meter-margin-${T}`;
  const mine = (keys: string[]) => keys.filter((k) => k.includes(`.${service}`));
  const leaveHour = (n: number) =>
    gateway`UPDATE receipt_attempts SET started_at = now() - interval '2 hours'
            WHERE id IN (SELECT id FROM receipt_attempts WHERE service = ${service} AND started_at > now() - interval '1 hour' ORDER BY id LIMIT ${n})`;
  try {
    await meter(service, { perMinute: 1000, perHour: 5, perDay: 1000 }, 4);
    const t0 = Date.now();
    assert.deepEqual(mine((await checkAlerts(t0)).sent), [], "80% of the limit does not open an alert that was not announced");
    await meter(service, { perMinute: 1000, perHour: 5, perDay: 1000 }, 1);
    assert.deepEqual(mine((await checkAlerts(t0 + 10 * 60_000)).sent), [`budget.hour.${service}`], "the limit opens it");
    await leaveHour(1);
    let r = await checkAlerts(t0 + 20 * 60_000);
    assert.deepEqual([mine(r.sent), mine(r.open)], [[], [`budget.hour.${service}`]], "4 of 5: still open, no recovery");
    await leaveHour(1);
    r = await checkAlerts(t0 + 30 * 60_000);
    assert.deepEqual([mine(r.sent), mine(r.open)], [[`budget.hour.${service}:recovered`], []], "3 of 5: below 80%, recovered");
  } finally {
    await unmeter(service);
  }
});

test("auto-stops: with alerts on but no chat id, the alert is logged as not sent and nothing goes to Feishu", async (t) => {
  const service = `test-meter-nochat-${T}`;
  const env = { on: process.env.FEISHU_INTERNAL_ENABLED, alert: process.env.FEISHU_ALERT_CHAT_ID, internal: process.env.FEISHU_INTERNAL_CHAT_ID };
  const feishu: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).hostname.endsWith("feishu.cn")) {
      feishu.push(url);
      return Response.json({ code: 0, tenant_access_token: "t", expire: 7200, data: { message_id: "m" } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  const log = t.mock.method(console, "log", () => {});
  try {
    process.env.FEISHU_INTERNAL_ENABLED = "true";
    delete process.env.FEISHU_ALERT_CHAT_ID;
    delete process.env.FEISHU_INTERNAL_CHAT_ID;
    await meter(service, { perMinute: 1000, perHour: 1, perDay: 1000 }, 1);
    const r = await checkAlerts(Date.now());
    assert.ok(r.sent.includes(`budget.hour.${service}`), "the alert went through sendAlert");
    const warned = log.mock.calls
      .map((call) => JSON.parse(String(call.arguments[0])) as { level?: string; msg?: string; title?: string })
      .find((line) => line.title?.includes(service));
    assert.deepEqual([warned?.level, warned?.msg], ["warn", "alert (not sent: no FEISHU_ALERT_CHAT_ID or FEISHU_INTERNAL_CHAT_ID)"]);
    assert.deepEqual(feishu, [], "no request to Feishu");
  } finally {
    globalThis.fetch = realFetch;
    for (const [name, value] of [
      ["FEISHU_INTERNAL_ENABLED", env.on],
      ["FEISHU_ALERT_CHAT_ID", env.alert],
      ["FEISHU_INTERNAL_CHAT_ID", env.internal],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await unmeter(service);
  }
});

test("auto-stops: autoStopsBetween counts the days a stop was open, per service and Beijing day, from the runs that record opened", async () => {
  const at = (iso: string) => new Date(iso);
  const runs: { at: Date; open: string[]; opened?: string[]; status?: string; job?: string }[] = [
    { at: at("2099-12-31T15:00:00Z"), open: ["budget.hour.svc-a"], opened: ["budget.hour.svc-a"] }, // before the window
    { at: at("2100-01-02T01:00:00Z"), open: ["budget.hour.svc-x"] }, // a run from before opened was recorded
    { at: at("2100-01-02T02:00:00Z"), open: [], opened: [] }, // nothing open: still the start of coverage
    { at: at("2100-01-02T03:00:00Z"), open: ["budget.hour.svc-a", "content.process"], opened: ["budget.hour.svc-a", "content.process"] },
    { at: at("2100-01-02T05:00:00Z"), open: ["budget.hour.svc-a", "budget.day.svc-a", "budget.hour.svc-b"], opened: ["budget.day.svc-a", "budget.hour.svc-b"] },
    { at: at("2100-01-02T15:30:00Z"), open: ["budget.hour.svc-a"], opened: [] }, // 23:30 in Beijing: same day
    { at: at("2100-01-02T16:30:00Z"), open: ["budget.hour.svc-a"], opened: [] }, // 00:30 the next Beijing day, still open
    { at: at("2100-01-03T02:00:00Z"), open: ["budget.hour.svc-c"], opened: ["budget.hour.svc-c"], status: "failed" },
    { at: at("2100-01-03T02:00:00Z"), open: ["budget.hour.svc-d"], opened: ["budget.hour.svc-d"], job: "ops.digest" },
    { at: at("2100-01-05T00:00:00Z"), open: ["budget.hour.svc-e"], opened: ["budget.hour.svc-e"] }, // the window's end is excluded
  ];
  const ids: number[] = [];
  try {
    for (const run of runs) {
      const detail = run.opened ? { open: run.open, sent: [], opened: run.opened } : { open: run.open, sent: [] };
      const [row] = await sql<{ id: number }[]>`
        INSERT INTO job_runs (job, started_at, finished_at, status, detail)
        VALUES (${run.job ?? "ops.alerts"}, ${run.at}, ${run.at}, ${run.status ?? "ok"}, ${sql.json(detail as never)})
        RETURNING id`;
      ids.push(row!.id);
    }
    const stops = await autoStopsBetween(at("2100-01-01T00:00:00Z"), at("2100-01-05T00:00:00Z"));
    assert.deepEqual(stops, { days: 2, byService: { "svc-a": 2, "svc-b": 1 }, coveredFrom: at("2100-01-02T02:00:00Z") });
    assert.deepEqual(await autoStopsBetween(at("2100-02-01T00:00:00Z"), at("2100-02-08T00:00:00Z")), { days: 0, byService: {}, coveredFrom: null });
  } finally {
    await sql`DELETE FROM job_runs WHERE id IN ${sql(ids)}`;
  }
});

// ---- Scheduled reader products: reports, hot ranking, metal-price periods -----------------------------------------
// 12:00 Beijing on Saturday 2026-10-10: the daily, the previous week and September are all past their grace.
const PRODUCT_AT = Date.parse("2026-10-10T04:00:00Z");

test("due reports follow the publish clock, with two hours of grace and no extra wait after that", () => {
  const keys = (at: string) => dueReports(Date.parse(at)).map((issue) => `${issue.kind}:${issue.key}`);
  assert.deepEqual(keys("2026-10-10T01:59:00Z"), ["weekly:2026-W40", "monthly:2026-09"]);
  assert.deepEqual(keys("2026-10-10T02:00:00Z"), ["daily:2026-10-10", "weekly:2026-W40", "monthly:2026-09"]);
  assert.deepEqual(keys("2026-10-05T03:00:00Z"), ["daily:2026-10-05", "monthly:2026-09"]);
  assert.ok(keys("2026-10-05T04:00:00Z").includes("weekly:2026-W40"));
  assert.deepEqual(
    keys("2026-10-01T04:29:00Z").filter((key) => key.startsWith("monthly")),
    [],
  );
  assert.deepEqual(
    keys("2026-10-01T04:30:00Z").filter((key) => key.startsWith("monthly")),
    ["monthly:2026-09"],
  );
});

const okReport = (kind: string) =>
  kind === "daily"
    ? {
        lead: { leadParagraph: "今天有一条。" },
        sections: [{ label: "矿业", items: [{ itemId: "a1", title: "一条矿业消息", sourceName: "来源", sourceUrl: "https://example.com/a" }] }],
        flashes: [],
      }
    : {
        overview: "这一期有综述。",
        themes: [{ heading: "一周", summary: "有内容", storyRefs: [{ itemId: "a1", title: "一条矿业消息" }] }],
        storyOrder: ["a1"],
      };

async function putReport(kind: string, key: string, content: unknown) {
  const [row] = await sql<{ id: number }[]>`
    INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, origin)
    VALUES (${kind}, ${key}, ${new Date(PRODUCT_AT - 86400_000)}, ${new Date(PRODUCT_AT)}, ${sql.json(content as never)}, ${new Date(PRODUCT_AT)}, 'model')
    RETURNING id`;
  return row!.id;
}

test("a missing, empty or unreadable report is alerted, and a real issue is not", async () => {
  process.env.COLLECT_ENABLED = "true";
  process.env.MODEL_CALLS_ENABLED = "true";
  const due = dueReports(PRODUCT_AT);
  const ids: number[] = [];
  const jobs: number[] = [];
  const finding = async (key: string) => (await collectFindings(PRODUCT_AT)).find((item) => item.key === key);
  try {
    for (const issue of due) ids.push(await putReport(issue.kind, issue.key, okReport(issue.kind)));
    assert.equal(await finding("report.daily"), undefined);
    assert.equal(await finding("report.daily.empty"), undefined);
    assert.equal(await finding("report.weekly"), undefined);
    assert.equal(await finding("report.monthly"), undefined);

    await sql`DELETE FROM reports WHERE id IN ${sql(ids)}`;
    ids.length = 0;
    for (const issue of due) if (issue.kind !== "weekly") ids.push(await putReport(issue.kind, issue.key, okReport(issue.kind)));
    // This is a gap inside the daily archive, not a week before the first daily existed.
    ids.push(await putReport("daily", "2026-09-28", { sections: [], flashes: [] }));
    const [failed] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status, error)
      VALUES ('reports.weekly', ${new Date(PRODUCT_AT - 3600_000)}, ${new Date(PRODUCT_AT - 3600_000)}, 'failed', '模型没有返回周报')
      RETURNING id`;
    jobs.push(failed!.id);
    const missing = await finding("report.weekly");
    assert.equal(missing?.level, "now");
    assert.equal(missing?.title, "这一期周报的出刊任务失败了");
    assert.match(missing?.detail ?? "", /模型没有返回周报/);
    assert.doesNotMatch(missing?.detail ?? "", /没有记录错误/);
    assert.equal(missing?.action, "转给 AI 处理");

    await sql`UPDATE job_runs SET error = NULL WHERE id = ${failed!.id}`;
    const unsaid = await finding("report.weekly");
    assert.equal(unsaid?.level, "now");
    assert.match(unsaid?.detail ?? "", /没有写下错误原因/);
    assert.doesNotMatch(unsaid?.detail ?? "", /没有记录错误/);

    const weekly = due.find((issue) => issue.kind === "weekly")!;
    ids.push(await putReport("weekly", weekly.key, { overview: "", themes: [], storyOrder: [] }));
    const [blankOk] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status)
      VALUES ('reports.weekly', ${new Date(PRODUCT_AT - 60_000)}, ${new Date(PRODUCT_AT - 60_000)}, 'ok')
      RETURNING id`;
    jobs.push(blankOk!.id);
    const empty = await finding("report.weekly.empty");
    assert.equal(empty?.level, "today");
    assert.equal(empty?.title, "这一期周报出了，但里面没有内容");
    assert.match(empty?.detail ?? "", /够格的新精选是 0 条/);
    assert.match(empty?.heals ?? "", /本来可以不留这一期/);
    assert.equal(await finding("report.weekly"), undefined);

    const daily = due.find((issue) => issue.kind === "daily")!;
    await sql`DELETE FROM reports WHERE kind = 'daily' AND key = ${daily.key}`;
    const [quiet] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status)
      VALUES ('reports.daily', ${new Date(PRODUCT_AT - 30 * 60_000)}, ${new Date(PRODUCT_AT - 30 * 60_000)}, 'ok')
      RETURNING id`;
    jobs.push(quiet!.id);
    assert.equal(await finding("report.daily"), undefined, "a succeeded job and an empty window leave no daily issue, and that is not an outage");
    assert.equal(await finding("report.daily.empty"), undefined);
    await sql`DELETE FROM settings WHERE key = 'alerts.state'`;
    const checked = await checkAlerts(PRODUCT_AT);
    const dailyAlerts = [...checked.sent, ...checked.opened, ...checked.open].filter((key) => key === "report.daily" || key === "report.daily:recovered");
    assert.deepEqual(dailyAlerts, []);

    await sql`DELETE FROM job_runs WHERE id = ${quiet!.id}`;
    const notRun = await finding("report.daily");
    assert.equal(notRun?.level, "now");
    assert.equal(notRun?.title, "今天的日报任务没有跑成");
    assert.match(notRun?.detail ?? "", /还没有运行记录/);

    const at = new Date("2026-10-09T12:00:00Z");
    const { articleId } = await upsertMaterial({
      sourceId: SOURCE,
      url: `https://example.com/${T}-qualified`,
      title: "够格的新精选",
      bodyStatus: "none",
      via: "fetch",
    } as never);
    await sql`INSERT INTO publications (article_id, title, summary, source_id, channel, url, discovered_at, timeline_at, sort_at, visible_after, selected, eligible, visibility)
      VALUES (${articleId}, '够格的新精选', '只用于告警测试', ${SOURCE}, 'news', ${`https://example.com/${T}-qualified`}, ${at}, ${at}, ${at}, ${at}, true, true, 'public')`;
    const [wrote] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status)
      VALUES ('reports.catch-up', ${new Date(PRODUCT_AT - 60_000)}, ${new Date(PRODUCT_AT - 60_000)}, 'ok')
      RETURNING id`;
    jobs.push(wrote!.id);
    const pending = await finding("report.daily");
    assert.equal(pending?.title, "今天的日报仍在等待资讯处理");
    assert.match(pending?.impact ?? "", /未确认归组/);
    await confirmGroupingFixture(articleId);
    const dropped = await finding("report.daily");
    assert.equal(dropped?.level, "now");
    assert.equal(dropped?.title, "今天的日报该有内容，但没有这一期");
    assert.match(dropped?.detail ?? "", /够格的新精选是 1 条/);
    await sql`DELETE FROM publications WHERE article_id = ${articleId}`;
    await sql`DELETE FROM articles WHERE id = ${articleId}`;

    ids.push(await putReport("daily", daily.key, okReport("daily")));
    await sql`UPDATE reports SET content = ${sql.json({ sections: "坏了" } as never)} WHERE kind = 'daily' AND key = ${daily.key}`;
    const broken = await finding("report.daily.broken");
    assert.equal(broken?.level, "now");
    assert.match(broken?.detail ?? "", /not a function|无法|坏/);
    assert.doesNotMatch(broken?.detail ?? "", /没有记录错误/);
    assert.match(broken?.heals ?? "", /不会自己修好/);
  } finally {
    await sql`DELETE FROM publications WHERE url = ${`https://example.com/${T}-qualified`}`;
    await sql`DELETE FROM articles WHERE url = ${`https://example.com/${T}-qualified`}`;
    if (ids.length) await sql`DELETE FROM reports WHERE id IN ${sql(ids)}`;
    if (jobs.length) await sql`DELETE FROM job_runs WHERE id IN ${sql(jobs)}`;
    process.env.COLLECT_ENABLED = "true";
    process.env.MODEL_CALLS_ENABLED = "true";
  }
});

test("hot ranking alerts when the calculation fails or the page cannot be read, and a fresh empty list does not", async () => {
  const ids: number[] = [];
  const jobs: number[] = [];
  const hot = async () => (await collectFindings(PRODUCT_AT)).filter((item) => item.key.startsWith("hot."));
  try {
    const [fresh] = await sql<{ id: number }[]>`
      INSERT INTO hot_rankings (computed_at, rule_version, entries, published)
      VALUES (${new Date(PRODUCT_AT - 60_000)}, 'heat-v1-48h-halflife24h', ${sql.json([])}, true)
      RETURNING id`;
    ids.push(fresh!.id);
    const [ok] = await sql<{ id: number }[]>`
      INSERT INTO job_runs (job, started_at, finished_at, status) VALUES ('hot.rank', ${new Date(PRODUCT_AT - 60_000)}, ${new Date(PRODUCT_AT - 60_000)}, 'ok') RETURNING id`;
    jobs.push(ok!.id);
    assert.deepEqual(await hot(), []);

    await sql`UPDATE job_runs SET status = 'failed', error = '热度算不出来', started_at = ${new Date(PRODUCT_AT - 3 * 3600_000)} WHERE id = ${ok!.id}`;
    await sql`UPDATE hot_rankings SET computed_at = ${new Date(PRODUCT_AT - 3 * 3600_000)} WHERE id = ${fresh!.id}`;
    const late = await hot();
    assert.equal(late.length, 1);
    assert.equal(late[0]?.key, "hot.rank");
    assert.equal(late[0]?.title, "热点榜超过 20 分钟没有更新");
    assert.match(late[0]?.detail ?? "", /热度算不出来/);
    assert.doesNotMatch(late[0]?.detail ?? "", /没有记录错误/);

    await sql`UPDATE hot_rankings SET computed_at = ${new Date(PRODUCT_AT - 60_000)}, entries = ${sql.json({ bad: true } as never)} WHERE id = ${fresh!.id}`;
    await sql`UPDATE job_runs SET status = 'ok', error = NULL, started_at = ${new Date(PRODUCT_AT - 60_000)} WHERE id = ${ok!.id}`;
    const page = await hot();
    assert.equal(page[0]?.key, "hot.page");
    assert.match(page[0]?.impact ?? "", /不是“暂时没有热点”/);
    assert.match(page[0]?.detail ?? "", /not a function|无法/);
  } finally {
    if (ids.length) await sql`DELETE FROM hot_rankings WHERE id IN ${sql(ids)}`;
    if (jobs.length) await sql`DELETE FROM job_runs WHERE id IN ${sql(jobs)}`;
  }
});

test("metal prices alert when a period is past its own window, a quote is missing, or the table cannot be read", async () => {
  process.env.COLLECT_ENABLED = "true";
  const price = (change: Record<string, string | null> = {}) => ({
    series_key: "nbs.copper",
    source: "nbs",
    name_zh: "电解铜",
    grade: "1#",
    benchmark: "全国流通领域市场价格",
    delivery_basis: null,
    currency: "CNY",
    unit: "元/吨",
    source_unit: "吨",
    period_type: "ten_day",
    period_start: "2026-09-01",
    period_end: "2026-09-10",
    period_label: "2026年9月上旬",
    value: "100000",
    release_label: "alert-test-release",
    release_url: "https://www.stats.gov.cn/sj/zxfb/202609/t20260923_1965403.html",
    released_on: "2026-09-14",
    first_fetched_at: "2026-09-14T01:45:00Z",
    fetched_at: "2026-09-14T01:45:00Z",
    ...change,
  });
  const metals = async () => (await collectFindings(PRODUCT_AT)).filter((item) => item.key.startsWith("metals."));
  try {
    assert.deepEqual(
      (await metals()).map((item) => item.key),
      [],
      "no stored prices and no grab runs is not yet a missed update",
    );
    await sql`INSERT INTO publication.metal_prices ${sql(price())}`;
    const stale = await metals();
    assert.equal(stale.find((item) => item.key === "metals.period")?.title, "国家统计局的价格过了该更新的期限");
    assert.match(stale.find((item) => item.key === "metals.period")?.detail ?? "", /没有把期限改长/);
    assert.equal(stale.find((item) => item.key === "metals.gap")?.title, "金属价格有报价是暂缺");
    assert.equal(
      stale.find((item) => item.key === "metals.fetch"),
      undefined,
    );
    const [checked] = await sql`INSERT INTO job_runs(job,status,started_at,finished_at,detail)
      VALUES('metals.prices','ok',${new Date(PRODUCT_AT - 5 * 60_000)},${new Date(PRODUCT_AT - 5 * 60_000)},
        ${sql.json({ nbs: entry([{ ...period("2026年9月上旬"), inserted: 0, touched: 1 }]) })}) RETURNING id`;
    try {
      assert.equal(
        (await metals()).find((item) => item.key === "metals.period"),
        undefined,
        "a successful check of the same period is waiting, not a collection outage",
      );
      await sql`UPDATE job_runs SET detail=${sql.json({ nbs: entry([], "列表页返回 HTTP 503") })} WHERE id=${checked!.id}`;
      assert.ok(
        (await metals()).some((item) => item.key === "metals.period"),
        "an actual failed check must not be suppressed",
      );
    } finally {
      await sql`DELETE FROM job_runs WHERE id=${checked!.id}`;
    }

    await sql`DELETE FROM publication.metal_prices WHERE release_label = 'alert-test-release'`;
    await sql`INSERT INTO publication.metal_prices ${sql(price({ period_start: "2026-09-21", period_end: "2026-09-30", period_label: "2026年9月下旬" }))}`;
    const fresh = await metals();
    assert.equal(
      fresh.find((item) => item.key === "metals.period"),
      undefined,
    );
    assert.equal(
      fresh.find((item) => item.key === "metals.change"),
      undefined,
      "one stored ten-day period, still inside its window, is waiting for the next official release",
    );
    assert.ok(fresh.some((item) => item.key === "metals.gap"));

    await sql`DELETE FROM publication.metal_prices WHERE release_label = 'alert-test-release'`;
    await sql`INSERT INTO publication.metal_prices ${sql(price({ unit: "千克" }))}`;
    const broken = await metals();
    assert.equal(broken.find((item) => item.key === "metals.table")?.title, "金属价格表读不出来");
    assert.match(broken.find((item) => item.key === "metals.table")?.detail ?? "", /nbs\.copper/);
    assert.equal(
      broken.find((item) => item.key === "metals.period"),
      undefined,
    );
    assert.match(broken.find((item) => item.key === "metals.table")?.heals ?? "", /不会拿别的数字填上/);
  } finally {
    await sql`DELETE FROM publication.metal_prices WHERE release_label = 'alert-test-release'`;
  }
});

test("unchanged price incidents stay silent across hours and digests, and changed errors and recovery are announced once", async (t) => {
  process.env.COLLECT_ENABLED = "true";
  mockFeishuAlerts(t);
  const log = t.mock.method(console, "log", () => {});
  const savedState = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  try {
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    await seed({ hours: 30, record: { nbs: entry([], "列表页返回 HTTP 503") } }, { hours: 10, record: { nbs: entry([], "列表页返回 HTTP 503") } });
    assert.ok((await checkAlerts(NOW)).sent.includes("metals.table"));
    assert.ok(!(await checkAlerts(NOW + 61 * 60_000)).sent.includes("metals.table"), "same reader impact must not repeat hourly");
    await sendDigest(NOW);
    await checkAlerts(NOW + 2 * 3600_000);
    await seed({ hours: 30, record: { nbs: entry([], "列表页返回 HTTP 503") } }, { hours: -23, record: { nbs: entry([], "列表页返回 HTTP 503") } });
    log.mock.resetCalls();
    await sendDigest(NOW + 86400_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("金属价格")), "same fetch error must not repeat in the daily digest");
    await seed({ hours: 30, record: { nbs: entry([], "列表页返回 HTTP 429") } }, { hours: -23, record: { nbs: entry([], "列表页返回 HTTP 429") } });
    await sendDigest(NOW + 86400_000);
    assert.ok(
      log.mock.calls.some((call) => String(call.arguments[0]).includes("HTTP 429")),
      "changed cause must be reported",
    );
    await seed({ hours: -24, record: { nbs: entry([]) } });
    log.mock.resetCalls();
    await sendDigest(NOW + 86400_000 + 60_000);
    assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复")));
    log.mock.resetCalls();
    await sendDigest(NOW + 86400_000 + 120_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复")));
  } finally {
    await seed();
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    if (savedState[0]) await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json(savedState[0].value)})`;
  }
});

test("a source failure counter does not reopen its digest, but a changed cause and a real recovery do", async (t) => {
  process.env.COLLECT_ENABLED = "true";
  mockFeishuAlerts(t);
  const log = t.mock.method(console, "log", () => {});
  const [source] = await sql`SELECT health,fail_count,last_error FROM sources WHERE id=${SOURCE}`;
  const [state] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  const now = Date.now();
  try {
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    await sql`UPDATE sources SET health='failing',fail_count=5,last_error='HTTP 503' WHERE id=${SOURCE}`;
    await sendDigest(now);
    assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).includes(`${SOURCE}：连续失败 5 次，HTTP 503`)));
    log.mock.resetCalls();
    await sql`UPDATE sources SET fail_count=6 WHERE id=${SOURCE}`;
    await sendDigest(now + 60_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes(`${SOURCE}：连续失败`)));
    await sql`UPDATE sources SET last_error='HTTP 429' WHERE id=${SOURCE}`;
    await sendDigest(now + 120_000);
    assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).includes(`${SOURCE}：连续失败 6 次，HTTP 429`)));
    log.mock.resetCalls();
    process.env.COLLECT_ENABLED = "false";
    await sendDigest(now + 180_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复")));
    process.env.COLLECT_ENABLED = "true";
    await sql`UPDATE sources SET enabled=false,health='paused' WHERE id=${SOURCE}`;
    await sendDigest(now + 200_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复")), "an individually paused source is not recovered");
    await sql`UPDATE sources SET enabled=true,health='unknown' WHERE id=${SOURCE}`;
    await sendDigest(now + 210_000);
    assert.ok(!log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复")), "resuming without a successful check is not recovered");
    await sql`INSERT INTO fetch_runs(source_id,status,started_at,finished_at,found_count,new_count)
      VALUES(${SOURCE},'ok',${new Date(now + 220_000)},${new Date(now + 230_000)},0,0)`;
    await sql`UPDATE sources SET health='ok',fail_count=0,last_error=NULL WHERE id=${SOURCE}`;
    await sendDigest(now + 240_000);
    assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).includes("已恢复：编辑内容信源「Test alerts」连续抓取失败")));
  } finally {
    await sql`UPDATE sources SET health=${source!.health},fail_count=${source!.fail_count},last_error=${source!.last_error} WHERE id=${SOURCE}`;
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    if (state) await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json(state.value)})`;
    process.env.COLLECT_ENABLED = "true";
  }
});

test("missing body reader configuration is announced once without calls or false service recovery", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const keys = ["COLLECT_ENABLED", "COLLECT_NEWS_ENABLED", "FEISHU_INTERNAL_ENABLED", "JINA_BODY_FALLBACK", "JINA_API_KEY"];
  const env = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const modules = serverModules();
  const [state] = await sql`SELECT value FROM settings WHERE key='alerts.state'`;
  const [control] = await sql`SELECT paused,reason,actor,expires_at FROM ops.lane_controls WHERE lane='news' AND switch='collection' AND holder='owner'`;
  const key = "provider.config.jina",
    now = Date.now(),
    mine = (values: string[]) => values.filter((value) => value.startsWith(key));
  try {
    process.env.COLLECT_ENABLED = "true";
    process.env.COLLECT_NEWS_ENABLED = "true";
    process.env.FEISHU_INTERNAL_ENABLED = "false";
    process.env.JINA_BODY_FALLBACK = "true";
    process.env.JINA_API_KEY = "";
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    const before = await sql`SELECT count(*)::int AS n FROM receipt_attempts`;
    const material = await sql`SELECT id,processing_state FROM articles WHERE source_id=${SOURCE} ORDER BY id`;
    const finding = (await collectFindings(now)).find((f) => f.key === key);
    assert.ok(finding);
    assert.match(finding.impact ?? "", /配置/);
    assert.deepEqual(mine((await checkAlerts(now)).sent), [key]);
    assert.deepEqual(mine((await checkAlerts(now + 26 * 3600_000)).sent), [], "same configuration issue must not repeat daily");
    process.env.COLLECT_NEWS_ENABLED = "false";
    assert.deepEqual(mine((await checkAlerts(now + 27 * 3600_000)).sent), [], "disabled collection is not recovery");
    process.env.COLLECT_NEWS_ENABLED = "true";
    await sql`UPDATE ops.lane_controls SET paused=true,reason='synthetic pause',actor='test',expires_at=now()+interval '2 days'
      WHERE lane='news' AND switch='collection' AND holder='owner'`;
    const paused = await checkAlerts(now + 27 * 3600_000);
    assert.deepEqual(mine(paused.sent), [], "manual pause supplies no recovery evidence");
    assert.deepEqual(mine(paused.open), [key]);
    await sql`UPDATE ops.lane_controls SET paused=${control!.paused},reason=${control!.reason},actor=${control!.actor},expires_at=${control!.expires_at}
      WHERE lane='news' AND switch='collection' AND holder='owner'`;
    process.env.JINA_API_KEY = "   ";
    assert.ok(
      (await collectFindings(now)).some((f) => f.key === key),
      "blank is missing",
    );
    installModules([
      ...modules,
      {
        name: `unrelated-reader-check-${T}`,
        alerts: async () => {
          throw new Error("unrelated synthetic failure");
        },
      },
    ]);
    process.env.JINA_API_KEY = "private-synthetic-value-must-not-leave-config";
    log.mock.resetCalls();
    assert.deepEqual(mine((await checkAlerts(now + 28 * 3600_000)).sent), [`${key}:recovered`]);
    const messages = log.mock.calls.map((c) => String(c.arguments[0])).join("\n");
    assert.match(messages, /正文读取配置已补齐/);
    assert.match(messages, /尚未请求读取服务/);
    assert.ok(!messages.includes(process.env.JINA_API_KEY));
    process.env.JINA_API_KEY = "";
    await checkAlerts(now + 29 * 3600_000);
    process.env.JINA_BODY_FALLBACK = "false";
    const disabled = await checkAlerts(now + 30 * 3600_000);
    assert.deepEqual(mine(disabled.sent), [], "explicitly disabling the fallback does not claim recovery");
    assert.deepEqual(mine(disabled.open), []);
    assert.deepEqual(await sql`SELECT count(*)::int AS n FROM receipt_attempts`, before);
    assert.deepEqual(await sql`SELECT id,processing_state FROM articles WHERE source_id=${SOURCE} ORDER BY id`, material);
  } finally {
    installModules(modules);
    await sql`UPDATE ops.lane_controls SET paused=${control!.paused},reason=${control!.reason},actor=${control!.actor},expires_at=${control!.expires_at}
      WHERE lane='news' AND switch='collection' AND holder='owner'`;
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await sql`DELETE FROM settings WHERE key='alerts.state'`;
    if (state) await sql`INSERT INTO settings(key,value) VALUES('alerts.state',${sql.json(state.value)})`;
  }
});
