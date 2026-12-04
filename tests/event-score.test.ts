// Event-level 精选 (TASK-0788, packages/backend/src/pipeline/selection/event-score.ts): one line for every event, the
// strongest report or the mean of the two strongest sources, a bonus for coverage by several sources, and no
// dependence on row order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coverage, EVENT_RULE_START, type EventReport, eventScore } from "../packages/backend/src/pipeline/selection/event-score.ts";

const at = (h: number) => new Date(Date.UTC(2026, 11, 1) + h * 3_600_000);
const report = (articleId: string, participant: string, score: number | null, hour = 0): EventReport => ({
  articleId,
  participant,
  score,
  firstPublicAt: at(hour),
});

test("the strongest report decides, one line for every event, and an unscored event is never picked", () => {
  // Three reports each short of the media line of 66, from three sources within a day: a real miss of the current rule.
  const lithium = [report("a", "s1", 57.3, 0), report("b", "s2", 63, 3), report("c", "s3", 64, 20)];
  const s = eventScore(lithium, EVENT_RULE_START);
  assert.deepEqual(s, { base: 64, sources: 3, bonus: 2, score: 66, selected: true });
  assert.equal(eventScore(lithium, { ...EVENT_RULE_START, bonus: 0 }).selected, true, "64 is over the one line of 62");
  assert.equal(eventScore(lithium, { ...EVENT_RULE_START, bonus: 0, threshold: 65 }).selected, false);
  assert.deepEqual(eventScore([report("x", "s1", null)], EVENT_RULE_START), { base: null, sources: 0, bonus: 0, score: null, selected: false });
  assert.deepEqual(eventScore([], EVENT_RULE_START).selected, false);
});

test("top-two takes the two strongest different sources, so one source cannot average with itself", () => {
  const rule = { ...EVENT_RULE_START, aggregate: "top-two" as const, bonus: 0 };
  assert.equal(eventScore([report("a", "s1", 70), report("b", "s1", 68), report("c", "s2", 60)], rule).base, 65);
  assert.equal(eventScore([report("a", "s1", 70)], rule).base, 70, "a single report stands for itself");
  assert.equal(eventScore([report("a", "s1", 63.3), report("b", "s2", 60)], rule).base, 61.7, "one decimal");
});

test("coverage counts different sources over the floor within the window of the first such report", () => {
  const rule = { bonusFloor: 45, bonusWindowHours: 48 };
  assert.equal(coverage([report("a", "s1", 50, 0), report("b", "s1", 60, 1), report("c", "s2", 46, 47)], rule), 2, "one source counts once");
  assert.equal(coverage([report("a", "s1", 50, 0), report("b", "s2", 60, 49)], rule), 1, "outside the window");
  assert.equal(coverage([report("a", "s1", 30, 0), report("b", "s2", 44, 1), report("c", "s3", 45, 2)], rule), 1, "noise does not count");
  assert.equal(coverage([{ articleId: "a", participant: "s1", score: 70, firstPublicAt: null }], rule), 0, "never shown");
});

test("the decision does not depend on the order reports come in", () => {
  const reports = [report("a", "s1", 61), report("b", "s2", 61), report("c", "s3", 58, 5), report("d", "s1", 40)];
  for (const aggregate of ["best", "top-two"] as const) {
    const rule = { ...EVENT_RULE_START, aggregate };
    assert.deepEqual(eventScore(reports, rule), eventScore([...reports].reverse(), rule));
  }
});
