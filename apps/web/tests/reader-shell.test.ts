// The site's navigation (reader/shell/nav.ts): what stands in the header, the tabs and the menus, and what is lit where.
import assert from "node:assert/strict";
import { test } from "node:test";
import { basePath, fill, localizedPath, navLabel, otherLanguagePath, scopeLabel, tabLabel } from "../reader/i18n/locale.ts";
import { CONTENT_NAV, hidesTabBar, MORE_NAV, NEWS_SCOPES, newsScopeOf, PHONE_MORE_NAV, TABS, tabIsActive, TRACKING } from "../reader/shell/nav.ts";

const names = (entries: ReadonlyArray<{ to: string }>) => entries.map((entry) => entry.to);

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

test("资讯 is the picks, every update and the hot ranking: one switch", () => {
  assert.deepEqual(
    NEWS_SCOPES.map((scope) => [scope, scopeLabel(scope, "zh"), scopeLabel(scope, "en")]),
    [
      ["/", "精选", "Picks"],
      ["/all", "全部", "All"],
      ["/hot", "热点榜", "Trending"],
    ],
  );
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

test("one tab is lit on the pages of its section, in both languages; reading pages have no tab bar", () => {
  const lit: Record<string, string | null> = {
    "/": "/",
    "/all": "/",
    "/hot": "/",
    "/daily": "/daily",
    "/daily/2026-12-01": "/daily",
    "/weekly/2026-W48": "/daily",
    "/monthly/2026-11": "/daily",
    "/policies": "/policies",
    "/policies/reports": "/policies",
    "/policy-threads/x": "/policies",
    "/metals": "/metals",
    "/starred": "/starred",
    "/topics": null,
    "/items/abc": null,
    "/about": null,
    "/no-such-page": null,
  };
  for (const [path, tab] of Object.entries(lit))
    for (const address of [path, localizedPath(path, "en")])
      assert.deepEqual(names(TABS.filter((entry) => tabIsActive(entry, address))), tab ? [tab] : [], address);
  const bare = ["/items/abc", "/story/abc", "/daily/2026-12-01", "/weekly/2026-W48", "/monthly/2026-11", "/policies/abc"];
  for (const path of [...Object.keys(lit), ...bare])
    for (const address of [path, localizedPath(path, "en")]) assert.equal(hidesTabBar(address), bare.includes(path), address);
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
