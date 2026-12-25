import { syntheticPermit } from "./model-source-fixture.ts";
import { boundEvaluationFixture } from "./bound-eval-fixture.ts";
import { readCurrentBody } from "@amp/backend/content/bodies";
import { prepareNewsPermit } from "../packages/backend/src/providers/news-permit.ts";
import { DROP_RESPONSE, stub } from "./setup.ts";
import { z } from "zod";
import { chatJson, type ChatJsonOptions } from "../packages/backend/src/providers/llm.ts";
import { environmentModelMetadata } from "../packages/backend/src/providers/model-presets.ts";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { beijingDate, beijingMidnight } from "@amp/contracts/time";
import defaults from "../industry/usage-controls.json" with { type: "json" };
import { sql, closeDb } from "@amp/backend/db";
import { sha256 } from "@amp/backend/lib/ids";
import { sessionPrincipal, SESSION_COOKIE } from "@amp/backend/admin/auth";
import type { AdminPrincipal } from "@amp/backend/identity/access";
import { paidRequest, logicalKeyFor, ReceiptUnknownError } from "@amp/backend/providers/receipts";
import { changeUsageProtection, changeUsagePrice, recoverUsageBreaker, usageProtectionOverview } from "../packages/backend/src/admin/usage-protection.ts";
import {
  evaluateUsageProtection,
  installInitialUsageControl,
  readUsageProtection,
  settleUsageAttempt,
  usageConfiguration,
} from "../packages/backend/src/providers/usage-protection.ts";
import { priceQuote, type Price } from "../packages/backend/src/providers/usage-pricing.ts";
import { reconcileMonthlyUsage, usageMonthly } from "../packages/backend/src/operations/usage-monthly.ts";
import { deliverUsageProtectionEvents } from "../packages/backend/src/operations/usage-protection.ts";
import {
  createModelConnection,
  requestModelConnectionProbe,
  listModelConnections,
  readModelConnectionProbe,
} from "../packages/backend/src/admin/model-registry.ts";
import { runModelConnectionProbe, sweepModelConnectionProbes, registerModelConnectionProbeJobs } from "../packages/backend/src/providers/model-probe.ts";
import { changeOwnerLaneControls, listLaneControls } from "../packages/backend/src/operations/lane-controls.ts";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { config } from "@amp/backend/config";

let owner: AdminPrincipal,
  manager: AdminPrincipal,
  calls = 0,
  index = 0;
const date = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
before(async () => {
  for (const [name, role] of [
    ["owner", "owner"],
    ["manager", "admin"],
  ] as const) {
    const [user] = await sql`INSERT INTO admin_users(email,display_name) VALUES(${`usage-${name}@synthetic.invalid`},${name}) RETURNING id`;
    await sql`INSERT INTO identity.account_access(user_id,role,models_manage,must_change_password) VALUES(${user!.id},${role},true,false)`;
    await sql`INSERT INTO admin_sessions(id_hash,user_id,csrf_token,expires_at) VALUES(${sha256(`synthetic-usage-${name}`)},${user!.id},'synthetic-csrf',now()+interval '1 hour')`;
    const principal = (await sessionPrincipal(`${SESSION_COOKIE}=synthetic-usage-${name}`))!;
    if (role === "owner") owner = principal;
    else manager = principal;
  }
});
beforeEach(async () => {
  await stopBoss();
  await sql`TRUNCATE receipts CASCADE`;
  await sql`TRUNCATE ai.usage_control_versions,ai.usage_prices,ai.usage_breakers,ai.usage_protection_events,ai.usage_notice_progress,ai.usage_sums`;
  calls = 0;
  index++;
});
after(async () => {
  await stopBoss();
  await closeDb();
});
async function install() {
  return changeUsageProtection({ expected_version: 0, config: defaults, reason: "synthetic initial config", high_risk_confirmed: true }, owner);
}
async function price(amount = "0", service = "usage-fixture", model = "", hash: string | null = null) {
  const current = (await readUsageProtection()).prices.find(
    (p) => p.price.service === service && p.price.model === model && p.price.configuration_hash === hash,
  );
  return changeUsagePrice(
    {
      expected_version: current?.version ?? 0,
      reason: "synthetic price only",
      high_risk_confirmed: true,
      price: {
        service,
        model,
        configuration_hash: hash,
        currency: "CNY",
        input_per_million_micros: model ? "2000000" : null,
        output_per_million_micros: model ? "4000000" : null,
        per_request_micros: model ? null : amount,
        max_request_micros: null,
        image_input_token_bound: null,
        protocol_input_token_allowance: 32,
        basis_url: "https://price.synthetic.invalid",
        observed_on: date(-1),
        valid_until: date(10),
      },
    },
    owner,
  );
}
const request = (key: string, opts: { lane?: "news" | "policy"; capability?: string; source?: string; object?: string; tag?: string } = {}) => ({
  service: "usage-fixture",
  purpose: opts.capability ?? "fixture_capability",
  subject: `fixture:${key}`,
  identity: { key, index },
  attemptTag: opts.tag,
  lane: opts.lane ?? ("news" as "news" | "policy"),
  usageContext: {
    lane: opts.lane ?? ("news" as "news" | "policy"),
    capability: opts.capability ?? "fixture_capability",
    sourceIds: opts.source ? [opts.source] : [],
    object: opts.object ? { kind: (opts.lane === "policy" ? "policy" : "article") as "article" | "policy", id: opts.object } : null,
  },
});
const send = async () => {
  calls++;
  return { response: { ok: true } };
};
async function charge(key: string, amount: string, opts: Parameters<typeof request>[1] = {}) {
  await price(amount);
  const receipt = await paidRequest(request(key, opts), send);
  // The scheduled run is what adds up the day and the month.
  await evaluateUsageProtection();
  return receipt;
}

test("an empty protection table receives the controlled initial version once and does not overwrite a later change", async () => {
  assert.equal(await installInitialUsageControl(), "installed");
  const first = await usageConfiguration();
  assert.equal(first?.version, 1);
  assert.deepEqual(first?.config, defaults);
  assert.equal(first?.actor, "system:usage");
  assert.equal(await installInitialUsageControl(), "present");
  assert.equal((await usageConfiguration())?.version, 1);
  await changeUsageProtection(
    {
      expected_version: 1,
      config: { ...defaults, usage_report: { push_time: "10:15" } },
      reason: "synthetic later change stays",
      high_risk_confirmed: true,
    },
    owner,
  );
  assert.equal(await installInitialUsageControl(), "present");
  assert.equal((await usageConfiguration())?.config.usage_report.push_time, "10:15");
});
test("missing cost configuration remains visible without stopping requests; only Owner can configure", async () => {
  await paidRequest(request("missing"), send);
  assert.equal(calls, 1);
  const [unpriced] = await sql`SELECT state,settled_micros,quote FROM ai.usage_attempts`;
  assert.equal(unpriced.state, "unknown");
  assert.equal(unpriced.settled_micros, null);
  assert.equal(unpriced.quote.price, null);
  await assert.rejects(changeUsageProtection({ expected_version: 0, config: defaults, reason: "not Owner", high_risk_confirmed: true }, manager));
  await install();
  assert.equal((await usageProtectionOverview(manager)).can_manage, false);
  assert.equal((await usageProtectionOverview(owner)).can_manage, true);
  await price();
  const original = await paidRequest(request("cached"), send);
  await sql`DELETE FROM ai.usage_control_versions`;
  assert.equal((await paidRequest(request("cached"), send)).receiptId, original.receiptId);
  assert.equal(calls, 2);
  await paidRequest(request("uncached"), send);
  assert.equal(calls, 3);
});
test("price evidence, CNY, <=45-day validity, visual upper bound and exact micro arithmetic are enforced", async () => {
  await install();
  await paidRequest(request("no-price"), send);
  const p = await price("1");
  await assert.rejects(
    changeUsagePrice({ expected_version: p.version, price: { ...p.price, currency: "USD" }, reason: "invalid", high_risk_confirmed: true }, owner),
  );
  await assert.rejects(
    changeUsagePrice({ expected_version: p.version, price: { ...p.price, valid_until: date(60) }, reason: "invalid", high_risk_confirmed: true }, owner),
  );
  const received = await paidRequest(request("expiry-cache"), send);
  await changeUsagePrice(
    {
      expected_version: p.version,
      price: { ...p.price, observed_on: date(-10), valid_until: date(-1) },
      reason: "synthetic expired evidence",
      high_risk_confirmed: true,
    },
    owner,
  );
  assert.equal((await paidRequest(request("expiry-cache"), send)).receiptId, received.receiptId);
  await paidRequest(request("expired-new"), send);
  await price("0", "usage-fixture", "vision");
  assert.match(
    (await priceQuote(sql, { service: "usage-fixture", model: "vision", bounds: { input_tokens: 20, output_tokens: 20, images: 1 } })).missing!,
    /图像/,
  );
  const quote = (await priceQuote(sql, { service: "usage-fixture", model: "vision", bounds: { input_tokens: 1, output_tokens: 1 } })).quote!;
  let sum = 0n;
  for (let i = 0; i < 100000; i++) sum += BigInt(quote.reserved_micros);
  assert.equal(sum, BigInt(quote.reserved_micros) * 100000n);
});
test("repetition is observable but service request limits govern admission", async () => {
  await install();
  await price();
  const first = await paidRequest(request("same", { source: "source-a", tag: "0" }), send);
  await paidRequest(request("same", { source: "source-a", tag: "1" }), send);
  await paidRequest(request("same", { source: "source-a", tag: "2" }), send);
  assert.equal((await readUsageProtection()).breakers.find((b) => b.trigger === "repeated_input")!.state, "warning");
  const messages: string[] = [];
  await deliverUsageProtectionEvents(new Date(), async (title, lines) => {
    if (title === "费用异常预警") messages.push(lines.join("\n"));
    return "sent";
  });
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /同一输入共请求3次（首次1次、重复2次）；重复提醒标准2次/);
  assert.match(messages[0]!, /费用与重复次数仅作提醒，不会因此自动暂停处理/);
  assert.doesNotMatch(messages[0]!, /熔断|达到阈值将暂停/);
  await paidRequest(request("same", { source: "source-a", tag: "3" }), send);
  assert.equal((await readUsageProtection()).breakers.filter((b) => b.state === "open").length, 0);
  await paidRequest(request("different", { source: "source-a" }), send);
  await paidRequest(request("different-source", { source: "source-b" }), send);
  await paidRequest(request("policy-free", { lane: "policy", source: "source-a" }), send);
  assert.equal((await paidRequest(request("same", { source: "source-a", tag: "0" }), send)).receiptId, first.receiptId);
  assert.equal(calls, 7);
});
test("object costs remain visible above the threshold without stopping payment", async () => {
  await install();
  await charge("object-1", "2500000", { object: "article-a" });
  await charge("object-2", "2500000", { object: "article-a" });
  let rows = (await readUsageProtection()).breakers;
  assert.equal(rows.find((b) => b.trigger === "object_cost")!.state, "warning");
  await charge("object-3", "1", { object: "article-a" });
  rows = (await readUsageProtection()).breakers;
  assert.equal(rows.find((b) => b.trigger === "object_cost")!.state, "warning");
  const messages: string[] = [];
  await deliverUsageProtectionEvents(new Date(), async (title, lines) => {
    if (title === "费用异常预警") messages.push(lines.join("\n"));
    return "sent";
  });
  const message = messages.find((text) => text.includes("单对象累计费用"))!;
  assert.match(message, /提醒标准3\.5元/);
  assert.match(message, /不会因此自动暂停处理/);
  assert.doesNotMatch(message, /熔断|达到阈值将暂停/);
  await paidRequest(request("object-4", { object: "article-a" }), send);
  await paidRequest(request("other-object", { object: "article-b" }), send);
});
test("daily cost increases notify without pausing either business lane", async () => {
  await install();
  await charge("a", "140000000", { capability: "cap-a" });
  assert.equal((await readUsageProtection()).breakers.find((b) => b.trigger === "daily_total")!.state, "warning");
  await charge("b", "60000000", { capability: "cap-b" });
  assert.equal((await readUsageProtection()).breakers.filter((b) => b.state === "open").length, 0);
  await charge("c", "1000000", { capability: "cap-c", lane: "policy" });
  const open = (await readUsageProtection()).breakers.filter((b) => b.state === "open");
  assert.deepEqual(open, []);
  await paidRequest(request("a-again", { capability: "cap-a" }), send);
  await paidRequest(request("policy-still-open", { capability: "cap-c", lane: "policy" }), send);
});
test("a call made just before midnight still counts for its own day in the first run after it, not hours later", async () => {
  await install();
  await price("200000000");
  await paidRequest(request("late"), send);
  const day = beijingDate(new Date()),
    midnight = beijingMidnight(day).getTime() + 86400000;
  const days = async () => (await sql`SELECT window_key FROM ai.usage_breakers WHERE trigger='daily_total'`).map((row) => row.window_key);
  await evaluateUsageProtection(new Date(midnight + 2 * 3600000));
  assert.deepEqual(await days(), []);
  await evaluateUsageProtection(new Date(midnight + 5 * 60000));
  assert.deepEqual(await days(), [day]);
});
test("unknown keeps its reservation; known unbilled release adjusts only its amount, and monthly notices never impose a cap", async () => {
  await install();
  await price("150000000");
  await assert.rejects(
    paidRequest(request("unknown"), async () => {
      calls++;
      throw new Error("synthetic timeout");
    }),
  );
  const [unknown] = await sql<{ attempt_id: string }[]>`SELECT attempt_id::text FROM ai.usage_attempts WHERE state='unknown'`;
  await evaluateUsageProtection();
  let notice = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notice.length, 1);
  assert.equal(notice[0]!.payload.crossed_through_micros, "100000000");
  await sql.begin(async (db) => {
    await db`UPDATE receipt_attempts SET status='failed' WHERE id=${unknown!.attempt_id}`;
    await settleUsageAttempt(db, unknown!.attempt_id, "failed");
  });
  await evaluateUsageProtection();
  assert.equal((await readUsageProtection()).events.filter((e) => e.kind === "usage_notice").length, 1);
  const changed = structuredClone(defaults);
  changed.breaker.daily_no_history_micros = "10000000000";
  await changeUsageProtection({ expected_version: 1, config: changed, reason: "synthetic testing independent notice", high_risk_confirmed: true }, owner);
  await charge("cross-many", "350000000");
  notice = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notice.length, 2);
  assert.equal(notice[0]!.payload.crossed_through_micros, "300000000");
  await evaluateUsageProtection();
  assert.equal((await readUsageProtection()).events.filter((e) => e.kind === "usage_notice").length, 2);
  await charge("new-work-after-notice", "1");
});
test("the monthly reminder line is announced once when crossed and stops nothing; a stored config without it uses the repo default (TASK-0605)", async () => {
  // The line the Owner set on 2026-12-22 (TASK-1080); the charges below are laid around it.
  assert.equal(defaults.usage_notice.reminder_micros, "1000000000");
  // A configuration stored before TASK-0605 has no reminder line; the repository default applies.
  const { reminder_micros: _line, ...notice } = defaults.usage_notice;
  const stored = { ...structuredClone(defaults), usage_notice: notice };
  stored.breaker.daily_no_history_micros = "10000000000";
  stored.breaker.news_object_micros = "10000000000";
  await changeUsageProtection({ expected_version: 0, config: stored, reason: "synthetic pre-0605 config", high_risk_confirmed: true }, owner);
  await charge("reminder-a", "950000000");
  let notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.payload.reminder_micros, undefined, "¥950 is below the line");
  await charge("reminder-b", "100000000");
  notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 2);
  assert.equal(notices[0]!.payload.reminder_micros, "1000000000");
  assert.equal(notices[0]!.payload.crossed_through_micros, "1000000000");
  const messages: Array<{ title: string; lines: string[] }> = [];
  await deliverUsageProtectionEvents(new Date(), async (title, lines) => {
    messages.push({ title, lines });
    return "sent";
  });
  const line = messages.find((m) => m.title === "用量提示：本月已超过提醒线");
  assert.ok(line, "the crossing notice says so in its title");
  assert.ok(line.lines.some((l) => l.includes("每月1000.0元提醒线") && l.includes("不会自动停止")));
  // Spending goes on; the next ¥100 step is an ordinary notice without the line.
  const before = calls;
  await charge("reminder-c", "100000000");
  assert.equal(calls, before + 1, "the request after the line still runs");
  notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 3);
  assert.equal(notices[0]!.payload.reminder_micros, undefined);
});
test("an explicitly disabled monthly reminder stays off while ordinary step notices and requests continue (TASK-0605)", async () => {
  const disabled = { ...structuredClone(defaults), usage_notice: { ...defaults.usage_notice, reminder_micros: "0" } };
  const saved = await changeUsageProtection({ expected_version: 0, config: disabled, reason: "synthetic cleared reminder", high_risk_confirmed: true }, owner);
  assert.equal(saved.config.usage_notice.reminder_micros, "0");
  assert.equal((await usageConfiguration())?.config.usage_notice.reminder_micros, "0", "off survives a configuration read");
  await assert.rejects(
    changeUsageProtection(
      {
        expected_version: 1,
        config: { ...disabled, usage_notice: { ...disabled.usage_notice, step_micros: "0" } },
        reason: "invalid zero step",
        high_risk_confirmed: true,
      },
      owner,
    ),
    "only the optional reminder can be disabled; the notice step stays positive",
  );
  await charge("disabled-reminder-a", "950000000");
  await charge("disabled-reminder-b", "100000000");
  assert.equal(calls, 2, "crossing the default reminder does not stop requests");
  const notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 2, "ordinary ¥100-step notices continue");
  assert.deepEqual(notices.map((e) => e.payload.crossed_through_micros).sort(), ["1000000000", "900000000"]);
  assert.ok(
    notices.every((e) => e.payload.reminder_micros === undefined),
    "explicit off never falls back to the default line",
  );
});
test("a reminder between notice steps fires at its own line and does not move later step notices (TASK-0605)", async () => {
  const betweenSteps = { ...structuredClone(defaults), usage_notice: { ...defaults.usage_notice, reminder_micros: "350000000" } };
  await changeUsageProtection({ expected_version: 0, config: betweenSteps, reason: "synthetic non-step reminder", high_risk_confirmed: true }, owner);
  await charge("between-steps-a", "349000000");
  let notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.payload.reminder_micros, undefined);
  await charge("between-steps-b", "1000000");
  notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 2);
  assert.equal(notices[0]!.payload.reminder_micros, "350000000");
  assert.equal(notices[0]!.payload.crossed_through_micros, "350000000");
  await charge("between-steps-c", "50000000");
  notices = (await readUsageProtection()).events.filter((e) => e.kind === "usage_notice");
  assert.equal(notices.length, 3);
  assert.equal(notices[0]!.payload.crossed_through_micros, "400000000");
  assert.equal(notices[0]!.payload.reminder_micros, undefined, "the monthly reminder is not repeated at the next step");
});
test("Owner recovery has version CAS and never releases a system/deployment/Owner pause", async () => {
  await install();
  await charge("obj", "6000000", { object: "a" });
  await sql`UPDATE ai.usage_breakers SET state='open',opened_at=now() WHERE trigger='object_cost'`;
  const open = (await readUsageProtection()).breakers.find((b) => b.state === "open")!;
  const controls = await listLaneControls(),
    revision = controls.owner_revisions.find((r) => r.lane === "news" && r.switch === "processing")!.revision;
  await changeOwnerLaneControls(
    {
      lane: "news",
      mode: "processing",
      action: "pause",
      expected_revisions: { processing: revision },
      reason: "synthetic independent pause",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    },
    "synthetic",
  );
  await assert.rejects(recoverUsageBreaker(open.id, { expected_revision: open.revision, reason: "not Owner" }, manager));
  assert.equal((await recoverUsageBreaker(open.id, { expected_revision: open.revision, reason: "fixture recovery" }, owner)).state, "recovered");
  await assert.rejects(recoverUsageBreaker(open.id, { expected_revision: open.revision, reason: "stale" }, owner));
  assert.equal((await listLaneControls()).controls.filter((c) => c.lane === "news" && c.holder === "owner").length, 1);
  await changeOwnerLaneControls(
    { lane: "news", mode: "processing", action: "resume", expected_revisions: { processing: revision + 1 }, reason: "synthetic" },
    "synthetic",
  );
});

test("retiring prior amount breakers is audited and keeps the Owner processing pause", async () => {
  await install();
  await charge("legacy-amount", "6000000", { object: "old-material" });
  await sql`UPDATE ai.usage_breakers SET state='open',opened_at=now() WHERE trigger='object_cost'`;
  const controls = await listLaneControls();
  const revision = controls.owner_revisions.find((r) => r.lane === "news" && r.switch === "processing")!.revision;
  await changeOwnerLaneControls(
    {
      lane: "news",
      mode: "processing",
      action: "pause",
      expected_revisions: { processing: revision },
      reason: "independent manual pause",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    },
    "synthetic",
  );
  await evaluateUsageProtection();
  const record = (await readUsageProtection()).breakers.find((b) => b.trigger === "object_cost" && b.state === "recovered")!;
  assert.equal(record.recovered_by, "system:usage-alignment");
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action='usage.breaker.recover' AND subject=${record.id}`)[0].n, 1);
  await evaluateUsageProtection();
  assert.equal((await sql`SELECT count(*)::int AS n FROM audit_log WHERE action='usage.breaker.recover' AND subject=${record.id}`)[0].n, 1);
  assert.equal((await listLaneControls()).controls.filter((c) => c.lane === "news" && c.holder === "owner").length, 1);
  await changeOwnerLaneControls(
    { lane: "news", mode: "processing", action: "resume", expected_revisions: { processing: revision + 1 }, reason: "fixture cleanup" },
    "synthetic",
  );
});

test("daily history includes complete zero-spend days and keeps comparisons exact", async () => {
  await install();
  for (const offset of [-3, -1]) {
    const at = new Date(Date.now() + offset * 86400000),
      key = `history-${index}-${offset}`;
    const [receipt] =
      await sql`INSERT INTO receipts(logical_key,service,purpose,subject,status,request,response,attempts,created_at,received_at) VALUES(${key},'history-fixture','historical_capability',${key},'received',${sql.json({ lane: "news" })},${sql.json({ ok: true })},1,${at},${at}) RETURNING id`;
    const [attempt] =
      await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,status,response,cost,currency,cost_basis,started_at,finished_at) VALUES(${receipt!.id},1,'history-fixture','received',${sql.json({ ok: true })},'100.000000','CNY','actual',${at},${at}) RETURNING id`;
    await sql`UPDATE receipts SET response_attempt_id=${attempt!.id} WHERE id=${receipt!.id}`;
  }
  await charge("history-equality", "200000000", { capability: "today_capability" });
  assert.equal((await readUsageProtection()).breakers.filter((b) => b.state === "open").length, 0);
  await charge("history-above", "1", { capability: "today_capability" });
  const daily = (await readUsageProtection()).breakers.find((b) => b.trigger === "daily_total" && b.state === "warning")!;
  assert.equal(daily.current.history_days, "3");
  assert.equal(daily.current.history_micros, "200000000");
});
test("notification batching is idempotent; unknown delivery is retained and price/usage notices never invoke a model", async () => {
  await install();
  await price();
  for (let n = 0; n < 3; n++) await paidRequest(request("notify", { source: "source-a", tag: String(n) }), send);
  const before = calls;
  let messages = 0;
  await deliverUsageProtectionEvents(new Date(), async () => {
    messages++;
    return "sent";
  });
  const sent = messages;
  await deliverUsageProtectionEvents(new Date(), async () => {
    messages++;
    return "sent";
  });
  assert.equal(messages, sent);
  assert.equal(calls, before);
  await charge("notify-object", "4000000", { object: "notice-target" });
  await deliverUsageProtectionEvents(new Date(), async () => {
    throw new Error("synthetic delivery unknown");
  });
  assert.ok((await readUsageProtection()).events.some((e) => e.delivery_status === "unknown"));
  await deliverUsageProtectionEvents(new Date(), async () => {
    messages++;
    return "sent";
  });
  assert.equal(messages, sent);
});
test("received model connection test survives control-CAS pause and bounded queue sweep resumes the same paid receipt", async () => {
  await install();
  config.modelCallsEnabled = true;
  process.env.MODEL_REGISTRY_ENCRYPTION_KEY = Buffer.alloc(32, 73).toString("base64");
  const c = {
    name: "Synthetic guarded model",
    interface: "openai-compatible",
    endpoint: "https://model.synthetic.invalid/v1",
    model: "synthetic-guard-model",
    input_cny_per_million: "2",
    output_cny_per_million: "4",
    billing_basis: "https://price.synthetic.invalid",
    vision: false,
    json_mode: true,
    secret: "fake-only-connection-key",
    reason: "synthetic",
    owner_confirmed: true,
    supplier_basis: "https://price.synthetic.invalid",
  };
  await assert.rejects(createModelConnection(c, manager));
  const row = await createModelConnection(c, owner);
  assert.ok((await listModelConnections(manager)).connections.some((r) => r.id === row.id));
  await price("0", row.key, c.model, row.configuration_hash);
  const probe = await requestModelConnectionProbe(row.id, { expected_revision: 1, lane: "news" }, owner);
  let physical = 0,
    pausedRevision = 0;
  const transport = async () => {
    physical++;
    const controls = await listLaneControls(),
      revision = controls.owner_revisions.find((r) => r.lane === "news" && r.switch === "processing")!.revision;
    pausedRevision = revision + 1;
    await changeOwnerLaneControls(
      {
        lane: "news",
        mode: "processing",
        action: "pause",
        expected_revisions: { processing: revision },
        reason: "synthetic in-flight pause",
        expires_at: new Date(Date.now() + 60000).toISOString(),
      },
      "synthetic",
    );
    return {
      status: 200,
      headers: new Headers(),
      text: () =>
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4 } }),
    };
  };
  const paused = await runModelConnectionProbe(probe.id, { transport });
  assert.equal(paused.status, "paused");
  assert.ok(paused.receipt_id);
  assert.equal(physical, 1);
  await changeOwnerLaneControls(
    { lane: "news", mode: "processing", action: "resume", expected_revisions: { processing: pausedRevision }, reason: "synthetic resume" },
    "synthetic",
  );
  const same = await requestModelConnectionProbe(row.id, { expected_revision: 1, lane: "news" }, owner);
  assert.equal(same.id, probe.id);
  await registerModelConnectionProbeJobs(await getBoss(), {
    transport: async () => {
      throw new Error("must reuse paid response");
    },
  });
  await sweepModelConnectionProbes();
  let current = paused;
  for (let n = 0; n < 70; n++) {
    current = await readModelConnectionProbe(probe.id, owner);
    if (current.status === "passed") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(current.status, "passed");
  assert.equal(current.receipt_id, paused.receipt_id);
  assert.equal(physical, 1);
  const [attempts] = await sql`SELECT count(*)::int AS n FROM receipt_attempts WHERE receipt_id=${paused.receipt_id!}`;
  assert.equal(attempts!.n, 1);
});

test("all new environment calls bind actual endpoint configuration to each physical attempt and cannot reuse a different endpoint", async () => {
  await install();
  const provider = await stub(() => ({
    model: "reported-synthetic-model",
    choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
    usage: { prompt_tokens: 12, completion_tokens: 4 },
  }));
  try {
    Object.assign(process.env, {
      LLM_MODEL: "requested-synthetic-model",
      LLM_BASE_URL: `${provider.url}/first`,
      LLM_API_KEY: "fake-env-key",
      LLM_JSON_MODE: "true",
      LLM_VISION: "false",
    });
    delete process.env.LLM_EXTRA_JSON;
    config.modelCallsEnabled = true;
    const firstMeta = environmentModelMetadata("default")!;
    await price("0", firstMeta.service, firstMeta.model, firstMeta.configuration_hash);
    const options = {
      model: "default",
      lane: "policy" as const,
      purpose: "policy_verify",
      subject: "policy:synthetic",
      usageObject: { kind: "policy" as const, id: "synthetic-document" },
      promptVersion: "synthetic",
      system: "",
      user: "same input",
      schema: z.strictObject({ ok: z.literal(true) }),
      policyContext: {
        lane: "policy" as const,
        category: "policy_interpret" as const,
        sourceIds: [],
        manifestHash: "synthetic",
        inputFingerprint: "synthetic",
        permissionVersions: {},
        manifest: {},
      },
      materialPermit: syntheticPermit,
    };
    const first = await chatJson(options);
    process.env.LLM_BASE_URL = `${provider.url}/second`;
    const secondMeta = environmentModelMetadata("default")!;
    assert.notEqual(firstMeta.configuration_hash, secondMeta.configuration_hash);
    await price("0", secondMeta.service, secondMeta.model, secondMeta.configuration_hash);
    const second = await chatJson(options);
    assert.notEqual(first.receiptId, second.receiptId);
    assert.equal(provider.hits(), 2);
    const { readPolicyResponse } = await import("../packages/backend/src/providers/receipts.ts");
    const record = await readPolicyResponse({ receiptId: second.receiptId, attemptId: second.attemptId! });
    assert.equal(record!.configuration_hash, secondMeta.configuration_hash);
    assert.equal(record!.connection_id, null);
    assert.equal(record!.connection_revision, null);
    assert.equal(record!.model, "requested-synthetic-model");
    assert.equal((record!.response as { model: string }).model, "reported-synthetic-model");
  } finally {
    await provider.close();
  }
});

test("an exact unhashed legacy request remains held across namespace migration; a bound legacy response is free", async () => {
  await install();
  const provider = await stub(() => {
    throw new Error("legacy migration must not pay");
  });
  try {
    Object.assign(process.env, {
      LLM_MODEL: "legacy-current-model",
      LLM_BASE_URL: `${provider.url}/changed-endpoint`,
      LLM_API_KEY: "fake-legacy-key",
      LLM_JSON_MODE: "true",
      LLM_VISION: "false",
    });
    delete process.env.LLM_EXTRA_JSON;
    config.modelCallsEnabled = true;
    const user = "same legacy input";
    const binding = await boundEvaluationFixture({
      title: "Legacy receipt test",
      body: user,
      source: "Legacy test source",
      kind: "rss",
      tier: "T2",
      firstParty: false,
      publishedAt: null,
    });
    const body = (await readCurrentBody(binding.analysisInput.id))!;
    const factory = await prepareNewsPermit({
      root: new AbortController().signal,
      expected: body,
      current: () => readCurrentBody(body.id),
      articles: [body],
    });
    assert.ok(factory);
    const permit = factory({ system: "", user });
    const subject = `article:${binding.analysisInput.id}@${binding.analysisInput.revision}`,
      purpose = "understand_article";
    const oldKey = logicalKeyFor({
      service: "llm",
      model: "legacy-current-model",
      purpose,
      subject,
      identity: {
        model: "legacy-current-model",
        promptVersion: "new-recipe",
        system: sha256(""),
        user: sha256(user),
        temperature: 0.2,
        maxTokens: 1500,
        extra: null,
      },
    });
    const [old] =
      await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,request,attempts) VALUES(${oldKey},'llm','legacy-current-model',${purpose},${subject},'unknown',${sql.json({ userHash: sha256(user) })},1) RETURNING id`;
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status) VALUES(${old!.id},1,'llm','legacy-current-model','unknown')`;
    await assert.rejects(
      chatJson({
        model: "default",
        materialPermit: permit,
        purpose,
        subject,
        promptVersion: "new-recipe",
        system: "",
        user,
        schema: z.strictObject({ ok: z.literal(true) }),
      }),
      ReceiptUnknownError,
    );
    assert.equal(provider.hits(), 0);
    await sql`UPDATE receipts SET status='failed' WHERE id=${old!.id}`;
    await sql`UPDATE receipt_attempts SET status='failed' WHERE receipt_id=${old!.id}`;
    const identity = {
      model: "legacy-current-model",
      promptVersion: "old-recipe",
      system: sha256(""),
      user: sha256(user),
      temperature: 0.2,
      maxTokens: 1500,
      extra: null,
    };
    const key = logicalKeyFor({ service: "llm", model: "legacy-current-model", purpose, subject, identity });
    const response = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 4 } };
    const [r] =
      await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,request,response,attempts) VALUES(${key},'llm','legacy-current-model',${purpose},${subject},'received',${sql.json({ userHash: sha256(user) })},${sql.json(response)},1) RETURNING id`;
    const [a] =
      await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,response,usage) VALUES(${r!.id},1,'llm','legacy-current-model','received',${sql.json(response)},${sql.json(response.usage)}) RETURNING id`;
    await sql`UPDATE receipts SET response_attempt_id=${a!.id} WHERE id=${r!.id}`;
    await sql`DELETE FROM ai.usage_control_versions`;
    const reused = await chatJson({
      model: "default",
      materialPermit: permit,
      purpose,
      subject,
      promptVersion: "old-recipe",
      system: "",
      user,
      schema: z.strictObject({ ok: z.literal(true) }),
    });
    assert.equal(reused.receiptId, r!.id);
    assert.equal(reused.reused, true);
    assert.equal(provider.hits(), 0);
  } finally {
    await provider.close();
  }
});

test("historical accounting gaps remain visible without pausing fresh requests on either lane", async () => {
  await install();
  await price("1000000");
  for (const lane of ["news", null]) {
    const key = `old-gap-${index}-${lane}`;
    const [r] =
      await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,request,attempts) VALUES(${key},'old','old-model','fixture_capability',${key},'unknown',${sql.json(lane ? { lane, sourceIds: ["old-news-source"] } : {})},1) RETURNING id`;
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status) VALUES(${r!.id},1,'old','old-model','unknown')`;
  }
  await paidRequest(request("same-news-scope", { source: "old-news-source" }), send);
  await paidRequest(request("qualified-policy", { lane: "policy", source: "old-news-source", object: "policy-document" }), send);
  await paidRequest(request("different-news", { source: "different-source", object: "fresh-material" }), send);
  assert.equal(calls, 3);
  const overview = await readUsageProtection();
  assert.ok(overview.missing.length);
  assert.equal(overview.breakers.filter((b) => b.trigger === "daily_total" && b.state === "open").length, 0);
});
test("an evaluation of a model without a registered price is accounted for at the official one it states; a registered price comes first", async () => {
  await install();
  let lost = false;
  const provider = await stub(() =>
    lost
      ? DROP_RESPONSE
      : {
          choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1_000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 400 } },
        },
  );
  Object.assign(process.env, { DEEPSEEK_BASE_URL: provider.url, DEEPSEEK_API_KEY: "fake-env-key" });
  try {
    const { service, model, configuration_hash } = environmentModelMetadata("deepseek-v4-pro")!;
    const official: Price = {
      service,
      model,
      configuration_hash,
      currency: "CNY",
      input_per_million_micros: "4500000",
      cache_hit_input_per_million_micros: "150000",
      output_per_million_micros: "13500000",
      per_request_micros: null,
      max_request_micros: null,
      image_input_token_bound: null,
      protocol_input_token_allowance: 0,
      basis_url: "https://price.synthetic.invalid",
      observed_on: date(-1),
      valid_until: date(10),
    };
    const ask = (user: string, opts: Partial<Pick<ChatJsonOptions<z.ZodType>, "usagePurpose" | "evaluationPrice">> = {}) =>
      chatJson({
        model: "deepseek-v4-pro",
        lane: "news",
        purpose: "fixture_evaluation",
        subject: `fixture:${user}`,
        promptVersion: "synthetic",
        system: "",
        user,
        schema: z.strictObject({ ok: z.literal(true) }),
        usagePurpose: "evaluation",
        evaluationPrice: official,
        ...opts,
      });
    const usage = async (user: string) => {
      const [row] =
        await sql`SELECT state,settled_micros::int AS settled,reserved_micros::int AS reserved,quote->'price_version' AS version FROM ai.usage_attempts u JOIN receipts r ON r.id=u.receipt_id WHERE r.subject=${`fixture:${user}`}`;
      return row!;
    };
    await assert.rejects(ask("production", { usagePurpose: "production" }), /Only an evaluation/);
    assert.equal(provider.hits(), 0);
    // 600 tokens read anew, 400 from the cache, 100 written.
    await ask("stated");
    assert.deepEqual([(await usage("stated")).state, (await usage("stated")).settled], ["settled", 2_700 + 60 + 1_350]);
    // A lost answer keeps the most it may have cost, and does not leave the month's spend unknown.
    lost = true;
    await assert.rejects(ask("lost"), ReceiptUnknownError);
    lost = false;
    assert.equal((await usage("lost")).state, "unknown");
    assert.ok((await usage("lost")).reserved > 1_500 * 13.5);
    assert.deepEqual((await evaluateUsageProtection()).missing, []);
    await price("0", service, model, configuration_hash);
    await ask("registered");
    assert.deepEqual([(await usage("registered")).version, (await usage("registered")).settled], [1, 1_000 * 2 + 100 * 4]);
    // An old price is no price: the gap shows, as it does for any call without one.
    await sql`TRUNCATE ai.usage_prices`;
    await ask("expired", { evaluationPrice: { ...official, observed_on: date(-20), valid_until: date(-2) } });
    assert.equal((await evaluateUsageProtection()).missing.length, 1);
  } finally {
    await provider.close();
  }
});
test("eight-decimal unit price is preserved exactly; rounding happens only on the final micro amount", async () => {
  await install();
  const model = {
    name: "High precision fixture",
    interface: "openai-compatible",
    endpoint: "https://model.synthetic.invalid/v1",
    model: "tiny-price",
    input_cny_per_million: "0.12345678",
    output_cny_per_million: "0.00000001",
    billing_basis: "https://price.synthetic.invalid",
    vision: false,
    json_mode: true,
    secret: "synthetic-key",
    reason: "fixture",
    owner_confirmed: true,
    supplier_basis: "https://price.synthetic.invalid",
  };
  process.env.MODEL_REGISTRY_ENCRYPTION_KEY = Buffer.alloc(32, 73).toString("base64");
  const record = await createModelConnection(model, owner);
  const { rateMicros } = await import("../packages/backend/src/providers/usage-pricing.ts");
  const entry = {
    service: record.key,
    model: record.model,
    configuration_hash: record.configuration_hash,
    currency: "CNY",
    input_per_million_micros: rateMicros(model.input_cny_per_million),
    output_per_million_micros: rateMicros(model.output_cny_per_million),
    per_request_micros: null,
    max_request_micros: null,
    image_input_token_bound: null,
    protocol_input_token_allowance: 0,
    basis_url: model.billing_basis,
    observed_on: date(-1),
    valid_until: date(10),
  };
  const stored = await changeUsagePrice({ expected_version: 0, price: entry, reason: "exact synthetic price", high_risk_confirmed: true }, owner);
  assert.equal(stored.price.input_per_million_micros, "123456.78");
  assert.equal(stored.price.output_per_million_micros, "0.01");
  const quoted = await priceQuote(sql, {
    service: record.key,
    model: record.model,
    configurationHash: record.configuration_hash,
    registeredPricing: { input: model.input_cny_per_million, output: model.output_cny_per_million, basis: model.billing_basis },
    bounds: { input_tokens: 1000000, output_tokens: 0 },
  });
  assert.equal(quoted.quote!.reserved_micros, "123457");
  assert.ok(quoted.quote?.price);
  assert.equal(quoted.quote.price.input_per_million_micros, "123456.78");
});
test("legacy task cap parameters cannot stop traced calls; unknown charges and free reuse remain", async () => {
  await install();
  await price("300000");
  const legacy = { taskBudget: { key: `synthetic-task-${index}`, limit_micros: "800000" } };
  const first = await paidRequest({ ...request("task-first"), ...legacy }, send);
  await assert.rejects(
    paidRequest({ ...request("task-unknown"), ...legacy }, async () => {
      calls++;
      throw new Error("unknown");
    }),
  );
  await paidRequest({ ...request("task-third"), ...legacy }, send);
  assert.equal((await paidRequest({ ...request("task-first"), ...legacy }, send)).receiptId, first.receiptId);
  assert.equal(calls, 3, "received reuse adds no physical request");
  await paidRequest({ ...request("task-fourth"), ...{ taskBudget: { ...legacy.taskBudget, limit_micros: "1" } } }, send);
  assert.equal(calls, 4);
  const [row] = await sql`SELECT sum(settled_micros)::text AS settled,
    sum(reserved_micros) FILTER(WHERE state='unknown')::text AS unknown,
    count(*) FILTER(WHERE task_key IS NOT NULL OR task_limit_micros IS NOT NULL)::int AS new_caps
    FROM ai.usage_attempts`;
  assert.equal(row!.settled, "900000");
  assert.equal(row!.unknown, "300000");
  assert.equal(row!.new_caps, 0);
});

test("price expiry is notified once per evidence revision; monthly report honors the configured Beijing minute", async () => {
  await install();
  const p = await price();
  await changeUsagePrice(
    { expected_version: p.version, price: { ...p.price, valid_until: date(5) }, reason: "synthetic nearing expiry", high_risk_confirmed: true },
    owner,
  );
  await evaluateUsageProtection();
  await evaluateUsageProtection();
  const [notices] = await sql`SELECT count(*)::int AS n FROM ai.usage_protection_events WHERE id LIKE 'usage-price-expiry:%'`;
  assert.equal(notices!.n, 1);
  await changeUsageProtection(
    { expected_version: 1, config: { ...defaults, usage_report: { push_time: "10:37" } }, reason: "synthetic schedule", high_risk_confirmed: true },
    owner,
  );
  await sql`TRUNCATE ai.usage_monthly_reports`;
  let messages = 0;
  const send = async () => {
    messages++;
    return "sent" as const;
  };
  assert.deepEqual(await usageMonthly(new Date("2026-11-01T02:36:59Z"), send), { deferred: true });
  await usageMonthly(new Date("2026-11-01T02:37:00Z"), send);
  await usageMonthly(new Date("2026-11-01T02:38:00Z"), send);
  assert.equal(messages, 1);
  // TASK-0618: a month still settling is rebuilt hourly; one that ended more than 35 days ago only once a day.
  const checked = async (month: string) =>
    (await sql<{ checked_at: Date }[]>`SELECT checked_at FROM ai.usage_monthly_reports WHERE month=${month}`)[0]!.checked_at;
  // reconcile stamps checked_at with the database clock, so the synthetic clock stays behind it.
  const hours = (n: number) => new Date(Date.parse("2026-11-05T04:00:00Z") - n * 3600_000);
  await reconcileMonthlyUsage("2026-09", hours(30), send);
  await sql`UPDATE ai.usage_monthly_reports SET checked_at=${hours(2)} WHERE month IN ('2026-09','2026-10')`;
  await usageMonthly(hours(0), send);
  assert.ok((await checked("2026-10")).getTime() > hours(2).getTime(), "last month is checked again after an hour");
  assert.equal((await checked("2026-09")).getTime(), hours(2).getTime(), "a settled month waits for a day");
  await sql`UPDATE ai.usage_monthly_reports SET checked_at=${hours(25)} WHERE month='2026-09'`;
  await usageMonthly(hours(0), send);
  assert.ok((await checked("2026-09")).getTime() > hours(25).getTime(), "and is rebuilt once the day has passed");
});

test("token-only receipts stay unpriced after a price is registered or changed; foreign bills and unknown calls stay out", async () => {
  await install();
  await price("0", "llm", "deepseek-flash", null);
  const usage = { prompt_tokens: 1000, completion_tokens: 10 };
  const insert = async (key: string, purpose: string, attempt: { status?: string; cost?: string | null; currency?: string | null; basis?: string | null }) => {
    const [receipt] =
      await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,request,response,attempts) VALUES(${key},'llm','deepseek-flash',${purpose},${`article:${key}@1`},'received',${sql.json({})},${sql.json({ ok: true })},1) RETURNING id`;
    const [row] =
      await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,response,usage,cost,currency,cost_basis) VALUES(${receipt!.id},1,'llm','deepseek-flash',${attempt.status ?? "received"},${sql.json({ ok: true })},${sql.json(usage)},${attempt.cost ?? null},${attempt.currency ?? null},${attempt.basis ?? null}) RETURNING id`;
    await sql`UPDATE receipts SET response_attempt_id=${row!.id} WHERE id=${receipt!.id}`;
    return { receiptId: receipt!.id, attemptId: row!.id };
  };
  const priced = await insert(`tokens-${index}`, "prefilter_article", {});
  const foreign = await insert(`usd-${index}`, "prefilter_article", { cost: "1.500000", currency: "USD", basis: "actual" });
  const unknown = await insert(`unknown-${index}`, "score_article", { status: "unknown" });
  const first = await evaluateUsageProtection();
  assert.equal(first.missing[0], "有3次历史调用尚未纳入可核费用，需要补齐原回执费用和业务归属");
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE attempt_id=${priced.attemptId}`)[0]!.n, 0);
  const [receipt] = await sql`SELECT request->>'lane' AS lane,cost::text,currency,cost_basis FROM receipts WHERE id=${priced.receiptId}`;
  assert.deepEqual(receipt, { lane: null, cost: null, currency: null, cost_basis: null });
  await price("500000", "llm", "deepseek-flash", null);
  assert.equal((await evaluateUsageProtection()).missing[0], first.missing[0]);
  const [unpriced] = await sql`SELECT cost,currency,cost_basis FROM receipt_attempts WHERE id=${priced.attemptId}`;
  assert.deepEqual(unpriced, { cost: null, currency: null, cost_basis: null });
  const [untouched] =
    await sql`SELECT r.request->>'lane' AS lane,a.currency,a.cost::text,a.status FROM receipts r JOIN receipt_attempts a ON a.id=${foreign.attemptId} WHERE r.id=${foreign.receiptId}`;
  assert.equal(untouched!.lane, null);
  assert.equal(untouched!.currency, "USD");
  assert.equal(untouched!.cost, "1.500000");
  const [pending] = await sql`SELECT status FROM receipt_attempts WHERE id=${unknown.attemptId}`;
  assert.equal(pending!.status, "unknown");
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE attempt_id=${foreign.attemptId} OR attempt_id=${unknown.attemptId}`)[0]!.n, 0);
  await evaluateUsageProtection();
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE attempt_id=${priced.attemptId}`)[0]!.n, 0);
});

test("two registered prices for one model do not invent a charge for a token-only receipt", async () => {
  await install();
  await price("0", "llm", "deepseek-flash", "a".repeat(64));
  await price("0", "llm", "deepseek-flash", "b".repeat(64));
  const key = `ambiguous-${index}`;
  const [receipt] =
    await sql`INSERT INTO receipts(logical_key,service,model,purpose,subject,status,request,response,attempts) VALUES(${key},'llm','deepseek-flash','prefilter_article',${`article:${key}@1`},'received',${sql.json({})},${sql.json({ ok: true })},1) RETURNING id`;
  const [row] =
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,usage) VALUES(${receipt!.id},1,'llm','deepseek-flash','received',${sql.json({ prompt_tokens: 10, completion_tokens: 1 })}) RETURNING id`;
  await sql`UPDATE receipts SET response_attempt_id=${row!.id} WHERE id=${receipt!.id}`;
  const result = await evaluateUsageProtection();
  assert.equal(result.missing[0], "有1次历史调用尚未纳入可核费用，需要补齐原回执费用和业务归属");
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE attempt_id=${row!.id}`)[0]!.n, 0);
  const [attempt] = await sql`SELECT cost,currency FROM receipt_attempts WHERE id=${row!.id}`;
  assert.equal(attempt!.cost, null);
  assert.equal(attempt!.currency, null);
});

test("a received unpriced attempt stays unknown after later pricing and reconciles once only from its recorded bill", async () => {
  await install();
  const req = { ...request("late-price", { capability: "score_article" }), model: "fixture-model" };
  const received = await paidRequest(req, async () => {
    calls++;
    return { response: { ok: true }, usage: { prompt_tokens: 1000, completion_tokens: 10 } };
  });
  const [original] = await sql`SELECT state,quote,occurred_at FROM ai.usage_attempts WHERE receipt_id=${received.receiptId}`;
  assert.equal(original.state, "unknown");
  assert.equal(original.quote.price, null);
  assert.equal((await evaluateUsageProtection()).missing.length, 1);
  await price("0", "usage-fixture", "other-model");
  assert.equal((await evaluateUsageProtection()).missing.length, 1);
  await price("0", "usage-fixture", "fixture-model");
  assert.equal((await evaluateUsageProtection()).missing.length, 1);
  const [stillUnknown] = await sql`SELECT state,settled_micros::text,quote FROM ai.usage_attempts WHERE receipt_id=${received.receiptId}`;
  assert.equal(stillUnknown.state, "unknown");
  assert.equal(stillUnknown.settled_micros, null);
  assert.deepEqual(stillUnknown.quote, original.quote);
  const [noInventedBill] = await sql`SELECT cost,currency,cost_basis FROM receipt_attempts WHERE receipt_id=${received.receiptId}`;
  assert.deepEqual(noInventedBill, { cost: null, currency: null, cost_basis: null });
  await sql`UPDATE receipt_attempts SET cost='0.007000',currency='CNY',cost_basis='actual' WHERE receipt_id=${received.receiptId}`;
  const reconciled = await evaluateUsageProtection();
  assert.deepEqual(reconciled.missing, []);
  const [settled] = await sql`SELECT state,settled_micros::text,quote,occurred_at FROM ai.usage_attempts WHERE receipt_id=${received.receiptId}`;
  assert.equal(settled.state, "settled");
  assert.equal(settled.settled_micros, "7000");
  assert.deepEqual(settled.quote, original.quote);
  assert.deepEqual(settled.occurred_at, original.occurred_at);
  const sums = await sql`SELECT kind,key,settled_micros::text,unknown_micros::text,reserved_micros::text FROM ai.usage_sums ORDER BY kind,key`;
  await evaluateUsageProtection();
  assert.deepEqual(await sql`SELECT kind,key,settled_micros::text,unknown_micros::text,reserved_micros::text FROM ai.usage_sums ORDER BY kind,key`, sums);
  assert.equal((await paidRequest(req, send)).receiptId, received.receiptId);
  assert.equal(calls, 1);
});
