import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { getBoss, stopBoss } from "@amp/backend/jobs/queue";
import { AdminNavigationCounts } from "@amp/contracts/http/private";
import { buildApp } from "../apps/api/src/app.ts";

const original = { admin: config.devAdmin, host: config.privateHost };
config.privateHost = "admin.private.test";
config.devAdmin = null;
await getBoss();
const app = await buildApp(),
  reader = await buildApp();
const read = (url: string) => app.inject({ url, headers: { "x-forwarded-host": config.privateHost! } });
after(async () => {
  config.devAdmin = original.admin;
  config.privateHost = original.host;
  await app.close();
  await reader.close();
  await stopBoss();
  await closeDb();
});

test("administrative reads require authentication and remain hidden without the admin Host", async () => {
  for (const url of ["/api/admin/nav-counts", "/api/admin/runs"]) {
    assert.equal((await read(url)).statusCode, 401);
    assert.equal((await reader.inject(url)).statusCode, 404);
  }
  config.devAdmin = { displayName: "Synthetic operator" };
  const counts = await read("/api/admin/nav-counts");
  assert.equal(counts.statusCode, 200, counts.body);
  assert.deepEqual(AdminNavigationCounts.parse(counts.json()), { feedback: 0, sources: 0, runs: 0 });
  const runs = await read("/api/admin/runs");
  assert.equal(runs.statusCode, 200, runs.body);
  assert.ok(Array.isArray(runs.json().jobs));
});
