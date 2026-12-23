// Production web server: built client assets, the shared redirect table and SSR. Api-owned paths are
// proxied to the api process, so one port serves the whole site; a reverse proxy in front may also send
// them to the api directly.
import { AsyncLocalStorage } from "node:async_hooks";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import { createRequestListener } from "@react-router/node";
import { isApiOwned, resolveRedirect } from "@amp/contracts/http-policy";
import { assertWebEnvironment } from "./runtime-env.ts";
import { apiBaseFor, apiForwardHeaders } from "./api-target.ts";
import { webHostPolicy } from "./host-policy.ts";
import { pagesSentBack, pagesServed, READER_BUILD, type ReaderImpl, readerBuildFor, readerRouting } from "./reader-impl.ts";
import { DEFAULT_PAGE_CACHE_SECONDS, type PageState, pageCacheSetting, READER_PAGE_MARK, withPageState } from "./app/lib/cache.server.ts";
import {
  bucketFor,
  buildAsset,
  clientAddress,
  clientHeaderName,
  fromOutside,
  guardLimits,
  ORIGIN_SECRET_HEADER,
  MAX_URL_LENGTH,
  ObserveTally,
  OriginTally,
  originEnforced,
  originSecret,
  RateLimiter,
  rateLimitObserved,
  refuse,
  securityHeaders,
} from "./request-guard.ts";

assertWebEnvironment();
const hostPolicy = webHostPolicy();

const PORT = Number(process.env.WEB_PORT || process.env.PORT || 3000);
const HOST = process.env.WEB_HOST || "127.0.0.1";
/**
 * Whether a reverse proxy in front (Caddy, nginx) records the visitor in X-Forwarded-For. Without one
 * the header is never believed: a visitor could name any address and slip past the api's per-visitor
 * limits (sign-in attempts, feedback).
 */
const TRUST_PROXY = process.env.TRUST_PROXY === "true";
/** Per-visitor request limits and the headers every response carries (TASK-0583). */
const LIMITS = guardLimits();
const limiter = LIMITS ? new RateLimiter(LIMITS) : null;
/** Observe mode (RATE_LIMIT_OBSERVE=on): count, log hourly, refuse nothing (Owner 2026-11-08). */
const OBSERVE = limiter && rateLimitObserved() ? new ObserveTally() : null;
if (OBSERVE) setInterval(() => console.log(JSON.stringify({ level: "info", msg: "rate limit observe", window: "1h", ...OBSERVE.take() })), 3_600_000).unref();
/** The client-address header a CDN in front sets (CLIENT_IP_HEADER); also what the api's own per-visitor limits see. */
const CLIENT_HEADER = clientHeaderName();
/** The secret the CDN adds when it fetches from us (TASK-0586): the client-address header is believed only with it. */
const ORIGIN_SECRET = originSecret();
const ORIGIN_ENFORCED = originEnforced();
if (CLIENT_HEADER && !ORIGIN_SECRET)
  console.warn(JSON.stringify({ level: "warn", msg: "CLIENT_IP_HEADER is ignored without ORIGIN_SECRET (the secret header the CDN adds)" }));
if (!limiter && TRUST_PROXY && process.env.RATE_LIMIT !== "off")
  console.warn(
    JSON.stringify({ level: "warn", msg: "rate limit off: behind a CDN set CLIENT_IP_HEADER and ORIGIN_SECRET (or RATE_LIMIT=on behind a single proxy)" }),
  );
/** How requests arrived, logged hourly, so the CDN setup can be checked without an access log. */
const tally = new OriginTally();
if (CLIENT_HEADER || ORIGIN_SECRET)
  setInterval(() => console.log(JSON.stringify({ level: "info", msg: "origin check", window: "1h", ...tally.take() })), 3_600_000).unref();
const SECURITY_HEADERS = securityHeaders(process.env.SITE_URL);
let sharedAddressWarned = false;
/**
 * Which reader pages the public host serves (DEC-79, TASK-0791): fixed for the life of the process. "pages" serves
 * NEW_READER_PAGES from the rewrite, but for any sent back by name (TASK-1043), and every other page from the old
 * reader; "old" and "new" serve one build.
 */
const READER_SETTING = readerRouting();
if (READER_SETTING === null)
  console.warn(JSON.stringify({ level: "warn", msg: "READER_IMPL must be old, new or old:<page>,<page>; serving the default pages" }));
const ROUTING = READER_SETTING ?? (readerRouting({}) as ReaderImpl | "pages");
const NEW_PAGES = pagesServed(pagesSentBack() ?? []);
const MIXED = ROUTING === "pages" && NEW_PAGES.length > 0;
/** The build that answers every public address not switched page by page. */
const READER: ReaderImpl = ROUTING === "pages" ? "old" : ROUTING;
const CLIENT_DIR = {
  public: path.resolve(import.meta.dirname, `build/${READER_BUILD[READER]}/client`),
  private: path.resolve(import.meta.dirname, "build/private/client"),
};
/**
 * The built files of the public build not being served. A page a cache kept, or a tab opened, just before a switch
 * still finds its hashed files; scripts/verify/web-split.ts proves no such name is a private-only file.
 */
const OTHER_PUBLIC_CLIENT_DIR = path.resolve(import.meta.dirname, `build/${READER_BUILD[READER === "new" ? "old" : "new"]}/client`);
/** Browsers keep a page at most this long, so a withdrawal reaches them within minutes. */
const BROWSER_MAX_SECONDS = 300;
/** How long a browser may keep data it fetched on a link press, to answer the click that follows. */
const PREFETCH_REUSE_SECONDS = 5;
/**
 * How long a shared cache in front (the CDN, a proxy) may keep a reader page's HTML (TASK-0672, Owner 2026-11-14);
 * PAGE_CACHE_SECONDS=0 turns it off. There is no stale period, so a withdrawn item leaves shared caches within it.
 */
const PAGE_CACHE_SETTING = pageCacheSetting();
if (PAGE_CACHE_SETTING === null)
  console.warn(JSON.stringify({ level: "warn", msg: `PAGE_CACHE_SECONDS must be whole seconds from 0 to 300; using ${DEFAULT_PAGE_CACHE_SECONDS}` }));
const PAGE_CACHE_SECONDS = PAGE_CACHE_SETTING ?? DEFAULT_PAGE_CACHE_SECONDS;
/** A search result page (`?q=`): never shared, whatever the route says. */
const searching = (url: URL) => !!url.searchParams.get("q")?.trim();
/** A browser prefetch (`<link rel="prefetch">`): Chromium sends Sec-Purpose / Purpose, Firefox X-moz. */
function prefetchRequest(req: import("node:http").IncomingMessage): boolean {
  return [req.headers["sec-purpose"], req.headers.purpose, req.headers["x-moz"]].some((value) => /\bprefetch\b/i.test(String(value ?? "")));
}

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon",
  ".map": "application/json",
};

// Built JavaScript has no source declaration and is absent before the builds. The paths are literal (the boundaries
// check requires it), and only the chosen public build is loaded: the other costs no memory and cannot fail a start.
// @ts-expect-error generated build
const loadOldReader = () => import("./build/public/server/index.js");
// @ts-expect-error generated build
const loadNewReader = () => import("./build/reader/server/index.js");
const publicBuild = await (READER === "new" ? loadNewReader : loadOldReader)();
/** The rewrite's build while pages are switched one at a time; only then are both public builds loaded. */
const pageBuild = MIXED ? await loadNewReader() : null;
// @ts-expect-error generated build
const privateBuild = await import("./build/private/server/index.js");
const ssr = {
  public: createRequestListener({ build: publicBuild, mode: "production" }),
  page: pageBuild && createRequestListener({ build: pageBuild, mode: "production" }),
  private: createRequestListener({ build: privateBuild, mode: "production" }),
};
/** The path of the request being rendered: page metadata reads it to name the page's language (TASK-0590). */
const renderingPath = new AsyncLocalStorage<string>();
(globalThis as { __ampRequestPath?: () => string | undefined }).__ampRequestPath = () => renderingPath.getStore();

class BadRequest extends Error {}

/** Hashed build assets are immutable; anything else from the client build gets a short cache. */
async function serveStatic(clientDir: string, pathname: string, res: import("node:http").ServerResponse): Promise<boolean> {
  if (pathname.includes("..") || pathname.endsWith("/")) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new BadRequest("malformed percent-encoding");
  }
  const file = path.join(clientDir, decoded);
  if (!file.startsWith(`${clientDir}${path.sep}`)) return false;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;
  const immutable = pathname.startsWith("/assets/");
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  });
  createReadStream(file).pipe(res);
  return true;
}

// One bad request must never take the process down: answer it and keep serving.
const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    const bad = error instanceof BadRequest || error instanceof URIError;
    if (!bad)
      console.error(
        JSON.stringify({ level: "error", msg: "web request failed", path: (req.url ?? "").split("?")[0]!.slice(0, 200), error: String(error).slice(0, 500) }),
      );
    if (res.headersSent) return res.destroy();
    res.writeHead(bad ? 400 : 500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(bad ? "Bad request" : "Internal error");
  });
});

/**
 * The final cache rule of every page and data response. Public navigation returns all matched loaders, so `_routes`
 * never changes a cached answer.
 */
function pageCache(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, group: "public" | "private", page: PageState) {
  const url = new URL(req.url ?? "/", "http://web.local");
  const pathname = decodeURIComponent(url.pathname).replace(/\.data$/, "");
  const data = url.pathname.endsWith(".data");
  // Everything on the private host stays private, whatever its route says.
  const publicRead = group === "public" && (req.method === "GET" || req.method === "HEAD") && !/^\/admin(?:\/|$)/i.test(pathname);
  if (publicRead && data) {
    url.searchParams.delete("_routes");
    req.url = url.pathname + url.search;
  }

  // React Router uses the same route headers for HTML and single-fetch data. Apply the final
  // status here: a route's successful cache policy must never cache its error or action result.
  const writeHead = res.writeHead.bind(res);
  res.writeHead = ((status: number, messageOrHeaders?: string | import("node:http").OutgoingHttpHeaders, headers?: import("node:http").OutgoingHttpHeaders) => {
    const outgoing = typeof messageOrHeaders === "string" ? headers : messageOrHeaders;
    for (const [name, value] of Object.entries(outgoing ?? {})) if (value !== undefined) res.setHeader(name, value);
    const cc = String(res.getHeader("Cache-Control") ?? "");
    // A reader page (TASK-0672): its full HTML may be shared briefly; its `.data` is read fresh like before.
    const readerPage = res.hasHeader(READER_PAGE_MARK);
    res.removeHeader(READER_PAGE_MARK);
    // Anything that fell back or set a cookie is this request's alone; a search is never shared (TASK-0679 R13).
    const own = page.degraded || res.hasHeader("Set-Cookie");
    const now = new Date();
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const deadline = String(res.getHeader("X-Accel-Expires") ?? "");
    // A link pressed a moment ago fetched this page's data ahead of the click (IntentLink). A page that is never
    // stored for freshness (withdrawals apply on the next read) would make the browser drop that answer and ask
    // again on the click: two reads and no head start. Only that press-time answer may be kept, privately and for
    // PREFETCH_REUSE_SECONDS; every other read of the page stays uncached.
    if (publicRead && status === 200 && !own && data && prefetchRequest(req) && (readerPage || /^\s*no-store\s*$/i.test(cc))) {
      res.removeHeader("Expires");
      res.setHeader("Cache-Control", `private, max-age=${PREFETCH_REUSE_SECONDS}`);
      res.setHeader("X-Accel-Expires", "0");
    } else if (readerPage) {
      // A route deadline (the next scheduled release, or the API's own) ends the fresh period early; a
      // sibling loader may have delayed this response since. Browsers ask the shared cache again each time (max-age=0).
      const remaining = /(?:no-cache|no-store|private)/i.test(cc)
        ? 0
        : !deadline
          ? PAGE_CACHE_SECONDS
          : deadline.startsWith("@")
            ? Number(deadline.slice(1)) - nowSeconds
            : 0;
      const fresh = Math.max(0, Math.min(PAGE_CACHE_SECONDS, remaining));
      res.removeHeader("Expires");
      if (publicRead && status === 200 && !own && !searching(url) && !data && fresh > 0) {
        res.setHeader("Date", now.toUTCString());
        res.setHeader("X-Accel-Expires", `@${nowSeconds + fresh}`);
        // No stale period: a withdrawn item leaves a shared copy within the fresh period (TASK-0672: at most 30 s).
        res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${fresh}`);
      } else {
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Accel-Expires", "0");
      }
    } else if (!publicRead || status !== 200 || own || searching(url) || !cc || /(?:private|no-store)/i.test(cc)) {
      res.removeHeader("Expires");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Accel-Expires", "0");
    } else {
      const sharedSeconds = Number(cc.match(/(?:^|,)\s*s-maxage=(\d+)/i)?.[1] ?? 0);
      const expires = deadline || `@${nowSeconds + sharedSeconds}`;
      // A sibling loader may have delayed this response after the selected loader set its TTL.
      const seconds =
        /(?:^|,)\s*no-cache(?:,|$)/i.test(cc) || expires === "0" ? 0 : Math.max(0, Math.min(sharedSeconds, Number(expires.slice(1)) - nowSeconds));
      res.setHeader("Date", now.toUTCString());
      res.setHeader("X-Accel-Expires", seconds > 0 ? expires : "0");
      // Reuse intent-prefetched data in the browser within the same shared-cache deadline (capped).
      // Never serve it beyond that deadline, including while revalidating or on an error.
      const directives = cc
        .split(",")
        .map((value) => value.trim())
        .filter((value) => !/^(?:max-age|s-maxage|stale-while-revalidate|stale-if-error|must-revalidate)(?:=|$)/i.test(value));
      res.setHeader(
        "Cache-Control",
        seconds > 0 ? `${directives.join(", ")}, max-age=${Math.min(seconds, BROWSER_MAX_SECONDS)}, s-maxage=${seconds}, must-revalidate` : "no-cache",
      );
    }
    return typeof messageOrHeaders === "string" ? writeHead(status, messageOrHeaders) : writeHead(status);
  }) as typeof res.writeHead;
}

async function handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  const raw = req.url ?? "/";
  if (raw.length > MAX_URL_LENGTH) return refuse(res, 414);
  const group = hostPolicy(req, res);
  if (!group) return;
  const qi = raw.indexOf("?");
  const pathname = qi >= 0 ? raw.slice(0, qi) : raw;
  const search = qi >= 0 ? raw.slice(qi) : "";

  const visitor = clientAddress(req, TRUST_PROXY, CLIENT_HEADER, ORIGIN_SECRET);
  if (CLIENT_HEADER || ORIGIN_SECRET) {
    const outside = fromOutside(req, visitor);
    const sealed = tally.count(req, CLIENT_HEADER, ORIGIN_SECRET, outside);
    // ORIGIN_ENFORCE=on: only the CDN may fetch from the outside; the server's own direct checks pass.
    if (ORIGIN_ENFORCED && !sealed && outside) return refuse(res, 403);
  }
  if (limiter) {
    const bucket = bucketFor(req.method, pathname, isApiOwned(pathname), buildAsset(pathname));
    if (bucket && visitor.distinct) {
      const taken = limiter.take(visitor.address, bucket);
      if (!taken.ok) {
        if (!OBSERVE) return refuse(res, 429, taken.retryAfter);
        OBSERVE.record(visitor.address, bucket);
      }
    } else if (bucket && !sharedAddressWarned) {
      // A private address is the server's own (or, behind a proxy that is not trusted, the proxy shared by every
      // visitor). Say once that requests go unlimited, so a production setup without TRUST_PROXY=true is noticed.
      sharedAddressWarned = true;
      console.warn(JSON.stringify({ level: "warn", msg: "rate limit skipped for a private address; behind a proxy set TRUST_PROXY=true" }));
    }
  }

  // In the two-host configuration, private-page links to reader pages leave the private origin.
  if (group === "private" && (req.method === "GET" || req.method === "HEAD") && /^(?:\/|\/all|\/(?:items|story)\/[^/]+)$/.test(pathname)) {
    const target = new URL(process.env.SITE_URL || "http://localhost:3000");
    target.pathname = pathname;
    target.search = search;
    res.writeHead(302, { Location: target.href });
    return res.end();
  }

  const decision = resolveRedirect(pathname, search);
  if (decision) {
    for (const [k, v] of Object.entries(decision.headers)) res.setHeader(k, v);
    if (decision.location) res.setHeader("Location", decision.location);
    res.statusCode = decision.status;
    return res.end(decision.location ? undefined : decision.status === 410 ? "Gone" : "Not found");
  }

  if (isApiOwned(pathname)) {
    // The visitor's address, decided here: the one the trusted proxy saw (the last X-Forwarded-For
    // entry), or this connection's own. Both headers carry only that.
    const client = visitor.address;
    const target = new URL(apiBaseFor());
    const headers: import("node:http").IncomingHttpHeaders = { ...apiForwardHeaders(raw, req.headers), "x-forwarded-for": client, "x-real-ip": client };
    // The CDN's secret stays here: the api never needs it.
    // Removed whether or not a secret is configured, so it never reaches the api even while the setup is incomplete.
    delete headers[ORIGIN_SECRET_HEADER];
    if (ORIGIN_SECRET) delete headers[ORIGIN_SECRET.header];
    const upstream = httpRequest({ hostname: target.hostname, port: target.port, path: raw, method: req.method, headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      pipeline(up, res, () => {});
    });
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on("error", () => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else {
        res.statusCode = 502;
        res.end("api unavailable");
      }
    });
    return req.pipe(upstream);
  }

  const assetPath = group === "private" && pathname.startsWith("/admin/assets/") ? pathname.slice("/admin".length) : pathname;
  if ((req.method === "GET" || req.method === "HEAD") && pathname.includes(".")) {
    if (await serveStatic(CLIENT_DIR[group], assetPath, res)) return;
    // Only content-hashed build files fall through, so a name can never mean two different files.
    if (group === "public" && pathname.startsWith("/assets/") && (await serveStatic(OTHER_PUBLIC_CLIENT_DIR, pathname, res))) return;
  }
  const page: PageState = { degraded: false };
  pageCache(req, res, group, page);
  // A switched page (and its `.data`) comes from the rewrite; its browser loads other pages as whole documents.
  const listener = group === "public" && ssr.page && readerBuildFor(pathname, ROUTING, NEW_PAGES) === "new" ? ssr.page : ssr[group];
  return renderingPath.run(pathname, () => withPageState(page, () => listener(req, res)));
}

process.on("unhandledRejection", (reason) => {
  console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: String(reason).slice(0, 500) }));
});

server.keepAliveTimeout = 65_000;
// A client that sends its headers or body too slowly (a slow-connection attack) is cut off instead of holding a socket.
server.headersTimeout = 30_000;
server.requestTimeout = 120_000;
server.listen(PORT, HOST, () =>
  console.log(
    JSON.stringify({
      level: "info",
      msg: "web started",
      port: (server.address() as import("node:net").AddressInfo).port,
      pid: process.pid,
      reader: READER,
      newPages: MIXED ? NEW_PAGES : [],
    }),
  ),
);

const shutdown = () => server.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
