// A reader page is rendered once and given again while nothing public has changed (kept-pages.ts).
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get, IncomingMessage, ServerResponse } from "node:http";
import { type AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import { giveKeptPage } from "../kept-pages.ts";
import { startWeb } from "./web-server.ts";

test("a page is given again until something public changes, and only one that others may see", async (t) => {
  const state = { version: "a" as string | null, meta: true, reads: 0 };
  let asked = async () => {};
  const api = createServer(async (req, res) => {
    const path = new URL(req.url!, "http://fixture").pathname;
    const send = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (path === "/api/v3/version") await asked();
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
  // It says the same of itself, and that a cache on the way may keep it for what is left of its time.
  const own = /^(date|connection|keep-alive|transfer-encoding|content-length|age|cache-control)$/;
  const lasting = (headers: Record<string, string>) => Object.entries(headers).filter(([name]) => !own.test(name));
  assert.deepEqual([lasting(again.headers), again.headers.age], [lasting(first.headers), "0"]);
  const shared = ({ headers }: typeof first) => Number(/^public,.* s-maxage=(\d+)/.exec(headers["cache-control"]!)?.[1]);
  assert.ok(shared(again) < shared(first), `${shared(first)}, then ${shared(again)}`);

  // Another address, its data for a page already open, and HEAD are answered on their own.
  for (const [path, init] of [["/en/more"], ["/more?x=1"], ["/more.data"], ["/more", { method: "HEAD" }]] as Array<[string, RequestInit?]>)
    assert.ok((await read(path, init)).made, path);

  // A file of a release that is gone is refused in a word: no page is rendered for it.
  const gone = await read("/assets/app-1a2b3c4d.js");
  assert.deepEqual([gone.status, gone.made], [404, false]);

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

  // A reader who leaves while it is asked whether the page still holds leaves it to the next.
  state.version = "f";
  const leaving = get(`${web.origin}/more`).on("error", () => {});
  const left = new Promise<void>((resolve) => {
    asked = async () => {
      leaving.destroy();
      // The web server hears of it before the answer.
      await new Promise((later) => setTimeout(later, 100));
      asked = async () => {};
      resolve();
    };
  });
  await left;
  const next = await read("/more", { signal: AbortSignal.timeout(5_000) });
  assert.deepEqual([next.status, next.made], [200, true]);
});

test("others wait for a page to be made, never for how fast the first reader takes it", async (t) => {
  const api = createServer((_, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"content_version":"a"}')).listen(0, "127.0.0.1");
  await once(api, "listening");
  const before = process.env.API_BASE_URL;
  process.env.API_BASE_URL = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  t.after(() => {
    if (before === undefined) delete process.env.API_BASE_URL;
    else process.env.API_BASE_URL = before;
    api.closeAllConnections();
    api.close();
  });
  // Neither is connected to anything, so nothing written to them ever goes out.
  const [slow, other] = [0, 1].map(() => new ServerResponse(new IncomingMessage(new Socket())));
  assert.equal(await giveKeptPage("/slow", slow!), false);
  slow!.setHeader("Cache-Control", "public, max-age=0, s-maxage=60");
  assert.equal(slow!.write("x".repeat(1_000_000)), true, "whoever writes the page does not wait for the reader");
  slow!.end();
  assert.equal(await giveKeptPage("/slow", other!), true);
});
