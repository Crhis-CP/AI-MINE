// Tracking an event from its page, what the tracking page makes of it when it is merged, unreadable or withdrawn, and the
// ways to share events and reports. The board itself is tested in reader-tracking.test.ts.
// Production web, bounded local fixtures; no database, external network or browser installation.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

declare global {
  interface Window {
    __copied: string[];
    __clipboardOk: boolean;
    __legacyCopies: number;
    __shares: ShareData[];
    __shareMode: "ok" | "cancel" | "fail";
  }
}
const original = "31111111-1111-4111-8111-111111111111",
  canonical = "32222222-2222-4222-8222-222222222222";
const at = "2026-10-12T00:00:00Z",
  site = "https://reader.example.test";
let mode: "public" | "withdrawn" | "failed" | "merged" = "public",
  hold = false;
const held: Array<() => void> = [];
let browser: Browser,
  web: ChildProcess,
  origin = "";
const report = {
  id: "report-1",
  title: "合成报道",
  summary: "事件当前摘要",
  source: { id: "source-1", name: "合成通讯社", kind: "web_list", firstParty: false },
  publishedAt: at,
  sourceTime: null,
  originalUrl: "https://example.invalid/report-1",
  selected: false,
  factId: "fact-1",
};
const storyOf = (publicId: string, title: string) => ({
  publicId,
  title,
  status: "settled",
  reportCount: 1,
  sourceCount: 1,
  firstReportAt: at,
  latestAt: at,
  digest: null,
  digestUpdatedAt: null,
  summary: "事件当前摘要",
  excerpt: null,
  latest: null,
  whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [{ factId: "fact-1", title: "合成进展", occurredAt: null, firstReportAt: at, reportCount: 1, representative: report }],
  officialReports: [],
  timeline: [report],
  heat: [],
  related: [],
});
const story = storyOf(original, "追踪事件的当前标题");
const api = createServer(async (req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (url.pathname === "/api/site/items/saved") return send({ items: [], unavailableIds: [] });
  if (url.pathname.startsWith("/api/site/stories/")) {
    if (hold) await new Promise<void>((resolve) => held.push(resolve));
    if (res.destroyed) return;
    const id = url.pathname.split("/").at(-1)!;
    if (mode === "merged" && id === original) {
      res.statusCode = 308;
      res.setHeader("location", `/api/site/stories/${canonical}`);
      return res.end();
    }
    if (mode === "failed" || mode === "withdrawn") {
      res.statusCode = mode === "failed" ? 503 : 404;
      return send({ code: "unavailable" });
    }
    return send(id === original ? story : storyOf(id, id === canonical ? "合并后的当前事件" : `合成事件 ${id.slice(-1)}`));
  }
  if (url.pathname.startsWith("/api/site/reports/")) {
    const [, , , , kind, key] = url.pathname.split("/");
    if (url.pathname.includes("/navigation/")) return send({ items: [] });
    return send({
      kind,
      key,
      title: "可分享的矿业报告",
      windowStart: at,
      windowEnd: at,
      generatedAt: at,
      revision: 1,
      generationStatus: "ready",
      lead: null,
      overview: null,
      highlights: [],
      sections: [],
      stories: [],
      flashes: [],
      metrics: {},
      readingMinutes: 1,
      prev: null,
      next: null,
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
      SITE_URL: site,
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
  hold = false;
  for (const finish of held) finish();
  await browser?.close();
  if (web && web.exitCode === null) {
    web.kill("SIGTERM");
    await once(web, "exit");
  }
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

/** Observe hydration and the initial version reconciliation before changing the shared fixture. */
async function openReaderPage(page: Page, path: string) {
  const versionUrl = `${origin}/api/site/content-version`;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const heldVersion = async (route: Route) => {
    await gate;
    await route.continue();
  };
  await page.route(versionUrl, heldVersion, { times: 1 });
  const version = page.waitForResponse((response) => response.url() === versionUrl);
  // The page came with the versions it was read at (TASK-0679 R1): an unchanged version means no second read.
  const rereads: string[] = [];
  const reread = (request: { url(): string }) => {
    if (new URL(request.url()).pathname.endsWith(".data")) rereads.push(request.url());
  };
  page.on("request", reread);
  void version.catch(() => {});
  try {
    await page.goto(origin + path);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "true");
    release();
    assert.deepEqual(await (await version).json(), { version: "1", withdrawalVersion: "1" });
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    assert.deepEqual(rereads, [], "an unchanged version does not read the page again");
    await expect(page.getByRole("status").filter({ hasText: "暂时无法确认最新内容" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
    if (path.startsWith("/story/")) await expect(page.getByRole("heading", { name: story.title, exact: true })).toBeVisible();
    else if (path === "/starred") await expect(page.locator("[data-tracked] a").first()).toBeVisible();
    else await expect(page.getByRole("article").getByRole("button", { name: "复制链接", exact: true })).toBeVisible();
  } finally {
    release();
    page.off("request", reread);
    await page.unroute(versionUrl, heldVersion);
  }
}
async function closeTrackingContext(context: BrowserContext) {
  hold = false;
  for (const finish of held.splice(0)) finish();
  await context.close();
}

test("a tracked event shows what it has become, keeps its last reading when it cannot be read, and goes when it is withdrawn", {
  timeout: 30000,
}, async (t) => {
  mode = "public";
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  t.after(() => closeTrackingContext(context));
  const blocked = await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openReaderPage(page, `/story/${original}`);
  await page.getByRole("button", { name: "追踪这件事", exact: true }).click();
  await expect(page.getByRole("button", { name: "已在追踪", exact: true })).toHaveAttribute("aria-pressed", "true");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("amp-starred-items")!));
  const saved = await stored();
  assert.deepEqual(Object.keys(saved[0]).sort(), ["id", "savedAt", "type"]);
  assert.equal(saved[0].type, "story");
  await openReaderPage(page, "/starred");
  const board = page.locator("[data-board]");
  await expect(board.getByRole("link", { name: story.title })).toHaveAttribute("href", `/story/${original}`);
  await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
  // Merged into another event: that event, under the reference the reader saved.
  mode = "merged";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(board.getByRole("link", { name: "合并后的当前事件" })).toHaveAttribute("href", `/story/${canonical}`);
  await expect(board.locator("[data-tracked]")).toHaveCount(1);
  assert.equal((await stored())[0].id, original);
  // What was read last stays while the next answer is on its way, and when it fails; when it fails again the page says so.
  hold = true;
  mode = "failed";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => held.length).toBe(1);
  await expect(board.getByRole("link", { name: "合并后的当前事件" })).toBeVisible();
  const foot = page.locator(".foot-line");
  await expect(foot).toHaveCount(0);
  hold = false;
  for (const finish of held.splice(0)) finish();
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(foot).toContainText("有 1 件的最新进展没读出来。", { timeout: 500 });
  }).toPass({ timeout: 5000 });
  await expect(board.getByRole("link", { name: "合并后的当前事件" })).toBeVisible();
  // Withdrawn: nothing of it is left on the page, and a later failure does not bring it back.
  mode = "withdrawn";
  await foot.getByRole("button", { name: "重试", exact: true }).click();
  const gone = page.locator('[data-board-gone="1"]');
  await expect(gone).toContainText("有 1 件已经不公开了。");
  await expect(page.locator("[data-tracked]")).toHaveCount(0);
  mode = "failed";
  const again = page.waitForResponse((response) => response.url().includes("/api/v3/stories?"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  assert.equal((await again).status(), 503);
  await expect(gone).toBeVisible();
  await expect(page.locator("[data-tracked], [data-board-failed], .foot-line")).toHaveCount(0);
  assert.equal((await stored()).length, 1);
  await gone.getByRole("button", { name: "移除", exact: true }).click();
  await expect(gone).toHaveCount(0);
  await expect(page.locator("[data-board-empty]")).toBeVisible();
  assert.deepEqual(await stored(), []);
  assert.deepEqual(blocked, []);
});

test("the tracked events are asked for together, every minute, one reading at a time", { timeout: 30000 }, async (t) => {
  mode = "public";
  const context = await browser.newContext();
  t.after(() => closeTrackingContext(context));
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await page.clock.install({ time: new Date(at) });
  await page.addInitScript(() =>
    localStorage.setItem(
      "amp-starred-items",
      JSON.stringify(
        Array.from({ length: 7 }, (_, i) => ({ type: "story", id: `40000000-0000-4000-8000-${String(i).padStart(12, "0")}`, savedAt: "2026-10-12T00:00:00Z" })),
      ),
    ),
  );
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v3/")) asked.push(`${url.pathname} ${url.searchParams.get("ids")?.split(",").length}`);
  });
  await openReaderPage(page, "/starred");
  const cards = page.locator("[data-tracked]");
  // Five in a column, the rest behind a press.
  await expect(cards).toHaveCount(5);
  await page.getByRole("button", { name: "再看 2 件", exact: true }).click();
  await expect(cards).toHaveCount(7);
  assert.deepEqual(asked, ["/api/v3/stories 7"]);
  hold = true;
  await page.clock.fastForward(60_001);
  await expect.poll(() => held.length).toBe(7);
  // Coming back to the window meanwhile asks nothing more, and the board stays as it was.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(10_000);
  await expect(cards).toHaveCount(7);
  assert.deepEqual(asked, ["/api/v3/stories 7", "/api/v3/stories 7"]);
  hold = false;
  for (const finish of held.splice(0)) finish();
  await expect(page.locator("[data-board-failed]")).toHaveCount(0);
  await expect(cards).toHaveCount(7);
});

async function shareMocks(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    window.__copied = [];
    window.__shares = [];
    window.__clipboardOk = true;
    window.__legacyCopies = 0;
    window.__shareMode = "ok";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          if (!window.__clipboardOk) throw new Error("copy denied");
          window.__copied.push(value);
        },
      },
    });
    document.execCommand = () => {
      window.__legacyCopies++;
      return false;
    };
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (value: ShareData) => {
        window.__shares.push(value);
        if (window.__shareMode === "cancel") throw new DOMException("cancelled", "AbortError");
        if (window.__shareMode === "fail") throw new Error("share denied");
      },
    });
  });
}
const eventPath = `/story/${original}`,
  reports = ["/daily/2026-10-12", "/weekly/2026-W41", "/monthly/2026-10"];
/** What is shared: an event by the site's own address, as an article is; a report by the address it is open at. */
const sharedUrl = (path: string) => (path === eventPath ? site : origin) + path;
/** The event page keeps its ways to share in one menu; a report page has a button for each. */
const pressCopy = async (page: Page, path: string) => {
  if (path !== eventPath) return page.getByRole("button", { name: "复制链接", exact: true }).click();
  await page.getByRole("button", { name: "分享", exact: true }).click();
  await page.getByRole("menuitem", { name: "复制链接", exact: true }).click();
};
test("desktop copies canonical story and report links and never reports a rejected copy as success", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  t.after(() => context.close());
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await shareMocks(page);
  for (const path of [eventPath, ...reports]) {
    await openReaderPage(page, path);
    await pressCopy(page, path);
    await expect(page.getByText("链接已复制", { exact: true })).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.__copied), [sharedUrl(path)]);
  }
  for (const [path, failed] of [
    [reports[2]!, "复制失败，请手动复制地址栏中的链接。"],
    [eventPath, "暂时无法复制，请使用浏览器分享。"],
  ] as const) {
    if (new URL(page.url()).pathname !== path) await openReaderPage(page, path);
    await page.evaluate(() => {
      window.__clipboardOk = false;
    });
    await pressCopy(page, path);
    await expect(page.getByText(failed, { exact: true })).toBeVisible();
    await expect(page.getByText("链接已复制", { exact: true })).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.__legacyCopies), 1);
  }
});
test("mobile invokes system sharing for events and all report kinds, and treats cancellation separately from failure", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await shareMocks(page);
  for (const path of [eventPath, ...reports]) {
    await openReaderPage(page, path);
    await page.getByRole("button", { name: "分享", exact: true }).click();
    // On the event page the device's own sheet has already said it.
    if (path !== eventPath) await expect(page.getByText("分享已完成", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__shares.map((share) => share.url))).toEqual([sharedUrl(path)]);
    assert.deepEqual(await page.evaluate(() => window.__copied), []);
  }
  await page.evaluate(() => {
    window.__shareMode = "fail";
  });
  await page.getByRole("button", { name: "分享", exact: true }).click();
  await expect(page.getByText("分享失败，请重试或复制链接。", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__shareMode = "cancel";
  });
  await page.getByRole("button", { name: "分享", exact: true }).click();
  await expect(page.getByRole("button", { name: "分享", exact: true })).toBeEnabled();
  await expect(page.getByText("分享失败，请重试或复制链接。", { exact: true })).toHaveCount(0);
  await expect(page.getByText("分享已完成", { exact: true })).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__copied), []);
});
test("a phone whose share sheet fails gets the event's link copied instead; closing the sheet copies nothing", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await shareMocks(page);
  await openReaderPage(page, eventPath);
  const share = page.getByRole("button", { name: "分享", exact: true });
  await page.evaluate(() => {
    window.__shareMode = "cancel";
  });
  await share.click();
  await expect.poll(() => page.evaluate(() => window.__shares.length)).toBe(1);
  await expect(page.getByText("链接已复制", { exact: true })).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => window.__copied), []);
  await page.evaluate(() => {
    window.__shareMode = "fail";
  });
  await share.click();
  await expect(page.getByText("链接已复制", { exact: true })).toBeVisible();
  assert.deepEqual(await page.evaluate(() => window.__copied), [`${story.title}\n${sharedUrl(eventPath)}`]);
});
