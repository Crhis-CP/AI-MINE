// The rewritten 全部动态 (TASK-0906) beside the old one: both production builds read the same answers
// (fixtures/reader-feed, made by tests/reader-feed-fixtures.test.ts from the real reads) and one Chromium page opens
// each list in both, in both languages, on a wide screen and a phone. The page must read the same, with the lists a card
// opens; the search tags must be the same; and the new page must read the list from v3, never the site pool.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { V3Feed } from "@amp/contracts/http/v3";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/reader-feed/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
const lists = read("lists") as Record<string, { site: unknown; v3: unknown }>;
const groups = read("groups");
const side = read("side");
for (const value of Object.values(lists)) V3Feed.parse(value.v3);

/** The list conditions of each fixture, as both pages ask for them (v3 says `featured` for the address's `selected`). */
const CONDITIONS: Record<string, Record<string, string>> = {
  first: {},
  second: { page: "2" },
  category: { category: "capital_ma" },
  tag: { tag: "锂" },
  search: { q: "铜矿" },
  relevance: { q: "铜矿", tab: "relevance" },
  featured: { selected: "true" },
  empty: { category: "safety_environment" },
};
const keyOf = (sp: URLSearchParams) =>
  JSON.stringify(
    ["page", "category", "tag", "q", "tab", "selected"]
      .map((name) => [name, sp.get(name === "selected" && sp.has("featured") ? "featured" : name)] as const)
      .filter(([name, value]) => value !== null && !(name === "page" && value === "1") && !(name === "tab" && value === "time")),
  );
const byConditions = new Map(Object.entries(CONDITIONS).map(([name, conditions]) => [keyOf(new URLSearchParams(conditions)), lists[name]!]));

const reads: string[] = [];
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  reads.push(url.pathname);
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  // v3 refuses a single day together with a range (V3FeedQuery `dates`).
  if (url.pathname === "/api/v3/feed" && url.searchParams.has("on") && (url.searchParams.has("from") || url.searchParams.has("to"))) {
    res.statusCode = 400;
    return send({ code: "invalid_request", message: "日期条件冲突", request_id: "fixture" });
  }
  if (url.pathname === "/api/site/pool" || url.pathname === "/api/v3/feed") {
    const found = byConditions.get(keyOf(url.searchParams));
    if (found) return send(url.pathname === "/api/site/pool" ? found.site : found.v3);
  }
  const fixed = groups[url.pathname] ?? side[url.pathname];
  if (fixed) return send(fixed);
  res.statusCode = 404;
  send({ code: "not_found", message: "not found", request_id: "fixture" });
});

type Web = { origin: string; stop: () => Promise<void> };
async function startWeb(extra: Record<string, string>): Promise<Web> {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "reader-feed-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      ...extra,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    const take = (chunk: Buffer) => {
      logs += chunk;
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    };
    child.stdout!.on("data", take);
    child.stderr!.on("data", take);
    child.once("exit", () => reject(new Error(`web exited: ${logs}`)));
  });
  return {
    origin,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await once(child, "exit");
    },
  };
}

let webs: { old: Web; new: Web };
let browser: Browser;
before(async () => {
  for (const group of ["public", "reader"])
    assert.ok(existsSync(fileURLToPath(new URL(`../build/${group}/server/index.js`, import.meta.url))), `apps/web/build/${group} is missing: build first`);
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  webs = { old: await startWeb({ READER_IMPL: "old" }), new: await startWeb({ READER_IMPL: "new" }) };
  browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update"],
  });
});
after(async () => {
  await browser?.close();
  for (const web of Object.values(webs ?? {})) await web.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

/**
 * What names the filters and what they are set to on a phone, which the two readers draw in their own ways since
 * TASK-1043 (the rewrite's: reader-fixes-browser.test.ts). Everything else of the page is compared.
 */
const FILTERS = [
  "span:has(+ [data-country-select])",
  "button:is([aria-label^='筛选'], [aria-label^='Filter'])",
  "a:is([aria-label^='取消筛选'], [aria-label^='Remove filter'])",
].join(", ");

/** What a reader sees of the page: the content under the shell, line by line, and the country choices once loaded. */
async function readPage(page: Page) {
  return page.evaluate((filters) => {
    const content = document.querySelector("section[aria-busy]") as HTMLElement | null;
    for (const own of content?.querySelectorAll(filters) ?? []) own.remove();
    // Two things the new page says in its own way since TASK-1071: the laws a search finds come from the laws' own list,
    // and a list of a few pages has no field to jump to one.
    for (const own of ["section:has(a[href*='/policies?q='])", "nav form:has(input[name=jump])"]) content?.querySelector(own)?.remove();
    return {
      lines: (content?.innerText ?? "")
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean),
      links: [...(content?.querySelectorAll("a[href]") ?? [])].map((a) => a.getAttribute("href")),
    };
  }, FILTERS);
}

/** The search tags as the server sends them. */
async function headOf(url: string) {
  const html = await (await fetch(url)).text();
  const head = html.slice(0, html.indexOf("</head>"));
  return (
    head.match(
      /<title>.*?<\/title>|<meta (?:name|property)="(?!amp-reader)[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>|<script type="application\/ld\+json">.*?<\/script>/g,
    ) ?? []
  ).sort();
}

async function open(page: Page, url: string, expand: boolean) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(
    () => document.querySelector("section[aria-busy=false]") && document.querySelector("[data-country-select] option[value=CL]"),
    undefined,
    {
      timeout: 10_000,
    },
  );
  if (!expand) return;
  // Open every list a card can open, and wait for them to arrive.
  for (const toggle of await page.locator("article button[aria-expanded=false]").all()) await toggle.click();
  await page.waitForFunction(() => !document.querySelector("article .skeleton"), undefined, { timeout: 10_000 });
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const query = (conditions: Record<string, string>) => {
  const sp = new URLSearchParams(conditions).toString();
  return sp ? `?${sp}` : "";
};
const ADDRESSES = Object.entries(CONDITIONS).flatMap(([name, conditions]) =>
  ["/all", "/en/all"].map((path) => ({ name, address: `${path}${query(conditions)}`, expand: name === "first" })),
);

test("every list reads the same in the rewrite as on the old page, in both languages, wide and on a phone", { timeout: 300_000 }, async (t) => {
  for (const width of [1600, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    t.after(() => context.close());
    await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
    await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const { address, expand } of ADDRESSES) {
      await open(page, `${webs.old.origin}${address}`, expand);
      const old = await readPage(page);
      await open(page, `${webs.new.origin}${address}`, expand);
      const rewritten = await readPage(page);
      assert.deepEqual(rewritten, old, `${address} at ${width}px`);
      if (width === 390) continue;
      assert.deepEqual(await headOf(`${webs.new.origin}${address}`), await headOf(`${webs.old.origin}${address}`), `${address} head`);
    }
    assert.deepEqual(errors, []);
  }
});

test("the rewrite reads the list from v3 and the post's quote from the site, never the site pool", async () => {
  const page = await browser.newPage();
  reads.length = 0;
  await open(page, `${webs.new.origin}/all?page=2`, false);
  assert.ok(reads.includes("/api/v3/feed"), reads.join(","));
  assert.ok(!reads.includes("/api/site/pool"), reads.join(","));
  assert.ok(reads.includes("/api/site/items/fx-feed-23"), reads.join(","));
  assert.match(await page.locator("article[data-item-id=fx-feed-23]").innerText(), /产量将上升。/);
  // The board's heat is the site's: the list reads it beside v3.
  reads.length = 0;
  await open(page, `${webs.new.origin}/all`, false);
  assert.ok(reads.includes("/api/site/hot"), reads.join(","));
  assert.match(await page.locator("#hot-topics").innerText(), /热点榜/);
  await page.close();
});

test("old links move (the channel switch is dropped, a retired category goes to its successor); bad dates answer 400", async () => {
  const channel = await fetch(`${webs.new.origin}/all?channel=news&tag=%E9%94%82`, { redirect: "manual" });
  assert.equal(channel.status, 301);
  assert.equal(channel.headers.get("location"), "/all?tag=%E9%94%82");
  const retired = await fetch(`${webs.new.origin}/en/all?category=safety_incident`, { redirect: "manual" });
  assert.equal(retired.status, 301);
  assert.equal(retired.headers.get("location"), "/en/all?category=safety_environment");
  // A single day overrides a range, as on the old page: the list is read for the day alone.
  const day = await fetch(`${webs.new.origin}/all?on=2026-12-05&from=2026-12-01`);
  assert.equal(day.status, 200);
  await day.arrayBuffer();
  const dates = await fetch(`${webs.new.origin}/all?from=2026-12-05&to=2026-12-01`);
  assert.equal(dates.status, 400);
  assert.match(await dates.text(), /开始日期不能晚于结束日期/);
});

test("back from an article finds the list where the reader left it", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${webs.new.origin}/all`, false);
  const card = page.locator("article[data-item-id=fx-feed-12]");
  await card.evaluate((el) => {
    el.scrollIntoView();
    window.scrollBy(0, -240);
  });
  const before = await card.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  await card.locator("h3 a").click();
  await page.waitForURL(/\/items\/fx-feed-12$/);
  await page.goBack();
  await page.waitForURL(/\/all$/);
  await page.waitForFunction(() => document.querySelector("section[aria-busy=false] article[data-item-id=fx-feed-12]"));
  await page.waitForTimeout(400);
  const after = await card.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  assert.ok(Math.abs(after - before) <= 2, `${before} → ${after}`);
  await page.close();
});
