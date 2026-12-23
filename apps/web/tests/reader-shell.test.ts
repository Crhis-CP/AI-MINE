// The rewritten reader's shell (TASK-0793) lists the same sections as the old shell, lights the same tab on every
// address and leaves out the tab bar on the same pages. The old navigation is assembled from the installed web
// modules, so it is loaded through Vite; a section a module adds to the old reader shows up here as a failure until
// reader/shell/nav.ts has it too. Delete the comparison with the old shell when the old reader is deleted.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { zh } from "../app/i18n/zh.ts";
import { en } from "../app/i18n/en.ts";
import { basePath, fill, localizedPath, navLabel, otherLanguagePath, scopeLabel, tabLabel } from "../reader/i18n/locale.ts";
import { CONTENT_NAV, hidesTabBar, MORE_NAV, NEWS_SCOPES, newsScopeOf, PHONE_MORE_NAV, TABS, tabIsActive, TRACKING } from "../reader/shell/nav.ts";

const file = (value: string) => fileURLToPath(new URL(value, import.meta.url));
const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
after(() => server.close());
type OldEntry = { to: string; label: string; end?: boolean; activePaths?: string[] };
const old = (await server.ssrLoadModule(file("../app/components/shell/nav.ts"))) as {
  CONTENT_NAV: OldEntry[];
  MORE_NAV: Array<{ title: string; items: OldEntry[] }>;
  PHONE_MORE: OldEntry[];
  TABBAR: OldEntry[];
  TRACKING: OldEntry;
  NEWS_SCOPES: readonly string[];
  tabIsActive: (item: OldEntry, path: string) => boolean;
};

const ADDRESSES = [
  "/",
  "/all",
  "/all?q=lithium",
  "/hot",
  "/hot/copper",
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

const names = (entries: ReadonlyArray<{ to: string }>) => entries.map((entry) => entry.to);

test("the header row, the 更多 menu and the tab bar list the old shell's sections in its order, with its names", () => {
  const more = old.MORE_NAV.flatMap((section) => section.items);
  assert.deepEqual(names(CONTENT_NAV), names(old.CONTENT_NAV));
  assert.deepEqual(names(MORE_NAV), names(more));
  assert.deepEqual(names(PHONE_MORE_NAV), names([...old.PHONE_MORE, ...more]));
  assert.deepEqual(names(TABS), names(old.TABBAR));
  assert.equal(TRACKING.to, old.TRACKING.to);
  for (const entry of [...CONTENT_NAV, ...MORE_NAV, ...TABS]) {
    assert.equal(navLabel(entry.to, "zh"), zh.nav[entry.to], entry.to);
    assert.equal(navLabel(entry.to, "en"), en.nav[entry.to], entry.to);
  }
  for (const entry of TABS) {
    assert.equal(tabLabel(entry.to, "zh"), zh.tabs[entry.to] ?? zh.nav[entry.to], `${entry.to} under its icon`);
    assert.equal(tabLabel(entry.to, "en"), en.tabs[entry.to] ?? en.nav[entry.to], `${entry.to} under its icon`);
  }
});

test("five sections stand in the header and five tabs on phones; 追踪 ends the header and the tabs (TASK-0946, TASK-1043)", () => {
  assert.deepEqual(
    CONTENT_NAV.map((entry) => navLabel(entry.to, "zh")),
    ["资讯", "法律法规", "日报", "金属价格", "分类"],
  );
  assert.deepEqual(
    TABS.map((entry) => tabLabel(entry.to, "zh")),
    ["资讯", "法律法规", "日报", "金属价格", "追踪"],
  );
  assert.ok(!names([...CONTENT_NAV, ...MORE_NAV]).includes(TRACKING.to), "one entry for 追踪 on a desktop, at the end of the header");
  // Every page that had an entry of its own is still one press away: on a desktop from the header row, its end, the menu and
  // the switch inside 资讯; on a phone from the tabs, the menu in the top row and the same switch.
  const everything = ["/", "/all", "/hot", "/daily", "/policies", "/topics", "/starred", "/metals", "/agent", "/about", "/changelog", "/feedback", "/more"];
  assert.deepEqual([...new Set([...names([...CONTENT_NAV, TRACKING, ...MORE_NAV]), ...NEWS_SCOPES])].sort(), [...everything].sort());
  assert.deepEqual([...new Set([...names([...TABS, ...PHONE_MORE_NAV]), ...NEWS_SCOPES])].sort(), [...everything].sort());
  assert.equal(names([...TABS, ...PHONE_MORE_NAV]).length, new Set(names([...TABS, ...PHONE_MORE_NAV])).size, "no page is in the tabs and the menu both");
});

test("资讯 is the picks, every update and the hot ranking: one switch, named as in the old shell", () => {
  assert.deepEqual([...NEWS_SCOPES], [...old.NEWS_SCOPES]);
  for (const scope of NEWS_SCOPES) {
    assert.equal(scopeLabel(scope, "zh"), zh.shell.scopes[scope], scope);
    assert.equal(scopeLabel(scope, "en"), en.shell.scopes[scope], scope);
  }
  assert.deepEqual(["/", "/en", "/all", "/en/all", "/hot", "/en/hot", "/daily", "/allx", "/topics"].map(newsScopeOf), [
    "/",
    "/",
    "/all",
    "/all",
    "/hot",
    "/hot",
    null,
    null,
    null,
  ]);
  const news = CONTENT_NAV[0]!;
  for (const path of ["/", "/en", "/all", "/en/all", "/hot", "/en/hot"]) assert.ok(tabIsActive(news, path), path);
  for (const path of ["/daily", "/policies", "/starred", "/items/a"]) assert.ok(!tabIsActive(news, path), path);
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
  // The header lights its sections by the same rule, and the menus their entries; 分类 and 追踪 are lit on their own pages only.
  const entries = [...old.CONTENT_NAV, ...old.MORE_NAV.flatMap((section) => section.items)];
  for (const entry of [...CONTENT_NAV, ...MORE_NAV]) {
    const tab = entries.find((item) => item.to === entry.to)!;
    for (const address of ADDRESSES)
      assert.equal(tabIsActive(entry, address.split("?")[0]!), old.tabIsActive(tab, address.split("?")[0]!), `${entry.to} on ${address}`);
  }
  assert.deepEqual([tabIsActive(TRACKING, "/starred"), tabIsActive(TRACKING, "/en/starred"), tabIsActive(TRACKING, "/")], [true, true, false]);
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
