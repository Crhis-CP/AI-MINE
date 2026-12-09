// The rewritten home page (TASK-0907) beside the old one: both production builds read the same answers
// (fixtures/reader-home, made by tests/reader-home-fixtures.test.ts from the real reads) and one Chromium page opens
// each address in both, in both languages, on a wide screen and a phone, with the device's time zone in Argentina so
// the reader's country block opens. The page must read the same: the board, the map, the country block, the timeline
// with every list a card opens and every further page loaded; before the first pick and when the picks cannot be read,
// too. The new page must read v3, never the site's timeline, pool, map or group lists.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, type BrowserContext, chromium, type Page } from "@playwright/test";
import { V3Timeline } from "@amp/contracts/http/v3";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/reader-home/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
const timelines = read("timeline") as Record<string, { site: Record<string, unknown>; v3: Record<string, unknown> }>;
const side = read("side");
const waiting = read("waiting");
for (const value of Object.values(timelines)) V3Timeline.parse(value.v3);

/** What the synthetic API answers: the seeded picks, the same reports before the first pick, or picks that cannot be read. */
const state = { scenario: "picks" as "picks" | "waiting" | "unavailable", version: "1" };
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
  const fail = () => {
    res.statusCode = 500;
    send({ code: "internal" });
  };
  const path = url.pathname;
  reads.push(path);
  if (path === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (path === "/api/site/content-version") return send({ version: state.version, withdrawalVersion: "1" });
  if (path === "/api/site/timeline" || path === "/api/v3/timeline") {
    const which = path === "/api/site/timeline" ? "site" : "v3";
    if (state.scenario === "waiting") return send(waiting[path]);
    if (state.scenario === "unavailable") {
      const empty = waiting[path] as Record<string, unknown>;
      return send(which === "v3" ? { ...empty, featured_started: null } : empty);
    }
    const category = url.searchParams.get("category");
    const name = url.searchParams.get("cursor") ? "second" : category === "capital_ma" ? "category" : category ? "empty" : "first";
    const answer = timelines[name]![which];
    // The board joins an unfiltered list only; a country's list here is the whole first page, as both pages read it.
    return send(which === "site" && url.searchParams.get("jurisdiction") ? { ...answer, hot: null } : answer);
  }
  if (path === "/api/site/stats") return state.scenario === "unavailable" ? fail() : send(waiting[path]);
  if (path === "/api/site/pool" || path === "/api/v3/feed") {
    if (url.searchParams.get("jurisdiction") === "AR") return send(side[`${path}?jurisdiction=AR`]);
    return send(waiting[path]);
  }
  if (path === "/api/site/news-map" || path === "/api/v3/news-map") return send(side[`${path}?window=${url.searchParams.get("window") ?? "7d"}`]);
  const fixed = side[path];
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
      AMP_RELEASE: "reader-home-test",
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

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
async function newContext(width: number): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width, height: 1000 }, timezoneId: "America/Argentina/Buenos_Aires" });
  await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
  return context;
}

/** What a reader sees of the page: the content under the shell, line by line, and its links. */
async function readPage(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector("section[aria-busy]") as HTMLElement | null;
    return {
      lines: (content?.innerText ?? "")
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean),
      links: [...(content?.querySelectorAll("a[href]") ?? [])].map((a) => a.getAttribute("href")),
    };
  });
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

/**
 * Opens a home address and waits until everything drawn after hydration is in: the map's counts and, on the unfiltered
 * page, the country block. `all` then opens every list a card opens and loads every further page of the timeline.
 */
async function open(page: Page, url: string, { country, all }: { country: boolean; all: boolean }) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(
    (country) => {
      const map = document.querySelector("#world-map")?.closest("section")?.querySelector("p")?.textContent ?? "";
      return document.querySelector("section[aria-busy=false]") && !/正在读取|Loading/.test(map) && (!country || document.querySelector("[data-home-country]"));
    },
    country,
    { timeout: 10_000 },
  );
  if (!all) return;
  for (let i = 0; i < 10; i++) {
    const end = await page.evaluate(() => /已经到底了|That's everything/.test(document.body.innerText));
    if (end) break;
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);
  }
  for (const toggle of await page.locator("article button[aria-expanded=false]").all()) await toggle.click();
  await page.waitForFunction(() => !document.querySelector("article .skeleton"), undefined, { timeout: 10_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
}

const ADDRESSES = [
  { address: "/", country: true, all: true },
  { address: "/en", country: true, all: true },
  { address: "/?category=capital_ma", country: false, all: false },
  { address: "/en?category=capital_ma", country: false, all: false },
  { address: "/?category=safety_environment", country: false, all: false },
  { address: "/?jurisdiction=AR", country: false, all: false },
];

async function compare(context: BrowserContext, addresses: typeof ADDRESSES, label: string, heads: boolean) {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const { address, country, all } of addresses) {
    await open(page, `${webs.old.origin}${address}`, { country, all });
    const old = await readPage(page);
    await open(page, `${webs.new.origin}${address}`, { country, all });
    const rewritten = await readPage(page);
    assert.deepEqual(rewritten, old, `${address} ${label}`);
    if (heads) assert.deepEqual(await headOf(`${webs.new.origin}${address}`), await headOf(`${webs.old.origin}${address}`), `${address} head`);
  }
  assert.deepEqual(errors, []);
  await page.close();
}

test("the home page reads the same in the rewrite as on the old page, in both languages, wide and on a phone", { timeout: 300_000 }, async (t) => {
  for (const width of [1600, 390]) {
    const context = await newContext(width);
    t.after(() => context.close());
    await compare(context, ADDRESSES, `at ${width}px`, width === 1600);
  }
});

test("before the first pick, and when the picks cannot be read, both pages say the same", { timeout: 120_000 }, async (t) => {
  const context = await newContext(1600);
  t.after(async () => {
    state.scenario = "picks";
    await context.close();
  });
  for (const scenario of ["waiting", "unavailable"] as const) {
    state.scenario = scenario;
    await compare(
      context,
      [
        { address: "/", country: true, all: false },
        { address: "/en", country: true, all: false },
      ],
      scenario,
      false,
    );
  }
  state.scenario = "unavailable";
  const unavailable = await fetch(`${webs.new.origin}/`);
  await unavailable.arrayBuffer();
  assert.equal(unavailable.headers.get("cache-control"), "private, no-store", "a page that could not read its picks is not shared");
});

test("the rewrite reads v3, never the site's timeline, pool, map or group lists", async () => {
  const context = await newContext(1600);
  const page = await context.newPage();
  reads.length = 0;
  await open(page, `${webs.new.origin}/`, { country: true, all: true });
  for (const path of ["/api/v3/timeline", "/api/v3/news-map", "/api/v3/feed", "/api/v3/facts/fx-home-fact-a/reports", "/api/site/hot"])
    assert.ok(reads.includes(path), `${path}: ${reads.join(",")}`);
  for (const path of ["/api/site/timeline", "/api/site/pool", "/api/site/news-map", "/api/site/stats", "/api/site/groups/fx-home-fact-a/reports"])
    assert.ok(!reads.includes(path), `${path}: ${reads.join(",")}`);
  // A quoted post's text: the server reads it for the first page, the browser for a page it loads.
  assert.ok(reads.includes("/api/site/items/fx-home-10") && reads.includes("/api/site/items/fx-home-25"), reads.join(","));
  assert.match(await page.locator("article[data-item-id=fx-home-25]").innerText(), /产量将上升。/);
  await context.close();
});

test("news arriving while the page is open waits behind “↑ 有新资讯” further down, as on the old page", async () => {
  const context = await newContext(1600);
  const page = await context.newPage();
  try {
    for (const web of [webs.old, webs.new]) {
      state.version = "1";
      await open(page, `${web.origin}/`, { country: true, all: false });
      await page.evaluate(() => window.scrollTo(0, 1500));
      state.version = "2";
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.getByRole("button", { name: "↑ 有新资讯" }).waitFor({ timeout: 5000 });
      await page.getByRole("button", { name: "↑ 有新资讯" }).click();
      await page.waitForFunction(() => window.scrollY < 240);
      await page.getByRole("button", { name: "↑ 有新资讯" }).waitFor({ state: "detached", timeout: 5000 });
    }
  } finally {
    state.version = "1";
    await context.close();
  }
});

test("five sections, the bookmark and the menu; the news is named once and switched inside, in both builds (TASK-0946)", { timeout: 120_000 }, async () => {
  /** The navigation as a reader finds it: what is shown, where it leads and what is lit. */
  const shell = (page: Page) =>
    page.evaluate(() => {
      const shown = (el: Element) => el.checkVisibility() && (el as HTMLElement).getClientRects().length > 0;
      const links = (root: Element | null) =>
        [...(root?.querySelectorAll("a[href]") ?? [])]
          .filter(shown)
          .map((a) => `${(a.textContent ?? "").trim()} ${a.getAttribute("href")}${a.getAttribute("aria-current") === "page" ? " *" : ""}`);
      const saved = document.querySelector("header [data-saved-link]");
      return {
        header: links(document.querySelector("header [data-site-nav]")),
        saved: saved && shown(saved) ? `${saved.getAttribute("aria-label")} ${saved.getAttribute("href")}` : null,
        scope: links([...document.querySelectorAll("[data-news-scope]")].find(shown) ?? null),
        phoneBar: links(document.querySelector("[data-feed-scope]")).filter((line) => /\/(all|hot)?( \*)?$/.test(line) && !/^ /.test(line)),
        tabs: [...document.querySelectorAll("body > div nav")]
          .filter((nav) => shown(nav) && getComputedStyle(nav).position === "fixed")
          .flatMap((nav) => links(nav)),
        footer: links(document.querySelector("footer [data-footer-language]")?.parentElement ?? null).at(-1) ?? null,
        toggles: [...document.querySelectorAll("[data-theme-toggle]")].filter(shown).length,
      };
    });
  for (const [name, web] of Object.entries(webs)) {
    const wide = await newContext(1440);
    const page = await wide.newPage();
    try {
      await open(page, `${web.origin}/`, { country: false, all: false });
      const zh = await shell(page);
      assert.deepEqual(zh.header, ["资讯 / *", "法律法规 /policies", "日报 /daily", "金属价格 /metals", "分类 /topics"], name);
      assert.equal(zh.saved, "收藏 /starred", name);
      assert.deepEqual(zh.scope, ["精选 / *", "全部 /all", "热点榜 /hot"], name);
      assert.equal(zh.footer, "English /en", name);
      assert.equal(zh.toggles, 0, `${name}: appearance is a row of the menu`);
      // The menu: the remaining pages, then the language and the appearance.
      const menu = page.locator("header details[data-more-menu]");
      assert.equal(await menu.locator("summary").getAttribute("aria-label"), "更多", name);
      await menu.locator("summary").click();
      assert.deepEqual(
        await menu.locator("a").evaluateAll((all) => all.map((a) => `${(a.textContent ?? "").trim()} ${a.getAttribute("href")}`)),
        ["Agent 接入 /agent", "关于 /about", "更新日志 /changelog", "反馈 /feedback?from=%2F", "English /en"],
        name,
      );
      assert.deepEqual(await menu.locator("div > div > span:first-child").allInnerTexts(), ["语言", "外观"], name);
      const toggle = menu.locator("[data-theme-toggle]");
      const label = await toggle.getAttribute("aria-label");
      await toggle.click();
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, label === "切换到深色" ? "dark" : "light");
      await page.keyboard.press("Escape");
      assert.equal(await menu.getAttribute("open"), null, `${name}: Escape closes the menu`);
      // 全部 keeps 资讯 lit and moves the switch; English names everything in English and stays under /en.
      await open(page, `${web.origin}/all`, { country: false, all: false });
      const all = await shell(page);
      assert.equal(all.header[0], "资讯 / *", name);
      assert.deepEqual(all.scope, ["精选 /", "全部 /all *", "热点榜 /hot"], name);
      await open(page, `${web.origin}/en`, { country: false, all: false });
      const en = await shell(page);
      assert.deepEqual(
        en.header,
        ["News /en *", "Laws & regulations /en/policies", "Daily brief /en/daily", "Metal prices /en/metals", "Topics /en/topics"],
        name,
      );
      assert.equal(en.saved, "Saved /en/starred", name);
      assert.deepEqual(en.scope, ["Picks /en *", "All /en/all", "Trending /en/hot"], name);
      assert.equal(en.footer, "中文 /", name);
      assert.ok(
        (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1,
        `${name}: no sideways scroll at 1440`,
      );
    } finally {
      await wide.close();
    }
    const phone = await newContext(390);
    const small = await phone.newPage();
    try {
      await open(small, `${web.origin}/`, { country: false, all: false });
      const zh = await shell(small);
      assert.deepEqual(zh.tabs, ["资讯 / *", "法律法规 /policies", "日报 /daily", "金属价格 /metals", "我的 /more"], name);
      // On phones the list carries the switch in a row under its top bar; the strip above the page is for desktops.
      assert.deepEqual(zh.scope, [], name);
      assert.deepEqual(zh.phoneBar, ["精选 / *", "全部 /all", "热点榜 /hot"], name);
      assert.equal(zh.toggles, 1, name);
      // Every control of the top bar and of the switch can be pressed: none covers another (at 390 and at 344).
      for (const width of [390, 344]) {
        await small.setViewportSize({ width, height: 844 });
        const covered = await small.evaluate(() => {
          const boxes = [...document.querySelectorAll("[data-phone-bar] a, [data-phone-bar] button, [data-feed-scope] a")].map((el) =>
            el.getBoundingClientRect(),
          );
          const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
          return boxes.some((a, i) => a.right > innerWidth + 1 || boxes.some((b, j) => i < j && !apart(a, b)));
        });
        assert.equal(covered, false, `${name}: the phone bar and the switch at ${width}px`);
      }
      assert.ok(
        (await small.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1,
        `${name}: no sideways scroll at 390`,
      );
    } finally {
      await phone.close();
    }
  }
});

test("old links move: a search goes to 全部动态, the channel switch is dropped, a retired category goes to its successor", async () => {
  const search = await fetch(`${webs.new.origin}/en?q=lithium`, { redirect: "manual" });
  assert.equal(search.status, 302);
  assert.equal(search.headers.get("location"), "/en/all?q=lithium");
  const channel = await fetch(`${webs.new.origin}/?channel=news&tag=%E9%94%82`, { redirect: "manual" });
  assert.equal(channel.status, 301);
  assert.equal(channel.headers.get("location"), "/?tag=%E9%94%82");
  const retired = await fetch(`${webs.new.origin}/?category=safety_incident`, { redirect: "manual" });
  assert.equal(retired.status, 301);
  assert.equal(retired.headers.get("location"), "/?category=safety_environment");
});
