// The rewritten event page (TASK-1043) beside the old one: both production builds read the same events, the old page
// the site's answer and the new one the v3 answer that stands for it (v3-from-site.ts, which
// tests/public-v3-stories.test.ts holds to the real mapping). What a search engine and a shared link read is the same,
// nothing the old page tells is lost, each state is a page of its own, and on a phone all that can be pressed takes a
// finger. The page's sections are tested in story-line-browser.test.ts, saving and sharing in
// story-saved-share-browser.test.ts. Run after `npm run build --workspace @amp/web`. Delete the comparison with the old
// page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { occurrenceDay } from "@amp/contracts/time";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { allPassed, dayLabel, periodLabel, spanLabel, upcoming } from "../reader/lib/dates.ts";
import { outletName } from "../reader/lib/outlet.ts";
import { dayStrip, heatWeek, laterEvent, outlets, type Report, statedChanges } from "../reader/story/model.ts";
import { headlineParts } from "../reader/story/title.server.ts";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { v3Origin } from "./v3-proxy.ts";

// ── What the page works out before it draws.

test("a step stands under the day it happened, or the day of its first report where the stated day cannot be it", () => {
  const day = (occurred: string | null, reported = "2026-12-20T02:00:00Z") => occurrenceDay(occurred, reported);
  assert.equal(day("2026-12-18T00:00:00Z"), "2026-12-18");
  assert.equal(day(null), "2026-12-20");
  assert.equal(day(null, "2026-12-20T18:00:00Z"), "2026-12-21", "a Beijing day");
  assert.equal(day("2026-12-28T00:00:00Z"), "2026-12-20", "a hearing announced for next week was announced today");
  assert.equal(day("2025-12-18T00:00:00Z"), "2026-12-20", "a misread year");
});

const reportOn = (at: string, name = "合成日报"): Report => ({
  id: at,
  title: at,
  summary: null,
  publisher: { id: name, name, first_party: false },
  at,
  published_time: null,
  featured: false,
  fact_id: "f1",
  original_url: "https://example.invalid/",
});

test("a change names the report that states it, the latest first; one that no report states is not shown", () => {
  const change = (item: string, report_id: string | null) => ({ item, before: "甲", after: "乙", report_id });
  const reports = [reportOn("2026-12-20T02:00:00Z"), reportOn("2026-12-10T02:00:00Z")];
  const key_changes = [change("早", reports[1]!.id), change("没有出处", null), change("晚", reports[0]!.id)];
  assert.deepEqual(
    statedChanges({ key_changes, reports, earlier_official_reports: [], report_count: 2 }).map((c) => [c.item, c.report?.at]),
    [
      ["晚", "2026-12-20T02:00:00Z"],
      ["早", "2026-12-10T02:00:00Z"],
    ],
  );
  // With older reports left out of the answer, the one that stated it may be among those.
  assert.deepEqual(
    statedChanges({ key_changes, reports, earlier_official_reports: [], report_count: 412 }).map((c) => c.item),
    ["晚", "早", "没有出处"],
  );
  // An official one is carried however old it is.
  assert.deepEqual(
    statedChanges({ key_changes, reports: reports.slice(0, 1), earlier_official_reports: reports.slice(1), report_count: 412 }).map(
      (c) => c.report?.at ?? null,
    ),
    ["2026-12-20T02:00:00Z", "2026-12-10T02:00:00Z", null],
  );
});

test("a quiet event leads to the related one reported since, and to none while it goes on itself", () => {
  const other = (id: string, latest_at: string | null) => ({ id, title: id, relation: "related" as const, latest_at });
  const related = [
    other("旧", "2026-12-01T02:00:00Z"),
    other("同一天", "2026-12-10T12:00:00Z"),
    other("后来", "2026-12-12T02:00:00Z"),
    other("最近", "2026-12-15T02:00:00Z"),
  ];
  const event = { status: "settled" as const, latest_at: "2026-12-10T02:00:00Z", related };
  assert.equal(laterEvent(event)?.id, "最近");
  assert.equal(laterEvent({ ...event, status: "active" }), null);
  assert.equal(laterEvent({ ...event, related: related.slice(0, 2) }), null, "the same day is not later");
});

test("the picture of reports by day ends today while the event goes on, and says when a bead stands for several", () => {
  const strip = dayStrip([reportOn("2026-12-18T02:00:00Z"), reportOn("2026-12-20T02:00:00Z"), reportOn("2026-12-20T03:00:00Z")], 3, "2026-12-22")!;
  assert.deepEqual(
    strip.days.map((d) => `${d.day.slice(8)}:${d.count}`),
    ["18:1", "19:0", "20:2", "21:0", "22:0"],
  );
  assert.deepEqual([strip.unit, strip.recentOnly], [1, false]);
  assert.equal(dayStrip([reportOn("2026-12-21T02:00:00Z"), reportOn("2026-12-22T02:00:00Z")], 2, "2026-12-22"), null, "two days make no picture");
  const ended = dayStrip([reportOn("2026-11-01T02:00:00Z"), reportOn("2026-11-04T02:00:00Z")], 2, "2026-12-22")!;
  assert.equal(ended.days.at(-1)!.day, "2026-11-04", "an event long over ends at its last report");
  const busy = dayStrip([...Array.from({ length: 30 }, () => reportOn("2026-12-22T02:00:00Z")), reportOn("2026-10-01T02:00:00Z")], 412, "2026-12-22")!;
  assert.deepEqual([busy.unit, busy.recentOnly, busy.days.length], [3, true, 42]);
});

test("the outlets are counted by their own names, the most reports first", () => {
  assert.equal(outletName("矿业报（RSS）"), "矿业报");
  assert.equal(outletName("Mining Daily · News"), "Mining Daily");
  const at = "2026-12-22T02:00:00Z";
  assert.deepEqual(outlets([reportOn(at, "乙报"), reportOn(at, "甲报 · 要闻"), reportOn(at, "甲报")]), [
    { name: "甲报", count: 2 },
    { name: "乙报", count: 1 },
  ]);
});

test("the soonest stated day still ahead is counted down to; a span that has begun counts to its end; days gone by come last", () => {
  const next = (what: string, start: string | null, end: string | null = null) => ({ what, when: what, day: start ? { start, end, by: false } : null });
  const today = "2026-12-22";
  const { soon, rest } = upcoming(
    [next("某时", null), next("已过", "2026-12-01"), next("远处", "2027-06-30"), next("在开", "2026-12-20", "2026-12-24")],
    today,
  );
  assert.deepEqual([soon?.what, soon?.left, soon?.until], ["在开", 2, "2026-12-24"]);
  assert.deepEqual(
    rest.map((r) => [r.what, r.left]),
    [
      ["远处", 190],
      ["某时", null],
      ["已过", -21],
    ],
  );
  assert.equal(allPassed([next("已过", "2026-12-01"), next("也过了", "2026-12-20", "2026-12-21")], today), true);
  assert.equal(allPassed([next("已过", "2026-12-01"), next("某时", null)], today), false, "a time that names no day may still come");
  assert.equal(allPassed([next("在开", "2026-12-20", "2026-12-24")], today), false);
  assert.equal(upcoming([next("远处", "2027-06-30")], today).soon, null, "half a year off is a date, not a countdown");
  assert.equal(upcoming([next("今天", today)], today).soon?.left, 0);
  // A day needs its year only when the year is in question.
  assert.deepEqual(
    ["2027-01-10", "2027-03-31", "2028-01-01"].map((day) => dayLabel(day, today, false)),
    ["1月10日", "2027年3月31日", "2028年1月1日"],
  );
  const span = (start: string, end: string | null, by = false) => ({ start, end, by });
  assert.equal(spanLabel(span("2027-01-10", "2027-01-15"), today, false), "1月10日至15日");
  assert.equal(spanLabel(span("2027-01-10", null, true), today, false), "1月10日前");
  assert.equal(spanLabel(span("2027-01-10", "2027-01-15"), today, true), "Jan 10–15");
  assert.equal(spanLabel(span("2027-01-10", null, true), today, true), "by Jan 10");
});

test("a time the reports give without a day reads in English where it is one of the usual periods", () => {
  for (const [when, said] of [
    ["2027年第一季度", "Q1 2027"],
    ["2027 年三季度", "Q3 2027"],
    ["2027年上半年", "first half of 2027"],
    ["2028年年中", "mid-2028"],
    ["2027年中期", "mid-2027"],
    ["2028年初", "early 2028"],
    ["2027年底", "the end of 2027"],
    ["2026年底前", "by the end of 2026"],
    ["2027年8月前", "before Aug 2027"],
    ["12月", "Dec"],
    ["2030年前", "before 2030"],
    ["2027财年下半年", "second half of FY2027"],
    ["2027年初至2028年初", "early 2027 – early 2028"],
    ["下半年", null],
    ["13月", null],
    ["雨季结束后", null],
  ] as const)
    assert.equal(periodLabel(when), said, when);
});

test("heat is the last seven days hour by hour, and an hour nobody watched breaks the line", () => {
  const hours = Array.from({ length: 24 * 9 }, (_, i) => ({
    hour: new Date(Date.UTC(2026, 11, 14) + i * 3_600_000).toISOString(),
    heat: i === 150 ? 900 : i,
    participants: 1,
  }));
  const week = heatWeek(hours)!;
  assert.equal(week.hours.length, 24 * 7);
  assert.deepEqual([week.hours[0]!.x, week.hours.at(-1)!.x], [0, 1]);
  assert.equal(week.hours[week.peak]!.heat, 900);
  assert.equal(week.runs.length, 1);
  assert.equal(heatWeek(hours.slice(0, 2)), null, "two hours are no comparison");
  assert.equal(heatWeek([]), null);
  const gap = heatWeek([hours[0]!, hours[1]!, hours[72]!, hours[73]!])!;
  assert.deepEqual(
    gap.runs.map((run) => run.map((hour) => hour.heat)),
    [
      [0, 1],
      [72, 73],
    ],
  );
});

test("a headline breaks between words only, never inside a name, a number or its unit", () => {
  for (const [title, whole] of [
    ["嘉能可（Glencore）投资者更新：铜指引下调，长期目标160万吨", ["Glencore", "160万吨"]],
    ["英美资源Los Bronces铜矿泄漏引发刑事控告", ["Los Bronces"]],
    ["Freeport-McMoRan 恢复 Grasberg 矿区生产", ["Freeport-McMoRan", "Grasberg"]],
  ] as const) {
    const parts = headlineParts(title);
    assert.equal(parts.join(""), title, "nothing is lost");
    for (const name of whole)
      assert.ok(
        parts.some((part) => part.includes(name)),
        `${name} stays in one piece: ${parts.join("|")}`,
      );
  }
});

// ── The page itself, old beside new.

const HOUR = 3_600_000;
const NOW = Date.now();
const hoursAgo = (n: number) => new Date(NOW - n * HOUR).toISOString().replace(/\.\d+Z$/, ".000Z");
const beijingDay = (offset: number) => new Date(NOW + 8 * HOUR + offset * 24 * HOUR).toISOString().slice(0, 10);
const spoken = (day: string) => `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月${Number(day.slice(8))}日`;

const stated = (utc: string) =>
  normalizeSourceTime(
    {
      meaning: "published",
      raw: utc,
      local_date: utc.slice(0, 10),
      local_time: utc.slice(11, 19),
      timezone: "UTC",
      utc,
      precision: "second",
      basis: "原文标注的发布时间",
      condition_text: null,
    },
    { instantBasis: "explicit", timezoneEvidence: "原文写明 UTC" },
  );
const report = (id: string, factId: string | null, source: string, ago: number, firstParty = false, says = "") => ({
  id: `st-${id}`,
  title: `合成报道标题 ${id}`,
  summary: `合成报道摘要 ${id}。${says}`,
  source: { id: `source-${source}`, name: source, kind: "web_list", firstParty },
  publishedAt: hoursAgo(ago),
  sourceTime: stated(hoursAgo(ago)),
  originalUrl: `https://example.invalid/${id}`,
  selected: false,
  factId,
});
const full = {
  publicId: "full-story",
  title: "合成事件：北方铜矿停产后两次调整复产计划",
  status: "active",
  reportCount: 6,
  sourceCount: 4,
  firstReportAt: hoursAgo(24 * 9),
  latestAt: hoursAgo(3),
  digest: "合成综述：北方铜矿因涌水停产，公司先维持指引，随后下调并推迟复产。",
  digestUpdatedAt: hoursAgo(2),
  summary: null,
  excerpt: null,
  latest: "合成现状：复产推迟到明年二季度。",
  keyChanges: [
    { item: "合成产量指引", before: "38万吨", after: "30万吨" },
    { item: "合成复产时间", before: "明年一季度", after: "明年二季度" },
  ],
  next: [
    { what: "合成公司公布复产方案", when: spoken(beijingDay(12)), day: { start: beijingDay(12), end: null, by: false } },
    { what: "合成监管部门给出结论", when: "明年上半年" },
  ],
  whyHot: { participants48h: 4, newParticipants6h: 1, recentReports24h: 3, observationComplete: true, rank: 2, heat: 61 },
  developments: [
    { factId: "f3", title: "合成进展：复产推迟到二季度", occurredAt: null, firstReportAt: hoursAgo(20), reportCount: 3 },
    { factId: "f2", title: "合成进展：公司下调指引", occurredAt: null, firstReportAt: hoursAgo(24 * 5), reportCount: 1 },
    { factId: "f1", title: "合成进展：地下矿区涌水停产", occurredAt: null, firstReportAt: hoursAgo(24 * 9), reportCount: 2 },
  ],
  timeline: [
    report("a", "f3", "合成矿业在线", 3),
    report("b", "f3", "合成矿业报", 12),
    report("c", "f3", "合成铜业公司", 20, true, "复产由明年一季度推迟到明年二季度。"),
    report("d", "f2", "合成铜业公司", 24 * 5, true, "指引由38万吨下调至30万吨。"),
    report("e", "f1", "合成矿业报", 24 * 8),
    report("f", "f1", "合成通讯社", 24 * 9),
  ],
  background: [
    {
      relation: "SAME_STORY",
      item: {
        id: "st-old",
        title: "合成背景：三期选厂投产",
        source: { name: "合成周刊" },
        publishedAt: null,
        sourceTime: null,
        originalUrl: "https://example.invalid/old",
      },
    },
  ],
  related: [{ publicId: "related-story", title: "合成相关事件：邻近矿山同期检修", status: "watching", latestAt: hoursAgo(50), relation: "related" }],
  heat: Array.from({ length: 60 }, (_, i) => ({ hour: hoursAgo(60 - i), heat: 20 + i })),
};
const withRepresentatives = (story: typeof full & { officialReports?: ReturnType<typeof report>[] }) => ({
  ...story,
  developments: story.developments.map((d) => ({ ...d, representative: story.timeline.find((r) => r.factId === d.factId) })),
  officialReports: story.officialReports ?? story.timeline.filter((r) => r.source.firstParty),
});
/** One report, and nobody has written it up. */
const bare = {
  ...full,
  publicId: "bare-story",
  title: "合成事件：一家媒体报道的小修",
  status: "watching",
  reportCount: 1,
  sourceCount: 1,
  firstReportAt: hoursAgo(30),
  latestAt: hoursAgo(30),
  digest: null,
  digestUpdatedAt: null,
  latest: null,
  keyChanges: [],
  next: [],
  whyHot: { participants48h: 1, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [{ factId: "b1", title: "合成进展：选厂小修", occurredAt: null, firstReportAt: hoursAgo(30), reportCount: 1 }],
  timeline: [report("only", "b1", "合成矿业报", 30)],
  background: [],
  related: [],
  heat: [],
};
/** Quiet for five days, its dates gone by, while a related event went on. */
const quiet = {
  ...full,
  publicId: "quiet-story",
  title: "合成事件：南方锌矿环评听证结束",
  status: "settled",
  reportCount: 2,
  sourceCount: 2,
  firstReportAt: hoursAgo(24 * 8),
  latestAt: hoursAgo(24 * 5),
  latest: "合成现状：听证会已经开完。",
  keyChanges: [],
  next: [{ what: "合成听证会", when: spoken(beijingDay(-6)), day: { start: beijingDay(-6), end: null, by: false } }],
  whyHot: { participants48h: 0, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [
    { factId: "q2", title: "合成进展：听证会召开", occurredAt: null, firstReportAt: hoursAgo(24 * 5), reportCount: 1 },
    { factId: "q1", title: "合成进展：环评受理", occurredAt: null, firstReportAt: hoursAgo(24 * 8), reportCount: 1 },
  ],
  timeline: [report("q-a", "q2", "合成矿业报", 24 * 5), report("q-b", "q1", "合成通讯社", 24 * 8)],
  background: [],
  related: [
    { publicId: "older-story", title: "合成相关事件：早先的勘探", status: "settled", latestAt: hoursAgo(24 * 20), relation: "related" },
    { publicId: "later-story", title: "合成相关事件：锌矿获批开工", status: "active", latestAt: hoursAgo(4), relation: "related" },
  ],
};
/** A crowded one: the answer carries the newest hundred of 412 reports, of forty steps, and one official report older than those; a hearing of three days is next. */
const HEARING = { start: beijingDay(5), end: beijingDay(7), by: false };
const crowd = {
  ...full,
  next: [{ what: "合成听证会", when: `${spoken(HEARING.start)}至${spoken(HEARING.end)}`, day: HEARING }],
  publicId: "crowded-story",
  title: "合成事件：二十家媒体连续报道四周",
  reportCount: 412,
  sourceCount: 20,
  firstReportAt: hoursAgo(24 * 27),
  developments: Array.from({ length: 40 }, (_, i) => ({
    factId: `c${i}`,
    title: `合成进展第 ${40 - i} 步`,
    occurredAt: null,
    firstReportAt: hoursAgo(3 + i * 16),
    reportCount: 10,
  })),
  timeline: Array.from({ length: 100 }, (_, i) => report(`crowd-${i}`, `c${i % 40}`, `合成媒体 ${i % 20}`, 3 + i * 6)),
  officialReports: [report("crowd-official", "c39", "合成监管机构", 24 * 26, true)],
};
const stories: Record<string, unknown> = Object.fromEntries(
  [full, bare, quiet, crowd].map((story) => [story.publicId, withRepresentatives(story as typeof full)]),
);

const api = createServer((req, res) => {
  const { pathname } = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  const id = /^\/api\/site\/stories\/([^/]+)$/.exec(pathname)?.[1] ?? "";
  if (stories[id]) return send(stories[id]);
  res.statusCode = id === "down-story" ? 503 : 404;
  send({ code: id === "down-story" ? "unavailable" : "not_found", message: "fixture", request_id: "fixture" });
});

type Web = { origin: string; stop: () => Promise<void> };
async function startWeb(reader: string, apiBase: string): Promise<Web> {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: apiBase,
      READER_IMPL: reader,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    const read = (chunk: Buffer) => {
      logs += chunk;
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolve(`http://127.0.0.1:${match[1]}`);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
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

let webs: { old: Web; new: Web }, browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const apiBase = await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`);
  const [old, rewritten] = await Promise.all([startWeb("old", apiBase), startWeb("new", apiBase)]);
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

async function pageAt(t: { after: (fn: () => Promise<void>) => void }, width: number) {
  const phone = width < 961;
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone, reducedMotion: "reduce" });
  t.after(() => context.close());
  await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => assert.deepEqual(errors, []));
  return page;
}

/** The search and share tags as the server sends them. */
async function headOf(url: string) {
  const html = await (await fetch(url)).text();
  const tags =
    html
      .slice(0, html.indexOf("</head>"))
      .match(
        /<title>.*?<\/title>|<meta (?:name|property)="(?!amp-reader)[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>|<script type="application\/ld\+json">.*?<\/script>/g,
      ) ?? [];
  return tags.sort();
}

/** Everything the page can be made to say: each fold opened, each tab of its lists read. */
async function readAll(page: Page) {
  const main = page.locator("main");
  const read = async () => {
    const shut = main.locator("button[aria-expanded=false]:not([aria-haspopup])");
    for (let i = 0; i < 20 && (await shut.count()); i++) await shut.first().click();
    return (await main.innerText()).replace(/\s+/g, " ");
  };
  let text = await read();
  const tabs = main.getByRole("tab");
  for (let i = 0; i < (await tabs.count()); i++) {
    await tabs.nth(i).click();
    text += await read();
  }
  return text;
}

test("search engines and shared links read the same head on both pages, in both languages", async () => {
  for (const path of ["/story/full-story", "/en/story/full-story", "/story/bare-story"]) {
    const [old, rewritten] = await Promise.all([headOf(webs.old.origin + path), headOf(webs.new.origin + path)]);
    assert.ok(old.length > 12, "the old page's tags were found");
    assert.deepEqual(rewritten, old, path);
  }
});

test("nothing the old page tells about an event is lost on the new one", { timeout: 60_000 }, async (t) => {
  const page = await pageAt(t, 1440);
  const facts = [
    full.title,
    full.digest,
    ...full.keyChanges.flatMap((c) => [c.item, c.before, c.after]),
    ...full.next.flatMap((n) => [n.what, n.day ? dayLabel(n.day.start, beijingDay(0), false) : n.when]),
    ...full.developments.map((d) => d.title),
    ...full.timeline.flatMap((r) => [r.title, r.summary, r.source.name]),
    ...full.background.flatMap(({ item }) => [item.title, item.source.name]),
    ...full.related.map((r) => r.title),
    "持续更新",
    "6 篇报道",
  ];
  await page.goto(`${webs.old.origin}/story/full-story`);
  const old = await readAll(page);
  await page.goto(`${webs.new.origin}/story/full-story`);
  const rewritten = await readAll(page);
  const told = facts.filter((fact) => old.includes(fact));
  assert.ok(told.length > facts.length * 0.9, `the old page was read: ${facts.filter((fact) => !old.includes(fact)).join(" / ")}`);
  assert.deepEqual(
    told.filter((fact) => !rewritten.includes(fact)),
    [],
  );
  // And what it did not have: where the event stands in its newest step's words, who stated a change and when, how far
  // off the next day is, and where it ranks.
  const changedOn = dayLabel(full.timeline[3]!.sourceTime.beijing_date!, beijingDay(0), false);
  for (const added of [`现在 ${full.developments[0]!.title}`, `38万吨 30万吨 ${changedOn} · 合成铜业公司`, "12 天", "热点榜第 2"])
    assert.ok(rewritten.includes(added), added);
});

test("an event gone quiet says for how long, the day it came to where it stands, and where the matter went on", async (t) => {
  const page = await pageAt(t, 390);
  await page.goto(`${webs.new.origin}/story/quiet-story`);
  const overview = page.locator("#event-overview");
  await expect(overview).toContainText("5 天没有新报道");
  await expect(overview).not.toContainText("现在");
  const step = page.locator("#event-storyline [data-development]").first();
  const day = await step.locator("p").first().innerText();
  await expect(overview.getByRole("link", { name: `${day} 合成进展：听证会召开` })).toBeVisible();
  await expect(overview.getByRole("link", { name: /^后来/ })).toHaveAttribute("href", "/story/later-story");
  await expect(page.getByRole("heading", { level: 2, name: "原定的日子" })).toBeVisible();
  await expect(page.locator("#event-next")).toContainText("已过");
});

test("one report and no write-up still make a whole page, and say what is not there yet", async (t) => {
  const page = await pageAt(t, 390);
  await page.goto(`${webs.new.origin}/story/bare-story`);
  const text = await page.locator("main").innerText();
  assert.match(text, /还没有官方发布/);
  assert.match(text, /还没有综述|综述还没/);
  for (const none of ["#event-changes", "#event-next", "#event-outlets", "#event-related", "#event-background"])
    await expect(page.locator(none), none).toHaveCount(0);
  assert.equal(await page.locator("figure.ev-strip").count(), 0, "one day is no picture");
  assert.doesNotMatch(text, /undefined|null|NaN/);
});

test("a crowded event shows a few of everything and the way to the rest, and says what its beads stand for", { timeout: 60_000 }, async (t) => {
  const page = await pageAt(t, 390);
  await page.goto(`${webs.new.origin}/story/crowded-story`);
  const steps = page.locator("[data-development]");
  await expect(page.locator("#event-next")).toContainText(`5 天${spanLabel(HEARING, beijingDay(0), false)}`);
  const first = await steps.count();
  assert.ok(first <= 8, `${first} steps at first`);
  await page.getByRole("button", { name: /再看 \d+ 步/ }).click();
  await expect.poll(() => steps.count()).toBeGreaterThan(first);
  await page.getByRole("tab", { name: "412 篇报道" }).click();
  await expect(page.locator("#event-storyline")).toContainText("共 412 篇，这里列最近 100 篇。");
  assert.ok((await page.locator("main *").count()) < 900, "a crowded page stays light");
  // The official report is older than the hundred listed: the original documents and their filter still have it.
  await expect(page.locator("#event-evidence")).toContainText("合成报道标题 crowd-official");
  await page.locator("#event-storyline select").selectOption("official");
  await expect(page.locator("#event-storyline ol > li")).toHaveCount(1);
  await expect(page.locator("#event-storyline")).toContainText("合成报道标题 crowd-official");
  await expect(page.locator("#event-storyline")).not.toContainText("这里列最近");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "nothing runs off the side");
});

test("an event that cannot be read and one that does not exist each say so, with a way on", async (t) => {
  const page = await pageAt(t, 390);
  const down = await page.goto(`${webs.new.origin}/story/down-story`);
  assert.equal(down!.status(), 503);
  const retry = page.getByRole("link", { name: "重试" });
  await expect(retry).toHaveAttribute("href", "/story/down-story");
  const missing = await page.goto(`${webs.new.origin}/story/no-such-story`);
  assert.equal(missing!.status(), 404);
  await expect(page.getByRole("link", { name: "回到首页" })).toHaveAttribute("href", "/");
  assert.match(await page.content(), /<meta name="robots" content="noindex"/);
  await expect(page.getByRole("link", { name: "重试" })).toHaveCount(0);
});

/** Controls a finger would miss: under 44 pixels either way, counting the larger area drawn around small text. */
const tooSmall = (page: Page) =>
  page.evaluate(() => {
    const small: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("a, button, select, input, summary")) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || el.closest("footer, .sr-only") || el.matches(".sr-only, [data-skip-link]")) continue;
      const around = getComputedStyle(el, "::before");
      const area = (side: number, drawn: string) => Math.max(side, around.position === "absolute" ? Number.parseFloat(drawn) || 0 : 0);
      const [width, height] = [area(box.width, around.width), area(box.height, around.height)];
      if (width < 43.5 || height < 43.5) small.push(`${Math.round(width)}×${Math.round(height)} ${el.getAttribute("aria-label") ?? el.innerText}`);
    }
    return small;
  });

test("pressed again while it opens, a card turns round from the height it has, and what follows it does not jump at the end", {
  timeout: 60_000,
}, async (t) => {
  const page = await pageAt(t, 1440);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(`${webs.new.origin}/story/full-story`);
  await page.waitForFunction(() => !("settling" in document.documentElement.dataset));
  const seen = await page.locator("#event-storyline").evaluate(async (card) => {
    const [steps, reports] = [...card.querySelectorAll<HTMLElement>("[role=tab]")];
    const next = () => new Promise(requestAnimationFrame);
    const moving = () => card.getAnimations({ subtree: true }).filter((one) => one.id === "room");
    const height = () => card.getBoundingClientRect().height;
    const heights = [height()];
    card.scrollIntoView({ behavior: "instant" });
    reports!.click();
    await next();
    const [opening] = moving();
    opening!.currentTime = 100;
    heights.push(height());
    steps!.click();
    await next();
    const left = moving();
    for (const one of left) one.currentTime = 0;
    heights.push(height());
    // The last moment of it, and the rest that follows.
    for (const one of left) one.currentTime = Number(one.effect!.getComputedTiming().endTime) - 0.01;
    heights.push(height());
    for (const one of left) one.finish();
    heights.push(height());
    return { left: left.length, heights: heights.map(Math.round) };
  });
  const [rest, half] = seen.heights;
  assert.ok(half! > rest!, `${seen.heights}`);
  assert.deepEqual(seen, { left: 1, heights: [rest, half, half, rest, rest] });
});

test("on a phone everything that can be pressed takes a finger, with every fold open", { timeout: 60_000 }, async (t) => {
  const page = await pageAt(t, 390);
  for (const path of ["/story/full-story", "/en/story/full-story", "/story/bare-story", "/story/quiet-story"]) {
    await page.goto(webs.new.origin + path);
    await readAll(page);
    assert.deepEqual(await tooSmall(page), [], path);
  }
  await page.locator("[data-phone-bar] button").last().click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  assert.deepEqual(await tooSmall(page), [], "the sheet of more actions");
});

const shownDays = (page: Page) => page.getByRole("slider", { name: /^每天几篇/ });
const reading = (page: Page) => page.locator("[data-scrub-tip]");

test("a finger drawn across the days reads them; a tap keeps that day's reports, and the same day again brings back the steps", {
  timeout: 60_000,
}, async (t) => {
  const page = await pageAt(t, 390);
  await page.goto(`${webs.new.origin}/story/full-story`);
  const days = shownDays(page);
  await days.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await days.boundingBox())!;
  const finger = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
    finger.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const y = box.y + box.height - 12;
  await touch("touchStart", box.x + box.width - 3, y);
  await expect(reading(page)).toHaveText(/ · \d 篇$/);
  // To the left edge: the day of the first report, which had one.
  await touch("touchMove", box.x + box.width / 2, y);
  await touch("touchMove", box.x + 3, y);
  const first = dayLabel(full.timeline.at(-1)!.sourceTime.beijing_date!, beijingDay(0), false);
  await expect(reading(page)).toHaveText(`${first} · 1 篇`);
  // It was only being read: nothing is chosen by letting go.
  await touch("touchEnd");
  await expect(reading(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^只看/ })).toHaveCount(0);
  await expect(page.locator("[data-development]").first()).toBeVisible();
  await page.touchscreen.tap(box.x + 3, y);
  await expect(page.getByRole("button", { name: `只看 ${first}` })).toBeVisible();
  await expect(page.locator("#event-storyline").getByRole("link", { name: /合成报道标题/ })).toHaveCount(1);
  await page.touchscreen.tap(box.x + 3, y);
  await expect(page.locator("[data-development]").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^只看/ })).toHaveCount(0);
  // Every day of the reports; then a finger that moves up scrolls the page.
  await page.touchscreen.tap(box.x + 3, y);
  await page.getByRole("button", { name: `只看 ${first}` }).click();
  await expect(page.locator("#event-storyline").getByRole("link", { name: /合成报道标题/ })).toHaveCount(6);
  const before = await page.evaluate(() => scrollY);
  const at = (await days.boundingBox())!;
  await touch("touchStart", at.x + 40, at.y + at.height - 12);
  for (let i = 1; i <= 6; i++) await touch("touchMove", at.x + 40, at.y + at.height - 12 - i * 20);
  await touch("touchEnd");
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(before);
  await expect(page.getByRole("button", { name: /^只看/ })).toHaveCount(0);
});

test("the keyboard reads the days and the heat, and goes on from the first new row of what it opens", { timeout: 60_000 }, async (t) => {
  const page = await pageAt(t, 1440);
  await page.goto(`${webs.new.origin}/story/full-story`);
  const days = shownDays(page);
  await days.focus();
  await page.keyboard.press("End");
  await expect(reading(page)).toHaveText(/ · \d 篇$/);
  await page.keyboard.press("ArrowLeft");
  const said = (await days.getAttribute("aria-valuetext"))!;
  assert.equal(await reading(page).innerText(), said.replace("，", " · "));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: new RegExp(`^只看 ${said.split("，")[0]}`) })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reading(page)).toHaveCount(0);

  await page.getByRole("button", { name: "看近 7 天走势" }).click();
  const heat = page.getByRole("slider", { name: /^热度走势/ });
  await heat.focus();
  await page.keyboard.press("End");
  await expect(reading(page)).toHaveText(/ \d\d:\d\d · 79$/);
  await page.keyboard.press("Home");
  await expect(reading(page)).toHaveText(/ \d\d:\d\d · 20$/);

  // More steps: the next Tab goes on among the new ones, though the button that showed them is gone.
  await page.goto(`${webs.new.origin}/story/crowded-story`);
  const steps = page.locator("[data-development]");
  const shown = await steps.count();
  for (let more = page.getByRole("button", { name: /再看 \d+ 步/ }); await more.count(); ) await more.press("Enter");
  assert.equal(await steps.count(), 40);
  assert.ok(await steps.nth(shown + 30).evaluate((el) => el.contains(document.activeElement)), "the first of the last ones shown");
});

test("回到顶部 comes when the reader turns back, in the middle of a phone's screen, and never on the way down", { timeout: 60_000 }, async (t) => {
  const page = await pageAt(t, 390);
  await page.goto(`${webs.new.origin}/story/crowded-story`);
  const button = page.locator('button[aria-label="回到顶部"]');
  const shown = () => button.evaluate((el) => el.getAttribute("aria-hidden") === null);
  await page.evaluate(() => scrollTo(0, innerHeight * 2));
  await page.waitForTimeout(100);
  assert.equal(await shown(), false, "reading down, it stays away");
  await page.evaluate(() => scrollBy(0, -120));
  await expect.poll(shown).toBe(true);
  const box = (await button.boundingBox())!;
  assert.ok(Math.abs(box.x + box.width / 2 - 195) <= 1, "in the middle, clear of the arrows at the end of the lines");
  await button.click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await expect.poll(shown).toBe(false);
});
