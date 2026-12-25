// Production SSR + browser against the labelled read-only demo API. No database, models or external network.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import type { z } from "zod";
import type { LawListed, V3LawDocuments } from "@amp/contracts/http/laws";
import { schemas } from "@amp/contracts/http/public";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

let browser: Browser,
  web: ChildProcess,
  origin = "";
let emptyNews = false,
  emptyPolicies = false,
  failNews = false,
  failPolicies = false;
let policyWithdrawn: string | null = null,
  policyRevision = 1,
  policyReads = 0,
  newsReads = 0;
const failedMaps = new Set<string>();
let withdrawn: string | null = null;
const argentina = { code: "AR", label: "阿根廷", label_en: "Argentina", parent: null };
const law = (id: string, headline: string): z.infer<typeof LawListed> => ({
  id,
  headline,
  summary: "合成说明",
  title: headline,
  original_title: "Resolución sintética",
  language: "es",
  place: argentina,
  instrument: "矿业秘书处决议",
  number: "1/2026",
  label: "矿业秘书处决议 1/2026",
  authority: "矿业秘书处",
  status: "in_force",
  basis: "register",
  importance: 3,
  themes: [],
  published: "2026-10-01",
  effective: null,
  comment_until: null,
  event: { kind: "published", date: "2026-10-01" },
  next: null,
  sets: [],
  project: null,
  url: "https://source.invalid/law",
  original_changed: false,
  policy_id: null,
});
const timeline = schemas.ReportGroupedTimelineResponse.parse(JSON.parse(readFileSync("tests/fixtures/timeline-response.json", "utf8")));
const now = new Date().toISOString();
const item = (id: string, title: string) => ({
  ...timeline.cards[0]!.item,
  id,
  title,
  publishedAt: now,
  timelineAt: now,
});
const places = [
  { code: "AR", label: "阿根廷" },
  { code: "CN", label: "中国" },
].map((one) => ({ ...one, kind: "country", news_scope: true, policy_scope: true, news_count: 6, policy_count: 5 }));
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  const send = (body: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (url.pathname === "/api/site/items/availability")
    return send(Object.fromEntries((url.searchParams.get("ids") ?? "").split(",").map((id) => [id, id === withdrawn ? "unavailable" : "public"])));
  if (url.pathname === "/api/site/jurisdictions") return send(places);
  if (url.pathname === "/api/site/pool") {
    newsReads++;
    if (failNews) return send({ code: "unavailable" }, 503);
    const code = url.searchParams.get("jurisdiction");
    const items = emptyNews
      ? []
      : Array.from({ length: 6 }, (_, i) => item(`demo-${code}-${i}`, `演示：${code}矿业动态${i + 1}`)).filter((one) => one.id !== withdrawn);
    return send(
      schemas.ReportGroupedPoolResponse.parse({
        filters: { channel: "all", category: null, tag: null, topic: null, q: null, tab: "time", jurisdiction: code },
        items,
        page: 1,
        pageCount: 1,
        total: items.length,
        todayCount: items.length,
        freshness: now,
        generatedAt: now,
      }),
    );
  }
  if (url.pathname === "/api/site/news-map") {
    const window = url.searchParams.get("window") as "1d" | "7d" | "30d";
    if (failedMaps.has(window)) return send({ code: "unavailable" }, 503);
    return send({
      window,
      from: new Date(Date.now() - 7 * 86400000).toISOString(),
      to: now,
      countries: places.map(({ code, label }) => ({ code, label, count: window === "1d" ? 3 : 12, previous: 1 })),
    });
  }
  if (url.pathname === "/api/v3/policies/documents") {
    policyReads++;
    if (failPolicies) return send({ code: "unavailable" }, 503);
    assert.equal(url.searchParams.get("page_size"), "5");
    const items = emptyPolicies
      ? []
      : Array.from({ length: 5 }, (_, i) =>
          law(`demo-law-${i}`, `演示法规 ${i + 1}${i === 1 && policyRevision > 1 ? `（修订${policyRevision}）` : ""}`),
        ).filter((one) => one.id !== policyWithdrawn);
    return send({
      content_version: `${policyRevision}`,
      generated_at: now,
      as_of: now.slice(0, 10),
      items,
      total: items.length,
      page: 1,
      page_size: 5,
      has_more: false,
      months: [],
      places: [],
      themes: [],
      statuses: [],
      coverage: [],
    } satisfies V3LawDocuments);
  }
  if (url.pathname === "/api/site/timeline")
    return send({
      ...timeline,
      cards: [{ key: "world", anchorAt: now, item: item("world", "全球演示动态"), group: null }],
      generatedAt: now,
    });
  return send({ code: "not_found" }, 404);
});

before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  web = spawn(process.execPath, ["apps/web/server.ts"], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      WEB_PORT: String(port),
      WEB_HOST: "127.0.0.1",
      SITE_URL: `http://127.0.0.1:${port}`,
      PRIVATE_HOST: "private.localhost",
      TRUST_PROXY: "false",
      API_BASE_URL: await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`),
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error(log)), 15000);
    const read = (chunk: Buffer) => {
      log += chunk;
      const match = log.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        origin = `http://127.0.0.1:${match[1]}`;
        clearTimeout(timer);
        resolve();
      }
    };
    web.stdout!.on("data", read);
    web.stderr!.on("data", read);
    web.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(log));
    });
  });
  browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update"],
  });
});
after(async () => {
  await browser?.close();
  if (web && web.exitCode === null) {
    web.kill("SIGTERM");
    await once(web, "exit");
  }
  await new Promise<void>((resolve) => api.close(() => resolve()));
});
const laws = (page: Page) => page.getByRole("region", { name: "法律法规" });
async function open(path = "/country/AR", width = 390) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 1000 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
    timezoneId: "America/Argentina/Buenos_Aires",
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await page.goto(`${origin}${path}`);
  // The page answers controls once it has started in the browser and made its first content check.
  await page.waitForLoadState("networkidle");
  return { context, page };
}

test("country news and laws are in the SSR HTML; the real page has counts, all reports, five laws and both onward links", async () => {
  const response = await fetch(`${origin}/country/AR`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /阿根廷矿业动态/);
  assert.match(html, /演示：AR矿业动态1/);
  assert.match(html, /演示法规 1/);
  assert.match(html, /rel="canonical" href="[^"?]+\/country\/AR"/);
  const { context, page } = await open("/country/AR", 1440);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("阿根廷矿业动态");
  await expect(page.getByText("今天 3 条 · 近 7 天 12 条", { exact: true })).toBeVisible();
  await expect(page.locator("a[href^='/items/demo-AR-']")).toHaveCount(6);
  await expect(page.locator("a[href^='/policies/demo-law-']")).toHaveCount(5);
  await expect(laws(page)).toContainText("矿业秘书处决议 1/2026 · 现在有效");
  await expect(laws(page).getByRole("heading")).toHaveText("法律法规（5 份）");
  assert.equal(await page.getByRole("link", { name: "更多阿根廷动态" }).getAttribute("href"), "/all?jurisdiction=AR");
  assert.equal(await laws(page).getByRole("link", { name: "查看全部" }).getAttribute("href"), "/policies/all?jurisdiction=AR");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await context.close();
});

test("only the launch country codes in their exact uppercase form exist", async () => {
  for (const path of ["/country/CL", "/country/ar", "/country/ARG", "/en/country/CL"]) assert.equal((await fetch(`${origin}${path}`)).status, 404, path);
});

test("country cards join the existing withdrawal guard and remove a withdrawn title and link", async () => {
  const { context, page } = await open();
  let version = "1";
  try {
    await page.route("**/api/site/content-version", (route) => route.fulfill({ json: { version: "1", withdrawalVersion: version } }));
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("[data-item-id='demo-AR-0']")).toHaveCount(1);
    withdrawn = "demo-AR-0";
    version = "2";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("status")).toContainText("有 1 条内容已撤回");
    await expect(page.getByRole("link", { name: "演示：AR矿业动态1" })).toHaveCount(0);
    await expect(page.locator("[data-item-id]")).toHaveCount(5);
  } finally {
    withdrawn = null;
    await context.close();
  }
});

test("what cannot be asked whether it still stands is said after three tries, and taken back once it can", async () => {
  const { context, page } = await open();
  let version = "1",
    answered = false;
  const asks = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  try {
    await page.route("**/api/site/content-version", (route) => route.fulfill({ json: { version: "1", withdrawalVersion: version } }));
    let asked = 0;
    await page.route("**/api/site/items/availability?**", (route) => {
      asked++;
      return answered ? route.continue() : route.fulfill({ status: 503, json: { code: "unavailable" } });
    });
    await page.reload({ waitUntil: "networkidle" });
    version = "2";
    const line = page.getByRole("status").filter({ hasText: "暂时无法确认最新内容" });
    for (const nth of [1, 2, 3]) {
      await expect(line).toHaveCount(0);
      await asks();
      await expect.poll(() => asked).toBe(nth);
      await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    }
    await expect(line).toBeVisible();
    await expect(page.locator("[data-item-id]")).toHaveCount(6);
    answered = true;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect(line).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("optional counts and policies can fail independently; unknown is never printed as zero", async () => {
  const { context, page } = await open();
  try {
    emptyPolicies = true;
    await page.reload();
    await expect(page.getByText("演示：AR矿业动态1")).toBeVisible();
    await expect(laws(page)).toHaveCount(0);
    // Laws that could not be read are not taken for none.
    emptyPolicies = false;
    failPolicies = true;
    await page.reload();
    await expect(page.getByText("演示：AR矿业动态1")).toBeVisible();
    await expect(laws(page)).toContainText("法律法规没读出来。");
    failPolicies = false;
    await laws(page).getByRole("link", { name: "重试" }).click();
    await expect(page.locator("a[href^='/policies/demo-law-']")).toHaveCount(5);
    failedMaps.add("1d");
    await page.reload();
    await expect(page.getByText("今天 3 条")).toHaveCount(0);
    await expect(page.getByText("近 7 天 12 条", { exact: true })).toBeVisible();
    failedMaps.add("7d");
    await page.reload();
    await expect(page.getByText(/今天 0 条|近 7 天 0 条|近 7 天 12 条/)).toHaveCount(0);
  } finally {
    emptyPolicies = false;
    failPolicies = false;
    failedMaps.clear();
    await context.close();
  }
});

test("empty news is honest; a failed read uses the same unavailable page and HTTP 503 as /all", async () => {
  const { context, page } = await open();
  try {
    emptyNews = true;
    assert.equal((await page.reload())!.status(), 200);
    await expect(page.getByText("阿根廷近期没有收录动态")).toBeVisible();
    await expect(page.getByRole("link", { name: "看全球精选" })).toHaveAttribute("href", "/");
    emptyNews = false;
    failNews = true;
    for (const path of ["/country/AR", "/all?jurisdiction=AR"]) {
      assert.equal((await page.goto(`${origin}${path}`))!.status(), 503);
      await expect(page.getByRole("heading", { name: /暂时/ })).toBeVisible();
    }
  } finally {
    emptyNews = false;
    failNews = false;
    await context.close();
  }
});

test("choosing China changes address and the remembered home country; worldwide returns home", async () => {
  const { context, page } = await open();
  await page.getByLabel("首页先看哪个国家 / 地区").selectOption("CN");
  await expect(page).toHaveURL(`${origin}/country/CN`);
  await page.goto(`${origin}/`);
  await expect(page.locator("[data-home-country='CN']")).toBeVisible();
  await page.goto(`${origin}/country/CN`);
  await page.getByLabel("首页先看哪个国家 / 地区").selectOption("world");
  await expect(page).toHaveURL(`${origin}/`);
  await expect(page.locator("[data-home-country='line']")).toContainText("选一个常看的国家");
  await context.close();
});

test("English titles, metadata and navigation stay in English", async () => {
  const { context, page } = await open("/en/country/AR");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Argentina mining news");
  await expect(page.locator("meta[name='description']")).toHaveAttribute("content", /mining announcements.*Argentina/);
  await expect(page.locator("link[rel='canonical']")).toHaveAttribute("href", /\/en\/country\/AR$/);
  await expect(page.getByRole("link", { name: "More news for Argentina" })).toHaveAttribute("href", "/en/all?jurisdiction=AR");
  await page.getByLabel("Country / region the home page opens with").selectOption("CN");
  await expect(page).toHaveURL(`${origin}/en/country/CN`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("China mining news");
  await context.close();
});

test("a law that is withdrawn or corrected changes on a page left open, and the news over it waits to be asked for", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", reducedMotion: "reduce" });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await page.clock.install();
  /** The reader is elsewhere for a little over a minute, and back. */
  const comeBack = async () => {
    const before = policyReads;
    await page.clock.fastForward(61_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => policyReads).toBeGreaterThan(before);
  };
  try {
    await page.route("**/api/site/content-version", (route) => route.fulfill({ json: { version: "1", withdrawalVersion: "1" } }));
    await page.goto(`${origin}/country/AR`);
    await expect(page.getByRole("link", { name: /^演示法规 1/ })).toBeVisible();
    await page.waitForLoadState("networkidle");
    // The news guard's own first reading is over before the laws alone change.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForLoadState("networkidle");
    const newsBefore = newsReads;
    policyWithdrawn = "demo-law-0";
    policyRevision = 2;
    await comeBack();
    await expect(page.locator("a[href='/policies/demo-law-0']")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^演示法规 2（修订2）/ })).toBeVisible();
    // Nobody left the page: it asks by itself now and then.
    policyRevision = 3;
    await page.clock.runFor(5 * 60_000);
    await expect(page.getByRole("link", { name: /^演示法规 2（修订3）/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^演示法规 2（修订2）/ })).toHaveCount(0);
    // No answer changes nothing, and the next one counts again.
    failPolicies = true;
    await comeBack();
    await expect(page.getByRole("link", { name: /^演示法规 2（修订3）/ })).toBeVisible();
    failPolicies = false;
    policyRevision = 4;
    await comeBack();
    await expect(page.getByRole("link", { name: /^演示法规 2（修订4）/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "演示：AR矿业动态1", exact: true })).toBeVisible();
    assert.equal(newsReads, newsBefore, "the laws are read by themselves, and leave the news reader's update controls alone");
  } finally {
    policyWithdrawn = null;
    policyRevision = 1;
    failPolicies = false;
    await context.close();
  }
});
