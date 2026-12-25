import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { test } from "node:test";
import { parseDocument } from "yaml";
import { environmentProblems } from "@amp/backend/db";
import { webEnvironmentProblems } from "../../../apps/web/runtime-env.ts";
import { apiChildEnvironment, siteChildEnvironments } from "../api-harness.ts";
import { ROOT, stopSite } from "../lib.ts";
import { scratch, write } from "./helpers.ts";

const input = {
  PATH: "/test/bin",
  DATABASE_URL: "postgres://fixture@127.0.0.1:1/harness_test",
  SITE_URL: "http://127.0.0.1:3100",
  API_PORT: "0",
  PUBLIC_RATE_LIMIT_SECRET: "public-fixture-key",
  SESSION_SECRET: "session-fixture-key",
  ADMIN_PASSWORD: "admin-fixture-password",
  HTTP_PROXY: "PRIVATE_MARKER",
  https_proxy: "PRIVATE_MARKER",
  LLM_API_KEY: "PRIVATE_MARKER",
  DAJIALA_KEY: "PRIVATE_MARKER",
  AMP_CREDENTIALS_DIR: "PRIVATE_MARKER",
  DATABASE_URL_WORKER: "PRIVATE_MARKER",
  DEV_AUTH_ROLE: "PRIVATE_MARKER",
};
test("the unified API child keeps required fixture credentials without adopting model secrets", () => {
  const env = apiChildEnvironment(input);
  assert.equal(env.API_ROLE, "api");
  assert.equal(env.API_PORT, "0");
  assert.equal(env.DATABASE_URL, input.DATABASE_URL);
  assert.equal(env.MODEL_CALLS_ENABLED, "false");
  assert.ok(!Object.values(env).includes("PRIVATE_MARKER"));
  assert.deepEqual(environmentProblems("api", env), []);
  assert.equal(env.PUBLIC_RATE_LIMIT_SECRET, input.PUBLIC_RATE_LIMIT_SECRET);
  assert.equal(env.SESSION_SECRET, input.SESSION_SECRET);
  assert.equal(env.ADMIN_PASSWORD, input.ADMIN_PASSWORD);
  assert.equal(apiChildEnvironment({ DATABASE_URL: input.DATABASE_URL }).PUBLIC_RATE_LIMIT_SECRET, undefined);
  assert.equal(apiChildEnvironment({ ...input, NODE_ENV: "development" }).NODE_ENV, "development");
  assert.throws(() => apiChildEnvironment({ DATABASE_URL: "postgres://fixture@localhost/production" }), /DATABASE_URL/);
  for (const API_ROLE of ["public-api", "private-api", "PRIVATE_MARKER"])
    assert.throws(
      () => apiChildEnvironment({ ...input, API_ROLE }),
      (e: Error) => /API_ROLE/.test(e.message) && !e.message.includes("PRIVATE_MARKER"),
    );
});
test("the unified API and web fixture uses distinct local endpoints and never adopts caller auth material", () => {
  const envs = siteChildEnvironments({ ...input, API_BASE_URL: "http://127.0.0.1:3101", PRIVATE_API_BASE_URL: "http://127.0.0.1:3102" });
  assert.equal(envs.api.API_PORT, "3101");
  assert.equal(envs.api.API_ROLE, "api");
  assert.equal(envs.web.WEB_PORT, "3100");
  assert.equal(envs.web.PRIVATE_HOST, "private.localhost");
  assert.equal(envs.api.PRIVATE_HOST, envs.web.PRIVATE_HOST);
  assert.equal(envs.web.PRIVATE_API_BASE_URL, undefined);
  assert.notEqual(envs.api.SESSION_SECRET, input.SESSION_SECRET);
  assert.notEqual(envs.api.PUBLIC_RATE_LIMIT_SECRET, input.PUBLIC_RATE_LIMIT_SECRET);
  assert.deepEqual(webEnvironmentProblems(envs.web), []);
  assert.throws(() => siteChildEnvironments({ ...input, API_BASE_URL: input.SITE_URL }), /distinct/);
  const credentialed = new URL("http://localhost:3001");
  credentialed.username = "user";
  credentialed.password = "PRIVATE_MARKER";
  for (const value of ["PRIVATE_MARKER", "https://example.test", credentialed.href]) {
    assert.throws(
      () => siteChildEnvironments({ ...input, API_BASE_URL: value }),
      (error: Error) => !error.message.includes("PRIVATE_MARKER"),
    );
  }
});
test("cleanup waits for all three owned processes and kills a child that ignores termination", async (t) => {
  const children = [false, false, true].map((ignore) =>
    spawn(process.execPath, ["-e", `process.on('SIGTERM', () => ${ignore ? "{}" : "process.exit(0)"}); console.log('ready'); setInterval(() => {}, 1000);`], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: {},
    }),
  );
  t.after(() => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  await Promise.all(children.map((child) => new Promise<void>((resolve) => child.stdout!.once("data", () => resolve()))));
  // Long enough for the two children that exit on SIGTERM to do so on a busy machine; the one that ignores it is still killed when the wait runs out.
  await stopSite(children, 3000);
  assert.equal(children[0].exitCode, 0);
  assert.equal(children[1].exitCode, 0);
  assert.equal(children[2].signalCode, "SIGKILL");
});
test("Caddy startup strips only the optional configured port using safe Compose shell arguments", () => {
  const document = parseDocument(readFileSync(`${ROOT}/docker-compose.yml`, "utf8")).toJS();
  const [program, ...args] = document.services.caddy.command as string[];
  const dir = scratch();
  write(dir, { caddy: '#!/bin/sh\nprintf "%s\\n" "$PRIVATE_HOSTNAME"\n' });
  chmodSync(`${dir}/caddy`, 0o700);
  for (const [authority, expected] of [
    ["private.test", "private.test"],
    ["PRIVATE.test:8443", "PRIVATE.test"],
    ["[::1]", "[::1]"],
    ["[::1]:8443", "[::1]"],
    ["private.test:$(exit 9)", "private.test"],
  ]) {
    const result = spawnSync(
      program!,
      args.map((value) => value.replaceAll("$$", "$")),
      { env: { PATH: dir, PRIVATE_HOST: authority }, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});
