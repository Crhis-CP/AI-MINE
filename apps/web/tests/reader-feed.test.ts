// 全部动态 (TASK-0906), and a topic's page, which is the same list under a head of its own, in a browser: the production build reads recorded answers (fixtures/reader-feed, made by
// tests/reader-feed-fixtures.test.ts from the real reads) and one Chromium page opens each list, in both languages, on a
// wide screen and a phone. Every report of the answer is told with its title, guide, source and labels, and leads to its
// page; the lists a card opens arrive; the page names itself in search; and the list is read from v3, never the site pool.
// Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { V3Feed } from "@amp/contracts/http/v3";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { headOf } from "./head.ts";
import { startWeb, type Web } from "./web-server.ts";

const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/reader-feed/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
const lists = Object.fromEntries(Object.entries(read("lists") as Record<string, { v3: unknown }>).map(([name, value]) => [name, V3Feed.parse(value.v3)]));
const groups = read("groups");
const side = read("side");

/** The list conditions of each fixture, as the page asks for them (v3 says `featured` for the address's `selected`). */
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
const both = structuredClone(lists.first!);
for (const { fact_group: fact } of both.cards) if (fact) fact.development_count = 2;
byConditions.set(keyOf(new URLSearchParams({ tag: "两个" })), both);

const TOPIC = {
  slug: "copper",
  name: "铜",
  group: "field",
  definition: "铜的合成说明",
  total: 1022,
  recent: 22,
  indexable: true,
  latestAt: null,
  basis: "all",
  related: [{ slug: "chile", name: "智利" }],
};

const reads: string[] = [];
/** The topic each list was asked for. */
const topics: Array<string | null> = [];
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
  if (url.pathname === "/api/site/topics/copper") return send({ topic: TOPIC, items: [], page: 1, pageCount: 1 });
  if (url.pathname === "/api/v3/feed") {
    topics.push(url.searchParams.get("topic"));
    const found = byConditions.get(keyOf(url.searchParams));
    if (found) return send(found);
  }
  const fixed = groups[url.pathname] ?? side[url.pathname];
  if (fixed) return send(fixed);
  res.statusCode = 404;
  send({ code: "not_found", message: "not found", request_id: "fixture" });
});

let web: Web;
let browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "reader-feed-test" });
  browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update"],
  });
});
after(async () => {
  await browser?.close();
  await web?.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

/** What a reader sees of one report, in one line, and where its title leads. */
async function readCards(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("article[data-item-id]")].map((card) => ({
      id: card.dataset.itemId!,
      text: card.innerText.replace(/\s+/g, " ").trim(),
      href: card.querySelector("h3 a")?.getAttribute("href") ?? null,
    })),
  );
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

test("every list tells each of its reports, in both languages, wide and on a phone", { timeout: 300_000 }, async (t) => {
  for (const width of [1600, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    t.after(() => context.close());
    await isolateBrowser(context, [web.origin]);
    await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    for (const [name, conditions] of Object.entries(CONDITIONS))
      for (const english of [false, true]) {
        const address = `${english ? "/en" : ""}/all${Object.keys(conditions).length ? `?${new URLSearchParams(conditions)}` : ""}`;
        const at = `${address} at ${width}px`;
        await open(page, `${web.origin}${address}`, name === "first");
        const shown = await readCards(page);
        const { cards } = lists[name]!;
        assert.deepEqual(
          shown.map((card) => card.id),
          cards.map((card) => card.item.id),
          at,
        );
        for (const [i, { item }] of cards.entries()) {
          const card = shown[i]!;
          const title = (english && item.english?.title) || item.title;
          const guide = (english && item.english?.summary) || item.guide;
          // The labels a phone has no room for are on the wide screen.
          const wide = [
            ...(item.score === null ? [] : [`${english ? "AI score" : "AI 评分"} ${item.score.toFixed(1)}`]),
            ...(english ? [] : [item.category!.label]),
            ...item.tags.map((tag) => `#${tag}`),
          ];
          const other = name === "first" && item.id === "fx-feed-03" ? [english ? "1 more source" : "另有 1 家信源报道", "fx-feed-01"] : [];
          for (const part of [item.publisher_name, item.score?.toFixed(1) ?? "", title, guide ?? "", ...other, ...(width > 1000 ? wide : [])])
            assert.ok(card.text.includes(part), `${at}: ${item.id} says ${part}: ${card.text}`);
          assert.equal(card.href, `${english ? "/en" : ""}/items/${item.id}`, at);
        }
        if (!cards.length) assert.match(await page.locator("section[aria-busy]").innerText(), english ? /Nothing|No / : /没有/, at);
      }
    assert.deepEqual(errors, []);
  }
});

test("each list names itself to search engines, in both languages; a search is kept out", async () => {
  const [zh, en] = ["全部矿业动态 · AI-MINE", "All mining news · AI-MINE"];
  const about = "AI矿策 收录的全部矿业动态，可按国家、地区、类别与标签筛选，支持中英文搜索。";
  for (const query of ["", "?page=2", "?category=capital_ma", "?tag=%E9%94%82"]) {
    const links = { "zh-CN": `/all${query}`, en: `/en/all${query}`, "x-default": `/all${query}` };
    const chinese = await headOf(web, `/all${query}`);
    assert.deepEqual([chinese.title, chinese.description, chinese.canonical, chinese.alternates], [zh, about, `/all${query}`, links]);
    const english = await headOf(web, `/en/all${query}`);
    assert.deepEqual([english.title, english.canonical, english.alternates], [en, `/en/all${query}`, links]);
    assert.match(english.description!, /^Every mining story on AI-MINE/);
  }
  assert.equal((await headOf(web, "/all?selected=true")).canonical, "/all");
  const search = await headOf(web, "/all?q=%E9%93%9C%E7%9F%BF");
  assert.deepEqual([search.title, search.robots, search.alternates], ["搜索：铜矿 · AI-MINE", "noindex, follow", {}]);
});

test("the page reads the list from v3 and the post's quote from the site, never the site pool", async () => {
  const page = await browser.newPage();
  reads.length = 0;
  await open(page, `${web.origin}/all?page=2`, false);
  assert.ok(reads.includes("/api/v3/feed"), reads.join(","));
  assert.ok(!reads.includes("/api/site/pool"), reads.join(","));
  assert.ok(reads.includes("/api/site/items/fx-feed-23"), reads.join(","));
  assert.match(await page.locator("article[data-item-id=fx-feed-23]").innerText(), /产量将上升。/);
  // The board's heat is the site's: the list reads it beside v3.
  reads.length = 0;
  await open(page, `${web.origin}/all`, false);
  assert.ok(reads.includes("/api/site/hot"), reads.join(","));
  assert.match(await page.locator("#hot-topics").innerText(), /热点榜/);
  await page.close();
});

test("old links move (the channel switch is dropped, a retired category goes to its successor); bad dates answer 400", async () => {
  const channel = await fetch(`${web.origin}/all?channel=news&tag=%E9%94%82`, { redirect: "manual" });
  assert.equal(channel.status, 301);
  assert.equal(channel.headers.get("location"), "/all?tag=%E9%94%82");
  const retired = await fetch(`${web.origin}/en/all?category=safety_incident`, { redirect: "manual" });
  assert.equal(retired.status, 301);
  assert.equal(retired.headers.get("location"), "/en/all?category=safety_environment");
  // A single day overrides a range: the list is read for the day alone.
  const day = await fetch(`${web.origin}/all?on=2026-12-05&from=2026-12-01`);
  assert.equal(day.status, 200);
  await day.arrayBuffer();
  const dates = await fetch(`${web.origin}/all?from=2026-12-05&to=2026-12-01`);
  assert.equal(dates.status, 400);
  assert.match(await dates.text(), /开始日期不能晚于结束日期/);
});

test("back from an article finds the list where the reader left it", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${web.origin}/all`, false);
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
  await open(page, `${web.origin}/all?tag=${encodeURIComponent("两个")}`, false);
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
  await open(page, `${web.origin}/all?mineral=%E9%93%9C`, false);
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
  await open(page, `${web.origin}/all?q=%E9%93%9C%E7%9F%BF`, false);
  assert.equal(await content.getByRole("heading", { level: 1 }).innerText(), "搜索“铜矿”");
  assert.deepEqual(await content.getByRole("navigation", { name: "搜索排序" }).getByRole("link").allInnerTexts(), ["最新", "最相关"]);
  assert.match(await content.innerText(), /找到 22 条/);
  await open(page, `${web.origin}/all?category=capital_ma`, false);
  assert.match(await content.innerText(), /找到 6 条/);
  await open(page, `${web.origin}/all?category=safety_environment`, false);
  assert.match(await content.innerText(), /没有符合这些条件的动态/);
  assert.deepEqual(await content.getByRole("link", { name: "清除筛选" }).evaluateAll((links) => links.map((a) => a.getAttribute("href"))), ["/all", "/all"]);
  await page.close();
});

test("a search that no title or summary answers shows what the texts say, and says so", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${web.origin}/all?q=%E5%B0%BE%E7%9F%BF`, false);
  const content = page.locator("section[aria-busy]");
  assert.match(await content.innerText(), /标题和摘要里没有，下面是正文里提到的/);
  assert.equal(await content.locator("article").count(), 20);
  assert.equal(await content.getByRole("navigation", { name: "搜索排序" }).count(), 0);
  // The next page goes on in the same reading.
  assert.match((await content.getByRole("link", { name: "下一页" }).getAttribute("href"))!, /tab=relevance/);
  await page.close();
});

test("a topic's page is the list of its news alone, with what it is over it and the way to what goes with it", async () => {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const content = page.locator("section[aria-busy]");
  topics.length = 0;
  await open(page, `${web.origin}/topics/copper`, false);
  assert.deepEqual([...new Set(topics)], ["copper"]);
  assert.equal(await content.getByRole("heading", { level: 1 }).innerText(), "铜");
  assert.match(await content.innerText(), /铜的合成说明\s+1,022 条动态 · 近 30 天 22 条/);
  assert.deepEqual(
    (await readCards(page)).map(({ id }) => id),
    lists.first!.cards.map(({ item }) => item.id),
  );
  const hrefs = (name: string) => content.getByRole("link", { name, exact: true }).evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  assert.deepEqual(await hrefs("智利"), ["/topics/chile"]);
  assert.deepEqual(await hrefs("法律法规"), ["/policies/all?q=%E9%93%9C"]);
  // A choice is lit at once, wherever it is made, and stays inside the topic.
  await content.getByRole("link", { name: "精选", exact: true }).click();
  await expect(content.getByText("找到 2 条")).toBeVisible();
  await expect(page).toHaveURL(`${web.origin}/topics/copper?selected=true`);
  assert.deepEqual([...new Set(topics)], ["copper"]);
  // Nothing found here may be found among all the news.
  await open(page, `${web.origin}/en/topics/copper?category=safety_environment`, false);
  assert.equal(await content.getByRole("heading", { level: 1 }).innerText(), "Copper");
  assert.deepEqual(await hrefs("Clear filters"), ["/en/topics/copper", "/en/topics/copper"]);
  await page.close();
  const dates = await fetch(`${web.origin}/topics/copper?from=2026-12-05&to=2026-12-01`);
  assert.equal(dates.status, 400);
  assert.match(await dates.text(), /铜的合成说明[\s\S]*开始日期不能晚于结束日期/);
});

test("a topic's later page has an address of its own: turning and searching go on from it like from the first", async () => {
  const first = await fetch(`${web.origin}/en/topics/copper/page/1`, { redirect: "manual" });
  assert.deepEqual([first.status, first.headers.get("location")], [308, "/en/topics/copper"]);
  for (const path of ["/topics/copper/page/0", "/topics/copper/page/x", "/topics/none"]) assert.equal((await fetch(`${web.origin}${path}`)).status, 404, path);
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await open(page, `${web.origin}/topics/copper/page/2`, false);
  assert.deepEqual(
    (await readCards(page)).map(({ id }) => id),
    lists.second!.cards.map(({ item }) => item.id),
  );
  const pages = page.getByRole("navigation", { name: "分页" });
  await expect(pages.locator("[aria-current=page]")).toHaveText("2");
  await pages.getByRole("link", { name: "1", exact: true }).click();
  await expect(page).toHaveURL(`${web.origin}/topics/copper`);
  await expect(page.locator("article[data-item-id]")).toHaveCount(20);
  await page.goBack();
  await expect(pages.locator("[aria-current=page]")).toHaveText("2");
  // The field answers while the reader types, and keeps the keyboard.
  const field = page.getByRole("searchbox", { name: "在铜里搜索" });
  await field.click();
  await field.pressSequentially("铜矿");
  await expect(page.getByText("找到 22 条").first()).toBeVisible();
  await expect(page).toHaveURL(`${web.origin}/topics/copper?q=${encodeURIComponent("铜矿")}`);
  await expect(field).toBeFocused();
  await page.close();
});
