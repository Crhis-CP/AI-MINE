import { DeliveryIssue } from "../../packages/contracts/src/http/private.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { schemas as privateSchemas } from "@amp/contracts/http/private";
import type { PoolResponse, FeedItemSummary, ItemSummary, SourceRef } from "../../packages/contracts/src/site.ts";
import { apiFetch } from "../../apps/web/app/lib/http.ts";
import { ApiError, contractResult } from "../../apps/web/app/lib/api.server.ts";

const stats = { sources: 2, heatOnlySources: 1, items: 3, selected: 1, dailies: 0, sourceKinds: { rss: 2 }, day: { collected: 1, selected: 0 } };
const pool: PoolResponse = {
  filters: { channel: "all", category: null, tag: null, topic: null, q: null, tab: "time" },
  items: [
    {
      id: "contract-item",
      title: "契约条目",
      summary: null,
      reason: null,
      source: { name: "合成来源" },
      publishedAt: null,
      timelineAt: "2026-10-04T00:00:00.000Z",
      category: null,
      tags: [],
      score: null,
      selected: false,
      channel: "news",
    },
  ],
  page: 1,
  pageCount: 1,
  total: 1,
  todayCount: 1,
  freshness: "2026-10-04T00:00:00.000Z",
  generatedAt: "2026-10-04T00:00:00.000Z",
};
const timeline = publicSchemas.TimelineResponse.parse(JSON.parse(readFileSync(new URL("./tests/fixtures/timeline-response.json", import.meta.url), "utf8")));
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type PriorFeed = Pick<
  ItemSummary,
  "id" | "title" | "summary" | "reason" | "publishedAt" | "timelineAt" | "category" | "tags" | "score" | "selected" | "channel"
> & { source: Pick<SourceRef, "name"> };
const shapeProof: Same<FeedItemSummary, PriorFeed> = true;
void shapeProof;
if (process.argv.includes("--routes")) {
  const state = globalThis as typeof globalThis & {
    contractStats: unknown;
    contractPool: unknown;
    poolMode: string;
    poolQueries: unknown[];
    contractTimeline: unknown;
    timelineQueries: unknown[];
    timelineError: Error;
  };
  state.contractStats = stats;
  state.contractPool = { ...pool, generatedAt: new Date(pool.generatedAt) };
  state.poolMode = "ok";
  state.poolQueries = [];
  state.contractTimeline = timeline;
  state.timelineQueries = [];
  const { InvalidCursorError } = await import("@amp/backend/lib/cursor");
  state.timelineError = new InvalidCursorError("fixture cursor");
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "@amp/backend/admin/auth")
        return {
          url:
            "data:text/javascript," +
            encodeURIComponent(
              `export * from "${new URL("../../packages/backend/src/admin/auth.ts", import.meta.url).href}"; export async function passwordLoginAvailable(){return false;}`,
            ),
          shortCircuit: true,
        };
      if (specifier === "@amp/backend/site/stats")
        return {
          url:
            "data:text/javascript," +
            encodeURIComponent(
              `export * from "${new URL("../../packages/backend/src/site/stats.ts", import.meta.url).href}"; export async function loadSiteStats(){return globalThis.contractStats};export async function loadMetalPrices(){}`,
            ),
          shortCircuit: true,
        };
      if (specifier === "@amp/backend/events/hot-read")
        return {
          url: "data:text/javascript,export async function loadHotStrip(){return globalThis.contractTimeline.hot};export async function hotSearchLinks(){return []}",
          shortCircuit: true,
        };
      if (specifier === "@amp/backend/publication/topics")
        return {
          url:
            "data:text/javascript," +
            encodeURIComponent(
              `export * from "${new URL("../../packages/backend/src/publication/topics.ts", import.meta.url).href}";export async function topicBrowseLinks(){return [{slug:"copper",name:"铜",group:"field"}]}`,
            ),
          shortCircuit: true,
        };
      if (specifier === "@amp/backend/publication/timeline")
        return {
          url:
            "data:text/javascript," +
            encodeURIComponent(`
            export * from "${new URL("../../packages/backend/src/publication/timeline.ts", import.meta.url).href}";
            export async function loadTimeline(query) {
              globalThis.timelineQueries.push(query);
              if (query.cursor === "invalid") throw globalThis.timelineError;
              const { hot, generatedAt, ...data } = globalThis.contractTimeline;
              return data;
            }`),
          shortCircuit: true,
        };
      if (specifier === "@amp/backend/publication/pool")
        return {
          url:
            "data:text/javascript," +
            encodeURIComponent(`
          export class SearchBusyError extends Error { retryAfter = 17; }
          export async function loadPool(query) {
            globalThis.poolQueries.push(query);
            if (globalThis.poolMode === "busy") throw new SearchBusyError();
            return globalThis.contractPool;
          }`),
          shortCircuit: true,
        };
      return next(specifier, context);
    },
  });
  const { buildApp } = await import("../../apps/api/src/app.ts");
  const app = await buildApp();
  const privateApp = await buildApp();
  try {
    const navigation = await app.inject("/api/site/search/suggestions");
    assert.equal(navigation.statusCode, 200);
    assert.deepEqual(publicSchemas.SearchSuggestions.parse(navigation.json()), { topics: [{ slug: "copper", name: "铜", group: "field" }], hot: [] });
    const first = await app.inject("/api/site/stats");
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.json(), stats);
    assert.equal(first.body, JSON.stringify(stats));
    const unchanged = await app.inject({ url: "/api/site/stats", headers: { "if-none-match": first.headers.etag! } });
    assert.equal(unchanged.statusCode, 304);
    assert.equal(unchanged.body, "");
    state.contractStats = { ...stats, sources: "wrong" };
    const invalid = await app.inject("/api/site/stats");
    assert.equal(invalid.statusCode, 503);
    assert.equal(invalid.headers["content-type"], "application/problem+json");
    assert.equal(publicSchemas.Problem.parse(invalid.json()).code, "temporarily_unavailable");
    const listing = await app.inject("/api/site/pool?page=2&page=9&channel=all&ignored=yes");
    assert.equal(listing.statusCode, 200);
    assert.equal(listing.body, JSON.stringify(state.contractPool), "validation does not reserialize or strip the original wire bytes");
    assert.equal(listing.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(listing.headers["cache-control"], "public, max-age=60, s-maxage=60");
    assert.deepEqual(state.poolQueries[0], { channel: "all", category: null, tag: null, topic: null, topicTags: null, q: null, tab: "time", page: 2 });
    state.contractPool = { ...pool, generatedAt: "2026-10-04T00:01:00.000Z" };
    const pool304 = await app.inject({ url: "/api/site/pool", headers: { "if-none-match": listing.headers.etag! } });
    assert.equal(pool304.statusCode, 304);
    assert.equal(pool304.body, "");
    state.contractPool = { ...pool, generatedAt: "invalid-date" };
    const badConditional = await app.inject({ url: "/api/site/pool", headers: { "if-none-match": listing.headers.etag! } });
    assert.equal(badConditional.statusCode, 503, "an unchanged ETag cannot bypass wire validation");
    const badQuery = await app.inject("/api/site/pool?category=not-a-key");
    assert.equal(badQuery.statusCode, 400);
    assert.equal(badQuery.headers["content-type"], "application/problem+json");
    state.contractPool = { ...pool, items: [{ ...pool.items[0], score: "wrong" }] };
    const badPool = await app.inject("/api/site/pool");
    assert.equal(badPool.statusCode, 503);
    assert.equal(badPool.headers["content-type"], "application/problem+json");
    const soon = new Date(Date.now() + 20_000).toISOString();
    state.contractTimeline = { ...timeline, refreshAt: soon };
    const tl = await app.inject("/api/site/timeline?limit=2&limit=9&ignored=yes");
    assert.equal(tl.statusCode, 200);
    const { hot, generatedAt: _generatedAt, ...content } = timeline;
    assert.equal(tl.body, JSON.stringify({ ...content, refreshAt: soon, hot, generatedAt: tl.json().generatedAt }));
    assert.equal(tl.headers["content-type"], "application/json; charset=utf-8");
    assert.ok(Number(String(tl.headers["x-accel-expires"]).slice(1)) <= Math.floor(Date.parse(soon) / 1000));
    assert.deepEqual(state.timelineQueries[0], { channel: "all", category: null, tag: null, topic: null, topicTags: null, cursor: null, limit: 2 });
    const tl304 = await app.inject({ url: "/api/site/timeline?limit=2", headers: { "if-none-match": tl.headers.etag! } });
    assert.equal(tl304.statusCode, 304);
    assert.equal(tl304.body, "");
    state.contractTimeline = { ...timeline, refreshAt: soon, cards: [{ ...timeline.cards[0], item: { ...timeline.cards[0]!.item, score: "wrong" } }] };
    const tlInvalid = await app.inject({ url: "/api/site/timeline", headers: { "if-none-match": tl.headers.etag! } });
    assert.equal(tlInvalid.statusCode, 503);
    assert.equal(tlInvalid.headers["content-type"], "application/problem+json");
    state.contractTimeline = { ...timeline, cards: [], dayCounts: {}, hot: null, nextCursor: null };
    assert.deepEqual(publicSchemas.TimelineResponse.parse((await app.inject("/api/site/timeline")).json()).cards, []);
    const cursorError = await app.inject("/api/site/timeline?cursor=invalid");
    assert.equal(cursorError.statusCode, 400);
    assert.equal(cursorError.json().code, "invalid_cursor");
    assert.equal((await app.inject("/api/site/timeline?category=unapproved")).statusCode, 400);
    const timelineOnAdminHost = await privateApp.inject({ url: "/api/site/timeline", headers: { "x-forwarded-host": "private.invalid" } });
    assert.equal(timelineOnAdminHost.statusCode, 200);
    assert.deepEqual(publicSchemas.TimelineResponse.parse(timelineOnAdminHost.json()).cards, []);
    state.poolMode = "busy";
    const busyPool = await app.inject("/api/site/pool");
    assert.equal(busyPool.statusCode, 503);
    assert.equal(busyPool.headers["retry-after"], "17");
    const busyPoolOnAdminHost = await privateApp.inject({ url: "/api/site/pool", headers: { "x-forwarded-host": "private.invalid" } });
    assert.equal(busyPoolOnAdminHost.statusCode, 503);
    assert.equal(busyPoolOnAdminHost.headers["retry-after"], "17");
    assert.equal((await app.inject("/api/auth/options")).statusCode, 404);
    const denied = await privateApp.inject("/api/auth/options");
    assert.equal(denied.statusCode, 404);
    assert.equal(denied.headers["content-type"], "application/problem+json");
    const options = await privateApp.inject({ url: "/api/auth/options", headers: { "x-forwarded-host": "private.invalid" } });
    assert.equal(options.statusCode, 200);
    assert.deepEqual(privateSchemas.LoginOptions.parse(options.json()), { password: false, feishu: false });
  } finally {
    await Promise.all([app.close(), privateApp.close()]);
  }
} else {
  // Contract regressions are part of both quick and full verification, including new files.
  const contractTests = new URL("../../packages/contracts/tests/", import.meta.url);
  for (const file of readdirSync(contractTests)
    .filter((file) => file.endsWith(".test.ts"))
    .sort())
    await import(new URL(file, contractTests).href);
  test("existing stats, pool, timeline and private options routes retain wire, query, ETag and host behavior", () => {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--routes"], {
      env: {
        NODE_ENV: "test",
        LOG_LEVEL: "silent",
        PRIVATE_HOST: "private.invalid",
        MODEL_CALLS_ENABLED: "false",
        AMP_CREDENTIALS_DIR: "/nonexistent/amp-contract-tests",
      },
      stdio: "pipe",
    });
  });
  test("native public HTTP validates values and preserves HTTP errors and cancellation", async (t) => {
    const controller = new AbortController();
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      assert.equal(new URL(request.url).pathname, "/api/site/stats");
      request.signal.throwIfAborted();
      return Response.json(stats);
    });
    const result = await apiFetch("/api/site/stats", { baseUrl: "https://fixture.invalid", signal: controller.signal });
    assert.deepEqual(await contractResult(result, publicSchemas.SiteStats), stats);
    await assert.rejects(contractResult(Response.json({ ...stats, items: null }), publicSchemas.SiteStats));
    await assert.rejects(
      contractResult(Response.json({ code: "temporarily_unavailable" }, { status: 503, headers: { "retry-after": "30" } }), publicSchemas.SiteStats),
      (error) => error instanceof ApiError && error.status === 503 && error.retryAfter === 30,
    );
    controller.abort();
    await assert.rejects(apiFetch("/api/site/stats", { baseUrl: "https://fixture.invalid", signal: controller.signal }), { name: "AbortError" });
  });
  test("pool HTTP transport enforces nullable DTO and preserves serialized query/cancellation", async (t) => {
    const controller = new AbortController();
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      assert.equal(new URL(request.url).pathname, "/api/site/pool");
      assert.equal(new URL(request.url).searchParams.get("page"), "2");
      request.signal.throwIfAborted();
      return Response.json(pool);
    });
    const response = await apiFetch("/api/site/pool", { baseUrl: "https://fixture.invalid", params: { query: { page: 2 } }, signal: controller.signal });
    assert.deepEqual(await contractResult(response, publicSchemas.PoolResponse), pool);
    for (const item of [
      { ...pool.items[0], category: "unapproved" },
      { ...pool.items[0], summary: undefined },
    ]) {
      assert.throws(() => publicSchemas.PoolResponse.parse({ ...pool, items: [item] }));
    }
    controller.abort();
    await assert.rejects(apiFetch("/api/site/pool", { baseUrl: "https://fixture.invalid", params: { query: { page: 2 } }, signal: controller.signal }), {
      name: "AbortError",
    });
  });
  test("timeline HTTP transport preserves opaque cursors and validates nullable nested cards", async (t) => {
    const controller = new AbortController();
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      assert.equal(new URL(request.url).searchParams.get("cursor"), timeline.nextCursor);
      request.signal.throwIfAborted();
      return Response.json(timeline);
    });
    const query = { cursor: timeline.nextCursor!, limit: 2 };
    const result = await apiFetch("/api/site/timeline", { baseUrl: "https://fixture.invalid", params: { query }, signal: controller.signal });
    assert.deepEqual(await contractResult(result, publicSchemas.TimelineResponse), timeline);
    for (const invalid of [
      { ...timeline, refreshAt: "not-a-date" },
      { ...timeline, dayCounts: [] },
      { ...timeline, cards: [{ ...timeline.cards[0], group: {} }] },
    ])
      assert.throws(() => publicSchemas.TimelineResponse.parse(invalid));
    controller.abort();
    await assert.rejects(apiFetch("/api/site/timeline", { baseUrl: "https://fixture.invalid", params: { query }, signal: controller.signal }), {
      name: "AbortError",
    });
  });
  test("generated document components remain private to their entry", () => {
    for (const [audience, routes, absent] of [
      [
        "public",
        [
          "/api/site/content-version",
          "/api/site/information",
          "/api/site/items/saved",
          "/api/site/jurisdictions",
          "/api/site/meta",
          "/api/site/metal-prices",
          "/api/site/news-map",
          "/api/site/policies",
          "/api/site/policies/reports",
          "/api/site/policies/reports/{id}",
          "/api/site/policies/scope",
          "/api/site/policies/{id}",
          "/api/site/policies/{id}/compare",
          "/api/site/policies/{id}/history",
          "/api/site/policies/{id}/reading",
          "/api/site/policy-threads/{id}",
          "/api/site/pool",
          "/api/site/report-groups/{reportGroupId}/reports",
          "/api/site/search/suggestions",
          "/api/site/stats",
          "/api/site/stories/{publicId}/followups",
          "/api/site/timeline",
          "/api/site/topics",
          "/api/site/topics/{slug}",
          "/api/v1/agent",
          "/api/v1/agent/brief",
          "/api/v1/agent/daily",
          "/api/v1/agent/daily/{date}",
          "/api/v1/agent/hot",
          "/api/v1/agent/latest",
          "/api/v1/agent/monthly",
          "/api/v1/agent/monthly/{month}",
          "/api/v1/agent/search",
          "/api/v1/agent/stories/{publicId}",
          "/api/v1/agent/weekly",
          "/api/v1/agent/weekly/{week}",
          "/api/v1/policies",
          "/api/v1/policies/{id}",
          "/api/v1/policies/{id}/history",
          "/api/v3/brief",
          "/api/v3/changelog",
          "/api/v3/events",
          "/api/v3/events/{id}",
          "/api/v3/facts/{id}/reports",
          "/api/v3/featured/changes",
          "/api/v3/featured/snapshot",
          "/api/v3/feed",
          "/api/v3/freshness",
          "/api/v3/hot",
          "/api/v3/items",
          "/api/v3/items/{id}",
          "/api/v3/items/{id}/reading",
          "/api/v3/jurisdictions",
          "/api/v3/milestones",
          "/api/v3/news-map",
          "/api/v3/policies",
          "/api/v3/policies/changes",
          "/api/v3/policies/dates",
          "/api/v3/policies/documents",
          "/api/v3/policies/progress",
          "/api/v3/policies/reports",
          "/api/v3/policies/reports/{id}",
          "/api/v3/policies/rule-sets",
          "/api/v3/policies/rule-sets/{id}",
          "/api/v3/policies/scope",
          "/api/v3/policies/{id}",
          "/api/v3/policies/{id}/brief",
          "/api/v3/policies/{id}/history",
          "/api/v3/policies/{id}/reading",
          "/api/v3/policy-threads/{id}",
          "/api/v3/report-groups/{id}/reports",
          "/api/v3/reports",
          "/api/v3/reports/{id}",
          "/api/v3/saved",
          "/api/v3/stories",
          "/api/v3/stories/{id}",
          "/api/v3/stories/{id}/developments",
          "/api/v3/stories/{id}/followups",
          "/api/v3/timeline",
          "/api/v3/topics",
          "/api/v3/topics/{id}",
          "/api/v3/version",
        ],
        "LoginOptions",
      ],
      [
        "private",
        [
          "/api/admin/account",
          "/api/admin/account/password",
          "/api/admin/accounts",
          "/api/admin/accounts/{id}/actions",
          "/api/admin/auto-update",
          "/api/admin/auto-update/actions",
          "/api/admin/breakers/{id}/recover",
          "/api/admin/content/{id}/date",
          "/api/admin/content/{id}/date-preview",
          "/api/admin/content/{id}/rerun",
          "/api/admin/feedback-bans",
          "/api/admin/feedback/{id}/ban-email",
          "/api/admin/lane-controls",
          "/api/admin/lane-controls/actions",
          "/api/admin/model-connection-tests/{id}",
          "/api/admin/model-connections",
          "/api/admin/model-connections/{id}",
          "/api/admin/model-connections/{id}/disable",
          "/api/admin/model-connections/{id}/test",
          "/api/admin/model-fallbacks",
          "/api/admin/model-fallbacks/{capability}",
          "/api/admin/model-routes/{capability}",
          "/api/admin/nav-counts",
          "/api/admin/notify-target-scopes",
          "/api/admin/notify-targets/{key}/scope",
          "/api/admin/overview",
          "/api/admin/policies",
          "/api/admin/policies/{id}/publication",
          "/api/admin/receipts/{id}/release",
          "/api/admin/reports",
          "/api/admin/reports/{kind}/{key}/reconcile",
          "/api/admin/runs",
          "/api/admin/selectbench/control",
          "/api/admin/selectbench/holdout-confirm",
          "/api/admin/selectbench/prefilter-audit",
          "/api/admin/selectbench/prefilter-audit/{articleId}",
          "/api/admin/selectbench/samples",
          "/api/admin/selectbench/samples/{datasetId}/{caseId}",
          "/api/admin/selectbench/standard-review",
          "/api/admin/selectbench/standards",
          "/api/admin/selectbench/swipe",
          "/api/admin/selectbench/swipe/{day}/{articleId}",
          "/api/admin/selectbench/{id}/evidence",
          "/api/admin/site",
          "/api/admin/source-coverage",
          "/api/admin/source-targets",
          "/api/admin/source-targets/export",
          "/api/admin/sources",
          "/api/admin/sources/{id}",
          "/api/admin/sources/{id}/archive",
          "/api/admin/usage-config",
          "/api/admin/usage-prices",
          "/api/admin/usage-protection",
          "/api/admin/usage/reports",
          "/api/admin/usage/reports/{month}",
          "/api/admin/visits",
          "/api/admin/withdrawals/actions",
          "/api/admin/withdrawals/preview",
          "/api/auth/options",
          "/api/auth/password-nonce",
        ],
        "PoolResponse",
      ],
    ] as const) {
      const json = readFileSync(new URL(`../../reference/contracts/${audience}.openapi.json`, import.meta.url), "utf8");
      const doc = JSON.parse(json);
      assert.equal(doc.openapi, "3.1.0");
      assert.deepEqual(Object.keys(doc.paths), routes);
      assert.ok(!json.includes(absent));
      if (audience === "public") {
        for (const path of ["/api/site/pool", "/api/v3/items", "/api/v3/events"]) {
          for (const name of ["on", "from", "to"]) {
            const parameter = doc.paths[path].get.parameters.find((entry: { name: string }) => entry.name === name);
            assert.match(parameter.description, /时间线的北京自然日/);
          }
        }
      }
      if (audience === "public")
        for (const route of routes.filter((path) => path.startsWith("/api/v1/agent")))
          assert.deepEqual(Object.keys(doc.paths[route].get.responses["200"].content), ["text/markdown"]);
      for (const route of routes)
        for (const [status, response] of Object.entries((doc.paths[route].get ?? doc.paths[route].post ?? doc.paths[route].put).responses)) {
          if (Number(status) >= 400)
            assert.deepEqual(Object.keys((response as { content: object }).content), [
              route.startsWith("/api/v3/") ? "application/json" : "application/problem+json",
            ]);
        }
    }
    const publicV3 = JSON.parse(readFileSync(new URL("../../reference/contracts/v3.openapi.json", import.meta.url), "utf8"));
    assert.ok(Object.keys(publicV3.paths).every((path) => path.startsWith("/api/v3/")));
    assert.match(publicV3.paths["/api/v3/items"].get.parameters.find((entry: { name: string }) => entry.name === "on").description, /来源日期未知/);
    for (const name of ["MetalPrices", "LoginOptions", "ContentVersion", "SourceRecord"]) assert.ok(!publicV3.components.schemas[name]);
    for (const route of ["/api/v3/items", "/api/v3/reports", "/api/v3/policies", "/api/v3/freshness"]) assert.ok(publicV3.paths[route]);
  });
}

test("delivery recovery metadata remains optional and rejects invented retry reasons", () => {
  const old = { id: 1, target_key: "test", status: "failed", subject_kind: "selected", subject_id: "article", updated_at: "2026-10-23T00:00:00Z" };
  assert.equal(DeliveryIssue.safeParse(old).success, true);
  assert.equal(DeliveryIssue.safeParse({ ...old, retry_reason: "not_sent", retry_at: old.updated_at, abandoned_at: null }).success, true);
  assert.equal(DeliveryIssue.safeParse({ ...old, retry_reason: null, retry_at: null, abandoned_at: old.updated_at }).success, true);
  assert.equal(DeliveryIssue.safeParse({ ...old, retry_reason: "unknown" }).success, false);
  assert.equal(DeliveryIssue.safeParse({ ...old, retry_at: "tomorrow" }).success, false);
});
