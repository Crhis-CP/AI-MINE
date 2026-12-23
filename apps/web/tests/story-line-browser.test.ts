// Trial of the later-clock stage on GitHub (TASK-1100); this line goes before the pull request is merged.
// The event page reads as steps: one per development with its reports folded under it, what comes next above them and
// the history below; every date says no more than its source did. Production web, synthetic API.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { chromium, expect, type Browser } from "@playwright/test";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

let browser: Browser,
  web: ChildProcess,
  origin = "";
const hour = (h: number) => new Date(Date.UTC(2026, 10, 3, h, 30)).toISOString();
// Three days in a row, a month back: days this near are written without their year, also across New Year.
const [DAY_1, DAY_2, DAY_3] = [32, 31, 30].map((ago) => new Date(Date.now() - ago * 86400_000).toISOString().slice(0, 10));
const zhDay = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;
const report = (id: string, factId: string, source: string, at: string, firstParty = false) => ({
  id,
  title: `合成报道 ${id}`,
  summary: `合成摘要 ${id}`,
  source: { id: `source-${source}`, name: source, kind: "web_list", firstParty },
  publishedAt: at,
  originalUrl: `https://example.invalid/${id}`,
  selected: false,
  factId,
});
// Development 2: three outlets, the official one published last but listed first when opened.
const timeline = [
  report("d2-media-a", "fact-2", "合成通讯社", hour(3)),
  report("d2-media-b", "fact-2", "合成周刊", hour(4)),
  { ...report("d2-official", "fact-2", "合成公司公告", hour(5), true), summary: "合成摘要 d2-official：指引由38–42万吨下调至30–35万吨" },
  report("d1-official", "fact-1", "合成公司公告", hour(1), true),
];
const base = {
  publicId: "line-story",
  title: "合成事件：铜矿两次调整计划",
  status: "settled",
  reportCount: 4,
  sourceCount: 3,
  firstReportAt: hour(1),
  latestAt: hour(5),
  digest: "合成综述：铜矿涌水后先维持指引，随后下调指引并推迟复产。",
  digestUpdatedAt: hour(6),
  summary: null,
  excerpt: null,
  latest: "合成最新进展",
  whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [
    { factId: "fact-2", title: "合成进展：指引下调至30–35万吨", occurredAt: null, firstReportAt: hour(3), reportCount: 3, representative: timeline[2] },
    { factId: "fact-1", title: "合成进展：地下矿区涌水", occurredAt: null, firstReportAt: hour(1), reportCount: 1, representative: timeline[3] },
  ],
  officialReports: [timeline[2], timeline[3]],
  timeline,
  heat: [],
  related: [],
};
// Source times as the API projects them: a date alone, or a stated instant.
const dateOnly = (day: string) => ({
  meaning: "published",
  raw: day,
  local_date: day,
  local_time: null,
  timezone: null,
  utc: null,
  precision: "date",
  basis: "原文标注的发布时间",
  condition_text: null,
  meaning_label: "来源发布",
  label: `来源发布于 ${day}`,
  beijing_date: day,
});
const stated = (utc: string) => ({
  ...dateOnly(utc.slice(0, 10)),
  raw: utc,
  local_time: utc.slice(11, 19),
  utc,
  precision: "second",
  label: "来源发布",
  beijing_date: new Date(Date.parse(utc) + 8 * 3_600_000).toISOString().slice(0, 10),
});
const sourced = (id: string, factId: string, source: string, at: string, sourceTime: unknown, firstParty = false) => ({
  ...report(id, factId, source, at, firstParty),
  sourceTime,
});
// The live audit's story (2026-11-07), synthetic: the newest development was first reported by a source that gives
// a date alone (stored at UTC midnight), and a later report of the first development is the story's newest report.
const auditTimeline = [
  sourced("audit-newest", "audit-1", "合成有色网", `${DAY_3}T01:38:22.000Z`, stated(`${DAY_3}T01:38:22Z`)),
  sourced("audit-experts", "audit-3", "合成矿业门户", `${DAY_3}T00:00:00.000Z`, dateOnly(DAY_3)),
  sourced("audit-analysis", "audit-2", "合成矿业在线", `${DAY_2}T18:24:13.000Z`, stated(`${DAY_2}T18:24:13Z`)),
  sourced("audit-official", "audit-1", "合成铜业公司", `${DAY_1}T16:00:00.000Z`, dateOnly(DAY_2), true),
];
const auditStory = {
  ...base,
  publicId: "audit-story",
  status: "active",
  reportCount: 4,
  sourceCount: 4,
  firstReportAt: `${DAY_1}T16:00:00.000Z`,
  latestAt: `${DAY_3}T01:38:22.000Z`,
  latest: "合成：模型另写的一句最新进展",
  digestUpdatedAt: `${DAY_3}T02:00:00.000Z`,
  whyHot: { participants48h: 9, newParticipants6h: 0, recentReports24h: 3, observationComplete: true, rank: 1, heat: 44 },
  developments: [
    {
      factId: "audit-3",
      title: "合成进展：部长宣布组建专家组",
      occurredAt: null,
      firstReportAt: `${DAY_3}T00:00:00.000Z`,
      reportCount: 1,
      representative: auditTimeline[1],
    },
    {
      factId: "audit-2",
      title: "合成进展：审计查出虚报产量",
      occurredAt: null,
      firstReportAt: `${DAY_2}T18:24:13.000Z`,
      reportCount: 1,
      representative: auditTimeline[2],
    },
    {
      factId: "audit-1",
      title: "合成进展：股东大会支持整改",
      occurredAt: null,
      firstReportAt: `${DAY_1}T16:00:00.000Z`,
      reportCount: 2,
      representative: auditTimeline[3],
    },
  ],
  officialReports: [auditTimeline[3]],
  timeline: auditTimeline,
};
// 观察中, one party in 48 hours and nothing since: the latest update came from the date-only source.
const watchTimeline = [
  sourced("watch-portal", "watch-1", "合成矿业门户", `${DAY_2}T00:00:00.000Z`, dateOnly(DAY_2)),
  sourced("watch-report", "watch-1", "合成矿业报道", `${DAY_1}T16:00:00.000Z`, dateOnly(DAY_2)),
];
const watchStory = {
  ...base,
  publicId: "watch-story",
  status: "watching",
  reportCount: 2,
  sourceCount: 2,
  firstReportAt: `${DAY_1}T16:00:00.000Z`,
  latestAt: `${DAY_2}T00:00:00.000Z`,
  whyHot: { participants48h: 1, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [
    {
      factId: "watch-1",
      title: "合成进展：矿业权年费改革生效",
      occurredAt: null,
      firstReportAt: `${DAY_1}T16:00:00.000Z`,
      reportCount: 2,
      representative: watchTimeline[0],
    },
  ],
  officialReports: [],
  timeline: watchTimeline,
};
// Two picked reports of one three-step story on the home feed.
const progressCard = (id: string, position: number) => ({
  key: id,
  anchorAt: hour(position),
  item: {
    id,
    title: `合成精选 ${id}`,
    summary: "合成导读",
    reason: null,
    source: { name: "合成来源" },
    publishedAt: hour(position),
    timelineAt: hour(position),
    category: null,
    tags: [],
    score: null,
    selected: true,
    channel: "news",
  },
  group: null,
  storyProgress: {
    story: { publicId: "audit-story", title: "合成事件" },
    developmentCount: 3,
    position,
    previous: position > 1 ? { title: "合成进展：上一步", at: hour(position - 1) } : null,
    latest: position < 3 ? { title: "合成进展：最新一步", at: hour(3) } : null,
    backgroundCount: 0,
  },
});
const stories: Record<string, unknown> = {
  "audit-story": auditStory,
  "watch-story": watchStory,
  "line-story": {
    ...base,
    keyChanges: [{ item: "2027年产量指引", before: "38–42万吨", after: "30–35万吨" }],
    next: [{ what: "公布复产方案", when: "2026年12月" }],
    background: [
      {
        relation: "SAME_STORY",
        item: {
          id: "line-background",
          title: "合成背景：三期选厂投产",
          summary: null,
          source: { name: "合成周刊" },
          selected: false,
          publishedAt: null,
          sourceTime: null,
          originalUrl: "https://example.invalid/background",
        },
      },
    ],
  },
  // One development, and a digest stored before the structured parts existed (no keyChanges / next).
  "single-story": {
    ...base,
    publicId: "single-story",
    reportCount: 3,
    developments: [base.developments[0]],
    officialReports: [timeline[2]],
    timeline: timeline.slice(0, 3),
  },
};

const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (url.pathname === "/api/site/items/saved") return send({ items: [], unavailableIds: [] });
  if (url.pathname === "/api/site/timeline")
    return send({
      filters: { channel: "all", category: null, tag: null, topic: null, jurisdiction: null },
      cards: [progressCard("progress-second", 2), progressCard("progress-first", 1)],
      nextCursor: null,
      refreshAt: null,
      hot: null,
      dayCounts: {},
      generatedAt: hour(6),
    });
  const story = stories[url.pathname.replace("/api/site/stories/", "")];
  if (story) return send(story);
  res.statusCode = 404;
  send({ code: "not_found" });
});

before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const apiBase = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  web = spawn(process.execPath, ["apps/web/server.ts"], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      PRIVATE_HOST: "private.localhost",
      TRUST_PROXY: "false",
      API_BASE_URL: await v3Origin(apiBase),
      PRIVATE_API_BASE_URL: apiBase,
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

const pageAt = async (path: string, width = 1440) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  const blocked = await isolateBrowser(context, [origin]),
    page = await context.newPage(),
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}${path}`);
  return { context, page, errors, blocked };
};

test("the steps are listed newest first, with their reports folded under them, on desktop and phone", { timeout: 60000 }, async () => {
  for (const width of [390, 1440]) {
    const { context, page, errors, blocked } = await pageAt("/story/line-story", width);
    try {
      const steps = page.locator("#event-storyline");
      await expect(steps.getByRole("heading", { level: 2, name: "经过" })).toBeVisible();
      assert.deepEqual(await steps.locator("[data-development] h3 button > span:first-child").allInnerTexts(), [
        "合成进展：指引下调至30–35万吨",
        "合成进展：地下矿区涌水",
      ]);
      const latest = steps.locator('[data-development="fact-2"]');
      const toggle = latest.getByRole("button", { name: /指引下调至30–35万吨 3 篇/ });
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(latest.getByRole("link", { name: /合成报道 d2-media-a/ })).toHaveCount(0);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(latest).toContainText("合成摘要 d2-official");
      const opened = (await latest.locator("ol a").allInnerTexts()).map((text) => text.split("\n")[0]);
      assert.deepEqual(opened, ["合成报道 d2-official", "合成报道 d2-media-a", "合成报道 d2-media-b"], "official report first, then by time");
      // What comes next and the history are sections of their own.
      await expect(page.locator("#event-next")).toContainText("2026年12月");
      await expect(page.locator("#event-next")).toContainText("公布复产方案");
      await expect(page.locator("#event-background")).toContainText("合成背景：三期选厂投产");
      await expect(page.locator("#event-background")).toContainText("原文日期待核实");
      // Before and after, each value beside the other, and the report that said so.
      const changed = page.locator("#event-changes");
      await expect(changed).toContainText("2027年产量指引");
      await expect(changed).toContainText(/原来\s*38–42万吨/);
      await expect(changed).toContainText(/改为\s*30–35万吨/);
      await expect(changed.getByRole("link", { name: /合成公司公告/ })).toHaveAttribute("href", "/items/d2-official");
      // Every report on its own, one switch away.
      await steps.getByRole("tab", { name: "4 篇报道" }).click();
      await expect(steps.getByRole("link", { name: /合成报道/ })).toHaveCount(4);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.deepEqual(errors, []);
      assert.deepEqual(blocked, []);
    } finally {
      await context.close();
    }
  }
});

test("one development is still a step with folded reports, and an older digest shows no empty structure", { timeout: 30000 }, async () => {
  const { context, page } = await pageAt("/story/single-story");
  try {
    const steps = page.locator("#event-storyline");
    await expect(steps.locator("[data-development]")).toHaveCount(1);
    await expect(steps.getByRole("button", { name: /3 篇$/ })).toHaveAttribute("aria-expanded", "false");
    for (const absent of ["#event-next", "#event-changes", "#event-background", "#event-related", "#event-heat"])
      await expect(page.locator(absent)).toHaveCount(0);
    await expect(page.locator("#event-summary")).toContainText("合成综述");
    // English interface: the same steps under translated labels, the content still marked as Chinese.
    await page.goto(`${origin}/en/story/single-story`);
    await expect(steps.getByRole("heading", { level: 2, name: "How it unfolded" })).toBeVisible();
    await expect(steps.getByRole("button", { name: /3 reports$/ })).toBeVisible();
    await expect(steps.locator("h3 [lang]")).toHaveAttribute("lang", "zh-CN");
  } finally {
    await context.close();
  }
});

test("现在 is the newest step in its own words, and leads to that step with its reports open", { timeout: 30000 }, async () => {
  const { context, page } = await pageAt("/story/audit-story");
  try {
    // The newest report of the event (09:38) is of its first step: the newest step keeps its own date.
    const newest = page.locator("#event-storyline [data-development]").first();
    await expect(newest).toHaveAttribute("data-development", "audit-3");
    await expect(newest).toContainText(zhDay(DAY_3));
    const overview = page.locator("#event-overview");
    await expect(overview).not.toContainText("合成：模型另写的一句最新进展");
    const now = overview.getByRole("link", { name: /^现在/ });
    await expect(now).toHaveText(/^现在\s*合成进展：部长宣布组建专家组/);
    await expect(now.locator("time")).toHaveCount(0);
    await now.click();
    await expect(newest.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    await expect(newest.locator("ol a")).toHaveAttribute("href", "/items/audit-experts");
    await expect(page.locator("#event-storyline")).toBeFocused();
    // An event of one step has nowhere further to lead: its digest's sentence, as plain text.
    await page.goto(`${origin}/story/watch-story`);
    await expect(overview.locator("p").filter({ hasText: /^现在/ })).toHaveText(/^现在\s*合成最新进展$/);
    await expect(overview.getByRole("link", { name: /现在/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a date-only report never shows a clock: not on its row, its step, or the event's first and last", { timeout: 30000 }, async () => {
  const { context, page } = await pageAt("/story/audit-story");
  try {
    await page.locator("#event-storyline").getByRole("tab", { name: "4 篇报道" }).click();
    const row = (id: string) => page.locator("#event-storyline li").filter({ has: page.getByRole("link", { name: new RegExp(`合成报道 ${id}`) }) });
    await expect(row("audit-experts").locator("time")).toHaveText(zhDay(DAY_3));
    await expect(row("audit-experts").locator("time")).toHaveAttribute("datetime", DAY_3);
    // A stated time keeps its clock.
    await expect(row("audit-newest").locator("time")).toHaveText(`${zhDay(DAY_3)} 09:38`);
    await page.goto(`${origin}/story/watch-story`);
    const record = page.locator("#event-outlets dl");
    await expect(record).toContainText(new RegExp(`最早\\s*合成矿业报道\\s*${zhDay(DAY_2)}`));
    await expect(record).toContainText(new RegExp(`最近\\s*合成矿业门户\\s*${zhDay(DAY_2)}`));
    await expect(page.locator("#event-overview")).toContainText(`${zhDay(DAY_2)} 更新`);
    const visible = await page.locator("body").innerText();
    assert.doesNotMatch(visible, /08:00/, "a source's date is never shown as 08:00 Beijing time");
  } finally {
    await context.close();
  }
});

test("热度 says only what the counts show, and says so when nothing is new", { timeout: 30000 }, async () => {
  const { context, page } = await pageAt("/story/audit-story");
  try {
    const heat = page.locator("#event-heat");
    await expect(heat).toContainText("近 48 小时有 9 家在报；近 24 小时 3 篇");
    await expect(heat).not.toContainText("又多了");
    await expect(heat.getByRole("link", { name: "热点榜第 1 名" })).toHaveAttribute("href", "/hot");
    // 观察中 with one party in 48 hours, none new and no recent report: one plain count.
    await page.goto(`${origin}/story/watch-story`);
    await expect(page.locator("#event-overview")).toContainText("观察中");
    await expect(heat).toContainText("近 48 小时有 1 家在报");
    await expect(heat).not.toContainText("近 24 小时");
    await expect(heat.getByRole("link")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("a row of an event says which of its steps the report is, with the newest one and the one before", { timeout: 30000 }, async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    // A list narrowed to something, where nothing leads: the event's two reports are one row.
    await page.goto(`${origin}/?category=commodity_market`);
    const row = page.locator('[data-card-key="audit-story"]');
    await row.getByRole("button", { name: /^摘要：/ }).click();
    await expect(row).toContainText("第 2 步，共 3 步");
    const steps = [row.getByRole("term"), row.getByRole("definition")] as const;
    await expect(steps[0]).toHaveText([/^最新一步 · /, /^上一步 · /]);
    await expect(steps[1]).toHaveText(["合成进展：最新一步", "合成进展：上一步"]);
    await expect(row.getByRole("link", { name: "看经过和依据" })).toHaveAttribute("href", "/story/audit-story");
    await page.goto(`${origin}/en?category=commodity_market`);
    await row.getByRole("button", { name: /^Summary: / }).click();
    await expect(row).toContainText("Step 2 of 3");
    await expect(steps[0]).toHaveText([/^Latest step · /, /^Previous step · /]);
    await expect(row.getByRole("link", { name: "How it unfolded" })).toHaveAttribute("href", "/en/story/audit-story");
  } finally {
    await context.close();
  }
});
