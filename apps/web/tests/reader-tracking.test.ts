// Tracking on the production builds (TASK-1043), with a synthetic read-only API and what the browser keeps seeded into it:
// what a returning reader's board says and where each card leads, what opening an event does to it, an event set aside and
// one no longer tracked, laws and sets of rules beside the events, reads that fail, a board with nothing on it and one
// with many, the number beside 追踪 on other pages of both readers, and the button on the event page of both. Chinese and
// /en, 1440 and 390 wide. What the store and the board work out is tested in tracking.test.ts, the saved articles in
// reader-saved.test.ts, a merged or withdrawn event in story-saved-share-browser.test.ts, what a law's own page says since
// it was last read in reader-laws.test.ts. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { type Browser, chromium, expect, type Page } from "@playwright/test";
import { FeedItemSummary } from "@amp/contracts/http/public";
import { beijingDate } from "@amp/contracts/time";
import { fill, wordsFor } from "../reader/i18n/locale.ts";
import { dayLabel } from "../reader/lib/dates.ts";
import { savedWords } from "../reader/saved/words.ts";
import { SECTION } from "../reader/story/sections.ts";
import { storyWords } from "../reader/story/words.ts";
import { LANES } from "../reader/tracking/model.ts";
import { trackingWords } from "../reader/tracking/words.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { law, lawsFrom, nextDay } from "./law-progress.ts";
import { v3Origin } from "./v3-proxy.ts";
import { startWeb, type Web } from "./web-server.ts";

type Locale = "zh" | "en";
const HOUR = 3_600_000,
  DAY = 24 * HOUR,
  NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();
const TODAY = beijingDate(ago(0));
const ahead = (days: number) => beijingDate(new Date(NOW + days * DAY).toISOString());

// ── What the synthetic API publishes ─────────────────────────────────────────────────────────────────────────────
const idOf = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/**
 * An event as the site answers it, with a step first reported at each of `hours`, the newest first: `f1-3, f1-2, f1-1`.
 * The site had each as it was reported, but for those `had` names: only so many hours ago.
 */
function event(n: number, title: string, hours: number[], next: object[] = [], had: Record<string, number> = {}) {
  const reports = hours.map((h, i) => ({
    id: `r${n}-${hours.length - i}`,
    title: `合成报道 ${n}-${hours.length - i}`,
    summary: "合成摘要",
    source: { id: "source-1", name: "合成通讯社", kind: "web_list", firstParty: false },
    publishedAt: ago(h),
    sourceTime: null,
    originalUrl: `https://example.invalid/r${n}-${hours.length - i}`,
    selected: false,
    factId: `f${n}-${hours.length - i}`,
  }));
  return {
    publicId: idOf(n),
    title,
    status: "active",
    reportCount: reports.length,
    sourceCount: 1,
    firstReportAt: ago(hours.at(-1)!),
    latestAt: ago(hours[0]!),
    digest: null,
    digestUpdatedAt: null,
    summary: "合成事实说明",
    excerpt: null,
    latest: null,
    keyChanges: [],
    next,
    whyHot: { participants48h: 1, newParticipants6h: 0, recentReports24h: 1, observationComplete: true, rank: null, heat: null },
    developments: reports.map((r) => ({
      factId: r.factId,
      title: `合成进展 ${r.factId.slice(1)}`,
      occurredAt: null,
      firstReportAt: r.publishedAt,
      firstPublicAt: r.factId in had ? ago(had[r.factId]!) : r.publishedAt,
      reportCount: 1,
      representative: r,
    })),
    officialReports: [],
    timeline: reports,
    heat: [],
    related: [],
  };
}
const MOVED = event(1, "合成事件：矿区外溢后停产", [3, 10, 200]),
  SOON = event(2, "合成事件：环境许可复议", [100], [{ what: "合成环境法院听证", when: "下月", day: { start: ahead(12), end: null, by: false } }]),
  WAITING = event(3, "合成事件：新矿投产计划", [60, 300], [{ what: "合成首批精矿", when: "2027年第一季度", day: null }]),
  DONE = event(4, "合成事件：股权收购完成", [80]),
  HEARD = event(5, "合成事件：矿山复产申请", [2, 100], [{ what: "合成复产听证", when: "下周", day: { start: ahead(8), end: null, by: false } }]);
// Eleven steps, the fourth of them told only two hours ago: it stands eighth.
const LATE = event(6, "合成事件：排放案", [20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], [], { "f6-4": 2 });
const GONE = idOf(9);
const MANY = Array.from({ length: 20 }, (_, i) => event(100 + i, `合成事件：${"东西南北"[i % 4]}${"山河湖海岭"[Math.floor(i / 4)]}铜矿`, [50 + i]));
const events = new Map([MOVED, SOON, WAITING, DONE, HEARD, LATE, ...MANY].map((each) => [each.publicId, each]));
// Laws beside them: one changed by a later one (it was saved by the number it had in the library), a draft out for
// comment, a set of rules with no day ahead.
const OLD_NUMBER = "pol_synthetic7";
const AMENDED = law(
    "ar-synthetic-7",
    [
      { day: ahead(-2), title: "合成令 9 把申报期限改到年底", document: "ar-synthetic-9" },
      { day: "2025-03-01", title: "公布" },
    ],
    { title: "合成矿业申报办法", title_en: "Synthetic filing rules" },
  ),
  DRAFT = law("cn-synthetic-draft", [{ day: ahead(-20), title: "公布征求意见稿" }], {
    title: "合成条例（征求意见稿）",
    label: "合成条例（征求意见稿）",
    place: { code: "CN", label: "中国", label_en: "China", parent: null },
    status: "consultation",
    next: [nextDay("征求意见截止", ahead(12))],
  }),
  RULES = law("ar-synthetic-rules", [{ day: "2025-01-01", title: "合成法律 5：公布" }], {
    kind: "rule_set",
    title: "合成矿业投资规定",
    title_en: "Synthetic investment rules",
    label: null,
    status: null,
  });
const LAWS = new Map([AMENDED, DRAFT, RULES].map((each) => [each.id, each]));
const ARTICLE = FeedItemSummary.parse({
  id: "newsA",
  title: "合成资讯甲",
  summary: null,
  reason: null,
  publishedAt: null,
  timelineAt: ago(5),
  category: null,
  tags: [],
  score: null,
  selected: false,
  channel: "news",
  source: { name: "合成矿业报" },
});

const state = { failing: false };
const api = createServer((req, res) => {
  const url = new URL(req.url!, "http://fixture");
  if (req.method === "POST") {
    req.resume();
    res.statusCode = 204;
    return void res.end();
  }
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  const send = (value: unknown, status = 200) => {
    res.statusCode = status;
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/api/site/meta") return send({ changelogVersion: null, filings: { icp: null, publicSecurity: null, newsLicense: null } });
  if (url.pathname === "/api/site/content-version") return send({ version: "tracking", withdrawalVersion: "tracking" });
  if (url.pathname === "/api/site/items/saved") return send({ items: [ARTICLE], unavailableIds: [] });
  if (url.pathname === "/api/v3/policies/progress") {
    if (state.failing) return send({ code: "unavailable" }, 503);
    return send(lawsFrom(url.searchParams.get("ids")!, (id) => LAWS.get(id === OLD_NUMBER ? AMENDED.id : id) ?? null));
  }
  if (url.pathname.startsWith("/api/site/stories/")) {
    if (state.failing) return send({ code: "unavailable" }, 503);
    const found = events.get(url.pathname.split("/").at(-1)!);
    return found ? send(found) : send({ code: "not_found" }, 404);
  }
  send({ code: "not_found" }, 404);
});

let webs: Record<"old" | "new", Web>;
let browser: Browser;
before(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const base = await v3Origin(`http://127.0.0.1:${(api.address() as AddressInfo).port}`);
  const [old, rewritten] = await Promise.all(["old", "new"].map((impl) => startWeb(base, { impl, release: "reader-tracking-test" })));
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

// ── What the browser holds ───────────────────────────────────────────────────────────────────────────────────────
type Ref = { type: "item" | "story" | "policy"; id: string; savedAt: string };
const saved = (id: string, hours: number, type: Ref["type"] = "story"): Ref => ({ type, id, savedAt: ago(hours) });
const seenAt = (n: number, step: number, hours: number, more = {}) => ({ [idOf(n)]: { at: ago(hours), step: `f${n}-${step}`, ...more } });
/** A reader who was here a day ago: one event has moved since, one is due, one waits, one is done with, one is no longer public. */
const RETURNING = {
  stars: [
    saved(MOVED.publicId, 200),
    saved(SOON.publicId, 90),
    saved(WAITING.publicId, 55),
    saved(DONE.publicId, 70),
    saved(GONE, 60),
    saved("newsA", 4, "item"),
  ],
  tracking: {
    version: 1,
    marks: { ...seenAt(1, 1, 30), ...seenAt(2, 1, 30), ...seenAt(3, 2, 30), ...seenAt(4, 1, 30, { done: ago(30) }) },
    visit: { at: ago(24), before: null, changed: false },
    check: null as { at: string; changed: string[] } | null,
  },
};
type Held = { stars: Ref[]; tracking: typeof RETURNING.tracking | null };

async function open(width: number, held: Held = RETURNING, reducedMotion: "reduce" | "no-preference" = "reduce") {
  state.failing = false;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    timezoneId: "Asia/Shanghai",
    reducedMotion,
    ...(width === 390 && { hasTouch: true, isMobile: true }),
  });
  const blocked = await isolateBrowser(context, [webs.old.origin, webs.new.origin]);
  await context.addInitScript(
    ([stars, tracking]) => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "1");
      localStorage.setItem("amp-starred-items", stars!);
      if (tracking) localStorage.setItem("amp-tracking-v1", tracking);
    },
    [JSON.stringify(held.stars), held.tracking && JSON.stringify(held.tracking)],
  );
  const page = await context.newPage();
  const errors: string[] = [],
    asked: string[] = [],
    askedLaws: string[] = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v3/stories") asked.push(url.searchParams.get("ids") ?? "");
    if (url.pathname === "/api/v3/policies/progress") askedLaws.push(url.searchParams.get("ids") ?? "");
  });
  return {
    page,
    /** The events asked about together, once for each question; the laws the same way. */
    asked,
    askedLaws,
    done: async () => {
      assert.deepEqual([errors, blocked], [[], []]);
      await context.close();
    },
  };
}
const address = (locale: Locale, path = "/starred") => `${webs.new.origin}${locale === "en" ? "/en" : ""}${path}`;
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const tracking = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("amp-tracking-v1") ?? "{}"));
const stars = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("amp-starred-items") ?? "[]") as { id: string }[]).map(({ id }) => id));
/** The columns with how many each says it holds, and the events in it. */
const columns = (page: Page) =>
  page
    .locator("[data-column]")
    .evaluateAll((all) =>
      Object.fromEntries(
        all.map((column) => [
          column.getAttribute("data-column"),
          [Number(column.getAttribute("data-count")), ...[...column.querySelectorAll("[data-tracked]")].map((card) => card.getAttribute("data-tracked"))],
        ]),
      ),
    );
const card = (page: Page, of: { publicId: string }) => page.locator(`[data-tracked="${of.publicId}"]`);
const headline = async (page: Page) => flat(await page.locator("[data-page-title]").innerText());
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

for (const width of [1440, 390])
  for (const locale of ["zh", "en"] as const)
    test(`the board says what has changed since the reader was last here (${locale}, ${width}px)`, { timeout: 60_000 }, async () => {
      const words = trackingWords(locale);
      const { page, done } = await open(width);
      const response = await page.goto(address(locale), { waitUntil: "networkidle" });
      assert.equal(response?.status(), 200);
      await page.locator("[data-board]").waitFor();
      assert.equal(await headline(page), flat(words.since(words.yesterday, 1)));
      assert.deepEqual(await columns(page), {
        changed: [1, MOVED.publicId],
        soon: [1, SOON.publicId],
        waiting: [1, WAITING.publicId],
        done: [1, DONE.publicId],
      });

      // The two halves of the page, with how much is in each: what is not public any more is still tracked until it is removed.
      const tabs = page.locator("[data-pill-track] a");
      assert.deepEqual((await tabs.allInnerTexts()).map(flat), [`${words.tracked} 5`, `${words.articles} 1`]);
      assert.equal(await tabs.first().getAttribute("aria-current"), "page");
      assert.equal(flat(await page.locator('[data-board-gone="1"]').innerText()), flat(`${words.gone(1)} ${words.remove}`));

      // Side by side on a wide screen, one under another on a phone, which says first how many each holds: a press goes to it.
      const phone = width === 390;
      for (const lane of LANES) assert.equal(await page.locator(`[data-column="${lane}"]`).isVisible(), true, lane);
      const overview = page.getByRole("group", { name: words.byState }).getByRole("button");
      if (phone) {
        assert.deepEqual(
          (await overview.allInnerTexts()).map(flat),
          LANES.map((lane) => `${words.lanes[lane]} 1`),
        );
        await overview.nth(LANES.indexOf("waiting")).click();
        await expect(page.locator("#board-waiting")).toBeFocused();
        await expect(page.locator("#board-waiting")).toBeInViewport();
        assert.ok((await page.evaluate(() => scrollY)) > 0, "the page goes there");
      } else assert.equal(await overview.count(), 0);
      const reads = async (of: typeof MOVED) => flat(await card(page, of).innerText());
      const day = (iso: string) => dayLabel(beijingDate(iso), TODAY, locale === "en");
      assert.equal(
        await reads(MOVED),
        flat(
          `${MOVED.title} ${words.before} 合成进展 1-1 ${words.now} 合成进展 1-3 ${words.steps(2, false)} · ${day(ago(3))} ${words.seeChange} ${words.markDone}`,
        ),
      );
      const soon = await reads(SOON);
      assert.ok(soon.includes(locale === "en" ? "12 days" : "12 天") && soon.includes("合成环境法院听证") && soon.includes(words.seeTimeline), soon);
      assert.equal(
        await reads(WAITING),
        flat(
          `${WAITING.title} 合成进展 3-2 ${words.next} ${locale === "en" ? "Q1 2027" : "2027年第一季度"} · 合成首批精矿 ${words.seeTimeline} ${words.markDone}`,
        ),
        "a time that is no day is said in the reports' own words, or their English",
      );
      assert.ok((await reads(DONE)).includes(words.putBack));
      const link = card(page, MOVED).getByRole("link");
      const story = (of: typeof MOVED) => `${locale === "en" ? "/en" : ""}/story/${of.publicId}`;
      assert.equal(await link.getAttribute("href"), `${story(MOVED)}#${SECTION.timeline}`, "to the steps it has taken");
      assert.equal(await card(page, SOON).getByRole("link").getAttribute("href"), story(SOON));

      // The number beside 追踪 says the same, wherever it stands.
      const mark = page.locator("[data-changes]:visible");
      await expect(mark).toHaveCount(1);
      assert.equal(flat((await mark.textContent()) ?? ""), `1${fill(wordsFor(locale).changes, { count: 1 })}`);

      assert.ok(await noSidewaysScroll(page), "no sideways scroll");
      if (phone)
        for (const target of await page.locator("[data-saved] button:visible, [data-pill-track] a").all())
          assert.ok((await target.boundingBox())!.height >= 44, await target.innerText());
      await done();
    });

test("opening an event is having seen it: its page shows where the reader had left off, and the board moves it on", { timeout: 30_000 }, async () => {
  const words = trackingWords("zh");
  const { page, done } = await open(1440);
  await page.goto(address("zh"), { waitUntil: "networkidle" });
  // The whole card is the link, but for its two buttons.
  await card(page, MOVED).click({ position: { x: 200, y: 90 } });
  await page.waitForURL(`**/story/${MOVED.publicId}#${SECTION.timeline}`);
  const left = page.locator("li[data-left]");
  await expect(left).toHaveAttribute("data-development", "f1-1");
  await expect(left).toContainText(storyWords("zh").leftHere);
  await expect(page.locator('[data-development="f1-3"]')).toBeInViewport();
  await expect(left).toBeInViewport();
  await expect(page.getByRole("button", { name: "已在追踪", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-changes]")).toHaveCount(0);
  assert.equal((await tracking(page)).marks[MOVED.publicId].step, "f1-3");
  await page.goBack();
  await expect.poll(() => columns(page)).toMatchObject({ changed: [0], waiting: [2, MOVED.publicId, WAITING.publicId] });
  assert.equal(await headline(page), words.seen);
  await expect(page.locator('[data-column="changed"]')).toContainText(words.none.changed);
  // Opened again there is nothing new in it, so nowhere it was left at.
  await card(page, MOVED).getByRole("link").click();
  await page.locator("[data-development]").first().waitFor();
  await expect(left).toHaveCount(0);
  await done();
});

test("a step told late counts as a change: the board says what was added, and the event's page marks it where it belongs", { timeout: 30_000 }, async () => {
  for (const [width, locale] of [
    [1440, "zh"],
    [390, "en"],
  ] as const) {
    const words = trackingWords(locale),
      story = storyWords(locale);
    const { page, done } = await open(width, {
      stars: [saved(LATE.publicId, 120)],
      tracking: { ...RETURNING.tracking, marks: seenAt(6, 11, 20) },
    });
    await page.goto(address(locale), { waitUntil: "networkidle" });
    const on = dayLabel(beijingDate(ago(90)), TODAY, locale === "en");
    assert.equal(
      flat(await card(page, LATE).innerText()),
      flat(`${LATE.title} ${words.added} 合成进展 6-4 ${words.steps(1, false)} · ${on} ${words.seeChange} ${words.markDone}`),
      "no before and now: it stands where it stood",
    );
    assert.equal(await headline(page), flat(words.since(words.yesterday, 1)));
    await card(page, LATE).getByRole("link").click();
    const added = page.locator("li[data-added]");
    await expect(added).toHaveCount(1);
    await expect(added).toHaveAttribute("data-development", "f6-4");
    assert.equal(flat(await added.locator("p").first().innerText()), `${on} · ${story.added}`);
    await expect(page.locator("li[data-left]")).toHaveCount(0);
    // In sight without asking for more, past the six steps a page begins with; the steps after it are not.
    await expect(page.locator("[data-development]")).toHaveCount(8);
    await page.getByRole("button", { name: story.moreSteps(3) }).click();
    await expect(page.locator("[data-development]")).toHaveCount(11);
    assert.ok(await noSidewaysScroll(page));
    await page.goBack();
    await expect.poll(() => columns(page)).toMatchObject({ changed: [0], waiting: [1, LATE.publicId] });
    await done();
  }
});

test("an event that has moved keeps the day that is coming, and what is due says there is one more", { timeout: 30_000 }, async () => {
  const day = ahead(8);
  for (const [width, locale] of [
    [1440, "zh"],
    [390, "en"],
  ] as const) {
    const words = trackingWords(locale);
    const { page, done } = await open(width, {
      stars: [saved(HEARD.publicId, 90), saved(WAITING.publicId, 55)],
      tracking: { ...RETURNING.tracking, marks: { ...seenAt(5, 1, 30), ...seenAt(3, 2, 30) } },
    });
    await page.goto(address(locale), { waitUntil: "networkidle" });
    const on = dayLabel(day, TODAY, locale === "en");
    await expect(card(page, HEARD)).toContainText(flat(`${words.next} ${on}${words.left(8)} · 合成复产听证`));
    const due = page.locator('[data-column="soon"]');
    assert.equal(flat(await due.innerText()), `${words.lanes.soon} ${words.alsoDue(1, on)}`);
    // On a phone a column with nothing to say is left out, and two events need no overview.
    assert.equal(await page.locator('[data-column="done"]').isVisible(), width === 1440);
    assert.equal(await page.getByRole("group", { name: words.byState }).count(), 0);
    await done();
  }
});

test("an event set aside goes to 已处理 until it moves, and back; one no longer tracked stays to be taken up again until the page is left", {
  timeout: 30_000,
}, async () => {
  const words = trackingWords("zh");
  const { page, done } = await open(1440);
  await page.goto(address("zh"), { waitUntil: "networkidle" });
  await card(page, SOON).getByRole("button", { name: words.markDone }).click();
  await expect.poll(() => columns(page)).toMatchObject({ soon: [0], done: [2, SOON.publicId, DONE.publicId] });
  await expect(page.getByRole("status").filter({ hasText: words.movedToDone })).toBeVisible();
  // The keyboard goes on from where the card was.
  await expect(page.locator("#board-soon")).toBeFocused();
  await expect(card(page, SOON)).toContainText("标为已处理");
  // Taken back where the page says it was done, or on the card.
  await page
    .locator(".foot-line")
    .getByRole("button", { name: wordsFor("zh").undo })
    .click();
  await expect.poll(() => columns(page)).toMatchObject({ soon: [1, SOON.publicId], done: [1, DONE.publicId] });
  assert.deepEqual((await tracking(page)).marks[SOON.publicId], RETURNING.tracking.marks[SOON.publicId], "as it was");
  await card(page, SOON).getByRole("button", { name: words.markDone }).click();
  await card(page, SOON).getByRole("button", { name: words.putBack }).click();
  await expect.poll(() => columns(page)).toMatchObject({ soon: [1, SOON.publicId], done: [1, DONE.publicId] });
  assert.equal((await tracking(page)).marks[SOON.publicId].done, undefined);

  // Its card says which event the button is about.
  const bookmark = card(page, WAITING).locator("button[aria-pressed]");
  assert.equal(await page.locator(`#${await bookmark.getAttribute("aria-describedby")}`).innerText(), WAITING.title);
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
  await expect(bookmark).toHaveAttribute("aria-label", words.resume);
  await expect.poll(() => columns(page)).toMatchObject({ waiting: [0, WAITING.publicId] });
  assert.ok(!(await stars(page)).includes(WAITING.publicId));
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-label", words.stop);
  assert.ok((await stars(page)).includes(WAITING.publicId));
  assert.equal((await tracking(page)).marks[WAITING.publicId].step, "f3-2", "taken up where it was left");
  await bookmark.click();
  await page.reload({ waitUntil: "networkidle" });
  await expect.poll(() => columns(page)).toMatchObject({ waiting: [0], soon: [1, SOON.publicId] });
  await done();
});

test("laws and sets of rules stand among the events, each saying whose it is and leading to its own page", { timeout: 30_000 }, async () => {
  for (const [width, locale] of [
    [1440, "zh"],
    [390, "en"],
  ] as const) {
    const words = trackingWords(locale),
      english = locale === "en";
    const { page, asked, askedLaws, done } = await open(width, {
      stars: [saved(OLD_NUMBER, 200, "policy"), saved(DRAFT.id, 90, "policy"), saved(WAITING.publicId, 55), saved(RULES.id, 60, "policy")],
      tracking: { ...RETURNING.tracking, marks: seenAt(3, 2, 30) },
    });
    await page.goto(address(locale), { waitUntil: "networkidle" });
    await page.locator("[data-board]").waitFor();
    assert.deepEqual(await columns(page), {
      changed: [1, AMENDED.id],
      soon: [1, DRAFT.id],
      waiting: [2, WAITING.publicId, RULES.id],
      done: [0],
    });
    assert.deepEqual([asked, askedLaws], [[WAITING.publicId], [[OLD_NUMBER, DRAFT.id, RULES.id].join(",")]], "each where it is told, once");
    const reads = async (id: string) => flat(await page.locator(`[data-tracked="${id}"]`).innerText()).replaceAll("\u2060", "");
    const leads = (id: string) => page.locator(`[data-tracked="${id}"]`).getByRole("link").getAttribute("href");
    const on = dayLabel(ahead(-2), TODAY, english);
    assert.equal(
      await reads(AMENDED.id),
      flat(
        `${english ? "Argentina" : "阿根廷"} · 合成令 7/2026 ${english ? AMENDED.title_en : AMENDED.title} ${words.before} 公布 ${words.now} ${AMENDED.latest} ${words.steps(1, false)} · ${on} ${words.seeChange} ${words.markDone}`,
      ),
    );
    const draft = await reads(DRAFT.id);
    assert.ok(draft.startsWith(`${english ? "China" : "中国"} ${DRAFT.title} `), draft);
    assert.ok(draft.includes(english ? "12 days" : "12 天") && draft.includes("征求意见截止") && draft.includes(words.seeDocument), draft);
    assert.equal(
      await reads(RULES.id),
      flat(
        `${english ? "Argentina" : "阿根廷"} · ${words.ruleSet} ${english ? RULES.title_en : RULES.title} ${RULES.latest} ${words.seeRules} ${words.markDone}`,
      ),
    );
    const base = `${english ? "/en" : ""}/policies`;
    assert.deepEqual(
      [await leads(AMENDED.id), await leads(DRAFT.id), await leads(RULES.id)],
      [`${base}/${AMENDED.id}`, `${base}/${DRAFT.id}`, `${base}/rules/${RULES.id}`],
      "by the number it has now",
    );
    assert.equal(flat(await page.locator("[data-pill-track] a").first().innerText()), `${words.tracked} 4`);
    // Set aside, and not tracked any more: noted under the number it was saved by.
    await page.locator(`[data-tracked="${AMENDED.id}"]`).getByRole("button", { name: words.markDone }).click();
    await expect.poll(() => columns(page)).toMatchObject({ changed: [0], done: [1, AMENDED.id] });
    await page.locator(`[data-tracked="${AMENDED.id}"] button[aria-pressed]`).click();
    await expect.poll(() => stars(page)).not.toContain(OLD_NUMBER);
    assert.equal((await stars(page)).length, 3);
    assert.ok(await noSidewaysScroll(page));
    await done();
  }
});

test("the keyboard goes on to the card that takes the place of one set aside, while the cards move", { timeout: 30_000 }, async () => {
  const words = trackingWords("zh");
  const held = { ...RETURNING, stars: [saved(HEARD.publicId, 90), ...RETURNING.stars] };
  const { page, done } = await open(1440, held, "no-preference");
  await page.goto(address("zh"), { waitUntil: "networkidle" });
  assert.deepEqual((await columns(page)).changed, [2, HEARD.publicId, MOVED.publicId]);
  await card(page, HEARD).getByRole("button", { name: words.markDone }).focus();
  await page.keyboard.press("Enter");
  await expect(card(page, MOVED).getByRole("link")).toBeFocused();
  await expect.poll(() => columns(page)).toMatchObject({ changed: [1, MOVED.publicId], done: [2, HEARD.publicId, DONE.publicId] });
  await done();
});

test("a page left open while the site moved on to another release comes afresh when a script of its own is gone", { timeout: 30_000 }, async () => {
  const { page, done } = await open(1440);
  let pages = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest()) pages++;
  });
  await page.route(/\/assets\/v3-shapes-/, (route) => route.fulfill({ status: 404, body: "" }), { times: 1 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, release: "the-next-one" } }));
  await page.goto(address("zh"), { waitUntil: "load" });
  await expect.poll(() => columns(page).catch(() => null)).toMatchObject({ changed: [1, MOVED.publicId] });
  assert.equal(pages, 2, "once");
  await done();
});

test("an iPhone that stops at iOS 16, with no AbortSignal.any, reads what is kept as any other, in both readers", { timeout: 30_000 }, async () => {
  const on = async (url: string) => {
    const opened = await open(390);
    await opened.page.addInitScript(() => void Reflect.deleteProperty(AbortSignal, "any"));
    await opened.page.goto(url, { waitUntil: "load" });
    return opened;
  };
  const [board, list] = await Promise.all([on(address("zh")), on(`${webs.old.origin}/starred`)]);
  await expect.poll(() => columns(board.page)).toMatchObject({ changed: [1, MOVED.publicId] });
  await expect(list.page.getByText(ARTICLE.title)).toBeVisible();
  // Nor does the check for what was withdrawn give up.
  await expect(board.page.getByText(wordsFor("zh").checkFailed)).toHaveCount(0);
  await Promise.all([board.done(), list.done()]);
});

test("reads that fail say so and are tried again; what was read stays, and what is tracked is never lost", { timeout: 30_000 }, async () => {
  for (const [width, locale] of [
    [1440, "zh"],
    [390, "en"],
  ] as const) {
    const words = trackingWords(locale);
    const { page, asked, done } = await open(width);
    state.failing = true;
    await page.goto(address(locale), { waitUntil: "load" });
    // Nothing could be read: no claim about what has changed, and no number.
    const failed = page.locator('[data-board-failed="5"]');
    await failed.waitFor();
    assert.equal(await headline(page), words.title);
    assert.equal(flat(await failed.innerText()), flat(`${words.failed} ${words.failedText(5)} ${words.retry}`));
    assert.equal(await page.locator("[data-tracked], [data-changes]").count(), 0);
    assert.equal((await stars(page)).length, 6);
    state.failing = false;
    await failed.getByRole("button", { name: words.retry }).click();
    await card(page, MOVED).waitFor();
    assert.equal(await failed.count(), 0);
    assert.equal(await headline(page), flat(words.since(words.yesterday, 1)));
    // A later reading that fails: the board stays as it was read. Once is nothing to speak of; the second time it says so.
    state.failing = true;
    const foot = page.locator(".foot-line"),
      again = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const before = asked.length;
    await again();
    await expect.poll(() => asked.length).toBe(before + 1);
    await page.waitForTimeout(1500);
    await expect(foot).toHaveCount(0);
    await again();
    await expect(foot).toHaveText(`${words.partlyFailed(4)}${words.retry}`);
    assert.deepEqual((await columns(page)).changed, [1, MOVED.publicId]);
    assert.equal(await page.locator('[data-board-gone="1"]').count(), 1, "what was known not to be public stays so");
    assert.ok(await noSidewaysScroll(page));
    state.failing = false;
    await foot.getByRole("button", { name: words.retry }).click();
    await expect(foot).toHaveCount(0);
    await done();
  }
});

test("a reader who tracks nothing is told where to begin; one who saved only articles finds those", { timeout: 30_000 }, async () => {
  for (const [width, locale] of [
    [1440, "zh"],
    [390, "en"],
  ] as const) {
    const words = trackingWords(locale);
    const { page, done } = await open(width, { stars: [], tracking: null });
    await page.goto(address(locale), { waitUntil: "networkidle" });
    const empty = page.locator("[data-board-empty]");
    assert.equal(await headline(page), words.first(0));
    assert.equal(flat(await empty.innerText()), flat(`${words.emptyTitle} ${words.emptyBody} ${words.emptyAction}`));
    assert.equal(await empty.getByRole("link").getAttribute("href"), locale === "en" ? "/en" : "/");
    assert.equal(await page.locator("[data-column], [data-board-waiting]").count(), 0);
    // The first one tracked, in another tab: until it has been read the board shows that it is coming.
    let answer = () => {};
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route("**/api/v3/stories?*", async (route) => {
      await slow;
      await route.continue();
    });
    await page.evaluate(
      (list) => {
        localStorage.setItem("amp-starred-items", list);
        window.dispatchEvent(new StorageEvent("storage", { key: "amp-starred-items" }));
      },
      JSON.stringify([saved(WAITING.publicId, 1)]),
    );
    await expect(page.locator("[data-board-waiting]")).toBeVisible();
    answer();
    await card(page, WAITING).waitFor();
    await done();
  }
  const { page, asked, askedLaws, done } = await open(1440, { stars: [saved("newsA", 4, "item")], tracking: null });
  await page.goto(address("zh"), { waitUntil: "networkidle" });
  await page.locator('[data-saved-row="newsA"]').waitFor();
  assert.equal(await headline(page), savedWords("zh").headline);
  await page.waitForTimeout(1_800);
  assert.deepEqual([asked, askedLaws], [[], []], "nothing tracked, nothing asked about");
  // The half the page opened on stays when the last of it is taken away: the row is there to be put back.
  const bookmark = page.locator('[data-saved-row="newsA"] button');
  await bookmark.click();
  await expect(bookmark).toHaveAttribute("aria-pressed", "false");
  assert.equal(await headline(page), savedWords("zh").headline);
  await bookmark.click();
  assert.deepEqual(await stars(page), ["newsA"]);
  await done();
});

test("with many events a column shows five and the rest on request, and a reader can look for one by name", { timeout: 30_000 }, async () => {
  const words = trackingWords("zh");
  const held: Held = { stars: MANY.map((each, i) => saved(each.publicId, 40 + i)), tracking: null };
  const { page, done } = await open(390, held);
  await page.goto(address("zh"), { waitUntil: "networkidle" });
  const cards = page.locator("[data-tracked]:visible");
  await expect(cards).toHaveCount(5);
  assert.equal(await headline(page), words.first(0), "tracked since before places were kept, and nothing has happened since");
  await page.getByRole("button", { name: words.more(15) }).click();
  await expect(cards).toHaveCount(20);
  await expect(cards.nth(5).getByRole("link")).toBeFocused();
  // Coming back from one of them finds the board as it was left, before it has been read again.
  await cards.nth(9).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 200));
  const place = await page.evaluate(() => scrollY);
  state.failing = true;
  await cards
    .nth(9)
    .getByRole("link")
    .evaluate((el) => (el as HTMLElement).click());
  await page.waitForURL(/\/story\//);
  await page.goBack();
  await expect(cards).toHaveCount(20);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(place);
  state.failing = false;
  const find = page.getByRole("searchbox", { name: words.find });
  await find.fill("南岭 铜矿");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("合成事件：南岭铜矿");
  await find.fill("锂");
  await expect(page.getByRole("status").filter({ hasText: words.notFound("锂") })).toBeVisible();
  await find.fill("");
  await expect(cards).toHaveCount(20);
  await done();
});

test("other pages of both readers show how many have changed, asked at most once in ten minutes, and never when nothing is tracked", {
  timeout: 40_000,
}, async () => {
  const shows = async (impl: "old" | "new", path: string, width: number) => {
    const { page, asked, askedLaws, done } = await open(width, { ...RETURNING, stars: [...RETURNING.stars, saved(OLD_NUMBER, 200, "policy")] });
    await page.goto(`${webs[impl].origin}${path}`, { waitUntil: "load" });
    const mark = page.locator("[data-changes]:visible");
    await expect(mark).toHaveText(`2${fill(wordsFor(path.startsWith("/en") ? "en" : "zh").changes, { count: 2 })}`);
    const events = RETURNING.stars.slice(0, 5).map(({ id }) => id);
    assert.deepEqual([asked, askedLaws], [[events.join(",")], [OLD_NUMBER]], "the events and the law, once each");
    const entry = page.locator('a[href$="/starred"]:visible').filter({ has: page.locator("[data-changes]") });
    assert.equal(await entry.count(), 1, `${impl} ${path} at ${width}: one entry for 追踪, with the number on it`);
    // The next page has it at once and asks nothing.
    await page.reload({ waitUntil: "load" });
    await expect(mark).toHaveCount(1);
    await page.waitForTimeout(1_700);
    assert.deepEqual([asked.length, askedLaws.length], [1, 1]);
    await done();
  };
  const silent = async (impl: "old" | "new", path: string) => {
    const { page, asked, askedLaws, done } = await open(1440, { stars: [saved("newsA", 4, "item")], tracking: null });
    await page.goto(`${webs[impl].origin}${path}`, { waitUntil: "load" });
    await page.waitForTimeout(1_800);
    assert.deepEqual([await page.locator("[data-changes]").count(), asked, askedLaws], [0, [], []]);
    await done();
  };
  await Promise.all([shows("new", "/about", 1440), shows("new", "/en/about", 390), silent("new", "/about")]);
  await Promise.all([shows("old", "/more", 390), shows("old", "/en/more", 1440), silent("old", "/more")]);
});

test("what a press on 已在追踪 took away comes back as it was, by 撤销 and by a second press", { timeout: 30_000 }, async () => {
  for (const [width, locale, tracked, track] of [
    [1440, "zh", "已在追踪", storyWords("zh").track],
    [390, "en", "Tracking", storyWords("en").track],
  ] as const) {
    const { page, done } = await open(width);
    await page.goto(address(locale, `/story/${DONE.publicId}`), { waitUntil: "networkidle" });
    const held = () =>
      page.evaluate((id) => {
        const list = JSON.parse(localStorage.getItem("amp-starred-items")!) as Ref[];
        return [list.find((ref) => ref.id === id), JSON.parse(localStorage.getItem("amp-tracking-v1")!).marks[id]];
      }, DONE.publicId);
    const before = await held();
    assert.equal(before[0].savedAt, RETURNING.stars.find((ref) => ref.id === DONE.publicId)!.savedAt);
    assert.ok(before[1].done);
    const on = page.getByRole("button", { name: tracked, exact: true }),
      off = page.getByRole("button", { name: track, exact: true });
    for (const back of [page.locator(".foot-line").getByRole("button", { name: wordsFor(locale).undo }), off]) {
      await on.click();
      await expect(off).toHaveAttribute("aria-pressed", "false");
      assert.ok(!(await stars(page)).includes(DONE.publicId));
      await back.click();
      await expect(on).toHaveAttribute("aria-pressed", "true");
      assert.deepEqual(await held(), before);
    }
    await done();
  }
});

test("the event page tracks the event from the step it stands at, in both readers, and stops", { timeout: 30_000 }, async () => {
  for (const [impl, locale, width, words] of [
    ["new", "zh", 1440, { track: storyWords("zh").track, tracked: "已在追踪", says: "已放进“追踪”，有新变化会排到最前" }],
    ["new", "en", 390, { track: storyWords("en").track, tracked: "Tracking", says: "Added to Tracking; it comes first when it changes" }],
    ["old", "zh", 1440, { track: "追踪这件事", tracked: "已在追踪", says: null }],
    ["old", "en", 390, { track: "Track this event", tracked: "Tracking", says: null }],
  ] as const) {
    const { page, done } = await open(width, { stars: [], tracking: null });
    await page.goto(`${webs[impl].origin}${locale === "en" ? "/en" : ""}/story/${MOVED.publicId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: words.track, exact: true }).click();
    const button = page.getByRole("button", { name: words.tracked, exact: true });
    await expect(button).toHaveAttribute("aria-pressed", "true");
    if (words.says) await expect(page.getByRole("status").filter({ hasText: words.says })).toBeVisible();
    assert.deepEqual(await stars(page), [MOVED.publicId], impl);
    assert.equal((await tracking(page)).marks[MOVED.publicId].step, "f1-3", impl);
    assert.ok(await noSidewaysScroll(page), `${impl} ${width}`);
    await button.click();
    await expect(page.getByRole("button", { name: words.track, exact: true })).toHaveAttribute("aria-pressed", "false");
    assert.deepEqual(await stars(page), []);
    await done();
  }
});
