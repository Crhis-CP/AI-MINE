import { normalizeSourceTime } from "@amp/contracts/time-assertion";
// A source that gave only the date is kept at the start of that Beijing day, and pages show the date alone
// (Owner 2026-10-05: 只显示日期; TASK-0040): the time column shows a dash, never 00:00, and the article page
// shows the stated date with no time and no "几天前". Run after `npm run build --workspace @amp/web`.
// Real production server and router, synthetic HTTP API only.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { beijingDate } from "@amp/contracts/time";
import { isDateOnlyInstant, NO_TIME } from "../app/lib/format.ts";
import { webEnvironment } from "../runtime-env.ts";
import { v3Origin } from "./v3-proxy.ts";

const today = beijingDate(new Date());
const dayStart = new Date(`${today}T00:00:00+08:00`).toISOString();
const timed = new Date(`${today}T00:30:00+08:00`).toISOString();
const item = (id: string, title: string, publishedAt: string | null, timelineAt: string) => ({
  id,
  title,
  summary: "合成摘要",
  reason: null,
  source: { name: "合成来源" },
  publishedAt,
  timelineAt,
  category: null,
  tags: [],
  score: null,
  selected: false,
  channel: "news",
});
// Three weeks back: a day this near is written without its year, also across New Year.
const STATED = beijingDate(new Date(Date.now() - 21 * 86400_000));
const STATED_LABEL = `${Number(STATED.slice(5, 7))}月${Number(STATED.slice(8))}日`;
const statedDay = new Date(`${STATED}T00:00:00+08:00`).toISOString();
/** The day as the page marks it up: read by machines as the date alone, whatever it says to a reader. */
const marked = (words: string) => new RegExp(`<time[^>]*datetime="${STATED}"[^>]*>${words}</time>`, "i");
const dayProof = normalizeSourceTime(
  {
    meaning: "published",
    raw: STATED,
    local_date: STATED,
    local_time: null,
    timezone: null,
    utc: null,
    precision: "date",
    basis: "原文日期",
    condition_text: null,
  },
  { instantBasis: null, timezoneEvidence: null },
);
const midnightProof = normalizeSourceTime(
  {
    meaning: "published",
    raw: `${STATED}T00:00:00+08:00`,
    local_date: STATED,
    local_time: "00:00:00",
    timezone: "Asia/Shanghai",
    utc: statedDay,
    precision: "second",
    basis: "原文明确时刻",
    condition_text: null,
  },
  { instantBasis: "explicit", timezoneEvidence: "原文时区" },
);
const detail = {
  ...item("day-only", "只写日期的合成稿", statedDay, statedDay),
  sourceTime: dayProof,
  revision: 1,
  originalTitle: null,
  source: { id: "synthetic", name: "合成来源", kind: "web_list", firstParty: true },
  links: { original: "https://source.invalid/a/1" },
  discoveredAt: new Date("2026-10-06T04:30:00+08:00").toISOString(),
  story: null,
  readingMode: "summary-only",
  author: null,
  language: "zh-CN",
  body: null,
  outline: [],
  relatedStories: [],
  indexable: false,
  group: null,
  hasTranslation: false,
  bodyLanguage: "zh",
};
const story = {
  publicId: "s-day",
  title: "只写日期的合成事件",
  status: "active",
  reportCount: 1,
  sourceCount: 1,
  firstReportAt: statedDay,
  latestAt: statedDay,
  digest: null,
  digestUpdatedAt: null,
  summary: "合成事件摘要",
  excerpt: null,
  latest: null,
  whyHot: { participants48h: 1, newParticipants6h: 0, recentReports24h: 0, observationComplete: true, rank: null, heat: null },
  developments: [],
  officialReports: [],
  timeline: [
    {
      id: "day-only",
      title: "只写日期的合成稿",
      summary: "合成摘要",
      source: { id: "synthetic", name: "合成来源", kind: "web_list", firstParty: true },
      publishedAt: statedDay,
      originalUrl: "https://source.invalid/a/1",
      selected: false,
      factId: "f1",
    },
  ],
  heat: [],
  related: [],
};
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://api.local");
  res.setHeader("Content-Type", "application/json");
  if (url.pathname === "/api/site/meta") return res.end(JSON.stringify({ changelogVersion: "2026-10-06T00:00" }));
  if (url.pathname === "/api/site/hot") return res.end(JSON.stringify({ entries: [] }));
  if (url.pathname === "/api/site/items/day-only") return res.end(JSON.stringify(detail));
  if (url.pathname === "/api/site/items/precise-midnight") return res.end(JSON.stringify({ ...detail, id: "precise-midnight", sourceTime: midnightProof }));
  if (url.pathname === "/api/site/items/unconfirmed-legacy") return res.end(JSON.stringify({ ...detail, id: "unconfirmed-legacy", sourceTime: null }));
  if (url.pathname === "/api/site/items/undated")
    return res.end(
      JSON.stringify({
        ...detail,
        id: "undated",
        title: "读不到发布日期的合成稿",
        sourceTime: null,
        publishedAt: null,
        discoveredAt: "2026-10-10T02:57:07.420Z",
      }),
    );
  if (url.pathname === "/api/site/stories/s-day") return res.end(JSON.stringify(story));
  if (url.pathname === "/api/site/pool")
    return res.end(
      JSON.stringify({
        filters: { channel: "all", category: null, tag: null, topic: null, q: null, tab: "time" },
        items: [item("timed", "有时刻的合成稿", timed, timed), item("day-only", "只写日期的合成稿", dayStart, dayStart)],
        page: 1,
        pageCount: 1,
        total: 2,
        todayCount: 2,
        freshness: dayStart,
        generatedAt: dayStart,
      }),
    );
  res.statusCode = url.pathname.startsWith("/api/admin/") ? 401 : 404;
  res.end(JSON.stringify({ code: "not_found" }));
});

let web: ChildProcess;
let origin = "";
let logs = "";
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  // The article page reads the public v3 detail (TASK-0904): the pass-through answers it from the same synthetic item.
  const apiBase = await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`);
  web = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      ...process.env,
      WEB_PORT: "0",
      PRIVATE_HOST: "private.localhost",
      TRUST_PROXY: "false",
      API_BASE_URL: apiBase,
      PRIVATE_API_BASE_URL: apiBase,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    web.on("exit", () => reject(new Error(`web exited: ${logs}`)));
    web.stderr!.on("data", (chunk) => (logs += String(chunk)));
    web.stdout!.on("data", (chunk) => {
      logs += String(chunk);
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        origin = `http://127.0.0.1:${match[1]}`;
        clearTimeout(timeout);
        resolve();
      }
    });
  });
});
after(async () => {
  if (web && web.exitCode === null) {
    web.kill("SIGTERM");
    await once(web, "exit");
  }
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

test("the start of a Beijing day stands for a date alone, not a time", () => {
  assert.equal(isDateOnlyInstant(dayStart), true);
  assert.equal(isDateOnlyInstant(timed), false);
  assert.equal(isDateOnlyInstant("2026-10-06T00:00:00Z"), false, "UTC midnight is 08:00 in Beijing, a real time");
});

test("全部动态 shows a dash for a date-only item and the time for a timed one, never 00:00", async () => {
  const res = await fetch(`${origin}/all`);
  assert.equal(res.status, 200);
  const html = await res.text();
  const slots = [...html.matchAll(/<time\b[^>]*>([^<]*)<\/time>/g)].map((m) => m[1]);
  assert.ok(slots.includes("00:30"), `the timed item keeps its time (${slots.join(", ")})`);
  assert.ok(slots.includes(NO_TIME), "the date-only item shows a dash");
  assert.ok(!slots.includes("00:00"), "no day's start is shown as a time");
  assert.match(html, new RegExp(`<time[^>]*datetime="${today}"[^>]*>${NO_TIME}</time>`, "i"), "its machine-readable value is the date alone");
});

test("an article page shows a date-only source's stated date alone, not 00:00 or the time it was found", async () => {
  const res = await fetch(`${origin}/items/day-only`);
  assert.equal(res.status, 200);
  const html = await res.text();
  // What a reader sees: the page without the serialized loader data.
  const visible = html.replace(/<script[\s\S]*?<\/script>/g, "");
  assert.match(visible, marked(STATED), "the stated date");
  assert.doesNotMatch(visible, /04:30/, "never the moment it was found");
  assert.doesNotMatch(visible, /00:00/, "never the day's start as a time");
  assert.doesNotMatch(visible, /天前|小时前/, "no relative time from the day's start");
});

test("an article with no source date says when it was collected, and never calls that its publication", async () => {
  const res = await fetch(`${origin}/items/undated`);
  assert.equal(res.status, 200);
  const visible = (await res.text()).replace(/<script[\s\S]*?<\/script>/g, "");
  assert.match(visible, /10月10日 10:57 收录/);
  assert.match(visible, /收录时间[\s\S]{0,160}2026-10-10 10:57/);
  assert.doesNotMatch(visible, /发布时间/);
});

test("a story page shows a date-only report and update by date, not as hours ago or 00:00", async () => {
  const res = await fetch(`${origin}/story/s-day`);
  assert.equal(res.status, 200);
  const visible = (await res.text()).replace(/<script[\s\S]*?<\/script>/g, "");
  assert.match(visible, marked(`${STATED_LABEL} 更新`), "the header says the day it was updated");
  assert.doesNotMatch(visible, /小时前|天前/, "no hours counted from the day's start");
  assert.match(visible, marked(STATED_LABEL), "the report shows its day alone");
  assert.doesNotMatch(visible, />\s*00:00\s*</, "never the day's start as a time");
});

test("a proved midnight stays a real clock time and an explicit unknown overrides the legacy timestamp", async () => {
  const precise = await fetch(`${origin}/items/precise-midnight`);
  assert.equal(precise.status, 200);
  const html = (await precise.text()).replace(/<script[\s\S]*?<\/script>/g, "");
  assert.ok(html.includes(`${STATED} 00:00`));
  assert.match(html, new RegExp(`datetime="${statedDay}"`, "i"));
  const unknown = await fetch(`${origin}/items/unconfirmed-legacy`);
  const hidden = (await unknown.text()).replace(/<script[\s\S]*?<\/script>/g, "");
  assert.match(hidden, /收录时间/);
  assert.doesNotMatch(hidden, /发布时间/);
  assert.ok(!hidden.includes(STATED));
});
