// The preview of a source (admin/routes/source.tsx) is made by another process: the page follows it until it is there,
// also when it was asked for before the page was opened, and stops asking once the page is left. Run after
// `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { startWeb, type Web } from "./web-server.ts";

const AT = "2026-10-15T08:00:00.000Z";
const SOURCE = {
  id: "fixture",
  name: "合成信源",
  kind: "rss",
  config: { feedUrl: "https://mining.invalid/feed.xml" },
  tags: [],
  first_party: false,
  owner_entity_id: null,
  tier: "T2",
  participation_mode: "editorial",
  interval_minutes: 30,
  site_fulltext: true,
  syndicate_fulltext: false,
  enabled: false,
  archived_at: null,
  health: "ok",
  fail_count: 0,
  last_fetch_at: null,
  last_ok_at: null,
  last_error: null,
  cursor: null,
  next_fetch_at: null,
  imported_from: null,
  created_at: AT,
  updated_at: AT,
};
const RESULT = { ms: 12, count: 1, items: [{ title: "合成矿业样例", url: "https://mining.invalid/1", publishedAt: AT, excerpt: "" }] };
let status: "queued" | "running" | "succeeded" = "queued";
let reads = 0;
const api = createServer((req, res) => {
  const path = new URL(req.url!, "http://fixture").pathname;
  const send = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (path === "/api/admin/me") return send({ name: "合成负责人", csrf: "fixture", dev: false, owner: true });
  if (path === "/api/admin/nav-counts") return send({ feedback: 0, sources: 0, runs: 0 });
  if (path === "/api/admin/sources/fixture")
    return send({ source: SOURCE, permission: null, runs: [], items: [], stats: { total: 0, last7d: 0, selected: 0 }, history: [], republish: null });
  if (path === "/api/admin/sources/fixture/preview") {
    reads++;
    return send({ draft: null, previews: [{ id: 7, draft_id: null, status, result: status === "succeeded" ? RESULT : null, error: null }] });
  }
  if (path === "/api/admin/audit") return send({ page: 1, rows: [] });
  res.writeHead(404, { "content-type": "application/json" }).end("{}");
});

let web: Web, browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "source-preview" });
  browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable(),
    args: ["--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP private.localhost 127.0.0.1"],
  });
});
after(async () => {
  await browser?.close();
  await web?.stop();
  api.closeAllConnections();
  await new Promise<void>((resolve) => api.close(() => resolve()));
});

test("a preview under way is followed to its result, and no longer once the page is left", { timeout: 30_000 }, async () => {
  const origin = web.origin.replace("127.0.0.1", "private.localhost");
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await isolateBrowser(context, [origin]);
    const page = await context.newPage();
    await page.goto(`${origin}/admin/sources/fixture`);
    await expect(page.getByText("预览已排队")).toBeVisible();
    status = "running";
    const before = reads;
    await expect.poll(() => reads, { timeout: 5_000 }).toBeGreaterThan(before + 1);
    await expect(page.getByText("预览已排队")).toBeVisible();
    status = "succeeded";
    await expect(page.getByRole("link", { name: "合成矿业样例" })).toBeVisible();

    status = "queued";
    await page.reload();
    await expect(page.getByText("预览已排队")).toBeVisible();
    await page.locator('a[href="/admin/audit"]:visible').first().click();
    await expect(page).toHaveURL(`${origin}/admin/audit`);
    await expect(page.getByText("预览已排队")).toHaveCount(0);
    const left = reads;
    await page.waitForTimeout(2_500);
    assert.equal(reads, left);
  } finally {
    await context.close();
  }
});
