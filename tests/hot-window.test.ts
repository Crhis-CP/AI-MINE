// The hot list's window (TASK-0642, Owner 2026-11-13): 72 hours every day, and every qualified event listed.
// Until then the window was 48 hours, 72 only on Beijing Saturday to Monday (TASK-0599), and the list stopped at 10.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HOT_MAX_ENTRIES, HOT_RULE_VERSION } from "../packages/backend/src/events/hot.ts";
import { HEAT_WINDOW_HOURS } from "../packages/backend/src/events/heat-rule.ts";

test("the hot window is 72 hours", () => {
  assert.equal(HEAT_WINDOW_HOURS, 72);
});

test("the rule version names the 72-hour window, the uncapped list and the TASK-0931/0932 rules", () => {
  assert.equal(HOT_RULE_VERSION, "heat-v6-72h-halflife24h-all-trend-net-of-decay-wire-is-issuer");
  assert.ok(HOT_MAX_ENTRIES >= 50, "the list is bounded only against runaway data");
});
