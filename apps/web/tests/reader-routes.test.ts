// The cutover guard (DEC-79, plan 3.10): the public host may serve the rewritten reader by default only once it has
// every page the release script and the post-release smoke check open. Both lists are read from those files, so a
// page added there is checked here without a second copy. No build, no server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import { matchRoutes, type RouteObject } from "react-router";
import { isApiOwned } from "@amp/contracts/http-policy";
import oldReaderRoutes from "../app/routes.ts";
import {
  DEFAULT_READER_IMPL,
  leavesBuild,
  NEW_READER_PAGES,
  pagesSentBack,
  pagesServed,
  type READER_PAGES,
  readerBuildFor,
  readerPageOf,
  readerRouting,
} from "../reader-impl.ts";
import rewrittenReaderRoutes from "../reader/routes.ts";

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");

/** The pages deploy/production-release.sh requires a 200 for after it activates a release. */
function releaseProbes(): string[] {
  const loop = read("deploy/production-release.sh").match(/^for page in ([^;\n]+); do\n\s*code=\$\(curl/m);
  assert.ok(loop, "release probe loop not found in deploy/production-release.sh");
  return loop[1]!.trim().split(/\s+/);
}

/** The pages scripts/smoke.ts opens after every release. */
function smokePages(): string[] {
  const list = read("scripts/smoke.ts").match(/^const PAGES = \[([\s\S]*?)\];/m);
  assert.ok(list, "page list not found in scripts/smoke.ts");
  return [...list[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

const toRouteObjects = (entries: readonly RouteConfigEntry[]): RouteObject[] =>
  entries.map((entry) => ({ path: entry.path, children: entry.children && toRouteObjects(entry.children) }));

/** True when a page route, not the catch-all 404, answers the address. */
function served(routes: readonly RouteConfigEntry[], address: string): boolean {
  const matches = matchRoutes(toRouteObjects(routes), address);
  return !!matches && matches.at(-1)!.route.path !== "*";
}

const pages = () => [...new Set([...releaseProbes(), ...smokePages()])].filter((page) => !isApiOwned(page));

test("both fixed page lists are read; the old reader serves every page on them", () => {
  const probes = releaseProbes();
  assert.ok(probes.includes("/") && probes.includes("/api/site/content-version"), probes.join(" "));
  assert.ok(smokePages().length >= 10);
  for (const page of pages()) assert.ok(served(oldReaderRoutes, page), `old reader lacks ${page}`);
  assert.equal(served(oldReaderRoutes, "/no-such-page"), false);
});

test("the rewritten reader becomes the default only once it serves every page the release and smoke checks open", () => {
  const missing = pages().filter((page) => !served(rewrittenReaderRoutes, page));
  if (DEFAULT_READER_IMPL === "new") assert.deepEqual(missing, [], "the rewritten reader lacks pages the release opens");
  // Today the rewrite has only its home page: the guard has something to refuse.
  else assert.ok(missing.length > 0 && !missing.includes("/"), missing.join(" "));
});

// Page by page (TASK-0791): which build answers an address, and which presses leave a build as whole-document loads.
const SAMPLE: Record<keyof typeof READER_PAGES, string> = {
  item: "/items/abc123",
  home: "/",
  all: "/all",
  policies: "/policies",
  rules: "/policies/rules",
  ruleset: "/policies/rules/ar-rigi",
  documents: "/policies/all",
  policy: "/policies/abc",
  metals: "/metals",
  agent: "/agent",
  about: "/about",
  starred: "/starred",
  topics: "/topics",
  story: "/story/abc",
};
/** Pages the old reader never had (TASK-1071): sent back to it, their addresses are not found. */
const REWRITE_ONLY: ReadonlySet<string> = new Set(["rules", "ruleset", "documents"]);

test("every switchable page is a page of both readers once listed, and answers only its own addresses", () => {
  for (const [page, address] of Object.entries(SAMPLE)) {
    assert.equal(readerPageOf(address), page);
    if (address === "/") continue; // the home page's own spellings are below
    assert.equal(readerPageOf(`/en${address}`), page);
    assert.equal(readerPageOf(`${address}/`), page);
    assert.equal(readerPageOf(`${address}.data`), page, "a page's single-fetch data goes where its page goes");
    if (!REWRITE_ONLY.has(page)) assert.ok(served(oldReaderRoutes, address), `old reader lacks ${address}`);
  }
  // An article's original reading belongs to the article page (TASK-0901).
  for (const address of ["/items/abc123/original", "/en/items/abc123/original/", "/items/abc123/original.data"])
    assert.equal(readerPageOf(address), "item", address);
  // The home page (TASK-0908): with or without /en and a final slash, and its single-fetch data.
  for (const address of ["/", "/en", "/en/", "/_.data", "/en.data"]) assert.equal(readerPageOf(address), "home", address);
  // The laws (TASK-1071): the reports and the pages under a document are not rewritten.
  for (const address of ["/policies", "/en/policies/", "/policies.data"]) assert.equal(readerPageOf(address), "policies", address);
  for (const address of [
    "//",
    "/enx",
    "/allx",
    "/all/x",
    "/metalsx",
    "/metals/copper",
    "/agentx",
    "/agent/x",
    "/aboutx",
    "/starredx",
    "/starred/all",
    "/topicsx",
    "/topics/copper",
    "/en/topics/copper/page/2",
    "/about/us",
    "/items",
    "/items/abc123/other",
    "/items/abc123/original/x",
    "/story",
    "/story/abc/x",
    "/en/hot",
    "/policies/abc/x",
    "/policies/reports",
    "/en/policies/reports/2026-W50",
    "/policies/rules/ar-rigi/x",
    "/policies/all/x",
    "/policiesx",
  ])
    assert.equal(readerPageOf(address), null, address);
  for (const page of NEW_READER_PAGES) assert.ok(served(rewrittenReaderRoutes, SAMPLE[page]), `the rewrite does not route ${page} yet`);
  // 金属价格 (TASK-0941) is written and routed but not switched yet: unset READER_IMPL still answers it from the old reader.
  assert.equal(readerBuildFor("/metals", "pages"), NEW_READER_PAGES.includes("metals") ? "new" : "old");
  assert.equal(readerBuildFor("/en/metals.data", "new"), "new");
  // 关于 (TASK-0943) likewise: written and routed, switched by a card of its own.
  assert.equal(readerBuildFor("/about", "pages"), NEW_READER_PAGES.includes("about") ? "new" : "old");
  assert.equal(readerBuildFor("/en/about.data", "new"), "new");
  // 收藏 (TASK-0944) likewise.
  assert.equal(readerBuildFor("/starred", "pages"), NEW_READER_PAGES.includes("starred") ? "new" : "old");
  assert.equal(readerBuildFor("/en/starred.data", "new"), "new");
  // 分类 (TASK-0945) likewise; a topic's own page stays with the old reader whatever the directory does.
  assert.equal(readerBuildFor("/topics", "pages"), NEW_READER_PAGES.includes("topics") ? "new" : "old");
  assert.equal(readerBuildFor("/en/topics.data", "new"), "new");
  assert.equal(readerBuildFor("/topics/copper", "pages"), "old");
  // Every address of a switchable page is one the rewrite routes, so switching it never sends a reader to a 404.
  for (const address of [
    "/items/abc123",
    "/items/abc123/original",
    "/en/items/abc123",
    "/en/items/abc123/original",
    "/",
    "/en",
    "/all",
    "/en/all",
    "/policies",
    "/en/policies",
    "/policies/abc",
    "/en/policies/abc",
    "/metals",
    "/en/metals",
    "/agent",
    "/en/agent",
    "/about",
    "/en/about",
    "/starred",
    "/en/starred",
    "/topics",
    "/en/topics",
    "/story/abc",
    "/en/story/abc",
  ]) {
    assert.ok(served(rewrittenReaderRoutes, address), `the rewrite does not route ${address}`);
    assert.ok(served(oldReaderRoutes, address), `the old reader does not route ${address}`);
  }
  for (const page of REWRITE_ONLY)
    for (const address of [SAMPLE[page as keyof typeof SAMPLE], `/en${SAMPLE[page as keyof typeof SAMPLE]}`])
      assert.ok(served(rewrittenReaderRoutes, address), `the rewrite does not route ${address}`);
});

test("READER_IMPL unset switches only the listed pages; old and new are whole-site; an unreadable value is reported", () => {
  assert.equal(readerRouting({}), DEFAULT_READER_IMPL === "new" ? "new" : "pages");
  assert.equal(readerRouting({ READER_IMPL: " " }), readerRouting({}));
  assert.equal(readerRouting({ READER_IMPL: "old" }), "old");
  assert.equal(readerRouting({ READER_IMPL: "new" }), "new");
  assert.equal(readerRouting({ READER_IMPL: "newest" }), null);
  // One page, or a few, sent back by name (TASK-1043): the rest stay as released, and a name that is no page is reported.
  assert.equal(readerRouting({ READER_IMPL: "old:story" }), "pages");
  assert.deepEqual(pagesSentBack({ READER_IMPL: "old:story" }), ["story"]);
  assert.deepEqual(pagesSentBack({ READER_IMPL: " old: home, story " }), ["home", "story"]);
  for (const value of [undefined, "", "old", "new", "newest"]) assert.deepEqual(pagesSentBack({ READER_IMPL: value }), [], String(value));
  for (const value of ["old:", "old:stories", "old:story,hot", "old:toString"]) {
    assert.equal(pagesSentBack({ READER_IMPL: value }), null, value);
    assert.equal(readerRouting({ READER_IMPL: value }), null, value);
  }
  assert.deepEqual(
    pagesServed(["story"]),
    NEW_READER_PAGES.filter((page) => page !== "story"),
  );
  assert.equal(readerBuildFor("/en/story/abc.data", "pages", pagesServed(["story"])), "old");
  assert.equal(readerBuildFor("/items/abc123", "pages", pagesServed(["story"])), "new");
  for (const address of ["/", "/items/abc123", "/items/abc123.data", "/hot"]) {
    assert.equal(readerBuildFor(address, "old", ["item"]), "old");
    assert.equal(readerBuildFor(address, "new", []), "new");
  }
  assert.equal(readerBuildFor("/items/abc123", "pages", ["item"]), "new");
  assert.equal(readerBuildFor("/en/items/abc123.data", "pages", ["item"]), "new");
  assert.equal(readerBuildFor("/items/abc123/original", "pages", ["item"]), "new");
  assert.equal(readerBuildFor("/", "pages", ["item"]), "old");
  assert.equal(readerBuildFor("/items/abc123", "pages", []), "old");
});

test("a press into the other build's page loads a whole document; refreshing the page being shown never does", () => {
  const listed = (address: string) => readerBuildFor(address, "pages") === "new";
  for (const [from, to] of [
    ["/", "/hot"],
    ["/", "/items/abc123"],
    ["/items/abc123", "/items/other"],
    ["/items/abc123", "/items/abc123/original"],
    ["/items/abc123", "/"],
  ] as const) {
    assert.equal(leavesBuild("old", from, to), listed(to), `old ${from} → ${to}`);
    assert.equal(leavesBuild("new", from, to), !listed(to), `new ${from} → ${to}`);
  }
  for (const build of ["old", "new"] as const) for (const at of ["/", "/items/abc123"]) assert.equal(leavesBuild(build, at, at), false);
  // A page sent back alone: the rewrite's client, told of it, loads it whole; so does the old client on its way to it.
  assert.equal(leavesBuild("new", "/", "/story/abc"), false);
  assert.equal(leavesBuild("new", "/", "/story/abc", pagesServed(["story"])), true);
  assert.equal(leavesBuild("old", "/hot", "/story/abc"), true);
});
