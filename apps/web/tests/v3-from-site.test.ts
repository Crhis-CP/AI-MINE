// The tests' stand-in for the public v3 detail (v3-from-site.ts, TASK-0904) says what the backend says: for each
// article the backend itself wrote (fixtures/reader-item, tests/reader-item-fixtures.test.ts), the detail made from
// the site's answer equals the backend's v3 answer in every field the reading page shows.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { v3FeedFromSite, v3FromSite } from "./v3-from-site.ts";

// The envelope, the reading blocks (empty under every source's permission) and the dictionary lists are the
// backend's own reads; the reading page shows none of them.
const NOT_SHOWN = new Set(["content_version", "generated_at", "reading_zh", "reading_original", "times", "jurisdictions", "minerals", "ai_metadata"]);

test("the stand-in v3 detail equals the backend's for every recorded article", () => {
  const dir = new URL("./fixtures/reader-item/", import.meta.url);
  const files = readdirSync(dir).filter((name) => name.startsWith("fx-") && name.endsWith(".json"));
  assert.ok(files.length >= 6, files.join(","));
  for (const name of files) {
    const recorded = JSON.parse(readFileSync(new URL(name, dir), "utf8")) as { site: Record<string, unknown>; v3: Record<string, unknown> };
    const made = v3FromSite(recorded.site) as Record<string, unknown>;
    // The site's summary carries the source excerpt where a report has no guide (TASK-0911), and the stand-in cannot
    // tell the two apart: it answers that text as the guide. Real v3 keeps it apart (tests/public-v3-reader-fields).
    const v3 =
      recorded.v3.guide === "" && recorded.v3.source_excerpt ? { ...recorded.v3, guide: recorded.v3.source_excerpt, source_excerpt: null } : recorded.v3;
    for (const key of Object.keys(v3)) if (!NOT_SHOWN.has(key)) assert.deepEqual(made[key], v3[key], `${name} ${key}`);
  }
});

test("the stand-in v3 list equals the backend's for every recorded list (TASK-0907)", () => {
  const lists = JSON.parse(readFileSync(new URL("./fixtures/reader-feed/lists.json", import.meta.url), "utf8")) as Record<
    string,
    { site: Record<string, unknown>; v3: Record<string, unknown> }
  >;
  for (const [name, { site, v3 }] of Object.entries(lists)) {
    const made = v3FeedFromSite(site) as Record<string, unknown>;
    for (const key of ["cards", "page", "page_count", "total", "today_count", "report_total", "facets"]) assert.deepEqual(made[key], v3[key], `${name} ${key}`);
  }
});
