// The rewritten reader's shell (TASK-0793) lists the same sections as the old shell, lights the same tab on every
// address and leaves out the tab bar on the same pages. The old navigation is assembled from the installed web
// modules, so it is loaded through Vite; a section a module adds to the old reader shows up here as a failure until
// reader/shell/nav.ts has it too. Delete the comparison with the old shell when the old reader is deleted.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { zh } from "../app/i18n/zh.ts";
import { basePath, fill, localizedPath, navLabel, otherLanguagePath } from "../reader/i18n/locale.ts";
import { CONTENT_NAV, headerIsActive, hidesTabBar, MORE_NAV, MORE_PATHS, TABS, tabIsActive } from "../reader/shell/nav.ts";

const file = (value: string) => fileURLToPath(new URL(value, import.meta.url));
const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
after(() => server.close());
type OldEntry = { to: string; label: string; end?: boolean; activePaths?: string[] };
const old = (await server.ssrLoadModule(file("../app/components/shell/nav.ts"))) as {
  SIDEBAR: Array<{ title: string; items: OldEntry[] }>;
  TABBAR: OldEntry[];
  MORE_PATHS: string[];
  tabIsActive: (item: OldEntry, path: string) => boolean;
};

const ADDRESSES = [
  "/",
  "/all",
  "/all?q=lithium",
  "/hot",
  "/daily",
  "/daily/2026-12-01",
  "/daily/archive",
  "/weekly/2026-W48",
  "/monthly/2026-11",
  "/policies",
  "/policies/abc",
  "/policies/reports",
  "/policy-threads/x",
  "/topics",
  "/topics/lithium",
  "/starred",
  "/metals",
  "/more",
  "/agent",
  "/about",
  "/changelog",
  "/feedback",
  "/terms",
  "/privacy",
  "/items/abc",
  "/story/abc",
  "/country/AR",
  "/no-such-page",
];

test("the header row, the 更多 menu and the tab bar list the old shell's sections in its order, with its names", () => {
  const [content, ...rest] = old.SIDEBAR;
  assert.deepEqual(
    CONTENT_NAV.map((entry) => entry.to),
    content!.items.map((item) => item.to),
  );
  assert.deepEqual(
    MORE_NAV.map((entry) => entry.to),
    rest.flatMap((section) => section.items.map((item) => item.to)),
  );
  assert.deepEqual(
    TABS.map((entry) => entry.to),
    old.TABBAR.map((item) => item.to),
  );
  assert.deepEqual(new Set(MORE_PATHS), new Set(old.MORE_PATHS));
  for (const entry of [...CONTENT_NAV, ...MORE_NAV, ...TABS]) assert.equal(navLabel(entry.to, "zh"), zh.nav[entry.to], entry.to);
});

test("every tab is lit on the same addresses as before, in both languages; the tab bar is left out on the same pages", () => {
  const oldHides = (pathname: string) =>
    /^\/(?:items|story)\/|^\/(?:daily|weekly|monthly)\/(?!archive(?:\/|$))[^/]+$|^\/policies\/(?!reports(?:\?|$))/.test(pathname);
  for (const address of ADDRESSES) {
    const pathname = address.split("?")[0]!;
    for (const path of [pathname, localizedPath(pathname, "en")]) {
      for (const [i, tab] of TABS.entries()) assert.equal(tabIsActive(tab, path), old.tabIsActive(old.TABBAR[i]!, path), `${tab.to} on ${path}`);
      assert.equal(hidesTabBar(path), oldHides(pathname), path);
    }
  }
  // In the header 精选 is lit only on the home page; 全部动态 has its own entry.
  const picks = CONTENT_NAV[0]!;
  assert.deepEqual([headerIsActive(picks, "/"), headerIsActive(picks, "/en"), headerIsActive(picks, "/all")], [true, true, false]);
});

test("addresses keep their language; the language switch keeps the page and its query", () => {
  assert.deepEqual(
    ["/", "/all", "/feedback?from=%2Fitems%2Fa"].map((to) => localizedPath(to, "en")),
    ["/en", "/en/all", "/en/feedback?from=%2Fitems%2Fa"],
  );
  assert.deepEqual([basePath("/en"), basePath("/en/items/a"), basePath("/items/a"), basePath("/english")], ["/", "/items/a", "/items/a", "/english"]);
  assert.equal(otherLanguagePath("/items/a", "?x=1", "zh"), "/en/items/a?x=1");
  assert.equal(otherLanguagePath("/en/items/a", "?x=1", "en"), "/items/a?x=1");
  assert.equal(otherLanguagePath("/en", "", "en"), "/");
  assert.equal(fill("有 {count} 条", { count: 3 }), "有 3 条");
});
