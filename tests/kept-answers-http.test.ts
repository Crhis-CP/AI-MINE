// The API gives a public answer again while nothing public has changed (apps/api/src/http/kept.ts), and never a moment
// longer: what is taken down is gone with the next request.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb } from "@amp/backend/db";
import { publicRoleFixture, publicServer } from "./public-role-fixture.ts";
after(closeDb);

test("an answer is given again until its content is taken down", { timeout: 60_000 }, async (t) => {
  const fixture = await publicRoleFixture(t);
  const { request } = await publicServer(t, fixture);
  const [row] = await fixture.admin`SELECT article_id FROM publications WHERE visibility='public' AND eligible AND selected AND visible_after<=now() LIMIT 1`;
  const id = row!.article_id as string;
  const [item, list, site] = [`/api/v3/items/${id}`, "/api/v3/feed", `/api/site/items/${id}`];
  const read = async (path: string, headers = {}) => {
    const response = await request(path, { headers });
    return { status: response.status, age: response.headers.get("age"), etag: response.headers.get("etag"), body: await response.text() };
  };
  for (const path of [item, list, site, "/feed.xml"]) {
    const [first, again] = [await read(path), await read(path)];
    assert.deepEqual([first.status, first.age, again.status, again.age], [200, null, 200, "0"], path);
    assert.equal(again.body, first.body, path);
    if (path === site) continue;
    assert.ok(first.etag, path);
    assert.deepEqual(await read(path, { "if-none-match": first.etag! }), { status: 304, age: "0", etag: first.etag, body: "" }, path);
  }
  // Whoever has it already and asks first is told so, and the whole answer is kept for the next.
  const { etag } = await read("/feed.xml");
  await fixture.admin`UPDATE publication.read_watermarks SET version=version+1 WHERE lane='news'`;
  assert.deepEqual(await read("/feed.xml", { "if-none-match": etag! }), { status: 304, age: null, etag, body: "" });
  const whole = await read("/feed.xml");
  assert.deepEqual([whole.status, whole.age, whole.body.includes(id)], [200, "0", true]);

  await fixture.admin`UPDATE publications SET visibility='withdrawn' WHERE article_id=${id}`;
  for (const path of [item, site]) assert.ok([404, 410].includes((await read(path)).status), path);
  for (const path of [list, "/feed.xml"]) assert.ok(!(await read(path)).body.includes(id), path);
});

test("readers are counted by their address; the web server's own readings are not refused", { timeout: 60_000 }, async (t) => {
  const { request } = await publicServer(t, await publicRoleFixture(t));
  const ask = async (headers: Record<string, string>, path = "/api/v3/version") => {
    let refused = 0;
    for (let i = 0; i < 31; i++)
      for (const { status, body } of await Promise.all(Array.from({ length: 20 }, () => request(path, { headers })))) {
        await body?.cancel();
        if (status === 429) refused++;
      }
    return refused;
  };
  assert.equal(await ask({ "x-forwarded-for": "203.0.113.7" }), 20);
  assert.equal(await ask({ "x-forwarded-for": "203.0.113.8" }, "/api/v%33/version"), 20, "written another way it is the same address");
  assert.equal(await ask({ "x-forwarded-for": "203.0.113.9" }, "/api/mcp"), 20);
  assert.equal(await ask({ "x-amp-ssr": "1" }), 0);
});

test("an address with a zero byte in it is refused as a bad one, not reported as our failure", { timeout: 60_000 }, async (t) => {
  const { request } = await publicServer(t, await publicRoleFixture(t));
  for (const path of ["/api/v3/items/%00", "/api/v3/feed?q=%00", "/api/site/items/a%00b"]) assert.equal((await request(path)).status, 400, path);
});
