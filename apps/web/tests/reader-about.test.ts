// The rewritten /about page (TASK-0943) on the production builds, with a synthetic read-only API: the headline and the
// operator's paragraph, the four figures with the last day's counts, the picture of the flow for the screen's width,
// the past 24 hours drawn hour by hour exactly as published, the latest picks, the names being followed, contact,
// the takedown note and the rules. Figures are read again without loading the page; the picks move by themselves
// only for a reader who has not asked for less motion. Chinese and /en, 1440 and 390 wide, and the states with
// little to show, with figures that cannot be read and with site information that cannot be read.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { SiteInformation, SiteStats } from "@amp/contracts/http/public";
import { beadUnit, count, hourColumns, sourceNames } from "../reader/about/hours.ts";
import { aboutWords } from "../reader/about/words.ts";
import { fill, wordsFor } from "../reader/i18n/locale.ts";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

// ── What the synthetic API publishes ─────────────────────────────────────────────────────────────────────────────
const NOW = Date.UTC(2026, 11, 8, 3, 30);
const hoursOf = (collected: number[], selected: number[]) =>
  collected.map((value, index) => ({ start: new Date(NOW - (24 - index) * 3600_000).toISOString(), collected: value, selected: selected[index]! }));
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
// A busy day: an hour of 240 (ten to a bead), empty hours, an hour with a pick and nothing found, and a newest hour.
const BUSY = {
  collected: [0, 0, 3, 0, 12, 137, 240, 96, 51, 18, 7, 0, 0, 1, 64, 120, 88, 33, 9, 4, 0, 2, 15, 6],
  selected: [0, 0, 0, 2, 0, 5, 12, 1, 0, 0, 0, 0, 0, 0, 3, 0, 1, 0, 0, 0, 0, 0, 0, 1],
};
// A quiet day: never more than seven in an hour, so one bead is one piece of news.
const QUIET = {
  collected: [0, 1, 0, 0, 2, 7, 3, 0, 0, 0, 1, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 1],
  selected: [0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
};
const SOURCES = [
  ...Array.from({ length: 28 }, (_, index) => ({ name: `合成来源${index + 1} · 官方动态`, kind: "web_list", heatOnly: false })),
  { name: "合成来源1 · 公告", kind: "rss", heatOnly: false },
  { name: "Synthetic Weekly", kind: "rss", heatOnly: false },
  { name: "一个名字长到放不进一枚标签里的合成来源机构", kind: "rss", heatOnly: false },
];
const LATEST = Array.from({ length: 5 }, (_, index) => ({
  id: `pick${index + 1}`,
  title: `合成精选标题第 ${index + 1} 条`,
  source: `合成媒体${index + 1} · 要闻`,
}));
const FULL = SiteStats.parse({
  sources: 2318,
  sourceKinds: { rss: 800, web_list: 1518 },
  heatOnlySources: 0,
  items: 1264208,
  selected: 58412,
  dailies: 1436,
  day: { collected: sum(BUSY.collected), selected: sum(BUSY.selected) },
  hours: hoursOf(BUSY.collected, BUSY.selected),
  sampleSources: SOURCES,
  latest: LATEST,
});
const QUIET_DAY = SiteStats.parse({
  ...FULL,
  sources: 3,
  items: 87,
  selected: 9,
  dailies: 2,
  day: { collected: sum(QUIET.collected), selected: sum(QUIET.selected) },
  hours: hoursOf(QUIET.collected, QUIET.selected),
  sampleSources: SOURCES.slice(0, 3),
  latest: LATEST.slice(0, 2),
});
// What an API from before this change answers, on a site that has nothing yet.
const BARE = SiteStats.parse({ sources: 0, sourceKinds: {}, heatOnlySources: 0, items: 0, selected: 0, dailies: 0, day: { collected: 0, selected: 0 } });
const INFORMATION = SiteInformation.parse({
  about: "合成的网站介绍：第一段。\n第二段。",
  contactEmail: "contact@source.invalid",
  contactPage: "https://source.invalid/contact",
  metalLinks: [],
  revision: 3,
  updatedAt: "2026-12-01T00:00:00Z",
});
const LICENCE = "合成许可证 31120170006";

const state = { stats: FULL as SiteStats | null, information: INFORMATION as typeof INFORMATION | null };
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
  const failed = () => {
    res.statusCode = 500;
    send({ code: "internal" });
  };
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: LICENCE } });
  if (url.pathname === "/api/site/content-version") return send({ version: "about", withdrawalVersion: "about" });
  if (url.pathname === "/api/site/jurisdictions") return send([]);
  if (url.pathname === "/api/site/stats") return state.stats ? send(state.stats) : failed();
  if (url.pathname === "/api/site/information") return state.information ? send(state.information) : failed();
  res.statusCode = 404;
  send({ code: "not_found", message: "not found", request_id: "fixture" });
});

type Web = { origin: string; stop: () => Promise<void> };
async function startWeb(impl: "old" | "new"): Promise<Web> {
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "reader-about-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: base,
      PRIVATE_API_BASE_URL: base,
      READER_IMPL: impl,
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
  webs = { old: await startWeb("old"), new: await startWeb("new") };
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

async function open(width: number, locale: "zh" | "en", reducedMotion: "reduce" | "no-preference" = "reduce", touch = false) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale: locale === "zh" ? "zh-CN" : "en-US",
    timezoneId: "Asia/Shanghai",
    reducedMotion,
    hasTouch: touch,
    isMobile: touch,
  });
  const blocked = await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  return { context, page, errors, blocked };
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const textOf = async (page: Page, selector: string) => flat(await page.locator(selector).first().innerText());
const pathOf = (locale: "zh" | "en", path = "/about") => (locale === "zh" ? path : `/en${path === "/" ? "" : path}`);
const hrefs = (page: Page, selector: string) => page.locator(selector).evaluateAll((links) => links.map((link) => link.getAttribute("href")));
const shown = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((nodes) => nodes.filter((node) => (node as HTMLElement).getClientRects().length > 0).length);

for (const width of [1440, 390])
  for (const locale of ["zh", "en"] as const)
    test(`the figures, the day hour by hour, the picks and the sources read as published (${locale}, ${width}px)`, { timeout: 90_000 }, async () => {
      state.stats = FULL;
      state.information = INFORMATION;
      const words = aboutWords(locale);
      const { context, page, errors, blocked } = await open(width, locale);
      try {
        const response = await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        // The headline keeps the site's line, and the operator's paragraph follows it as written.
        assert.equal(await textOf(page, "[data-page-title]"), flat(words.headline.join(" ")));
        assert.ok((await page.locator("[data-about] header").innerText()).includes(INFORMATION.about!), "the paragraph, with its line break");

        // The four figures, whole, with the last day's counts beside the two that have them.
        const figures = Object.fromEntries(
          await page
            .locator("[data-figure]")
            .evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-figure"), (node as HTMLElement).innerText.replace(/\s+/g, " ").trim()])),
        ) as Record<string, string>;
        const figure = (label: string, value: number, unit: string, rest: string) => flat(`${label} ${count(value)} ${unit} ${rest}`);
        assert.deepEqual(figures, {
          sources: figure(words.sources, 2318, words.sourcesUnit, words.sourceKinds),
          items: figure(words.items, 1264208, words.itemsUnit, fill(words.lastDay, { count: "906" })),
          selected: figure(words.selected, 58412, words.selectedUnit, fill(words.lastDay, { count: "25" })),
          dailies: figure(words.dailies, 1436, words.dailiesUnit, words.readDaily),
        });
        assert.equal(FULL.day.collected, 906);
        assert.equal(FULL.day.selected, 25);
        assert.deepEqual(await hrefs(page, '[data-figure="dailies"] a'), [pathOf(locale, "/daily")]);
        // One picture of the flow for this width; a reader who cannot see it is told what it shows.
        assert.equal(await shown(page, '[data-flow="fh"]'), width >= 961 ? 1 : 0);
        assert.equal(await shown(page, '[data-flow="fv"]'), width >= 961 ? 0 : 1);
        assert.ok((await page.locator("[data-about-how]").textContent())!.includes(words.flowText));

        // The past 24 hours: one column per hour, oldest first, carrying the published counts; ten to a bead on this
        // day, so every column's beads and gold beads are the counts in tens (at least one for any).
        const unit = beadUnit(FULL.hours!);
        assert.equal(unit, 10);
        const columns = await page.locator("[data-hour]").evaluateAll((nodes) =>
          nodes.map((node) => ({
            ago: Number(node.getAttribute("data-hour")),
            collected: Number(node.getAttribute("data-collected")),
            selected: Number(node.getAttribute("data-selected")),
            beads: node.querySelectorAll("[data-bead]").length,
            gold: node.querySelectorAll('[data-bead="gold"]').length,
            title: node.getAttribute("title"),
            label: (node.lastElementChild as HTMLElement).innerText.trim(),
            labelShown: getComputedStyle(node.lastElementChild!).visibility === "visible",
          })),
        );
        const expected = hourColumns(FULL.hours!, unit);
        assert.deepEqual(
          columns.map((column) => [column.ago, column.collected, column.selected, column.beads, column.gold]),
          expected.map((column, index) => [24 - index, BUSY.collected[index], BUSY.selected[index], column.beads, column.gold]),
        );
        assert.deepEqual(
          columns.map((column) => column.beads),
          [0, 0, 1, 1, 1, 14, 24, 10, 5, 2, 1, 0, 0, 1, 6, 12, 9, 3, 1, 1, 0, 1, 2, 1],
        );
        assert.deepEqual(
          columns.map((column) => column.gold),
          [0, 0, 0, 1, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1],
        );
        assert.equal(columns[6]!.title, fill(words.hourDetail, { when: fill(words.hoursAgo, { hours: 18 }), collected: "240", selected: "12" }));
        assert.equal(columns[23]!.title, fill(words.hourDetail, { when: words.lastHour, collected: "6", selected: "1" }));
        const ago = (hours: number) => fill(words.hoursAgo, { hours });
        assert.deepEqual(
          columns.filter((column) => column.label && column.labelShown).map((column) => column.label),
          width >= 961 ? [ago(24), ago(18), ago(12), ago(6), words.now] : [ago(24), ago(12), words.now],
        );
        const hours = await textOf(page, "[data-about-hours]");
        for (const part of [
          words.hoursTitle,
          fill(words.collected, { count: "906" }),
          fill(words.picked, { count: "25" }),
          fill(words.beadUnit, { count: "10" }),
        ])
          assert.ok(hours.includes(part), `${part}: ${hours}`);
        assert.equal(
          await page.locator("[data-about-hours] [role=img]").getAttribute("aria-label"),
          fill(words.hoursLabel, { collected: "906", selected: "25" }),
        );
        // Every bead is inside its card: a tall hour does not run out of the top.
        const card = (await page.locator("[data-about-hours]").boundingBox())!;
        for (const bead of [page.locator('[data-hour="18"] [data-bead]').last(), page.locator('[data-hour="1"] [data-bead]').first()]) {
          const box = (await bead.boundingBox())!;
          assert.ok(box.y > card.y + 40 && box.y + box.height < card.y + card.height && box.x > card.x && box.x + box.width < card.x + card.width);
        }

        // The latest picks, newest first, each a link to its article; “all” goes to the picks.
        assert.equal(await textOf(page, "#about-picks"), words.picksTitle);
        assert.deepEqual(
          await hrefs(page, "[data-about-picks] li:not([aria-hidden]) a"),
          LATEST.map((pick) => pathOf(locale, `/items/${pick.id}`)),
        );
        const picks = await textOf(page, "[data-about-picks]");
        for (const pick of LATEST.slice(0, 3)) assert.ok(picks.includes(pick.title) && picks.includes(pick.source.split(" · ")[0]!), pick.title);
        assert.deepEqual(await hrefs(page, "[data-about-picks] > div:first-child a"), [pathOf(locale, "/")]);
        // Less motion was asked for: the list does not move by itself, has no copies, and is scrolled by hand.
        assert.equal(await shown(page, "[data-about-picks] li"), LATEST.length);
        await page.waitForFunction(() => getComputedStyle(document.querySelector("[data-picks-at]")!.parentElement!).overflowY === "auto");
        assert.equal(await page.locator("[data-picks-at]").getAttribute("data-picks-at"), "0");

        // Who is being followed: the total, and each sampled source's own name once.
        const names = sourceNames(SOURCES);
        assert.equal(names.length, 29);
        const tracking = await textOf(page, "[data-about-tracking]");
        assert.ok(tracking.includes(words.trackingTitle) && tracking.includes(fill(words.trackingCount, { count: "2,318" })), tracking);
        assert.deepEqual(
          await page
            .locator("[data-about-tracking] ul:not([aria-hidden]) li")
            .evaluateAll((chips) => chips.map((chip) => (chip as HTMLElement).innerText.trim())),
          names,
        );
        assert.ok(!tracking.includes("放不进一枚标签"), "a name too long for a chip is left to the count");

        // Contact, the takedown note with its way to the feedback page, the rules, and the licence number.
        assert.deepEqual(await hrefs(page, "[data-about-contact] a"), [`mailto:${INFORMATION.contactEmail}`, INFORMATION.contactPage]);
        const outside = page.locator(`[data-about-contact] a[href="${INFORMATION.contactPage}"]`);
        assert.equal(await outside.getAttribute("target"), "_blank");
        assert.equal(await outside.getAttribute("rel"), "noopener noreferrer");
        const foot = await textOf(page, "[data-about-foot]");
        assert.ok(foot.includes(flat(`${words.copyright}${words.feedbackPage}${words.copyrightEnd}`)), foot);
        const footLinks = (await hrefs(page, "[data-about-foot] a")) as string[];
        assert.equal(footLinks.length, 3);
        assert.match(footLinks[0]!, new RegExp(`^${pathOf(locale, "/feedback")}(\\?|$)`));
        assert.deepEqual(footLinks.slice(1), [pathOf(locale, "/terms"), pathOf(locale, "/privacy")]);
        assert.ok((await page.locator("body").innerText()).includes(LICENCE), "the licence number is on the page");
        assert.ok(!(await page.locator("[data-about]").innerText()).includes("实时更新"));

        // Nothing runs off the side, and every link in the cards is tall enough for a finger.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scroll");
        for (const link of await page.locator("[data-about-how] a, [data-about-picks] a, [data-about-contact] a").locator("visible=true").all())
          assert.ok((await link.boundingBox())!.height >= 44, await link.innerText());
        assert.deepEqual(errors, []);
        assert.deepEqual(blocked, []);
      } finally {
        await context.close();
      }
    });

test("the figures are read again without loading the page, and only what changed moves", { timeout: 60_000 }, async () => {
  state.stats = FULL;
  state.information = INFORMATION;
  const { context, page, errors } = await open(1440, "zh");
  try {
    await page.goto(`${webs.new.origin}/about`, { waitUntil: "networkidle" });
    await page.evaluate(() => {
      (window as unknown as { kept: boolean }).kept = true;
      for (const node of document.querySelectorAll("[data-figure-value], [data-bead]")) (node as unknown as { kept: boolean }).kept = true;
    });
    // One more piece of news arrived in the newest hour and was picked; one more source is followed.
    const collected = BUSY.collected.with(23, 16);
    const selected = BUSY.selected.with(23, 2);
    state.stats = SiteStats.parse({
      ...FULL,
      sources: 2319,
      items: 1264218,
      selected: 58413,
      day: { collected: sum(collected), selected: sum(selected) },
      hours: hoursOf(collected, selected),
      latest: [{ id: "pick0", title: "合成精选标题新到的一条", source: "合成媒体0" }, ...LATEST.slice(0, 4)],
    });
    // Coming back to the page reads the figures at once (the 30-second round does the same while it is watched).
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => textOf(page, '[data-figure="items"] [data-figure-value]')).toBe("1,264,218");
    assert.equal(await textOf(page, '[data-figure="sources"] [data-figure-value]'), "2,319");
    assert.equal(await textOf(page, '[data-figure="selected"] [data-figure-value]'), "58,413");
    assert.ok((await textOf(page, '[data-figure="items"]')).includes("+916"));
    assert.ok((await textOf(page, '[data-figure="selected"]')).includes("+26"));
    assert.ok(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept), "the page was not loaded again");
    const kept = (selector: string) => page.locator(selector).evaluateAll((nodes) => nodes.map((node) => !!(node as unknown as { kept?: boolean }).kept));
    // A figure that changed is a new element (it rises in); one that did not is the same element, untouched.
    assert.deepEqual(await kept("[data-figure-value]"), [false, false, false, true]);
    // The newest hour gained a bead; the beads that were there stayed where they were.
    assert.deepEqual(await kept('[data-hour="1"] [data-bead]'), [true, false]);
    assert.ok((await kept('[data-hour="18"] [data-bead]')).every(Boolean));
    assert.equal(await page.locator('[data-hour="1"]').getAttribute("data-collected"), "16");
    assert.equal(await page.locator('[data-hour="1"] [data-bead="gold"]').count(), 1);
    assert.equal((await hrefs(page, "[data-about-picks] li:not([aria-hidden]) a"))[0], "/items/pick0");
    assert.deepEqual(errors, []);
  } finally {
    state.stats = FULL;
    await context.close();
  }
});

test("the latest picks move up one at a time, start over, and wait for the pointer and the keyboard", { timeout: 90_000 }, async () => {
  state.stats = FULL;
  state.information = INFORMATION;
  const { context, page, errors } = await open(1440, "zh", "no-preference");
  try {
    await page.goto(`${webs.new.origin}/about`, { waitUntil: "networkidle" });
    const at = async () => Number(await page.locator("[data-picks-at]").getAttribute("data-picks-at"));
    const top = () =>
      page.evaluate(() => {
        const box = document.querySelector("[data-picks-at]")!.parentElement!.getBoundingClientRect();
        const first = [...document.querySelectorAll("[data-about-picks] li")].find((row) => Math.abs(row.getBoundingClientRect().top - box.top) < 2);
        return first ? (first as HTMLElement).innerText.replace(/\s+/g, " ").trim() : null;
      });
    await page.mouse.move(5, 5);
    assert.equal(await at(), 0);
    // The first rows are shown again as copies after the last, so the list can go round without jumping back in sight.
    assert.equal(await page.locator("[data-about-picks] li").count(), LATEST.length + 3);
    assert.equal(await page.locator("[data-about-picks] li[aria-hidden] a[tabindex='-1']").count(), 3);
    await expect.poll(at, { timeout: 9000 }).toBe(1);
    await expect.poll(top, { timeout: 3000 }).toContain(LATEST[1]!.title);
    // Read again with nothing new above, it goes on from where it is.
    state.stats = SiteStats.parse({ ...FULL, items: 1264210, latest: LATEST });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => textOf(page, '[data-figure="items"] [data-figure-value]')).toBe("1,264,210");
    // By way of the first it would take three steps or more.
    await expect.poll(at, { timeout: 8000 }).toBe((await at()) + 1);
    // Under the pointer it waits.
    await page.locator("[data-about-picks] h2").hover();
    const held = await at();
    await page.waitForTimeout(5000);
    assert.equal(await at(), held);
    // What came in meanwhile does not take the place of what the pointer is on.
    state.stats = SiteStats.parse({ ...FULL, items: 1264209, latest: [{ id: "pick0", title: "合成精选标题新到的一条", source: "合成媒体0" }, ...LATEST] });
    const read = await top();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => textOf(page, '[data-figure="items"] [data-figure-value]')).toBe("1,264,209");
    assert.equal(await top(), read);
    // Once it is left, the new one is what comes next.
    await page.mouse.move(5, 5);
    await expect.poll(top, { timeout: 6000 }).toContain("合成精选标题新到的一条");
    state.stats = FULL;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => textOf(page, '[data-figure="items"] [data-figure-value]')).toBe("1,264,208");
    // A link reached by keyboard comes to the top of the list.
    await page.mouse.move(5, 5);
    await page.locator('[data-about-picks] a[href="/items/pick5"]').focus();
    await expect.poll(at).toBe(4);
    await expect.poll(top, { timeout: 3000 }).toContain(LATEST[4]!.title);
    // Left alone again it goes on, past the last pick and back to the first.
    await page.locator("[data-about-picks] h2").click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(5, 5);
    await expect.poll(at, { timeout: 15_000, intervals: [100] }).toBe(0);
    await expect.poll(top, { timeout: 3000 }).toContain(LATEST[0]!.title);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a finger that comes down on the latest picks moves the page, not the picks", { timeout: 60_000 }, async () => {
  state.stats = FULL;
  state.information = INFORMATION;
  const { context, page, errors } = await open(390, "zh", "no-preference", true);
  try {
    await page.goto(`${webs.new.origin}/about`, { waitUntil: "networkidle" });
    const box = page.locator("[data-picks-at]").locator("..");
    await box.evaluate((it) => window.scrollBy({ top: it.getBoundingClientRect().top - 550, behavior: "instant" }));
    const [stood, { x, y }] = [await page.evaluate(() => scrollY), (await box.boundingBox())!];
    const finger = await context.newCDPSession(page);
    const put = (type: "touchStart" | "touchMove", up: number) =>
      finger.send("Input.dispatchTouchEvent", { type, touchPoints: [{ x: x + 100, y: y + 200 - up }] });
    await put("touchStart", 0);
    for (let up = 15; up <= 150; up += 15) await put("touchMove", up);
    await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(stood + 100);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("the old page's figures, paragraph and contact are all on the new page", { timeout: 60_000 }, async () => {
  state.stats = FULL;
  state.information = INFORMATION;
  // The English old page writes figures whole, as the new page does in both languages.
  const { context, page, errors } = await open(1440, "en");
  try {
    await page.goto(`${webs.old.origin}/en/about`, { waitUntil: "networkidle" });
    const old = flat(await page.locator("main").innerText());
    await page.goto(`${webs.new.origin}/en/about`, { waitUntil: "networkidle" });
    const now = flat(await page.locator("[data-about]").innerText());
    for (const part of ["2,318", "1,264,208", "58,412", "1,436", "906", flat(INFORMATION.about!), INFORMATION.contactEmail!, ...aboutWords("en").headline])
      assert.ok(old.includes(part) && now.includes(part), `${part}\nold: ${old}\nnew: ${now}`);
    for (const page_ of [webs.old.origin, webs.new.origin]) {
      const html = await (await fetch(`${page_}/en/about`)).text();
      assert.ok(html.includes(LICENCE), "the licence number");
      for (const address of ['href="/en/terms"', 'href="/en/privacy"', 'href="/en/daily"', INFORMATION.contactPage!])
        assert.ok(html.includes(address), address);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a quiet day, a site with nothing yet, and reads that fail each show what there is and say what is missing", { timeout: 90_000 }, async () => {
  for (const width of [1440, 390])
    for (const locale of ["zh", "en"] as const) {
      const words = aboutWords(locale);
      const address = `${webs.new.origin}${pathOf(locale)}`;
      const { context, page, errors } = await open(width, locale);
      try {
        // A quiet day: one bead is one piece of news, so no scale is named; two picks do not roll; three names sit still.
        state.stats = QUIET_DAY;
        state.information = INFORMATION;
        await page.goto(address, { waitUntil: "networkidle" });
        assert.equal(await page.locator("[data-bead-unit]").count(), 0);
        assert.deepEqual(
          await page.locator("[data-hour]").evaluateAll((nodes) => nodes.map((node) => node.querySelectorAll("[data-bead]").length)),
          QUIET.collected,
        );
        assert.deepEqual(
          await page.locator("[data-hour]").evaluateAll((nodes) => nodes.map((node) => node.querySelectorAll('[data-bead="gold"]').length)),
          QUIET.selected,
        );
        assert.equal(await page.locator("[data-about-picks] li").count(), 2);
        assert.equal(await page.locator("[data-about-tracking] .marquee").count(), 0);
        assert.deepEqual(await page.locator("[data-about-tracking] li").evaluateAll((chips) => chips.map((chip) => (chip as HTMLElement).innerText.trim())), [
          "合成来源1",
          "合成来源2",
          "合成来源3",
        ]);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

        // Nothing yet, from an API that does not publish the hours: zeros, no chart, no picks, and the line about sources.
        state.stats = BARE;
        await page.goto(address, { waitUntil: "networkidle" });
        assert.deepEqual(await page.locator("[data-figure-value]").allInnerTexts(), ["0", "0", "0", "0"]);
        assert.equal(await page.locator("[data-about-hours], [data-about-picks], [data-bead]").count(), 0);
        assert.ok((await textOf(page, "[data-about-tracking]")).includes(words.noSources));

        // The figures cannot be read: the page says so, shows none, keeps the rest, and reads again on request.
        state.stats = null;
        const response = await page.goto(address, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        assert.doesNotMatch(response?.headers()["cache-control"] ?? "", /s-maxage/, "a page missing a part is not kept");
        const failed = await textOf(page, "[data-about]");
        assert.ok(failed.includes(words.statsUnavailable) && failed.includes(flat(INFORMATION.about!)) && failed.includes(INFORMATION.contactEmail!), failed);
        assert.equal(await page.locator("[data-figure], [data-about-hours], [data-about-picks], [data-about-tracking], [data-flow]").count(), 0);
        state.stats = FULL;
        await page.getByRole("link", { name: wordsFor(locale).retry, exact: true }).click();
        await expect.poll(() => page.locator("[data-figure]").count()).toBe(4);
        assert.equal(await page.locator("[data-about-unavailable]").count(), 0);

        // The site information cannot be read: the figures stand, the paragraph and contact are not made up.
        state.information = null;
        await page.goto(address, { waitUntil: "networkidle" });
        const partial = await textOf(page, "[data-about]");
        assert.ok(partial.includes(words.infoUnavailable) && partial.includes("1,264,208"), partial);
        assert.equal(await page.locator("[data-about-contact]").count(), 0);
        assert.ok(!partial.includes("合成的网站介绍"));
        // No paragraph and no contact set: neither a blank nor a notice.
        state.information = SiteInformation.parse({ ...INFORMATION, about: "", contactEmail: null, contactPage: null });
        await page.goto(address, { waitUntil: "networkidle" });
        assert.equal(await page.locator("[data-about] header p, [data-about-contact]").count(), 0);
        assert.deepEqual(errors, []);
      } finally {
        state.stats = FULL;
        state.information = INFORMATION;
        await context.close();
      }
    }
});

test("the page tells search engines and the cache what it is, as the old page does", async () => {
  state.stats = FULL;
  state.information = INFORMATION;
  for (const path of ["/about", "/en/about"]) {
    const response = await fetch(`${webs.new.origin}${path}`);
    assert.equal(response.status, 200);
    const old = await fetch(`${webs.old.origin}${path}`);
    assert.equal(response.headers.get("cache-control"), old.headers.get("cache-control"));
    const html = await response.text();
    const oldHtml = await old.text();
    const head = (text: string) =>
      (
        text
          .slice(0, text.indexOf("</head>"))
          .match(/<title>.*?<\/title>|<meta name="description"[^>]*>|<meta property="og:image"[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>/g) ?? []
      ).sort();
    assert.deepEqual(head(html), head(oldHtml), "the same title, description, picture and addresses as the old page");
    const ld = (text: string) => JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(text)![1]!);
    assert.deepEqual(ld(html), ld(oldHtml), "the same organisation record");
    // The figures and the day are in the document as sent: a reader without scripts, and a crawler, see them.
    for (const part of ["1,264,208", "58,412", 'data-collected="240"', "合成精选标题第 1 条", "合成来源28"]) assert.ok(html.includes(part), part);
  }
});
