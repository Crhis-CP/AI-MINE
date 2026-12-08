// TASK-0930: heat lines are drawn smooth (Owner 2026-12-08) without changing a value or inventing a peak.
import assert from "node:assert/strict";
import { test } from "node:test";
import { smoothLine } from "../app/features/hot/smooth.ts";

test("the smooth line passes through every hour and never overshoots between two of them", () => {
  // A saw: decay, a jump when a report arrives, decay again.
  const points = [10, 9.2, 8.5, 7.8, 15.6, 14.3, 13.1, 12, 12.4, 11.4].map((v, i) => [i * 10, 100 - v * 5] as const);
  const d = smoothLine(points);
  const segments = d
    .slice(d.indexOf("C"))
    .split("C")
    .filter(Boolean)
    .map((s) => s.trim().split(/\s+/).map(Number));
  assert.equal(segments.length, points.length - 1);
  segments.forEach(([, c1y, , c2y, x, y], i) => {
    assert.deepEqual([x, y], [points[i + 1]![0], Number(points[i + 1]![1].toFixed(1))], "ends on the next hour's value");
    const lo = Math.min(points[i]![1], points[i + 1]![1]),
      hi = Math.max(points[i]![1], points[i + 1]![1]);
    for (const c of [c1y!, c2y!]) assert.ok(c >= lo - 0.06 && c <= hi + 0.06, `segment ${i} stays between its two hours`);
  });
  assert.match(d, /^M0\.0 50\.0 C/);
});
