import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import type { Db } from "@amp/backend/db";

import { createTestDatabase, resourcePrefix } from "./test-resources.ts";

let serial = 0;
/** No imports of backend configuration, environment changes, connections or child processes until called. */
export async function privateProducerFixture(t: TestContext) {
  const url = new URL(process.env.DATABASE_URL ?? "postgres://unset/unset");
  assert.match(url.pathname, /_(test|ci)$/, "Private producer tests require an isolated DATABASE_URL");
  process.env.AMP_CREDENTIALS_DIR = "/nonexistent-test-credentials";
  process.env.SESSION_SECRET = "test-session-secret-0123456789";
  const { createDatabaseAccess } = await import("@amp/backend/db");
  const { config } = await import("@amp/backend/config");
  const databaseModule = await import("@amp/backend/db");
  const { closeDb, initializeDb } = databaseModule;
  const { enqueue, stopBoss } = await import("@amp/backend/jobs/queue");
  const { buildApp } = await import("./site-app.ts");
  const { adminHandler } = await import("../apps/api/src/routes/admin-auth.ts");
  assert.equal(config.credentialsDir, "/nonexistent-test-credentials");
  const password = "test-private-password-012345";
  config.adminPassword = password;
  config.devAdmin = { displayName: "Private producer fixture" };
  const access = createDatabaseAccess("test", { DATABASE_URL: url.toString() }, () => {});
  const control = access.dbFor("worker");
  const database = `${resourcePrefix(`private_producer_${process.pid}_${++serial}`)}_test`;
  const queue = `fixture.private-${serial}`;
  let created = false;
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let dbAccess: ReturnType<typeof createDatabaseAccess> | undefined;
  t.after(async () => {
    const errors: unknown[] = [];
    for (const cleanup of [
      () => app?.close(),
      stopBoss,
      closeDb,
      () => dbAccess?.close(),
      () => created && control`DROP DATABASE ${control(database)} WITH (FORCE)`,
      () => access.close(),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Private producer fixture cleanup failed");
  });
  await createTestDatabase(control, database);
  created = true;
  url.pathname = `/${database}`;
  const env = {
    PATH: process.env.PATH,
    DATABASE_URL: url.toString(),
    NODE_ENV: "test",
    MODEL_CALLS_ENABLED: "false",
    COLLECT_ENABLED: "false",
    FEISHU_CONTENT_PUSH_ENABLED: "false",
    INDEXNOW_SUBMIT_ENABLED: "false",
    AMP_CREDENTIALS_DIR: "/nonexistent-test-credentials",
  };
  const run = promisify(execFile);
  dbAccess = createDatabaseAccess("test", { DATABASE_URL: url.toString() }, () => {});
  const db = dbAccess.dbFor("worker");
  await run(process.execPath, ["scripts/migrate.ts"], { env, timeout: 30_000 });
  await stopBoss();
  await closeDb();
  await initializeDb("private-api", { DATABASE_URL: url.toString(), DATABASE_POOL_MAX: "1" });
  app = await buildApp();
  let lastError: unknown;
  app.post(
    "/api/admin/private-producer-fixture",
    adminHandler(async (req) => {
      try {
        const { key, transaction } = req.body as { key?: string; transaction?: boolean };
        const send = (tx?: Db) => enqueue(queue, { fixture: true }, key ? { singletonKey: key } : {}, tx);
        return { id: transaction ? await databaseModule.sql.begin(send) : await send() };
      } catch (error) {
        lastError = error;
        throw error;
      }
    }),
  );
  const install = (withQueue = true) =>
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { initializeDb, closeDb } from '@amp/backend/db';
    import { getBoss, stopBoss } from '@amp/backend/jobs/queue';
    await initializeDb('worker');
    try {
      const boss = await getBoss();
      if (process.env.FIXTURE_QUEUE) await boss.createQueue(process.env.FIXTURE_QUEUE, { policy: "short" });
    } finally { await stopBoss(); await closeDb(); }
  `,
      ],
      {
        env: { ...env, ...(withQueue ? { FIXTURE_QUEUE: queue } : {}) },
        timeout: 30_000,
      },
    );
  return {
    app,
    db,
    database,
    queue,
    install,
    password,
    error: () => lastError,
    request: (key?: string, transaction = false) =>
      app!.inject({ method: "POST", url: "/api/admin/private-producer-fixture", headers: { "x-csrf-token": "dev" }, payload: { key, transaction } }),
  };
}

/** Force one unrelated SQL failure through the original handler and count actual execution attempts. */
export async function installSqlFailure(f: Awaited<ReturnType<typeof privateProducerFixture>>) {
  const { enqueue } = await import("@amp/backend/jobs/queue");
  const { adminHandler } = await import("../apps/api/src/routes/admin-auth.ts");
  let attempts = 0;
  f.app.post(
    "/api/admin/unrelated-sql-fixture",
    adminHandler(async () =>
      f.db.begin(async (tx) => {
        const broken = new Proxy(tx, {
          get(target, key) {
            if (key === "unsafe")
              return () => {
                attempts++;
                return target.unsafe("SELECT * FROM unrelated_missing_fixture");
              };
            return Reflect.get(target, key, target);
          },
        });
        return enqueue(f.queue, {}, {}, broken);
      }),
    ),
  );
  return {
    attempts: () => attempts,
    request: () => f.app.inject({ method: "POST", url: "/api/admin/unrelated-sql-fixture", headers: { "x-csrf-token": "dev" }, payload: {} }),
  };
}

/** Shared HTTP contract assertion; no dependency on a not-yet-merged queue exception type. */
export function assertUnavailable(
  response: { statusCode: number; headers: Record<string, unknown>; body: string; json(): { code: string; retryAfter: number; detail: string } },
  detail: string,
) {
  assert.equal(response.statusCode, 503, response.body);
  assert.equal(response.headers["retry-after"], "30");
  assert.equal(response.json().code, "temporarily_unavailable");
  assert.equal(response.json().retryAfter, 30);
  assert.equal(response.json().detail, detail);
  assert.doesNotMatch(response.body, /pgboss|42P01|23514/);
}
