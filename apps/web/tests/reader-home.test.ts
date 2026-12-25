// The home page (TASK-0907, TASK-1043) in its production build, over the answers of the real public reads
// (fixtures/reader-home, made by tests/reader-home-fixtures.test.ts), in Chromium on a wide screen and a phone and in
// both languages: what leads, the picks as one row per event with a day's highest score first, what opens in place, what
// stands beside the list, and what a reader finds when there is nothing today, nothing here, no pick yet, no answer, half
// an answer or no scripts. It is meant to differ from the old page, so nothing here compares the two but the navigation
// around them and what they tell search engines.
// The rules of the list have reader-home-model.test.ts, the reader's own country home-country-browser.test.ts, and coming
// back, arrivals and withdrawals reader-browser.test.ts. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, test } from "node:test";
import { type Browser, type BrowserContext, type BrowserContextOptions, chromium, expect, type Page } from "@playwright/test";
import type { z } from "zod";
import { V3Feed, V3Milestones, V3NewsMap, V3Stories, V3Timeline } from "@amp/contracts/http/v3";
import { addDays, beijingDate, beijingTime, beijingWeekday } from "@amp/contracts/time";
import { CATEGORY_LABELS } from "@amp/industry/taxonomy";
import { dayLabel, daysBetween } from "../reader/lib/dates.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { startWeb, type Web } from "./web-server.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/reader-home/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
const timelines = fixture("timeline") as Record<"first" | "second" | "category" | "empty", z.infer<typeof V3Timeline>>;
const side = fixture("side");
const waiting = fixture("waiting");
for (const value of Object.values(timelines)) V3Timeline.parse(value);
V3Stories.parse(side["/api/v3/stories"]);
V3Milestones.parse(side["/api/v3/milestones"]);
V3NewsMap.parse(side["/api/v3/news-map?window=7d"]);
V3Feed.parse(waiting["/api/v3/feed"]);

const EXPANSION = "00000000-0000-4000-8000-000000000907",
  BLOCKED = "00000000-0000-4000-8000-000000001043";
const id = (n: number) => `fx-home-${String(n).padStart(2, "0")}`;
const title = (n: number) => `阿根廷锂矿动态 ${id(n)}`;
const cards = [...timelines.first.cards, ...timelines.second.cards];

/**
 * The fixtures were read on 2026-12-07, before that day had a pick; seen from the day before, that day has seven. The
 * synthetic API moves their dates by whole days, so that the chosen day is the one the test runs on.
 */
const QUIET = "2026-12-07",
  BUSY = "2026-12-06";
const NOW = beijingDate(new Date());
const state = { today: QUIET, picks: "some" as "some" | "waiting" | "unknown", newer: 0, failing: new Set<string>() };
const moved = (day: string) => addDays(day, daysBetween(state.today, NOW));
const reads: string[] = [];
afterEach(() => {
  state.today = QUIET;
  state.picks = "some";
  state.newer = 0;
  state.failing.clear();
});

/** The first page after `state.newer` more were picked, each scoring higher than all before it. */
function arrived(page: z.infer<typeof V3Timeline>): z.infer<typeof V3Timeline> {
  const like = page.cards.find((card) => card.item.id === id(6))!;
  const added = Array.from({ length: state.newer }, (_, i) => {
    const at = `${BUSY}T10:0${i}:00.000Z`;
    return { ...like, key: `newer-${i}`, anchor_at: at, item: { ...like.item, id: `newer-${i}`, title: `新入选 ${i}`, score: 97 + i, timeline_at: at } };
  });
  return { ...page, cards: [...added.reverse(), ...page.cards], day_counts: { ...page.day_counts, [BUSY]: page.day_counts[BUSY]! + state.newer } };
}

/** The old pages' own lists, empty: only the navigation around them is looked at here. */
const GENERATED = { generatedAt: `${QUIET}T08:00:00.000Z`, cards: [] };
const NARROWED = { channel: "all", category: null, tag: null, topic: null };
const OLD_LISTS = {
  "/api/site/timeline": { ...GENERATED, dayCounts: {}, nextCursor: null, refreshAt: null, filters: NARROWED, hot: [] },
  "/api/site/pool": {
    ...GENERATED,
    filters: { ...NARROWED, source: null, mineral: null, on: null, from: null, to: null, selected: false, q: null, tab: "time" },
    items: [],
    reportTotal: 0,
    facets: { sources: [], minerals: [] },
    page: 1,
    pageCount: 1,
    total: 0,
    todayCount: 0,
    freshness: GENERATED.generatedAt,
  },
};

const api = createServer((req, res) => {
  const { pathname: path, searchParams: query } = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  reads.push(path);
  res.setHeader("content-type", "application/json");
  const send = (value: unknown, status = 200) => {
    res.statusCode = status;
    res.end(JSON.stringify(value).replace(/\d{4}-\d{2}-\d{2}/g, moved));
  };
  if (state.failing.has(path)) return send({ code: "internal" }, 500);
  if (path === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (path === "/api/site/content-version") return send({ version: String(1 + state.newer), withdrawalVersion: "1" });
  if (path in OLD_LISTS) return send(OLD_LISTS[path as keyof typeof OLD_LISTS]);
  if (path === "/api/v3/timeline") {
    if (state.picks !== "some") return send({ ...(waiting[path] as z.infer<typeof V3Timeline>), featured_started: state.picks === "unknown" ? null : false });
    const category = query.get("category");
    const asked = query.get("cursor") ? "second" : category === "capital_ma" ? "category" : category ? "empty" : "first";
    return send(asked === "first" ? arrived(timelines.first) : timelines[asked]);
  }
  if (path === "/api/v3/feed") return send(query.get("jurisdiction") ? side[`${path}?jurisdiction=AR`] : waiting[path]);
  if (path === "/api/v3/news-map") return send(side[`${path}?window=${query.get("window")}`]);
  if (side[path]) return send(side[path]);
  send({ code: "not_found", message: "not found", request_id: "fixture" }, 404);
});

let webs: { old: Web; new: Web };
let browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const at = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const [old, rewritten] = await Promise.all((["old", "new"] as const).map((impl) => startWeb(at, { impl, release: "reader-home-test" })));
  webs = { old: old!, new: rewritten! };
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
/** One page on a screen this wide, and what went wrong on it. */
async function onScreen(width: number, options: BrowserContextOptions, use: (page: Page, context: BrowserContext) => Promise<void>) {
  const context = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 1000 }, timezoneId: "Asia/Tokyo", ...options });
  await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await use(page, context);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
const PHONE: BrowserContextOptions = { isMobile: true, hasTouch: true };
const END = "已经到底了";
const open = (page: Page, address: string, web = webs.new) => page.goto(`${web.origin}${address}`, { waitUntil: "load" });

/** One of the cards beside the list. */
const card = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** The older days load as the reader nears the end of the list. */
async function toTheEnd(page: Page, end = END) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.getByText(end)).toBeVisible();
}

/** What is under the shell, as it is read: headings of every rank, with the rows of each day under its name. */
const outline = (page: Page) =>
  page.evaluate(() => {
    const said = (el: Element | null | undefined) => ((el as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim();
    const shown = (el: Element) => el.checkVisibility() && !el.closest(".sr-only");
    const days = [...document.querySelectorAll("section:has(> h2 > button[aria-expanded])")].filter(shown).map((day) => ({
      day: said(day.querySelector("h2")),
      rows: [...day.querySelectorAll("li[data-card-key]")]
        .filter(shown)
        .map((row) =>
          [
            said(row.querySelector("h3")?.parentElement?.previousElementSibling),
            said(row.querySelector("h3")),
            [...row.querySelectorAll(".ev-facts > li")].filter(shown).map(said).join(" · "),
            said(row.querySelector("h3")?.parentElement?.parentElement?.querySelector(":scope > p")),
          ]
            .filter(Boolean)
            .join(" | "),
        ),
    }));
    return { headings: [...document.querySelectorAll("main h1, main h2")].filter(shown).map(said), days };
  });

/** The row of one report, or of the event it is the best pick of, as the answers have it. */
function rowOf(place: number, n: number, { outlets = "", reports = "", next = "" } = {}) {
  const { item, anchor_at } = cards.find((card) => card.item.id === id(n))!;
  const facts = [
    beijingTime(anchor_at),
    `${item.publisher_name.replace("（RSS）", "")}${outlets}`,
    reports,
    item.category && (CATEGORY_LABELS as Record<string, string>)[item.category.code],
    item.score !== null && `评分 ${item.score.toFixed(1)}`,
  ];
  return [place, title(n), facts.filter(Boolean).join(" · "), next].filter(Boolean).join(" | ");
}
/** Every day of the fixtures as the page draws it once all is loaded, the event that leads taken out. */
const DAYS = () => {
  const head = (day: string, count: number, name?: string) => {
    const label = dayLabel(moved(day), NOW, false);
    return `${name ?? label} ${name ? label : beijingWeekday(moved(day)).replace("星期", "周")} · ${count} 件`;
  };
  return [
    { day: head("2026-12-06", 4, state.today === QUIET ? "昨天" : "今天"), rows: [rowOf(1, 8), rowOf(2, 7), rowOf(3, 6), rowOf(4, 2)] },
    {
      day: head("2026-12-05", 5),
      rows: [
        rowOf(1, 18),
        rowOf(2, 16),
        rowOf(3, 14, { reports: "2 篇", next: `下一步 ${dayLabel(moved("2026-12-31"), NOW, false)}前` }),
        rowOf(4, 10),
        rowOf(5, 15),
      ],
    },
    { day: head("2026-12-04", 8), rows: [26, 24, 23, 22, 21, 19, 20, 25].map((n, i) => rowOf(i + 1, n)) },
  ];
};

test("the event that leads, then the picks by day, one row per event, a day's highest score first; a day without a pick says so", async () => {
  await onScreen(1440, { timezoneId: "America/Argentina/Buenos_Aires" }, async (page) => {
    reads.length = 0;
    await open(page, "/");
    const lead = page.getByRole("region", { name: "阿根廷锂矿扩产" });
    await expect(lead.getByRole("link", { name: "阿根廷锂矿扩产" })).toHaveAttribute("href", `/story/${EXPANSION}`);
    await expect(lead.getByRole("link", { name: "看经过和依据" })).toHaveAttribute("href", `/story/${EXPANSION}`);
    // What it is, how many tell of it and when the newest of them came.
    assert.deepEqual(await Promise.all((await lead.locator(".ev-facts").all()).map((facts) => facts.locator("li").allInnerTexts())), [
      ["昨天最要紧", CATEGORY_LABELS.capital_ma, "AI 评分 69.0"],
      ["2 家在报", "5 篇", `${dayLabel(moved("2026-12-06"), NOW, false)} 17:50 更新`],
    ]);
    await expect(lead).toContainText("现在 开工");
    await expect(lead).toContainText("全球前十锂矿扩产，影响明年供应。");
    // The hearing is thirteen days after the day the page is read on.
    await expect(lead).toContainText("13 天");
    await expect(lead).toContainText("环评听证会");

    // Two pages of the list: the second loads as the reader nears the end, and completes the day it was cut in.
    await toTheEnd(page);
    await expect(page.locator('[data-home-country="AR"]')).toBeVisible();
    await expect(card(page, "按国家看")).toContainText("2 个国家 7 条");
    const { headings, days } = await outline(page);
    assert.deepEqual(days, DAYS());
    const quiet = `今天 ${dayLabel(NOW, NOW, false)}`;
    assert.deepEqual(
      headings.toSorted(),
      ["阿根廷锂矿扩产", quiet, ...days.map(({ day }) => day), "已经走了 4 步", "和阿根廷有关", "接下来", "按国家看", "热点榜"].toSorted(),
    );
    await expect(card(page, quiet)).toContainText("今天还没有新的入选");

    // Everything but the ranking and a quoted post comes from the public v3 reads.
    const wanted = ["/api/v3/timeline", "/api/v3/stories", "/api/v3/milestones", "/api/v3/news-map", "/api/v3/feed", "/api/site/hot"];
    // A quoted post's text: the server reads it for the first page, the browser for the one it loads.
    for (const path of [...wanted, `/api/site/items/${id(10)}`, `/api/site/items/${id(25)}`]) assert.ok(reads.includes(path), `${path}: ${reads.join(",")}`);
    for (const path of ["/api/site/timeline", "/api/site/pool", "/api/site/news-map", "/api/site/stats"]) assert.ok(!reads.includes(path), path);
  });
});

test("a day that has picks opens the list, and what is left of it is counted", async () => {
  state.today = BUSY;
  await onScreen(1440, {}, async (page) => {
    await open(page, "/");
    await toTheEnd(page);
    await expect(page.locator(".ev-facts").first()).toContainText("今天最要紧");
    const { days } = await outline(page);
    const [first, ...older] = DAYS();
    // Yesterday has its own name too.
    const yesterday = `昨天 ${dayLabel(moved("2026-12-05"), NOW, false)} · 5 件`;
    assert.deepEqual(days, [{ day: "今天还有 4 件", rows: first!.rows }, { day: yesterday, rows: older[0]!.rows }, older[1]]);
    await expect(page.getByText("今天还没有新的入选")).toHaveCount(0);
  });
});

test("a row leads to its own report and opens where it stands: the guide, why it was picked, the event it belongs to, a quoted post; keeping it stays in this browser", async () => {
  await onScreen(1440, {}, async (page) => {
    await open(page, "/");
    const row = (n: number) => page.locator(`li[data-item-id=${id(n)}]`);
    await expect(row(14).getByText("一座锂矿公布新进展。")).toHaveCount(0);
    await page.getByRole("button", { name: `摘要：${title(14)}` }).click();
    await expect(row(14)).toContainText("一座锂矿公布新进展。");
    await expect(row(14)).toContainText("推荐理由：铜精矿外运的主要通道，停多久影响到港。");
    // The title is a report's, and so is where it leads, with an event or without one.
    for (const n of [14, 16]) await expect(row(n).getByRole("heading").getByRole("link")).toHaveAttribute("href", `/items/${id(n)}`);
    await expect(row(14).getByRole("link", { name: "读这一篇" })).toHaveAttribute("href", `/items/${id(14)}`);
    // The event has a name of its own. The report is its first step, and there has been one since.
    const event = row(14).locator("section").filter({ hasText: "属于这件事" });
    await expect(event).toContainText("属于这件事 · 第 1 步，共 2 步");
    await expect(event).toContainText("智利矿区运输受阻");
    await expect(event.getByRole("definition")).toHaveText(["开始谈判"]);
    await expect(event.getByRole("link", { name: "看经过和依据" })).toHaveAttribute("href", `/story/${BLOCKED}`);
    await expect(row(14)).toContainText("同一件事里还入选了");
    await expect(row(14).getByRole("link", { name: title(13) })).toHaveAttribute("href", `/items/${id(13)}`);

    await row(14).getByRole("button", { name: "追踪这件事" }).click();
    await expect(row(14).getByRole("button", { name: "已在追踪" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: `摘要：${title(16)}` }).click();
    await row(16).getByRole("button", { name: "收藏" }).click();
    await expect(row(16).getByRole("button", { name: "已收藏" })).toHaveAttribute("aria-pressed", "true");
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("amp-starred-items") ?? "[]") as Array<{ id: string; type?: string }>);
    assert.deepEqual(kept.map(({ id, type }) => [id, type ?? "item"]).toSorted(), [
      [BLOCKED, "story"],
      [id(16), "item"],
    ]);

    // A post keeps its author, its picture and what it quotes, whether the server read the quote or the browser did.
    await toTheEnd(page);
    for (const n of [10, 25]) {
      await page.getByRole("button", { name: `摘要：${title(n)}` }).click();
      await expect(row(n)).toContainText("@codelco");
      await expect(row(n)).toContainText("产量将上升。");
      await expect(row(n).locator("img[src='/media/fx-a.jpg']")).toHaveCount(1);
    }
    // Pressed again it closes.
    await page.getByRole("button", { name: `摘要：${title(14)}` }).click();
    await expect(row(14).getByText("推荐理由：")).toHaveCount(0);
  });
});

test("coming back finds the list as it was left: what was read is marked, what was open is open, and a row keeps its number", async () => {
  await onScreen(1440, {}, async (page) => {
    await open(page, "/");
    await page.getByRole("button", { name: `摘要：${title(14)}` }).click();
    const row = page.locator(`li[data-item-id=${id(8)}]`);
    // Until the report is there the row is as it was: what has been read is marked when the reader is back.
    const article = Promise.withResolvers<void>();
    await page.route("**/items/**", async (route) => {
      await article.promise;
      await route.fallback();
    });
    await page.getByRole("link", { name: title(8), exact: true }).click({ noWaitAfter: true });
    await expect(row.locator("[data-going]")).toHaveCount(1);
    await expect(row.locator(".ev-facts")).not.toContainText("已读");
    article.resolve();
    await page.waitForURL(`**/items/${id(8)}`);
    await page.goBack();
    await expect(row.locator(".ev-facts")).toContainText("已读");
    await expect(page.getByRole("button", { name: `摘要：${title(14)}` })).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("switch", { name: "只看未读" }).click();
    await expect(row).toHaveCount(0);
    await expect(page.locator(".swap-old")).toHaveCount(0); // the day's figure has turned into the new one
    const first = (await outline(page)).days[0]!;
    assert.deepEqual([first.day, first.rows], [`昨天 ${dayLabel(moved(BUSY), NOW, false)} · 3 件`, [rowOf(2, 7), rowOf(3, 6), rowOf(4, 2)]]);
  });
});

test("what leads the page stays while it is there to be read; what scores higher stands in its day, or leads once the reader asks for what is new", async () => {
  await onScreen(390, PHONE, async (page) => {
    const checked = page.waitForResponse((response) => response.url().endsWith("/api/site/content-version"));
    await open(page, "/");
    await checked;
    const lead = page.locator("h1");
    const look = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const led = await lead.innerText();
    state.newer = 1;
    await look();
    await expect(page.locator("li[data-item-id=newer-0]")).toHaveCount(1);
    assert.equal(await lead.innerText(), led);
    await page.evaluate(() => window.scrollTo(0, 900));
    state.newer = 2;
    await look();
    // What is there makes room from where it then stands: the page has gone up while the news was read.
    await page.route("**/*.data*", async (route) => {
      await page.waitForFunction(() => window.scrollY === 0);
      await page.evaluate(() => {
        const top = (el: Element) => el.getBoundingClientRect().top;
        const were = new Map([...document.querySelectorAll<HTMLElement>("[data-glide]")].map((el) => [el.dataset.glide, top(el)]));
        const { animate } = Element.prototype;
        Element.prototype.animate = function (this: HTMLElement, ...[frames, options]: Parameters<typeof animate>) {
          const from = (frames as Keyframe[])[0]?.transform?.toString().match(/^translate\(\S+ (\S+)px\)$/)?.[1];
          const was = were.get(this.dataset?.glide);
          if ((options as KeyframeAnimationOptions).id === "glide" && from && was !== undefined)
            document.body.dataset.off = `${document.body.dataset.off ?? ""} ${Math.abs(Math.round(top(this) + Number(from) - was))}`;
          return animate.call(this, frames, options);
        };
      });
      await route.continue();
    });
    await page.getByRole("button", { name: "有新资讯" }).click();
    await expect(lead).toHaveText("新入选 1");
    await expect(page.locator("li[data-item-id=newer-0]")).toHaveCount(1);
    await expect(page.locator("body")).toHaveAttribute("data-off", /^( [01])+$/);
  });
});

test("a list narrowed to a place names it in the first answer, without the site's list of places", async () => {
  reads.length = 0;
  for (const [path, name] of [
    ["/?jurisdiction=AR", "精选：阿根廷"],
    ["/en?jurisdiction=AR", "Picks: Argentina"],
    ["/all?jurisdiction=EU", "欧盟"],
    ["/en/all?jurisdiction=EU", "European Union"],
  ] as const) {
    const answer = await fetch(`${webs.new.origin}${path}`);
    assert.equal(answer.status, 200, path);
    assert.ok((await answer.text()).includes(name), path);
  }
  // That list counts every report of every place; the page the reader waits for must not.
  assert.ok(reads.includes("/api/v3/feed") && !reads.includes("/api/site/jurisdictions"), reads.join(","));
});

test("a list narrowed to something shows what it has, or says that it has nothing, and how to go on", async () => {
  await onScreen(1440, { timezoneId: "America/Argentina/Buenos_Aires" }, async (page) => {
    await open(page, "/");
    await page.getByRole("combobox", { name: "分类" }).selectOption("capital_ma");
    await page.waitForURL("**/?category=capital_ma");
    await expect(page.getByText(END)).toBeVisible();
    const narrowed = await outline(page);
    // Nothing leads a narrowed list: the event that led the page is a row of it, and so is each other pick of the class.
    assert.deepEqual(
      narrowed.days.map(({ rows }) => rows.map((row) => row.split(" | ")[1])),
      [[title(9)], [title(13)], [title(21), title(25)]],
    );
    assert.equal(await page.locator("h1").innerText(), `精选：${CATEGORY_LABELS.capital_ma}`);
    // What does not concern it is gone: the days ahead and the reader's own country.
    const beside = narrowed.headings.filter((heading) => !narrowed.days.some(({ day }) => day === heading));
    assert.deepEqual(beside, ["按国家看", "热点榜"]);
    await page.getByRole("link", { name: "清除筛选" }).click();
    await page.waitForURL(`${webs.new.origin}/`);

    await open(page, "/?category=safety_environment");
    await expect(page.getByText("这个范围最近没有入选的资讯")).toBeVisible();
    await expect(page.getByRole("link", { name: "看全部资讯" })).toHaveAttribute("href", "/all?category=safety_environment");
    await open(page, "/en?category=safety_environment");
    await expect(page.getByText("No recent picks here")).toBeVisible();
    await expect(page.getByRole("link", { name: "See all news" })).toHaveAttribute("href", "/en/all?category=safety_environment");
  });
});

test("before the site's first pick the newest reports stand in the list's place", async () => {
  state.picks = "waiting";
  await onScreen(1440, {}, async (page) => {
    const answer = await open(page, "/");
    assert.equal(answer!.status(), 200);
    await expect(page.getByText("精选还没开始，先看最新的。")).toBeVisible();
    await expect(page.locator("article[data-item-id]")).toHaveCount(20);
    await expect(page.getByRole("link", { name: "看更多" })).toHaveAttribute("href", "/all?page=2");
    await expect(page.getByRole("heading", { name: "接下来" })).toBeVisible();
  });
});

test("a list that cannot be read says so and is not kept; the rest of the page stands, and only a page with nothing left is an error", async () => {
  for (const how of ["the read fails", "the read cannot tell"] as const) {
    if (how === "the read fails") state.failing.add("/api/v3/timeline");
    else state.picks = "unknown";
    await onScreen(1440, {}, async (page) => {
      const answer = await open(page, "/");
      assert.equal(answer!.status(), 503, how);
      assert.match(answer!.headers()["cache-control"]!, /no-store/, how);
      const said = page.getByRole("alert").filter({ hasText: "资讯没读出来" });
      await expect(said).toBeVisible();
      await expect(said.getByRole("link", { name: "看全部资讯" })).toHaveAttribute("href", "/all");
      await expect(card(page, "接下来")).toContainText("环评听证会");
      // The way to try again is the page's own address, so it works before the page's scripts do.
      state.failing.clear();
      state.picks = "some";
      await said.getByRole("link", { name: "重试" }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("阿根廷锂矿扩产");
    });
  }
  state.failing.add("/api/v3/timeline");
  await onScreen(390, PHONE, async (page) => {
    await open(page, "/en");
    await expect(page.getByRole("alert").filter({ hasText: "The news couldn’t be loaded" })).toBeVisible();
  });
  for (const path of ["/api/v3/milestones", "/api/site/hot"]) state.failing.add(path);
  const nothing = await fetch(`${webs.new.origin}/`);
  await nothing.arrayBuffer();
  assert.equal(nothing.status, 503);
});

test("what stands beside the list fails on its own: the browser asks once more, then the reader may", async () => {
  /** A page with a part missing is made for this reader only. */
  const own = async (page: Page) => {
    const headers = (await open(page, "/"))!.headers();
    assert.equal(headers["cache-control"], "private, no-store");
  };
  const quick = { timeout: 6_000 };
  await onScreen(1440, {}, async (page) => {
    state.failing.add("/api/v3/milestones");
    await own(page);
    await expect(card(page, "接下来")).toContainText("日子没读出来。", quick);
    state.failing.clear();
    await card(page, "接下来").getByRole("button", { name: "重试" }).click();
    await expect(card(page, "接下来")).toContainText("环评听证会");
  });
  await onScreen(1440, {}, async (page) => {
    // Without the events a row says what its report does, and the best report of the event leads.
    state.failing.add("/api/v3/stories");
    await own(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title(9));
    await expect(page.getByRole("link", { name: "看经过和依据" })).toHaveAttribute("href", `/story/${EXPANSION}`);
    const [, day] = (await outline(page)).days;
    assert.equal(day!.rows[2], rowOf(3, 14), "no count of its reports, and no day to come");
  });
  await onScreen(1440, {}, async (page) => {
    state.failing.add("/api/site/hot");
    await own(page);
    await expect(card(page, "按国家看")).toBeVisible();
    await expect(card(page, "热点榜")).toHaveCount(0);
  });
  await onScreen(1440, {}, async (page) => {
    // The map is the browser's own read, so the page itself is whole.
    state.failing.clear();
    state.failing.add("/api/v3/news-map");
    assert.match((await open(page, "/"))!.headers()["cache-control"]!, /s-maxage|public/);
    await expect(card(page, "按国家看")).toContainText("地图没读出来。", quick);
    state.failing.clear();
    await card(page, "按国家看").getByRole("button", { name: "重试" }).click();
    await expect(card(page, "按国家看")).toContainText("2 个国家 7 条");
  });
});

test("without scripts the page reads whole: nothing that cannot work is offered, and a choice is sent by a button", async () => {
  await onScreen(1440, { javaScriptEnabled: false }, async (page) => {
    await open(page, "/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("阿根廷锂矿扩产");
    // The day the first answer was cut in waits for the rest of its picks, which only the browser can load.
    const names = await page.locator("section:has(> h2 > button[aria-expanded]) > h2").allInnerTexts();
    assert.deepEqual(
      names.map((name) => name.split("\n")[0]),
      ["昨天", dayLabel(moved("2026-12-05"), NOW, false)],
    );
    await expect(card(page, "接下来")).toContainText("环评听证会");
    for (const name of [/^摘要：/, "看更早的"]) await expect(page.getByRole("button", { name }).filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole("switch").filter({ visible: true })).toHaveCount(0);
    await expect(page.locator("[data-local]").filter({ visible: true })).toHaveCount(0);
    await page.getByRole("combobox", { name: "分类" }).selectOption("capital_ma");
    await page.getByRole("button", { name: "筛选", exact: true }).click();
    await page.waitForURL(/category=capital_ma/);
    await expect(page.locator("li[data-card-key]")).toHaveCount(4);
  });
});

test("on a phone: the lead, the reader's own country, two days, what stands beside, the older days; every control is a finger wide", async () => {
  /** What no phone page may have: a control smaller than a finger, a size of text of its own, anything past the edge. */
  const faults = (page: Page) =>
    page.evaluate(() => {
      const small: string[] = [],
        sizes = new Set<number>();
      for (const el of document.querySelectorAll("main :is(a, button, select, summary)")) {
        if (!el.checkVisibility() || !el.getClientRects().length) continue;
        let { width, height } = el.getBoundingClientRect();
        // A row's link covers the row.
        const over = getComputedStyle(el, "::after");
        if (over.content !== "none" && over.position === "absolute")
          [width, height] = [Math.max(width, Number.parseFloat(over.width)), Math.max(height, Number.parseFloat(over.height))];
        if (width < 43.5 || height < 43.5) small.push(`${Math.round(width)}×${Math.round(height)} ${el.getAttribute("aria-label") ?? el.textContent}`);
      }
      const texts = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        const el = text.parentElement!;
        if (text.textContent!.trim() && el.checkVisibility() && !el.closest(".sr-only, option, title, noscript"))
          sizes.add(Number.parseFloat(getComputedStyle(el).fontSize));
      }
      return { small, sizes: [...sizes].filter((size) => ![44, 34, 22, 17, 15, 13].includes(size)), past: document.documentElement.scrollWidth - innerWidth };
    });
  const NONE = { small: [], sizes: [], past: 0 };
  for (const [address, end, more, brief] of [
    ["/", END, "已经走了", "摘要："],
    ["/en", "That’s everything", "steps so far", "Summary: "],
  ] as const)
    await onScreen(390, { ...PHONE, timezoneId: "America/Argentina/Buenos_Aires" }, async (page) => {
      await open(page, address);
      await expect(page.locator('[data-home-country="AR"] li').first()).toBeVisible();
      await toTheEnd(page, end);
      const tops = await page.evaluate(() => {
        const at = (selector: string) => Math.round(document.querySelector(selector)!.getBoundingClientRect().top + scrollY);
        const days = [...document.querySelectorAll("section:has(> h2 > button[aria-expanded])")].map((day) =>
          Math.round(day.getBoundingClientRect().top + scrollY),
        );
        return { lead: at("#lead"), local: at("[data-local]"), quiet: at("#today"), days, coming: at("#coming"), places: at("#places") };
      });
      // Today without a pick and yesterday open the list; the older days follow what stands beside it on a wide screen.
      const order = [tops.lead, tops.local, tops.quiet, tops.days[0]!, tops.coming, tops.places, tops.days[1]!, tops.days[2]!];
      assert.deepEqual(
        order,
        order.toSorted((a, b) => a - b),
        JSON.stringify(tops),
      );
      // The way it came and the ranking are a press away on a phone.
      for (const hidden of [page.getByText(more), page.locator("#trending")]) await expect(hidden).toBeHidden();
      for (const button of (await page.getByRole("button", { name: brief }).all()).slice(0, 3)) await button.click();
      assert.deepEqual(await faults(page), NONE, `${address} at 390`);
      await page.setViewportSize({ width: 320, height: 640 });
      assert.deepEqual(await faults(page), NONE, `${address} at 320`);
    });
});

test("a circle of the map opens all of that country's news of the period", async () => {
  await onScreen(1440, {}, async (page) => {
    await open(page, "/en");
    const map = page.getByRole("navigation", { name: /News by country/ });
    const argentina = map.getByRole("link", { name: /^Argentina: 5 reports/ });
    await expect(argentina).toHaveAttribute("href", `/en/all?jurisdiction=AR&from=${moved("2026-12-01")}`);
    await page.getByRole("combobox", { name: "Period" }).selectOption("30d");
    const from = beijingDate((side["/api/v3/news-map?window=30d"] as z.infer<typeof V3NewsMap>).from);
    await expect(argentina).toHaveAttribute("href", `/en/all?jurisdiction=AR&from=${moved(from)}`);
  });
  // A finger has them as buttons under the map, the most news first; the map itself is only looked at.
  await onScreen(390, PHONE, async (page) => {
    await open(page, "/");
    const countries = page.getByRole("navigation", { name: "按国家看" }).getByRole("link");
    await expect(countries).toHaveText([/^阿根廷\s*↑\s*5$/, /^智利\s*↑\s*2$/]);
    await expect(countries.first()).toHaveAccessibleName("阿根廷 5 条，比前一时段增加");
    await expect(countries.first()).toHaveAttribute("href", `/all?jurisdiction=AR&from=${moved("2026-12-01")}`);
    await expect(card(page, "按国家看").locator("svg a")).toHaveCount(0);
    // With more than fit, the first eight; the keyboard goes on with the ninth.
    const codes = ["CL", "AR", "CN", "PE", "AU", "CA", "US", "BR", "ZA", "CD", "ID", "ZW"];
    const many = { ...(side["/api/v3/news-map?window=7d"] as object), countries: codes.map((code, i) => ({ code, label: code, count: 20 - i, previous: 20 })) };
    await page.route("**/api/v3/news-map?*", (route) => route.fulfill({ json: many }));
    await page.reload();
    await expect(countries).toHaveCount(8);
    await page.getByRole("button", { name: "再看 4 个国家" }).press("Enter");
    await expect(countries).toHaveCount(12);
    await expect(countries.nth(8)).toBeFocused();
    // Also when it is pressed the moment it is there, before the page has done what it leaves for after the paint.
    await page.addInitScript(() => {
      const watch = new MutationObserver(() => {
        const more = [...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith("再看 4 个国家"));
        if (!more) return;
        watch.disconnect();
        more.click();
      });
      watch.observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(countries).toHaveCount(12);
    await expect(countries.nth(8)).toBeFocused();
  });
});

test("a day folded away from part-way down keeps its name where it was, and the next day comes up under it", async () => {
  for (const [address, width] of [
    ["/", 1440],
    ["/", 390],
    ["/all", 1440],
    ["/all", 390],
  ] as const)
    await onScreen(width, { ...(width < 700 ? PHONE : {}), reducedMotion: "reduce" }, async (page) => {
      const where = `${address} at ${width}`;
      await open(page, address);
      if (address === "/") await toTheEnd(page);
      // One with rows enough under it: past the end of the page nothing can hold a place.
      const which = address === "/" ? 1 : 0;
      const names = page.locator("main button[aria-expanded]:not([aria-label^='摘要'])").filter({ hasText: /昨天|今天|\d+月\d+日/, visible: true });
      const [name, next] = [names.nth(which), names.nth(which + 1)];
      await name.evaluate((el) => {
        const section = el.closest("section")!;
        window.scrollBy(0, section.getBoundingClientRect().bottom - innerHeight / 2);
      });
      const at = (one: typeof name) => one.evaluate((el) => Math.round(el.getBoundingClientRect().top));
      const before = await at(name);
      assert.ok(before >= 0 && before < 200, `${where}: the name stays at the top while its rows go by (${before})`);
      await name.click();
      await expect(name).toHaveAttribute("aria-expanded", "false");
      await expect.poll(async () => (await at(next)) - (await at(name)), where).toBeLessThan(160);
      assert.ok(Math.abs((await at(name)) - before) <= 2, `${where}: from ${before} to ${await at(name)}`);
    });
});

test("search engines are told what the old page told them", async () => {
  const headOf = async (url: string) => {
    const html = await (await fetch(url)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    return (
      head.match(
        /<title>.*?<\/title>|<meta (?:name|property)="(?!amp-reader)[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>|<script type="application\/ld\+json">.*?<\/script>/g,
      ) ?? []
    ).toSorted();
  };
  for (const address of ["/", "/en", "/?category=capital_ma", "/en?category=capital_ma"]) {
    const head = await headOf(`${webs.new.origin}${address}`);
    assert.ok(head.length > 5, address);
    assert.deepEqual(head, await headOf(`${webs.old.origin}${address}`), address);
  }
});

test("five sections, 追踪 and the menu; the news is named once and switched inside, in both builds (TASK-0946)", { timeout: 60_000 }, async () => {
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
        tracking: saved && shown(saved) ? `${(saved.textContent ?? "").trim()} ${saved.getAttribute("href")}` : null,
        scope: links([...document.querySelectorAll("[data-news-scope]")].find(shown) ?? null),
        phoneBar: links(document.querySelector("[data-feed-scope]")).filter((line) => /\/(all|hot)?( \*)?$/.test(line) && !/^ /.test(line)),
        tabs: [...document.querySelectorAll("body > div nav")]
          .filter((nav) => shown(nav) && getComputedStyle(nav).position === "fixed")
          .flatMap((nav) => links(nav)),
        footer: links(document.querySelector("footer [data-footer-language]")?.parentElement ?? null).at(-1) ?? null,
        toggles: [...document.querySelectorAll("[data-theme-toggle]")].filter(shown).length,
      };
    });
  /** Loaded, and running: the first check of what is still public is made by the page's scripts. */
  const ready = async (page: Page, address: string, web: Web) => {
    const checked = page.waitForResponse((response) => response.url().endsWith("/api/site/content-version"));
    await open(page, address, web);
    await checked;
  };
  const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  for (const [name, web] of Object.entries(webs)) {
    await onScreen(1440, {}, async (page) => {
      await ready(page, "/", web);
      const zh = await shell(page);
      assert.deepEqual(zh.header, ["资讯 / *", "法律法规 /policies", "日报 /daily", "金属价格 /metals", "分类 /topics"], name);
      assert.equal(zh.tracking, "追踪 /starred", name);
      assert.deepEqual(zh.scope, ["精选 / *", "全部 /all", "热点榜 /hot"], name);
      assert.equal(zh.footer, "English /en", name);
      assert.equal(zh.toggles, 0, `${name}: appearance is a row of the menu`);
      // The menu: the remaining pages, then the language and the appearance.
      const menu = page.locator('details[data-more-menu=""]');
      assert.equal(await menu.locator("summary").getAttribute("aria-label"), "更多", name);
      await menu.locator("summary").click();
      assert.deepEqual(
        await menu.locator("a").evaluateAll((all) => all.map((a) => `${(a.textContent ?? "").trim()} ${a.getAttribute("href")}`)),
        ["Agent 接入 /agent", "关于 /about", "更新日志 /changelog", "反馈 /feedback?from=%2F", "设置 /more", "English /en"],
        name,
      );
      assert.deepEqual(await menu.locator("div > div > span:first-child").allInnerTexts(), ["语言", "外观"], name);
      const toggle = menu.locator("[data-theme-toggle]");
      const label = await toggle.getAttribute("aria-label");
      await toggle.click();
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, label === "切换到深色" ? "dark" : "light");
      await page.keyboard.press("Escape");
      await expect(menu, `${name}: Escape closes the menu`).not.toHaveAttribute("open");
      // 全部 keeps 资讯 lit and moves the switch; English names everything in English and stays under /en.
      await ready(page, "/all", web);
      const all = await shell(page);
      assert.equal(all.header[0], "资讯 / *", name);
      assert.deepEqual(all.scope, ["精选 /", "全部 /all *", "热点榜 /hot"], name);
      await ready(page, "/en", web);
      const en = await shell(page);
      assert.deepEqual(
        en.header,
        ["News /en *", "Laws & regulations /en/policies", "Daily brief /en/daily", "Metal prices /en/metals", "Topics /en/topics"],
        name,
      );
      assert.equal(en.tracking, "Tracking /en/starred", name);
      assert.deepEqual(en.scope, ["Picks /en *", "All /en/all", "Trending /en/hot"], name);
      assert.equal(en.footer, "中文 /", name);
      assert.ok((await sideways(page)) <= 1, `${name}: no sideways scroll at 1440`);
    });
    await onScreen(390, {}, async (page) => {
      await ready(page, "/", web);
      const zh = await shell(page);
      assert.deepEqual(zh.tabs, ["资讯 / *", "法律法规 /policies", "日报 /daily", "金属价格 /metals", "追踪 /starred"], name);
      // On phones the list carries the switch in a row under its top bar; the strip above the page is for desktops.
      assert.deepEqual(zh.scope, [], name);
      assert.deepEqual(zh.phoneBar, ["精选 / *", "全部 /all", "热点榜 /hot"], name);
      assert.equal(zh.toggles, 1, name);
      // Every control of the top bar and of the switch can be pressed: none covers another (at 390 and at 344).
      for (const width of [390, 344]) {
        await page.setViewportSize({ width, height: 844 });
        const covered = await page.evaluate(() => {
          // What the closed "更多" menu holds has a place but is not shown.
          const boxes = [...document.querySelectorAll(":is([data-phone-bar], [data-feed-scope]) :is(a, button, summary)")]
            .filter((el) => el.checkVisibility({ contentVisibilityAuto: true }))
            .map((el) => el.getBoundingClientRect());
          const apart = (a: DOMRect, b: DOMRect) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
          return boxes.some((a, i) => a.right > innerWidth + 1 || boxes.some((b, j) => i < j && !apart(a, b)));
        });
        assert.equal(covered, false, `${name}: the phone bar and the switch at ${width}px`);
      }
      assert.ok((await sideways(page)) <= 1, `${name}: no sideways scroll on a phone`);
    });
  }
});

test("old links move: a search goes to 全部动态, the channel switch is dropped, a retired category goes to its successor", async () => {
  for (const [from, status, to] of [
    ["/en?q=lithium", 302, "/en/all?q=lithium"],
    ["/?channel=news&tag=%E9%94%82", 301, "/?tag=%E9%94%82"],
    ["/?category=safety_incident", 301, "/?category=safety_environment"],
  ] as const) {
    const answer = await fetch(`${webs.new.origin}${from}`, { redirect: "manual" });
    assert.deepEqual([answer.status, answer.headers.get("location")], [status, to]);
  }
});
