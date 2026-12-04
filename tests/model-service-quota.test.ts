import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import { sql, closeDb } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { paidRequest, BudgetExceededError, ProviderRejectedError } from "@amp/backend/providers/receipts";
import { installUsageFixtureForService } from "./usage-protection-fixture.ts";
import { modelBudgetService, ensureModelBudget } from "../packages/backend/src/providers/model-budget.ts";

const services = ["quota-connection-a", "quota-connection-b"];
before(async () => {
  for (const service of services) await installUsageFixtureForService(service);
});
after(async () => {
  await stopBoss();
  await closeDb();
});
const request = (service: string, identity: string, bucket = "model:fixture.invalid") => ({
  service,
  budgetService: bucket,
  purpose: "quota_test",
  identity,
  subject: `synthetic:${identity}`,
  lane: "news" as const,
});
test("known providers and multiple endpoint paths share one service independently of model or credential", () => {
  assert.equal(modelBudgetService("https://api.deepseek.com/v1"), "deepseek");
  assert.equal(modelBudgetService("https://api.deepseek.com/chat/completions", "llm"), "deepseek");
  assert.equal(modelBudgetService("https://fixture.invalid/v1"), modelBudgetService("https://fixture.invalid/compatible/v1"));
  assert.equal(modelBudgetService("https://api.xiaomimimo.com/v1"), "mimo");
  assert.notEqual(modelBudgetService("https://fixture.invalid/v1"), modelBudgetService("https://other.invalid/v1"));
});
test("concurrent connections share the cap, paid results remain reusable, and explicit zero is never reset", async () => {
  const bucket = "model:fixture.invalid";
  await ensureModelBudget(bucket);
  await sql`UPDATE budgets SET per_minute=1,per_hour=1,per_day=1 WHERE service=${bucket}`;
  let calls = 0;
  const send = async () => {
    calls++;
    return { response: { ok: true } };
  };
  const requests = services.map((service, index) => request(service, `parallel-${index}`));
  const result = await Promise.allSettled(requests.map((input) => paidRequest(input, send)));
  assert.equal(calls, 1);
  assert.equal(result.filter((value) => value.status === "fulfilled").length, 1);
  assert.ok(result.some((value) => value.status === "rejected" && value.reason instanceof BudgetExceededError));
  const won = result.findIndex((value) => value.status === "fulfilled");
  await sql`UPDATE budgets SET per_minute=0 WHERE service=${bucket}`;
  assert.equal((await paidRequest(requests[won]!, send)).reused, true);
  assert.equal(calls, 1);
  await ensureModelBudget(bucket);
  assert.equal((await sql`SELECT per_minute FROM budgets WHERE service=${bucket}`)[0]!.per_minute, 0);
  await assert.rejects(paidRequest(request(services[1]!, "stopped"), send), BudgetExceededError);
  const rows = await sql`SELECT service,quota_service FROM receipt_attempts WHERE quota_service=${bucket}`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.service, requests[won]!.service, "billing identity is retained");
});
test("retries count once per actual send in rolling windows, including a send by another connection", async () => {
  const bucket = "model:retry.invalid";
  await ensureModelBudget(bucket);
  await sql`UPDATE budgets SET per_minute=2,per_hour=2,per_day=2 WHERE service=${bucket}`;
  let calls = 0;
  const input = request(services[0]!, "retry", bucket);
  await assert.rejects(
    paidRequest(input, async () => {
      calls++;
      throw new ProviderRejectedError("synthetic rejection", 429, true);
    }),
    ProviderRejectedError,
  );
  await paidRequest(input, async () => {
    calls++;
    return { response: { ok: true } };
  });
  await assert.rejects(
    paidRequest(request(services[1]!, "third", bucket), async () => {
      calls++;
      return { response: {} };
    }),
    BudgetExceededError,
  );
  assert.equal(calls, 2);
  await sql`UPDATE receipt_attempts SET started_at=now()-interval '25 hours' WHERE quota_service=${bucket}`;
  await paidRequest(request(services[1]!, "after-window", bucket), async () => {
    calls++;
    return { response: {} };
  });
  assert.equal(calls, 3);
});

test("matching old attempt snapshots are counted even when a quota blocks the next send, without rewriting cost or reuse identity", async () => {
  const bucket = "model:migrated.invalid",
    service = services[0]!;
  await ensureModelBudget(bucket);
  await sql`UPDATE budgets SET per_minute=1,per_hour=1,per_day=1 WHERE service=${bucket}`;
  const old = {
    service,
    lane: "news" as const,
    purpose: "quota_legacy",
    subject: "synthetic:quota-legacy",
    identity: "same old input",
    modelSnapshot: { connection_id: null, connection_revision: null, key_fingerprint: null, configuration_hash: "a".repeat(64) },
  };
  let calls = 0;
  const first = await paidRequest(old, async () => {
    calls++;
    return { response: { old: true }, cost: { amount: "0.12", currency: "CNY", basis: "actual" as const } };
  });
  await sql`UPDATE receipt_attempts SET quota_service=NULL WHERE id=${first.attemptId!}`;
  const [before] = await sql`SELECT logical_key FROM receipts WHERE id=${first.receiptId}`;
  await assert.rejects(
    paidRequest({ ...old, budgetService: bucket, identity: "next input" }, async () => {
      calls++;
      return { response: {} };
    }),
    BudgetExceededError,
  );
  assert.equal(calls, 1);
  const [attempt] = await sql`SELECT quota_service,service,cost,currency FROM receipt_attempts WHERE id=${first.attemptId!}`;
  assert.equal(attempt!.quota_service, bucket);
  assert.equal(attempt!.service, service);
  assert.equal(Number(attempt!.cost), 0.12);
  assert.equal(attempt!.currency, "CNY");
  assert.equal(
    (
      await paidRequest({ ...old, budgetService: bucket }, async () => {
        throw new Error("paid output must be reused");
      })
    ).receiptId,
    first.receiptId,
  );
  assert.equal((await sql`SELECT logical_key FROM receipts WHERE id=${first.receiptId}`)[0]!.logical_key, before!.logical_key);
});

test("the settings page reports the shared service total rather than separate connection totals", async () => {
  const { listBudgets } = await import("@amp/backend/admin/settings");
  const rows = await listBudgets(),
    row = rows.find((value) => value.service === "model:fixture.invalid");
  assert.equal(row!.used_day, 1);
  assert.equal(row!.used_hour, 1);
  assert.equal(row!.per_minute, 0);
});
test("TASK-0780: an out-of-money refusal holds the service to one probe every few minutes and does not fill the request count", async () => {
  const bucket = "model:balance.invalid";
  await ensureModelBudget(bucket);
  await sql`UPDATE budgets SET per_minute=100,per_hour=100,per_day=3 WHERE service=${bucket}`;
  const broke = '{"error":{"message":"Insufficient Balance","type":"unknown_error","code":"invalid_request_error"}}';
  let calls = 0;
  const refuse = async () => {
    calls++;
    throw new ProviderRejectedError(`synthetic HTTP 402: ${broke}`, 402, false, "provider_refused");
  };
  await assert.rejects(paidRequest(request(services[0]!, "broke-1", bucket), refuse), ProviderRejectedError);
  // Every other task asking now waits for the probe instead of sending its own request.
  for (const n of [2, 3, 4]) {
    const held = await paidRequest(request(services[n % 2]!, `broke-${n}`, bucket), refuse).then(
      () => assert.fail("held"),
      (e: unknown) => e,
    );
    assert.ok(held instanceof BudgetExceededError && /exhausted \(balance\)/.test(held.message));
    assert.ok(held.retryAfterSeconds > 0 && held.retryAfterSeconds <= 300);
  }
  assert.equal(calls, 1, "one refusal, no hammering");
  // The next probe goes out once the wait has passed; refusals then were 20,000 in a day and must not fill it.
  for (let i = 0; i < 5; i++) {
    await sql`UPDATE receipt_attempts SET started_at=started_at-interval '301 seconds' WHERE quota_service=${bucket}`;
    await assert.rejects(paidRequest(request(services[0]!, `probe-${i}`, bucket), refuse), ProviderRejectedError);
  }
  assert.equal(calls, 6);
  await sql`UPDATE receipt_attempts SET started_at=started_at-interval '301 seconds' WHERE quota_service=${bucket}`;
  // While that probe is still in flight, nobody else sends (Codex review #639).
  let releaseProbe!: () => void;
  const probeHeld = new Promise<void>((resolve) => (releaseProbe = resolve));
  let probeStarted!: () => void;
  const started = new Promise<void>((resolve) => (probeStarted = resolve));
  const inFlight = paidRequest(request(services[0]!, "probe-in-flight", bucket), async () => {
    probeStarted();
    await probeHeld;
    calls++;
    throw new ProviderRejectedError(`synthetic HTTP 402: ${broke}`, 402, false, "provider_refused");
  });
  await started;
  const during = await paidRequest(request(services[1]!, "during-probe", bucket), refuse).then(
    () => assert.fail("held while the probe is in flight"),
    (e: unknown) => e,
  );
  assert.ok(during instanceof BudgetExceededError && /exhausted \(balance\)/.test(during.message) && during.retryAfterSeconds >= 1);
  releaseProbe();
  await assert.rejects(inFlight, ProviderRejectedError);
  assert.equal(calls, 7);
  await sql`UPDATE receipt_attempts SET started_at=started_at-interval '301 seconds' WHERE quota_service=${bucket}`;
  // Topped up: the first answer goes through, though seven refusals exceed the day's limit of three.
  let answered = 0;
  const answer = async () => {
    answered++;
    return { response: { ok: true } };
  };
  await paidRequest(request(services[0]!, "after-top-up-1", bucket), answer);
  assert.equal(answered, 1, "the first request after the wait is the probe, and its answer reopens the service");
  await paidRequest(request(services[1]!, "after-top-up-2", bucket), answer);
  assert.equal(answered, 2, "refusals for want of money are not counted");
  await paidRequest(request(services[0]!, "after-top-up-3", bucket), answer);
  await assert.rejects(paidRequest(request(services[0]!, "after-top-up-4", bucket), answer), /exhausted \(day\)/, "the counted sends still meet the limit");
  const { listBudgets } = await import("@amp/backend/admin/settings");
  assert.equal((await listBudgets()).find((row) => row.service === bucket)!.used_day, 3, "the settings page counts the same way");
});

test("TASK-0780: arrival order decides whether the balance is back; other failures decide nothing; an old refusal still holds to one probe", async () => {
  const broke = '{"error":{"message":"Insufficient Balance"}}';
  const age = (bucket: string, seconds: number) =>
    sql`UPDATE receipt_attempts SET started_at=started_at-make_interval(secs => ${seconds}), finished_at=finished_at-make_interval(secs => ${seconds}) WHERE quota_service=${bucket}`;
  const gated = () => {
    let open!: () => void;
    let sent!: () => void;
    const release = new Promise<void>((resolve) => (open = resolve));
    const started = new Promise<void>((resolve) => (sent = resolve));
    return { open, started, sent: () => sent(), release };
  };
  let calls = 0;
  const refuse = async () => {
    calls++;
    throw new ProviderRejectedError(`synthetic HTTP 402: ${broke}`, 402, false, "provider_refused");
  };
  const held = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => assert.fail("held"),
      (error: unknown) => error,
    );
    assert.ok(e instanceof BudgetExceededError && /exhausted \(balance\)/.test(e.message), String(e));
  };

  // A probe six minutes after the refusal fails for another reason (401): the balance is still out, so the three tasks
  // behind it wait for the next probe instead of going at once.
  const a = "model:balance-other-failure.invalid";
  await ensureModelBudget(a);
  await assert.rejects(paidRequest(request(services[0]!, "a-refused", a), refuse), ProviderRejectedError);
  await age(a, 360);
  await assert.rejects(
    paidRequest(request(services[0]!, "a-probe", a), async () => {
      calls++;
      throw new ProviderRejectedError("synthetic HTTP 401: invalid key", 401, false, "provider_refused");
    }),
    ProviderRejectedError,
  );
  for (const n of [1, 2, 3]) await held(paidRequest(request(services[n % 2]!, `a-after-${n}`, a), refuse));
  assert.equal(calls, 2);
  await age(a, 301);
  await assert.rejects(paidRequest(request(services[0]!, "a-next-probe", a), refuse), ProviderRejectedError);
  assert.equal(calls, 3, "the next probe goes five minutes after the last one was sent");

  // An answer sent after the refusal but received before it does not reopen the service: the refusal came last.
  const b = "model:balance-arrival-order.invalid";
  await ensureModelBudget(b);
  const refusal = gated();
  const refused = paidRequest(request(services[0]!, "b-refused", b), async () => {
    refusal.sent();
    await refusal.release;
    calls++;
    throw new ProviderRejectedError(`synthetic HTTP 402: ${broke}`, 402, false, "provider_refused");
  });
  await refusal.started;
  await paidRequest(request(services[1]!, "b-answered", b), async () => ({ response: { ok: true } }));
  refusal.open();
  await assert.rejects(refused, ProviderRejectedError);
  await held(paidRequest(request(services[0]!, "b-after", b), refuse));

  // A refusal more than a day old with nothing answered since: still one probe at a time.
  const c = "model:balance-old-refusal.invalid";
  await ensureModelBudget(c);
  await assert.rejects(paidRequest(request(services[0]!, "c-refused", c), refuse), ProviderRejectedError);
  await age(c, 25 * 3600);
  const probe = gated();
  const inFlight = paidRequest(request(services[0]!, "c-probe", c), async () => {
    probe.sent();
    await probe.release;
    return { response: { ok: true } };
  });
  await probe.started;
  await held(paidRequest(request(services[1]!, "c-during", c), refuse));
  probe.open();
  await inFlight;
  await paidRequest(request(services[1]!, "c-reopened", c), async () => ({ response: { ok: true } }));
});
