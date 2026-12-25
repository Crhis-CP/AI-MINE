// The addresses the site must keep: every page the release script and the post-release smoke check open (both lists are
// read from those files, so a page added there is checked here without a second copy), and one address of every kind a
// reader, a search engine or a feed may hold. No build, no server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RouteConfigEntry } from "@react-router/dev/routes";
import { matchRoutes, type RouteObject } from "react-router";
import { isApiOwned } from "@amp/contracts/http-policy";
import routes from "../reader/routes.ts";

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
  entries.map((entry) => ({ path: entry.path, id: entry.id ?? entry.file, children: entry.children && toRouteObjects(entry.children) }));
const tree = toRouteObjects(routes);
/** The page that answers an address; null when only the 404 page does. */
function pageOf(address: string): string | null {
  const match = matchRoutes(tree, address)?.at(-1)?.route;
  return !match || match.path === "*" ? null : match.id!.replace(/^routes\/|\.tsx$/g, "");
}

test("every page the release and smoke checks open is a page of the site", () => {
  const probes = releaseProbes();
  assert.ok(probes.includes("/") && probes.includes("/api/site/content-version"), probes.join(" "));
  assert.ok(smokePages().length >= 10);
  for (const page of new Set([...probes, ...smokePages()])) if (!isApiOwned(page)) assert.ok(pageOf(page), page);
  assert.equal(pageOf("/no-such-page"), null);
});

test("every kind of address keeps its page, in Chinese and under /en", () => {
  const pages: Record<string, string> = {
    "/": "home",
    "/all": "all",
    "/hot": "hot",
    "/items/abc123": "item",
    "/items/abc123/original": "item-original",
    "/story/abc": "story",
    "/daily": "daily-latest",
    "/daily/archive": "daily-archive",
    "/daily/2026-12-01": "daily-detail",
    "/weekly": "weekly-latest",
    "/weekly/2026-W48": "weekly-detail",
    "/monthly": "monthly-latest",
    "/monthly/2026-11": "monthly-detail",
    "/policies": "laws",
    "/policies/rules": "rules",
    "/policies/rules/ar-rigi": "rule-set",
    "/policies/all": "documents",
    "/policies/abc": "law",
    "/policies/abc/history": "policy-history",
    "/policies/reports": "policy-reports",
    "/policies/reports/abc": "policy-report",
    "/policy-threads/abc": "policy-thread",
    "/topics": "topics",
    "/topics/lithium": "topic",
    "/topics/lithium/page/2": "topic-page",
    "/country/AR": "country",
    "/metals": "metals",
    "/starred": "starred",
    "/agent": "agent",
    "/about": "about",
    "/changelog": "changelog",
    "/feedback": "feedback",
    "/more": "more",
    "/terms": "terms",
    "/privacy": "privacy",
  };
  for (const [address, page] of Object.entries(pages)) {
    assert.equal(pageOf(address), page, address);
    assert.equal(pageOf(address === "/" ? "/en" : `/en${address}`), page, `/en${address}`);
  }
});
