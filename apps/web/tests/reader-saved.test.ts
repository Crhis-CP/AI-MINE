// The saved articles on /starred (TASK-0944; beside the tracked events since TASK-1043, reader-tracking.test.ts) on the
// production builds, with a synthetic read-only API and a saved list seeded into the browser: news and regulations in one
// list under today / this week / earlier, the switch by kind, what is not public any more counted and removed together,
// reads that fail said and retried, a bookmark pressed by mistake put back in place, the backup out and in with its
// report, and the empty page. Every saved reference the old page lists is on the new one. Chinese and /en, 1440 and 390 wide.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { FeedItemSummary, Policy } from "@amp/contracts/http/public";
import { V3Event } from "@amp/contracts/http/v3";
import { fill } from "../reader/i18n/locale.ts";
import { ringOffset } from "../reader/saved/list.ts";
import { savedWords, storeMessage } from "../reader/saved/words.ts";
import { trackingWords } from "../reader/tracking/words.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { v3StoriesFrom, v3StoryFromSite } from "./v3-from-site.ts";
import { startWeb, type Web } from "./web-server.ts";

// ── What the synthetic API publishes ─────────────────────────────────────────────────────────────────────────────
const AT = "2026-12-01T00:00:00Z";
const item = (id: string, title: string, source: string, english?: string) =>
  FeedItemSummary.parse({
    id,
    title,
    summary: null,
    reason: null,
    publishedAt: null,
    timelineAt: AT,
    category: null,
    tags: [],
    score: null,
    selected: false,
    channel: "news",
    source: { name: source },
    ...(english ? { english: { title: english, summary: "A synthetic summary." } } : {}),
  });
const ITEMS = [
  item("newsA", "合成资讯甲：今天收藏、还没读", "合成矿业报 · 要闻", "Synthetic news A"),
  item("newsB", "合成资讯乙：今天收藏、已经读过", "合成通讯社"),
  item("newsC", "合成资讯丙：这周收藏", "Synthetic Weekly—行业"),
  item("newsD", "合成资讯丁：很早以前收藏", "合成矿业报 · 公告"),
  item("newsE", "合成资讯戊：从备份里来的", "合成通讯社"),
];
const EVENT = "31111111-1111-4111-8111-111111111111";
const MERGED = "32222222-2222-4222-8222-222222222222";
const CURRENT = "33333333-3333-4333-8333-333333333333";
const event = (id: string, title: string, sources: number, reports: number) =>
  V3Event.parse({
    id,
    title,
    summary: "合成事件摘要",
    revision: 1,
    stage: "settled",
    occurred_time: {
      meaning: "event",
      raw: "",
      local_date: null,
      local_time: null,
      timezone: null,
      utc: null,
      precision: "unknown",
      basis: "未提供",
      condition_text: null,
      meaning_label: "事件发生",
      label: "日期待核实",
      beijing_date: null,
    },
    representative_id: null,
    latest_progress_id: null,
    member_count: reports,
    independent_source_count: sources,
    report_count: reports,
    story_id: id,
    status: "active",
    merged_into: null,
    content_version: "1",
    generated_at: AT,
    items: [],
    relations: [],
  });
/** The same two events as the board reads them. */
const BOARD = Object.fromEntries(
  [EVENT, CURRENT].map((id) => {
    const step = { factId: `${id}-f1`, title: "合成进展", firstReportAt: AT, representative: { id: "r1" } };
    return [id, v3StoryFromSite({ publicId: id, title: `合成事件 ${id.slice(0, 2)}`, firstReportAt: AT, latestAt: AT, reportCount: 1, developments: [step] })];
  }),
);
const EVENTS: Record<string, ReturnType<typeof event>> = {
  [EVENT]: event(EVENT, "合成事件：这周收藏的", 6, 9),
  [CURRENT]: event(CURRENT, "合成事件：合并后的当前事件", 3, 4),
};
const policyFixture = (name: string) =>
  Policy.parse(JSON.parse(readFileSync(fileURLToPath(new URL(`../../../tests/fixtures/policy-public/${name}.json`, import.meta.url)), "utf8")));
const POLICY = policyFixture("complete");
const UNTITLED = Policy.parse({
  ...policyFixture("basic-facts"),
  title: "文书 0839/2026",
  original_title: "RESOLUCIÓN SINTÉTICA 0839/2026 - Parte 1/2",
  instrument_number: "0839/2026",
});
const POLICIES: Record<string, typeof POLICY> = { [POLICY.id]: POLICY, [UNTITLED.id]: UNTITLED };

const state = {
  news: "ok" as "ok" | "failed",
  policies: "ok" as "ok" | "failed" | "withdrawn",
  asked: [] as string[],
};
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  const fail = (status: number) => {
    res.statusCode = status;
    send({ code: status === 404 ? "not_found" : "unavailable", message: "fixture", request_id: "fixture" });
  };
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "saved", withdrawalVersion: "saved" });
  if (url.pathname === "/api/site/jurisdictions") return send([]);
  if (url.pathname === "/api/site/items/saved") {
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
    state.asked.push(`saved:${ids.length}`);
    if (state.news === "failed") return fail(503);
    const items = ITEMS.filter((each) => ids.includes(each.id));
    return send({ items, unavailableIds: ids.filter((id) => !items.some((each) => each.id === id)) });
  }
  if (url.pathname === "/api/v3/stories") return send(v3StoriesFrom(url.searchParams.get("ids")!, (id) => BOARD[id === MERGED ? CURRENT : id] ?? null));
  const one = /^\/api\/(v3\/events|site\/policies)\/([^/]+)$/.exec(url.pathname);
  if (one) {
    const [, kind, id] = one as unknown as [string, string, string];
    if (kind === "site/policies" && state.policies !== "ok") return fail(state.policies === "failed" ? 503 : 404);
    if (kind === "v3/events" && id === MERGED) {
      // A merged event answers at its current identity.
      res.statusCode = 308;
      res.setHeader("location", `/api/v3/events/${CURRENT}`);
      return res.end();
    }
    const found = kind === "v3/events" ? EVENTS[id] : POLICIES[id];
    return found ? send(found) : fail(404);
  }
  fail(404);
});

let webs: { old: Web; new: Web };
let browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const [old, rewritten] = await Promise.all(["old", "new"].map((impl) => startWeb(base, { impl, release: "reader-saved-test" })));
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

// ── What the browser holds ───────────────────────────────────────────────────────────────────────────────────────
type Ref = { type: "item" | "story" | "policy"; id: string; savedAt: string };
const HOUR = 3600_000;
/** Saves spread over today, this week and earlier, by the time of the run: hours ago, on the device's clock. */
const seeded = (): Ref[] => {
  const now = Date.now();
  const midnight = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate()).getTime();
  const today = (minutes: number) => new Date(Math.max(midnight, now - minutes * 60_000)).toISOString();
  const daysAgo = (days: number) => new Date(midnight - days * 24 * HOUR + 12 * HOUR).toISOString();
  return [
    { type: "item", id: "newsA", savedAt: today(1) },
    { type: "item", id: "newsB", savedAt: today(2) },
    { type: "policy", id: POLICY.id, savedAt: today(3) },
    { type: "item", id: "newsC", savedAt: daysAgo(2) },
    { type: "story", id: EVENT, savedAt: daysAgo(3) },
    { type: "item", id: "withdrawn1", savedAt: daysAgo(4) },
    { type: "item", id: "newsD", savedAt: daysAgo(40) },
    { type: "policy", id: UNTITLED.id, savedAt: daysAgo(50) },
    { type: "story", id: MERGED, savedAt: daysAgo(60) },
  ];
};
const key = (ref: Pick<Ref, "type" | "id">) => `${ref.type}:${ref.id}`;
/** Where the reader stands in one of the two events; the events were asked about just now, so nothing more is until the board opens. */
const PLACE = { at: "2026-12-02T00:00:00.000Z", step: `${EVENT}-f1` };

async function open(width: number, locale: "zh" | "en", starred: Ref[] | string = seeded(), read: string[] = ["newsB", "newsC", "newsD"]) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale: locale === "zh" ? "zh-CN" : "en-US",
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  const blocked = await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  // Seeded once per browser: what the page then writes survives a reload.
  const tracking = { version: 1, marks: { [EVENT]: PLACE }, visit: null, check: { at: new Date().toISOString(), changed: [] } };
  await context.addInitScript(
    ([list, reads, places]) => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "1");
      localStorage.setItem("amp-starred-items", list!);
      localStorage.setItem("amp-read-items", reads!);
      localStorage.setItem("amp-tracking-v1", places!);
    },
    [typeof starred === "string" ? starred : JSON.stringify(starred), JSON.stringify(read), JSON.stringify(tracking)],
  );
  const page = await context.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  return { context, page, errors, blocked, requests };
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const textOf = async (page: Page, selector: string) => flat(await page.locator(selector).first().innerText());
const pathOf = (locale: "zh" | "en", path = "/starred?k=saved") => (locale === "zh" ? path : `/en${path === "/" ? "" : path}`);
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("amp-starred-items") ?? "[]") as Ref[]);
const rows = (page: Page) =>
  page
    .locator("[data-saved-period]")
    .evaluateAll((periods) =>
      periods.map((period) => [
        period.getAttribute("data-saved-period"),
        [...period.querySelectorAll("[data-saved-row]")].map((row) => row.getAttribute("data-saved-row")),
      ]),
    );
/** The list once every saved reference has been read. */
const settled = (page: Page) => page.waitForFunction(() => document.querySelector("[data-saved-list]")?.getAttribute("aria-busy") === "false");
const reset = () => Object.assign(state, { news: "ok", policies: "ok", asked: [] });
/** How many are saved in all, also while the backup that says so is closed (on a wide screen). */
const savedCount = async (page: Page) => flat((await page.locator("[data-saved-count]").textContent()) ?? "");

for (const width of [1440, 390])
  for (const locale of ["zh", "en"] as const)
    test(`the saved articles are one list by when they were saved, read afresh (${locale}, ${width}px)`, { timeout: 90_000 }, async () => {
      reset();
      const words = savedWords(locale);
      const refs = seeded();
      const { context, page, errors, blocked, requests } = await open(width, locale, refs);
      try {
        const response = await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        await settled(page);
        assert.equal(await textOf(page, "[data-page-title]"), words.headline);

        // Newest first under the three periods; what is not public any more has no row.
        assert.deepEqual(await rows(page), [
          ["today", ["item:newsA", "item:newsB", `policy:${POLICY.id}`]],
          ["week", ["item:newsC"]],
          ["earlier", ["item:newsD", `policy:${UNTITLED.id}`]],
        ]);
        assert.deepEqual((await page.locator("[data-saved-period] h2").allInnerTexts()).map(flat), [
          `${words.periods.today} 3`,
          `${words.periods.week} 1`,
          `${words.periods.earlier} 2`,
        ]);
        // Each row: its current title, where it is from, what kind it is, and where it leads.
        const row = async (ref: string) => {
          const at = page.locator(`[data-saved-row="${ref}"]`);
          return {
            text: flat(await at.locator("a").innerText()),
            href: await at.locator("a").getAttribute("href"),
            unread: await at.locator("[role=img]").count(),
          };
        };
        assert.deepEqual(await row("item:newsA"), {
          text: locale === "en" ? "Synthetic news A 合成矿业报" : "合成资讯甲：今天收藏、还没读 合成矿业报",
          href: pathOf(locale, "/items/newsA"),
          unread: 1,
        });
        assert.deepEqual(await row("item:newsB"), { text: "合成资讯乙：今天收藏、已经读过 合成通讯社", href: pathOf(locale, "/items/newsB"), unread: 0 });
        assert.deepEqual(await row("item:newsC"), { text: "合成资讯丙：这周收藏 Synthetic Weekly", href: pathOf(locale, "/items/newsC"), unread: 0 });
        assert.deepEqual(await row(`policy:${POLICY.id}`), {
          text: `${POLICY.title} ${words.tags.policy} ${POLICY.authority.name}`,
          href: pathOf(locale, `/policies/${POLICY.id}`),
          unread: 0,
        });
        assert.deepEqual(await row(`policy:${UNTITLED.id}`), {
          text: `RESOLUCIÓN SINTÉTICA 0839/2026 ${words.tags.policy} ${UNTITLED.authority.name}`,
          href: pathOf(locale, `/policies/${UNTITLED.id}`),
          unread: 0,
        });
        assert.equal(await page.locator('[data-saved-row="item:newsA"] [role=img]').getAttribute("aria-label"), words.unread);
        assert.equal(await page.locator("[data-saved-waiting]").count(), 0);
        // What the API says is not public is counted, not shown.
        assert.equal(await textOf(page, "[data-saved-gone]"), flat(`${fill(words.gone, { count: 1 })} ${words.removeThem}`));
        assert.equal(await page.locator("[data-saved-unknown], [data-saved-stale], [data-saved-empty]").count(), 0);
        assert.ok(!(await page.locator("[data-saved]").innerText()).includes("withdrawn1"));

        // How many are kept here, of how many, the tracked events with them; the ring shows that share. On a wide screen it
        // is behind the backup's button.
        const round = 2 * Math.PI * 26;
        await expect.poll(() => page.locator("[data-saved-ring]").getAttribute("stroke-dashoffset")).toBe(ringOffset(9, 500, round).toFixed(1));
        const backup = page.getByRole("button", { name: words.backup, exact: true });
        assert.equal(await page.locator("[data-saved-count]").isVisible(), width === 390);
        await backup.click();
        assert.equal(await textOf(page, "[data-saved-count]"), "9 / 500");
        const device = await textOf(page, "[data-saved-device]");
        assert.ok(device.includes(words.onDevice) && device.includes(words.moveHint), device);
        for (const button of await page.locator("[data-saved-device] button").all()) assert.ok((await button.boundingBox())!.height >= 44);
        await page.keyboard.press("Escape");
        assert.equal(await backup.getAttribute("aria-expanded"), "false");

        // The two halves of the page, and the kinds of article within this one: counts of what is saved, each a link; choosing
        // one changes the address and reads nothing again.
        const linksIn = (selector: string) =>
          page
            .locator(`${selector} a`)
            .evaluateAll((links) => links.map((link) => [(link as HTMLElement).innerText.replace(/\s+/g, " ").trim(), link.getAttribute("href")]));
        const count = (label: string, total: number) => fill(label, { count: total });
        const kind = (k: string) => pathOf(locale, `/starred?k=${k}`);
        assert.deepEqual(await linksIn("[data-pill-track]"), [
          [`${trackingWords(locale).stories} 2`, kind("story")],
          [`${trackingWords(locale).articles} 7`, kind("saved")],
        ]);
        assert.deepEqual(await linksIn("[data-saved-kinds]"), [
          [count(words.all, 7), kind("saved")],
          [count(words.kinds.item, 5), kind("item")],
          [count(words.kinds.policy, 2), kind("policy")],
        ]);
        assert.equal(await page.locator("[data-saved-kinds]").getAttribute("aria-label"), words.kindLabel);
        const before = { requests: requests.length, asked: state.asked.length };
        const chosen = () => page.locator(`[data-saved-kinds] a[aria-current="page"]`).innerText();
        await page.locator(`[data-saved-kinds] a[href$="k=item"]`).click();
        await expect
          .poll(() => rows(page))
          .toEqual([
            ["today", ["item:newsA", "item:newsB"]],
            ["week", ["item:newsC"]],
            ["earlier", ["item:newsD"]],
          ]);
        assert.equal(new URL(page.url()).search, "?k=item");
        assert.equal(await chosen(), count(words.kinds.item, 5));
        await page.locator(`[data-saved-kinds] a[href$="k=policy"]`).click();
        await expect
          .poll(() => rows(page))
          .toEqual([
            ["today", [`policy:${POLICY.id}`]],
            ["earlier", [`policy:${UNTITLED.id}`]],
          ]);
        assert.equal(await page.locator("[data-saved-gone]").count(), 0, "the count above the list is of the kind shown");
        await page.goBack();
        await expect.poll(() => new URL(page.url()).search).toBe("?k=item");
        await page.locator(`[data-saved-kinds] a[href$="k=saved"]`).click();
        await expect.poll(async () => (await rows(page)).length).toBe(3);
        assert.deepEqual(
          // The shell's own check that the page's content is current is not the page reading again.
          requests.slice(before.requests).filter((path) => path.endsWith(".data") || (path.startsWith("/api/") && path !== "/api/site/content-version")),
          [],
          "choosing a kind asks the server for nothing",
        );
        assert.equal(state.asked.length, before.asked);
        // Nothing runs off the side; a bookmark and a row are each big enough for a finger.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scroll");
        for (const target of await page.locator("[data-saved-row] button, [data-saved-row] a, [data-saved-kinds] a, [data-saved-gone] button").all())
          assert.ok((await target.boundingBox())!.height >= 44);
        assert.deepEqual(errors, []);
        assert.deepEqual(blocked, []);
      } finally {
        await context.close();
      }
    });

test("a bookmark pressed takes the save away and leaves the row to be put back; what is gone is removed together", { timeout: 60_000 }, async () => {
  reset();
  const words = savedWords("zh");
  const refs = seeded();
  const { context, page, errors } = await open(1440, "zh", refs);
  try {
    await page.goto(`${webs.new.origin}${pathOf("zh")}`, { waitUntil: "networkidle" });
    await settled(page);
    const layout = await rows(page);
    const row = page.locator('[data-saved-row="item:newsB"]');
    const button = row.locator("button");
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    assert.equal(await button.getAttribute("aria-label"), words.remove);
    await button.click();
    // The save is gone from the browser at once; the row stays where it was, marked as not kept, to be put back.
    await expect.poll(() => button.getAttribute("aria-pressed")).toBe("false");
    assert.equal(await button.getAttribute("aria-label"), words.restore);
    assert.equal(await row.getAttribute("data-kept"), "false");
    assert.ok(!(await stored(page)).some((ref) => key(ref) === "item:newsB"));
    assert.deepEqual(await rows(page), layout);
    assert.equal(await savedCount(page), "8 / 500");
    assert.equal(await page.locator(`[data-saved-kinds] a[href$="k=item"]`).innerText(), fill(words.kinds.item, { count: 4 }));
    // Pressed again it is saved again, in the same place.
    await button.click();
    await expect.poll(() => button.getAttribute("aria-pressed")).toBe("true");
    assert.ok((await stored(page)).some((ref) => key(ref) === "item:newsB"));
    assert.deepEqual(await rows(page), layout);
    assert.equal(await savedCount(page), "9 / 500");
    // A regulation is taken away and put back the same way, as its own kind.
    const ref = `policy:${POLICY.id}`,
      other = page.locator(`[data-saved-row="${ref}"] button`);
    await other.click();
    await expect.poll(async () => (await stored(page)).some((each) => key(each) === ref)).toBe(false);
    await other.click();
    await expect.poll(async () => (await stored(page)).some((each) => key(each) === ref)).toBe(true);
    assert.deepEqual(await rows(page), layout);

    // What is not public any more: one press removes those references and nothing else.
    await page.locator("[data-saved-gone] button").click();
    await expect.poll(() => page.locator("[data-saved-gone]").count()).toBe(0);
    const left = (await stored(page)).map(key).sort();
    assert.deepEqual(
      left,
      refs
        .filter((ref) => ref.id !== "withdrawn1")
        .map(key)
        .sort(),
    );
    assert.equal(await savedCount(page), "8 / 500");

    // Opening a piece of news marks it read, as on the lists.
    await page.locator('[data-saved-row="item:newsA"] a').click();
    await page.waitForURL(/\/items\/newsA$/);
    assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem("amp-read-items") ?? "[]") as string[])).includes("newsA"));
    // On the next visit a row taken away is no longer there, and the rest are.
    await page.goto(`${webs.new.origin}${pathOf("zh")}`, { waitUntil: "networkidle" });
    await settled(page);
    await page.locator('[data-saved-row="item:newsC"] button').click();
    await page.reload({ waitUntil: "networkidle" });
    await settled(page);
    const again = (await rows(page)).flatMap(([, keys]) => keys as string[]);
    assert.ok(!again.includes("item:newsC") && again.includes("item:newsA") && again.length === 5, again.join(" "));
    assert.equal(await page.locator('[data-saved-row="item:newsA"] [role=img]').count(), 0, "read now");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("the backup goes out as a file and comes back in with a report; a file that is not one is refused", { timeout: 60_000 }, async () => {
  for (const locale of ["zh", "en"] as const) {
    reset();
    const words = savedWords(locale);
    const refs = seeded();
    const { context, page, errors } = await open(locale === "zh" ? 1440 : 390, locale, refs);
    try {
      await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "networkidle" });
      await settled(page);
      const toggle = page.getByRole("button", { name: words.backup, exact: true });
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.equal(await page.getByRole("button", { name: words.exportFile }).count(), 0);
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      // Out: one file, named by the day, holding the references and the read marks and no content.
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: words.exportFile }).click()]);
      assert.match(download.suggestedFilename(), /^aimine-local-data-\d{4}-\d{2}-\d{2}\.json$/);
      const bundle = JSON.parse(readFileSync(await download.path(), "utf8"));
      assert.deepEqual(Object.keys(bundle).sort(), ["font", "read", "starred", "theme", "tracking", "version"]);
      assert.equal(bundle.version, 1);
      assert.deepEqual(bundle.tracking, { [EVENT]: PLACE }, "with the place in each tracked event");
      assert.deepEqual(bundle.starred, refs);
      assert.deepEqual(bundle.read, ["newsB", "newsC", "newsD"]);
      assert.ok(!JSON.stringify(bundle).includes("合成"), "no title or other content leaves with the backup");

      // In: new references are added, known ones are not repeated, bad entries are counted, and the page says what happened.
      const incoming = {
        version: 1,
        starred: [
          { type: "item", id: "newsE", savedAt: new Date().toISOString() },
          { type: "item", id: "newsA", savedAt: "2026-01-01T00:00:00.000Z" },
          { type: "item", id: "bad id!", savedAt: "2026-01-01T00:00:00.000Z" },
          { type: "video", id: "newsX", savedAt: "2026-01-01T00:00:00.000Z" },
        ],
        read: ["newsE", "newsB", "bad id!"],
        theme: "dark",
      };
      const file = (name: string, text: string | Buffer) => ({ name, mimeType: "application/json", buffer: Buffer.isBuffer(text) ? text : Buffer.from(text) });
      const input = page.getByLabel(words.importLabel);
      await input.setInputFiles(file("backup.json", JSON.stringify(incoming)));
      const report = fill(words.imported, { starredAdded: 1, readAdded: 1 }) + fill(words.importSkipped, { skipped: 3 }) + words.importAppearance + words.stop;
      await expect.poll(() => textOf(page, "[data-saved-device] [role=status]")).toBe(report);
      assert.equal(await page.locator("[data-saved-device] [role=alert]").count(), 0);
      await settled(page);
      await expect.poll(() => page.locator('[data-saved-row="item:newsE"]').count()).toBe(1);
      assert.equal(await savedCount(page), "10 / 500");
      assert.equal(await page.locator('[data-saved-row="item:newsE"] [role=img]').count(), 0, "its read mark came with it");
      assert.equal((await stored(page)).filter((ref) => ref.id === "newsA").length, 1);
      // The same file again adds nothing.
      await input.setInputFiles(file("backup.json", JSON.stringify(incoming)));
      await expect
        .poll(() => textOf(page, "[data-saved-device] [role=status]"))
        .toBe(fill(words.imported, { starredAdded: 0, readAdded: 0 }) + fill(words.importSkipped, { skipped: 3 }) + words.stop);
      // Not a backup, and too large to be one: refused in the page's language, and nothing changes.
      const kept = await stored(page);
      await input.setInputFiles(file("notes.json", "[1, 2, 3]"));
      await expect.poll(() => textOf(page, "[data-saved-device] [role=alert]")).toBe(storeMessage("文件格式不受支持，请选择本站导出的收藏文件。", locale));
      assert.equal(await page.locator("[data-saved-device] [role=status]").count(), 0, "the earlier report does not stand beside a refusal");
      await input.setInputFiles(file("huge.json", Buffer.alloc(8_000_001, "a")));
      await expect.poll(() => textOf(page, "[data-saved-device] [role=alert]")).toBe(words.tooLarge);
      assert.deepEqual(await stored(page), kept);
      if (locale === "en") assert.doesNotMatch(await textOf(page, "[data-saved-device]"), /[一-鿿]/, "no Chinese left in the English messages");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test("nothing saved, reads that fail, and a list the browser cannot read each say so and leave a way on", { timeout: 90_000 }, async () => {
  for (const width of [1440, 390])
    for (const locale of ["zh", "en"] as const) {
      reset();
      const words = savedWords(locale);
      const address = `${webs.new.origin}${pathOf(locale)}`;
      // Nothing saved: the page says so, leads to the picks, and still offers the backup (a new device starts here).
      {
        const { context, page, errors } = await open(width, locale, []);
        try {
          await page.goto(address, { waitUntil: "networkidle" });
          const empty = await textOf(page, "[data-saved-empty]");
          assert.ok(empty.includes(words.emptyTitle) && empty.includes(words.emptyBody), empty);
          assert.equal(await page.locator("[data-saved-empty] a").getAttribute("href"), pathOf(locale, "/"));
          assert.equal(await savedCount(page), "0 / 500");
          assert.equal(await page.locator("[data-saved-kinds], [data-saved-row], [data-saved-waiting]").count(), 0);
          assert.deepEqual(state.asked, [], "nothing saved, nothing asked");
          await page.getByRole("button", { name: words.backup, exact: true }).click();
          await page.getByLabel(words.importLabel).setInputFiles({
            name: "b.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify({ version: 1, starred: seeded().slice(0, 2), read: [] })),
          });
          await expect.poll(async () => (await rows(page)).flatMap(([, keys]) => keys as string[])).toEqual(["item:newsA", "item:newsB"]);
          assert.equal(await page.locator("[data-saved-empty]").count(), 0);
          // One kind saved: no switch.
          assert.equal(await page.locator("[data-saved-kinds]").count(), 0);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
      // Reads that fail.
      {
        Object.assign(state, { news: "failed", policies: "withdrawn" });
        const { context, page, errors, requests } = await open(width, locale);
        try {
          await page.goto(address, { waitUntil: "load" });
          await settled(page).catch((error) => {
            throw new Error(`${error}\n${requests.join(" ")}`);
          });
          // Nothing could be read: nothing is shown as content; what failed (five news) can be tried again, and what is not
          // public (two regulations) removed.
          assert.deepEqual(await rows(page), []);
          assert.equal(await page.locator("[data-saved-unknown]").getAttribute("data-saved-unknown"), "5");
          // A read that failed is not asked again by itself until the next round.
          const asked = state.asked.length;
          await page.waitForTimeout(1500);
          assert.equal(state.asked.length, asked);
          assert.equal(await page.locator("[data-saved-gone]").getAttribute("data-saved-gone"), "2");
          assert.ok((await textOf(page, "[data-saved-unknown]")).includes(fill(words.unknown, { count: 5 })));
          assert.equal(await savedCount(page), "9 / 500", "what is saved is still saved");
          Object.assign(state, { news: "ok", policies: "ok" });
          await page.locator("[data-saved-unknown] button").first().click();
          await settled(page);
          await expect.poll(async () => (await rows(page)).flatMap(([, keys]) => keys as string[]).length).toBe(6);
          assert.equal(await page.locator("[data-saved-unknown]").count(), 0);
          assert.equal(await page.locator("[data-saved-gone]").getAttribute("data-saved-gone"), "1");
          // A later check that fails: news keeps its last reading and the page says so; regulations are not shown unconfirmed.
          Object.assign(state, { news: "failed", policies: "failed" });
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await page.locator("[data-saved-stale]").waitFor();
          const shown = (await rows(page)).flatMap(([, keys]) => keys as string[]);
          assert.deepEqual(shown.filter((each) => each.startsWith("item:")).length, 4);
          assert.deepEqual(shown.filter((each) => each.startsWith("policy:")).length, 0);
          assert.ok((await textOf(page, "[data-saved-stale]")).includes(words.stale));
          assert.equal(await page.locator("[data-saved-unknown]").getAttribute("data-saved-unknown"), "2");
          assert.equal(await page.locator("[data-saved-gone]").getAttribute("data-saved-gone"), "1", "what was known not to be public stays so");
          Object.assign(state, { news: "ok", policies: "ok" });
          await page.locator("[data-saved-stale] button").click();
          await expect.poll(() => page.locator("[data-saved-stale], [data-saved-unknown]").count()).toBe(0);
          assert.equal((await rows(page)).flatMap(([, keys]) => keys as string[]).length, 6);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
      // Only saves that are not public any more: the page says so instead of an empty list; once they are removed,
      // it is the empty page, not a blank one.
      {
        reset();
        Object.assign(state, { policies: "withdrawn" });
        const { context, page, errors } = await open(width, locale, [
          { type: "policy", id: POLICY.id, savedAt: new Date(Date.now() - 86_400_000).toISOString() },
        ]);
        try {
          await page.goto(address, { waitUntil: "load" });
          await page.locator('[data-saved-gone="1"]').waitFor();
          assert.equal(await page.locator("[data-saved-empty], [data-saved-row]").count(), 0);
          await page.locator("[data-saved-gone] button").click();
          await page.locator("[data-saved-empty]").waitFor();
          assert.equal(await page.locator("[data-saved-gone]").count(), 0);
          assert.equal(await page.evaluate(() => localStorage.getItem("amp-starred-items")), "[]");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
      // A saved list the browser cannot read is never overwritten: nothing is listed, and the backup says why it cannot go out.
      {
        reset();
        const { context, page, errors } = await open(width, locale, "{broken");
        try {
          await page.goto(address, { waitUntil: "networkidle" });
          await page.locator("[data-saved-empty]").waitFor();
          await page.getByRole("button", { name: words.backup, exact: true }).click();
          await page.getByRole("button", { name: words.exportFile }).click();
          await expect.poll(() => textOf(page, "[data-saved-device] [role=alert]")).toBe(storeMessage("已有收藏数据无法读取，暂不能导出。", locale));
          assert.equal(await page.evaluate(() => localStorage.getItem("amp-starred-items")), "{broken");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
    }
});

test("every saved reference the old page lists is on one of the new page's two halves, leading to the same place", { timeout: 60_000 }, async () => {
  reset();
  const { context, page, errors } = await open(1440, "zh");
  try {
    const links = () =>
      page
        .locator('main a[href^="/items/"], main a[href^="/story/"], main a[href^="/policies/"]')
        .evaluateAll((all) => [...new Set(all.map((link) => link.getAttribute("href")!.split("#")[0]))].sort());
    await page.goto(`${webs.old.origin}/starred`, { waitUntil: "networkidle" });
    await expect.poll(async () => (await links()).length, { timeout: 10_000 }).toBe(8);
    const old = await links();
    const oldText = await page.locator("main").innerText();
    // It opens on the events; the articles are one press away.
    await page.goto(`${webs.new.origin}/starred`, { waitUntil: "networkidle" });
    await page.locator("[data-board]").waitFor();
    const events = await links();
    await page.getByRole("link", { name: trackingWords("zh").articles }).click();
    await settled(page);
    assert.deepEqual([...events, ...(await links())].sort(), old);
    const now = await page.locator("[data-saved]").innerText();
    for (const title of [...ITEMS.slice(0, 4).map((each) => each.title), POLICY.title]) assert.ok(oldText.includes(title) && now.includes(title), title);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("the document as sent claims nothing about the list, is not kept, and stays out of search", async () => {
  for (const path of ["/starred", "/en/starred", "/starred?k=saved"]) {
    const response = await fetch(`${webs.new.origin}${path}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), (await fetch(`${webs.old.origin}${path}`)).headers.get("cache-control"));
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const html = await response.text();
    const locale = path.startsWith("/en") ? "en" : "zh",
      words = trackingWords(locale);
    assert.match(html, /<meta name="robots" content="noindex, follow"\/?>/);
    assert.ok(html.includes(`<title>${words.title} · `), "the title");
    // Before the browser has read its own list the page shows what is being read, not “nothing saved” or “nothing tracked”.
    assert.equal(html.match(/data-saved-waiting/g)?.length ?? 0, path.includes("saved") ? 3 : 0);
    assert.equal(html.includes("data-board-waiting"), !path.includes("saved"));
    for (const claim of [savedWords(locale).emptyTitle, words.emptyTitle, words.first(0), "data-saved-row", "data-tracked"])
      assert.ok(!html.includes(claim), claim);
  }
});
