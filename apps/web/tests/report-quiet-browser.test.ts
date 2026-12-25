// Production web with synthetic report API; no database or external requests.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser } from "@playwright/test";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
let browser: Browser,
  web: ChildProcess,
  origin = "";
let pending = false,
  rich = false;
const key = "2026-10-13",
  title = "今日无大事发生";
const report = {
  kind: "daily",
  key,
  title: `矿业日报 · ${key}`,
  windowStart: "2026-10-12T00:00:00Z",
  windowEnd: "2026-10-13T00:00:00Z",
  generatedAt: "2026-10-13T00:00:00Z",
  revision: 1,
  generationStatus: "summary",
  lead: { title, leadParagraph: "本期已完成评分的矿业资讯中，没有新增内容入选日报。" },
  overview: null,
  highlights: [],
  sections: [],
  stories: [],
  flashes: [],
  metrics: { totalEvents: 0, sourcesCount: 0, firstPartyEvents: 0 },
  readingMinutes: 1,
  prev: null,
  next: null,
};
const index = [{ key, title, generatedAt: report.generatedAt, count: 0 }];
const leadCitation = {
  itemId: "synthetic-lead",
  title: "合成矿山扩建获批",
  summary: "合成材料用于检查同一事件的报告展示。",
  sourceName: "合成官方来源",
  sourceUrl: "https://example.invalid/original",
  sourceId: "official",
  firstParty: true,
  role: "官方",
  storyPublicId: null,
  publishedAt: null,
  available: true,
  sources: 4,
  followUp: "2026-10-12",
  related: [
    {
      itemId: "synthetic-related",
      title: "合成矿山启动施工",
      sourceName: "合成报道来源",
      sourceUrl: "https://example.invalid/related",
      sourceId: "press",
      storyPublicId: null,
      available: true,
    },
    { itemId: "synthetic-withdrawn", title: "已撤回的报道", sourceName: "", sourceUrl: "", sourceId: null, storyPublicId: null, available: false },
  ],
};
const richReport = {
  ...report,
  generationStatus: "ready",
  lead: { title: leadCitation.title, leadParagraph: leadCitation.summary },
  leadItemId: leadCitation.itemId,
  sections: [{ label: "企业与项目", summary: null, items: [leadCitation] }],
  stories: [{ ...leadCitation, label: "企业与项目" }],
  metrics: { totalEvents: 1, sourcesCount: 4, firstPartyEvents: 1 },
};

/** Forty days of issues, over two months, for the column beside the paper. */
const long = Array.from({ length: 40 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 9, 13 - i)).toISOString().slice(0, 10);
  return { key: day, title: `${day} 的合成日报`, generatedAt: `${day}T00:00:00Z`, count: 1 };
});
const weeks = ["2026-W41", "2026-W40"].map((week) => ({ key: week, title: `${week} 的合成周报`, generatedAt: report.generatedAt, count: 1 }));

const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  const issue = /^\/api\/site\/reports\/(daily|weekly)\/(navigation\/)?([\d-]+(?:W\d\d)?)$/.exec(url.pathname);
  if (issue && (issue[1] === "weekly" || issue[3] !== key))
    return send(
      issue[2]
        ? { items: issue[1] === "weekly" ? weeks : long }
        : { ...report, kind: issue[1], key: issue[3], title: `合成期次 ${issue[3]}`, prev: issue[1] === "daily" ? "2026-09-05" : null },
    );
  if (url.pathname === "/api/site/reports/daily/latest-page") return send({ index: pending ? [] : index, report: pending ? null : rich ? richReport : report });
  if (url.pathname === "/api/site/reports/daily" || url.pathname.includes("/navigation/")) return send({ items: index });
  if (url.pathname === `/api/site/reports/daily/${key}`) return send(rich ? richReport : report);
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
      API_BASE_URL: base,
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

for (const width of [390, 1440])
  test(`quiet daily latest, archive and dated page at ${width}px`, { timeout: 30000 }, async (t) => {
    pending = false;
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    t.after(() => context.close());
    const blocked = await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const navigationErrors: string[] = [];
    page.on("pageerror", (error) => navigationErrors.push(error.message));
    page.on("requestfailed", (request) => navigationErrors.push(`${request.url()}: ${request.failure()?.errorText}`));
    for (const path of ["/daily", `/daily/${key}`]) {
      const response = await page.goto(origin + path);
      assert.equal(response!.status(), 200);
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page.getByText("本期无新增精选", { exact: false })).toBeVisible();
      await expect(page.getByText("覆盖时间：", { exact: false })).toBeVisible();
      await expect(page.getByText(report.lead.leadParagraph, { exact: true })).toBeVisible();
      await expect(page.getByText("本期按来源日期收录所属时段的精选。晚到报道或日期更正会补入相应历史期次。", { exact: false })).toBeVisible();
      await expect(page.getByRole("link", { name: "查看最新精选", exact: true })).toHaveAttribute("href", "/");
      await expect(page.getByText(/约 \d+ 分钟读完/)).toHaveCount(0);
      await expect(page.getByText("第一期发布后会出现在这里。", { exact: true })).toHaveCount(0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const paper = await page.evaluate(() => {
        for (let part = document.querySelector(".report-shell"); part; part = part.parentElement) {
          const { backgroundColor } = getComputedStyle(part);
          if (backgroundColor !== "rgba(0, 0, 0, 0)") return `${part.tagName} ${backgroundColor}`;
        }
      });
      assert.equal(paper, "BODY rgb(255, 255, 255)", "a report is read on white paper: nothing is painted over the body's");
    }
    if (process.env.QUIET_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.QUIET_SCREENSHOT_DIR}/daily-quiet-${width}.png`, fullPage: true });
    let releaseVersion!: () => void;
    let versionRequested!: () => void;
    const versionGate = new Promise<void>((resolve) => {
      releaseVersion = resolve;
    });
    const requested = new Promise<void>((resolve) => {
      versionRequested = resolve;
    });
    await page.route(
      `${origin}/api/site/content-version`,
      async (route) => {
        versionRequested();
        await versionGate;
        await route.continue();
      },
      { times: 1 },
    );
    const issue = page.getByRole("link").filter({ hasText: title }).last();
    try {
      await page.goto(origin + "/daily/archive");
      await requested;
      await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "true");
      await expect(issue).toHaveAttribute("href", `/daily/${key}`);
      const originalLink = await issue.elementHandle();
      const beforeCheck = await issue.boundingBox();
      releaseVersion();
      await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
      assert.equal(await originalLink!.evaluate((node) => node.isConnected), true, "initial freshness check must preserve the link a reader can already click");
      assert.ok(Math.abs((await issue.boundingBox())!.y - beforeCheck!.y) < 1, "routine checks do not shift the clickable row");
      await originalLink!.dispose();
    } finally {
      releaseVersion();
    }
    await issue.click();
    try {
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    } catch (error) {
      t.diagnostic(JSON.stringify({ url: page.url(), navigationErrors, body: (await page.locator("main").innerText()).slice(0, 2000) }));
      throw error;
    }
    pending = true;
    await page.goto(origin + "/daily");
    await expect(page.getByText("第一期发布后会出现在这里。", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
    assert.deepEqual(blocked, []);
  });

test("the column of issues keeps the one that was pressed in its place, also where the month above it folds", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  const blocked = await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await page.goto(`${origin}/daily/2026-10-12`, { waitUntil: "networkidle" });
  const october = page.getByRole("button", { name: /2026 年 10 月/ });
  await page.getByRole("button", { name: /2026 年 9 月/ }).click();
  await expect(october).toHaveAttribute("aria-expanded", "true");
  const row = page.getByRole("complementary").locator('a[href="/daily/2026-09-10"]');
  /** Once nothing in the column moves any more: how far down it the row stands. */
  const place = async () => {
    await page.waitForFunction(() => document.querySelector("aside")!.getAnimations({ subtree: true }).length === 0);
    return row.evaluate((el) => el.getBoundingClientRect().top - el.closest("nav")!.getBoundingClientRect().top);
  };
  await place();
  await row.scrollIntoViewIfNeeded();
  const before = await place();
  await row.click();
  await expect(page).toHaveURL(/2026-09-10$/);
  await expect(october).toHaveAttribute("aria-expanded", "false");
  await expect(row).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("complementary").locator('a[href="/daily/2026-10-12"]')).toHaveCount(0);
  const after = await place();
  assert.ok(Math.abs(after - before) < 2, `it stays where it was pressed: ${before} to ${after}`);
  // An issue out of sight in the column comes into it.
  await page.goto(`${origin}/daily/2026-09-20`, { waitUntil: "networkidle" });
  await page
    .getByRole("complementary")
    .locator('a[href="/daily/2026-09-20"]')
    .evaluate((el) => {
      el.closest("nav")!.scrollTop = 0;
    });
  await page.locator('article a[href="/daily/2026-09-05"]').last().click();
  await expect(page.getByRole("complementary").locator('a[href="/daily/2026-09-05"]')).toBeInViewport({ ratio: 1 });
  assert.deepEqual(blocked, []);
});

test("an issue opened from a link that someone sent names the reports it belongs to over it", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  t.after(() => context.close());
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  for (const [path, name] of [
    ["/weekly/2026-W40", "周报"],
    ["/en/weekly/2026-W40", "Weekly"],
    ["/daily/2026-10-12", "日报"],
  ] as const) {
    await page.goto(origin + path);
    await expect(page.locator("[data-phone-bar] a").first()).toHaveText(name);
  }
});

for (const width of [390, 1440])
  test(`rule report keeps one lead and independently readable related reports at ${width}px`, async () => {
    pending = false;
    rich = true;
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const blocked = await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    try {
      await page.goto(`${origin}/daily/${key}`);
      await expect(page.getByRole("heading", { name: leadCitation.title, exact: true })).toHaveCount(1);
      await expect(page.getByText("4 家来源报道", { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "此前报道 · 2026-10-12" })).toHaveAttribute("href", "/daily/2026-10-12");
      await page.getByText("相关进展与报道（2）", { exact: true }).click();
      await expect(page.getByRole("link", { name: "合成矿山启动施工", exact: true })).toHaveAttribute("href", "/items/synthetic-related");
      await expect(page.getByText("该报道暂不可读", { exact: true })).toBeVisible();
      await expect(page.locator('a[href="/items/synthetic-withdrawn"]')).toHaveCount(0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(blocked, []);
    } finally {
      rich = false;
      await context.close();
    }
  });
