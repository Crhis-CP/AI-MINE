import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { registerMcp } from "../apps/api/src/routes/mcp.ts";

test("MCP answers only its own hosts, and browsers only from its own origins", async (t) => {
  const app = Fastify();
  registerMcp(app);
  t.after(() => app.close());
  const ping = (host: string, origin?: string) =>
    app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { host, accept: "application/json, text/event-stream", ...(origin ? { origin } : {}) },
      payload: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
  for (const host of ["localhost", "LOCALHOST:8080", "127.0.0.1", "[::1]:3000"]) assert.equal((await ping(host)).statusCode, 200, host);
  for (const host of ["other.example.invalid", "user@localhost", "localhost:80,other.invalid", "localhost/path"])
    assert.equal((await ping(host)).statusCode, 421, host);
  const browser = await ping("localhost", "http://localhost:3000");
  assert.equal(browser.statusCode, 200);
  assert.equal(browser.headers["access-control-allow-origin"], "http://localhost:3000");
  const preflight = (origin: string) => app.inject({ method: "OPTIONS", url: "/api/mcp", headers: { origin } });
  const allowed = await preflight("http://localhost:3000");
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["access-control-allow-origin"], "http://localhost:3000");
  for (const origin of ["https://other.example.invalid", "not an address"]) {
    assert.equal((await ping("localhost", origin)).statusCode, 403, origin);
    assert.equal((await preflight(origin)).statusCode, 403, origin);
  }
});
