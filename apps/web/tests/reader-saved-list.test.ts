// What the list of saved articles (TASK-0944) works out before it draws: which period a save belongs to by the
// reader's own calendar, the order within a period, the counts by kind, the hundred-at-a-time read, a regulation's
// readable title, a source's own name and how much of the ring is drawn. The page is checked in reader-saved.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backupName,
  batches,
  groupSaved,
  keyOf,
  kindCounts,
  kindOf,
  periodOf,
  policyName,
  ringOffset,
  type Saved,
  savedArticles,
  sourceName,
} from "../reader/saved/list.ts";

// Wednesday 2026-12-09, a quarter past three in the afternoon on the reader's device.
const NOW = new Date(2026, 11, 9, 15, 15);
const local = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const ref = (id: string, savedAt: string, type: Saved["type"] = "item"): Saved => ({ id, type, savedAt });

test("a save is of today, of the six days before, or earlier, by the device's own days", () => {
  assert.equal(periodOf(local(9, 15, 14), NOW), "today");
  assert.equal(periodOf(local(9, 0, 0), NOW), "today", "from the first minute of the day");
  assert.equal(periodOf(local(8, 23, 59), NOW), "week");
  assert.equal(periodOf(local(3, 0, 0), NOW), "week", "six days back, from its first minute");
  assert.equal(periodOf(local(2, 23, 59), NOW), "earlier");
  assert.equal(periodOf("2025-01-01T00:00:00.000Z", NOW), "earlier");
  assert.equal(periodOf(local(10, 9), NOW), "today", "a save from a device whose clock runs ahead");
  assert.equal(periodOf("not a time", NOW), "earlier");
});

test("the list is newest first under the periods that have something, and nothing is lost or repeated", () => {
  const refs = [
    ref("old", local(1)),
    ref("now", local(9, 15)),
    ref("monday", local(7), "policy"),
    ref("morning", local(9, 8), "policy"),
    ref("unreadable", "?"),
    ref("friday", local(4)),
  ];
  const groups = groupSaved(refs, NOW);
  assert.deepEqual(
    groups.map((group) => [group.period, group.refs.map((each) => each.id)]),
    [
      ["today", ["now", "morning"]],
      ["week", ["monday", "friday"]],
      ["earlier", ["old", "unreadable"]],
    ],
  );
  assert.deepEqual(groups.flatMap((group) => group.refs.map(keyOf)).sort(), refs.map(keyOf).sort());
  assert.deepEqual(
    groupSaved([ref("a", local(9, 10)), ref("b", local(9, 10))], NOW).map((group) => [group.period, group.refs.map((each) => each.id)]),
    [["today", ["a", "b"]]],
    "saves of the same moment keep their order, and empty periods are left out",
  );
  assert.deepEqual(groupSaved([], NOW), []);
});

test("kinds are counted, and an address names one of them or none", () => {
  const all = [ref("a", local(9)), { id: "b", type: "story" as const, savedAt: local(9) }, ref("c", local(9)), ref("d", local(9), "policy")];
  const articles = savedArticles(all);
  assert.deepEqual(
    articles.map((each) => each.id),
    ["a", "c", "d"],
    "the events are the tracking board's (TASK-1043)",
  );
  assert.deepEqual(kindCounts(articles), { item: 2, policy: 1 });
  assert.deepEqual(kindCounts([]), { item: 0, policy: 0 });
  assert.equal(kindOf("policy"), "policy");
  assert.equal(kindOf("item"), "item");
  for (const other of [null, "", "all", "saved", "story", "items"]) assert.equal(kindOf(other), null);
  assert.equal(keyOf({ type: "policy", id: "x1" }), "policy:x1");
});

test("the saved-items read takes a hundred identifiers at a time", () => {
  const ids = Array.from({ length: 250 }, (_, index) => `id${index}`);
  const parts = batches(ids);
  assert.deepEqual(
    parts.map((part) => part.length),
    [100, 100, 50],
  );
  assert.deepEqual(parts.flat(), ids);
  assert.deepEqual(batches([]), []);
  assert.deepEqual(batches(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
});

test("a regulation is named by its Chinese title, else its official title, without a part marker", () => {
  assert.equal(policyName({ title: "合成矿业法修正案", original_title: "Ley Sintética", instrument_number: "24.196" }), "合成矿业法修正案");
  assert.equal(policyName({ title: "文书 0839/2026", original_title: "RESOLUCIÓN 0839/2026", instrument_number: "0839/2026" }), "RESOLUCIÓN 0839/2026");
  assert.equal(policyName({ title: " ", original_title: "Decreto 12", instrument_number: null }), "Decreto 12");
  assert.equal(policyName({ title: "合成条例 - Parte 2/3", original_title: "Reglamento", instrument_number: null }), "合成条例");
  assert.equal(policyName({ title: "(P 1/2)", original_title: "x", instrument_number: null }), "(P 1/2)", "a title that is only a marker stays as it is");
});

test("a source is named without its section; the backup file carries the day; the ring shows the share used", () => {
  assert.equal(sourceName("合成矿业报 · 要闻"), "合成矿业报");
  assert.equal(sourceName("Infobae—矿业专题"), "Infobae");
  assert.equal(sourceName("Plain Weekly"), "Plain Weekly");
  assert.equal(sourceName(" · 要闻"), " · 要闻", "a name that would come out empty is left whole");
  assert.equal(backupName(new Date("2026-12-08T23:30:00Z")), "aimine-local-data-2026-12-08.json");
  const round = 100;
  assert.equal(ringOffset(0, 500, round), 100, "nothing saved draws nothing");
  assert.equal(ringOffset(1, 500, round), 97, "anything saved draws a visible sliver");
  assert.equal(ringOffset(250, 500, round), 50);
  assert.equal(ringOffset(500, 500, round), 0);
  assert.equal(ringOffset(620, 500, round), 0, "more than the limit (kept from before the limit) is a full ring");
});
