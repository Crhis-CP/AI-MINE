import { test } from "node:test";
import assert from "node:assert/strict";
import { NewsGroupingDiagnostic } from "../../packages/contracts/src/http/private.ts";

test("missing grouping fields never become confirmation", () => {
  assert.equal(NewsGroupingDiagnostic.safeParse({}).success, false);
  const pending = NewsGroupingDiagnostic.parse({
    materialRevision: 3,
    inputRevision: null,
    status: "pending",
    selectionCandidate: null,
    addsValue: null,
    reason: null,
    receiptId: null,
    error: null,
  });
  assert.equal(pending.addsValue, null);
  assert.equal(NewsGroupingDiagnostic.safeParse({ ...pending, status: "complete" }).success, false);
  assert.equal(NewsGroupingDiagnostic.safeParse({ ...pending, status: "complete", inputRevision: 2 }).success, false);
  assert.equal(
    NewsGroupingDiagnostic.safeParse({ ...pending, status: "complete", inputRevision: 3, addsValue: false, reason: "重复报道，无新增信息" }).success,
    true,
  );
});
