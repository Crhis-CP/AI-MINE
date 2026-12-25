// The laws' weekly and monthly reports and the version history in a browser, on synthetic answers: filters are part of
// the address, a correction is said once, an old edition leads to the current one, and more is read below what is there.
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
        content_version: `report-${edition}`,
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
  await page.getByLabel("国家与组织", { exact: true }).selectOption("CN");
  await page.getByLabel("经营主题", { exact: true }).selectOption("mineral_rights");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(page).toHaveURL(/jurisdiction=CN.*theme=mineral_rights|theme=mineral_rights.*jurisdiction=CN/);
  await page.getByRole("link", { name: report.title, exact: true }).click();
  await expect(page).toHaveURL(/\/policies\/reports\/report-fixture\?.*jurisdiction=CN/);
  await expect(page.locator("[data-report-correction]")).toHaveText("更正说明 · 本期有 1 份文书因来源撤回或公开资格变化已移除。");
  await expect(page.locator("[data-report-earlier]")).toHaveCount(0);
  await expect(page.getByText(/第\s*2\s*版/)).toHaveCount(0);

  await expect(page.getByText("第二页的合成文书")).toHaveCount(0);
  await page.getByRole("button", { name: /^继续/ }).click();
  await expect(page.getByText("第二页的合成文书").first()).toBeVisible();
  await expect(page.getByText(report.groups[0]!.documents[0]!.policy.title).first()).toBeVisible();

  await page.goto(`${web.origin}/policies/reports/${report.id}?jurisdiction=CN&theme=mineral_rights&edition=1`);
  await expect(page.locator("[data-report-earlier]")).toContainText("这是本期较早的一版。");
  await expect(page.locator("[data-report-correction]")).toHaveCount(0);
  await page.getByRole("link", { name: "查看本期当前内容", exact: true }).click();
  await expect(page).not.toHaveURL(/edition=/);
  await expect(page).toHaveURL(/theme=mineral_rights/);
  assert.ok(calls.some((call) => call.includes("edition=1") && call.includes("jurisdiction=CN")));

  await page.goto(`${web.origin}/policies/${history.policy_id}/history`, { waitUntil: "networkidle" });
  await expect(page.getByRole("link", { name: "合成正式版本一" })).toBeVisible();
  await page.getByRole("button", { name: "继续查看版本记录", exact: true }).click();
  await expect(page.getByRole("link", { name: "更早的合成版本" })).toBeVisible();
  await expect(page.getByRole("link", { name: "合成正式版本一" })).toBeVisible();
  await expect(page.getByRole("button", { name: "继续查看版本记录", exact: true })).toHaveCount(0);
  assert.deepEqual([errors, blocked], [[], []]);
});
