// A reader page is rendered once and given again while nothing public has changed (kept-pages.ts).
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { startWeb } from "./web-server.ts";

test("a page is given again until something public changes, and only one that others may see", async (t) => {
  const state = { version: "a" as string | null, meta: true, reads: 0 };
  const api = createServer((req, res) => {
    const path = new URL(req.url!, "http://fixture").pathname;
    const send = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/api/v3/version") return state.version === null ? send({}, 503) : send({ content_version: state.version });
    state.reads++;
    if (path === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
    if (path === "/api/site/meta" && state.meta) return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
    send({ code: "unavailable" }, 503);
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "kept-pages-test" });
  t.after(async () => {
    await web.stop();
    api.closeAllConnections();
    api.close();
  });
  /** Whether the page was rendered for this request. */
  const read = async (path: string, init: RequestInit = {}) => {
    const before = state.reads;
    const response = await fetch(web.origin + path, init);
    const body = await response.text();
    return { made: state.reads > before, body, headers: Object.fromEntries(response.headers), status: response.status };
  };

  const first = await read("/more");
  const again = await read("/more");
  assert.deepEqual([first.status, first.made, again.status, again.made], [200, true, 200, false]);
  assert.equal(again.body, first.body);
  // It says the same of itself, and how old it is.
  const own = /^(date|connection|keep-alive|transfer-encoding|content-length|age)$/;
  const lasting = (headers: Record<string, string>) => Object.entries(headers).filter(([name]) => !own.test(name));
  assert.deepEqual([lasting(again.headers), again.headers.age], [lasting(first.headers), "0"]);

  // Another address, its data for a page already open, and HEAD are answered on their own.
  for (const [path, init] of [["/en/more"], ["/more?x=1"], ["/more.data"], ["/more", { method: "HEAD" }]] as Array<[string, RequestInit?]>)
    assert.ok((await read(path, init)).made, path);

  state.version = "b";
  assert.ok((await read("/more")).made, "something public changed");
  assert.ok(!(await read("/more")).made);
  state.version = null;
  assert.deepEqual([(await read("/more")).made, (await read("/more")).made], [true, true], "the API does not say where it stands");

  // A page with something missing is for the one reader alone.
  Object.assign(state, { version: "c", meta: false });
  const short = await read("/more");
  assert.match(short.headers["cache-control"]!, /no-store/);
  state.meta = true;
  assert.ok((await read("/more")).made);
  assert.ok(!(await read("/more")).made);

  // Ten readers at one moment, one rendering.
  state.version = "d";
  const reads = state.reads;
  const one = (await read("/more")).made && state.reads - reads;
  state.version = "e";
  const before = state.reads;
  const pages = await Promise.all(Array.from({ length: 10 }, () => fetch(`${web.origin}/more`).then((response) => response.text())));
  assert.equal(new Set(pages).size, 1);
  assert.equal(state.reads - before, one);
});
