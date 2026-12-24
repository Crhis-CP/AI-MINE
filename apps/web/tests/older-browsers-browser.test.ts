// The oldest browsers the pages are built for (Vite's own floor: iOS 16.4, Chrome 111) against every page a reader can
// open (TASK-1071). Twice a page called a function that came later (AbortSignal.any, then Map.groupBy), and there its
// contents gave way to 暂时无法加载. What came later is taken out of the browser here, and each page must still say what it
// says with it. Our own code is also held to ES2023 by apps/web/tsconfig.json: this one covers what the browser itself
// brings and what the libraries call. Run after `npm run build --workspace @amp/web`.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type Browser, type BrowserContext, chromium, expect, type Page } from "@playwright/test";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import oldReaderRoutes from "../app/routes.ts";
import rewrittenReaderRoutes from "../reader/routes.ts";
import { browserExecutable, isolateBrowser } from "./browser.ts";
import { startDemo, startWeb, type Web } from "./web-server.ts";

/** What at least one of the two does not have, by where it is found. */
const LATER = {
  AbortSignal: ["any"],
  Array: ["fromAsync"],
  "ArrayBuffer.prototype": ["transfer", "transferToFixedLength", "detached"],
  CSS: ["highlights"],
  Document: ["parseHTMLUnsafe"],
  "Document.prototype": ["caretPositionFromPoint", "startViewTransition"],
  "Element.prototype": ["checkVisibility", "getHTML", "moveBefore", "setHTMLUnsafe"],
  Error: ["isError"],
  "HTMLDialogElement.prototype": ["closedBy", "requestClose"],
  "HTMLElement.prototype": ["hidePopover", "popover", "showPopover", "togglePopover"],
  Intl: ["DurationFormat"],
  "Iterator.prototype": ["drop", "every", "filter", "find", "flatMap", "forEach", "map", "reduce", "some", "take", "toArray"],
  JSON: ["isRawJSON", "rawJSON"],
  Map: ["groupBy"],
  "Map.prototype": ["getOrInsert", "getOrInsertComputed"],
  Math: ["f16round", "sumPrecise"],
  Object: ["groupBy"],
  Promise: ["try", "withResolvers"],
  RegExp: ["escape"],
  Response: ["json"],
  "Set.prototype": ["difference", "intersection", "isDisjointFrom", "isSubsetOf", "isSupersetOf", "symmetricDifference", "union"],
  URL: ["canParse", "parse"],
  "URLSearchParams.prototype": ["size"],
  Uint8Array: ["fromBase64", "fromHex"],
  "Uint8Array.prototype": ["setFromBase64", "setFromHex", "toBase64", "toHex"],
  globalThis: ["Float16Array", "Highlight", "Iterator", "Temporal", "cancelIdleCallback", "navigation", "requestIdleCallback", "scheduler"],
} as const satisfies Record<string, readonly string[]>;

/** Runs in the page, before anything of the page's own. */
function takeOut(later: Readonly<Record<string, readonly string[]>>) {
  for (const [place, names] of Object.entries(later)) {
    const home = place.split(".").reduce<object | undefined>((at, name) => at && Reflect.get(at, name), globalThis);
    if (home)
      for (const name of names) {
        Reflect.deleteProperty(home, name);
        if (name in home) throw new Error(`${place}.${name} stayed`);
      }
  }
}

/** Every page of either reader, by its path in routes.ts, layouts opened up. */
const pathsOf = (routes: readonly RouteConfigEntry[]): string[] =>
  routes.flatMap((route) => (route.children ? pathsOf(route.children) : route.path && route.path !== "*" ? [route.path] : []));

let demo: Web, web: Web, browser: Browser, older: BrowserContext, newest: BrowserContext;
before(async () => {
  demo = await startDemo();
  // As released: each address from the reader that serves it.
  web = await startWeb(demo.origin, { impl: "", release: "older-browsers" });
  browser = await chromium.launch({ executablePath: browserExecutable() });
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await isolateBrowser(context, [web.origin]);
    return context;
  };
  [older, newest] = await Promise.all([open(), open()]);
  await older.addInitScript(takeOut, LATER);
});
after(async () => {
  await browser?.close();
  await web?.stop();
  await demo?.stop();
});

/** An address opened, React in charge of the page, and what the page reads by itself given its time. */
async function opened(context: BrowserContext, address: string) {
  const page = await context.newPage(),
    errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  assert.equal((await page.goto(`${web.origin}${address}`))?.status(), 200);
  await page.waitForFunction(() => Object.keys(document.documentElement).some((key) => key.startsWith("__reactFiber")));
  await page.waitForTimeout(500);
  return { page, errors };
}
/** What a page says but for its figures: some count up, some tell how long ago. */
const says = async (page: Page) => (await page.locator("body").innerText()).replace(/[\d\s]+/g, " ");

/** The first address of a kind that another page links to. */
async function linked(from: string, to: RegExp) {
  const found = (await (await fetch(`${web.origin}${from}`)).text()).match(new RegExp(`href="(${to.source})["?#]`))?.[1];
  assert.ok(found, `${from} links to no ${to.source}`);
  return found;
}
/** Which one a page about one thing is opened for; null where the demo has nothing to show. */
async function examples(): Promise<Record<string, string | null>> {
  const item = await linked("/all", /\/items\/[^"/?#]+/),
    story = await linked("/", /\/story\/[^"/?#]+/);
  return {
    "en?/items/:id": item,
    "en?/items/:id/original": `${item}/original`,
    "en?/story/:id": story,
    "en?/story/:publicId": story,
    "en?/policies/rules/:id": await linked("/policies/rules", /\/policies\/rules\/[^"/?#]+/),
    "en?/policies/:id": await linked("/policies/all", /\/policies\/(?!rules|all|reports)[^"/?#]+/),
    "en?/country/:code": "/country/AR",
    "en?/topics/:slug": await linked("/topics", /\/topics\/[^"/?#]+/),
    "en?/topics/:slug/page/:page": null,
    "en?/daily/:key": await linked("/daily/archive", /\/daily\/\d[^"/?#]+/),
    "en?/weekly": null,
    "en?/weekly/:key": null,
    "en?/monthly": null,
    "en?/monthly/:key": null,
    "en?/policies/:id/history": null,
    "en?/policies/reports": null,
    "en?/policies/reports/:id": null,
    "en?/policy-threads/:id": null,
  };
}

test("on the oldest browsers the pages are built for, every page says what it says on the newest", { timeout: 240_000, concurrency: 3 }, async (t) => {
  const example = await examples(),
    addresses = new Set<string>();
  for (const path of [...pathsOf(rewrittenReaderRoutes), ...pathsOf(oldReaderRoutes)]) {
    const address = path in example ? example[path] : path.replace(/^en\?/, "") || "/";
    assert.ok(!address?.includes(":"), `say in examples() which address opens ${path}`);
    if (address) addresses.add(address).add(`/en${address === "/" ? "" : address}`);
  }
  await Promise.all(
    [...addresses].map((address) =>
      t.test(address, async () => {
        const [old, now] = await Promise.all([opened(older, address), opened(newest, address)]);
        await expect.poll(async () => (await says(old.page)) === (await says(now.page)), { message: await says(old.page), timeout: 10_000 }).toBe(true);
        assert.deepEqual(old.errors, []);
        await Promise.all([old.page.close(), now.page.close()]);
      }),
    ),
  );
});
