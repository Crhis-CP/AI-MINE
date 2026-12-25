// Real production browser/router, synthetic read-only API; no external network or accounts.
import assert from "node:assert/strict";
import { beijingDate, addDays, addCalendarMonths } from "@amp/contracts/time";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser, type Locator, type Page, type Route } from "@playwright/test";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

let origin = "",
  web: ChildProcess,
  browser: Browser;
let phase = "setup";
let unreadGroup = false;
let reportReading: false | "grouped" | "latest" = false;
let reportCursorReset = false;
const reportGroupId = "de967745-2a89-4d3a-a7f0-d530a1eebd52";
let deepTimeline = false;
const DEEP_PAGES = 5;
let deepPool = false;
// A pick that scored: it leads the home page (TASK-1043), and the card under test is a row of the list under it.
let withLead = false;
let historicalBackground = true;
let readerWithdrawalVersion = "1";
let delayNextVersionBody = false;
let changelogVersion: string | null = null;
let searchNavigationMode: "ready" | "error" | "empty" = "ready";
// How the availability API reports the withdrawn fixture: gone, or moved to "summary only" (no longer listed).
let withdrawnAs: "unavailable" | "summary-only" = "unavailable";
let withdrawn = false,
  added = false;
const now = new Date().toISOString();
const card = (id = "fixture-a") => ({
  id,
  title: id === "fixture-a" ? "可核对的矿业动态" : "新到的矿业动态",
  summary: "合成导读",
  reason: null,
  source: { name: "合成来源" },
  publishedAt: now,
  timelineAt: now,
  category: null,
  tags: [],
  score: null,
  selected: false,
  channel: "news",
});
const leading = { key: "fixture-lead", anchorAt: now, item: { ...card("fixture-lead"), title: "排在最前的矿业动态", score: 90, selected: true }, group: null };
const detail = {
  ...card(),
  revision: 1,
  originalTitle: null,
  source: { id: "fixture-source", name: "合成来源", kind: "web_list", firstParty: true },
  links: { original: "https://example.invalid/source" },
  discoveredAt: now,
  story: null,
  readingMode: "full",
  author: null,
  language: "zh",
  body: {
    zh: '<h2 id="section-one">正文第一节</h2><p>合成正文</p><img alt="合成矿山图片" width="300" height="200" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22300%22 height=%22200%22%3E%3Crect width=%22300%22 height=%22200%22 fill=%22gray%22/%3E%3C/svg%3E"><h2 id="section-two">正文第二节</h2><h2 id="section-three">正文第三节</h2>',
    original: null,
    zhKind: "original",
    complete: true,
  },
  outline: [
    { id: "section-one", text: "正文第一节", level: 2 },
    { id: "section-two", text: "正文第二节", level: 2 },
    { id: "section-three", text: "正文第三节", level: 2 },
  ],
  relatedStories: [],
  indexable: false,
  group: null,
  hasTranslation: false,
  bodyLanguage: "zh",
  companyContext: [
    {
      name: "合成矿企",
      originalName: "Fixture Mining",
      description: "用于验证资料出处入口的合成公司资料。",
      sources: [{ name: "公司资料原始依据", url: "https://example.invalid/company" }],
    },
  ],
  attribution: {
    publishers: [{ name: "合成发布方署名", url: "https://example.invalid/publisher" }],
    license: { name: "合成许可说明", url: "https://example.invalid/license" },
    notice: "合成取得声明",
    legalUrl: "https://example.invalid/legal",
  },
  relatedPolicies: [{ id: "policy-fixture", title: "合成相关法规", jurisdiction: "AR", documentNumber: "法令 123" }],
};
const calls: string[] = [];
const searchTimes = { newsStart: 0, newsEnd: 0, policyStart: 0, policyEnd: 0 };
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  calls.push(req.url!);
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const answer = (value: unknown) => {
    if (url.searchParams.get("q") === "并行测试" && ["/api/site/pool", "/api/v3/policies/documents"].includes(url.pathname)) {
      const news = url.pathname === "/api/site/pool";
      const start = news ? "newsStart" : "policyStart";
      const first = searchTimes[start] === 0;
      if (first) searchTimes[start] = Date.now();
      setTimeout(() => {
        if (first) searchTimes[news ? "newsEnd" : "policyEnd"] = Date.now();
        res.end(JSON.stringify(value));
      }, 400);
      return;
    }
    return res.end(JSON.stringify(value));
  };
  if (reportReading) {
    const members = url.searchParams.get("source") ? ["fixture-a", "fixture-c"] : ["fixture-a", "fixture-b", "fixture-c"];
    const group = { id: reportGroupId, memberIds: members, reportCount: members.length, additionalSourceCount: members.includes("fixture-b") ? 1 : 0 };
    const fixtureCard = (id: string) => ({ ...card(id), title: id === "fixture-c" ? "同源补充报道" : card(id).title, selected: true });
    const fixtureSource = (id: string) => ({
      id: id === "fixture-b" ? "fixture-source-b" : "fixture-source",
      name: id === "fixture-b" ? "另一合成来源" : "合成来源",
      kind: "rss",
      firstParty: id !== "fixture-b",
    });
    const filters = {
      channel: "all",
      category: null,
      tag: url.searchParams.get("tag"),
      topic: url.searchParams.get("topic"),
      jurisdiction: url.searchParams.get("jurisdiction"),
      source: url.searchParams.get("source"),
      mineral: url.searchParams.get("mineral"),
      on: url.searchParams.get("on"),
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
      selected: url.searchParams.get("selected") === "true",
    };
    const groupedCard = { key: `r${reportGroupId}`, anchorAt: now, item: fixtureCard("fixture-a"), group: null, reportGroup: group };
    if (url.pathname === "/api/site/timeline") {
      if (url.searchParams.has("cursor") && !reportCursorReset) {
        reportCursorReset = true;
        res.statusCode = 400;
        return answer({ code: "invalid_cursor" });
      }
      return answer({
        filters,
        cards: reportReading === "latest" ? [] : [leading, groupedCard],
        nextCursor: reportReading === "grouped" && !reportCursorReset ? "older-reading-cursor" : null,
        refreshAt: null,
        hot: null,
        dayCounts: {},
        generatedAt: now,
      });
    }
    if (url.pathname === "/api/site/stats" && reportReading === "latest")
      return answer({
        sources: 2,
        sourceKinds: { rss: 2 },
        heatOnlySources: 0,
        items: 3,
        selected: 0,
        dailies: 0,
        day: { collected: 3, selected: 0 },
        sampleSources: [],
        latest: [],
      });
    if (url.pathname === "/api/site/pool")
      return answer({
        filters: { ...filters, q: url.searchParams.get("q"), tab: url.searchParams.get("tab") ?? "time" },
        items: [fixtureCard("fixture-a")],
        cards: [groupedCard],
        page: 1,
        pageCount: 1,
        total: 1,
        todayCount: 1,
        freshness: now,
        generatedAt: now,
      });
    if (url.pathname === "/api/site/topics/report-topic")
      return answer({
        topic: {
          slug: "report-topic",
          name: "合成主题",
          group: "field",
          definition: "合成矿业资料",
          total: 3,
          recent: 3,
          indexable: false,
          latestAt: now,
          basis: "all",
          related: [],
        },
        items: [fixtureCard("fixture-a")],
        page: 1,
        pageCount: 1,
      });
    if (url.pathname === `/api/site/report-groups/${reportGroupId}/reports`)
      return answer({
        reportGroupId,
        revision: "members-1",
        nextCursor: null,
        reports: members.map((id) => ({
          ...fixtureCard(id),
          reason: undefined,
          publishedAt: undefined,
          category: undefined,
          tags: undefined,
          score: undefined,
          channel: undefined,
          source: fixtureSource(id),
          sourceTime: null,
          originalUrl: `https://example.invalid/${id}`,
        })),
      });
    const itemMatch = /^\/api\/site\/items\/(fixture-[abc])(\/original)?$/.exec(url.pathname);
    if (itemMatch) {
      const id = itemMatch[1]!,
        original = !!itemMatch[2];
      return answer({
        ...detail,
        ...fixtureCard(id),
        source: fixtureSource(id),
        reportGroup: group,
        hasTranslation: true,
        bodyLanguage: original ? "original" : "zh",
        body: { zh: original ? null : detail.body.zh, original: original ? `<p>Original ${id}</p>` : null, zhKind: "translation", complete: true },
      });
    }
  }
  if (url.pathname === "/api/site/information")
    return answer({
      about: "本地演示：把分散的矿业报道整理成中文，保留来源和原文，方便继续核对。",
      contactEmail: null,
      contactPage: null,
      metalLinks: [],
      revision: 1,
      updatedAt: null,
    });
  if (url.pathname === "/api/site/stats")
    return answer({
      sources: 2,
      heatOnlySources: 1,
      sourceKinds: { rss: 2 },
      items: 4,
      selected: 1,
      dailies: 1,
      day: { collected: 2, selected: 1 },
      sampleSources: [
        { name: "合成矿业公告", kind: "rss", heatOnly: false },
        { name: "合成行业信号", kind: "rss", heatOnly: true },
      ],
      latest: [{ id: "fixture-a", title: "可核对的矿业动态", source: "合成来源" }],
    });
  if (url.pathname === "/api/v3/policies/documents") {
    if (url.searchParams.get("q") === "超时测试") return;
    res.statusCode = 503;
    return answer({ code: "temporarily_unavailable" });
  }
  if (url.pathname === "/api/site/search/suggestions") {
    if (searchNavigationMode === "error") {
      res.statusCode = 503;
      return answer({ code: "temporarily_unavailable" });
    }
    return answer(
      searchNavigationMode === "empty"
        ? { topics: [], hot: [] }
        : {
            topics: [{ slug: "synthetic-mine", name: "合成矿企主题", group: "company" }],
            hot: [{ rank: 1, title: "已确认的矿业热点", to: "/story/synthetic-story" }],
          },
    );
  }
  if (url.pathname === "/api/site/meta") return answer({ changelogVersion, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/changelog")
    return answer({
      releases: changelogVersion ? [{ date: changelogVersion.slice(0, 10), time: "12:30", kind: "优化", title: "合成阅读更新", body: ["改进阅读体验。"] }] : [],
    });
  if (url.pathname === "/api/site/content-version") {
    const value = { version: added ? "2" : "1", withdrawalVersion: withdrawn ? "2" : readerWithdrawalVersion };
    if (delayNextVersionBody) {
      delayNextVersionBody = false;
      res.writeHead(200);
      res.write('{"version":');
      setTimeout(() => res.end(JSON.stringify(value.version) + ',"withdrawalVersion":' + JSON.stringify(value.withdrawalVersion) + "}"), 500);
      return;
    }
    return answer(value);
  }
  if (url.pathname === "/api/site/items/availability")
    return answer(
      Object.fromEntries(
        (url.searchParams.get("ids") ?? "")
          .split(",")
          .filter(Boolean)
          .map((id) => [id, withdrawn && id === "fixture-a" ? withdrawnAs : "public"]),
      ),
    );
  if (url.pathname === "/api/site/jurisdictions") return answer([]);
  if (url.pathname === "/api/site/stories/synthetic-story")
    return answer({
      publicId: "synthetic-story",
      title: "合成项目事件",
      status: "settled",
      reportCount: 1,
      sourceCount: 1,
      firstReportAt: now,
      latestAt: now,
      digest: null,
      digestUpdatedAt: null,
      summary: "当前事件事实",
      excerpt: null,
      latest: null,
      whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: false, rank: null, heat: null },
      developments: [
        { factId: "synthetic-fact", title: "合成项目进展", occurredAt: null, firstReportAt: now, reportCount: 1, representative: { id: "synthetic-report" } },
      ],
      officialReports: [],
      timeline: [
        {
          id: "synthetic-report",
          title: "合成项目报道",
          summary: null,
          source: { id: "synthetic-source", name: "合成来源", kind: "rss", firstParty: false },
          publishedAt: now,
          sourceTime: null,
          originalUrl: "https://example.invalid/report",
          selected: false,
          factId: "synthetic-fact",
        },
      ],
      heat: [],
      related: [],
      ...(historicalBackground
        ? {
            background: [
              {
                relation: "SAME_STORY",
                item: {
                  id: "history-dated",
                  title: "已核对的旧项目报道",
                  summary: "早期许可背景",
                  source: { name: "合成原始来源" },
                  selected: false,
                  publishedAt: null,
                  sourceTime: normalizeSourceTime(
                    {
                      meaning: "published",
                      raw: "2021-03-02",
                      local_date: "2021-03-02",
                      local_time: null,
                      timezone: null,
                      utc: null,
                      precision: "date",
                      basis: "原文标注的发布时间",
                      condition_text: null,
                    },
                    { instantBasis: null, timezoneEvidence: null },
                  ),
                  originalUrl: "https://example.invalid/history",
                },
              },
              {
                relation: "SAME_OCCURRENCE",
                item: {
                  id: "history-undated",
                  title: "日期尚待核实的背景报道",
                  summary: null,
                  source: { name: "合成原始来源" },
                  selected: false,
                  publishedAt: null,
                  sourceTime: null,
                  originalUrl: "https://example.invalid/undated",
                },
              },
            ],
          }
        : {}),
    });
  if (url.pathname === "/api/site/timeline") {
    // Each page of the deep list is a day of its own, whole when it arrives: a day still short of its reports waits
    // (TASK-1043). Two days apart, so the server reads one page past today's to know what leads.
    const page = Number(url.searchParams.get("cursor") ?? 0),
      pageDay = new Date(Date.parse(now) - page * 2 * 86400000).toISOString();
    return answer({
      filters: {
        channel: url.searchParams.get("channel") ?? "all",
        category: url.searchParams.get("category"),
        tag: null,
        topic: null,
        jurisdiction: url.searchParams.get("jurisdiction"),
      },
      cards: deepTimeline
        ? Array.from({ length: 10 }, (_, i) => {
            const id = page === DEEP_PAGES - 1 && i === 9 ? "fixture-a" : `deep-${page}-${i}`;
            const item = card(id);
            return { key: id, anchorAt: pageDay, item: { ...item, title: added ? "更新后的矿业动态" : item.title }, group: null };
          })
        : [
            ...(withLead ? [leading] : []),
            {
              key: "fixture-a",
              anchorAt: now,
              item: card(),
              group: unreadGroup
                ? { factId: "fixture-fact", story: null, additionalSourceCount: 1, reportCount: 2, developmentCount: 1, memberIds: ["fixture-a", "fixture-b"] }
                : null,
            },
          ],
      nextCursor: deepTimeline && page < DEEP_PAGES - 1 ? String(page + 1) : null,
      refreshAt: null,
      hot: null,
      dayCounts: deepTimeline ? { [beijingDate(pageDay)]: 10 } : {},
      generatedAt: now,
    });
  }
  if (url.pathname === "/api/site/groups/fixture-fact/reports")
    return answer({
      factId: "fixture-fact",
      revision: "1",
      nextCursor: null,
      reports: [
        {
          id: "fixture-b",
          title: "新到的矿业动态",
          summary: "合成导读",
          source: { id: "fixture-source-b", name: "另一合成来源", kind: "rss", firstParty: false },
          timelineAt: now,
          sourceTime: null,
          originalUrl: "https://example.invalid/other",
          selected: true,
        },
      ],
    });
  if (url.pathname === "/api/site/items/fixture-b") return answer({ ...detail, id: "fixture-b", title: "新到的矿业动态" });
  if (url.pathname === "/api/site/items/saved") return answer({ items: withdrawn ? [] : [card()], unavailableIds: withdrawn ? ["fixture-a"] : [] });
  if (url.pathname === "/api/site/items/fixture-a") {
    if (withdrawn) {
      res.statusCode = 404;
      return answer({ code: "not_found" });
    }
    return answer(detail);
  }
  if (url.pathname === "/api/site/pool")
    return answer({
      filters: {
        channel: url.searchParams.get("channel") ?? "all",
        category: url.searchParams.get("category"),
        tag: null,
        q: url.searchParams.get("q"),
        tab: "time",
      },
      items: deepPool
        ? Array.from({ length: 20 }, (_, offset) => {
            const index = (Number(url.searchParams.get("page") || 1) - 1) * 20 + offset - (added ? 2 : 0);
            const item = card(index === 64 ? "fixture-a" : `pool-${index}`);
            return {
              ...item,
              title: index === 64 ? item.title : `合成分页报道 ${index}`,
              timelineAt: new Date(Date.parse(now) - index * 86400000).toISOString(),
              category: "commodity_market",
            };
          })
        : withdrawn
          ? added
            ? [card("fixture-new")]
            : []
          : added
            ? [card("fixture-new"), card()]
            : [card()],
      page: Number(url.searchParams.get("page") || 1),
      pageCount: 51,
      total: deepPool ? (added ? 83 : 81) : 1005,
      todayCount: 1,
      freshness: now,
      generatedAt: now,
      facets: { sources: [{ id: "fixture-source", name: "合成来源", count: 1 }], minerals: ["铜"] },
    });
  res.statusCode = 404;
  answer({ code: "not_found" });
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
      API_BASE_URL: await v3Origin(base),
      PRIVATE_API_BASE_URL: base,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error(output)), 15000);
    const read = (chunk: Buffer) => {
      output += chunk;
      const match = output.match(/"msg":"web started","port":(\d+)/);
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
      reject(new Error(output));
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

/** SSR starts without a status banner. Its absence alone cannot prove hydration/baseline readiness. */
async function openQualifiedReader(page: Page, path = "/all", expectedVersion = "1") {
  phase = `baseline ${path}: setup`;
  const versionUrl = `${origin}/api/site/content-version`;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holdFirstVersion = async (route: Route) => {
    await gate;
    await route.continue();
  };
  await page.bringToFront();
  await page.route(versionUrl, holdFirstVersion, { times: 1 });
  const version = page.waitForResponse((response) => response.url() === versionUrl);
  // The page came with the versions it was read at (TASK-0679 R1): an unchanged version means no second read.
  const rereads: string[] = [];
  const reread = (request: { url(): string }) => {
    if (new URL(request.url()).pathname.endsWith(".data")) rereads.push(request.url());
  };
  page.on("request", reread);
  // If an earlier readiness assertion fails, context cleanup will reject this waiter too.
  // Keep that rejection observed; the awaited response below still fails the actual test.
  void version.catch(() => {});
  try {
    phase = `baseline ${path}: navigate`;
    const opened = await page.goto(`${origin}${path}`);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
    phase = `baseline ${path}: checking`;
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "true");
    release();
    phase = `baseline ${path}: version`;
    const baseline = await version;
    assert.equal(baseline.status(), 200);
    assert.deepEqual(await baseline.json(), { version: expectedVersion, withdrawalVersion: "1" });
    phase = `baseline ${path}: DOM qualified`;
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    assert.deepEqual(rereads, [], "an unchanged version does not read the page again");
    await expect(page.getByRole("status").filter({ hasText: "暂时无法确认最新内容" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
    if (deepTimeline) await expect(page.getByRole("heading", { name: "新到的矿业动态" }).first()).toBeVisible();
    else {
      if (path === "/starred") await expect(page.locator('[data-saved-row="fixture-a"]')).toContainText("可核对的矿业动态");
      else await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "新到的矿业动态" })).toHaveCount(0);
    }
    phase = `baseline ${path}: ready`;
    return opened;
  } finally {
    release();
    page.off("request", reread);
    phase += ": unroute";
    await page.unroute(versionUrl, holdFirstVersion);
  }
}

async function checkVersionOnFocus(page: Page, withdrawalVersion: string, expectedVersion = "2") {
  const versionUrl = `${origin}/api/site/content-version`;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holdVersion = async (route: Route) => {
    await gate;
    await route.continue();
  };
  await page.route(versionUrl, holdVersion, { times: 1 });
  const checked = page.waitForResponse((response) => response.url() === versionUrl);
  void checked.catch(() => {});
  try {
    phase = "focus version: checking";
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe("visible");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "true");
    release();
    phase = "focus version: completed";
    assert.deepEqual(await (await checked).json(), { version: expectedVersion, withdrawalVersion });
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
  } finally {
    release();
    await page.unroute(versionUrl, holdVersion);
  }
}

test("mobile controls, content refresh, saved withdrawal and system theme work in the production build", { timeout: 60000 }, async (t) => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
  t.after(async () => {
    t.diagnostic(`last reader phase: ${phase}`);
    await context.close();
  });
  const blocked = await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const opened = await openQualifiedReader(page);
  // The page HTML may be shared for 30 seconds (TASK-0672); its data is read fresh.
  assert.equal(opened!.headers()["cache-control"], "public, max-age=0, s-maxage=30");
  await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
  const tabs = page.getByRole("navigation", { name: "底部导航" });
  await expect(tabs.getByRole("link")).toHaveCount(5);
  await expect(tabs.getByRole("link", { name: "金属价格", exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "追踪", exact: true })).toBeVisible();
  // TASK-0946: one tab for the news; the hot ranking is the third reading inside it, in a row under the list's top bar.
  await expect(tabs.getByRole("link", { name: "资讯", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: "法律法规", exact: true })).toBeVisible();
  await expect(page.locator("[data-feed-scope]").getByRole("link", { name: "热点榜", exact: true })).toHaveAttribute("href", "/hot");
  const mobileCard = page.locator('[data-item-id="fixture-a"]');
  await expect(mobileCard.locator("header time")).toBeVisible();
  const rowBounds = await mobileCard.boundingBox();
  assert.ok(rowBounds && rowBounds.x === 0 && rowBounds.width === 390, "phone cards use the full row, edge to edge, without a separate time column");
  await page.getByRole("button", { name: "收藏", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("amp-starred-items")!)[0]).sort()), ["id", "savedAt", "type"]);
  await page.getByRole("button", { name: /^收起/ }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeHidden();
  await page.getByRole("button", { name: /^展开/ }).filter({ visible: true }).click();
  await page.getByRole("spinbutton", { name: "跳到第几页" }).fill("51");
  await page.getByRole("button", { name: "跳转", exact: true }).click();
  await expect(page).toHaveURL(/page=51/);
  assert(calls.some((path) => path.includes("/api/site/pool?") && path.includes("page=51")));
  await page.getByRole("heading", { name: "可核对的矿业动态" }).getByRole("link").click();
  await expect(page.getByRole("navigation", { name: "底部导航" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "合成矿企（Fixture Mining）" })).toBeVisible();
  await expect(page.getByRole("link", { name: "公司资料原始依据" })).toHaveAttribute("href", "https://example.invalid/company");
  await expect(page.getByRole("link", { name: "合成许可说明" })).toHaveAttribute("href", "https://example.invalid/license");
  await expect(page.getByRole("link", { name: "合成相关法规" })).toHaveAttribute("href", "/policies/policy-fixture");
  const readingTools = page.getByRole("navigation", { name: "阅读工具" });
  await expect(readingTools.getByRole("link", { name: "打开原文" })).toHaveAttribute("href", "https://example.invalid/source");
  // The article page is a document of its own (TASK-0904): its history count is what an outline jump could grow.
  const historyPosition = await page.evaluate(() => history.length);
  await readingTools.getByRole("button", { name: "目录", exact: true }).click();
  const outlineDialog = page.getByRole("dialog", { name: "文章目录" });
  await expect(outlineDialog.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  const grip = await outlineDialog.getByRole("heading", { name: "文章目录" }).boundingBox();
  assert.ok(grip);
  await page.mouse.move(grip.x + 12, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x + 12, grip.y + 140, { steps: 5 });
  await page.mouse.up();
  await expect(outlineDialog).toHaveCount(0);
  await readingTools.getByRole("button", { name: "目录", exact: true }).click();
  await page.getByRole("navigation", { name: "手机文章目录" }).getByRole("link", { name: "正文第一节" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/#section-one$/);
  assert.equal(await page.evaluate(() => history.length), historyPosition, "outline navigation does not insert a back-history entry");
  await readingTools.getByRole("button", { name: "目录", exact: true }).click();
  await page.getByRole("navigation", { name: "手机文章目录" }).getByRole("link", { name: "正文第二节" }).click();
  await expect(page).toHaveURL(/#section-two$/);
  await readingTools.getByRole("button", { name: "目录", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "手机文章目录" }).getByRole("link", { name: "正文第二节" })).toHaveAttribute("aria-current", "location");
  await outlineDialog.getByRole("button", { name: "关闭", exact: true }).click();
  const picture = page.getByRole("button", { name: "查看大图：合成矿山图片" });
  await picture.click();
  await expect(page.getByRole("dialog", { name: "文章图片" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picture).toBeFocused();
  await page.route("**/og/posters/fixture-a.png", (route) => route.fulfill({ status: 503, body: "unavailable" }));
  await page.mouse.wheel(0, -500);
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.getByRole("button", { name: "分享图片", exact: true }).click();
  const poster = page.getByRole("dialog", { name: "分享图片" });
  await expect(poster.getByText("图片没读出来。")).toBeVisible();
  await page.unroute("**/og/posters/fixture-a.png");
  await page.route("**/og/posters/fixture-a.png", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBusAAAAASUVORK5CYII=", "base64"),
    }),
  );
  await poster.getByRole("button", { name: "重试" }).click();
  await expect(poster.getByRole("img")).toBeVisible();
  await expect(poster.getByRole("link", { name: "保存图片" })).toHaveAttribute("download", "aimine-fixture-a.png");
  await page.keyboard.press("Escape");

  await openQualifiedReader(page);
  added = true;
  await checkVersionOnFocus(page, "1");
  // At the top of a live list the new card simply appears (TASK-0587, Owner 2026-11-07: “慢慢的浮现出来”).
  await expect(page.getByRole("heading", { name: "新到的矿业动态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载最新" })).toHaveCount(0);
  await openQualifiedReader(page, "/starred", "2");
  // The saved page is the rewritten one (TASK-0942): a row per save; an unread one carries a dot, a read one nothing.
  const savedRow = page.locator('[data-saved-row="fixture-a"]');
  await expect(savedRow).toContainText("可核对的矿业动态");
  await expect(savedRow.getByRole("img", { name: "未读" })).toHaveCount(0);
  // A check that fails keeps the last reading, and there is nothing in it for the reader to do.
  await page.route("**/api/site/items/saved?**", (route) => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
  const missed = page.waitForResponse((response) => response.url().includes("/api/site/items/saved?") && response.status() === 503);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await missed;
  await expect(savedRow).toContainText("可核对的矿业动态");
  await expect(page.locator("[data-saved-unknown], .foot-line")).toHaveCount(0);
  await page.unroute("**/api/site/items/saved?**");
  withdrawn = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('[data-saved-gone="1"]')).toContainText("1 条收藏已经不公开了。");
  await expect(savedRow).toHaveCount(0);
  phase = "theme navigation";
  await page.goto(`${origin}/more`);
  await page.getByRole("group", { name: "外观" }).getByText("跟随系统").click();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const other = await context.newPage();
  await other.goto(`${origin}/more`);
  await other.evaluate(() => localStorage.setItem("amp-theme", "dark"));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const font = (on: Page, name: string) => on.getByRole("group", { name: "字体" }).getByText(name, { exact: true });
  await font(page, "浏览器默认").click();
  await expect(other.locator("html")).toHaveAttribute("data-font", "browser");
  await page.reload();
  await expect(page.getByRole("radio", { name: "浏览器默认" })).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-font", "browser");
  await font(other, "默认").click();
  await expect(page.locator("html")).toHaveAttribute("data-font", "system");
  phase = "theme close other";
  await other.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
});

test("a combined withdrawal and arrival removes the old card and, at the top of a live list, shows the new card at once", { timeout: 30000 }, async (t) => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  t.after(async () => {
    t.diagnostic(`last reader phase: ${phase}`);
    await context.close();
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openQualifiedReader(page);
  // An editor made the card "summary only": it leaves every list, as a withdrawal does.
  withdrawnAs = "summary-only";
  t.after(() => {
    withdrawnAs = "unavailable";
  });
  withdrawn = true;
  added = true;
  await checkVersionOnFocus(page, "2");
  await expect(page.getByText("有 1 条内容已撤回，已从列表移除", { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "新到的矿业动态" })).toBeVisible();
  await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载最新" })).toHaveCount(0);
});

test("further down a live list, arrivals wait behind a small button that goes back to the top and shows them", { timeout: 30000 }, async (t) => {
  deepTimeline = true;
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  t.after(async () => {
    deepTimeline = false;
    added = false;
    await context.close();
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openQualifiedReader(page, "/");
  await page.mouse.wheel(0, 1600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  added = true;
  await checkVersionOnFocus(page, "1");
  const pill = page.getByRole("button", { name: "↑ 有新资讯", exact: true });
  await expect(pill).toBeVisible();
  assert.ok((await page.evaluate(() => window.scrollY)) > 400, "the page did not move under the reader");
  await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
  await pill.click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(240);
  await expect(pill).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "更新后的矿业动态" }).first()).toBeVisible();
});

test("a withdrawal elsewhere on the site leaves the open page, its position and its notices untouched", { timeout: 30000 }, async (t) => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN" });
  t.after(async () => {
    readerWithdrawalVersion = "1";
    delayNextVersionBody = false;
    t.diagnostic(`last reader phase: ${phase}`);
    await context.close();
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openQualifiedReader(page);
  let reloads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/all.data") reloads++;
  });
  // Another article was withdrawn or a report regrouped: the counter moves, nothing on this page is affected.
  readerWithdrawalVersion = "2";
  const asked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/site/items/availability");
  await checkVersionOnFocus(page, "2", "1");
  assert.ok(new URL((await asked).url()).searchParams.get("ids")?.split(",").includes("fixture-a"), "the page asks about the cards it shows");
  await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
  await expect(page.getByText("已撤回", { exact: false })).toHaveCount(0);
  await expect(page.getByText("正在更新当前页面", { exact: false })).toHaveCount(0);
  assert.equal(reloads, 0, "nothing on this page changed, so it is not read again");
  // A later check with no change keeps it that way.
  // Headers can arrive while JSON is still streaming; a new focus must wait for the current check to finish.
  delayNextVersionBody = true;
  await checkVersionOnFocus(page, "2", "1");
  await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
  assert.equal(reloads, 0);
  // News arriving together with another unrelated change still shows up: at the top of a live list, at once.
  added = true;
  readerWithdrawalVersion = "3";
  await checkVersionOnFocus(page, "3");
  await expect(page.getByRole("heading", { name: "新到的矿业动态" })).toBeVisible();
  await expect(page.getByRole("button", { name: "加载最新", exact: true })).toHaveCount(0);
  await expect(page.getByText("已撤回", { exact: false })).toHaveCount(0);
});

for (const change of ["unavailable", "summary-only"] as const) {
  test(`an article opened from a copy fetched just before it became ${change} is checked and read again`, { timeout: 30000 }, async (t) => {
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN" });
    t.after(async () => {
      withdrawn = false;
      withdrawnAs = "unavailable";
      t.diagnostic(`last reader phase: ${phase}`);
      await context.close();
    });
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await openQualifiedReader(page);
    // An article page opened as a whole document (from an old page, a link from elsewhere or a reload) may be answered
    // by a shared cache with a copy made a few seconds before the article was taken down or cut to a summary
    // (TASK-0672). That copy carries the versions it was made under; the page's first check finds them moved and reads
    // the article again, so the full text in that copy is not left on screen. (Since TASK-0908 the list here is the
    // rewrite's too, so a press on its link is an in-page navigation; the document is opened directly instead.)
    phase = "stale copy: fetch";
    const copy = await page.request.get(`${origin}/items/fixture-a`);
    assert.equal(copy.status(), 200);
    const body = await copy.body(),
      contentType = copy.headers()["content-type"]!;
    withdrawnAs = change;
    withdrawn = true;
    let reused = false;
    await page.route(`${origin}/items/fixture-a`, (route) => {
      if (reused || route.request().resourceType() !== "document") return route.continue();
      reused = true;
      return route.fulfill({ status: 200, contentType, body });
    });
    phase = "stale copy: open";
    const reread = page.waitForRequest((request) => new URL(request.url()).pathname === "/items/fixture-a.data" && !request.headers()["sec-purpose"]);
    await page.goto(`${origin}/items/fixture-a`);
    phase = "stale copy: asked";
    await reread;
    assert.ok(reused, "the cached copy was what opened");
    if (change === "unavailable") await expect(page.getByRole("heading", { level: 1, name: detail.title, exact: true })).toHaveCount(0);
  });
}

/** The page comes with two of them; two more load on the way down, the last at a press. */
async function loadDeepTimeline(page: Page) {
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width / 2, Math.min(600, viewport.height - 100));
  for (const size of [30, 40]) {
    // Scroll the viewport like a reader; a card node can be replaced during loader refresh.
    await page.mouse.wheel(0, await page.evaluate(() => document.documentElement.scrollHeight));
    await expect.poll(() => page.locator("[data-card-key]").count()).toBeGreaterThanOrEqual(size);
  }
  await page.getByRole("button", { name: "看更早的", exact: true }).click();
  await expect(page.locator("[data-card-key]")).toHaveCount(50);
}

for (const scenario of ["arrivals", "revision check", "reader scroll during check"] as const) {
  test(`return to the filtered fourth pool page after detail reload respects ${scenario}`, { timeout: 30000 }, async (t) => {
    deepPool = true;
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, reducedMotion: "reduce" });
    let releaseCheck = () => {};
    t.after(async () => {
      releaseCheck();
      deepPool = false;
      added = false;
      readerWithdrawalVersion = "1";
      await context.close();
    });
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    // The rewritten 全部动态 (TASK-0908) lists reading groups, always counted as groups, and moves the retired
    // channel switch's address to its address today (TASK-0906).
    const path = "/all?category=commodity_market&page=4";
    await openQualifiedReader(page, path);
    const fourth = page.getByRole("navigation", { name: "分页" }).getByRole("link", { name: "4", exact: true });
    await expect(fourth).toHaveAttribute("aria-current", "page");
    const link = page.locator('[data-item-id="fixture-a"] h3 a');
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(200);
    // Wheel the article to about 350px, then point at it. CI saw the article outside the viewport right after
    // the hover twice (#358), which nine local runs and 36 runs under load never reproduced; a hover that has to
    // scroll (something covered the link) moves it. So the placement is retried and the last attempt says where
    // the link was and what covered it.
    let top = 0,
      seen = "";
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.mouse.move(800, 500);
      await page.mouse.wheel(0, (await link.evaluate((node) => node.getBoundingClientRect().top)) - 350);
      await expect.poll(async () => Math.abs((await link.evaluate((node) => node.getBoundingClientRect().top)) - 350)).toBeLessThan(30);
      await link.hover();
      [top, seen] = await link.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + 5, box.top + 5);
        const covered = hit && hit !== node && !node.contains(hit) ? `${hit.tagName}.${String((hit as HTMLElement).className).slice(0, 60)}` : "none";
        return [box.top, `scrollY=${Math.round(scrollY)} covered=${covered}`] as const;
      });
      if (top > 72 && top < 800) break;
    }
    assert.ok(top > 72 && top < 800, `the selected article is in the reader's viewport before opening it (top=${top} ${seen})`);
    await link.click();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    // The router can update the address before the detail subtree replaces the list.
    await expect(page.getByRole("heading", { level: 1, name: detail.title, exact: true })).toBeVisible();
    // The reading finishes loading only once the page's scripts run (TASK-0904: an article opened as a whole document
    // shows its server HTML first, and a press before then does nothing).
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    await page.getByRole("button", { name: "收藏", exact: true }).click();
    await expect(page.getByRole("button", { name: "取消收藏", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    await page.getByRole("button", { name: "取消收藏", exact: true }).click();
    added = true;
    if (scenario === "revision check") readerWithdrawalVersion = "2";
    if (scenario === "reader scroll during check") {
      const gate = new Promise<void>((resolve) => {
        releaseCheck = resolve;
      });
      await page.route(
        `${origin}/api/site/content-version`,
        async (route) => {
          await gate;
          await route.continue();
        },
        { times: 1 },
      );
    }
    const before = calls.length;
    await page.getByRole("link", { name: "返回", exact: true }).click();
    await expect(page).toHaveURL(`${origin}${path}`);
    await expect(fourth).toHaveAttribute("aria-current", "page");
    // The list is read again on the way back, with what has arrived since.
    await expect.poll(() => calls.slice(before).some((call) => call.startsWith("/api/site/pool?") && call.includes("page=4"))).toBe(true);
    let expectedTop = top;
    if (scenario === "reader scroll during check") {
      await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "true");
      const beforeScroll = await page.evaluate(() => scrollY);
      await page.mouse.move(800, 500);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(beforeScroll + 300);
      expectedTop = await link.evaluate((node) => node.getBoundingClientRect().top);
      releaseCheck();
    }
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
    await expect.poll(async () => Math.abs((await link.evaluate((node) => node.getBoundingClientRect().top)) - expectedTop)).toBeLessThan(80);
    // The existing layout-settle pass must not move a restored reader again.
    await page.waitForTimeout(300);
    assert.ok(Math.abs((await link.evaluate((node) => node.getBoundingClientRect().top)) - expectedTop) < 80);
  });
}

test("a new category starts at the top while Back restores the prior category depth", { timeout: 45000 }, async (t) => {
  deepTimeline = true;
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(async () => {
    deepTimeline = false;
    await context.close();
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openQualifiedReader(page, "/");
  await loadDeepTimeline(page);
  const before = calls.length;
  await page.getByRole("combobox", { name: "分类", exact: true }).selectOption("project_development");
  await expect(page).toHaveURL(`${origin}/?category=project_development`);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(150);
  await expect.poll(() => page.locator("[data-card-key]").count()).toBeLessThan(50);
  // Nearing the end may load the next page. It must not restore the last one, which waited for a press.
  assert.ok(!calls.slice(before).some((url) => url.includes("category=project_development") && url.includes(`cursor=${DEEP_PAGES - 1}`)));
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/`);
  await expect(page.locator("[data-card-key]")).toHaveCount(50);
});

for (const width of [390, 1440]) {
  test(`return from the last timeline page revalidates its depth and restores the article anchor at ${width}px`, { timeout: 45000 }, async (t) => {
    deepTimeline = true;
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    t.after(async () => {
      deepTimeline = false;
      await context.close();
    });
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await openQualifiedReader(page, "/");
    await loadDeepTimeline(page);
    added = true;
    await checkVersionOnFocus(page, "1");
    // Far down the list, the arrival waits behind “↑ 有新资讯” (TASK-0587); the button shows it.
    await page.getByRole("button", { name: "↑ 有新资讯", exact: true }).click();
    await expect(page.getByRole("button", { name: "↑ 有新资讯", exact: true })).toHaveCount(0);
    const link = page.locator('[data-card-key="fixture-a"] h3 a');
    // The old cards can still exist while the new loader data is committing.
    // The refreshed last card proves that all the fresh pages have rendered.
    await expect(link).toHaveText("更新后的矿业动态");
    await expect(page.locator("[data-card-key]")).toHaveCount(50);
    await expect(page.getByText("正在加载", { exact: true })).toHaveCount(0);
    await link.evaluate((node) => {
      sessionStorage.removeItem("fixture-click-top");
      node.addEventListener("click", () => sessionStorage.setItem("fixture-click-top", String(node.getBoundingClientRect().top)), {
        once: true,
        capture: true,
      });
    });
    // A reader's wheel input supersedes any delayed restoration from "load latest".
    await page.mouse.move(width / 2, 500);
    await page.mouse.wheel(0, await page.evaluate(() => document.documentElement.scrollHeight));
    await link.hover();
    const topBeforeClick = await link.evaluate((node) => node.getBoundingClientRect().top);
    const homeKey = await page.evaluate(() => history.state.key);
    await link.click();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    await expect(page.getByRole("heading", { name: "可核对的矿业动态", exact: true })).toBeVisible();
    // Click dispatch may scroll the target after hover; return must restore the actual clicked position.
    const capturedTop = await page.evaluate(() => sessionStorage.getItem("fixture-click-top"));
    assert.notEqual(capturedTop, null);
    const top = Number(capturedTop);
    assert.ok(Number.isFinite(top));
    t.diagnostic(`position before click ${topBeforeClick}; at click ${top}`);
    t.diagnostic(
      `saved last-page position: ${await page.evaluate((key) => {
        const saved = JSON.parse(sessionStorage.getItem(`amp:list:${key}`) ?? "null");
        return JSON.stringify(saved && { scrollY: saved.scrollY, anchor: saved.anchor, batches: saved.data.batches });
      }, homeKey)}`,
    );
    await page.goBack();
    await expect(page.locator("[data-card-key]")).toHaveCount(50);
    await expect.poll(async () => Math.abs((await link.evaluate((node) => node.getBoundingClientRect().top)) - top)).toBeLessThan(80);
    assert.ok(
      (await page.evaluate(() => sessionStorage.getItem(`amp:list:${history.state.key}`)))?.includes('"cards":[]'),
      "restoration keeps references and depth, not stale article copies",
    );
  });
  test(`return to feed keeps pointer titles quiet and keyboard focus visible at ${width}px`, { timeout: 30000 }, async (t) => {
    withLead = true;
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    t.after(async () => {
      withLead = false;
      await context.close();
    });
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await openQualifiedReader(page, "/");
    const title = page.locator("h3 a").filter({ hasText: "可核对的矿业动态" });
    await title.click();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    if (width === 1440) {
      // The jump adds no step to Back. (The rewritten article page is a document of its own, TASK-0904: its history
      // count, not the old router's index, is what a jump could grow.)
      const position = await page.evaluate(() => history.length);
      const current = page.getByRole("navigation", { name: "本文目录" }).getByRole("link", { name: "正文第二节" });
      await current.click();
      await expect(current).toHaveAttribute("aria-current", "location");
      assert.equal(await page.evaluate(() => history.length), position);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const target = document.getElementById("section-two")!;
            const landed = target.getBoundingClientRect().top <= (parseFloat(getComputedStyle(target).scrollMarginTop) || 0) + 1;
            return window.scrollY > 0 && (landed || window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4);
          }),
        )
        .toBe(true);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(current).not.toHaveAttribute("aria-current", "location");
    }
    await page.goBack();
    await expect(title).toBeVisible();
    // Wait for the existing second layout-settle pass, which used to steal focus again.
    await page.waitForTimeout(200);
    assert.equal(await title.evaluate((el) => el.matches(":focus-visible")), false, "mouse return must not add a title outline");
    assert.equal(await title.evaluate((el) => el === document.activeElement), false, "position restore must not invent pointer focus");
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    for (let i = 0; i < 60 && !(await title.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(title).toBeFocused();
    assert.equal(await title.evaluate((el) => el.matches(":focus-visible")), true);
    assert.equal(await title.evaluate((el) => getComputedStyle(el).outlineStyle), "none", "keyboard focus does not draw a box around text");
    assert.equal(await title.evaluate((el) => getComputedStyle(el).textDecorationLine), "underline");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    await page.goBack();
    await expect(title).toBeFocused();
    await page.keyboard.press("Tab");
    assert.equal(await title.evaluate((el) => el === document.activeElement), false, "reader can continue keyboard navigation");
  });
}

test("saved references import/export and partial refresh preserve usable content without resurrecting withdrawals", { timeout: 60000 }, async () => {
  withdrawn = false;
  added = false;
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    try {
      const blocked = await isolateBrowser(context, [origin]);
      await context.addInitScript(() =>
        localStorage.setItem(
          "amp-starred-items",
          JSON.stringify(Array.from({ length: 101 }, (_, i) => ({ type: "item", id: i === 0 ? "fixture-a" : `saved${i}`, savedAt: "2026-01-01" }))),
        ),
      );
      const page = await context.newPage();
      let mode: "ok" | "partial" | "failed" = "ok";
      await page.route("**/api/site/items/saved?**", (route) => {
        const ids = new URL(route.request().url()).searchParams.get("ids")!.split(",");
        if (mode === "failed" || (mode === "partial" && !ids.includes("fixture-a")))
          return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
        const missing = mode === "partial" ? ["fixture-a"] : [];
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: ids.filter((id) => !missing.includes(id)).map((id) => ({ ...card(), id, title: id === "fixture-a" ? "可核对的矿业动态" : `收藏 ${id}` })),
            unavailableIds: missing,
          }),
        });
      });
      // The saved page is the rewritten one (TASK-0942, TASK-1043). Only articles are saved, so it opens on them: a row per
      // save, backup and import in one place.
      await page.goto(`${origin}/starred`);
      const row = (id: string) => page.locator(`[data-saved-row="${id}"]`);
      const said = page.locator("[data-saved-unknown], .foot-line span");
      await expect(row("fixture-a")).toContainText("可核对的矿业动态");
      await page.locator("[data-saved-device] input[type=file]").setInputFiles({
        name: "saved.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            version: 1,
            starred: [{ type: "item", id: "imported", savedAt: "2026-02-01", title: "不能导入正文副本" }],
            read: ["fixture-a"],
            theme: "auto",
          }),
        ),
      });
      await expect(said).toContainText("新增追踪和收藏 1 条、已读记录 1 条");
      await expect(row("imported")).toContainText("收藏 imported");
      // The imported read record takes the unread dot off that row; a save never opened keeps its dot.
      await expect(row("fixture-a").getByRole("img", { name: "未读" })).toHaveCount(0);
      await expect(row("imported").getByRole("img", { name: "未读" })).toHaveCount(1);
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "备份", exact: true }).click();
      await page.getByRole("menuitem", { name: "导出备份", exact: true }).click();
      const download = await downloadPromise;
      const bundle = JSON.parse(readFileSync((await download.path())!, "utf8"));
      assert.equal(bundle.starred.length, 102);
      assert.deepEqual(bundle.read, ["fixture-a"]);
      assert.ok(!JSON.stringify(bundle).includes("不能导入正文副本"));
      assert.deepEqual(Object.keys(bundle.starred[0]).sort(), ["id", "savedAt", "type"]);
      await expect(said).toHaveText("已导出");
      await expect(said).toHaveCount(0, { timeout: 10_000 });
      mode = "partial";
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(row("fixture-a")).toHaveCount(0);
      await expect(page.locator('[data-saved-gone="1"]')).toBeVisible();
      await expect(row("saved100")).toContainText("收藏 saved100");
      await expect(said).toHaveCount(0);
      mode = "failed";
      const failed = page.waitForResponse((response) => response.url().includes("/api/site/items/saved?") && response.status() === 503);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await failed;
      await expect(said).toHaveCount(0);
      await expect(row("fixture-a"), "a failed check does not bring back what was withdrawn").toHaveCount(0);
      await expect(row("saved100")).toContainText("收藏 saved100");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      assert.deepEqual(blocked, []);
    } finally {
      await context.close();
    }
  }
});

test("news search runs alongside its optional policy search, and invalid dates retain editable filters", { timeout: 20000 }, async () => {
  Object.assign(searchTimes, { newsStart: 0, newsEnd: 0, policyStart: 0, policyEnd: 0 });
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.goto(`${origin}/all?q=${encodeURIComponent("并行测试")}`);
    await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
    assert.ok(Math.max(searchTimes.newsStart, searchTimes.policyStart) < Math.min(searchTimes.newsEnd, searchTimes.policyEnd), JSON.stringify(searchTimes));
    const started = Date.now();
    await page.goto(`${origin}/all?q=${encodeURIComponent("超时测试")}`, { timeout: 9000 });
    await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
    assert.ok(Date.now() - started < 8000, "an optional stalled search must have a bounded deadline");
    const response = await page.goto(`${origin}/all?from=2026-10-16&to=2026-10-15&mineral=${encodeURIComponent("铜")}`);
    assert.equal(response!.status(), 400);
    await expect(page.getByRole("alert")).toContainText("开始日期不能晚于结束日期");
    await expect(page.getByLabel("从", { exact: true })).toHaveValue("2026-10-16");
    await expect(page.getByLabel("到", { exact: true })).toHaveValue("2026-10-15");
    await expect(page.getByRole("combobox", { name: "矿种", exact: true })).toHaveValue("铜");
    // A day applies as it is chosen, like every other condition.
    await page.getByLabel("到", { exact: true }).fill("2026-10-17");
    await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
    assert.ok(calls.some((url) => url.includes("mineral=%E9%93%9C") && url.includes("to=2026-10-17")));
  } finally {
    await context.close();
  }
});

/** Everything `pattern` answers waits until the returned function is called. */
async function hold(page: Page, pattern: RegExp): Promise<() => Promise<void>> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = async (route: Route) => {
    await gate;
    await route.continue().catch(() => {});
  };
  await page.route(pattern, wait);
  return async () => {
    release();
    await page.unroute(pattern, wait);
  };
}
/** Its scripts are up. */
const awake = (page: Page) => page.waitForFunction(() => !("settling" in document.documentElement.dataset));
const PAGE_DATA = /\.data(?:\?|$)/;

test("what was taken down while the reader was on another page does not come back from memory on Back", { timeout: 30000 }, async (t) => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN" });
  t.after(async () => {
    withdrawn = false;
    await context.close();
  });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  await openQualifiedReader(page);
  const title = page.getByRole("heading", { name: "可核对的矿业动态" });
  // Every page asks once as it comes. It has its answer before the next press, and before anything is taken down.
  const follow = async (link: Locator) => {
    const answer = page.waitForResponse(`${origin}/api/site/content-version`);
    await link.click();
    await answer;
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toHaveAttribute("aria-busy", "false");
  };
  await follow(page.getByRole("link", { name: "可核对的矿业动态" }).first());
  await expect(page).toHaveURL(`${origin}/items/fixture-a`);
  await expect(title).toBeVisible();
  await follow(page.locator('header nav a[href="/"]'));
  await expect(page).toHaveURL(`${origin}/`);
  withdrawn = true;
  await checkVersionOnFocus(page, "2", "1");
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/items/fixture-a`);
  await expect(title).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/all`);
  await expect(title).toHaveCount(0);
});

test("a page keeps what it shows through every try that fails, and one that never opened goes on saying so", { timeout: 30000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await openQualifiedReader(page);
    const title = page.getByRole("heading", { name: "可核对的矿业动态" });
    const fail = (route: Route) => route.abort("failed");
    await page.route(PAGE_DATA, fail);
    const tryAgain = async () => {
      const failed = page.waitForEvent("requestfailed", (request) => PAGE_DATA.test(request.url()));
      await page
        .getByRole("button", { name: "重试" })
        .or(page.getByRole("link", { name: "重试" }))
        .click();
      await failed;
    };
    await page.locator('main a[href^="/all?category="]:visible').first().click();
    await expect(page.getByText("没读到新的，这里还是原来的内容")).toBeVisible();
    for (let i = 0; i < 3; i++) await tryAgain();
    await expect(page.getByText("没读到新的，这里还是原来的内容")).toBeVisible();
    await expect(title).toBeVisible();
    await page.getByRole("link", { name: "可核对的矿业动态" }).first().click();
    await expect(page.getByRole("heading", { name: "网络没接上" })).toBeVisible();
    for (let i = 0; i < 3; i++) await tryAgain();
    await expect(page.getByRole("heading", { name: "网络没接上" })).toBeVisible();
    await page.unroute(PAGE_DATA, fail);
    await page.getByRole("link", { name: "重试" }).click();
    await expect(title).toBeVisible();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("with no network the way back and what the page has itself still open, and only the rest is refused", { timeout: 30000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await openQualifiedReader(page);
    await page.getByRole("link", { name: "可核对的矿业动态" }).first().click();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    await context.setOffline(true);
    await expect(page.getByText("断网了，这一页还能接着看")).toBeVisible();
    await page.locator('header nav a[href="/metals"]').click();
    await expect(page.getByText("断网了，连上网才打得开")).toBeVisible();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    await page.goBack();
    await expect(page).toHaveURL(`${origin}/all`);
    await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
    await expect(page.getByText("断网了，这一页还能接着看")).toBeVisible();
    await context.setOffline(false);
    await page.goto(`${origin}/agent`);
    await awake(page);
    await context.setOffline(true);
    await expect(page.getByText("断网了，这一页还能接着看")).toBeVisible();
    await page.getByRole("button", { name: "智利", exact: true }).click();
    await expect(page).toHaveURL(/country=CL/);
  } finally {
    await context.close();
  }
});

test("a page put back by the browser on its way out lights its own section, and that section pressed stays on it", { timeout: 30000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await openQualifiedReader(page);
    const tabs = page.getByRole("navigation", { name: "底部导航" });
    const lit = tabs.locator("a[aria-current]");
    await hold(page, /\/policies\.data/);
    const leave = async () => {
      await tabs.getByRole("link", { name: "法律法规" }).click();
      await expect(lit).toHaveText("法律法规");
    };
    await leave();
    // As it comes out of the back-forward cache: the way it was on is still open.
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await expect(lit).toHaveText("资讯");
    await expect(page.locator("[data-going]")).toHaveCount(0);
    await tabs.getByRole("link", { name: "资讯" }).click();
    await expect(lit).toHaveText("资讯");
    // Pressed while the other is on its way, it takes that back.
    await leave();
    await tabs.getByRole("link", { name: "资讯" }).click();
    await expect(lit).toHaveText("资讯");
  } finally {
    await context.close();
  }
});

test("the header's search keeps what is being typed when the scripts start and when an answer comes", { timeout: 30000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const start = await hold(page, /\/assets\/.*\.js/);
    await page.goto(`${origin}/all`, { waitUntil: "commit" });
    const field = page.locator("#header-search");
    await field.click();
    await page.keyboard.type("铜矿");
    await start();
    await awake(page);
    await expect(field).toHaveValue("铜矿");
    const answer = await hold(page, PAGE_DATA);
    await field.press("Enter");
    await field.focus();
    await page.keyboard.press("End");
    await page.keyboard.type(" 智利");
    await answer();
    await expect(page).toHaveURL(/q=/);
    await expect(field).toHaveValue("铜矿 智利");
  } finally {
    await context.close();
  }
});

test("the way to the search on a page that is not there leads to the field this screen has", { timeout: 30000 }, async () => {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
    try {
      await isolateBrowser(context, [origin]);
      const page = await context.newPage();
      assert.equal((await page.goto(`${origin}/nope`))!.status(), 404);
      await awake(page);
      await page.getByRole("main").getByRole("link", { name: "搜索资讯与法规" }).click();
      await expect(width > 960 ? page.locator("#header-search") : page.getByRole("dialog").getByRole("searchbox")).toBeFocused();
      await expect(page).toHaveURL(`${origin}/nope`);
    } finally {
      await context.close();
    }
  }
});

test("phone search takes what was typed while it was on its way, and says when it cannot come", { timeout: 30000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const layer = /\/assets\/panel-.*\.js/;
    const fail = (route: Route) => route.abort("failed");
    await page.route(layer, fail);
    await page.goto(origin);
    await page.getByRole("link", { name: "搜索", exact: true }).click();
    await expect(page.getByText("搜索没读出来。")).toBeVisible();
    await page.unroute(layer, fail);
    const come = await hold(page, layer);
    await page.getByRole("button", { name: "重试" }).click();
    await page.keyboard.type("copper");
    await come();
    await expect(page.getByRole("dialog", { name: "搜索", exact: true }).getByRole("searchbox")).toHaveValue("copper");
  } finally {
    await context.close();
  }
});

test("phone search opens in the tap, contains keyboard focus, reuses local queries and closes on navigation or desktop resize", {
  timeout: 30000,
}, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    const blocked = await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    const trigger = page.getByRole("link", { name: "搜索", exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "搜索", exact: true });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole("searchbox");
    await expect(input).toBeFocused();
    assert.equal(await input.evaluate((element) => getComputedStyle(element).fontSize), "16px");
    await input.press("Enter");
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press("Tab");
      assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement)), true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
    await trigger.click();
    await input.fill(" 铜矿扩建 ");
    await input.press("Enter");
    await expect(page).toHaveURL(/q=%E9%93%9C%E7%9F%BF%E6%89%A9%E5%BB%BA/);
    await expect(dialog).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("amp-recent-searches")!)), ["铜矿扩建"]);
    await page.goto(origin);
    await trigger.click();
    await expect(dialog.getByRole("link", { name: "铜矿扩建", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "清除记录" }).click();
    await expect(dialog.getByRole("region", { name: "最近搜索" })).toHaveCount(0);
    assert.equal(await page.evaluate(() => localStorage.getItem("amp-recent-searches")), null);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
  } finally {
    await context.close();
  }
});

test("phone navigation retries independently of search and removes earlier hot links on reopening", { timeout: 20000 }, async () => {
  withdrawn = false;
  added = false;
  searchNavigationMode = "error";
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    const blocked = await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByRole("link", { name: "搜索", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "搜索", exact: true });
    await expect(dialog.getByText("主题和热点没读出来。", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("searchbox")).toBeEditable();
    searchNavigationMode = "ready";
    await dialog.getByRole("button", { name: "重试" }).click();
    await expect(dialog.getByRole("link", { name: "合成矿企主题" })).toHaveAttribute("href", "/topics/synthetic-mine");
    await expect(dialog.getByRole("link", { name: /已确认的矿业热点/ })).toHaveAttribute("href", "/story/synthetic-story");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    searchNavigationMode = "empty";
    const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/site/search/suggestions");
    await page.getByRole("link", { name: "搜索", exact: true }).click();
    await loaded;
    await expect(dialog.getByRole("link", { name: /已确认的矿业热点/ })).toHaveCount(0);
    await expect(dialog.getByRole("link", { name: "合成矿企主题" })).toHaveCount(0);
    await expect(dialog.getByRole("link", { name: "查看热点榜" })).toBeVisible();
    assert.deepEqual(blocked, []);
  } finally {
    searchNavigationMode = "ready";
    await context.close();
  }
});

test("reading the changelog clears its local unread marker while a newer release restores it", { timeout: 20000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  await isolateBrowser(context, [origin]);
  const page = await context.newPage();
  try {
    changelogVersion = "2026-10-17T12:30";
    await page.goto(`${origin}/more`);
    // The mark is on the "更多" button of every page, and on 更新日志 in its menu (TASK-1043).
    const menu = page.locator('details[data-more-menu="phone"]').filter({ visible: true });
    const unread = menu.locator("summary").getByRole("img", { name: "有未读更新" });
    await expect(unread).toBeVisible();
    await menu.locator("summary").click();
    const link = menu.getByRole("link", { name: /^更新日志/ });
    await expect(link.getByRole("img", { name: "有未读更新" })).toBeVisible();
    await link.click();
    await expect(page.getByRole("heading", { name: "合成阅读更新" })).toBeVisible();
    await page.goto(`${origin}/more`);
    await expect(menu.getByRole("img", { name: "有未读更新", includeHidden: true })).toHaveCount(0);
    changelogVersion = "2026-10-18T12:30";
    await page.reload();
    await expect(unread).toBeVisible();
  } finally {
    changelogVersion = null;
    await context.close();
  }
});

for (const width of [390, 1440])
  test(`the unread switch leaves an event out once its pick was read, and stays on through a visit at ${width}px`, { timeout: 30000 }, async () => {
    unreadGroup = true;
    withLead = true;
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    try {
      await isolateBrowser(context, [origin]);
      const page = await context.newPage();
      await page.goto(origin);
      const toggle = page.getByRole("switch", { name: "只看未读", exact: true });
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(page.getByRole("heading", { name: "可核对的矿业动态" })).toBeVisible();
      await page.getByRole("button", { name: "摘要：可核对的矿业动态", exact: true }).click();
      await page.getByRole("button", { name: "这条消息另有 1 家报道", exact: true }).click();
      const other = page.getByRole("link", { name: /^新到的矿业动态/ });
      await expect(other).toBeVisible();
      await expect(other).not.toContainText("已读");
      await page.screenshot({ path: `.verify/group-unread-${width}.png` });
      await other.click();
      await expect(page.getByRole("heading", { name: "新到的矿业动态", exact: true })).toBeVisible();
      // The article counts as read once its page is running (the rewritten page is a document of its own, TASK-0904).
      const read = () => page.evaluate(() => localStorage.getItem("amp-read-items") ?? "");
      await expect.poll(read).toContain("fixture-b");
      await page.goBack();
      // Another outlet's report of it was read, its pick was not (TASK-1043: an event is read once, by its picks).
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(other).toContainText("已读");
      await page.getByRole("heading", { name: "可核对的矿业动态" }).getByRole("link").click();
      await expect(page).toHaveURL(`${origin}/items/fixture-a`);
      await expect.poll(read).toContain("fixture-a");
      await page.goBack();
      await expect(page.getByText("没有没读过的了", { exact: true })).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await toggle.click();
      await expect(page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "可核对的矿业动态" }) })).toContainText("已读");
    } finally {
      unreadGroup = false;
      withLead = false;
      await context.close();
    }
  });

test("phone feed scope and sheet preserve mining filters and close on desktop resize", { timeout: 30000 }, async (t) => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  context.setDefaultTimeout(5000);
  let filterPhase = "open phone page";
  t.after(() => t.diagnostic(`last filter phase: ${filterPhase}`));
  let releaseChoices!: () => void;
  const choicesReady = new Promise<void>((resolve) => {
    releaseChoices = resolve;
  });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.route("**/api/site/jurisdictions", async (route) => {
      await choicesReady;
      await route.continue();
    });
    await page.goto(origin);
    const bar = page.locator("[data-phone-bar]");
    // The switch has a row of its own under the bar since it has three readings (TASK-0946).
    const scopeRow = page.locator("[data-feed-scope]");
    await expect(scopeRow.getByRole("navigation", { name: "看精选、全部或热点榜" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "国家 / 地区" })).toBeHidden();
    await page.screenshot({ path: ".verify/feed-phone-bar-390.png" });
    // Beside the mark the bar says what the list is narrowed to, and opens the sheet that changes it (TASK-1043).
    const narrowed = (shown: string) => bar.getByRole("button", { name: `筛选：${shown}`, exact: true });
    filterPhase = "choose jurisdiction";
    await narrowed("全球").click();
    const sheet = page.getByRole("dialog", { name: "筛选", exact: true });
    const country = sheet.getByRole("combobox", { name: "国家 / 地区" });
    // A choice applies as it is made, here before the list of countries has come.
    await country.selectOption("other");
    await expect(sheet).not.toBeVisible();
    await expect(page).toHaveURL(/jurisdiction=other/);
    filterPhase = "combine category and source";
    await narrowed("其他").click();
    releaseChoices();
    await expect(country).toHaveValue("other");
    await sheet.getByRole("link", { name: "项目建设", exact: true }).click();
    await expect(page).toHaveURL(/category=project_development/);
    await expect(sheet).not.toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get("jurisdiction"), "other");
    // The source-scope switch is gone (TASK-0587, Owner 2026-11-07: aggregated news needs no “一手来源” filter).
    await narrowed("其他 · 项目建设").click();
    await expect(sheet.getByRole("link", { name: "项目建设", exact: true })).toHaveAttribute("aria-current", "true");
    await expect(sheet.getByRole("link", { name: "一手来源", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).not.toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get("category"), "project_development");
    filterPhase = "remove category";
    await narrowed("其他 · 项目建设").click();
    await sheet.getByRole("link", { name: "全部分类", exact: true }).click();
    await expect(page).not.toHaveURL(/category=/);
    assert.equal(new URL(page.url()).searchParams.get("jurisdiction"), "other");
    await narrowed("其他").click();
    await sheet.getByRole("link", { name: "项目建设", exact: true }).click();
    await expect(page).toHaveURL(/category=project_development/);
    await expect(sheet).not.toBeVisible();
    filterPhase = "switch feed scope";
    await scopeRow.getByRole("navigation", { name: "看精选、全部或热点榜" }).getByRole("link", { name: "全部", exact: true }).click();
    await expect(page).toHaveURL(/\/all\?/);
    await expect(scopeRow.getByRole("navigation", { name: "看精选、全部或热点榜" }).getByRole("link", { name: "全部", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await narrowed("其他 · 项目建设").click();
    await sheet.getByRole("button", { name: "来源、矿种与日期", exact: true }).click();
    await expect(sheet.getByLabel("从", { exact: true })).toBeVisible();
    filterPhase = "resize to desktop";
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(sheet).not.toBeVisible();
    await expect(page.getByRole("combobox", { name: "国家 / 地区" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "来源属性" })).toHaveCount(0);
    const categories = page.getByRole("navigation", { name: "新闻分类" }).filter({ visible: true });
    const naturalSize = await categories.evaluate((node) => ({
      trackWidth: node.scrollWidth,
      viewportWidth: node.parentElement!.clientWidth,
      wrapperWidth: node.parentElement!.parentElement!.clientWidth,
    }));
    t.diagnostic(JSON.stringify(naturalSize));
    if (naturalSize.trackWidth <= naturalSize.wrapperWidth + 2) await expect(page.getByRole("button", { name: "新闻分类向右滚动", exact: true })).toBeHidden();
    // Host CJK fonts can fit all categories at desktop width. Exercise a constrained
    // container as well, so the overflow controls are verified without assuming font metrics.
    await categories.evaluate((node) => {
      node.parentElement!.parentElement!.style.maxWidth = "560px";
    });
    filterPhase = "desktop scroll right";
    await page.getByRole("button", { name: "新闻分类向右滚动", exact: true }).click();
    await expect.poll(() => categories.evaluate((node) => node.parentElement!.scrollLeft)).toBeGreaterThan(0);
    filterPhase = "desktop scroll left";
    await page.getByRole("button", { name: "新闻分类向左滚动", exact: true }).click();
    filterPhase = "desktop category";
    await categories.getByRole("link", { name: "政策监管", exact: true }).click();
    await expect(page).toHaveURL(/category=policy_regulation/);
    assert.equal(new URL(page.url()).searchParams.get("jurisdiction"), "other");
    filterPhase = "old first-party link";
    // An old link with ?channel=firstParty still opens the list (the condition is simply not applied).
    const old = await page.goto(`${origin}/all?channel=firstParty`);
    assert.equal(old?.status(), 200);
    await expect(page.getByRole("region", { name: "阅读内容", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "取消筛选：一手来源", exact: true })).toHaveCount(0);
  } finally {
    releaseChoices();
    await context.close();
  }
});

test("reader links prefetch on press rather than hover, and failed copy never claims success", { timeout: 60000 }, async () => {
  withdrawn = false;
  added = false;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
  try {
    const blocked = await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.goto(origin);
    const title = page.getByRole("link", { name: "可核对的矿业动态", exact: true }).first();
    await expect(title).toBeVisible();
    await title.hover();
    await page.waitForTimeout(150);
    const prefetched = page.locator('link[rel="prefetch"][href*="fixture-a"]');
    assert.equal(await prefetched.count(), 0, "passing the pointer over a card does not fetch it");
    await title.dispatchEvent("pointerdown", { pointerType: "mouse", button: 0 });
    await expect.poll(() => prefetched.count()).toBeGreaterThan(0);
    await title.click();
    await expect(page).toHaveURL(`${origin}/items/fixture-a`);
    await expect(prefetched).toHaveCount(0);
    await page.goto(`${origin}/agent`);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error("fixture denied");
          },
        },
      });
      document.execCommand = () => false;
    });
    // The Agent page is the rewritten reader's (TASK-1011): it says so in a status line under the button.
    const copy = page.getByRole("button", { name: "复制这句话", exact: true });
    const said = page.getByRole("status").filter({ hasText: /复制/ });
    await copy.click();
    await expect(said).toHaveText("没能复制，请长按上面的文字自己复制");
    assert.equal(await page.locator("textarea").count(), 0);
    await page.evaluate(() => {
      document.execCommand = () => true;
    });
    await copy.click();
    await expect(said).toHaveText("已复制，去发给你的 AI 吧");
    assert.deepEqual(blocked, []);
  } finally {
    await context.close();
  }
});

test("the mark of what is chosen leaves from the whole of the option it stood on, however that one was reached", { timeout: 30000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.goto(`${origin}/more`);
    const option = (name: string) => page.locator("label", { has: page.getByRole("radio", { name, exact: true }) });
    // This one is wider: the mark grows on its way there, and the option itself grows under it, as it does with other letters.
    await option("浏览器默认").evaluate((el: HTMLElement) => {
      el.click();
      requestAnimationFrame(() => requestAnimationFrame(() => (el.style.paddingRight = "48px")));
    });
    await page.waitForTimeout(500);
    const wide = await option("浏览器默认").evaluate((el: HTMLElement) => el.offsetWidth);
    const from = await option("默认").evaluate((el: HTMLElement) => {
      el.click();
      return new Promise((done) =>
        requestAnimationFrame(() => {
          const [moving] = el.querySelector("[data-thumb]")!.getAnimations();
          done((moving?.effect as KeyframeEffect | undefined)?.getKeyframes()[0]?.width);
        }),
      );
    });
    assert.equal(from, `${wide}px`);
  } finally {
    await context.close();
  }
});

test("the Agent page shows whole addresses, keeps the choices across languages and says beside the button that a copy failed", { timeout: 60000 }, async () => {
  for (const width of [360, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, locale: "zh-CN", reducedMotion: "reduce" });
    try {
      const blocked = await isolateBrowser(context, [origin]);
      const page = await context.newPage(),
        reads: string[] = [];
      page.on("request", (request) => new URL(request.url()).pathname.endsWith(".data") && reads.push(request.url()));
      await page.goto(`${origin}/agent`);
      const copy = page.getByRole("button", { name: "复制地址：RSS 和自动化", exact: true }),
        shown = page.getByText(/\/feed(?:\/all)?\.xml/);
      for (const name of ["阿根廷", "中国", "智利", "秘鲁", "刚果（金）", "铜", "金", "锂", "镍", "稀土"])
        await page.getByRole("button", { name, exact: true }).click();
      const query = "?country=AR,CN,CL,PE,CD&metal=cu,au,li,ni,ree";
      // With its scheme: a reader who copies it by hand gets an address that works.
      await expect(shown).toHaveText(new RegExp(`^https?://.+/feed\\.xml\\${query}$`));
      assert.ok(await shown.evaluate((node) => node.scrollWidth <= node.clientWidth), `the RSS address is whole at ${width}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

      // A refused copy says so where the reader is looking, not only up at step 2.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("fixture denied")) } });
        document.execCommand = () => false;
      });
      await copy.scrollIntoViewIfNeeded();
      await copy.click();
      const said = page.getByRole("status").filter({ hasText: "没能复制" });
      await expect(said).toHaveCount(1);
      await expect(said).toBeInViewport();
      const [row, message] = [await shown.locator("xpath=..").boundingBox(), await said.boundingBox()];
      const gap = row && message ? message.y - (row.y + row.height) : Number.NaN;
      assert.ok(gap >= 0 && gap < 24, `the message is right under the address at ${width}: ${gap}`);
      await page.evaluate(() => {
        document.execCommand = () => true;
      });
      await copy.click();
      await expect(said).toHaveCount(0);

      // The page's own address and the links built from it carry the choices; a reload in the other language keeps them.
      await expect(page).toHaveURL(`${origin}/agent${query}`);
      const other = page.locator("[data-footer-language]");
      await expect(other).toHaveAttribute("href", `/en/agent${query}`);
      assert.deepEqual(reads, [], "a choice reads no page data again");
      await other.evaluate((node: HTMLElement) => node.click());
      await expect(page).toHaveURL(`${origin}/en/agent${query}`);
      await page.reload();
      await expect(page.getByRole("button", { name: "Argentina", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(shown).toHaveText(new RegExp(`/feed\\.xml\\${query}$`));

      // A tap while the other language is still loading does not call the switch off.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/agent.data*", async (route) => {
        await held;
        await route.continue();
      });
      await page.locator("[data-footer-language]").evaluate((node: HTMLElement) => node.click());
      await page.getByRole("button", { name: "Argentina", exact: true }).click();
      release();
      await expect(page).toHaveURL(`${origin}/agent${query}`);
      // Back returns to the choices that address had, not to the latest ones.
      await page.getByRole("button", { name: "阿根廷", exact: true }).click();
      await expect(page).toHaveURL(`${origin}/agent${query.replace("AR,", "")}`);
      await page.goBack();
      await expect(page).toHaveURL(`${origin}/en/agent${query}`);
      await expect(page.getByRole("button", { name: "Argentina", exact: true })).toHaveAttribute("aria-pressed", "true");
      assert.deepEqual(blocked, []);
    } finally {
      await context.close();
    }
  }
});

test("about flow uses supplied sources and headlines on desktop and phone, with theme-aware reduced motion", { timeout: 60000 }, async () => {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, locale: "zh-CN", reducedMotion: width === 390 ? "reduce" : "no-preference" });
    try {
      const blocked = await isolateBrowser(context, [origin]),
        page = await context.newPage(),
        errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${origin}/about`);
      // The rewritten page (TASK-0942): the flow is a drawing of beads moved by CSS, one for the width; the
      // names of the sources followed and the latest picks are the API's own.
      const flow = page.locator("[data-about-how] [data-flow]").filter({ visible: true });
      await expect(flow).toHaveCount(1);
      assert.equal(await flow.getAttribute("aria-hidden"), "true", "the drawing is not read out or focused; the four figures say it");
      await expect(
        page
          .locator("[data-about-picks]")
          .getByRole("link", { name: /可核对的矿业动态/ })
          .filter({ visible: true }),
      ).toHaveAttribute("href", "/items/fixture-a");
      for (const name of ["合成矿业公告", "合成行业信号"]) await expect(page.locator("[data-about-tracking]")).toContainText(name);
      await expect(page.locator('[data-figure="sources"] [data-figure-value]')).toHaveText("2");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.ok((await flow.boundingBox())!.height > 40);
      // The beads move unless the reader asked for less motion.
      const moving = () =>
        flow.evaluate(
          (svg) =>
            svg
              .getAnimations({ subtree: true })
              .filter((animation) => animation.playState === "running" && Number(animation.effect?.getComputedTiming().duration) > 100).length,
        );
      if (width === 1440) await expect.poll(moving).toBeGreaterThan(0);
      else assert.equal(await moving(), 0, "reduced motion: the beads stand still");
      // Light and dark each have their own bead and gold.
      const paint = () => page.evaluate(() => ["--bead", "--gold"].map((name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()));
      const light = await paint();
      assert.ok(light.every(Boolean), light.join(" "));
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect.poll(paint).not.toEqual(light);
      await page.screenshot({ path: `.verify/about-flow-${width}.png` });
      assert.deepEqual(errors, []);
      assert.deepEqual(blocked, []);
    } finally {
      await context.close();
    }
  }
});

test("historical background keeps original dates and links separate from story counts on desktop and phone", { timeout: 60000 }, async () => {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
    try {
      historicalBackground = true;
      const blocked = await isolateBrowser(context, [origin]),
        page = await context.newPage(),
        errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${origin}/story/synthetic-story`);
      const panel = page.locator("#event-background");
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("link", { name: "已核对的旧项目报道" })).toHaveAttribute("href", "/items/history-dated");
      await expect(panel.getByRole("link", { name: "打开原文", exact: true }).first()).toHaveAttribute("href", "https://example.invalid/history");
      await expect(panel).toContainText("2021年3月2日");
      await expect(panel).toContainText("原文日期待核实");
      await expect(panel).not.toContainText("00:00");
      await expect(page.locator("#event-storyline")).not.toContainText("已核对的旧项目报道");
      await expect(page.locator("#event-overview")).toContainText("1 篇报道");
      await expect(page.locator("#event-overview")).toContainText("1 家在报");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      historicalBackground = false;
      await page.reload();
      await expect(page.getByRole("heading", { name: "历史背景", exact: true })).toHaveCount(0);
      assert.deepEqual(errors, []);
      assert.deepEqual(blocked, []);
    } finally {
      historicalBackground = true;
      await context.close();
    }
  }
});

test("phone page bars return through reading history and fall back to the parent on a direct visit", { timeout: 60000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    const blocked = await isolateBrowser(context, [origin]),
      page = await context.newPage();
    await page.goto(`${origin}/starred`);
    // 追踪 (TASK-1043) is a section of its own: its tab is lit, and the shell's row stands over it.
    const tracking = page.getByRole("navigation", { name: "底部导航" }).getByRole("link", { name: "追踪" });
    await expect(tracking).toHaveAttribute("aria-current", "page");
    const row = page.locator("[data-phone-fallback-bar]");
    await expect(row).toBeVisible();
    const bar = page.locator("[data-phone-bar]");
    await row.locator("details[data-more-menu] summary").click();
    await row.getByRole("link", { name: "Agent 接入", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/agent`);
    // The Agent page is a document of the rewritten reader (TASK-1011); its own bar goes back to where the reader was.
    await expect(bar.getByRole("link", { name: "返回", exact: true })).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await bar.getByRole("link", { name: "返回", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/starred`);
    await page.goto(`${origin}/agent`);
    await expect(bar.getByRole("link", { name: "首页", exact: true })).toHaveAttribute("href", "/");
    assert.deepEqual(blocked, []);
  } finally {
    await context.close();
  }
});

test("report reading groups preserve filters, source links, unread members and rollback across phone and desktop", { timeout: 60000 }, async () => {
  for (const width of [390, 1440]) {
    reportReading = "grouped";
    reportCursorReset = false;
    withdrawn = false;
    added = false;
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const start = calls.length,
      errors: string[] = [];
    try {
      const blocked = await isolateBrowser(context, [origin]);
      // Once per test, not on every page load: the rewritten article page is a document of its own (TASK-0904).
      await context.addInitScript(() => localStorage.getItem("amp-read-items") ?? localStorage.setItem("amp-read-items", JSON.stringify(["fixture-c"])));
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(origin);
      await expect.poll(() => reportCursorReset).toBe(true);
      await page.getByRole("switch", { name: "只看未读", exact: true }).click();
      await page.getByRole("button", { name: "摘要：可核对的矿业动态", exact: true }).click();
      const homeSources = page.getByRole("button", { name: "这条消息另有 1 家报道", exact: true });
      await homeSources.focus();
      await page.keyboard.press("Enter");
      const homeReport = page.getByRole("link", { name: /^新到的矿业动态/ });
      await expect(homeReport).toBeVisible();
      const homeCall = new URL(
        calls
          .slice(start)
          .filter((p) => p.startsWith(`/api/site/report-groups/${reportGroupId}/reports`))
          .at(-1)!,
        "http://fixture",
      );
      assert.equal(homeCall.searchParams.get("scope"), "selected");
      assert.equal(homeCall.searchParams.get("from"), addCalendarMonths(beijingDate(now), -3));
      await homeReport.click();
      await expect(page.getByRole("heading", { name: "新到的矿业动态", exact: true })).toBeVisible();
      // The article counts as read once its page is running (the rewritten page is a document of its own, TASK-0904).
      await expect.poll(() => page.evaluate(() => localStorage.getItem("amp-read-items") ?? "")).toContain("fixture-b");
      await page.goBack();
      await expect(page.getByRole("switch", { name: "只看未读", exact: true })).toHaveAttribute("aria-checked", "true");
      await expect(page.getByRole("heading", { name: "可核对的矿业动态", exact: true })).toBeVisible();
      const date = beijingDate(now),
        filters = new URLSearchParams({
          q: "铜",
          tab: "relevance",
          source: "fixture-source",
          mineral: "铜",
          on: date,
          from: addDays(date, -1),
          to: addDays(date, 1),
          selected: "true",
          jurisdiction: "AR",
          tag: "铜",
        });
      await page.goto(`${origin}/all?${filters}`);
      const allSources = page.getByRole("button", { name: "2 篇报道", exact: true });
      await allSources.focus();
      await page.keyboard.press("Enter");
      const otherReport = page.getByRole("link", { name: /^同源补充报道/ });
      await expect(otherReport).toBeVisible();
      const allCall = new URL(
        calls
          .slice(start)
          .filter((p) => p.startsWith(`/api/site/report-groups/${reportGroupId}/reports`))
          .at(-1)!,
        "http://fixture",
      );
      // A single day wins over a range, as on the old page's list (TASK-0906): the group reads the day it lists.
      for (const [key, value] of filters) assert.equal(allCall.searchParams.get(key), key === "from" || key === "to" ? null : value, key);
      assert.equal(allCall.searchParams.get("scope"), "all");
      await expect(page.getByRole("link", { name: "打开原文", exact: true })).toHaveAttribute("href", "https://example.invalid/fixture-c");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `.verify/report-reading-${width}.png` });
      await otherReport.click();
      // The list has save buttons too: press the article's own, once it is open and running (the rewritten article
      // page is a whole document load, TASK-0904).
      await page.waitForURL(/\/items\//, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "收藏", exact: true }).filter({ visible: true }).first().click();
      await expect(page.getByRole("button", { name: "取消收藏", exact: true }).filter({ visible: true }).first()).toBeVisible();
      await page.getByRole("link", { name: "原文", exact: true }).click();
      await expect(page.getByText("Original fixture-c", { exact: true })).toBeVisible();
      await page.goto(`${origin}/topics/report-topic?q=铜&jurisdiction=AR&selected=true`);
      await page.getByRole("button", { name: "另有 1 家信源报道", exact: true }).click();
      await expect(page.getByRole("link", { name: /^新到的矿业动态/ })).toBeVisible();
      const topicCall = new URL(
        calls
          .slice(start)
          .filter((p) => p.startsWith(`/api/site/report-groups/${reportGroupId}/reports`))
          .at(-1)!,
        "http://fixture",
      );
      assert.equal(topicCall.searchParams.get("topic"), "report-topic");
      reportReading = "latest";
      await page.goto(origin);
      await expect(page.getByRole("button", { name: "另有 1 家信源报道", exact: true })).toBeVisible();
      for (const path of calls
        .slice(start)
        .filter((p) => /^\/api\/site\/(?:pool|timeline)(?:\?|$)/.test(p) || /^\/api\/site\/items\/fixture-[abc](?:\/original)?(?:\?|$)/.test(p)))
        assert.equal(new URL(path, "http://fixture").searchParams.get("readingGroups"), "reports-v1", path);
      reportReading = false;
      await page.goto(`${origin}/all`);
      await expect(page.getByRole("heading", { name: "可核对的矿业动态", exact: true })).toBeVisible();
      assert.deepEqual(errors, []);
      assert.deepEqual(blocked, []);
    } finally {
      reportReading = false;
      await context.close();
    }
  }
});
