// The article page (TASK-0901) in a browser: the production build reads recorded answers (fixtures/reader-item, made by
// tests/reader-item-fixtures.test.ts from the real reads) and one Chromium page opens each article, in both languages
// and both readings, on a wide screen and a phone. The page tells all the answer holds: title, guide, reason, source and
// facts, the other reports, the event's follow-ups, the tools and the outline; the text arrives in the browser only
// (TASK-0673). Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { V3ItemDetail } from "@amp/contracts/http/v3";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { headOf } from "./head.ts";
import { startWeb, type Web } from "./web-server.ts";

const CASES = ["fx-translated", "fx-pending", "fx-chinese", "fx-summary-only", "fx-no-body", "fx-post"] as const;
/** A report without a guide (TASK-0911), read in a test of its own. */
const EXCERPT = "fx-excerpt";
type Answers = { site: Record<string, unknown>; siteOriginal: Record<string, unknown>; v3: unknown };
const answers = new Map<string, Answers>(
  [...CASES, EXCERPT].map((id) => [id, JSON.parse(readFileSync(new URL(`./fixtures/reader-item/${id}.json`, import.meta.url), "utf8")) as Answers]),
);
/** The lists beside the page (TASK-0902), by address. */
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

let web: Web;
let browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  web = await startWeb(`http://127.0.0.1:${(api.address() as AddressInfo).port}`, { release: "reader-item-test" });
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

/** What a reader sees: the article column, the facts rail (with the outline) and the notes rail, and the phone toolbar. */
async function readPage(page: Page) {
  return page.evaluate(() => {
    const text = (el: Element | null | undefined) => (el as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? null;
    const [left, right] = [...document.querySelectorAll("aside")].filter((el) => el.className.includes("hidden") && el.className.includes(":block"));
    const sections = (rail: Element | undefined) => [...(rail?.querySelectorAll("section") ?? [])].map(text);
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
  // Without an outline its place in the bar is kept, empty.
  if ((await outline.count()) && (await outline.isEnabled())) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await outline.click();
    await sheet("outline");
  }
  return opened;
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

const GUIDE = "智利一座大型铜矿宣布扩产计划，预计明年投产。";
const TRANSLATED = ["背景 该矿去年产铜 30 万吨。", "计划 扩产新增一座选矿厂。", "展望 2027 年产量将上升。"];
const ORIGINAL = [
  "Background The mine produced 300,000 tonnes last year.",
  "Plan The expansion adds a new concentrator.",
  "Outlook Output should rise in 2027.",
];
type Told = { path: string; column: string[]; outline?: string; author?: string; collected: string; score?: string; reason?: string; tags?: string[] };
/** What each address tells, in reading order: the column's own words, then what stands in the rails (inside the column on a phone). */
const PAGES: Told[] = [
  {
    path: "/items/fx-translated",
    column: [
      "人工修订 12-01",
      "智利铜矿扩产 fx-translated Original title fx-translated",
      `AI 导读 ${GUIDE}`,
      "另有 1 家信源报道 智利铜矿扩产 fx-other Mining Daily 查看完整事件",
      "正文 · AI 翻译 中文译文 原文 AI 辅助整理，经人工修订",
      ...TRANSLATED,
      "来源：矿业周刊（news.example.org） · 作者：Jane Roe · 12月1日 11:30 本站公开",
      "导读和译文由 AI 辅助生成，并经人工修订，仅供参考，以原文为准；版权归原作者或来源所有。 打开原文 内容有误？告诉我们",
      "相关报道 代表稿 正在阅读 智利铜矿扩产 fx-translated",
      "最新进展 智利铜矿扩产 fx-pending 矿业周刊 · 12月2日 16:00 收录",
      "文中公司资料 智利国家铜业（Codelco） 智利国有铜矿企业。 资料出处： 公司官网",
      "事件后续 查看完整事件 智利铜矿扩产 fx-pending 矿业周刊",
    ],
    outline: "背景 计划 展望",
    author: "Jane Roe",
    collected: "2026-12-01 10:30",
    score: "88.4",
    reason: "全球前十铜矿扩产，影响明年供应。",
    tags: ["#生产运营", "#铜"],
  },
  {
    path: "/items/fx-translated/original",
    column: [`AI 导读 ${GUIDE}`, "正文 · 原文 中文译文 原文", ...ORIGINAL, "来源：矿业周刊（news.example.org） · 作者：Jane Roe"],
    outline: "Background Plan Outlook",
    collected: "2026-12-01 10:30",
    score: "88.4",
  },
  {
    path: "/en/items/fx-translated",
    column: [
      "Chile copper mine expands Original title fx-translated",
      "AI summary A large Chilean copper mine plans to expand output next year.",
      "1 more source 智利铜矿扩产 fx-other Mining Daily See the full event",
      "Text · AI translation Chinese Original",
      ...TRANSLATED,
      "Source: 矿业周刊 (news.example.org) · Author: Jane Roe · Public here since Dec 1, 11:30",
      "Open the original Something wrong? Tell us",
      "Related coverage Representative report Reading now",
      "Companies in this article",
      "Event follow-ups See the full event",
    ],
    outline: "背景 计划 展望",
    author: "Jane Roe",
    collected: "2026-12-01 10:30",
    score: "88.4",
    reason: "全球前十铜矿扩产，影响明年供应。",
    tags: ["#生产运营", "#铜"],
  },
  {
    path: "/items/fx-pending",
    column: [
      "智利铜矿扩产 fx-pending Original title fx-pending",
      `AI 导读 ${GUIDE}`,
      "正文 · 原文 中文译文生成中，先为你显示原文。",
      ...ORIGINAL,
      "最新进展 正在阅读",
    ],
    outline: "Background Plan Outlook",
    collected: "2026-12-02 16:00",
    score: "64.2",
    tags: ["#铜"],
  },
  {
    path: "/en/items/fx-pending",
    column: ["The Chinese translation is being made; the original is shown for now.", ...ORIGINAL],
    outline: "Background Plan Outlook",
    collected: "2026-12-02 16:00",
  },
  {
    path: "/items/fx-chinese",
    column: [
      `智利铜矿扩产 fx-chinese AI 导读 ${GUIDE} 正文 · 原文 这是一篇中文原文报道。`,
      "作者：记者乙 · 12月3日 10:00 本站公开 导读由 AI 辅助生成，以原文为准；版权归原作者或来源所有。 打开原文",
    ],
    author: "记者乙",
    collected: "2026-12-03 09:00",
    score: "71.0",
  },
  {
    path: "/items/fx-summary-only",
    column: [`摘要 ${GUIDE} 本站仅提供中文导读 按来源许可，本站提供中文导读和原文链接。 打开原文`],
    collected: "2026-12-04 09:00",
  },
  { path: "/en/items/fx-summary-only", column: ["This site provides a Chinese summary only", "Open the original"], collected: "2026-12-04 09:00" },
  { path: "/items/fx-no-body", column: [`AI 导读 ${GUIDE} 本站暂无正文 可以先读导读，或到来源网站继续阅读。 打开原文`], collected: "2026-12-05 09:00" },
  { path: "/en/items/fx-no-body", column: ["No text on this site yet", "Open the original"], collected: "2026-12-05 09:00" },
  {
    path: "/items/fx-post",
    column: [
      `智利铜矿扩产 fx-post Codelco @codelco AI 导读 ${GUIDE} 正文 · 原文 中文译文 原文 帖子正文。`,
      "引用 · AI 翻译 Ministerio de Minería @mineriacl 产量将上升。 打开被引用的原帖",
    ],
    collected: "2026-12-06 09:00",
  },
  {
    path: "/en/items/fx-post",
    column: ["Quote · AI translation Ministerio de Minería @mineriacl 产量将上升。 Open the quoted post"],
    collected: "2026-12-06 09:00",
  },
];

/** `2026-12-01 10:30` as the head of an article says it. */
function momentIn(collected: string, english: boolean) {
  const [, month, day, time] = collected.match(/-(\d\d)-(\d\d) (.*)$/)!;
  return english ? `Collected Dec ${Number(day)}, ${time}` : `${Number(month)}月${Number(day)}日 ${time} 收录`;
}

/** Every part is in `text`, one after the other. The year stands with a day only once it is over. */
function tells(told: string | null, parts: string[], at: string) {
  const text = (told ?? "").replace(/2026年(?=\d+月)/g, "").replace(/(Dec \d+), 2026/g, "$1");
  let from = 0;
  for (const part of parts) {
    const found = text.indexOf(part, from);
    assert.notEqual(found, -1, `${at} says, in this order: ${part}\n${text}`);
    from = found + part.length;
  }
}

test("every article tells all the answer holds, in both languages and both readings, wide and on a phone", { timeout: 180_000 }, async (t) => {
  const errors: string[] = [];
  await Promise.all(
    [1600, 390].map(async (width) => {
      const context = await browser.newContext({ viewport: { width, height: 1000 } });
      t.after(() => context.close());
      await isolateBrowser(context, [web.origin]);
      await context.route("**/media/**", (route) => route.fulfill({ contentType: "image/png", body: PIXEL }));
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      for (const told of PAGES) {
        const at = `${told.path} at ${width}px`;
        const english = told.path.startsWith("/en/");
        await open(page, `${web.origin}${told.path}`);
        const shown = await readPage(page);
        const tools = await readTools(page, width);
        tells(shown.article, told.column, at);
        const marks = [told.author, width > 1000 ? told.collected : momentIn(told.collected, english)].filter((part) => part !== undefined);
        const notes = [told.score && `${english ? "AI score" : "AI 评分"} ${told.score}`, told.reason].filter((part) => !!part) as string[];
        if (width > 1000) {
          tells(shown.facts[0] ?? null, ["矿业周刊", ...marks], at);
          assert.equal(shown.facts[1], told.outline ? `${english ? "Contents" : "本文目录"} ${told.outline}` : undefined, at);
          tells(shown.notes.join(" "), [...notes, ...(told.tags ?? [])], at);
          assert.equal(tools.menu, english ? "Copy link Share image" : "复制链接 分享图片", at);
        } else {
          // A phone has no rails: their lines stand inside the column, and the tools at the bottom.
          tells(shown.article, ["矿业周刊", ...marks], at);
          for (const part of [...notes, ...(told.tags ?? [])]) tells(shown.article, [part], at);
          tells(shown.toolbar, english ? ["Save", "Share", "Original"] : ["收藏", "分享", "打开原文"], at);
          tells(tools.actions ?? null, english ? ["Copy link", "Share image"] : ["复制链接", "分享图片"], at);
          if (told.outline) tells(tools.outline ?? null, [told.outline], at);
        }
        assert.equal(shown.bodyLink, `https://news.example.org/${told.path.match(/fx-[a-z-]+/)![0]}`, at);
      }
    }),
  );
  assert.deepEqual(errors, []);
});

test("the head says who and when, and one block at the end whose it is, what was made with help and where to turn", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const said = async (address: string) => {
    await open(page, `${web.origin}${address}`);
    assert.doesNotMatch(await page.locator("article").innerText(), /未确认|未记录|[Nn]ot (confirmed|recorded)/, address);
    const notice = page.locator("[data-body-notice]");
    assert.equal(await notice.count(), 1, address);
    // A day long past is said with its year.
    const lines = (text: string) =>
      text
        .replaceAll(/2026年|(?<=Dec \d+), 2026/g, "")
        .split("\n")
        .filter(Boolean);
    return {
      head: lines(await page.locator("article h1").evaluate((h1) => (h1.previousElementSibling as HTMLElement).innerText)).slice(0, 3),
      notice: lines(await notice.innerText()),
      original: await notice.getByRole("link").first().getAttribute("href"),
    };
  };
  assert.deepEqual(await said("/items/fx-translated"), {
    head: ["矿业周刊", "Jane Roe", "12月1日 10:30 收录"],
    notice: [
      "来源：矿业周刊（news.example.org） · 作者：Jane Roe · 12月1日 11:30 本站公开",
      "导读和译文由 AI 辅助生成，并经人工修订，仅供参考，以原文为准；版权归原作者或来源所有。",
      "打开原文",
      "内容有误？告诉我们",
    ],
    original: "https://news.example.org/fx-translated",
  });
  assert.deepEqual((await said("/en/items/fx-chinese")).notice.slice(0, 2), [
    "Source: 矿业周刊 (news.example.org) · Author: 记者乙 · Public here since Dec 3, 10:00",
    "The summary is written with AI help; the original prevails. Copyright belongs to the original author or source.",
  ]);
  await page.close();
});

test("an article names itself to search engines; its original is the same page to them", async () => {
  const links = { "zh-CN": "/items/fx-translated", en: "/en/items/fx-translated", "x-default": "/items/fx-translated" };
  const crumbs = (list: string, address: string, title: string) => [
    { name: "AI矿策", item: "https://example.com/" },
    { name: list, item: address },
    { name: title, item: `https://example.com/items/${title.includes("pending") ? "fx-pending" : "fx-translated"}` },
  ];
  const read = async (address: string) => {
    const { data, title, description, canonical, alternates } = await headOf(web, address);
    const list = data[0] as { "@type": string; itemListElement: { position: number; name: string; item: string }[] };
    assert.equal(data.length, 1);
    assert.equal(list["@type"], "BreadcrumbList");
    return { title, description, canonical, alternates, crumbs: list.itemListElement.map(({ name, item }) => ({ name, item })) };
  };
  const title = "智利铜矿扩产 fx-translated";
  const chinese = { title: `${title} · AI-MINE`, description: GUIDE, canonical: "/items/fx-translated", alternates: links };
  const own = { ...chinese, crumbs: crumbs("精选", "https://example.com/", title) };
  assert.deepEqual(await read("/items/fx-translated"), own);
  assert.deepEqual(await read("/items/fx-translated/original"), own);
  const english = "Chile copper mine expands";
  assert.deepEqual(await read("/en/items/fx-translated"), {
    title: `${english} · AI-MINE`,
    description: "A large Chilean copper mine plans to expand output next year.",
    canonical: "/en/items/fx-translated",
    alternates: links,
    crumbs: crumbs("精选", "https://example.com/", english),
  });
  // One that is not a pick belongs to the full list.
  assert.deepEqual((await read("/items/fx-pending")).crumbs, crumbs("全部动态", "https://example.com/all", "智利铜矿扩产 fx-pending"));
});

test("the server HTML has the title and guide but never the text; the browser reads the text from the site", async () => {
  for (const id of ["fx-translated", "fx-chinese"]) {
    const html = await (await fetch(`${web.origin}/items/${id}`)).text();
    const site = answers.get(id)!.site as { title: string; summary: string };
    assert.ok(html.includes(site.title) && html.includes(site.summary), id);
    assert.doesNotMatch(html, /该矿去年产铜|这是一篇中文原文报道/, id);
    assert.match(html, /data-body-pending/, id);
  }
  const page = await browser.newPage();
  bodyReads.length = 0;
  listReads.length = 0;
  await open(page, `${web.origin}/items/fx-translated/original`);
  assert.match(await page.locator("article").innerText(), /The mine produced 300,000 tonnes last year\./);
  assert.ok(bodyReads.includes("/api/site/items/fx-translated/original"), bodyReads.join(","));
  // The lists beside it come from the public v3 lists, never from the site's.
  assert.deepEqual(listReads.sort(), ["/api/v3/facts/fx-fact-a/reports", "/api/v3/stories/00000000-0000-4000-8000-000000000901/followups"]);
  // A post picture that is missing gives way to the way out to the original, even when it failed before hydration.
  await open(page, `${web.origin}/items/fx-post`);
  assert.equal(await page.locator("article").getByText("媒体暂不可用，打开原文查看").count(), 2);
  await page.close();
});

test("a report without a guide shows the source's excerpt in its place, as the source's words", async () => {
  const excerpt = "A large Chilean copper mine said it would expand output.";
  const v3 = answers.get(EXCERPT)!.v3 as { guide: string; source_excerpt: string | null };
  assert.equal(v3.guide, "");
  assert.equal(v3.source_excerpt, excerpt);
  assert.equal((await headOf(web, `/items/${EXCERPT}`)).description, excerpt, "the excerpt describes the page");
  const page = await browser.newPage();
  await open(page, `${web.origin}/items/${EXCERPT}`);
  assert.match(await page.locator("article").innerText(), new RegExp(`原文摘录\\s+${excerpt}`));
  await open(page, `${web.origin}/en/items/${EXCERPT}`);
  assert.match(await page.locator("article").innerText(), new RegExp(`Passages from the original\\s+${excerpt}`));
  assert.doesNotMatch(await page.locator("article").innerText(), /AI summary/);
  await page.close();
});

test("each report of a group lists the others, also when the next one is opened from that list", async (t) => {
  // The other report of the group, as an article of its own.
  const other = JSON.parse(JSON.stringify(answers.get("fx-translated")).replaceAll("fx-translated", "fx-other")) as Answers;
  answers.set("fx-other", other);
  const page = await browser.newPage();
  t.after(async () => {
    answers.delete("fx-other");
    await page.close();
  });
  await open(page, `${web.origin}/items/fx-translated`);
  const list = page.locator("article div:has(> button[aria-expanded]) li");
  await expect(list).toHaveText([/fx-other/]);
  await list.getByRole("link").first().click();
  await page.waitForURL(/fx-other$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/fx-other/);
  await expect(list).toHaveText([/fx-translated/]);
});

test("an unknown article answers 404 with the shell", async () => {
  const response = await fetch(`${web.origin}/items/no-such-item`);
  assert.equal(response.status, 404);
});
