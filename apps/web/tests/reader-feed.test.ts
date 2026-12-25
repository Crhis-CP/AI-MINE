// The rewritten 全部动态 (TASK-0906) beside the old one: both production builds read the same answers
// (fixtures/reader-feed, made by tests/reader-feed-fixtures.test.ts from the real reads) and one Chromium page opens
// each list in both, in both languages, on a wide screen and a phone. The same cards must stand under the same days and say
// and link to the same, with the lists a card opens; the same choices, board and pages must be there; the search tags must
// be the same; and the new page must read the list from v3, never the site pool.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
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
// Words that stand in no title and no summary, only in the texts.
byConditions.set(keyOf(new URLSearchParams({ q: "尾矿" })), lists.empty!);
byConditions.set(keyOf(new URLSearchParams({ q: "尾矿", tab: "relevance" })), lists.relevance!);

// A card that opens two lists: the reports of its fact, and what else happened in the event.
const both = structuredClone(lists.first!) as { site: unknown; v3: { cards: Array<{ fact_group?: { development_count: number } | null }> } };
for (const { fact_group: fact } of both.v3.cards) if (fact) fact.development_count = 2;
byConditions.set(keyOf(new URLSearchParams({ tag: "两个" })), both);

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
 * What a reader sees of the list, part by part. The rewrite has its own words and shapes around these parts (the filters
 * since TASK-1043, the laws a search finds since TASK-1071, the head of a day, the sort): the last test names them.
 */
async function readPage(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector("section[aria-busy]") as HTMLElement;
    const linesOf = (el: HTMLElement | null) =>
      (el?.innerText ?? "")
        .split("\n")
        // One other source is “1 more source” now.
        .map((line) =>
          line
            .replace(/\s+/g, " ")
            .trim()
            .replace(/^1 more sources$/, "1 more source"),
        )
        .filter(Boolean);
    const hrefs = (from: Element | null | undefined, which = "a[href]") => [...(from?.querySelectorAll(which) ?? [])].map((a) => a.getAttribute("href"));
    const board = document.querySelector("#hot-topics")?.closest("section") as HTMLElement | null;
    return {
      days: [...content.querySelectorAll<HTMLElement>("section[aria-label^='20']")].map((day) => ({
        day: day.ariaLabel,
        // On a wide screen the old page says “星期日 · 7 条” where the new one says “周日 7 条”; and one is an “item” now.
        head: [linesOf(day)[0], day.innerText.match(/(\d+) (?:条|items?)/)?.[1]],
        cards: [...day.querySelectorAll<HTMLElement>("article")].map((card) => ({ id: card.dataset.itemId, lines: linesOf(card), links: hrefs(card) })),
      })),
      board: { lines: linesOf(board), links: hrefs(board) },
      categories: [...new Set(hrefs(content, "a[href*='category=']"))],
      countries: [...content.querySelectorAll<HTMLOptionElement>("[data-country-select] option")]
        .filter((option) => /^[A-Z]{2}$/.test(option.value))
        .map((option) => `${option.value} ${option.text}`),
      pages: hrefs(content, "nav:is([aria-label='分页'], [aria-label='Pagination']) a[href]"),
    };
  });
}
type Read = Awaited<ReturnType<typeof readPage>>;
/** A card with its lists open: another report has its title over its source, and is marked once read instead of until then. */
const opened = ({ days }: Read) =>
  days.flatMap(({ cards }) => cards.map((card) => ({ ...card, lines: card.lines.filter((line) => line !== "未读" && line !== "Unread").sort() })));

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

async function open(page: Page, url: string) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(
    () => document.querySelector("section[aria-busy=false]") && document.querySelector("[data-country-select] option[value=CL]"),
    undefined,
    {
      timeout: 10_000,
    },
  );
}

/** Opens every list a card can open, and waits for them to arrive. */
async function openLists(page: Page) {
  for (const toggle of await page.locator("article button[aria-expanded=false]").all()) await toggle.click();
  await page.waitForFunction(() => !document.querySelector("article .skeleton"), undefined, { timeout: 10_000 });
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const query = (conditions: Record<string, string>) => {
  const sp = new URLSearchParams(conditions).toString();
  return sp ? `?${sp}` : "";
};
const ADDRESSES = Object.entries(CONDITIONS).flatMap(([name, conditions]) =>
  ["/all", "/en/all"].map((path) => ({ name, address: `${path}${query(conditions)}` })),
);

test("every list has the same cards, days, choices and pages in the rewrite as on the old page, in both languages, wide and on a phone", {
  timeout: 300_000,
}, async (t) => {
  for (const width of [1600, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    t.after(() => context.close());
    await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
    await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const { name, address } of ADDRESSES) {
      const reading = async (web: Web) => {
        await open(page, `${web.origin}${address}`);
        const closed = await readPage(page);
        if (name !== "first") return { closed, opened: null };
        await openLists(page);
        return { closed, opened: opened(await readPage(page)) };
      };
      const old = await reading(webs.old);
      const rewritten = await reading(webs.new);
      if (name !== "empty") assert.ok(old.closed.days.length > 0 && old.closed.categories.length > 0 && old.closed.countries.length > 0, address);
      // The board stands over the first page of the list alone.
      if (name === "second") old.closed.board = { lines: [], links: [] };
      assert.deepEqual(rewritten, old, `${address} at ${width}px`);
      if (width === 390) continue;
      const head = await headOf(`${webs.old.origin}${address}`);
      // The old page names an English search in Chinese.
      const named = address.startsWith("/en") ? head.map((tag) => tag.replace(/搜索：(铜矿)/, "Search “$1”")).sort() : head;
      assert.deepEqual(await headOf(`${webs.new.origin}${address}`), named, `${address} head`);
    }
    assert.deepEqual(errors, []);
  }
});

test("the rewrite reads the list from v3 and the post's quote from the site, never the site pool", async () => {
  const page = await browser.newPage();
  reads.length = 0;
  await open(page, `${webs.new.origin}/all?page=2`);
  assert.ok(reads.includes("/api/v3/feed"), reads.join(","));
  assert.ok(!reads.includes("/api/site/pool"), reads.join(","));
  assert.ok(reads.includes("/api/site/items/fx-feed-23"), reads.join(","));
  assert.match(await page.locator("article[data-item-id=fx-feed-23]").innerText(), /产量将上升。/);
  // The board's heat is the site's: the list reads it beside v3.
  reads.length = 0;
  await open(page, `${webs.new.origin}/all`);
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
  await open(page, `${webs.new.origin}/all`);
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

test("what a card's button opens stands right under it, whatever else is open there", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${webs.new.origin}/all?tag=${encodeURIComponent("两个")}`);
  const card = page.locator("article[data-item-id=fx-feed-03]");
  const reports = { button: card.getByRole("button", { name: /家信源报道/ }), row: card.locator("ul > li").first() };
  const developments = { button: card.getByRole("button", { name: /条进展/ }), row: card.locator("ol > li").first() };
  const near = async ({ button, row }: typeof reports) => {
    await button.click();
    await expect.poll(async () => (await row.boundingBox())!.y - (await button.boundingBox())!.y).toBeLessThan(80);
  };
  await near(reports);
  await near(developments);
  await expect(reports.row).toBeVisible();
  await reports.button.click();
  await expect(reports.row).toHaveCount(0);
  await near(reports);
  await expect(developments.row).toBeVisible();
  await page.close();
});

test("a condition in force is seen: folded away, its button says it, and coming back to it opens the panel again", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${webs.new.origin}/all?mineral=%E9%93%9C`);
  const fold = page.locator("form:has([data-country-select]) button[aria-expanded]");
  const minerals = page.getByRole("combobox", { name: "矿种" });
  await expect(minerals).toBeVisible();
  await fold.click();
  await expect(fold).toHaveText("铜");
  const clear = page.getByRole("link", { name: "清除筛选" }).first();
  await clear.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/all$/);
  await expect(page.getByRole("combobox", { name: "国家 / 地区" })).toBeFocused();
  await expect(fold).toHaveText("来源、矿种与日期");
  await expect(minerals).toHaveCount(0);
  await page.goBack();
  await expect(minerals).toBeVisible();
  await page.close();
});

test("around its cards the list says what was asked for, how much was found, and what to do when nothing was", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const content = page.locator("section[aria-busy]");
  await open(page, `${webs.new.origin}/all?q=%E9%93%9C%E7%9F%BF`);
  assert.equal(await content.getByRole("heading", { level: 1 }).innerText(), "搜索“铜矿”");
  assert.deepEqual(await content.getByRole("navigation", { name: "搜索排序" }).getByRole("link").allInnerTexts(), ["最新", "最相关"]);
  assert.match(await content.innerText(), /找到 22 条/);
  await open(page, `${webs.new.origin}/all?category=capital_ma`);
  assert.match(await content.innerText(), /找到 6 条/);
  await open(page, `${webs.new.origin}/all?category=safety_environment`);
  assert.match(await content.innerText(), /没有符合这些条件的动态/);
  assert.deepEqual(await content.getByRole("link", { name: "清除筛选" }).evaluateAll((links) => links.map((a) => a.getAttribute("href"))), ["/all", "/all"]);
  await page.close();
});

test("a search that no title or summary answers shows what the texts say, and says so", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${webs.new.origin}/all?q=%E5%B0%BE%E7%9F%BF`);
  const content = page.locator("section[aria-busy]");
  assert.match(await content.innerText(), /标题和摘要里没有，下面是正文里提到的/);
  assert.equal(await content.locator("article").count(), 20);
  assert.equal(await content.getByRole("navigation", { name: "搜索排序" }).count(), 0);
  // The next page goes on in the same reading.
  assert.match((await content.getByRole("link", { name: "下一页" }).getAttribute("href"))!, /tab=relevance/);
  await page.close();
});
