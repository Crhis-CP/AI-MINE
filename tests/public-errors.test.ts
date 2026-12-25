import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { MCP_TOOL_NAMES } from "@amp/contracts/mcp";
import { buildApp } from "../apps/api/src/app.ts";

const app = await buildApp();
after(async () => {
  await app.close();
  await closeDb();
});

test("when a read fails, the public interfaces say to come back later and nothing of what went wrong", async (t) => {
  t.mock.method(console, "error", () => {});
  await sql`ALTER TABLE publications RENAME TO publications_away`;
  try {
    for (const url of ["/api/v1/items", "/api/v3/items"]) {
      const answer = await app.inject(url);
      assert.equal(answer.statusCode, 503, url);
      assert.doesNotMatch(answer.body, /relation|does not exist|SELECT/i, url);
    }
    const tool = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { host: "localhost", accept: "application/json, text/event-stream" },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: MCP_TOOL_NAMES.latest, arguments: {} } },
    });
    assert.equal(tool.statusCode, 200);
    assert.match(tool.body, /"isError":true/);
    assert.match(tool.body, /internal_error/);
    assert.doesNotMatch(tool.body, /relation|does not exist|SELECT/i);
  } finally {
    await sql`ALTER TABLE publications_away RENAME TO publications`;
  }
  assert.equal((await app.inject("/api/v1/items")).statusCode, 200);
});
