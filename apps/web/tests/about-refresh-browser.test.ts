// Production router/browser with a changing local statistics API; no external requests or accounts.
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
  origin = "",
  count = 1,
  unavailable = false,
  statsCalls = 0;
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null });
  if (url.pathname === "/api/site/information")
    return send({ revision: 0, updatedAt: null, about: "合成网站介绍", contactEmail: null, contactPage: null, metalLinks: [] });
  if (url.pathname === "/api/site/stats") {
    statsCalls++;
    if (unavailable) {
      res.statusCode = 503;
      return send({ code: "temporarily_unavailable" });
    }
    return send({
      sources: count,
      sourceKinds: count ? { rss: count } : {},
      heatOnlySources: 0,
      items: count * 10,
      selected: count,
      dailies: count,
      day: { collected: count, selected: count },
      sampleSources: Array.from({ length: count }, (_, n) => ({ name: `合成来源${n}`, kind: "rss", heatOnly: false })),
      latest: count ? [{ id: `item-${count}`, title: `合成精选${count}`, source: "合成来源" }] : [],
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
      API_BASE_URL: base,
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

test("about refreshes while visible, resumes on focus and recovers from honest failure/empty states", { timeout: 30000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 1000 }, reducedMotion: "reduce" });
  t.after(() => context.close());
  const blocked = await isolateBrowser(context, [origin]),
    page = await context.newPage(),
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install();
  // SSR figures precede hydration; wait for the browser code before advancing its interval.
  await page.goto(`${origin}/about`, { waitUntil: "networkidle" });
  // The rewritten page (TASK-0942): the number of sources is the first of the four figures; the latest picks and the
  // names of the sources followed have a card each.
  const about = page.locator("[data-about]"),
    // A figure on its way out stands beside the new one for a moment, which the stopped clock can make a long one.
    source = about.locator('[data-figure="sources"] :not([aria-hidden]) > [data-figure-value]'),
    tracked = about.locator("[data-about-tracking]");
  await expect(source).toHaveText("1");
  count = 2;
  await page.clock.fastForward(30_001);
  await expect(source).toHaveText("2");
  await expect(
    about
      .locator("[data-about-picks]")
      .getByRole("link", { name: /合成精选2/ })
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(tracked).toContainText("合成来源1");
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }));
  const hiddenCalls = statsCalls;
  count = 3;
  await page.clock.fastForward(90_001);
  assert.equal(statsCalls, hiddenCalls, "hidden tabs do not keep polling");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(source).toHaveText("3");
  count = 4;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(source).toHaveText("4");
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  // One reading that fails takes nothing away: the figures of a moment ago stand, and nothing is said.
  unavailable = true;
  const calls = statsCalls;
  await page.clock.fastForward(30_001);
  // The page asks a second time only once it has taken in the first failure.
  await expect
    .poll(async () => {
      await page.clock.fastForward(7_000);
      return statsCalls;
    })
    .toBeGreaterThan(calls + 1);
  await expect(source).toHaveText("4");
  // Still failing minutes later, honestly: no figure, no source name and no pick is left; the reader is told and can retry.
  await page.clock.fastForward(5 * 60_000);
  const failed = about.locator("[data-about-unavailable]");
  await expect(failed).toBeVisible();
  await expect(failed).toHaveAttribute("role", "status");
  await expect(about.locator("[data-figure]")).toHaveCount(0);
  await expect(tracked).toHaveCount(0);
  await expect(about.locator("[data-about-picks]")).toHaveCount(0);
  // An empty site: zeros as published, and no made-up source names or picks.
  unavailable = false;
  count = 0;
  await failed.getByRole("button", { name: "重试", exact: true }).click();
  await expect(failed).toHaveCount(0);
  await expect(source).toHaveText("0");
  await expect(about.locator("[data-about-picks]"), "no picks are made up for an empty site").toHaveCount(0);
  await expect(about, "no source names are made up for an empty sample").not.toContainText("合成来源");
  count = 1;
  await page.clock.fastForward(30_001);
  await expect(source).toHaveText("1");
  await expect(tracked).toContainText("合成来源0");
  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
});
