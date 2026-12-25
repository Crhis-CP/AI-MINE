import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getBoss, QueueUnavailableError } from "@amp/backend/jobs/queue";
import { queueConnection } from "../packages/backend/src/db-bootstrap.ts";
import { privateProducerFixture as fixture, assertUnavailable, installSqlFailure } from "./private-producer-fixture.ts";

for (const reason of ["not_installed", "schema_mismatch", "queue_missing"] as const)
  test(`private producer reports ${reason} as 503 and recovers in the same process`, async (t) => {
    const f = await fixture(t);
    const connection = queueConnection();
    if (reason !== "not_installed") await f.install(reason !== "queue_missing");
    const [version] = reason === "schema_mismatch" ? await f.db`SELECT version FROM pgboss.version` : [];
    if (version) await f.db`UPDATE pgboss.version SET version = version - 1`;
    assert.equal((await f.app.inject({ url: "/api/health" })).statusCode, 200);
    assert.equal((await f.app.inject({ url: "/api/auth/options" })).statusCode, 200);
    const nonce = await f.app.inject({ url: "/api/auth/password-nonce" });
    const login = await f.app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: { cookie: String(nonce.headers["set-cookie"]).split(";")[0]! },
      payload: { login_name: "admin@local", login_nonce: nonce.json().token, password: f.password, return: "/admin" },
    });
    assert.equal(login.statusCode, 303);
    assert.ok(login.headers["set-cookie"]);
    if (reason === "not_installed") assert.equal((await f.db`SELECT to_regnamespace('pgboss') AS schema`)[0].schema, null);
    const responses = await Promise.all([f.request(), f.request()]);
    for (const response of responses) assertUnavailable(response, new QueueUnavailableError(reason).message);
    const error = f.error();
    assert.ok(error instanceof QueueUnavailableError);
    assert.equal(error.reason, reason);
    assert.equal(error.cause, undefined);
    if (reason === "not_installed") assert.equal((await f.db`SELECT to_regnamespace('pgboss') AS schema`)[0].schema, null);
    if (version) assert.equal((await f.db`SELECT version FROM pgboss.version`)[0].version, version.version - 1);
    if (reason === "queue_missing") assert.equal((await f.db`SELECT count(*)::int AS count FROM pgboss.queue WHERE name = ${f.queue}`)[0].count, 0);
    else {
      let clients = 1;
      for (let i = 0; i < 20 && clients; i++) {
        clients = (await f.db`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = ${f.database} AND application_name = 'amp-jobs'`)[0].count;
        if (clients) await delay(25);
      }
      assert.equal(clients, 0, "failed startup must close its pool before a retry");
    }
    if (version) await f.db`UPDATE pgboss.version SET version = ${version.version}`;
    else await f.install();
    const response = await f.request();
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(response.json().id);
    assert.equal(queueConnection(), connection, "recovery does not replace the private root");
    const producer = await getBoss();
    assert.deepEqual(producer.getWipData({ includeInternal: true }), []);
    assert.equal(producer.isMaintaining(), false);
    assert.equal(producer.isBamWorking(), false);
    assert.equal(producer.isCheckingSkew(), false);
    assert.equal((await f.db`SELECT state FROM pgboss.job WHERE id = ${response.json().id}`)[0].state, "created");
  });

test("stable singleton dedupe stays 200/null and unrelated SQL errors are not reclassified or retried", async (t) => {
  const f = await fixture(t);
  await f.install();
  const failure = await installSqlFailure(f);
  assert.ok((await f.request("duplicate")).json().id);
  const producer = await getBoss();
  const duplicate = await f.request("duplicate");
  assert.equal(duplicate.statusCode, 200);
  assert.equal(duplicate.json().id, null);
  const inTransaction = await f.request("duplicate", true);
  assert.equal(inTransaction.statusCode, 200);
  assert.equal(inTransaction.json().id, null);
  const response = await failure.request();
  assert.equal(response.statusCode, 500);
  assert.equal(response.json().code, "internal_error");
  assert.equal(response.json().detail, "服务暂时无法完成此操作，请稍后重试。");
  assert.equal(failure.attempts(), 1);
  assert.equal(await getBoss(), producer);
});
