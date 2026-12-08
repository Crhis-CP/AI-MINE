// The ledger of past fixes: every merged pull request that repaired a fault in product code, and the tests
// that now stand guard over that repair. Deleting or renaming a guard fails here until the ledger points at
// its successor, so a past fault cannot lose its test unnoticed. A fix adds its line in the same pull request.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

type Fix = { pr: number; merged: string; title: string; guards?: string[]; none?: string };
const ROOT = path.resolve(import.meta.dirname, "..");
const { fixes } = JSON.parse(readFileSync(path.join(ROOT, "tests/fix-ledger.json"), "utf8")) as { fixes: Fix[] };

test("the ledger lists each fix once, oldest first", () => {
  assert.ok(fixes.length >= 59);
  for (const [index, fix] of fixes.entries()) {
    assert.ok(Number.isInteger(fix.pr) && fix.pr > 0 && fix.title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(fix.merged), JSON.stringify(fix));
    if (index) assert.ok(fix.pr > fixes[index - 1]!.pr, `#${fix.pr} is out of order or listed twice`);
  }
});

test("every past fix is guarded by tests that still exist, or says why it has none", () => {
  for (const fix of fixes) {
    assert.notEqual(Boolean(fix.guards?.length), Boolean(fix.none?.trim()), `#${fix.pr} needs guards or a reason, not both`);
    for (const guard of fix.guards ?? []) {
      assert.match(guard, /^[\w./-]+(?:\.test\.tsx?|\.spec\.ts|\/test_\w+\.py)$/, `#${fix.pr}: ${guard} is not a test file`);
      assert.ok(existsSync(path.join(ROOT, guard)), `#${fix.pr}: its guard ${guard} is gone; point the ledger at the test that replaced it`);
    }
  }
});

test("a fix without a guard stays the exception", () => {
  const bare = fixes.filter((fix) => !fix.guards?.length).map((fix) => fix.pr);
  assert.deepEqual(bare, [36, 37, 251, 292, 426], "a new fix arrives with its test; an older one may only leave this list");
});
