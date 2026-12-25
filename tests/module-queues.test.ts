import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { closeDb, sql, type Tx } from "@amp/backend/db";
import { defineQueue, installModules } from "@amp/backend/modules";
import { workModuleQueues, workQueues } from "@amp/backend/jobs/module-queues";
import { enqueueJob, enqueueOn } from "@amp/backend/jobs/typed-queue";
import { getBoss, QUEUES, stopBoss } from "@amp/backend/jobs/queue";
import { COMPLETED_JOB_DAYS, type PruneResult, pruneCompletedJobs } from "../packages/backend/src/jobs/queue-retention.ts";

after(async () => {
  installModules([]);
  await stopBoss();
  await closeDb();
});

test("an installed module consumes durable queue data with its own options and receives every batched item", async () => {
  const received: number[] = [];
  const queue = defineQueue<{ value: number; lane: "news" }>({
    name: "fixture-module.capture",
    options: { policy: "standard", retryLimit: 0, expireInSeconds: 60 },
    worker: { batchSize: 2, pollingIntervalSeconds: 1 },
    async run(items) {
      received.push(...items.map((item) => item.value));
      return { handled: items.length };
    },
  });
  installModules([{ name: "fixture-module", queues: [queue] }]);
  const boss = await getBoss();
  await workModuleQueues(boss);
  await enqueueOn(queue, { value: 1, lane: "news" });
  await enqueueOn(queue, { value: 2, lane: "news" });
  for (let attempt = 0; attempt < 200 && received.length < 2; attempt++) await delay(50);
  assert.deepEqual(received.sort(), [1, 2]);
  let finished = (await boss.findJobs(queue.name)).filter((job) => job.state === "completed");
  for (let attempt = 0; attempt < 200 && finished.length < 2; attempt++) {
    await delay(50);
    finished = (await boss.findJobs(queue.name)).filter((job) => job.state === "completed");
  }
  assert.equal(finished.length, 2, "each consumed job receives its own completion result");
  assert.ok(finished.every((job) => job.output && "handled" in job.output && Number(job.output.handled) > 0));
  const actual = await boss.getQueue(queue.name);
  assert.equal(actual?.policy, "standard");
  assert.equal(actual?.retryLimit, 0);
  assert.equal(actual?.expireInSeconds, 60);
});

test("duplicate module or engine queue names are rejected before any queue is created", async () => {
  const boss = await getBoss();
  const queue = defineQueue({ name: "fixture-module.duplicate", options: {}, worker: {}, async run() {} });
  await assert.rejects(workQueues(boss, [queue, queue]), /duplicate module queue/);
  assert.equal(await boss.getQueue(queue.name), null);
  await assert.rejects(workQueues(boss, [{ ...queue, name: QUEUES.analyze }]), /duplicate module queue/);
  await assert.rejects(workQueues(boss, [{ ...queue, name: "sources.preview" }]), /duplicate module queue/);
  assert.throws(() => enqueueJob(QUEUES.analyze, { articleId: "fixture", lane: "policy" } as never), /lane/);
  assert.throws(() => enqueueJob(QUEUES.analyze, { articleId: "fixture" } as never), /lane/);
});

test("completed jobs older than two days are removed; failed, cancelled, shadow, blocking and recent ones stay (TASK-0772)", async () => {
  assert.equal(COMPLETED_JOB_DAYS, 2);
  const boss = await getBoss();
  const name = "fixture-module.retention";
  const shadow = "news.events.shadow";
  await boss.createQueue(name, { policy: "standard", retryLimit: 0 });
  if (!(await boss.getQueue(shadow))) await boss.createQueue(shadow, { policy: "standard", retryLimit: 0 });
  const settingBefore = (await boss.getQueue(name))?.deleteAfterSeconds;
  const take = async (queue: string, data: object) => {
    const id = await boss.send(queue, data);
    assert.ok(id);
    const [job] = await boss.fetch(queue, { batchSize: 1 });
    assert.equal(job?.id, id);
    return id;
  };
  // Through pg-boss's own completion, failure and cancellation.
  const ids: Record<string, string> = {};
  for (const key of ["old", "recent", "dependent", "slot", "extra1", "extra2"]) {
    ids[key] = await take(name, { key });
    await boss.complete(name, ids[key]!, { done: key });
  }
  ids.failed = await take(name, { key: "failed" });
  await boss.fail(name, ids.failed, { error: "synthetic" });
  ids.cancelled = (await boss.send(name, { key: "cancelled" }))!;
  await boss.cancel(name, ids.cancelled);
  ids.shadow = await take(shadow, { key: "shadow" });
  await boss.complete(shadow, ids.shadow, {});
  ids.waiting = (await boss.send(name, { key: "waiting" }))!;

  // Older data: finished three days ago, except "recent".
  const old = new Date(Date.now() - 3 * 86400_000);
  for (const key of ["old", "dependent", "slot", "extra1", "extra2", "failed", "cancelled"])
    await sql`UPDATE pgboss.job SET completed_on=${old} WHERE name=${name} AND id=${ids[key]!}`;
  await sql`UPDATE pgboss.job SET completed_on=${old} WHERE name=${shadow} AND id=${ids.shadow!}`;
  await sql`UPDATE pgboss.job SET singleton_on=(now() AT TIME ZONE 'UTC') WHERE name=${name} AND id=${ids.slot!}`;
  // A completed parent whose dependants pg-boss has not released yet. Its flow resolver would release it within
  // seconds, so pg-boss is stopped first and the prune runs alone.
  await stopBoss();
  await sql`UPDATE pgboss.job SET blocking=true WHERE name=${name} AND id=${ids.dependent!}`;
  const deletionBefore = await sql`SELECT id::text,deletion_seconds FROM pgboss.job WHERE name=${name} ORDER BY id`;

  // Another run holding the lock: this one stops without deleting.
  const hold = async (statement: (tx: Tx) => Promise<unknown>, run: () => Promise<PruneResult>) => {
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const taken = new Promise<void>((resolve) => (ready = resolve));
    const holder = sql.begin(async (tx) => {
      await statement(tx);
      ready();
      await held;
    });
    await taken;
    try {
      return await run();
    } finally {
      release();
      await holder;
    }
  };
  const locked = await hold(
    (tx) => tx`SELECT pg_advisory_xact_lock(hashtext('queue-completed-prune'))`,
    () => pruneCompletedJobs(new Date()),
  );
  assert.deepEqual([locked.candidates, locked.deleted, locked.stoppedBy, locked.remaining], [3, 0, "locked", 3]);
  // At its candidate cap and locked out: the rest is left unknown, not counted by another scan.
  const lockedAtCap = await hold(
    (tx) => tx`SELECT pg_advisory_xact_lock(hashtext('queue-completed-prune'))`,
    () => pruneCompletedJobs(new Date(), { batch: 1, batches: 1 }),
  );
  assert.deepEqual([lockedAtCap.candidates, lockedAtCap.deleted, lockedAtCap.stoppedBy, lockedAtCap.remaining], [1, 0, "locked", null]);
  // The table locked (the night compaction): the run gives up after its lock timeout.
  const busy = await hold(
    (tx) => tx`LOCK TABLE pgboss.job IN ACCESS EXCLUSIVE MODE`,
    () => pruneCompletedJobs(new Date()),
  );
  assert.deepEqual([busy.deleted, busy.stoppedBy], [0, "busy"]);

  // No batch starts once the time is spent, the first one included.
  const spent = await pruneCompletedJobs(new Date(), { budgetMs: 0 });
  assert.deepEqual([spent.deleted, spent.batches, spent.stoppedBy, spent.remaining], [0, 0, "time", 3]);
  assert.equal(spent.oldestCompletedOn, old.toISOString(), "the record says how old the rest is");

  // A failure after a committed batch keeps that batch on the failed run's record.
  await sql.unsafe(`CREATE TABLE prune_test_seen (n int);
    CREATE FUNCTION prune_test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
      IF EXISTS (SELECT 1 FROM prune_test_seen) THEN RAISE EXCEPTION 'synthetic delete refusal'; END IF;
      INSERT INTO prune_test_seen VALUES (1); RETURN OLD; END$$;
    CREATE TRIGGER prune_test_refuse BEFORE DELETE ON pgboss.job FOR EACH ROW WHEN (OLD.name = '${name}') EXECUTE FUNCTION prune_test_refuse()`);
  try {
    await assert.rejects(pruneCompletedJobs(new Date(), { batch: 1, pauseMs: 0 }), /after 1 committed batches, 1 rows deleted: synthetic delete refusal/);
  } finally {
    await sql.unsafe("DROP TRIGGER prune_test_refuse ON pgboss.job; DROP FUNCTION prune_test_refuse(); DROP TABLE prune_test_seen");
  }

  // A fixed clock: the second batch would start at the deadline, so it does not.
  const ticks = [0, 0];
  const timed = await pruneCompletedJobs(new Date(), { batch: 1, budgetMs: 1000, pauseMs: 0, clock: () => ticks.shift() ?? 1000 });
  assert.deepEqual([timed.deleted, timed.batches, timed.stoppedBy, timed.remaining], [1, 1, "time", 1], "a run stops when its time is spent");
  const capped = await pruneCompletedJobs(new Date(), { batch: 1, batches: 1 });
  assert.deepEqual([capped.candidates, capped.deleted, capped.stoppedBy, capped.remaining], [1, 1, "limit", 0], "the candidate cap holds");
  const last = await pruneCompletedJobs(new Date());
  assert.deepEqual([last.deleted, last.stoppedBy, last.remaining], [0, "done", 0], "a further run removes nothing more");

  const left = new Set((await sql<{ id: string }[]>`SELECT id::text FROM pgboss.job WHERE name IN (${name},${shadow})`).map((row) => row.id));
  for (const key of ["old", "extra1", "extra2"]) assert.equal(left.has(ids[key]!), false, key);
  for (const key of ["recent", "dependent", "slot", "failed", "cancelled", "shadow", "waiting"]) assert.equal(left.has(ids[key]!), true, key);
  const [setting] = await sql<{ deletion_seconds: number }[]>`SELECT deletion_seconds FROM pgboss.queue WHERE name=${name}`;
  assert.equal(setting?.deletion_seconds, settingBefore, "the queue setting is unchanged");
  const deletionAfter = new Map(
    (await sql<{ id: string; deletion_seconds: number }[]>`SELECT id::text,deletion_seconds FROM pgboss.job WHERE name=${name}`).map((row) => [
      row.id,
      row.deletion_seconds,
    ]),
  );
  for (const row of deletionBefore) if (deletionAfter.has(row.id)) assert.equal(deletionAfter.get(row.id), row.deletion_seconds);
});
