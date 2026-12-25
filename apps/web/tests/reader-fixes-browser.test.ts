// Run after `npm run build --workspace @amp/web`. The reader defects the Owner hit on the live site (TASK-0568),
// end to end on the production web server with a synthetic read-only API: the news map on phones and where a
// country leads, the desktop header search, the light/dark switch on every phone page, and the country chips on
// 全部动态. No external network or accounts.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

let browser: Browser,
  web: ChildProcess,
  origin = "";
const now = new Date();
const today = beijingDate(now);
/** The map's window starts at a Beijing midnight, as the API computes it. */
const windowFrom = (days: number) => beijingMidnight(addDays(today, 1 - days)).toISOString();
const pools: URLSearchParams[] = [];
/** Reads to answer with 503 before answering normally: a service restarting or a flaky connection. */
const failing = { map: 0, jurisdictions: 0 };

const JURISDICTIONS = [
  ["CL", "智利", 40],
  ["AU", "澳大利亚", 35],
  ["CA", "加拿大", 30],
  ["PE", "秘鲁", 25],
  ["CD", "刚果（金）", 20],
  ["ZA", "南非", 15],
  ["AR", "阿根廷", 12],
  ["US", "美国", 10],
  ["MN", "蒙古", 5],
  ["KZ", "哈萨克斯坦", 0],
] as const;

/** Two events of the ranking, told by outlets with long names, as the live ones often are. */
const HOT = [1, 2].map((rank) => ({
  rank,
  story: { publicId: `hot-${rank}`, title: "合成事件：铜矿酸性溶液外泄遭调查与停产" },
  heat: 85 - rank,
  trend: "up",
  trendPct: 38,
  badges: ["surge"],
  participantCount: 11,
  sourceCount: 12,
  signalCount: 40,
  reportCount: 12,
  sourceNames: ["Minería en Línea · 行业资讯", "Nueva Minería y Energía"],
  latestAt: now.toISOString(),
  firstReportAt: new Date(now.getTime() - 30 * 3_600_000).toISOString(),
  representative: null,
  spark: Array.from({ length: 24 }, (_, hour) => 60 + hour),
  summary: "合成综述：公司旗下铜矿因电气故障，酸性含铜溶液排入河谷，监管部门立案，矿区停产。",
  latest: "合成最新进展：高管被传唤并须完成整改",
}));

const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  const path = url.pathname;
  if (path === "/api/site/meta") return send({ changelogVersion: null });
  if (path === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (path === "/api/site/stats")
    return send({ sources: 1, sourceKinds: {}, heatOnlySources: 0, items: 1, selected: 1, dailies: 0, day: { collected: 0, selected: 0 } });
  if (path === "/api/site/timeline")
    return send({
      filters: { channel: "all", category: null, tag: null, topic: null },
      cards: [],
      nextCursor: null,
      refreshAt: null,
      hot: null,
      dayCounts: {},
      generatedAt: now.toISOString(),
    });
  if ((path === "/api/site/news-map" && failing.map > 0) || (path === "/api/site/jurisdictions" && failing.jurisdictions > 0)) {
    if (path === "/api/site/news-map") failing.map--;
    else failing.jurisdictions--;
    res.statusCode = 503;
    return send({ error: "unavailable" });
  }
  if (path === "/api/site/news-map") {
    const window = (url.searchParams.get("window") ?? "7d") as "1d" | "7d" | "30d";
    const days = { "1d": 1, "7d": 7, "30d": 30 }[window];
    return send({
      window,
      from: windowFrom(days),
      to: now.toISOString(),
      countries: [
        { code: "CL", label: "智利", count: 9 * days, previous: 2 },
        { code: "PE", label: "秘鲁", count: 2 * days, previous: 1 },
        { code: "AR", label: "阿根廷", count: days, previous: 0 },
        { code: "AU", label: "澳大利亚", count: 4 * days, previous: 3 },
      ],
    });
  }
  if (path === "/api/site/jurisdictions")
    return send(
      JURISDICTIONS.map(([code, label, count]) => ({
        code,
        label,
        kind: "country",
        news_scope: true,
        policy_scope: false,
        news_count: count,
        policy_count: 0,
      })),
    );
  if (path === "/api/site/hot") return send({ computedAt: now.toISOString(), ruleVersion: "fixture-1", windowHours: 72, entries: HOT });
  if (path === "/api/v3/policies/documents")
    return send({
      content_version: "test",
      generated_at: "2026-11-01T00:00:00.000Z",
      as_of: "2026-11-01",
      items: [],
      total: 0,
      page: 1,
      page_size: 5,
      has_more: false,
      months: [],
      places: [],
      themes: [],
      statuses: [],
      coverage: [],
    });
  if (path === "/api/site/pool") {
    pools.push(url.searchParams);
    return send({
      filters: {
        channel: "all",
        category: url.searchParams.get("category"),
        tag: null,
        topic: null,
        jurisdiction: url.searchParams.get("jurisdiction"),
        q: url.searchParams.get("q"),
        tab: "time",
        from: url.searchParams.get("from"),
      },
      items: [],
      page: 1,
      pageCount: 1,
      total: 0,
      todayCount: 0,
      freshness: now.toISOString(),
      generatedAt: now.toISOString(),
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
      PRIVATE_API_BASE_URL: base,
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

/** A fresh browser that may only reach the local web server; the caller closes it. */
async function open(width: number, touch = false): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page, errors };
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test("phones and tablets show the news map, and a country opens all its news of the window", { timeout: 60000 }, async () => {
  for (const width of [344, 375, 390, 430, 800]) {
    const { context, page, errors } = await open(width, true);
    try {
      await page.goto(origin);
      const map = page.getByRole("region", { name: "按国家看" });
      await expect(map).toBeVisible();
      await expect(map.getByRole("link", { name: /智利/ })).toBeVisible();
      assert.ok((await overflow(page)) <= 1, `no sideways scroll at ${width}px`);
      await page.screenshot({ path: `.verify/reader-fixes-home-${width}.png` });
      // The dots of neighbours are too close for a finger (Argentina's, next to Chile's): it has their names to press.
      const country = map.getByRole("link", { name: /阿根廷/ });
      const { width: wide, height } = (await country.boundingBox())!;
      assert.ok(wide >= 44 && height >= 44, `${Math.round(wide)}×${Math.round(height)} at ${width}px`);
      await country.tap();
      await expect(page).toHaveURL(`${origin}/all?jurisdiction=AR&from=${addDays(today, -6)}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  const { context, page } = await open(390, true);
  try {
    await page.goto(origin);
    const map = page.getByRole("region", { name: "按国家看" });
    await expect(map.getByRole("link", { name: /智利/ })).toHaveAttribute("href", `/all?jurisdiction=CL&from=${addDays(today, -6)}`);
    await map.getByLabel("统计多久").selectOption({ label: "近 30 天" });
    await expect(map.getByRole("link", { name: /智利/ })).toHaveAttribute("href", `/all?jurisdiction=CL&from=${addDays(today, -29)}`);
    await map.getByRole("link", { name: /智利/ }).tap();
    await expect(page).toHaveURL(`${origin}/all?jurisdiction=CL&from=${addDays(today, -29)}`);
    assert.equal(pools.at(-1)?.get("jurisdiction"), "CL");
    assert.equal(pools.at(-1)?.get("from"), addDays(today, -29));
    // The country stays named on 全部动态, and 精选 for the same country is one tap away in the phone bar (TASK-0587).
    // The bar's own name for it opens the choice of another, or of none (TASK-1043).
    await expect(page.getByRole("navigation", { name: "看精选、全部或热点榜" }).getByRole("link", { name: "精选" })).toHaveAttribute(
      "href",
      "/?jurisdiction=CL",
    );
    await page.getByRole("button", { name: "筛选：智利" }).tap();
    await page.getByRole("dialog").getByRole("combobox", { name: "国家 / 地区" }).selectOption({ label: "全球" });
    await expect(page).toHaveURL(`${origin}/all?from=${addDays(today, -29)}`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "筛选：全球" })).toBeVisible();
  } finally {
    await context.close();
  }
  // English: the map's link stays in English and the country is named in English.
  const english = await open(390, true);
  try {
    await english.page.goto(`${origin}/en`);
    await expect(english.page.getByRole("region", { name: "By country" }).getByRole("link", { name: /Chile/ })).toHaveAttribute(
      "href",
      `/en/all?jurisdiction=CL&from=${addDays(today, -6)}`,
    );
  } finally {
    await english.context.close();
  }
});

test("a map or country list read that fails once is read again, so the dots and chips still appear", { timeout: 60000 }, async () => {
  // TASK-0568 went live while the service restarted; a first read that failed left the phone map empty.
  failing.map = 1;
  failing.jurisdictions = 1;
  const { context, page } = await open(390, true);
  try {
    await page.goto(origin);
    const map = page.getByRole("region", { name: "按国家看" });
    await expect(map.getByRole("link", { name: /智利/ })).toBeVisible({ timeout: 15000 });
    assert.equal(failing.map, 0, "the first map read did fail");
    await expect(map.getByText("地图没读出来。")).toHaveCount(0);
  } finally {
    await context.close();
  }
  failing.jurisdictions = 1;
  const desktop = await open(1440, false);
  try {
    await desktop.page.goto(`${origin}/all`);
    await expect(desktop.page.locator("select[data-country-select] option", { hasText: "智利" }).first()).toBeAttached({ timeout: 15000 });
    assert.equal(failing.jurisdictions, 0, "the first country-list read did fail");
  } finally {
    await desktop.context.close();
  }
});

test("the ranking's cards keep all they say inside them on a phone, in both languages", { timeout: 60000 }, async () => {
  for (const [path, width] of [
    ["/hot", 390],
    ["/hot", 320],
    ["/en/hot", 390],
    ["/en/hot", 320],
  ] as const) {
    const { context, page, errors } = await open(width, true);
    try {
      await page.goto(`${origin}${path}`);
      const cards = page.getByRole("main").getByRole("article");
      await expect(cards).toHaveCount(2);
      const cut = await cards.evaluateAll((all) =>
        all.flatMap((card) => {
          const edge = Math.min(card.getBoundingClientRect().right, innerWidth);
          return [card, ...card.querySelectorAll("*")]
            .filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > edge + 1)
            .map((el) => `${el.tagName} ${el.textContent}`);
        }),
      );
      assert.deepEqual(cut, [], `${path} at ${width}px`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test("the desktop header searches 全部动态 in the page's language", { timeout: 60000 }, async () => {
  const { context, page, errors } = await open(1280);
  try {
    await page.goto(`${origin}/hot`);
    const search = page.getByRole("banner").getByRole("search");
    const field = search.getByRole("searchbox", { name: "搜索" });
    await expect(field).toHaveAttribute("placeholder", "搜索资讯与法规");
    await field.fill("  铜矿  ");
    await field.press("Enter");
    await expect(page).toHaveURL(`${origin}/all?q=${encodeURIComponent("铜矿")}`);
    // Empty input stays put.
    await page.goto(`${origin}/hot`);
    await page.getByRole("banner").getByRole("searchbox").press("Enter");
    await expect(page).toHaveURL(`${origin}/hot`);
    await page.goto(`${origin}/en/hot`);
    const englishField = page.getByRole("banner").getByRole("searchbox", { name: "Search" });
    await expect(page.getByRole("banner").getByRole("search").locator("form")).toHaveAttribute("action", "/en/all");
    await englishField.fill("copper");
    await englishField.press("Enter");
    await expect(page).toHaveURL(`${origin}/en/all?q=copper`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a tap on the light/dark switch while the page is still loading is not lost, and counts once", { timeout: 60000 }, async () => {
  // TASK-0568 Q4: on a phone, /daily took long enough to start that a tap on the switch before then did nothing.
  const { context, page } = await open(390, true);
  try {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Hold the page's scripts back so the tap lands before the page's own code runs.
    await page.route(/\/assets\/.*\.js(\?.*)?$/, async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(`${origin}/all`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.locator("[data-theme-toggle]").filter({ visible: true }).tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    assert.equal(await page.evaluate(() => localStorage.getItem("amp-theme")), "dark", "the choice is kept for the next page");
    release();
    const toggle = page.locator("[data-theme-toggle]").filter({ visible: true });
    // Once the page's own code runs, the switch shows the state the tap chose, and the tap was not replayed.
    await expect(toggle).toHaveAttribute("aria-label", "切换到浅色");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await toggle.tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  } finally {
    await context.close();
  }
});

test("every phone page has the light/dark switch at the top; on desktops it is the 外观 row of the 更多 menu", { timeout: 90000 }, async () => {
  const { context, page, errors } = await open(390, true);
  try {
    // Pages with their own top bar, and pages that get the shell's top row instead.
    for (const path of ["/", "/all", "/hot", "/more", "/changelog", "/topics", "/nothing-here"]) {
      await page.goto(`${origin}${path}`);
      const toggles = page.locator("[data-theme-toggle]").filter({ visible: true });
      await expect(toggles, path).toHaveCount(1);
      const top = await toggles.first().evaluate((el) => el.getBoundingClientRect().top);
      assert.ok(top < 60, `${path}: the switch is in the top bar (${top}px)`);
      assert.ok((await overflow(page)) <= 1, `${path}: no sideways scroll`);
    }
    await page.goto(`${origin}/all`);
    const toggle = page.locator("[data-theme-toggle]").filter({ visible: true });
    const label = await toggle.getAttribute("aria-label");
    assert.match(label ?? "", /^切换到(深色|浅色)$/);
    await toggle.tap();
    const after = label === "切换到深色" ? "dark" : "light";
    await expect(page.locator("html")).toHaveAttribute("data-theme", after);
    await expect(toggle).toHaveAttribute("aria-label", after === "dark" ? "切换到浅色" : "切换到深色");
    await page.goto(`${origin}/en/more`);
    await expect(page.locator("[data-theme-toggle]").filter({ visible: true })).toHaveAttribute("aria-label", /^Switch to (dark|light)$/);
    // At 344px the feed bar still fits its controls.
    await page.setViewportSize({ width: 344, height: 800 });
    await page.goto(`${origin}/all`);
    const bar = page.locator("[data-phone-bar]");
    const right = await bar.evaluate((el) => Math.max(...[...el.querySelectorAll("a,button")].map((c) => c.getBoundingClientRect().right)));
    assert.ok(right <= 344, `the phone bar's controls stay on screen (${right}px)`);
    const overlap = await bar.evaluate((el) => {
      const [left, center, end] = [...el.querySelector("div")!.children].map((c) => c.getBoundingClientRect());
      return left!.right > center!.left + 1 || center!.right > end!.left + 1;
    });
    assert.equal(overlap, false, "the three parts of the phone bar do not overlap at 344px");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
  const desktop = await open(1280);
  try {
    await desktop.page.goto(`${origin}/hot`);
    // TASK-0946: the header keeps search, 追踪 and "更多"; language and appearance are rows of that menu.
    const menu = desktop.page.getByRole("banner").locator("[data-more-menu]");
    await expect(desktop.page.locator("[data-theme-toggle]").filter({ visible: true })).toHaveCount(0);
    await menu.locator("summary").click();
    const toggle = menu.getByRole("button", { name: /^切换到(深色|浅色)$/ });
    await expect(toggle).toBeVisible();
    await expect(menu.getByText("外观", { exact: true })).toBeVisible();
    await desktop.page.screenshot({ path: ".verify/reader-fixes-header-1280.png", clip: { x: 0, y: 0, width: 1280, height: 400 } });
    const before = await toggle.getAttribute("aria-label");
    await toggle.click();
    await expect(desktop.page.locator("html")).toHaveAttribute("data-theme", before === "切换到深色" ? "dark" : "light");
    assert.equal(await desktop.page.locator("[data-phone-fallback-bar]").isVisible(), false);
  } finally {
    await desktop.context.close();
  }
});

test("a chosen country can be read as 精选 or 全部, keeping the other conditions; no second row of country chips", { timeout: 60000 }, async () => {
  // Owner 2026-11-07: the chip row repeated the country select and the map; from the map a reader wants 精选 or 全部.
  for (const width of [1280, 390]) {
    const { context, page, errors } = await open(width, width < 961);
    try {
      await page.goto(`${origin}/all?category=commodity_market`);
      await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "按国家查看" })).toHaveCount(0);
      await page.goto(`${origin}/all?category=commodity_market&jurisdiction=PE`);
      if (width >= 961) {
        // The switch goes between the two under the same conditions, and the filters name them (TASK-1043).
        const scope = page.locator("[data-news-scope]").filter({ visible: true });
        await expect(page.locator("select[data-country-select]")).toHaveValue("PE");
        const picks = scope.getByRole("link", { name: "精选", exact: true });
        await expect(picks).toHaveAttribute("href", "/?category=commodity_market&jurisdiction=PE");
        await expect(scope.getByRole("link", { name: "全部", exact: true })).toHaveAttribute("aria-current", /page|true/);
        await page.screenshot({ path: `.verify/reader-fixes-all-${width}.png` });
        await picks.click();
        await expect(page).toHaveURL(`${origin}/?category=commodity_market&jurisdiction=PE`);
        await expect(page.getByRole("heading", { level: 1, name: "精选：秘鲁 · 市场价格" })).toBeAttached();
        await expect(page.locator("select[data-country-select]")).toHaveValue("PE");
        await scope.getByRole("link", { name: "全部", exact: true }).click();
        await expect(page).toHaveURL(`${origin}/all?category=commodity_market&jurisdiction=PE`);
      } else {
        await expect(page.getByRole("button", { name: "筛选：秘鲁 · 市场价格" })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "看精选、全部或热点榜" }).getByRole("link", { name: "精选" })).toHaveAttribute(
          "href",
          "/?category=commodity_market&jurisdiction=PE",
        );
        await page.screenshot({ path: `.verify/reader-fixes-all-${width}.png` });
      }
      assert.ok((await overflow(page)) <= 1, `no sideways scroll at ${width}px`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  const english = await open(1280);
  try {
    await english.page.goto(`${origin}/en/all?jurisdiction=CL`);
    const scope = english.page.locator("[data-news-scope]").filter({ visible: true });
    await expect(english.page.locator("select[data-country-select] option:checked")).toContainText("Chile");
    await expect(scope.getByRole("link", { name: "Picks", exact: true })).toHaveAttribute("href", /^\/en\/?\?jurisdiction=CL$/);
  } finally {
    await english.context.close();
  }
});

test("foldables, small and large phones, landscape and tablets: no sideways scroll and the country switch fits the screen", { timeout: 120000 }, async () => {
  // Owner 2026-11-08: “手机端考虑到那种折叠屏……还有 iPhone 最新版……这些适配性”. Widths of real devices in CSS pixels.
  const devices: [string, number, number][] = [
    ["Galaxy Z Fold cover", 344, 882],
    ["iPhone SE", 375, 667],
    ["Galaxy Z Flip", 412, 914],
    ["iPhone Pro Max", 440, 956],
    ["iPad mini", 744, 1133],
    ["Galaxy Z Fold open", 884, 1104],
    ["iPhone landscape", 932, 430],
    ["iPad landscape", 1180, 820],
  ];
  for (const [name, width, height] of devices) {
    const touch = width < 1024;
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      for (const path of ["/", "/all?jurisdiction=PE", "/hot"]) {
        await page.goto(`${origin}${path}`);
        await expect(page.locator("#main")).toBeVisible();
        assert.ok((await overflow(page)) <= 1, `${name} ${width}×${height} ${path}: no sideways scroll`);
      }
      // The 精选 | 全部 switch for the chosen country is on screen and fully inside it.
      await page.goto(`${origin}/all?jurisdiction=PE`);
      const picks = page.locator("[data-news-scope], [data-feed-scope]").filter({ visible: true }).getByRole("link", { name: "精选", exact: true }).first();
      await expect(picks).toBeVisible();
      const box = await picks.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `${name}: the switch is inside the screen (${JSON.stringify(box)})`);
      await page.screenshot({ path: `.verify/device-${width}x${height}.png` });
      assert.deepEqual(errors, [], name);
    } finally {
      await context.close();
    }
  }
});

test("a dual-screen or unfolded device spanning the hinge keeps content off the fold", { timeout: 60000 }, async () => {
  // A vertical fold in the middle of a 1114×705 spanned viewport (Chromium's display-feature emulation): the
  // horizontal-viewport-segments rule in base.css keeps the reading column clear of the hinge.
  const context = await browser.newContext({ viewport: { width: 1114, height: 705 }, reducedMotion: "reduce" });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setDisplayFeaturesOverride" as never, { features: [{ orientation: "vertical", offset: 540, maskLength: 34 }] } as never);
    await page.goto(`${origin}/all`);
    const segments = await page.evaluate(() => matchMedia("(horizontal-viewport-segments: 2)").matches);
    assert.ok((await overflow(page)) <= 1, "no sideways scroll when spanned");
    await page.screenshot({ path: ".verify/device-spanned-1114x705.png" });
    // Older Chromium may not emulate segments; then only the no-overflow check applies.
    if (segments) {
      const heading = await page.getByRole("heading", { level: 1 }).first().boundingBox();
      assert.ok(heading && (heading.x + heading.width <= 540 || heading.x >= 574), `the page title stays off the hinge (${JSON.stringify(heading)})`);
    }
  } finally {
    await context.close();
  }
});
