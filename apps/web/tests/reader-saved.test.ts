// The saved articles on /starred (TASK-0944; beside what is tracked since TASK-1043, reader-tracking.test.ts) on the
// production builds, with a synthetic read-only API and a saved list seeded into the browser: the articles in one list
// under today / this week / earlier, what is not public any more counted and removed together, reads that fail said and
// retried, what was taken away put back, the backup out and in with its report, and the empty page.
// Every saved reference the old page lists is on the new one. Chinese and /en, 1440 and 390 wide.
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
import { fill, wordsFor } from "../reader/i18n/locale.ts";
import { ringOffset } from "../reader/saved/list.ts";
import { savedWords, storeMessage } from "../reader/saved/words.ts";
import { trackingWords } from "../reader/tracking/words.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { law, lawsFrom } from "./law-progress.ts";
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

const state = { failing: false, asked: [] as string[] };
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
    if (state.failing) return fail(503);
    const items = ITEMS.filter((each) => ids.includes(each.id));
    return send({ items, unavailableIds: ids.filter((id) => !items.some((each) => each.id === id)) });
  }
  if (url.pathname === "/api/v3/stories") return send(v3StoriesFrom(url.searchParams.get("ids")!, (id) => BOARD[id === MERGED ? CURRENT : id] ?? null));
  if (url.pathname === "/api/v3/policies/progress")
    return send(
      lawsFrom(url.searchParams.get("ids")!, (id) => (POLICIES[id] ? law(id, [{ day: "2026-12-01", title: "公布" }], { title: POLICIES[id].title }) : null)),
    );
  const one = /^\/api\/(v3\/events|site\/policies)\/([^/]+)$/.exec(url.pathname);
  if (one) {
    const [, kind, id] = one as unknown as [string, string, string];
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
const reset = () => Object.assign(state, { failing: false, asked: [] });
/** What the page says at the foot of the screen, and the button that takes it back. */
const said = (page: Page) => page.locator(".foot-line span");
const undo = (page: Page, locale: "zh" | "en" = "zh") => page.locator(".foot-line").getByRole("button", { name: wordsFor(locale).undo });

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
          ["today", ["newsA", "newsB"]],
          ["week", ["newsC"]],
          ["earlier", ["newsD"]],
        ]);
        assert.deepEqual((await page.locator("[data-saved-period] h2").allInnerTexts()).map(flat), [
          `${words.periods.today} 2`,
          `${words.periods.week} 1`,
          `${words.periods.earlier} 1`,
        ]);
        // Each row: its current title, where it is from, and where it leads.
        const row = async (id: string) => {
          const at = page.locator(`[data-saved-row="${id}"]`);
          return {
            text: flat(await at.locator("a").innerText()),
            href: await at.locator("a").getAttribute("href"),
            unread: await at.locator("[role=img]").count(),
          };
        };
        assert.deepEqual(await row("newsA"), {
          text: locale === "en" ? "Synthetic news A 合成矿业报" : "合成资讯甲：今天收藏、还没读 合成矿业报",
          href: pathOf(locale, "/items/newsA"),
          unread: 1,
        });
        assert.deepEqual(await row("newsB"), { text: "合成资讯乙：今天收藏、已经读过 合成通讯社", href: pathOf(locale, "/items/newsB"), unread: 0 });
        assert.deepEqual(await row("newsC"), { text: "合成资讯丙：这周收藏 Synthetic Weekly", href: pathOf(locale, "/items/newsC"), unread: 0 });
        assert.equal(await page.locator('[data-saved-row="newsA"] [role=img]').getAttribute("aria-label"), words.unread);
        assert.equal(await page.locator("[data-saved-waiting]").count(), 0);
        // What the API says is not public is counted, not shown.
        assert.equal(await textOf(page, "[data-saved-gone]"), flat(`${fill(words.gone, { count: 1 })} ${words.removeThem}`));
        assert.equal(await page.locator("[data-saved-unknown], [data-saved-empty]").count(), 0);
        assert.ok(!(await page.locator("[data-saved]").innerText()).includes("withdrawn1"));

        // Where they are kept, and the backup behind its button; there is room for many more, so nothing is said of a limit.
        const backup = page.getByRole("button", { name: words.backup, exact: true });
        assert.equal(await page.getByText(words.onDevice).isVisible(), width === 390);
        await backup.click();
        assert.ok((await textOf(page, "[data-saved-device] [role=menu]")).includes(words.moveHint));
        assert.equal(await page.locator("[data-saved-count]").count(), 0);
        // As tall as it is laid out: the menu is still growing out of its button.
        for (const button of await page.locator("[data-saved-device] button").all())
          assert.ok((await button.evaluate((el: HTMLElement) => el.offsetHeight)) >= 44);
        await page.keyboard.press("Escape");
        assert.equal(await backup.getAttribute("aria-expanded"), "false");

        // The two halves of the page: counts of what is saved, each a link. Choosing one changes the address, and the page
        // itself is not asked for again.
        const halves = page
          .locator("[data-pill-track] a")
          .evaluateAll((links) => links.map((link) => [(link as HTMLElement).innerText.replace(/\s+/g, " ").trim(), link.getAttribute("href")]));
        assert.deepEqual(await halves, [
          [`${trackingWords(locale).tracked} 4`, pathOf(locale, "/starred?k=story")],
          [`${trackingWords(locale).articles} 5`, pathOf(locale, "/starred?k=saved")],
        ]);
        const before = requests.length;
        await page.locator('[data-pill-track] a[href$="k=story"]').click();
        await page.locator("[data-board]").waitFor();
        assert.equal(await page.locator("[data-saved-row]").count(), 0);
        assert.equal(new URL(page.url()).search, "?k=story");
        await page.goBack();
        await settled(page);
        await expect.poll(async () => (await rows(page)).length).toBe(3);
        assert.deepEqual(
          requests.slice(before).filter((path) => path.endsWith(".data")),
          [],
        );
        // Nothing runs off the side; a bookmark and a row are each big enough for a finger.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scroll");
        for (const target of await page.locator("[data-saved-row] button, [data-saved-row] a, [data-saved-gone] button").all())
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
    const row = page.locator('[data-saved-row="newsB"]');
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
    assert.equal((await stored(page)).length, 8);
    assert.equal(await textOf(page, '[data-pill-track] a[href$="k=saved"]'), `${trackingWords("zh").articles} 4`);
    assert.equal(await textOf(page, "[data-saved-period=today] h2"), `${words.periods.today} 1`);
    // Pressed again, or taken back at the foot of the screen, it is saved as it was, in the same place.
    await button.click();
    await expect.poll(() => button.getAttribute("aria-pressed")).toBe("true");
    assert.deepEqual(await stored(page), refs);
    await button.click();
    await undo(page).click();
    await expect.poll(() => button.getAttribute("aria-pressed")).toBe("true");
    assert.deepEqual(await stored(page), refs);
    assert.deepEqual(await rows(page), layout);
    // By the keyboard as well, which goes on from the row it came from.
    await button.press("Enter");
    await undo(page).press("Enter");
    await expect(button).toBeFocused();
    assert.deepEqual(await stored(page), refs);

    // What is not public any more: one press removes those references and nothing else, and that can be taken back too.
    await page.locator("[data-saved-gone] button").click();
    await expect.poll(() => page.locator("[data-saved-gone]").count()).toBe(0);
    await undo(page).click();
    await expect.poll(() => page.locator("[data-saved-gone]").count()).toBe(1);
    assert.deepEqual(await stored(page), refs);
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

    // Opening a piece of news marks it read, as on the lists.
    await page.locator('[data-saved-row="newsA"] a').click();
    await page.waitForURL(/\/items\/newsA$/);
    assert.ok((await page.evaluate(() => JSON.parse(localStorage.getItem("amp-read-items") ?? "[]") as string[])).includes("newsA"));
    // On the next visit a row taken away is no longer there, and the rest are.
    await page.goto(`${webs.new.origin}${pathOf("zh")}`, { waitUntil: "networkidle" });
    await settled(page);
    await page.locator('[data-saved-row="newsC"] button').click();
    await page.reload({ waitUntil: "networkidle" });
    await settled(page);
    const again = (await rows(page)).flatMap(([, keys]) => keys as string[]);
    assert.deepEqual(again, ["newsA", "newsB", "newsD"], "what was put back stands where it was");
    assert.equal(await page.locator('[data-saved-row="newsA"] [role=img]').count(), 0, "read now");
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
      assert.equal(await page.getByRole("menuitem").count(), 0);
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      if (locale === "en") {
        // On a phone what opened stands clear of the tab bar over the foot of the page.
        const last = page.getByRole("menuitem", { name: words.importFile, exact: true }),
          bar = page.getByRole("navigation", { name: wordsFor(locale).tabBar });
        await expect
          .poll(async () => {
            const [{ y, height }, over] = [(await last.boundingBox())!, (await bar.boundingBox())!];
            return y + height - over.y;
          })
          .toBeLessThan(0);
      }
      // Out: one file, named by the day, holding the references and the read marks and no content.
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: words.exportFile }).click()]);
      await expect(said(page)).toHaveText(words.exported);
      assert.match(download.suggestedFilename(), /^aimine-local-data-\d{4}-\d{2}-\d{2}\.json$/);
      const bundle = JSON.parse(readFileSync(await download.path(), "utf8"));
      assert.deepEqual(Object.keys(bundle).sort(), ["font", "read", "starred", "theme", "tracking", "version"]);
      assert.equal(bundle.version, 1);
      assert.deepEqual(bundle.tracking, { [EVENT]: PLACE }, "with the place in what is tracked");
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
      const input = page.locator("[data-saved-device] input[type=file]");
      const report = { starredAdded: 1, starredSkipped: 2, readAdded: 1, readSkipped: 1, readFailed: false, themeApplied: true, fontApplied: false };
      const theme = () => page.evaluate(() => [localStorage.getItem("amp-theme"), document.documentElement.dataset.theme]);
      const light = await theme();
      await input.setInputFiles(file("backup.json", JSON.stringify(incoming)));
      await expect(said(page)).toHaveText(words.imported(report));
      await settled(page);
      await expect.poll(() => page.locator('[data-saved-row="newsE"]').count()).toBe(1);
      assert.equal((await stored(page)).length, 10);
      assert.equal(await page.locator('[data-saved-row="newsE"] [role=img]').count(), 0, "its read mark came with it");
      assert.equal((await stored(page)).filter((ref) => ref.id === "newsA").length, 1);
      // Taken back, all of it: the references, the read marks, the look of the page. The file can be brought in again.
      await undo(page, locale).click();
      await expect.poll(() => stored(page)).toEqual(refs);
      assert.deepEqual(await theme(), light);
      assert.deepEqual(JSON.parse((await page.evaluate(() => localStorage.getItem("amp-read-items")))!), ["newsB", "newsC", "newsD"]);
      await input.setInputFiles(file("backup.json", JSON.stringify(incoming)));
      await expect.poll(async () => (await stored(page)).length).toBe(10);
      // The same file once more adds nothing.
      await input.setInputFiles(file("backup.json", JSON.stringify(incoming)));
      await expect(said(page)).toHaveText(words.imported({ ...report, starredAdded: 0, readAdded: 0, themeApplied: false }));
      await expect(undo(page, locale)).toHaveCount(0);
      // Not a backup, and too large to be one: refused in the page's language, and nothing changes.
      const kept = await stored(page);
      await input.setInputFiles(file("notes.json", "[1, 2, 3]"));
      await expect(said(page)).toHaveText(storeMessage("文件格式不受支持，请选择本站导出的收藏文件。", locale));
      await input.setInputFiles(file("huge.json", Buffer.alloc(8_000_001, "a")));
      await expect(said(page)).toHaveText(words.tooLarge);
      assert.deepEqual(await stored(page), kept);
      if (locale === "en")
        assert.doesNotMatch((await textOf(page, "[data-saved-device]")) + (await said(page).innerText()), /[一-鿿]/, "no Chinese left in the English messages");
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
      // Nothing saved: the page says so, leads to the picks, and offers to bring in a backup (a new device starts here).
      {
        const { context, page, errors } = await open(width, locale, []);
        try {
          await page.goto(address, { waitUntil: "networkidle" });
          const empty = await textOf(page, "[data-saved-empty]");
          assert.ok(empty.includes(words.emptyTitle) && empty.includes(words.emptyBody), empty);
          assert.equal(await page.locator("[data-saved-empty] a").getAttribute("href"), pathOf(locale, "/"));
          assert.equal(await page.locator("[data-saved-row], [data-saved-waiting]").count(), 0);
          assert.deepEqual(state.asked, [], "nothing saved, nothing asked");
          assert.equal(await page.getByRole("button", { name: words.backup, exact: true }).count(), 0, "there is nothing to take away");
          const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: words.importFile }).click()]);
          await chooser.setFiles({
            name: "b.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify({ version: 1, starred: seeded().slice(0, 2), read: [] })),
          });
          await expect.poll(async () => (await rows(page)).flatMap(([, keys]) => keys as string[])).toEqual(["newsA", "newsB"]);
          assert.equal(await page.locator("[data-saved-empty]").count(), 0);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
      // Reads that fail.
      {
        state.failing = true;
        const { context, page, errors, requests } = await open(width, locale);
        try {
          await page.goto(address, { waitUntil: "load" });
          await settled(page).catch((error) => {
            throw new Error(`${error}\n${requests.join(" ")}`);
          });
          // Nothing could be read: nothing is shown as content, nothing is said to be gone, and it can be tried again.
          assert.deepEqual(await rows(page), []);
          assert.equal(await page.locator("[data-saved-unknown]").getAttribute("data-saved-unknown"), "5");
          // A read that failed is not asked again by itself until the next round.
          const asked = state.asked.length;
          await page.waitForTimeout(1500);
          assert.equal(state.asked.length, asked);
          assert.equal(await page.locator("[data-saved-gone]").count(), 0);
          assert.ok((await textOf(page, "[data-saved-unknown]")).includes(fill(words.failedText, { count: 5 })));
          assert.equal((await stored(page)).length, 9, "what is saved is still saved");
          state.failing = false;
          // Trying again is all there is to press: a read that failed is no reason to remove anything.
          assert.deepEqual(await page.locator("[data-saved-unknown] button").allInnerTexts(), [wordsFor(locale).retry]);
          await page.locator("[data-saved-unknown] button").click();
          await settled(page);
          await expect.poll(async () => (await rows(page)).flatMap(([, keys]) => keys as string[]).length).toBe(4);
          assert.equal(await page.locator("[data-saved-unknown]").count(), 0);
          assert.equal(await page.locator("[data-saved-gone]").getAttribute("data-saved-gone"), "1");
          // A later check that fails: each keeps its last reading, and the page has nothing to say of it.
          state.failing = true;
          const before = state.asked.length;
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await expect.poll(() => state.asked.length).toBe(before + 1);
          await page.waitForTimeout(1500);
          assert.equal((await rows(page)).flatMap(([, keys]) => keys as string[]).length, 4);
          assert.equal(await page.locator("[data-saved-unknown], .foot-line").count(), 0);
          assert.equal(await page.locator("[data-saved-gone]").getAttribute("data-saved-gone"), "1", "what was known not to be public stays so");
          state.failing = false;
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
        const { context, page, errors } = await open(width, locale, [
          { type: "item", id: "withdrawn1", savedAt: new Date(Date.now() - 86_400_000).toISOString() },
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
      // A saved list the browser cannot read is never overwritten: nothing is listed, and a backup that would be brought in is refused with the reason.
      {
        reset();
        const { context, page, errors } = await open(width, locale, "{broken");
        try {
          await page.goto(address, { waitUntil: "networkidle" });
          await page.locator("[data-saved-empty]").waitFor();
          await page.locator("[data-saved-device] input[type=file]").setInputFiles({
            name: "b.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify({ version: 1, starred: seeded().slice(0, 2), read: [] })),
          });
          await expect(said(page)).toHaveText(storeMessage("已有收藏数据无法读取，为避免覆盖，这次没有导入。", locale));
          assert.equal(await page.evaluate(() => localStorage.getItem("amp-starred-items")), "{broken");
          assert.deepEqual(errors, []);
        } finally {
          await context.close();
        }
      }
    }
});

test("near the limit the page says how much of it is used, and not before", { timeout: 60_000 }, async () => {
  reset();
  const many: Ref[] = Array.from({ length: 412 }, (_, i) => ({ type: "item", id: `news${i}`, savedAt: "2026-01-01T00:00:00.000Z" }));
  for (const width of [390, 1440]) {
    const { context, page } = await open(width, "zh", many);
    try {
      await page.goto(`${webs.new.origin}${pathOf("zh")}`, { waitUntil: "networkidle" });
      if (width === 1440) await page.getByRole("button", { name: savedWords("zh").backup, exact: true }).click();
      const count = page.locator("[data-saved-count]:visible");
      await expect(count).toHaveText("412 / 500");
      assert.equal(await count.locator("[data-saved-ring]").getAttribute("stroke-dashoffset"), ringOffset(412, 500, 2 * Math.PI * 26).toFixed(1));
    } finally {
      await context.close();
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
    // It opens on what is tracked; the articles are one press away.
    await page.goto(`${webs.new.origin}/starred`, { waitUntil: "networkidle" });
    await page.locator("[data-board]").waitFor();
    const tracked = { links: await links(), text: await page.locator("[data-saved]").innerText() };
    await page.getByRole("link", { name: trackingWords("zh").articles }).click();
    await settled(page);
    assert.deepEqual([...tracked.links, ...(await links())].sort(), old);
    const now = tracked.text + (await page.locator("[data-saved]").innerText());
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
