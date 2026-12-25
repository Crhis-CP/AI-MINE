// The laws' weekly and monthly reports and the version history in a browser, on synthetic answers: filters are part of
// the address, a correction is said once, an old edition leads to the current one, and what is left of a long one comes by itself, below what is there.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { PolicyReport, PolicyReportList, PolicyScopeList, schemas } from "@amp/contracts/http/public";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { startWeb, type Web } from "./web-server.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../tests/fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));
const history = schemas.PolicyHistoryPage.parse(fixture("history"));
const report = PolicyReport.parse({
  ...fixture("report"),
  edition: 2,
  correction_of: "previous-revision",
  change: { added: 2, removed: 1, reason: "public_versions_or_coverage_changed" },
});
const second = structuredClone(report.groups[0]!);
second.documents = second.documents.map((document) => ({ ...document, policy: { ...document.policy, id: "policy-second", title: "第二页的合成文书" } }));

const calls: string[] = [];
/** What tells one state of the reports from the next. */
let state = "";
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  calls.push(req.url!);
  const cursor = url.searchParams.get("cursor");
  const answers: Record<string, (() => unknown) | undefined> = {
    "/api/site/meta": () => ({ changelogVersion: null }),
    "/api/site/content-version": () => ({ version: "1", withdrawalVersion: "1" }),
    "/api/site/policies/scope": () => PolicyScopeList.parse(fixture("scope")),
    "/api/site/policies/reports": () => PolicyReportList.parse(fixture("report-list")),
    [`/api/site/policies/reports/${report.id}`]: () => {
      const edition = Number(url.searchParams.get("edition") ?? 2);
      return PolicyReport.parse({
        ...report,
        edition,
        correction_of: edition === 1 ? null : report.correction_of,
        content_version: `report-${edition}${state}`,
        ...(cursor ? { groups: [second] } : { next_cursor: "next" }),
      });
    },
    [`/api/site/policies/${history.policy_id}/history`]: () =>
      cursor
        ? {
            ...history,
            items: history.items.map((item) => ({ ...item, document_revision_id: "revision-older", original_version: "更早的合成版本", current: false })),
          }
        : { ...history, next_cursor: "next" },
  };
  const answer = answers[url.pathname];
  res.statusCode = answer ? 200 : 404;
  res.setHeader("content-type", "application/json").setHeader("cache-control", "no-store");
  res.end(JSON.stringify(answer ? answer() : { code: "not_found" }));
});

let web: Web, browser: Browser;
before(async () => {
  await once(api.listen(0, "127.0.0.1"), "listening");
  web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "policy-reports" });
  browser = await chromium.launch({ executablePath: browserExecutable(), args: ["--disable-background-networking", "--disable-component-update"] });
});
after(async () => {
  await browser?.close();
  await web?.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

test("law reports keep their filters in the address, say a correction once and read on below", { timeout: 60_000 }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  t.after(() => context.close());
  const blocked = await isolateBrowser(context, [web.origin]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${web.origin}/policies/reports?kind=weekly`, { waitUntil: "networkidle" });
  // A choice counts at once.
  await page.getByLabel("地区", { exact: true }).selectOption("CN");
  await expect(page).toHaveURL(/jurisdiction=CN/);
  await page.getByLabel("主题", { exact: true }).selectOption("mineral_rights");
  await expect(page).toHaveURL(/jurisdiction=CN.*theme=mineral_rights|theme=mineral_rights.*jurisdiction=CN/);
  await page.getByRole("link", { name: report.title }).click();
  await expect(page).toHaveURL(/\/policies\/reports\/report-fixture\?.*jurisdiction=CN/);
  await expect(page.locator("[data-report-correction]")).toHaveText("更正说明本期有 1 份文件已经移除：来源撤回了，或者不能再公开。");
  await expect(page.locator("[data-report-earlier]")).toHaveCount(0);
  await expect(page.getByText(/第\s*2\s*版/)).toHaveCount(0);

  await expect(page.getByText("第二页的合成文书").first()).toBeVisible();
  await expect(page.getByText(report.groups[0]!.documents[0]!.policy.title).first()).toBeVisible();

  await page.goto(`${web.origin}/policies/reports/${report.id}?jurisdiction=CN&theme=mineral_rights&edition=1`);
  await expect(page.locator("[data-report-earlier]")).toContainText("这是本期较早的一版。");
  await expect(page.locator("[data-report-correction]")).toHaveCount(0);
  await page.getByRole("link", { name: "看本期现在的内容", exact: true }).click();
  await expect(page).not.toHaveURL(/edition=/);
  await expect(page).toHaveURL(/theme=mineral_rights/);
  assert.ok(calls.some((call) => call.includes("edition=1") && call.includes("jurisdiction=CN")));

  await page.goto(`${web.origin}/policies/${history.policy_id}/history`, { waitUntil: "networkidle" });
  await expect(page.getByRole("link", { name: "合成正式版本一" })).toBeVisible();
  await expect(page.getByRole("link", { name: "更早的合成版本" })).toBeVisible();
  await expect(page.getByRole("link", { name: "合成正式版本一" })).toBeVisible();
  assert.equal(calls.filter((call) => call.includes("/history") && call.includes("cursor=next")).length, 1, "what is left is asked for once");
  assert.deepEqual([errors, blocked], [[], []]);
});

test("a long report that changes while it is read stands as it is until there is as much of the new", { timeout: 60_000 }, async (t) => {
  state = "";
  const context = await browser.newContext({ viewport: { width: 390, height: 500 }, locale: "zh-CN" });
  t.after(() => {
    state = "";
    return context.close();
  });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`${web.origin}/policies/reports/${report.id}`, { waitUntil: "networkidle" });
  const later = page.getByRole("heading", { name: "第二页的合成文书" });
  await later.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 200));
  const before = (await later.boundingBox())!.y;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = /\/api\/site\/policies\/reports\/[^?]+\?.*cursor=next/;
  await page.route(next, async (route) => {
    await gate;
    await route.continue();
  });
  state = "-new";
  const asked = page.waitForRequest(next);
  await page.clock.fastForward("05:01");
  await asked;
  await expect(later).toBeInViewport();
  assert.ok(Math.abs((await later.boundingBox())!.y - before) < 1, "nothing is cut off under the reader");
  const answered = page.waitForResponse(next);
  release();
  await (await answered).finished();
  await page.clock.runFor(1000);
  await expect(later).toBeInViewport();
  assert.ok(Math.abs((await later.boundingBox())!.y - before) < 1, "and nothing moves as the new comes");
  // Something in what stands may have been taken down: where the new cannot be read to its end, the old goes all the same.
  await page.unroute(next);
  await page.route(next, (route) => route.abort());
  state = "-newer";
  await page.clock.fastForward("05:01");
  await expect(later).toHaveCount(0);
  await expect(page.getByText(report.groups[0]!.documents[0]!.policy.title).first()).toBeVisible();
  await page.unroute(next);
  await page.clock.fastForward("01:00");
  await expect(later).toHaveCount(1);
});
