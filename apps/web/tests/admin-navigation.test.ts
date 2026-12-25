// The admin's side menu: a count that could not be read says so instead of looking like nothing to do.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom" });
after(() => server.close());
const { loader, NavCount } = await server.ssrLoadModule(fileURLToPath(new URL("../admin/routes/layout.tsx", import.meta.url)));

test("a failed count stays unknown in the loader and on its badge", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: unknown) =>
    String(url).endsWith("/api/admin/me") ? Response.json({ mustChangePassword: false }) : Response.json({ detail: "private-fixture-error" }, { status: 503 }),
  );
  const result = await loader({ request: new Request("https://private.invalid/admin/runs") });
  assert.equal(await result.counts, null);
  const badge = (value: unknown) => renderToStaticMarkup(createElement(NavCount, { value }));
  assert.match(badge(null), /待处理数量暂时无法读取/);
  assert.match(badge(null), /\?/);
  assert.equal(badge(0), "");
  assert.equal(badge(undefined), "");
  assert.match(badge(3), />3</);
  assert.ok(!badge(null).includes("private-fixture-error"));
});
