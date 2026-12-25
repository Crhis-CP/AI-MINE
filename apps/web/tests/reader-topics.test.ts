// The rewritten /topics directory (TASK-0945) on the production builds, with a synthetic read-only API: countries as
// ranked bars in two columns, metals as tinted element tiles, companies as a name list with their marks, the find box
// over all of them (its text in the address, input methods waited for, Enter on the one match), the old page's `?g=`
// addresses, the jump links, what is said when the read fails or nothing is listed, and a verified project group
// when there is one. Every topic the old page lists is on the new one with the same count and the same way on.
// Chinese and /en, 1440 and 390 wide.
// Run after `npm run build --workspace @amp/web`. Delete the comparison with the old page when the old reader goes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { fill, wordsFor } from "../reader/i18n/locale.ts";
import { ANCHORS, barWidth, count, type Group, type TopicSummary } from "../reader/topics/directory.ts";
import { topicsWords } from "../reader/topics/words.ts";
import { webEnvironment } from "../runtime-env.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";

// ── What the synthetic API publishes ─────────────────────────────────────────────────────────────────────────────
const row = (slug: string, name: string, group: Group, recent: number, extra: Partial<TopicSummary> = {}): TopicSummary =>
  publicSchemas.TopicSummary.parse({
    slug,
    name,
    group,
    definition: `${name}的合成定义`,
    total: recent + 10,
    recent,
    indexable: true,
    latestAt: null,
    basis: "all",
    ...extra,
  });
const mark = (monogram: string, src: string | null = null) => ({ brand: { src, monogram, raster: false } });
// Topic names are the taxonomy's; every count is made up.
const DIRECTORY = [
  row("china", "中国", "genre", 300),
  row("chile", "智利", "genre", 400),
  row("dr-congo", "刚果（金）", "genre", 40),
  row("argentina", "阿根廷", "genre", 120),
  row("synthetic-land", "合成国", "genre", 0),
  row("never-filed", "从未收录", "genre", 0, { total: 0 }),
  row("lithium", "锂", "field", 700),
  row("copper", "铜", "field", 2035),
  row("synthetic-metal", "合成金属", "field", 10),
  row("zijin", "紫金矿业", "company", 49, mark("紫")),
  row("bhp", "必和必拓", "company", 204, mark("必")),
  row("synthetic-miner", "合成矿企", "company", 7, mark("合", "/assets/synthetic-mark.svg")),
  row("southern-copper", "南方铜业", "company", 36),
];
const PROJECT = row("synthetic-project", "合成项目", "project", 3);
const CROWD = [
  row("synthetic-giant", "一个名字特别特别长的合成国家与地区", "genre", 1_234_567),
  row("synthetic-works", "合成矿业股份有限公司第十二分公司驻外办事处", "company", 98_765),
  row("synthetic-alloy", "合成稀有金属混合精矿", "field", 45_678),
];
/** What the page lists, by group, in its order. */
const LISTED: Record<Group, string[]> = {
  genre: ["chile", "china", "argentina", "dr-congo", "synthetic-land"],
  field: ["copper", "lithium", "synthetic-metal"],
  company: ["bhp", "zijin", "southern-copper", "synthetic-miner"],
  project: [],
};
const EN: Record<string, string> = {
  chile: "Chile",
  china: "China",
  argentina: "Argentina",
  "dr-congo": "DR Congo",
  copper: "Copper",
  lithium: "Lithium",
  bhp: "BHP",
  zijin: "Zijin Mining",
  "southern-copper": "Southern Copper",
};
const bySlug = new Map([...DIRECTORY, PROJECT, ...CROWD].map((each) => [each.slug, each]));
const labelOf = (slug: string, locale: "zh" | "en") => (locale === "en" ? EN[slug] : undefined) ?? bySlug.get(slug)!.name;

const state = { mode: "ok" as "ok" | "failed" | "empty", projects: false, crowd: false, basis: "all" as "all" | "selected", asked: 0 };
const reset = () => Object.assign(state, { mode: "ok", projects: false, crowd: false, basis: "all", asked: 0 });
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown) => res.end(JSON.stringify(value));
  const fail = (status: number) => {
    res.statusCode = status;
    send({ code: status === 404 ? "not_found" : "unavailable", message: "fixture", request_id: "fixture" });
  };
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "topics", withdrawalVersion: "topics" });
  if (url.pathname === "/api/site/jurisdictions") return send([]);
  if (url.pathname === "/api/site/topics") {
    state.asked += 1;
    if (state.mode === "failed") return fail(503);
    const topics = state.mode === "empty" ? [] : [...DIRECTORY, ...(state.projects ? [PROJECT] : []), ...(state.crowd ? CROWD : [])];
    return send({ topics: topics.map((each) => ({ ...each, basis: state.basis })) });
  }
  fail(404);
});

type Web = { origin: string; stop: () => Promise<void> };
async function startWeb(impl: "old" | "new"): Promise<Web> {
  const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.ts", import.meta.url))], {
    env: webEnvironment({
      PATH: process.env.PATH,
      NODE_ENV: "production",
      AMP_RELEASE: "reader-topics-test",
      WEB_PORT: "0",
      WEB_HOST: "127.0.0.1",
      SITE_URL: "https://example.com",
      PRIVATE_HOST: "private.localhost",
      API_BASE_URL: base,
      PRIVATE_API_BASE_URL: base,
      READER_IMPL: impl,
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
  webs = { old: await startWeb("old"), new: await startWeb("new") };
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

async function open(width: number, locale: "zh" | "en", height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, locale: locale === "zh" ? "zh-CN" : "en-US", reducedMotion: "reduce" });
  const blocked = await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  const page = await context.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  return { context, page, errors, blocked, requests };
}
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const pathOf = (locale: "zh" | "en", path = "/topics") => (locale === "zh" ? path : `/en${path}`);
/** The sections shown and the topics in each, in the page's order. */
const shown = (page: Page) =>
  page
    .locator("[data-topics-group]")
    .evaluateAll((sections) =>
      sections.map((section) => [
        section.getAttribute("data-topics-group"),
        [...section.querySelectorAll("a[data-topic]")].map((link) => link.getAttribute("data-topic")),
      ]),
    );
const everything = (groups: Group[] = ["genre", "field", "company"]) =>
  groups.map((group) => [group, group === "project" ? ["synthetic-project"] : LISTED[group]]);
const box = (page: Page) => page.locator("[data-topics-find]");
const place = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

for (const width of [1440, 390])
  for (const locale of ["zh", "en"] as const)
    test(`countries are ranked bars, metals tiles, companies a name list (${locale}, ${width}px)`, { timeout: 90_000 }, async () => {
      reset();
      const words = topicsWords(locale);
      const { context, page, errors, blocked } = await open(width, locale);
      try {
        const response = await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "networkidle" });
        assert.equal(response?.status(), 200);
        assert.equal(flat(await page.locator("[data-page-title]").innerText()), words.title);
        // Three groups, busiest first in each; a topic nothing was ever filed under is not listed.
        assert.deepEqual(await shown(page), everything());
        assert.deepEqual(await page.locator("[data-topics-group] h2").allInnerTexts(), [words.groups.genre, words.groups.field, words.groups.company]);
        assert.equal(await page.locator('[data-topic="never-filed"]').count(), 0);

        // Every topic: its name in the page's language, its count, where it leads, and one sentence for a screen reader.
        for (const slug of Object.values(LISTED).flat()) {
          const link = page.locator(`a[data-topic="${slug}"]`);
          const topic = bySlug.get(slug)!;
          const text = flat(await link.innerText());
          assert.ok(text.includes(labelOf(slug, locale)) && text.endsWith(count(topic.recent)), `${slug}: ${text}`);
          assert.equal(await link.getAttribute("href"), pathOf(locale, `/topics/${slug}`));
          assert.equal(await link.getAttribute("aria-label"), fill(words.open.all, { name: labelOf(slug, locale), count: count(topic.recent) }));
          assert.equal(await link.getAttribute("title"), locale === "zh" ? topic.definition : null);
          // No name is cut short with these names at this width.
          assert.ok(await link.locator(".truncate").evaluate((name) => name.scrollWidth <= name.clientWidth), `${slug} is cut`);
        }

        // Countries: a place, and a bar in proportion to the busiest; none for a country with nothing lately.
        const ranks = await page
          .locator('[data-topics-group="genre"] a[data-topic]')
          .evaluateAll((links) => links.map((link) => [link.getAttribute("data-rank"), (link.querySelector("[data-bar]") as HTMLElement).style.width]));
        assert.deepEqual(
          ranks,
          LISTED.genre.map((slug, at) => [String(at + 1), `${barWidth(bySlug.get(slug)!.recent, 400)}%`]),
        );
        assert.deepEqual(
          ranks.map(([, bar]) => bar),
          ["100%", "75%", "30%", "10%", "0%"],
        );
        const [first, third, fourth] = await Promise.all(["chile", "argentina", "dr-congo"].map((slug) => place(page, `a[data-topic="${slug}"]`)));
        if (width >= 1024) {
          // Two columns read downwards: the fourth starts the second column, level with the first.
          assert.ok(Math.abs(fourth!.y - first!.y) < 1 && fourth!.x > first!.x + first!.width);
        } else assert.ok(fourth!.y >= third!.y + third!.height - 1 && Math.abs(fourth!.x - first!.x) < 1);
        // The bars start on one line and the counts end on one.
        const bars = await page
          .locator('[data-topics-group="genre"] [data-bar]')
          .evaluateAll((all) => all.map((bar) => bar.parentElement!.getBoundingClientRect().left));
        if (width < 1024) assert.equal(new Set(bars.map(Math.round)).size, 1, bars.join(" "));

        // Metals: the symbol where there is one, else the name's first character; the busier the stronger the tint.
        const tiles = await page.locator('[data-topics-group="field"] a[data-topic]').evaluateAll((links) =>
          links.map((link) => ({
            symbol: link.firstElementChild!.textContent,
            tint: getComputedStyle(link).backgroundImage,
            top: Math.round(link.getBoundingClientRect().top),
          })),
        );
        assert.deepEqual(
          tiles.map((tile) => tile.symbol),
          ["Cu", "Li", "合"],
        );
        assert.equal(new Set(tiles.map((tile) => tile.tint)).size, 3);
        assert.equal(new Set(tiles.map((tile) => tile.top)).size, 1, "three tiles fit one row");

        // Companies: the mark is the company's own artwork where it has one, else a letter of the name shown.
        const marks = await page
          .locator('[data-topics-group="company"] a[data-topic]')
          .evaluateAll((links) =>
            links.map((link) => link.firstElementChild!.querySelector("img")?.getAttribute("src") ?? link.firstElementChild!.textContent),
          );
        assert.deepEqual(marks, locale === "zh" ? ["必", "紫", "南", "/assets/synthetic-mark.svg"] : ["B", "Z", "S", "/assets/synthetic-mark.svg"]);

        // What the numbers count is said once; the jump links carry each group's size.
        assert.deepEqual(await page.locator("[data-topics-basis]").allInnerTexts(), [words.basis.all]);
        assert.equal(await page.locator('[data-topics-group="genre"] [data-topics-basis]').count(), 1);
        assert.deepEqual(
          await page
            .locator("[data-topics-jump] a")
            .evaluateAll((links) => links.map((link) => [link.getAttribute("href"), (link as HTMLElement).innerText.replace(/\s+/g, " ").trim()])),
          (["genre", "field", "company"] as const).map((group) => [`#${ANCHORS[group]}`, `${words.groups[group]} ${LISTED[group].length}`]),
        );
        assert.equal(await box(page).getAttribute("placeholder"), words.find);
        assert.equal(await box(page).getAttribute("aria-label"), words.find);

        // Nothing scrolls sideways and everything pressable is a finger high.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const low = await page
          .locator("[data-topics] a, [data-topics] button, [data-topics] input")
          .evaluateAll((all) => all.filter((each) => each.getBoundingClientRect().height < 44).map((each) => each.outerHTML.slice(0, 80)));
        assert.deepEqual(low, []);
        if (locale === "en")
          assert.doesNotMatch(
            await page
              .locator("[data-topics] h1, [data-topics] h2, [data-topics-jump], [data-topics-basis]")
              .allInnerTexts()
              .then((all) => all.join(" ")),
            /[一-鿿]/,
          );
        assert.deepEqual(errors, []);
        assert.deepEqual(blocked, []);
      } finally {
        await context.close();
      }
    });

test("the find box filters what is here, keeps its text in the address, waits for an input method, and Enter opens the one match", {
  timeout: 90_000,
}, async () => {
  reset();
  const words = topicsWords("zh");
  const { context, page, errors, requests } = await open(1440, "zh");
  try {
    await page.goto(`${webs.new.origin}/topics`, { waitUntil: "networkidle" });
    const asked = state.asked;
    requests.length = 0;
    const query = () => new URL(page.url()).searchParams.get("q");

    await box(page).fill("铜");
    await expect
      .poll(() => shown(page))
      .toEqual([
        ["field", ["copper"]],
        ["company", ["southern-copper"]],
      ]);
    assert.equal(query(), "铜");
    assert.equal(flat(await page.locator("[data-topics-found]").innerText()), fill(words.found, { count: 2 }));
    assert.equal(await page.locator("[data-topics-found]").getAttribute("data-topics-found"), "2");
    // While finding, the jump links stay where they are and count what was found; a group without any cannot be gone to.
    assert.deepEqual(
      await page
        .locator("[data-topics-jump] a")
        .evaluateAll((links) => links.map((link) => [(link as HTMLElement).innerText.replace(/\s+/g, " ").trim(), link.getAttribute("aria-disabled")])),
      [
        [`${words.groups.genre} 0`, "true"],
        [`${words.groups.field} 1`, null],
        [`${words.groups.company} 1`, null],
      ],
    );
    // The count's meaning moves to the first group shown.
    assert.equal(await page.locator('[data-topics-group="field"] [data-topics-basis]').count(), 1);

    // A found country keeps its place in the whole ranking and its bar.
    await box(page).fill("阿根廷");
    await expect.poll(() => shown(page)).toEqual([["genre", ["argentina"]]]);
    assert.deepEqual(
      await page
        .locator('a[data-topic="argentina"]')
        .evaluate((link) => [link.getAttribute("data-rank"), (link.querySelector("[data-bar]") as HTMLElement).style.width]),
      ["3", "30%"],
    );
    // A symbol, an address, and upper case find their topic.
    for (const [text, slugs] of [
      ["cu", [["field", ["copper"]]]],
      ["ZIJIN", [["company", ["zijin"]]]],
      [
        "合成",
        [
          ["genre", ["synthetic-land"]],
          ["field", ["synthetic-metal"]],
          ["company", ["synthetic-miner"]],
        ],
      ],
    ] as const) {
      await box(page).fill(text);
      await expect.poll(() => shown(page), text).toEqual(slugs);
    }

    // The cross empties the box, brings everything back and leaves the caret in the box.
    await page.getByRole("button", { name: words.clear }).click();
    await expect.poll(() => shown(page)).toEqual(everything());
    assert.equal(query(), null);
    assert.equal(await box(page).inputValue(), "");
    assert.ok(await box(page).evaluate((input) => document.activeElement === input));
    assert.equal(await page.getByRole("button", { name: words.clear }).count(), 0);
    assert.equal(flat(await page.locator("[data-topics-found]").innerText()), "");

    // On a slow device the box keeps every letter, however far the address is behind.
    const device = await context.newCDPSession(page);
    await device.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    for (let round = 0; round < 3; round++) {
      await box(page).pressSequentially("southern copper");
      await expect.poll(query).toBe("southern copper");
      assert.equal(await box(page).inputValue(), "southern copper");
      await box(page).fill("");
      await expect.poll(query).toBe(null);
    }
    await device.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    // Nothing by that name: said, with the way back to everything.
    await box(page).fill("  不存在的  ");
    await expect.poll(() => page.locator("[data-topics-none]").count()).toBe(1);
    assert.equal(flat(await page.locator("[data-topics-none] p").innerText()), fill(words.none, { text: "不存在的" }));
    assert.deepEqual(await shown(page), []);
    await page.getByRole("button", { name: words.showAll }).click();
    await expect.poll(() => shown(page)).toEqual(everything());
    assert.equal(query(), null);

    // An input method on its way to 铜 types "tong" first: the list waits for the finished text.
    await box(page).dispatchEvent("compositionstart");
    await box(page).fill("tong");
    await page.waitForTimeout(150);
    assert.deepEqual(await shown(page), everything());
    assert.equal(query(), null);
    await box(page).fill("铜");
    await box(page).dispatchEvent("compositionend");
    await expect
      .poll(() => shown(page))
      .toEqual([
        ["field", ["copper"]],
        ["company", ["southern-copper"]],
      ]);
    assert.equal(query(), "铜");

    // Enter with several left stays; none of this asked the server for anything.
    await box(page).press("Enter");
    await page.waitForTimeout(150);
    assert.equal(new URL(page.url()).pathname, "/topics");
    assert.equal(state.asked, asked);
    assert.deepEqual(
      requests.filter((path) => path.endsWith(".data") || (path.startsWith("/api/") && path !== "/api/site/content-version")),
      [],
    );

    // Enter with one left opens it; coming back, the text and the found list are as they were.
    await box(page).fill("锂");
    await expect.poll(() => shown(page)).toEqual([["field", ["lithium"]]]);
    await box(page).press("Enter");
    await page.waitForURL(/\/topics\/lithium$/);
    await page.goBack();
    await page.waitForURL(/\/topics\?q=/);
    await expect.poll(() => shown(page)).toEqual([["field", ["lithium"]]]);
    assert.equal(await box(page).inputValue(), "锂");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }

  // Without scripts the box is a form to this page, and the page as sent is already the found list.
  for (const locale of ["zh", "en"] as const) {
    const html = await (await fetch(`${webs.new.origin}${pathOf(locale)}?q=${encodeURIComponent("锂")}`)).text();
    assert.ok(html.includes('data-topic="lithium"') && !html.includes('data-topic="copper"') && !html.includes('data-topic="chile"'));
    // (Tested without assert.match, which would print the whole document on a failure.)
    const form = /<form[^>]*>/.exec(html.slice(html.indexOf('data-topics=""')))?.[0] ?? "";
    assert.ok(form.includes(`action="${pathOf(locale)}"`) && form.includes('method="get"'), form);
    const input = /<input[^>]*data-topics-find[^>]*>/.exec(html)?.[0] ?? "";
    assert.ok(input.includes('type="search"') && input.includes('name="q"') && input.includes('value="锂"'), input);
  }
});

test("the old page's group addresses and the jump links go to their section", { timeout: 60_000 }, async () => {
  reset();
  // A short window, so there is somewhere to go.
  const { context, page, errors } = await open(390, "zh", 480);
  try {
    const top = (group: Group) => page.locator(`#${ANCHORS[group]}`).evaluate((section) => Math.round(section.getBoundingClientRect().top));
    await page.goto(`${webs.new.origin}/topics?g=company`, { waitUntil: "networkidle" });
    await expect.poll(() => top("company")).toBeLessThan(200);
    assert.ok((await page.evaluate(() => window.scrollY)) > 100);
    assert.deepEqual(await shown(page), everything(), "a group address still shows everything");
    // An address that names no group is the page from its top.
    await page.goto(`${webs.new.origin}/topics?g=nothing`, { waitUntil: "networkidle" });
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    const steps = await page.evaluate(() => history.length);
    await page.locator('[data-topics-jump] a[href="#metals"]').click();
    await expect.poll(() => top("field")).toBeLessThan(40);
    assert.equal(new URL(page.url()).hash, "#metals");
    // Moving through the page is no step for Back.
    assert.equal(await page.evaluate(() => history.length), steps);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("a failed read, an empty directory, a project group, picks as the basis and very long names each have their page", { timeout: 90_000 }, async () => {
  reset();
  for (const locale of ["zh", "en"] as const) {
    const words = topicsWords(locale);
    const { context, page, errors } = await open(390, locale);
    try {
      // The read fails: said, with a way to try again; it is also tried again now and then by itself.
      reset();
      state.mode = "failed";
      const response = await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "load" });
      assert.equal(response?.status(), 200);
      assert.equal(flat(await page.locator("[data-topics-unavailable] p").innerText()), words.unavailable);
      assert.equal(await box(page).count(), 0);
      assert.deepEqual(await shown(page), []);
      const asked = state.asked;
      await page.waitForTimeout(300);
      assert.equal(state.asked, asked, "a failed read is not asked again at once");
      state.mode = "ok";
      const retry = page.getByRole("button", { name: wordsFor(locale).retry });
      if (locale === "zh") await retry.click();
      else assert.equal(await retry.count(), 1);
      await expect.poll(() => shown(page), { timeout: 8000 }).toEqual(everything());
      assert.equal(await page.locator("[data-topics-unavailable]").count(), 0);

      // Nothing listed yet: said, with the way on to the news.
      state.mode = "empty";
      await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "load" });
      assert.equal(flat(await page.locator("[data-topics-empty] p").innerText()), words.empty);
      assert.equal(await page.locator("[data-topics-empty] a").getAttribute("href"), pathOf(locale, "/all"));
      assert.equal(await box(page).count(), 0);

      // Verified projects are a fourth list, and the find box says it finds them; picks as the basis are named so.
      reset();
      Object.assign(state, { projects: true, basis: "selected" });
      await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "load" });
      assert.deepEqual(await shown(page), everything(["genre", "field", "company", "project"]));
      assert.equal(flat(await page.locator('[data-topics-group="project"] h2').innerText()), words.groups.project);
      assert.equal(await box(page).getAttribute("placeholder"), words.findProjects);
      assert.equal(await page.locator("[data-topics-jump] a").count(), 4);
      assert.deepEqual(await page.locator("[data-topics-basis]").allInnerTexts(), [words.basis.selected]);
      assert.equal(
        await page.locator('a[data-topic="synthetic-project"]').getAttribute("aria-label"),
        fill(words.open.selected, { name: "合成项目", count: "3" }),
      );
      await box(page).fill("project");
      await expect.poll(() => shown(page)).toEqual([["project", ["synthetic-project"]]]);

      // Very long names and seven-figure counts: names are cut, counts are whole, nothing scrolls sideways.
      reset();
      state.crowd = true;
      await page.goto(`${webs.new.origin}${pathOf(locale)}`, { waitUntil: "load" });
      assert.deepEqual(
        (await shown(page)).map(([, slugs]) => (slugs as string[])[0]),
        ["synthetic-giant", "synthetic-alloy", "synthetic-works"],
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      for (const [slug, shownCount] of [
        ["synthetic-giant", "1,234,567"],
        ["synthetic-works", "98,765"],
        ["synthetic-alloy", "45,678"],
      ] as const) {
        const link = page.locator(`a[data-topic="${slug}"]`);
        const number = link.locator("span", { hasText: shownCount }).last();
        assert.ok(await number.evaluate((span) => span.scrollWidth <= span.clientWidth + 1), `${slug}'s count is cut`);
        const inside = await link.evaluate((each) => {
          const edge = each.getBoundingClientRect();
          return [...each.querySelectorAll("span")].every((span) => span.getBoundingClientRect().right <= edge.right + 1);
        });
        assert.ok(inside, `${slug} spills out of its row`);
      }
      // The busiest country dwarfs the rest: theirs are still bars, however short.
      assert.equal(await page.locator('a[data-topic="chile"] [data-bar]').evaluate((bar) => (bar as HTMLElement).style.width), "1.5%");
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});

test("every topic the old page lists is on the new page with the same count and the same way on", { timeout: 60_000 }, async () => {
  reset();
  state.projects = true;
  const { context, page, errors } = await open(1440, "zh");
  try {
    const old: Array<[string, string, string]> = [];
    for (const group of ["", "?g=field", "?g=company", "?g=project"]) {
      await page.goto(`${webs.old.origin}/topics${group}`, { waitUntil: "networkidle" });
      old.push(
        ...(await page
          .locator('main a[href^="/topics/"]')
          .evaluateAll((links) =>
            links.map((link): [string, string, string] => [
              link.getAttribute("href")!,
              link.querySelector(".truncate")!.textContent!,
              link.querySelector(".num")!.textContent!,
            ]),
          )),
      );
    }
    assert.equal(old.length, 13);
    await page.goto(`${webs.new.origin}/topics`, { waitUntil: "networkidle" });
    const now = await page
      .locator("a[data-topic]")
      .evaluateAll((links) =>
        links.map((link): [string, string, string] => [
          link.getAttribute("href")!,
          link.querySelector(".truncate")!.textContent!,
          link.getAttribute("data-recent")!,
        ]),
      );
    const sorted = (rows: Array<[string, string, string]>) => [...rows].sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(sorted(now), sorted(old));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test("the page tells search engines and the cache what it is, as the old page does, and is whole as sent", async () => {
  reset();
  for (const path of ["/topics", "/en/topics"]) {
    const response = await fetch(`${webs.new.origin}${path}`);
    assert.equal(response.status, 200);
    const old = await fetch(`${webs.old.origin}${path}`);
    assert.equal(response.headers.get("cache-control"), old.headers.get("cache-control"));
    const html = await response.text();
    const oldHtml = await old.text();
    const head = (text: string) =>
      (
        text
          .slice(0, text.indexOf("</head>"))
          .match(/<meta name="description"[^>]*>|<meta property="og:image"[^>]*>|<link rel="(?:canonical|alternate)"[^>]*>/g) ?? []
      ).sort();
    assert.deepEqual(head(html), head(oldHtml), "the same description, picture and addresses as the old page");
    assert.ok(head(html).length >= 4);
    const title = (text: string) => /<title>(.*?)<\/title>/.exec(text)![1]!;
    // Both are named 分类, as the navigation names the section (TASK-0946).
    assert.equal(title(html), title(oldHtml));
    if (path === "/topics") assert.ok(title(html).startsWith("分类 · "));
    // Everything is in the document as sent: a reader without scripts, and a crawler, see every topic and count.
    for (const part of ['data-topic="chile"', 'data-topic="synthetic-miner"', "2,035", 'style="width:75%', 'href="#companies"'])
      assert.ok(html.includes(part), part);
    assert.ok(!html.includes('data-topic="never-filed"'));
  }
});
