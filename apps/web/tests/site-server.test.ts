// What the production web server decides around the pages (security headers, limits, the private host, the final cache
// rule, built files) and what a page decides inside itself (its policy, its cache declaration, the page-view beacon).
// Real production server and builds, a synthetic API on a local port, one Chromium page.
// Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Agent, createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { beijingDate } from "@amp/contracts/time";
import { fetchWithHost } from "../http-probe.ts";
import { securityHeaders } from "../request-guard.ts";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { v3TimelineFromSite } from "./v3-from-site.ts";

const BUILD = (group: string) => fileURLToPath(new URL(`../build/${group}`, import.meta.url));
const SITE_URL = "https://example.com";
const PRIVATE_HOST = "private.localhost:8443";
const SECRET = "s3cret-origin-value-for-tests-0123456789";
const FILINGS = { icp: "京ICP备00000000号-1", publicSecurity: { text: "京公网安备00000000000000号", code: "00000000000000" }, newsLicense: null };
const TIMELINE = publicSchemas.TimelineResponse.parse(
  JSON.parse(readFileSync(new URL("../../../tests/fixtures/timeline-response.json", import.meta.url), "utf8")),
);

/** What the synthetic API answers; each test sets what it needs and puts it back. */
const fixture = { metaFails: false, timelineFails: false, cards: true, refreshAt: null as string | null, withdrawals: "1", timelineReads: 0, timelineWaits: 0 };
const beacons: Array<{ path: string; referrer: string | null }> = [];
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST" && url.pathname === "/api/site/visit") {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      beacons.push(JSON.parse(raw));
      res.statusCode = 204;
      res.end();
    });
    return;
  }
  // No cache headers: an API answer marked no-store would keep every page out of shared caches (readerPageHeaders).
  res.setHeader("content-type", "application/json");
  const fail = () => {
    res.statusCode = 500;
    res.end(JSON.stringify({ code: "internal" }));
  };
  if (url.pathname === "/api/site/meta") return fixture.metaFails ? fail() : res.end(JSON.stringify({ changelogVersion: null, filings: FILINGS }));
  if (url.pathname === "/api/site/content-version") return res.end(JSON.stringify({ version: "1", withdrawalVersion: fixture.withdrawals }));
  if (url.pathname === "/api/site/stats") return res.end(JSON.stringify({ selected: 1 }));
  if (url.pathname === "/api/auth/options") return res.end(JSON.stringify({ password: false, feishu: true }));
  // An answer that is not what it should be: the page's title is made from what is missing here.
  if (url.pathname === "/api/site/reports/weekly/2026-W40") return res.end(JSON.stringify({ kind: "weekly", key: "2026-W40" }));
  if (url.pathname === "/api/site/reports/weekly/navigation/2026-W40") return res.end(JSON.stringify({ items: [] }));
  if (url.pathname === "/api/v3/timeline") {
    fixture.timelineReads++;
    if (fixture.timelineFails) return fail();
    const site = { ...TIMELINE, cards: fixture.cards ? TIMELINE.cards : [], refreshAt: fixture.refreshAt };
    return void setTimeout(() => res.end(JSON.stringify(v3TimelineFromSite(site, true))), fixture.timelineWaits);
  }
  // The home page is whole, and so may be shared, only with what stands beside its list (TASK-1043).
  if (url.pathname === "/api/site/hot") return res.end(JSON.stringify({ entries: [] }));
  if (url.pathname === "/api/v3/milestones")
    return res.end(JSON.stringify({ content_version: "1", generated_at: new Date().toISOString(), today: beijingDate(new Date()), items: [] }));
  if (url.pathname === "/api/v3/stories")
    return res.end(JSON.stringify({ content_version: "1", generated_at: new Date().toISOString(), items: [], moved: [], unavailable_ids: [] }));
  // Every report asked about has gone: a withdrawal re-reads the page.
  if (url.pathname === "/api/site/items/availability") return res.end(JSON.stringify({}));
  if (url.pathname === "/api/site/jurisdictions") return res.end(JSON.stringify([]));
  if (url.pathname === "/api/v3/news-map") {
    const now = new Date().toISOString();
    return res.end(
      JSON.stringify({ content_version: "1", generated_at: now, window: url.searchParams.get("window") ?? "7d", from: now, to: now, countries: [] }),
    );
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ code: "not_found" }));
});

type Web = { origin: string; logs: () => string; stop: () => Promise<void> };
const running: Web[] = [];
async function startWeb(extra: Record<string, string>): Promise<Web> {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "site-server-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL,
      PRIVATE_HOST: "private.localhost",
      // Limits apply only to a visitor the CDN names with its secret; the test's own loopback requests pass.
      TRUST_PROXY: "true",
      CLIENT_IP_HEADER: "eo-connecting-ip",
      ORIGIN_SECRET: SECRET,
      RATE_LIMIT_PAGE: "2",
      API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      ...extra,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    const read = (chunk: Buffer) => {
      logs += chunk;
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(`web exited: ${logs}`));
    });
  });
  const web = {
    origin,
    logs: () => logs,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await once(child, "exit");
    },
  };
  running.push(web);
  return web;
}

let web: Web;
before(async () => {
  for (const group of ["reader", "private"])
    assert.ok(existsSync(`${BUILD(group)}/server/index.js`), `apps/web/build/${group} is missing: run npm run build --workspace @amp/web first`);
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = await startWeb({});
});
after(async () => {
  for (const one of running) await one.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

test("every response carries the security headers: a page, a 404 and a refusal", async () => {
  const expected = Object.entries(securityHeaders(SITE_URL));
  for (const [path, status] of [
    ["/", 200],
    ["/no-such-page", 404],
    [`/?q=${"a".repeat(9000)}`, 414],
  ] as const) {
    const response = await fetch(web.origin + path);
    assert.equal(response.status, status, path.slice(0, 20));
    for (const [name, value] of expected) assert.equal(response.headers.get(name), value, `${path.slice(0, 20)} ${name}`);
    await response.arrayBuffer();
  }
});

test("pages allow exactly their inline scripts by hash, and HEAD names the policy GET does", async () => {
  for (const path of ["/", "/en", "/no-such-page"]) {
    const response = await fetch(web.origin + path);
    const policy = response.headers.get("content-security-policy") ?? "";
    const html = await response.text();
    const scriptSource = policy.match(/(?:^|; )script-src ([^;]+)/)?.[1] ?? "";
    assert.doesNotMatch(policy, /'nonce-/, path);
    assert.doesNotMatch(scriptSource, /'unsafe-inline'|'unsafe-eval'|'strict-dynamic'/, path);
    for (const directive of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", `form-action 'self' ${SITE_URL}`])
      assert.ok(policy.split("; ").includes(directive), `${path} ${directive}`);
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
      .filter(([, attributes]) => !/\bsrc=|type="application\/ld\+json"/.test(attributes!))
      .map(([, , text]) => `'sha256-${createHash("sha256").update(text!, "utf8").digest("base64")}'`);
    assert.ok(inline.length >= 2, `${path}: the theme script and the router's own`);
    assert.deepEqual(new Set(scriptSource.split(" ").filter((source) => source !== "'self'")), new Set(inline), path);
    const head = await fetch(web.origin + path, { method: "HEAD" });
    assert.equal(head.headers.get("content-security-policy"), policy, path);
  }
});

test("the home page may be shared briefly; its data, searches, errors and fallbacks never are", async () => {
  const origin = web.origin;
  const cache = async (path: string) => {
    const response = await fetch(origin + path);
    await response.arrayBuffer();
    assert.equal(response.headers.get("x-amp-reader-page"), null, `${path}: the mark never leaves the server`);
    return { status: response.status, cc: response.headers.get("cache-control"), expires: response.headers.get("x-accel-expires") };
  };
  const home = await cache("/");
  assert.equal(home.status, 200);
  assert.equal(home.cc, "public, max-age=0, s-maxage=30");
  assert.match(home.expires ?? "", /^@\d+$/);
  for (const path of ["/_root.data", "/?q=lithium", "/no-such-page"]) assert.equal((await cache(path)).cc, "private, no-store", path);
  fixture.metaFails = true;
  const withoutFilings = await cache("/");
  fixture.metaFails = false;
  assert.deepEqual([withoutFilings.status, withoutFilings.cc], [200, "private, no-store"], "a footer without its numbers is not shared");
  fixture.timelineFails = true;
  const failed = await cache("/");
  fixture.timelineFails = false;
  assert.deepEqual([failed.status, failed.cc], [503, "private, no-store"]);
  // The next scheduled release in the page's scope ends the shared period early.
  fixture.refreshAt = new Date(Date.now() + 10_000).toISOString();
  const bounded = await cache("/");
  fixture.refreshAt = null;
  const seconds = Number(bounded.cc?.match(/s-maxage=(\d+)/)?.[1]);
  assert.ok(seconds > 0 && seconds <= 10, bounded.cc ?? "");
  const off = await startWeb({ PAGE_CACHE_SECONDS: "0" });
  const unshared = await fetch(`${off.origin}/`);
  await unshared.arrayBuffer();
  assert.equal(unshared.headers.get("cache-control"), "private, no-store", "PAGE_CACHE_SECONDS=0 turns sharing off");
  await off.stop();
});

test("what fails above the page itself is said in the site's words too", async () => {
  const response = await fetch(`${web.origin}/weekly/2026-W40`);
  assert.equal(response.status, 500);
  const html = await response.text();
  assert.match(html, /<h1[^>]*>暂时无法加载<\/h1>/);
  assert.doesNotMatch(html, /Application Error/);
});

test("the home page lists the featured reports, and says so plainly when there are none", async () => {
  const card = TIMELINE.cards[0]!;
  const html = await (await fetch(`${web.origin}/`)).text();
  assert.ok(html.includes(card.item.title) && html.includes(card.item.source.name), "card title and source");
  assert.ok(html.includes(FILINGS.icp) && html.includes("https://beian.miit.gov.cn/"), "footer filing number and its official link");
  // TASK-0793: the full shell, its links in the page's language.
  assert.ok(
    html.includes('aria-label="主导航"') && html.includes('aria-label="底部导航"') && html.includes("AI 辅助整理，请以原文为准"),
    "header, tab bar, footer",
  );
  assert.match(html, /<search><form [^>]*action="\/all" method="get">/);
  assert.match(html, /<a aria-current="page"[^>]*href="\/"[^>]*>.*?精选/);
  // TASK-1043: a report of an event stands for the event, and the first of them names the page's heading.
  assert.ok(html.includes(`href="/story/${card.group!.story!.publicId}"`), "each event opens its page");
  assert.equal(html.match(/<h1[^>]*>(.*?)<\/h1>/)?.[1]?.replace(/<[^>]+>/g, ""), card.item.title);
  // Each language names itself in search and points at the other, Chinese standing for the rest.
  const links = (page: string) =>
    [...page.matchAll(/<link rel="(canonical|alternate)"(?: hrefLang="([^"]+)")? href="([^"]+)"/g)].map((m) => m.slice(1).join(" "));
  const alternates = ["alternate zh-CN https://example.com/", "alternate en https://example.com/en", "alternate x-default https://example.com/"];
  assert.deepEqual(links(html), ["canonical  https://example.com/", ...alternates]);
  fixture.cards = false;
  const empty = await (await fetch(`${web.origin}/`)).text();
  const english = await (await fetch(`${web.origin}/en`)).text();
  fixture.cards = true;
  assert.ok(empty.includes("最近三个月没有入选的资讯") && !empty.includes(card.item.title));
  assert.match(empty, /<h1[^>]*>精选<\/h1>/);
  assert.ok(english.includes("No picks in the last three months") && english.includes('<html lang="en"'));
  assert.ok(
    english.includes('href="/en/all"') &&
      english.includes('action="/en/all"') &&
      /<a hrefLang="zh-CN" lang="zh-CN" aria-label="切换到中文"[^>]*href="\/"/.test(english),
    "English links stay in English",
  );
  assert.deepEqual(links(english).slice(0, 1), ["canonical  https://example.com/en"]);
});

test("the private host streams under a fresh nonce; the public host has no admin", async () => {
  const login = await fetchWithHost(`${web.origin}/admin/login`, PRIVATE_HOST);
  const html = await login.text();
  assert.equal(login.status, 200);
  const nonce = login.headers.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce);
  // Every inline script carries it, or the browser would refuse the page's own start.
  const inline = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]!).filter((attributes) => !attributes.includes("src="));
  assert.ok(inline.length >= 2, "the theme script and the router's own");
  for (const attributes of inline) assert.ok(attributes.includes(`nonce="${nonce}"`), attributes);
  const again = await fetchWithHost(`${web.origin}/admin/login`, PRIVATE_HOST);
  await again.arrayBuffer();
  assert.ok(!again.headers.get("content-security-policy")?.includes(nonce), "never the same twice");
  const admin = await fetch(`${web.origin}/admin`);
  await admin.arrayBuffer();
  assert.equal(admin.status, 404);
});

test("a visitor over the page limit gets 429; another visitor still passes", async () => {
  const visit = async (visitor: string) => {
    const response = await fetch(`${web.origin}/`, { headers: { "eo-connecting-ip": visitor, "x-origin-auth": SECRET } });
    await response.arrayBuffer();
    return response.status;
  };
  assert.deepEqual([await visit("203.0.113.10"), await visit("203.0.113.10"), await visit("203.0.113.10")], [200, 200, 429]);
  assert.equal(await visit("203.0.113.99"), 200);
});

test("the site's hashed files are kept for good; a file only the admin has is never served", async () => {
  const assets = (group: string) => readdirSync(`${BUILD(group)}/client/assets`).filter((file) => file.endsWith(".js"));
  const own = assets("reader")[0]!;
  const privateOnly = assets("private").find((file) => !assets("reader").includes(file))!;
  for (const [file, status] of [
    [own, 200],
    [privateOnly, 404],
  ] as const) {
    const response = await fetch(`${web.origin}/assets/${file}`);
    await response.arrayBuffer();
    assert.equal(response.status, status, file);
    if (status === 200) assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
  }
});

test("in a browser a page hydrates without errors, sets the theme and counts one page view; a 404 counts none", { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const blocked = await isolateBrowser(context, [web.origin]);
  const page = await context.newPage();
  const problems: string[] = [];
  const missing = new Set<string>();
  page.on("pageerror", (error) => problems.push(error.message));
  // A refused script or a failed hydration is reported as a console error; a missing file only as a failed load,
  // which is checked by address below (the synthetic API has no icons).
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) missing.add(new URL(response.url()).pathname);
  });
  const start = beacons.length;
  await page.goto(`${web.origin}/`, { waitUntil: "networkidle" });
  await expect.poll(() => beacons.length).toBe(start + 1);
  assert.deepEqual(beacons.at(-1), { path: "/", referrer: null });
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), "dark");
  // The page comes naming its script files under a name that asks for nothing (lib/early.ts); once painted, all are asked for.
  const sent = await (await fetch(`${web.origin}/`)).text();
  const named = [...sent.matchAll(/<link rel="modulepreload(-later)?"/g)].map(([, later]) => Boolean(later));
  assert.ok(named.length > 10 && named.every(Boolean));
  assert.equal(await page.locator('link[rel="modulepreload-later"]').count(), 0);
  assert.ok((await page.locator('link[rel="modulepreload"]').count()) >= named.length);
  // TASK-0793: a withdrawal while the page is open. The reports it lists are asked about; they went, so the page is
  // read again (TASK-0907: the home page lists its reports now).
  const reads = fixture.timelineReads;
  fixture.withdrawals = "2";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => fixture.timelineReads).toBeGreaterThan(reads);
  fixture.withdrawals = "1";
  await page.goto(`${web.origin}/no-such-page`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "这里没有内容" })).toBeVisible();
  // A page view would have been sent by now: the beacon goes out as soon as the page has hydrated.
  await page.waitForTimeout(500);
  assert.equal(beacons.length, start + 1, "a 404 is not a page view");
  assert.deepEqual(problems, []);
  assert.deepEqual(blocked, []);
  // Only the page that does not exist and the icons the API serves in production; every built file loaded.
  for (const path of missing) assert.match(path, /^\/(?:no-such-page|favicon\.ico|icon-\d+\.png|apple-icon\.png|manifest\.webmanifest)$/);

  // Every page of the site is one app: a press swaps the page inside the same document (a marker set on it stays).
  await page.evaluate(() => Object.assign(window, { __sameDocument: true }));
  // TASK-0793: on a phone the shell's top row carries the site's mark home and the light/dark button; the tab bar
  // lights 精选 on the home page.
  await page.locator("[data-theme-toggle]:visible").click();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("light");
  await page.locator("[data-shell-home]:visible").click();
  await page.waitForURL(`${web.origin}/`);
  await page.waitForLoadState("networkidle");
  assert.equal(await page.evaluate(() => (window as { __sameDocument?: boolean }).__sameDocument), true);
  await page.locator('a[href="/hot"]:visible').first().click();
  await page.waitForURL(`${web.origin}/hot`);
  await page.waitForLoadState("networkidle");
  assert.equal(await page.evaluate(() => (window as { __sameDocument?: boolean }).__sameDocument), true);
  assert.deepEqual(problems, []);
});

test("told to stop, the server answers the page it is making and leaves, though the reader's connection stays open", async () => {
  const agent = new Agent({ keepAlive: true });
  const stopping = await startWeb({});
  fixture.timelineWaits = 600;
  const answered = once(get(stopping.origin, { agent }), "response").then(([response]) => {
    response.resume();
    return response.statusCode;
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const told = performance.now();
  await stopping.stop();
  const took = performance.now() - told;
  fixture.timelineWaits = 0;
  assert.equal(await answered, 200);
  assert.ok(took < 5_000, `a release waits for this, and docker kills what is still there after 10 seconds: ${Math.round(took)} ms`);
  agent.destroy();
});
