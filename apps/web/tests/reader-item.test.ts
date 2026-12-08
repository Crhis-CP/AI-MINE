// The rewritten article page (TASK-0901) beside the old one: both production builds read the same answers
// (fixtures/reader-item, made by tests/reader-item-fixtures.test.ts from the real reads) and one Chromium page opens
// each article in both. The article column, the source facts and the editor's notes must read the same, the search
// tags must be the same, and the text must arrive in the browser only (TASK-0673). The parts still to be rewritten
// (the outline, sharing, the reading toolbar; TASK-0902/0903) are left out of the comparison and listed below.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "@playwright/test";
import { V3ItemDetail } from "@amp/contracts/http/v3";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

const CASES = ["fx-translated", "fx-pending", "fx-chinese", "fx-summary-only", "fx-no-body", "fx-post"] as const;
/** A report without a guide (TASK-0911): the two pages label its source excerpt differently, so it has its own test. */
const EXCERPT = "fx-excerpt";
type Answers = { site: Record<string, unknown>; siteOriginal: Record<string, unknown>; v3: unknown };
const answers = new Map<string, Answers>(
  [...CASES, EXCERPT].map((id) => [id, JSON.parse(readFileSync(new URL(`./fixtures/reader-item/${id}.json`, import.meta.url), "utf8")) as Answers]),
);
/** The lists beside the page (TASK-0902): the site's for the old page, v3's for the new one, by address. */
const lists = JSON.parse(readFileSync(new URL("./fixtures/reader-item/lists.json", import.meta.url), "utf8")) as Record<string, unknown>;
const listReads: string[] = [];
for (const [id, value] of answers) {
  V3ItemDetail.parse(value.v3);
  assert.ok(value.site && value.siteOriginal, id);
}

const bodyReads: string[] = [];
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "1", withdrawalVersion: "1" });
  if (url.pathname === "/api/site/stats") return send({ selected: 1 });
  const site = /^\/api\/site\/items\/([^/]+)(\/original)?$/.exec(url.pathname);
  if (site && answers.has(site[1]!)) {
    bodyReads.push(url.pathname);
    const found = answers.get(site[1]!)!;
    return send(site[2] ? found.siteOriginal : found.site);
  }
  if (url.pathname in lists) {
    listReads.push(url.pathname);
    return send(lists[url.pathname]);
  }
  const v3 = /^\/api\/v3\/items\/([^/]+)$/.exec(url.pathname);
  if (v3 && answers.has(v3[1]!)) return send(answers.get(v3[1]!)!.v3);
  res.statusCode = 404;
  send({ code: "not_found", message: "not found", request_id: "fixture" });
});

type Web = { origin: string; stop: () => Promise<void> };
async function startWeb(extra: Record<string, string>): Promise<Web> {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "reader-item-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      ...extra,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web did not start: ${logs}`)), 15_000);
    const read = (chunk: Buffer) => {
      logs += chunk;
      const match = logs.match(/"msg":"web started","port":(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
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

let webs: { old: Web; new: Web };
let browser: Browser;
before(async () => {
  for (const group of ["public", "reader"])
    assert.ok(existsSync(fileURLToPath(new URL(`../build/${group}/server/index.js`, import.meta.url))), `apps/web/build/${group} is missing: build first`);
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  webs = { old: await startWeb({ READER_IMPL: "old" }), new: await startWeb({ READER_IMPL: "new" }) };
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

/** What a reader sees: the article column, the facts rail (with the outline) and the notes rail, and the phone toolbar. */
async function readPage(page: Page) {
  return page.evaluate(() => {
    const text = (el: Element | null | undefined) => (el as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? null;
    const [left, right] = [...document.querySelectorAll("aside")].filter((el) => el.className.includes("hidden") && el.className.includes(":block"));
    const sections = (rail: Element | undefined) => [...(rail?.querySelectorAll(":scope > div > section") ?? [])].map(text);
    return {
      article: text(document.querySelector("article")),
      facts: sections(left),
      notes: sections(right),
      bodyLink: (document.querySelector("article a[href^='https://news.example.org']") as HTMLAnchorElement | null)?.href ?? null,
      toolbar: text(document.querySelector("nav.fixed")),
    };
  });
}

/** The tools a reader opens: the share menu on wide screens; the phone's more-actions and outline sheets. */
async function readTools(page: Page, width: number) {
  const opened: Record<string, string | null> = {};
  const sheet = async (name: string) => {
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    opened[name] = (await dialog.innerText()).replace(/\s+/g, " ").trim();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" }).catch(() => page.locator("dialog[open]").waitFor({ state: "hidden" }));
  };
  if (width >= 1024) {
    const menu = page.locator("aside [aria-haspopup=menu]").first();
    await menu.click();
    opened.menu = (await page.locator("[role=menu]").first().innerText()).replace(/\s+/g, " ").trim();
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });
    opened.face = await page.locator("aside button[aria-pressed]").last().getAttribute("aria-label");
    return opened;
  }
  await page.locator("[data-phone-bar] button").last().click();
  await sheet("actions");
  const outline = page.locator("nav.fixed button", { hasText: /^(目录|Contents)$/ });
  if (await outline.count()) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await outline.click();
    await sheet("outline");
  }
  return opened;
}

/**
 * The search and share tags as the server sends them. (In the browser the old page adds a second set built from the
 * address it was opened at, here the test server's; with the site's own address the two are one.)
 */
async function headOf(url: string) {
  const html = await (await fetch(url)).text();
  const head = html.slice(0, html.indexOf("</head>"));
  return (
    head.match(
      /<title>.*?<\/title>|<meta (?:name|property)="(?!amp-reader)[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>|<script type="application\/ld\+json">.*?<\/script>/g,
    ) ?? []
  ).sort();
}

async function open(page: Page, url: string) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !document.querySelector("[data-body-pending]"), undefined, { timeout: 10_000 });
  // Open every list a reader can open in the column, and bring the event's follow-ups into view so they are read.
  for (const toggle of await page.locator("article button[aria-expanded=false]").all()) await toggle.click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(
    () => {
      const article = document.querySelector("article");
      return !!article && !article.querySelector(".skeleton, [role=status]") && !/加载事件进展|Load event developments/.test(article.textContent ?? "");
    },
    undefined,
    { timeout: 10_000 },
  );
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

const ADDRESSES = CASES.flatMap((id) => [`/items/${id}`, `/items/${id}/original`, `/en/items/${id}`]);

test("every article reads the same in the rewrite as on the old page, in both languages and both readings", { timeout: 180_000 }, async (t) => {
  // Wide screens show both rails; phones show the lines the rails hold on wide screens inside the column instead.
  for (const width of [1600, 390]) await compareAt(t, width);
});

async function compareAt(t: { after: (fn: () => Promise<void>) => void }, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  t.after(() => context.close());
  await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  // The post's own picture is there, so both pages show it. (A picture that fails before the old page comes alive keeps
  // its broken frame there; the rewrite shows its fallback, as the last test reads.)
  await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const address of ADDRESSES) {
    await open(page, `${webs.old.origin}${address}`);
    const old = { ...(await readPage(page)), tools: await readTools(page, width) };
    await open(page, `${webs.new.origin}${address}`);
    const rewritten = { ...(await readPage(page)), tools: await readTools(page, width) };
    // The old English page labels the source date in Chinese (its label skips the phrase book); the rewrite says Published.
    if (address.startsWith("/en/")) old.facts = old.facts.map((line) => line?.replace(/^Source (.*?) 发布时间/, "Source $1 Published") ?? null);
    assert.deepEqual(rewritten, old, `${address} at ${width}px`);
    // The tools were opened and read, not skipped: the share entries, and the outline of the long pieces.
    assert.match((width >= 1024 ? rewritten.tools.menu : rewritten.tools.actions) ?? "", /分享链接|Share link/, address);
    if (width < 1024 && /fx-(translated|pending)/.test(address)) assert.ok(rewritten.tools.outline, address);
    if (width === 390) continue;
    assert.deepEqual(await headOf(`${webs.new.origin}${address}`), await headOf(`${webs.old.origin}${address}`), `${address} head`);
  }
  assert.deepEqual(errors, []);
}

test("the server HTML has the title and guide but never the text; the browser reads the text from the site", async () => {
  for (const id of ["fx-translated", "fx-chinese"]) {
    const html = await (await fetch(`${webs.new.origin}/items/${id}`)).text();
    const site = answers.get(id)!.site as { title: string; summary: string };
    assert.ok(html.includes(site.title) && html.includes(site.summary), id);
    assert.doesNotMatch(html, /该矿去年产铜|这是一篇中文原文报道/, id);
    assert.match(html, /data-body-pending/, id);
  }
  const page = await browser.newPage();
  bodyReads.length = 0;
  listReads.length = 0;
  await open(page, `${webs.new.origin}/items/fx-translated/original`);
  assert.match(await page.locator("article").innerText(), /The mine produced 300,000 tonnes last year\./);
  assert.ok(bodyReads.includes("/api/site/items/fx-translated/original"), bodyReads.join(","));
  // The lists beside it come from the public v3 lists, never from the site's.
  assert.deepEqual(listReads.sort(), ["/api/v3/facts/fx-fact-a/reports", "/api/v3/stories/00000000-0000-4000-8000-000000000901/followups"]);
  // A post picture that is missing gives way to the way out to the original, even when it failed before hydration.
  await open(page, `${webs.new.origin}/items/fx-post`);
  assert.equal(await page.locator("article").getByText("媒体暂不可用，打开原文查看").count(), 2);
  await page.close();
});

test("a report without a guide shows the source's excerpt in its place, as the source's words, on both pages", async () => {
  const excerpt = "A large Chilean copper mine said it would expand output.";
  const v3 = answers.get(EXCERPT)!.v3 as { guide: string; source_excerpt: string | null };
  assert.equal(v3.guide, "");
  assert.equal(v3.source_excerpt, excerpt);
  assert.equal((answers.get(EXCERPT)!.site as { summary: string }).summary, excerpt);
  const html = await (await fetch(`${webs.new.origin}/items/${EXCERPT}`)).text();
  assert.match(html, new RegExp(`<meta name="description" content="${excerpt}"`), "the excerpt describes the page, as on the old one");
  const page = await browser.newPage();
  for (const [web, label] of [
    [webs.old, "AI 导读"],
    [webs.new, "原文摘录"],
  ] as const) {
    await open(page, `${web.origin}/items/${EXCERPT}`);
    const article = await page.locator("article").innerText();
    assert.match(article, new RegExp(`${label}\\s+${excerpt}`), web.origin);
  }
  await open(page, `${webs.new.origin}/en/items/${EXCERPT}`);
  assert.match(await page.locator("article").innerText(), new RegExp(`Passages from the original\\s+${excerpt}`));
  assert.doesNotMatch(await page.locator("article").innerText(), /AI summary/);
  await page.close();
});

test("an unknown article answers 404 with the shell", async () => {
  const response = await fetch(`${webs.new.origin}/items/no-such-item`);
  assert.equal(response.status, 404);
});
