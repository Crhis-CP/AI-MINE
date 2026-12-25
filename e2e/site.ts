import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { LoginNonce } from "@amp/contracts/http/private";
import { V3Feed, V3NewsMap, V3Timeline } from "@amp/contracts/http/v3";
import { isCategoryKey, isChannelKey } from "@amp/contracts/taxonomy";
import { webEnvironment } from "../apps/web/runtime-env.ts";
import { isPrivateApiPath } from "../apps/web/api-target.ts";
import { openLog, ROOT, start } from "../scripts/verify/lib.ts";
import { stopSiteProcesses } from "../scripts/verify/site-processes.ts";
import { FIXED_TIME } from "./time.ts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as { port: number }).port;
}

/** Real production web and one synthetic API with protected routes; no DB/model credentials. */
export async function startBrowserSite(logFile: string) {
  for (const group of ["reader", "private"]) {
    if (!existsSync(path.join(ROOT, `apps/web/build/${group}/server/index.js`))) throw new Error("Build the web first: npm run build --workspace @amp/web");
  }
  const calls: Array<{ role: string; path: string; method: string }> = [];
  let privateAuthority = "";
  let loginNonceSequence = 0;
  const api = createServer((req, res) => {
    const url = new URL(req.url!, "http://fixture");
    const role = isPrivateApiPath(url.pathname) ? "private" : "public";
    calls.push({ role, path: req.url!, method: req.method! });
    res.setHeader("content-type", "application/json");
    if (role === "private") {
      if (req.method === "GET" && req.headers["x-forwarded-host"] === privateAuthority) {
        res.setHeader("cache-control", "no-store");
        if (url.pathname === "/api/auth/options") return res.end(JSON.stringify({ password: true, feishu: true }));
        if (url.pathname === "/api/auth/password-nonce")
          return res.end(
            JSON.stringify(
              LoginNonce.parse({
                token: `synthetic-login-nonce-${++loginNonceSequence}`,
                expires_at: new Date(Date.parse(FIXED_TIME) + 300_000).toISOString(),
              }),
            ),
          );
      }
      res.statusCode = 404;
      return res.end("{}");
    }
    const query = url.searchParams;
    const channel = query.get("channel"),
      category = query.get("category");
    const filters = {
      channel: isChannelKey(channel) ? channel : "all",
      category: isCategoryKey(category) ? category : null,
      tag: query.get("tag"),
      topic: null,
    };
    if (url.pathname === "/api/health" || url.pathname === "/api/site/meta") return res.end(JSON.stringify({ ok: true, changelogVersion: FIXED_TIME }));
    if (url.pathname === "/api/site/pool")
      return res.end(
        JSON.stringify(
          publicSchemas.PoolResponse.parse({
            filters: { ...filters, q: query.get("q"), tab: query.get("tab") === "relevance" ? "relevance" : "time" },
            items: [],
            page: 1,
            pageCount: 0,
            total: 0,
            todayCount: 0,
            freshness: FIXED_TIME,
            generatedAt: FIXED_TIME,
          }),
        ),
      );
    // The rewritten 全部动态 and home page read the public v3 lists (TASK-0908): empty, as the site lists above.
    const v3 = { content_version: "e2e", generated_at: FIXED_TIME };
    if (url.pathname === "/api/v3/feed")
      return res.end(
        JSON.stringify(
          V3Feed.parse({
            ...v3,
            cards: [],
            page: 1,
            page_count: 0,
            total: 0,
            today_count: 0,
            report_total: null,
            facets: null,
            freshness: FIXED_TIME,
          }),
        ),
      );
    if (url.pathname === "/api/v3/timeline")
      return res.end(JSON.stringify(V3Timeline.parse({ ...v3, cards: [], next_cursor: null, refresh_at: null, day_counts: {}, featured_started: null })));
    if (url.pathname === "/api/v3/news-map")
      return res.end(JSON.stringify(V3NewsMap.parse({ ...v3, window: query.get("window") ?? "7d", from: FIXED_TIME, to: FIXED_TIME, countries: [] })));
    if (url.pathname === "/api/site/timeline")
      return res.end(
        JSON.stringify(
          publicSchemas.TimelineResponse.parse({
            filters,
            cards: [],
            nextCursor: null,
            refreshAt: null,
            hot: [],
            dayCounts: {},
            generatedAt: FIXED_TIME,
          }),
        ),
      );
    if (["/icon.png", "/favicon.ico"].includes(url.pathname)) {
      res.setHeader("content-type", url.pathname.endsWith("png") ? "image/png" : "image/x-icon");
      return res.end(readFileSync(path.join(ROOT, "industry/brand", url.pathname.slice(1))));
    }
    res.statusCode = 404;
    res.end("{}");
  });
  const reservation = createServer();
  const children: ReturnType<typeof start>[] = [];
  const close = async () => {
    await stopSiteProcesses(children);
    for (const server of [api, reservation]) {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
  try {
    const apiPort = await listen(api),
      port = await listen(reservation);
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const publicOrigin = `http://127.0.0.1:${port}`,
      privateOrigin = publicOrigin;
    privateAuthority = new URL(privateOrigin).host;
    const env = webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      WEB_HOST: "127.0.0.1",
      WEB_PORT: String(port),
      SITE_URL: publicOrigin,
      PRIVATE_HOST: "127.0.0.1",
      TRUST_PROXY: "false",
      API_BASE_URL: `http://127.0.0.1:${apiPort}`,
    });
    children.push(start(process.execPath, ["--import", path.join(ROOT, "e2e/web-clock.ts"), "apps/web/server.ts"], { env, log: openLog(logFile) }));
    for (let count = 0; count < 100; count++) {
      if (children[0]!.exitCode !== null) throw new Error("Production web child exited before readiness");
      const ready = await fetch(`${publicOrigin}/api/health`)
        .then((r) => r.ok)
        .catch(() => false);
      if (ready) return { publicOrigin, privateOrigin, badOrigin: `http://localhost:${port}`, calls, close };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Production web did not become ready");
  } catch (error) {
    await close();
    throw error;
  }
}
