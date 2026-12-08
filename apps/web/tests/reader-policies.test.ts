// The rewritten policy home (TASK-0924) in its own build: one Chromium page opens it against a synthetic policy API,
// in both languages, on a wide screen and a phone. The first screen is the week ordered as the API orders it, with the
// AI's “important” mark only where the triage judged 4 or 5; a thin week brings last week below it; a failed week read
// leaves the rest of the home; any list condition makes the page the filtered list with its pages.
// Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { Policy, PolicyCard, PolicyListResponse, PolicyScopeList } from "@amp/contracts/http/public";
import { beijingDate, isoWeekLabel } from "@amp/contracts/time";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

type Card = ReturnType<typeof PolicyCard.parse>;
const base: Card = (() => {
  const p = Policy.parse(JSON.parse(readFileSync(fileURLToPath(new URL("../../../tests/fixtures/policy-public/complete.json", import.meta.url)), "utf8")));
  return PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((k) => [k, p[k as keyof typeof p]])));
})();
const card = (id: string, title: string, extra: Partial<Card> = {}): Card => PolicyCard.parse({ ...base, id, title, ...extra });
const province = [{ code: "AR-A", label: "萨尔塔省", kind: "subdivision" as const, parent: "AR" }];

const WEEK = [
  card("pol_week_a", "矿业法典第 24.196 号法律修订", { importance: 5, summary: "提高矿业权益金上限，影响全国在产矿山。" }),
  card("pol_week_b", "萨尔塔省矿业环境评估程序", { importance: 3, jurisdictions: province, summary: null }),
];
const LAST_WEEK = [card("pol_last_a", "锂出口登记办法", { importance: 4 }), card("pol_last_b", "矿区用地审批通知", { importance: null })];
// The first three show no theme on their card; the first of them has one in another language version (its theme's answer).
const ALL = Array.from({ length: 45 }, (_, i) =>
  card(`pol_all_${String(i).padStart(2, "0")}`, `文书 ${i}`, { importance: null, ...(i < 3 ? { themes: [] } : {}) }),
);

const state = { week: "normal" as "normal" | "empty" | "failed" };
const reads: string[] = [];
const listing = (items: Card[], page: number, size: number, total = items.length) =>
  PolicyListResponse.parse({
    content_version: "fixture",
    generated_at: "2026-12-08T00:00:00.000Z",
    items: items.slice((page - 1) * size, page * size),
    page,
    page_size: size,
    total,
    has_more: page * size < total,
  });
const scope = PolicyScopeList.parse({
  items: [
    { jurisdiction: { code: "AR", label: "阿根廷", kind: "country" }, readable_count: 3 },
    { jurisdiction: { code: "CN", label: "中国", kind: "country" }, readable_count: 2 },
    { jurisdiction: { code: "CL", label: "智利", kind: "country" }, readable_count: 0 },
  ],
  note: "篇数仅统计当前实际可公开文书；登记范围不代表已完成供稿。",
  updates: "pilot",
});

const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  const send = (value: unknown, status = 200) => {
    res.statusCode = status;
    res.end(JSON.stringify(value));
  };
  const q = url.searchParams;
  reads.push(`${url.pathname}${url.search}`);
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (url.pathname === "/api/site/policies/scope") return send(scope);
  if (url.pathname === "/api/site/policies") {
    const page = Number(q.get("page") ?? 1),
      size = Number(q.get("page_size") ?? 20);
    const week = q.get("week");
    if (week) {
      assert.equal(q.get("order") ?? "importance", "importance");
      const current = week === isoWeekLabel(beijingDate(Date.now()));
      if (current && state.week === "failed") return send({ code: "temporarily_unavailable" }, 503);
      return send(listing(state.week === "empty" ? [] : current ? WEEK : LAST_WEEK, page, size));
    }
    if (q.get("theme") && size === 1) return send(listing([], 1, 1, { mineral_rights: 4, tax_finance: 2 }[q.get("theme")!] ?? 0));
    if (q.get("theme")) return send(listing(q.get("theme") === "mineral_rights" ? [ALL[0]!] : [], page, size));
    if (q.get("jurisdiction") === "AR") return send(listing(ALL.slice(0, 3), page, size));
    return send(listing(ALL, page, size));
  }
  send({ code: "not_found", message: "not found", request_id: "fixture" }, 404);
});

let web: { origin: string; stop: () => Promise<void> };
let browser: Browser;
before(async () => {
  assert.ok(existsSync(fileURLToPath(new URL("../build/reader/server/index.js", import.meta.url))), "apps/web/build/reader is missing: build first");
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "reader-policies-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      READER_IMPL: "new",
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
  web = {
    origin,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      await once(child, "exit");
    },
  };
  browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update"],
  });
});
after(async () => {
  await browser?.close();
  await web?.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

async function open(width: number, path: string): Promise<{ page: Page; status: number }> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await isolateBrowser(context, [web.origin]);
  const page = await context.newPage();
  const response = await page.goto(`${web.origin}${path}`, { waitUntil: "load" });
  return { page, status: response!.status() };
}
const section = (page: Page, id: string) =>
  page.evaluate((id) => {
    const el = document.querySelector(`[data-policy-section="${id}"]`) as HTMLElement | null;
    if (!el) return null;
    return {
      heading: el.querySelector("h2")?.textContent ?? "",
      rows: [...el.querySelectorAll("li")].map((li) => (li as HTMLElement).innerText.replace(/\s+/g, " ").trim()),
      cards: [...el.querySelectorAll("[data-policy-card]")].map((li) => ({
        id: li.getAttribute("data-policy-card"),
        important: !!li.querySelector("[data-important]"),
      })),
      text: el.innerText,
    };
  }, id);
const overflow = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);

test("the home opens on the week by importance, marks only the AI's judgement, and brings last week under a thin week", async () => {
  state.week = "normal";
  for (const width of [1280, 390]) {
    const { page, status } = await open(width, "/policies");
    assert.equal(status, 200);
    assert.equal(await page.locator("h1").textContent(), "法规政策动态");
    const sections = await page.$$eval("[data-policy-section]", (els) => els.map((el) => el.getAttribute("data-policy-section")));
    assert.deepEqual(sections, ["policy-week", "policy-last-week", "policy-countries", "policy-themes", "policy-latest"]);
    const week = (await section(page, "policy-week"))!;
    assert.equal(week.heading, "本周重要法规");
    assert.deepEqual(week.cards, [
      { id: "pol_week_a", important: true },
      { id: "pol_week_b", important: false },
    ]);
    assert.match(week.rows[0]!, /重要 阿根廷.*矿业法典第 24\.196 号法律修订 提高矿业权益金上限/);
    assert.match(week.rows[1]!, /萨尔塔省/);
    const last = (await section(page, "policy-last-week"))!;
    assert.deepEqual(last.cards, [
      { id: "pol_last_a", important: true },
      { id: "pol_last_b", important: false },
    ]);
    const countries = (await section(page, "policy-countries"))!;
    assert.deepEqual(countries.rows, ["阿根廷 3", "中国 2"]);
    assert.match(countries.text, /暂无已公开文书：智利/);
    const themes = (await section(page, "policy-themes"))!;
    assert.equal(themes.rows.length, 7);
    assert.ok(themes.rows.includes("矿权 4") && themes.rows.includes("财税与资金 2") && themes.rows.includes("投资与公司 0"), themes.rows.join("|"));
    const latest = (await section(page, "policy-latest"))!;
    assert.equal(latest.cards.length, 5);
    assert.match(latest.text, /查看全部 45 份/);
    assert.match(await page.locator("[data-policy-updates]").innerText(), /试点更新中/);
    assert.ok((await overflow(page)) <= 0, `page wider than the screen at ${width}`);
    await page.context().close();
  }
});

test("a failed week read leaves the rest of the home; an empty week says so without claiming nothing happened", async () => {
  state.week = "failed";
  let { page, status } = await open(1280, "/policies");
  assert.equal(status, 200);
  assert.match((await section(page, "policy-week"))!.text, /本周重要法规暂时无法读取/);
  assert.equal((await section(page, "policy-countries"))!.rows.length, 2);
  await page.context().close();
  state.week = "empty";
  ({ page } = await open(1280, "/policies"));
  assert.match((await section(page, "policy-week"))!.text, /本周还没有新公开的法规[\s\S]*这不代表各地本周没有新法规/);
  assert.equal(await section(page, "policy-last-week"), null);
  await page.context().close();
  state.week = "normal";
});

test("the English home names places and sections in English", async () => {
  const { page } = await open(1280, "/en/policies");
  assert.equal(await page.locator("h1").textContent(), "Policy & regulation");
  assert.equal((await section(page, "policy-week"))!.heading, "This week's key regulations");
  assert.deepEqual((await section(page, "policy-countries"))!.rows, ["Argentina 3", "China 2"]);
  assert.ok((await section(page, "policy-themes"))!.rows.includes("Mineral rights 4"));
  assert.equal(await page.locator('[data-policy-card="pol_week_a"] a').getAttribute("href"), "/en/policies/pol_week_a");
  await page.context().close();
});

test("any list condition makes the page the filtered list: a country's topics, chips, pages; a bad filter is 400", async () => {
  let { page, status } = await open(1280, "/policies?jurisdiction=AR");
  assert.equal(status, 200);
  assert.equal(await page.getAttribute("[data-policies]", "data-policy-mode"), "list");
  assert.equal(await page.locator("[data-policy-heading]").textContent(), "阿根廷");
  assert.deepEqual((await section(page, "policy-place-themes"))!.rows, ["矿权 4", "财税与资金 2"]);
  assert.equal(await page.locator("[data-policy-card]").count(), 3);
  await page.context().close();

  ({ page, status } = await open(390, "/policies?theme=all&page=2"));
  assert.equal(status, 200);
  assert.equal(await page.locator("[data-policy-card]").count(), 20);
  assert.equal(await page.getAttribute("[data-policy-card]:first-child", "data-policy-card"), "pol_all_20");
  assert.match(await page.locator("#policy-results").innerText(), /45 份文书 · 第 2 \/ 3 页/);
  assert.equal(await page.locator('section[aria-labelledby="policy-results"] nav a[aria-current="page"]').innerText(), "2");
  assert.ok((await overflow(page)) <= 0, "the list is wider than a phone");
  // A nature chip keeps the topic and goes back to the first page.
  assert.equal(await page.locator('[data-policy-choice="nature"] a', { hasText: "法律" }).getAttribute("href"), "/policies?theme=all&nature=law");
  await page.context().close();

  // 未归入主题: no theme on the card shown and in no theme's answer, which reads every language version.
  ({ page, status } = await open(1280, "/policies?theme=none"));
  assert.equal(status, 200);
  assert.deepEqual(await page.$$eval("[data-policy-card]", (els) => els.map((el) => el.getAttribute("data-policy-card"))), ["pol_all_01", "pol_all_02"]);
  assert.equal(await page.locator("[data-policy-heading]").textContent(), "未归入主题");
  await page.context().close();

  ({ page, status } = await open(1280, "/policies?week=2026-W99"));
  assert.equal(status, 400);
  assert.match(await page.locator("[data-policies]").innerText(), /筛选参数有误/);
  await page.context().close();

  // The week's “view all” is a list of that week in the same order.
  reads.length = 0;
  ({ page, status } = await open(1280, `/policies?week=${isoWeekLabel(beijingDate(Date.now()))}&order=importance`));
  assert.equal(status, 200);
  assert.deepEqual(await page.$$eval("[data-policy-card]", (els) => els.map((el) => el.getAttribute("data-policy-card"))), ["pol_week_a", "pol_week_b"]);
  assert.ok(reads.some((r) => r.startsWith("/api/site/policies?") && r.includes("order=importance")));
  await page.context().close();
});
