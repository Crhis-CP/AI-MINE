import assert from "node:assert/strict";
import { test } from "node:test";
import { TopicPage, TopicDirectory } from "@amp/contracts/http/public";
import { AdminNavigationCounts, ReceiptReconciliationResponse } from "@amp/contracts/http/private";

const topic = {
  slug: "synthetic",
  name: "合成矿业主题",
  group: "project",
  definition: "只用于契约测试",
  total: 0,
  recent: 0,
  indexable: false,
  latestAt: null,
  basis: "all",
};
test("topic pages, admin runs and navigation counts have exactly their own fields", () => {
  const page = { topic: { ...topic, related: [] }, items: [], page: 1, pageCount: 1 };
  assert.deepEqual(TopicPage.parse(page), page);
  assert.deepEqual(TopicDirectory.parse({ topics: [topic] }), { topics: [topic] });
  assert.equal(TopicPage.safeParse({ ...page, privateBody: "not part of the public page" }).success, false);
  const runs = { receipts: { counts: {}, issues: [] }, deliveries: [] };
  assert.deepEqual(ReceiptReconciliationResponse.parse(runs), runs);
  const counts = { feedback: 0, sources: 3, runs: 1 };
  assert.deepEqual(AdminNavigationCounts.parse(counts), counts);
  for (const value of [-1, null, "unknown"]) assert.equal(AdminNavigationCounts.safeParse({ ...counts, sources: value }).success, false);
});
