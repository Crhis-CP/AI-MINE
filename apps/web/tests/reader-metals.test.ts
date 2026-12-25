// The rewritten /metals page (TASK-0941) on the production builds, with a synthetic read-only API: the list of metals
// with each one's leading price, and the chosen metal's price, trend and other quotes beside it (under its row on a
// phone). Every price, unit, period, change, conversion, mark, source and note the old page shows is on the new one;
// the trend reads back the published price of every period under the pointer and from the keyboard; choosing a metal,
// a quote or a range changes the address and reads nothing again. Chinese and /en, 1440 and 390 wide, and the states
// with no prices and with prices that cannot be read.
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
import { MetalPrices } from "@amp/contracts/http/public";
import { wordsFor } from "../reader/i18n/locale.ts";
import { chartGeometry, priceText, rangeStats, trendPoints, trendRanges, trendWindow } from "../reader/metals/quotes.ts";
import { metalWords } from "../reader/metals/words.ts";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

// ── What the synthetic API publishes ─────────────────────────────────────────────────────────────────────────────
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const zhDay = (date: string) => `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
const day = (date: string) => ({ start: date, end: date, label: zhDay(date) });
const month = (year: number, m: number) => ({
  start: `${year}-${String(m).padStart(2, "0")}-01`,
  end: iso(Date.UTC(year, m, 0)),
  label: `${year}年${m}月`,
});
/** Sixty working days of a daily price ending Monday 2026-12-07: weekends are missing, as officially published. */
const DAILY = (() => {
  const out: Array<{ period: ReturnType<typeof day>; value: string }> = [];
  for (let at = Date.UTC(2026, 11, 7); out.length < 60; at -= 86400_000) {
    const weekday = new Date(at).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const k = out.length;
    // The latest is 12075.50; earlier ones wander, with one spike and two equal neighbours.
    const value =
      k === 0 ? "12075.50" : k === 17 ? "14850.00" : k === 30 || k === 31 ? "11700.25" : (12000 + ((k * 137) % 900) - k * 4 + (k % 4) * 0.25).toFixed(2);
    out.push({ period: day(iso(at)), value });
  }
  return out.reverse();
})();
const MONTHLY = Array.from({ length: 14 }, (_, index) => {
  const at = new Date(Date.UTC(2025, 9 + index, 1));
  return { period: month(at.getUTCFullYear(), at.getUTCMonth() + 1), value: (3300 + index * 53.01 + (index % 3) * 20).toFixed(2) };
});
const TEN_DAY = [
  { period: { start: "2026-09-21", end: "2026-09-30", label: "2026年9月下旬" }, value: "99800.0" },
  { period: { start: "2026-10-11", end: "2026-10-20", label: "2026年10月中旬" }, value: "98120.5" },
  { period: { start: "2026-10-21", end: "2026-10-31", label: "2026年10月下旬" }, value: "97500.0" },
  { period: { start: "2026-11-01", end: "2026-11-10", label: "2026年11月上旬" }, value: "97010.2" },
  { period: { start: "2026-11-11", end: "2026-11-20", label: "2026年11月中旬" }, value: "96900.0" },
  { period: { start: "2026-11-21", end: "2026-11-30", label: "2026年11月下旬" }, value: "96643.3" },
];
const parity = (date: string) => ({ source: "safe", name: "人民币汇率中间价", date, label: zhDay(date) });
const quote = (
  key: string,
  source: string,
  title: string,
  value: string | null,
  unit: string,
  currency: "CNY" | "USD",
  more: Record<string, unknown> = {},
) => ({
  key,
  source,
  title,
  spec: null,
  footnote: null,
  value,
  unit,
  currency,
  decimals: null,
  period: null,
  change: null,
  ...more,
});
const PRICES = MetalPrices.parse({
  generatedAt: "2026-12-08T03:00:00Z",
  intro: "合成导语：官方机构定期发布的价格。",
  latest: [
    { tag: "日", label: "12月7日", stale: false, extras: [] },
    { tag: "周", label: "11月27日", stale: true, extras: [] },
    { tag: "旬", label: "11月下旬", stale: false, extras: [] },
    { tag: "月", label: "11月", stale: false, extras: [] },
  ],
  sources: [
    ...[
      ["cochilco", "合成日源", "日", "fresh"],
      ["mofcom", "合成周源", "周", "stale"],
      ["nbs", "合成旬源", "旬", "fresh"],
      ["worldbank", "合成月源", "月", "fresh"],
      ["safe", "合成汇率源", "日", "fresh"],
    ].map(([key, name, tag, status]) => ({
      key,
      name,
      tag,
      status,
      latest: { label: "2026年12月7日", release: { label: `${name}发布页`, url: `https://source.invalid/${key}`, date: null } },
    })),
    { key: "quiet", name: "合成停发源", tag: "日", status: "empty", latest: null },
  ],
  metals: [
    {
      key: "cobalt",
      name: "钴",
      quotes: [quote("wb.cobalt", "worldbank", "国际 · 合成月均价", "33250", "美元/吨", "USD", { period: month(2026, 11) })],
    },
    {
      key: "copper",
      name: "铜",
      quotes: [
        quote("mofcom.copper", "mofcom", "国内 · 合成铜", "94700", "元/吨", "CNY", {
          period: day("2026-11-27"),
          change: { percent: "-9.7", previous: { value: "104870", period: day("2026-11-20") } },
          converted: { value: "13390", unit: "美元/吨", currency: "USD", rate: parity("2026-11-27") },
        }),
        quote("cochilco.copper", "cochilco", "国际 · 合成现货价", DAILY.at(-1)!.value, "美元/吨", "USD", {
          footnote: 2,
          spec: "合成规格：A 级阴极铜",
          period: DAILY.at(-1)!.period,
          change: { percent: "-0.3", previous: DAILY.at(-2)! },
          history: DAILY,
        }),
        quote("nbs.copper", "nbs", "国内 · 合成电解铜", TEN_DAY.at(-1)!.value, "元/吨", "CNY", {
          period: TEN_DAY.at(-1)!.period,
          change: { percent: "-0.3", previous: TEN_DAY.at(-2)! },
          converted: { value: "13651", unit: "美元/吨", currency: "USD", rate: parity("2026-11-30") },
          history: TEN_DAY,
        }),
        quote("quiet.copper", "quiet", "国际 · 合成停发价", null, "美元/吨", "USD"),
      ],
    },
    {
      key: "gold",
      name: "金",
      quotes: [
        quote("wb.gold", "worldbank", "国际 · 合成月均价", MONTHLY.at(-1)!.value, "美元/盎司", "USD", {
          decimals: 1,
          period: MONTHLY.at(-1)!.period,
          change: { percent: "2.4", previous: MONTHLY.at(-2)! },
          history: MONTHLY,
        }),
      ],
    },
    {
      key: "nickel",
      name: "镍",
      quotes: [
        quote("cochilco.nickel", "cochilco", "国际 · 合成现货价", "15270.00", "美元/吨", "USD", {
          footnote: 1,
          period: day("2026-12-04"),
          change: { percent: "0.0", previous: { value: "15270.00", period: day("2026-12-03") } },
        }),
      ],
    },
    {
      key: "zinc",
      name: "锌",
      quotes: [quote("mofcom.zinc", "mofcom", "国内 · 合成锌", "22500", "元/吨", "CNY", { period: day("2026-11-27"), converted: null })],
    },
  ],
  notes: [
    { ref: 1, text: "待下期确认：合成的暂缓说明。", link: null },
    { ref: 2, text: "合成脚注，摘自{link}的日报。", link: { name: "合成日报", url: "https://source.invalid/daily" } },
    { ref: null, text: "合成月源的数据按 {link} 许可使用。", link: { name: "CC BY 4.0", url: "https://source.invalid/licence" } },
    { ref: null, text: "合成的普通说明。", link: null },
  ],
  officialLinks: [{ name: "合成入口", note: "合成入口说明", url: "https://source.invalid/official" }],
});
type Prices = typeof PRICES;
/** Four hundred days of a daily gold price with two decimals: last year's days keep their year, the longest reading there is. */
const LONG_DAILY = Array.from({ length: 400 }, (_, index) => ({
  period: day(iso(Date.UTC(2026, 11, 7) - (399 - index) * 86400_000)),
  value: (10000.12 + index).toFixed(2),
}));
const LONG = MetalPrices.parse({
  ...PRICES,
  metals: PRICES.metals.map((metal) =>
    metal.key === "gold"
      ? {
          ...metal,
          quotes: [
            quote("cochilco.gold", "cochilco", "国际 · 合成金价", LONG_DAILY.at(-1)!.value, "美元/盎司", "USD", {
              decimals: 2,
              period: LONG_DAILY.at(-1)!.period,
              change: { percent: "0.0", previous: LONG_DAILY.at(-2)! },
              history: LONG_DAILY,
            }),
          ],
        }
      : metal,
  ),
});
const EMPTY = MetalPrices.parse({
  ...PRICES,
  latest: [{ tag: "日", label: null, stale: false, extras: [] }],
  sources: [{ key: "quiet", name: "合成停发源", tag: "日", status: "empty", latest: null }],
  metals: [{ key: "copper", name: "铜", quotes: [quote("quiet.copper", "quiet", "国际 · 合成停发价", null, "美元/吨", "USD")] }],
  notes: [{ ref: null, text: "合成的普通说明。", link: null }],
});

const state = { scenario: "prices" as "prices" | "long" | "empty" | "unavailable" };
const reads: string[] = [];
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
  reads.push(url.pathname);
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "metals", withdrawalVersion: "metals" });
  if (url.pathname === "/api/site/jurisdictions") return send([]);
  if (url.pathname === "/api/site/metal-prices") {
    if (state.scenario === "unavailable") {
      res.statusCode = 500;
      return send({ code: "internal" });
    }
    return send(state.scenario === "empty" ? EMPTY : state.scenario === "long" ? LONG : PRICES);
  }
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
      AMP_RELEASE: "reader-metals-test",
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

async function open(width: number, locale: "zh" | "en", reducedMotion: "reduce" | "no-preference" = "reduce") {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    locale: locale === "zh" ? "zh-CN" : "en-US",
    timezoneId: "Asia/Shanghai",
    reducedMotion,
  });
  const blocked = await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  return { context, page, errors, blocked, requests };
}
/** Where an element is once it is in view: the pointer can only be moved over what the window shows. */
async function inView(page: Page, selector: string) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  return (await target.boundingBox())!;
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const textOf = async (page: Page, selector: string) => flat(await page.locator(selector).first().innerText());
const short = (label: string) => label.replace(/^2026年/, "");
/** The detail in view: the panel beside the list on a wide screen, the one under the chosen row on a phone. */
const detailOf = (width: number) => (width >= 961 ? "[data-detail-panel]" : "[data-inline-detail]");
const metalOf = (prices: Prices, key: string) => prices.metals.find((metal) => metal.key === key)!;
const quoteOf = (prices: Prices, key: string) => prices.metals.flatMap((metal) => metal.quotes).find((candidate) => candidate.key === key)!;
const CONVERSION = {
  zh: { "mofcom.copper": "约 13,390 美元/吨（按11月27日人民币汇率中间价折算）", "nbs.copper": "约 13,651 美元/吨（按11月30日人民币汇率中间价折算）" },
  en: { "mofcom.copper": "≈ US$13,390/t (RMB central parity of 2026-11-27)", "nbs.copper": "≈ US$13,651/t (RMB central parity of 2026-11-30)" },
} as const;

for (const width of [1440, 390])
  for (const locale of ["zh", "en"] as const)
    test(`the list, the chosen metal and every quote read as published (${locale}, ${width}px)`, { timeout: 90_000 }, async () => {
      state.scenario = "prices";
      const words = metalWords(locale);
      const path = locale === "zh" ? "/metals" : "/en/metals";
      const { context, page, errors, blocked, requests } = await open(width, locale);
      const detail = detailOf(width);
      try {
        const response = await page.goto(`${webs.new.origin}${path}`, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        assert.equal(await textOf(page, "[data-page-title]"), words.title);
        assert.ok((await textOf(page, "[data-metals]")).includes(PRICES.intro));

        // The list: known metals in their groups and the page's order, an unknown one last; each row is the metal's
        // leading quote (the freshest that has a price), exactly as published.
        assert.deepEqual(
          await page
            .locator("[data-metal-group]")
            .evaluateAll((groups) =>
              groups.map((group) => [
                group.getAttribute("data-metal-group"),
                [...group.querySelectorAll("[data-metal]")].map((row) => row.getAttribute("data-metal")),
              ]),
            ),
          [
            ["precious", ["gold"]],
            ["base", ["copper", "zinc", "nickel"]],
            ["other", ["cobalt"]],
          ],
        );
        const LEAD = { gold: "wb.gold", copper: "cochilco.copper", zinc: "mofcom.zinc", nickel: "cochilco.nickel", cobalt: "wb.cobalt" } as const;
        for (const [metal, key] of Object.entries(LEAD)) {
          const lead = quoteOf(PRICES, key);
          const row = `[data-metal="${metal}"] [data-metal-row]`;
          assert.equal(await textOf(page, `${row} [data-metal-name]`), metalOf(PRICES, metal).name);
          assert.equal(await textOf(page, `${row} [data-price]`), priceText(lead.value!, lead.decimals));
          assert.equal(await textOf(page, `${row} [data-period]`), short(lead.period!.label));
          assert.ok((await textOf(page, row)).includes(lead.unit));
        }
        const pill = (metal: string) =>
          page.locator(`[data-metal="${metal}"] [data-metal-row] [data-change]`).locator("visible=true").getAttribute("data-change");
        assert.deepEqual([await pill("gold"), await pill("copper"), await pill("nickel"), await pill("zinc")], ["+2.4%", "−0.3%", "0.0%", "none"]);
        // Words beside the colour: a reader who does not see red and green hears the direction.
        assert.ok((await page.locator('[data-metal="copper"] [data-metal-row]').innerText()).includes(words.down));
        assert.ok((await textOf(page, '[data-metal="nickel"] [data-metal-row]')).includes(words.held), "a held price is marked in the list");
        assert.ok((await textOf(page, '[data-metal="zinc"] [data-metal-row]')).includes(words.behind), "earlier data is marked in the list");
        assert.equal(await page.locator('[data-metal="zinc"] [data-sparkline]').count(), 0, "no trend is drawn where none is published");

        // Before a metal is chosen: the first one beside the list on a wide screen; on a phone the list alone.
        if (width >= 961) assert.equal(await page.locator(`${detail} [data-metal-detail]`).getAttribute("data-metal-detail"), "gold");
        else assert.equal(await page.locator("[data-inline-detail]").count(), 0);
        assert.equal(
          await page
            .locator(width >= 961 ? "[data-inline-detail]" : "[data-detail-panel]")
            .locator("visible=true")
            .count(),
          0,
        );

        // Choosing copper: the address says so and nothing is read again.
        const before = requests.length;
        await page.locator('[data-metal="copper"] [data-metal-row]').click();
        await page.waitForURL((url) => url.searchParams.get("m") === "copper");
        const copper = quoteOf(PRICES, "cochilco.copper");
        await page.locator(`${detail} [data-metal-detail="copper"]`).waitFor();
        assert.equal(await page.locator(`${detail} [data-metal-detail]`).getAttribute("data-quote"), "cochilco.copper");
        assert.equal(await textOf(page, `${detail} [data-quote-title]`), copper.title);
        assert.equal(await textOf(page, `${detail} [data-price]`), "12,075.50");
        const head = await textOf(page, detail);
        for (const part of [copper.unit, "12月7日", "12月4日", copper.spec!, "合成日源", "合成脚注，摘自", "合成日报"])
          assert.ok(head.includes(part), `${part} in: ${head}`);
        assert.equal(await page.locator(`${detail} [data-change]`).first().getAttribute("data-change"), "−0.3%");
        assert.equal(await page.locator(`${detail} [data-quote-info] a[href="https://source.invalid/cochilco"]`).count(), 1);
        if (width < 961) {
          // Under its own row, before the next metal.
          assert.ok(await page.locator('[data-metal="copper"] [data-inline-detail]').isVisible());
          const [rowBox, detailBox, nextBox] = await Promise.all(
            ['[data-metal="copper"] [data-metal-row]', "[data-inline-detail]", '[data-metal="zinc"] [data-metal-row]'].map((selector) =>
              page.locator(selector).boundingBox(),
            ),
          );
          assert.ok(rowBox!.y < detailBox!.y && detailBox!.y + detailBox!.height <= nextBox!.y + 1);
        }

        // The trend: one place per published period; the pointer over a period reads that period's published price.
        const all = trendPoints(copper);
        assert.equal(all.length, 60);
        const plot = page.locator(`${detail} [data-scrub-plot]`);
        const d = (await page.locator(`${detail} [data-trend-line]`).getAttribute("d"))!;
        assert.equal(d.match(/[ML]/g)!.length, all.length, "one vertex per published day");
        assert.doesNotMatch(d, /[CSQTA]/i);
        const geometry = chartGeometry(all, { width: 640, height: 280, top: 16, bottom: 8, left: 0, right: 6 });
        assert.equal(d, geometry.line, "the line in the page is the one the published periods give");
        const box = await inView(page, `${detail} [data-scrub-plot]`);
        const stats = rangeStats(all);
        for (const index of new Set([0, 1, 12, 28, 29, 42, all.indexOf(stats.high), all.indexOf(stats.low), all.length - 2, all.length - 1])) {
          const point = all[index]!;
          await page.mouse.move(box.x + (geometry.marks[index]!.x / 640) * box.width, box.y + box.height / 2);
          assert.equal(await textOf(page, `${detail} [data-scrub-tip]`), `${short(point.label)} · ${priceText(point.raw, null)}`, `period ${index}`);
          // The marker sits on the line at that period, not merely near the pointer. (Polled: with reduced motion
          // the site ends every transition within a frame instead of removing it.)
          const expected = box.y + (geometry.marks[index]!.y / 280) * box.height;
          await expect
            .poll(async () => {
              const at = (await page.locator(`${detail} [data-trend-at]`).boundingBox())!;
              return Math.abs(at.y + at.height / 2 - expected) <= 1;
            }, `marker height at period ${index}`)
            .toBe(true);
        }
        await page.mouse.move(box.x + box.width / 2, box.y - 30);
        await expect(page.locator(`${detail} [data-scrub-tip]`), "the reading goes when the pointer leaves").toHaveCount(0);
        // From the keyboard: period by period.
        await plot.focus();
        await page.keyboard.press("End");
        assert.ok((await textOf(page, `${detail} [data-scrub-tip]`)).endsWith("12,075.50"));
        await page.keyboard.press("ArrowLeft");
        assert.equal(await textOf(page, `${detail} [data-scrub-tip]`), `${short(all.at(-2)!.label)} · ${priceText(all.at(-2)!.raw, null)}`);
        assert.equal(await plot.getAttribute("aria-valuetext"), `${short(all.at(-2)!.label)} ${priceText(all.at(-2)!.raw, null)} ${copper.unit}`);
        await page.keyboard.press("Home");
        assert.equal(await textOf(page, `${detail} [data-scrub-tip]`), `${short(all[0]!.label)} · ${priceText(all[0]!.raw, null)}`);
        await page.keyboard.press("Escape");
        await expect(page.locator(`${detail} [data-scrub-tip]`)).toHaveCount(0);
        // The summary under the trend is of the periods shown.
        const tiles = await page
          .locator(`${detail} [data-trend-stat]`)
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
        assert.ok(tiles[0]!.includes("14,850.00") && tiles[0]!.includes(short(stats.high.label)), tiles[0]);
        assert.ok(tiles[1]!.includes(priceText(stats.low.raw, null)) && tiles[1]!.includes(short(stats.low.label)), tiles[1]);
        assert.ok(tiles[2]!.includes(stats.change!.text), tiles[2]);
        assert.ok((await textOf(page, `${detail} [data-trend-count]`)).includes("60"));

        // A shorter range: the address keeps it, fewer periods are drawn, the summary follows.
        await page.locator(`${detail} [data-ranges] a`).first().click();
        await page.waitForURL((url) => url.searchParams.get("r") === "1m");
        const monthPoints = trendWindow(all, 31);
        await expect.poll(async () => (await page.locator(`${detail} [data-trend-line]`).getAttribute("d"))!.match(/[ML]/g)!.length).toBe(monthPoints.length);
        assert.ok((await textOf(page, `${detail} [data-trend-count]`)).includes(String(monthPoints.length)));
        assert.ok((await textOf(page, `${detail} [data-trend-stat] >> nth=0`)).includes(priceText(rangeStats(monthPoints).high.raw, null)));
        assert.equal(await page.locator(`${detail} [data-ranges] a[aria-current]`).count(), 1);

        // The other quotes of the metal, each as published; opening one makes it the one shown.
        const others = await page.locator(`${detail} [data-other]`).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-other")));
        assert.deepEqual(others, ["mofcom.copper", "nbs.copper", "quiet.copper"]);
        const quiet = await textOf(page, `${detail} [data-other="quiet.copper"]`);
        assert.ok(quiet.includes(words.missing) && quiet.includes("国际 · 合成停发价"), quiet);
        for (const key of ["mofcom.copper", "nbs.copper"] as const)
          assert.ok((await textOf(page, `${detail} [data-other="${key}"]`)).includes(priceText(quoteOf(PRICES, key).value!, null)));
        await page.locator(`${detail} [data-other="nbs.copper"]`).click();
        await page.waitForURL((url) => url.searchParams.get("q") === "nbs.copper");
        await page.locator(`${detail} [data-metal-detail][data-quote="nbs.copper"]`).waitFor();
        assert.equal(await textOf(page, `${detail} [data-price]`), "96,643.3");
        assert.equal(await textOf(page, `${detail} [data-converted]`), CONVERSION[locale]["nbs.copper"]);
        // The range chosen goes with the reader to every quote that has it; the longest is one press away.
        const tenDays = trendPoints(quoteOf(PRICES, "nbs.copper"));
        const lineOf = (points: typeof tenDays) => chartGeometry(points, { width: 640, height: 280, top: 16, bottom: 8, left: 0, right: 6 }).line;
        assert.equal(await page.locator(`${detail} [data-trend-line]`).getAttribute("d"), lineOf(trendWindow(tenDays, 31)));
        await page.locator(`${detail} [data-ranges] a`).last().click();
        await page.waitForURL((url) => !url.searchParams.has("r"));
        // A ten-day price is one value for its ten days: two places per period, flat between them.
        await expect.poll(() => page.locator(`${detail} [data-trend-line]`).getAttribute("d")).toBe(lineOf(tenDays));
        const stepped = lineOf(tenDays);
        assert.equal(stepped.match(/H/g)!.length, TEN_DAY.length);
        const steppedBox = await inView(page, `${detail} [data-scrub-plot]`);
        await page.mouse.move(steppedBox.x + steppedBox.width * 0.02, steppedBox.y + steppedBox.height / 2);
        assert.equal(await textOf(page, `${detail} [data-scrub-tip]`), "9月下旬 · 99,800.0");
        await page.mouse.move(steppedBox.x + steppedBox.width / 2, steppedBox.y - 30);
        await page.locator(`${detail} [data-ranges] a`).first().click();
        await page.waitForURL((url) => url.searchParams.get("r") === "1m");
        await page.locator(`${detail} [data-other="mofcom.copper"]`).click();
        await page.waitForURL((url) => url.searchParams.get("q") === "mofcom.copper");
        await page.locator(`${detail} [data-metal-detail][data-quote="mofcom.copper"]`).waitFor();
        const weekly = await textOf(page, detail);
        for (const part of ["94,700", "元/吨", CONVERSION[locale]["mofcom.copper"], words.behind, words.noTrend, "11月27日", "11月20日"])
          assert.ok(weekly.includes(part), `${part} in: ${weekly}`);
        assert.equal(await page.locator(`${detail} [data-trend-line]`).count(), 0, "one published period draws no line");

        // None of that read the prices again: what is chosen lives in the address.
        assert.deepEqual(
          requests.slice(before).filter((request) => request.endsWith(".data") || request.startsWith("/api/site/metal-prices")),
          [],
        );
        // The range stays chosen, also past a quote that has nothing to draw.
        assert.equal(new URL(page.url()).search, "?m=copper&q=mofcom.copper&r=1m");

        // Another metal starts from its own leading quote. A held price says so; a price with nothing to compare says so.
        await page.locator('[data-metal="nickel"] [data-metal-row]').click();
        await page.locator(`${detail} [data-metal-detail="nickel"]`).waitFor();
        assert.equal(new URL(page.url()).search, "?m=nickel&r=1m");
        const nickel = await textOf(page, detail);
        for (const part of ["15,270.00", words.held, "合成的暂缓说明"]) assert.ok(nickel.includes(part), `${part} in: ${nickel}`);
        await page.locator('[data-metal="zinc"] [data-metal-row]').click();
        await page.locator(`${detail} [data-metal-detail="zinc"]`).waitFor();
        assert.equal(await page.locator(`${detail} [data-converted]`).count(), 0, "no parity, no conversion");
        assert.ok((await page.locator(`${detail} [data-change="none"]`).first().innerText()).includes(words.noChange));
        await page.locator('[data-metal="gold"] [data-metal-row]').click();
        await page.locator(`${detail} [data-metal-detail="gold"]`).waitFor();
        assert.equal(await textOf(page, `${detail} [data-price]`), priceText(MONTHLY.at(-1)!.value, 1), "fixed decimals as the old page shows them");
        assert.ok((await textOf(page, `${detail} [data-quote-info]`)).includes("CC BY 4.0"), "the licence stays with the source's quotes");
        if (width < 961) {
          // Pressing the open metal again folds it away.
          await page.locator('[data-metal="gold"] [data-metal-row]').click();
          await page.waitForFunction(() => !document.querySelector("[data-inline-detail]"));
        }

        // Sources, with their latest period, state, release and licence links; notes and official lookups one press away.
        const sources = await textOf(page, "[data-metal-sources]");
        for (const source of PRICES.sources) assert.ok(sources.includes(source.name), source.name);
        assert.ok(sources.includes(words.stale) && sources.includes(words.missing));
        assert.equal(await page.locator('[data-source="worldbank"] a[href="https://source.invalid/worldbank"]').count(), 1);
        assert.equal(await page.locator('[data-source="worldbank"] a[href="https://source.invalid/licence"]').count(), 1);
        await page.locator("#metals-notes button").click();
        // The notes open over a moment: read them once they are shown.
        await expect.poll(() => textOf(page, "#metals-notes")).toContain(words.kept);
        const notes = await textOf(page, "#metals-notes");
        for (const part of [words.kept, "合成的暂缓说明", "合成脚注，摘自", "合成的普通说明", "合成入口", "合成入口说明"])
          assert.ok(notes.includes(part), part);
        assert.equal(await page.locator('#metals-notes a[href="https://source.invalid/official"]').count(), 1);
        for (const link of await page.locator("[data-metals] a[href^='https://source.invalid']").all()) {
          assert.equal(await link.getAttribute("target"), "_blank");
          assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
        }

        // Nothing runs off the side; every press target is tall enough for a finger.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scroll");
        for (const row of await page.locator("[data-metal-row]").all()) assert.ok((await row.boundingBox())!.height >= 44);
        assert.deepEqual(errors, []);
        assert.deepEqual(blocked, []);
      } finally {
        await context.close();
      }
    });

// What tests/metal-prices-web.test.ts holds for the old page, on the new one: a finger that rests without moving gets a
// reading, and the longest reading (last year's date, a five-figure price with decimals) is whole at the chart's edge.
test("a finger resting on the trend reads the period under it; the longest reading stays whole at the edge", { timeout: 90_000 }, async () => {
  state.scenario = "long";
  const gold = quoteOf(LONG, "cochilco.gold");
  const all = trendPoints(gold);
  const year = trendWindow(all, trendRanges(all).find((range) => range.key === "1y")!.days);
  assert.ok(year.length > 300 && year.length < all.length, "a year of days, fewer than everything published");
  const first = year[0]!;
  const last = year.at(-1)!;
  assert.ok(first.label.startsWith("2025年"), "the first day of the year shown is last year's, so its label keeps the year");
  const reading = (point: typeof first) => `${point.label.replace(/^2026年/, "")} · ${priceText(point.raw, 2)}`;
  /** The reading is inside the window and inside every ancestor that cuts off what overflows it. */
  const whole = (page: Page, detail: string) =>
    page.evaluate((selector) => {
      const tip = document.querySelector(`${selector} [data-scrub-tip]`)!;
      const box = tip.getBoundingClientRect();
      const cut: string[] = [];
      if (box.left < 0 || box.right > document.documentElement.clientWidth) cut.push("window");
      for (let node = tip.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (!/hidden|clip|auto|scroll/.test(style.overflowX)) continue;
        const within = node.getBoundingClientRect();
        if (box.left < within.left - 0.5 || box.right > within.right + 0.5) cut.push(node.tagName.toLowerCase());
      }
      return { cut, wraps: tip.scrollWidth > tip.clientWidth + 1 || box.height > 40 };
    }, detail);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    reducedMotion: "reduce",
  });
  const blocked = await isolateBrowser(context, [webs.new.origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  const desktop = await open(1280, "zh");
  try {
    const detail = detailOf(390);
    const tip = page.locator(`${detail} [data-scrub-tip]`);
    const session = await context.newCDPSession(page);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${webs.new.origin}/metals?m=gold&r=1y`, { waitUntil: "networkidle" });
      await expect.poll(async () => (await page.locator(`${detail} [data-trend-line]`).getAttribute("d"))!.match(/[ML]/g)!.length).toBe(year.length);
      // The page has taken over: the keyboard reads the latest period, and leaving clears it.
      await page.locator(`${detail} [data-scrub-plot]`).focus();
      await page.keyboard.press("End");
      await expect(tip).toHaveText(reading(last));
      await page.keyboard.press("Escape");
      await expect(tip).toHaveCount(0);
      await page.evaluate((selector) => {
        const plot = document.querySelector(`${selector} [data-scrub-plot]`)!;
        plot.setAttribute("data-test-moves", "0");
        plot.addEventListener("pointermove", () => plot.setAttribute("data-test-moves", String(Number(plot.getAttribute("data-test-moves")) + 1)));
      }, detail);
      for (const [edge, point] of [
        ["left", first],
        ["right", last],
      ] as const) {
        const box = await inView(page, `${detail} [data-scrub-plot]`);
        const x = edge === "left" ? box.x + 0.1 : box.x + box.width - 0.1;
        try {
          await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: box.y + box.height / 2 }] });
          await expect(tip, `${width}px, a touch at the ${edge} edge that does not move`).toHaveText(reading(point));
          await expect(page.locator(`${detail} [data-scrub-plot]`)).toHaveAttribute("data-test-moves", "0");
          assert.equal(await page.locator(`${detail} [data-trend-at]`).count(), 1, "the pressed period has its own marker");
          assert.deepEqual(await whole(page, detail), { cut: [], wraps: false }, `${width}px, ${edge} edge: the whole date and price show`);
        } finally {
          await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        0,
        `${width}px: the reading does not widen the page`,
      );
    }
    // With a pointer on a wide screen: the same reading at the left edge, gone when the pointer leaves.
    const wide = detailOf(1280);
    await desktop.page.goto(`${webs.new.origin}/metals?m=gold&r=1y`, { waitUntil: "networkidle" });
    const box = await inView(desktop.page, `${wide} [data-scrub-plot]`);
    await desktop.page.mouse.move(box.x + 0.1, box.y + box.height / 2);
    await expect(desktop.page.locator(`${wide} [data-scrub-tip]`)).toHaveText(reading(first));
    assert.deepEqual(await whole(desktop.page, wide), { cut: [], wraps: false });
    await desktop.page.mouse.move(box.x + box.width / 2, box.y - 30);
    await expect(desktop.page.locator(`${wide} [data-scrub-tip]`)).toHaveCount(0);
    assert.deepEqual([...errors, ...desktop.errors], []);
    assert.deepEqual([...blocked, ...desktop.blocked], []);
  } finally {
    state.scenario = "prices";
    await context.close();
    await desktop.context.close();
  }
});

test("on a phone the metal pressed stays under the finger while the one open above it goes", { timeout: 60_000 }, async () => {
  state.scenario = "prices";
  const { context, page, errors } = await open(390, "zh", "no-preference");
  try {
    await page.goto(`${webs.new.origin}/metals?m=gold`, { waitUntil: "networkidle" });
    const row = page.locator('[data-metal="copper"] [data-metal-row]');
    await row.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 200, behavior: "instant" }));
    // Where the row stands in every frame from the press until the panels have come to rest.
    const places = row.evaluate(
      (el) =>
        new Promise<number[]>((resolve) => {
          const seen: number[] = [];
          el.addEventListener("click", () => {
            const until = performance.now() + 700;
            const look = () => {
              seen.push(el.getBoundingClientRect().top);
              if (performance.now() < until) requestAnimationFrame(look);
              else resolve(seen);
            };
            requestAnimationFrame(look);
          });
        }),
    );
    await row.click();
    const seen = await places;
    assert.ok(seen.length > 5 && Math.max(...seen) - Math.min(...seen) <= 1 && Math.abs(seen[0]! - 200) <= 1, `${seen.map(Math.round)}`);
    assert.equal(await page.locator("[data-inline-detail]").count(), 1);
    assert.ok(await page.locator('[data-metal="copper"] [data-inline-detail] [data-trend]').isVisible());
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("from a phone to a wide desktop every metal keeps its name, its day, price and change in view", { timeout: 90_000 }, async () => {
  // Codex review of TASK-0941: at 961–1024px the list is the narrow column of two and the name had no room left.
  for (const locale of ["zh", "en"] as const)
    for (const width of [390, 768, 844, 961, 1024, 1100, 1279, 1280]) {
      const { context, page, errors } = await open(width, locale);
      try {
        await page.goto(`${webs.new.origin}${locale === "en" ? "/en" : ""}/metals`);
        await page.locator("[data-metal-row]").first().waitFor();
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll("[data-metal-row]")].map((row) => {
            const box = row.getBoundingClientRect();
            const inside = (selector: string) => {
              const el = row.querySelector(selector) as HTMLElement;
              const part = el.getBoundingClientRect();
              return part.width > 0 && part.left >= box.left - 1 && part.right <= box.right + 1 && el.scrollWidth <= el.clientWidth + 1;
            };
            const name = row.querySelector("[data-metal-name]") as HTMLElement,
              unitAndDay = name.nextElementSibling!;
            return {
              name: name.innerText,
              lines: Math.round(name.getBoundingClientRect().height / 22),
              fits: inside("[data-metal-name]") && inside("[data-price]") && unitAndDay.scrollWidth <= unitAndDay.clientWidth,
            };
          }),
        );
        assert.ok(rows.length > 0);
        for (const row of rows) {
          assert.ok(row.fits, `${locale} ${width}: ${row.name} is cut or pushed out of its row`);
          assert.ok(row.lines <= (locale === "zh" ? 1 : 2), `${locale} ${width}: ${row.name} breaks into ${row.lines} lines`);
        }
        assert.ok(
          (await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1,
          `${locale} ${width}: no sideways scroll`,
        );
        if (width === 1280 && locale === "zh") {
          // Choosing is like switching a tab: the address carries the choice, the history gains no entry, so one
          // step back leaves the page for where the reader came from.
          const before = await page.evaluate(() => history.length);
          for (const index of [1, 2]) {
            await page.locator("[data-metal-row]").nth(index).click();
            await page.waitForFunction((n) => document.querySelectorAll("[data-metal-row]")[n]?.getAttribute("aria-current") === "true", index);
          }
          assert.match(new URL(page.url()).search, /^\?m=/);
          assert.equal(await page.evaluate(() => history.length), before);
        }
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    }
});

test("every price and conversion of the old page is on the new one", { timeout: 90_000 }, async () => {
  state.scenario = "prices";
  for (const locale of ["zh", "en"] as const) {
    const path = locale === "zh" ? "/metals" : "/en/metals";
    const { context, page, errors } = await open(1440, locale);
    try {
      await page.goto(`${webs.old.origin}${path}`, { waitUntil: "networkidle" });
      for (const card of await page.locator("[data-metal] summary").all()) await card.click();
      const old: Record<string, string> = {};
      for (const metal of PRICES.metals) old[metal.key] = await textOf(page, `[data-metal="${metal.key}"]`);
      const oldConversions = (await page.locator("[data-converted]").allInnerTexts()).map(flat).sort();
      const seen: string[] = [];
      for (const metal of PRICES.metals)
        for (const candidate of metal.quotes) {
          await page.goto(`${webs.new.origin}${path}?m=${metal.key}&q=${candidate.key}`, { waitUntil: "networkidle" });
          const shown = await textOf(page, "[data-detail-panel]");
          const price = candidate.value === null ? metalWords(locale).missing : priceText(candidate.value, candidate.decimals);
          assert.ok(old[metal.key]!.includes(price), `old ${metal.key} shows ${price}: ${old[metal.key]}`);
          assert.ok(shown.includes(price) && shown.includes(candidate.unit) && shown.includes(candidate.title), `new ${candidate.key}: ${shown}`);
          if (candidate.period)
            assert.ok(old[metal.key]!.includes(short(candidate.period.label)) && shown.includes(short(candidate.period.label)), candidate.key);
          if (candidate.converted) seen.push(flat(await page.locator("[data-detail-panel] [data-converted]").first().innerText()));
        }
      assert.deepEqual(seen.sort(), oldConversions, "the same conversions, worded the same");
      assert.equal(oldConversions.length, 2);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test("no prices yet, and prices that cannot be read, each say so and leave a way on", { timeout: 60_000 }, async () => {
  for (const width of [1440, 390])
    for (const locale of ["zh", "en"] as const) {
      const words = metalWords(locale);
      const path = locale === "zh" ? "/metals" : "/en/metals";
      const { context, page, errors } = await open(width, locale);
      try {
        state.scenario = "empty";
        assert.equal((await page.goto(`${webs.new.origin}${path}`, { waitUntil: "networkidle" }))?.status(), 200);
        const empty = await textOf(page, "[data-metals]");
        assert.ok(empty.includes(words.empty) && empty.includes("合成入口"), empty);
        assert.equal(await page.locator("[data-metal-list], [data-detail-panel], [data-scrub-plot]").count(), 0);

        state.scenario = "unavailable";
        const response = await page.goto(`${webs.new.origin}${path}`, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 503);
        assert.match(response?.headers()["cache-control"] ?? "", /no-store/);
        const failed = await textOf(page, "[data-metals]");
        assert.ok(failed.includes(words.unavailable) && failed.includes(words.title), failed);
        assert.ok(!failed.includes("合成"), "nothing is shown as a price when none was read");
        // The way on reads them again where the reader is.
        state.scenario = "prices";
        await page.getByRole("link", { name: wordsFor(locale).retry, exact: true }).click();
        await page.locator("[data-metal-list]").waitFor();
        assert.equal(new URL(page.url()).pathname, path);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        assert.deepEqual(errors, []);
      } finally {
        state.scenario = "prices";
        await context.close();
      }
    }
});

test("the page tells search engines and the cache what it is", async () => {
  state.scenario = "prices";
  const response = await fetch(`${webs.new.origin}/metals`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /s-maxage=300/);
  const html = await response.text();
  const oldHtml = await (await fetch(`${webs.old.origin}/metals`)).text();
  const head = (text: string) =>
    (
      text.slice(0, text.indexOf("</head>")).match(/<title>.*?<\/title>|<meta name="description"[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>/g) ?? []
    ).sort();
  assert.deepEqual(head(html), head(oldHtml), "the same title, description and addresses as the old page");
  // The prices are in the document as sent: a reader without scripts, and a crawler, see them.
  for (const part of ["12,075.50", "国际 · 合成现货价", "合成日源"]) assert.ok(html.includes(part), part);
});
