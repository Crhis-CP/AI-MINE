// The home page shows the reader's own country early (TASK-0633), right under what leads the page (TASK-1043): the
// device's time zone suggests it, the reader's own choice replaces it and is remembered, readers without one choose it
// with the map, and the HTML the server sends is the same for everyone. Run after `npm run build -w @amp/web`.
// Production web, synthetic read-only API.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { HOME_COUNTRIES, HOME_COUNTRY_BOOT_SCRIPT, homeCountryOf } from "../app/lib/home-country.ts";
import { countryOfZone } from "../app/lib/zones.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

let browser: Browser,
  web: ChildProcess,
  origin = "";
const asked: string[] = [];
/** Items taken down by an operator: no longer listed and answered as unavailable (TASK-0637 review). */
const withdrawn = new Set<string>();
let withdrawals = 1;
const now = new Date().toISOString();
const card = (id: string, title: string, score: number | null = null) => ({
  id,
  title,
  summary: "合成导读",
  reason: null,
  publishedAt: now,
  timelineAt: now,
  category: null,
  tags: [],
  score,
  selected: true,
  channel: "news",
  source: { name: "合成来源" },
});
const place = (code: string, label: string, news: number) => ({
  code,
  label,
  kind: "country",
  news_scope: true,
  policy_scope: false,
  news_count: news,
  policy_count: 0,
});
const province = (code: string, label: string, news: number) => ({ ...place(code, label, news), kind: "subdivision", parent: "CN" });
const LOCAL: Record<string, number> = { AR: 7, CN: 3, "CN-XJ": 2, "AR-A": 2 };
let argentinaProvince = false;
/** A country whose news cannot be read, and an answer held back until the test lets it go. */
let failing: string | null = null;
let held: Promise<void> | null = null;

const api = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://fixture");
  const send = (value: unknown) => {
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(value));
  };
  const country = url.searchParams.get("jurisdiction");
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: String(withdrawals) });
  if (url.pathname === "/api/site/items/availability")
    return send(Object.fromEntries((url.searchParams.get("ids") ?? "").split(",").map((id) => [id, withdrawn.has(id) ? "unavailable" : "public"])));
  if (url.pathname === "/api/site/jurisdictions")
    return send([
      place("AR", "阿根廷", 40),
      place("CN", "中国", 90),
      place("CL", "智利", 55),
      place("JP", "日本", 0),
      province("CN-XJ", "新疆维吾尔自治区", 8),
      province("CN-YN", "云南省", 0),
      ...(argentinaProvince ? [{ ...province("AR-A", "萨尔塔省", 2), parent: "AR" }] : []),
    ]);
  if (url.pathname === "/api/site/news-map")
    return send({
      window: url.searchParams.get("window") ?? "7d",
      from: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      to: now,
      countries: [
        { code: "AR", label: "阿根廷", count: 12, previous: 9 },
        { code: "CN", label: "中国", count: 30, previous: 30 },
      ],
    });
  if (url.pathname === "/api/site/timeline")
    return send({
      filters: { channel: "all", category: null, tag: null, topic: null, jurisdiction: country },
      cards: [
        { key: "world-a", anchorAt: now, item: card("world-a", "全球精选合成动态", 80), group: null },
        { key: "world-b", anchorAt: now, item: card("world-b", "全球精选第二条", 70), group: null },
      ],
      nextCursor: null,
      refreshAt: null,
      hot: null,
      dayCounts: {},
      generatedAt: now,
    });
  if (url.pathname === "/api/site/pool") {
    // The home block asks for the lean read: the newest few items, no source facets (TASK-0714/0717).
    if (url.searchParams.get("lean") !== "1") {
      res.statusCode = 400;
      return send({ code: "lean_expected" });
    }
    asked.push(country ?? "");
    await held;
    if (failing === country) {
      res.statusCode = 503;
      return send({ code: "unavailable" });
    }
    const n = LOCAL[country ?? ""] ?? 0;
    return send({
      filters: { channel: "all", category: null, tag: null, topic: null, jurisdiction: country, q: null, tab: "time" },
      items: Array.from({ length: n }, (_, i) => card(`${country}-${i}`, `${country} 合成动态 ${i + 1}`)).filter((item) => !withdrawn.has(item.id)),
      hot: [],
      facets: { sources: [], minerals: [] },
      page: 1,
      pageCount: 1,
      total: n,
      todayCount: n,
      freshness: now,
      generatedAt: now,
    });
  }
  res.statusCode = 404;
  send({ code: "not_found" });
});

before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  web = spawn(process.execPath, ["apps/web/server.ts"], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      PRIVATE_HOST: "private.localhost",
      TRUST_PROXY: "false",
      API_BASE_URL: await v3Origin(base),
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
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

async function open(timezoneId: string, path = "/") {
  const context = await browser.newContext({ timezoneId, viewport: { width: 390, height: 844 }, serviceWorkers: "block", reducedMotion: "reduce" });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await page.goto(`${origin}${path}`);
  return { context, page };
}

test("a time zone names one country; a zone that is nobody's names none", () => {
  assert.equal(countryOfZone("America/Argentina/Salta"), "AR");
  assert.equal(countryOfZone("America/Buenos_Aires"), "AR", "the older name some browsers still report");
  assert.equal(countryOfZone("Asia/Shanghai"), "CN");
  assert.equal(countryOfZone("Asia/Urumqi"), "CN");
  assert.equal(countryOfZone("Asia/Calcutta"), "IN");
  assert.equal(countryOfZone("America/Santiago"), "CL");
  assert.equal(countryOfZone("Australia/Perth"), "AU");
  for (const none of ["UTC", "Etc/GMT+3", "", null, undefined]) assert.equal(countryOfZone(none), null);
});

test("before the first paint the page knows, as the time zone table does, whether there is a country to make room for", () => {
  const zones = [
    ...Intl.supportedValuesOf("timeZone"),
    "America/Buenos_Aires",
    "America/Mendoza",
    "Asia/Chongqing",
    "PRC",
    "Asia/Calcutta",
    "UTC",
    "Etc/GMT+3",
    "",
  ];
  const joined = (code: string | null) => (code && HOME_COUNTRIES.includes(code) ? code : null);
  const marks = (stored: string | null, zone: string) => {
    const marked: string[] = [];
    runInNewContext(HOME_COUNTRY_BOOT_SCRIPT, {
      localStorage: { getItem: () => stored },
      Intl: {
        DateTimeFormat: class {
          resolvedOptions = () => ({ timeZone: zone });
        },
      },
      document: { currentScript: { parentNode: { setAttribute: (name: string) => marked.push(name) } } },
    });
    return marked.includes("data-expected");
  };
  for (const zone of zones) {
    assert.deepEqual(homeCountryOf(null, zone), { code: joined(countryOfZone(zone)), chosen: false }, zone);
    assert.equal(marks(null, zone), joined(countryOfZone(zone)) !== null, zone);
  }
  for (const [stored, zone, expected] of [
    ["CN", "UTC", true],
    ["AR", "Asia/Shanghai", true],
    ["world", "Asia/Shanghai", false],
    ["CL", "Asia/Shanghai", false],
    ["<broken>", "Asia/Shanghai", true],
  ] as const)
    assert.equal(marks(stored, zone), expected, `${stored} in ${zone}`);
});

const block = (page: Page, code: string) => page.locator(`[data-home-country='${code}']`);
const map = (page: Page) => page.getByRole("region", { name: "按国家看" });
const top = async (page: Page, text: string) => (await page.getByText(text, { exact: true }).first().boundingBox())!.y;

test("a device in Argentina finds Argentina's newest right under what leads the page, and nothing moves when they come", async () => {
  let release = () => {};
  held = new Promise((done) => {
    release = done;
  });
  const { context, page } = await open("America/Argentina/Buenos_Aires");
  try {
    const list = page.getByRole("button", { name: /今天还有 1 件/ });
    await expect(page.getByRole("status", { name: "正在加载" }).first()).toBeVisible();
    const before = (await list.boundingBox())!.y;
    release();
    const own = block(page, "AR");
    await expect(own.getByRole("heading", { level: 2 })).toHaveText("和阿根廷有关");
    await expect(own.getByText("近 7 天 12 条 · 按你设备的时区选的，可以换。")).toBeVisible();
    // The room was kept; short titles need a little less of it.
    const after = (await list.boundingBox())!.y;
    assert.ok(after <= before && before - after < 60, `the list went from ${before} to ${after}`);
    assert.ok((await top(page, "全球精选合成动态")) < (await top(page, "和阿根廷有关")), "what leads the page comes first");
    assert.ok((await top(page, "和阿根廷有关")) < (await top(page, "全球精选第二条")), "the country comes before the list");
    // Seven exist and five are read; two open the block on a phone, and the keyboard goes on with the third.
    await expect(own.getByRole("listitem")).toHaveCount(2);
    await own.getByRole("button", { name: "再看 3 条" }).press("Enter");
    await expect(own.getByRole("listitem")).toHaveCount(5);
    await expect(own.getByRole("link", { name: /AR 合成动态 3/ })).toBeFocused();
    await expect(own.getByRole("link", { name: "看阿根廷全部" })).toHaveAttribute("href", "/country/AR");
    // On a wide screen the five stand beside the list.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(own.getByRole("listitem")).toHaveCount(5);
    const [beside, second] = [await own.boundingBox(), await page.getByText("全球精选第二条").boundingBox()];
    assert.ok(beside!.x > second!.x + 300 && beside!.y < 900, "in the first screen, beside the list");
  } finally {
    release();
    held = null;
    await context.close();
  }
});

test("the reader's own choice replaces the guess and is kept; no country is a choice too", async () => {
  const { context, page } = await open("America/Argentina/Buenos_Aires");
  const choice = page.getByLabel("常看哪个国家");
  await expect(block(page, "AR")).toBeVisible();
  // Only the launch countries are offered (Chile has items but has not joined), in name order, after “no country”.
  assert.deepEqual(await choice.locator("option").allTextContents(), ["全球（不指定）", "阿根廷", "中国"]);
  await choice.focus();
  await choice.selectOption("CN");
  await expect(block(page, "CN").getByRole("heading")).toHaveText("和中国有关");
  await expect(block(page, "CN").getByRole("listitem")).toHaveCount(3); // one more than two opens nothing
  await expect(choice).toBeFocused();
  await expect(page.getByText("按你设备的时区选的，可以换。")).toHaveCount(0); // it is the reader's choice now
  await page.reload();
  await expect(block(page, "CN")).toBeVisible();
  await choice.selectOption("world");
  await expect(block(page, "line")).toContainText("选一个常看的国家");
  await expect(block(page, "CN")).toHaveCount(0);
  // Opened again, the page starts with the picks and keeps the choice with the map.
  await page.reload();
  await expect(map(page).locator("[data-home-country='line']")).toBeVisible();
  await expect(block(page, "line")).toHaveCount(1);
  assert.ok((await top(page, "全球精选第二条")) < (await top(page, "按国家看")));
  await context.close();
});

test("a country that has not joined, or a zone of no country, opens with the world and can choose one with the map", async () => {
  for (const zone of ["Asia/Tokyo", "America/Santiago", "UTC"]) {
    const { context, page } = await open(zone);
    await expect(map(page).locator("[data-home-country='line']")).toContainText("选一个常看的国家");
    await expect(page.getByText("全球精选合成动态")).toBeVisible();
    await expect(page.getByRole("heading", { name: /^和.+有关$/ })).toHaveCount(0);
    // Its news comes where it was chosen; the next visit opens with it.
    await page.getByLabel("常看哪个国家").selectOption("AR");
    await expect(map(page).locator("[data-home-country='AR']").getByRole("listitem")).toHaveCount(2);
    await page.reload();
    await expect(page.locator("[data-local] [data-home-country='AR']")).toBeVisible();
    await expect(map(page).locator("[data-home-country]")).toHaveCount(0);
    await context.close();
  }
});

test("a launch country with nothing collected yet, or whose news cannot be read, says which", async () => {
  LOCAL.CN = 0;
  try {
    const { context, page } = await open("Asia/Shanghai");
    await expect(block(page, "line")).toContainText("中国最近没有新收录的资讯。");
    await expect(page.getByText("全球精选合成动态")).toBeVisible();
    LOCAL.CN = 3;
    failing = "CN";
    await page.reload();
    await expect(block(page, "line").getByRole("alert")).toContainText("中国的最新资讯没读出来。");
    failing = null;
    await block(page, "line").getByRole("button", { name: "重试" }).click();
    await expect(block(page, "CN").getByRole("listitem")).toHaveCount(3);
    await context.close();
  } finally {
    LOCAL.CN = 3;
    failing = null;
  }
});

const more = (page: Page) => page.getByRole("button", { name: /^再看 \d+ 条$/ }).click();

test("a reader in China can put a province first: its items lead, the country's fill the rest, and the choice is kept", async () => {
  const { context, page } = await open("Asia/Shanghai");
  const own = block(page, "CN"),
    province = page.getByLabel("优先看哪个省份");
  await expect(own.getByRole("listitem")).toHaveCount(3);
  // Only provinces that have items are offered.
  assert.deepEqual(await province.locator("option").allTextContents(), ["全国", "新疆维吾尔自治区"]);
  await province.selectOption("CN-XJ");
  await expect(own.locator("[data-near]")).toHaveCount(2);
  await more(page);
  await expect(own.getByRole("listitem")).toHaveCount(5);
  assert.deepEqual(
    await own
      .getByRole("listitem")
      .allTextContents()
      .then((rows) => rows.map((row) => row.startsWith("本省"))),
    [true, true, false, false, false],
  );
  await expect(own.getByRole("listitem").first()).toContainText("CN-XJ 合成动态 1");
  assert.match((await own.getByRole("link", { name: "看新疆维吾尔自治区全部" }).getAttribute("href"))!, /^\/all\?jurisdiction=CN-XJ&from=/);
  await page.reload();
  await expect(page.locator("[data-home-country='CN'] [data-near]")).toHaveCount(2);
  // Another country starts without a province, and coming back finds it again.
  await page.getByLabel("常看哪个国家").selectOption("AR");
  await expect(block(page, "AR").locator("[data-item-id]")).toHaveCount(5);
  await expect(province).toHaveCount(0); // Argentina's items are not sorted by province yet
  await expect(page.locator("[data-near]")).toHaveCount(0);
  await page.getByLabel("常看哪个国家").selectOption("CN");
  await expect(page.locator("[data-home-country='CN'] [data-near]")).toHaveCount(2);
  await province.selectOption("");
  await expect(own.getByRole("listitem")).toHaveCount(3);
  await expect(page.locator("[data-near]")).toHaveCount(0);
  await context.close();
});

test("a reader in Argentina can put Salta first and keep the province choice", async () => {
  argentinaProvince = true;
  const { context, page } = await open("America/Argentina/Salta");
  try {
    const own = block(page, "AR");
    await expect(own.locator("[data-item-id]")).toHaveCount(5);
    assert.deepEqual(await page.getByLabel("优先看哪个省份").locator("option").allTextContents(), ["全国", "萨尔塔省"]);
    await page.getByLabel("优先看哪个省份").selectOption("AR-A");
    await expect(own.locator("[data-near]")).toHaveCount(2);
    await expect(own.locator("[data-item-id]")).toHaveCount(5);
    await expect(own.getByRole("listitem").first()).toContainText("AR-A 合成动态 1");
    await page.reload();
    await expect(page.locator("[data-home-country='AR'] [data-near]")).toHaveCount(2);
  } finally {
    argentinaProvince = false;
    await context.close();
  }
});

test("an item taken down while the page is open leaves the country block, even when nothing else on the page went", async () => {
  const { context, page } = await open("America/Argentina/Buenos_Aires");
  const own = block(page, "AR");
  await more(page);
  await expect(own.getByRole("listitem")).toHaveCount(5);
  await expect(own.locator("[data-item-id='AR-0']")).toHaveCount(1);
  withdrawn.add("AR-0");
  withdrawals += 1;
  try {
    // The guard checks on focus; only the country block shows AR-0, the worldwide picks are untouched.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(own.locator("[data-item-id='AR-0']")).toHaveCount(0, { timeout: 10_000 });
    await expect(own.getByText("AR 合成动态 1", { exact: true })).toHaveCount(0);
    // Nothing new is waiting, so the next item fills the gap, as on the other lists.
    await expect(own.locator("[data-item-id]")).toHaveCount(5);
    await expect(own.locator("[data-item-id='AR-5']")).toHaveCount(1);
    await expect(page.getByText("全球精选合成动态")).toBeVisible();
  } finally {
    withdrawn.clear();
    withdrawals += 1;
    await context.close();
  }
});

test("the country list has the most news first, and the provinces of each country under its name", async () => {
  argentinaProvince = true;
  const { context, page } = await open("Asia/Tokyo");
  try {
    const country = page.locator("[data-country-select]").first();
    const groups = country.locator("optgroup");
    await expect(groups).toHaveCount(3);
    assert.deepEqual(
      await groups.evaluateAll((all) => all.map((one) => [(one as HTMLOptGroupElement).label, ...[...one.children].map((option) => option.textContent)])),
      [
        ["国家", "中国（90）", "智利（55）", "阿根廷（40）", "日本（0）"],
        ["中国 · 省区", "新疆维吾尔自治区（8）", "云南省（0）"],
        ["阿根廷 · 省区", "萨尔塔省（2）"],
      ],
    );
    // What belongs to no country is one choice, after all the countries.
    assert.deepEqual(await country.locator("> option").allTextContents(), ["全球", "其他"]);
  } finally {
    argentinaProvince = false;
    await context.close();
  }
});

test("a filtered home page asked for something else: no country block, and no country is read", async () => {
  asked.length = 0;
  const { context, page } = await open("America/Argentina/Buenos_Aires", "/?jurisdiction=CL");
  await expect(page.getByText("全球精选合成动态")).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator("[data-home-country]")).toHaveCount(0);
  assert.deepEqual(asked, []);
  await context.close();
});

test("the English interface names the country in English", async () => {
  const { context, page } = await open("America/Argentina/Buenos_Aires", "/en");
  await expect(block(page, "AR").getByRole("heading")).toHaveText("Involving Argentina");
  await expect(page.getByRole("link", { name: "All news from Argentina" })).toHaveAttribute("href", "/en/country/AR");
  await context.close();
});

test("the server sends every reader the same page: the country block is not in the HTML", async () => {
  const html = await (await fetch(`${origin}/`)).text();
  assert.doesNotMatch(html, /data-home-country|和.+?有关<|合成动态 \d/);
  assert.match(html, /全球精选合成动态/);
});
