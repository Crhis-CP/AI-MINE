// TASK-0941: the trend chart on the rewritten /metals draws what was published and nothing else (Owner 2026-12-08:
// “这个图一定要做的很准”). Every published period is one place on the line, at its own date and its own value; a period
// longer than a day is a flat stretch; nothing is smoothed, closed up or invented; what the pointer reads is the
// published digits. Pure functions, no build, no server.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  between,
  type ChartFrame,
  chartGeometry,
  nearestMark,
  priceText,
  rangeStats,
  timeTicks,
  type TrendPoint,
  trendPoints,
  trendRanges,
  trendScale,
  trendWindow,
  valueTicks,
} from "../reader/metals/quotes.ts";

const FRAME: ChartFrame = { width: 640, height: 280, top: 16, bottom: 8, left: 0, right: 6 };
const INNER = { width: FRAME.width - FRAME.left - FRAME.right, height: FRAME.height - FRAME.top - FRAME.bottom };

const day = (date: string, value: string): TrendPoint => ({ start: date, end: date, label: date, raw: value, value: Number(value) });
const span = (start: string, end: string, value: string): TrendPoint => ({ start, end, label: `${start}/${end}`, raw: value, value: Number(value) });
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86400_000;

/** The path as the browser reads it: every place the pen goes, in order. */
function vertices(d: string): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (const [, command, numbers] of d.matchAll(/([MLHV])([^MLHVZ]*)/g)) {
    const values = numbers!.trim().split(/\s+/).map(Number);
    const last = out.at(-1);
    if (command === "H") out.push({ x: values[0]!, y: last!.y });
    else if (command === "V") out.push({ x: last!.x, y: values[0]! });
    else out.push({ x: values[0]!, y: values[1]! });
  }
  return out;
}
/** The value a height on the chart stands for. */
const valueAt = (y: number, scale: { min: number; max: number }) => scale.min + (1 - (y - FRAME.top) / INNER.height) * (scale.max - scale.min);
/** Path numbers carry two decimals: half a hundredth of a pixel, in value. */
const tolerance = (scale: { min: number; max: number }) => ((scale.max - scale.min) / INNER.height) * 0.0051;

// Two working weeks of a daily price with a weekend and a three-day pause in between, a spike and a repeat.
const DAILY = [
  day("2026-11-02", "12480.50"),
  day("2026-11-03", "12512.00"),
  day("2026-11-04", "12499.25"),
  day("2026-11-05", "13950.00"),
  day("2026-11-06", "12501.75"),
  day("2026-11-09", "12501.75"),
  day("2026-11-10", "12390.00"),
  day("2026-11-13", "12405.50"),
];

test("a daily price: one vertex per published day, at that day and that value, joined by straight lines only", () => {
  const geometry = chartGeometry(DAILY, FRAME);
  assert.equal(geometry.stepped, false);
  assert.doesNotMatch(geometry.line, /[CSQTAcsqta]/, "no curve: nothing is drawn between two published prices but the straight join");
  const drawn = vertices(geometry.line);
  assert.equal(drawn.length, DAILY.length, "as many places as published prices");
  const scale = { min: geometry.min, max: geometry.max };
  const t0 = dayNumber(DAILY[0]!.end),
    t1 = dayNumber(DAILY.at(-1)!.end);
  drawn.forEach((vertex, index) => {
    const point = DAILY[index]!;
    assert.ok(
      Math.abs(valueAt(vertex.y, scale) - point.value) <= tolerance(scale),
      `${point.label}: drawn at ${valueAt(vertex.y, scale)}, published ${point.raw}`,
    );
    const expected = FRAME.left + (INNER.width * (dayNumber(point.end) - t0)) / (t1 - t0);
    assert.ok(Math.abs(vertex.x - expected) <= 0.0051, `${point.label} sits at its calendar date`);
    assert.deepEqual([geometry.marks[index]!.x, geometry.marks[index]!.from], [expected, expected]);
  });
  // A weekend is three days wide, a working day one: time is not closed up.
  const step = drawn[1]!.x - drawn[0]!.x;
  assert.ok(Math.abs(drawn[5]!.x - drawn[4]!.x - step * 3) < 0.05);
  assert.ok(Math.abs(drawn[7]!.x - drawn[6]!.x - step * 3) < 0.05);
  // Two equal prices are at one height; the highest is the highest place and the lowest the lowest.
  assert.equal(drawn[4]!.y, drawn[5]!.y);
  assert.equal(Math.min(...drawn.map((v) => v.y)), drawn[3]!.y);
  assert.equal(Math.max(...drawn.map((v) => v.y)), drawn[6]!.y);
  for (const vertex of drawn)
    assert.ok(vertex.y >= FRAME.top && vertex.y <= FRAME.height - FRAME.bottom && vertex.x >= 0 && vertex.x <= FRAME.width - FRAME.right);
  // The fill is the same line closed down to the floor.
  assert.ok(geometry.area.startsWith(geometry.line));
  assert.deepEqual(vertices(geometry.area).slice(-2), [
    { x: drawn.at(-1)!.x, y: FRAME.height - FRAME.bottom },
    { x: drawn[0]!.x, y: FRAME.height - FRAME.bottom },
  ]);
});

// Ten-day and monthly prices are one value for the whole period, with one period never published.
const PERIODS = [
  span("2026-09-21", "2026-09-30", "51229.8"),
  span("2026-10-11", "2026-10-20", "45100.0"),
  span("2026-10-21", "2026-10-31", "44000.5"),
  span("2026-11-01", "2026-11-10", "43304.2"),
  span("2026-11-11", "2026-11-20", "42860.0"),
  span("2026-11-21", "2026-11-30", "41917.6"),
];

test("a period price: a flat stretch from the period's first day to its last, at the period's value", () => {
  const geometry = chartGeometry(PERIODS, FRAME);
  assert.equal(geometry.stepped, true);
  const drawn = vertices(geometry.line);
  assert.equal(drawn.length, PERIODS.length * 2, "each period is its start and its end");
  const scale = { min: geometry.min, max: geometry.max };
  const t0 = dayNumber(PERIODS[0]!.start),
    t1 = dayNumber(PERIODS.at(-1)!.end);
  const xOf = (iso: string) => (INNER.width * (dayNumber(iso) - t0)) / (t1 - t0);
  PERIODS.forEach((period, index) => {
    const [from, to] = [drawn[index * 2]!, drawn[index * 2 + 1]!];
    assert.equal(from.y, to.y, `${period.label} is flat`);
    assert.ok(Math.abs(valueAt(from.y, scale) - period.value) <= tolerance(scale), `${period.label} at its value`);
    assert.ok(Math.abs(from.x - xOf(period.start)) <= 0.0051 && Math.abs(to.x - xOf(period.end)) <= 0.0051, `${period.label} over its own days`);
  });
  // The period that was never published stays a gap in time: the join across it is longer than a stretch.
  assert.ok(drawn[2]!.x - drawn[1]!.x > drawn[1]!.x - drawn[0]!.x);
  assert.equal(drawn[0]!.x, 0);
  assert.ok(Math.abs(drawn.at(-1)!.x - INNER.width) <= 0.0051);
});

test("the pointer reads the period it is over, and the reading is the published digits", () => {
  for (const points of [DAILY, PERIODS]) {
    const { marks } = chartGeometry(points, FRAME);
    marks.forEach((mark, index) => {
      // A repeat of the same place cannot happen: dates are distinct, so every period can be reached.
      assert.equal(nearestMark(marks, (mark.from + mark.x) / 2), index);
      assert.equal(nearestMark(marks, mark.x), index);
    });
    assert.equal(nearestMark(marks, -50), 0);
    assert.equal(nearestMark(marks, 5000), points.length - 1);
  }
  // Between two days the nearer one answers.
  const { marks } = chartGeometry(DAILY, FRAME);
  assert.equal(nearestMark(marks, marks[0]!.x + (marks[1]!.x - marks[0]!.x) * 0.4), 0);
  assert.equal(nearestMark(marks, marks[0]!.x + (marks[1]!.x - marks[0]!.x) * 0.6), 1);
  // What is read out is the published string with separators, never a rounded number.
  assert.equal(priceText("12480.50", null), "12,480.50");
  assert.equal(priceText("51229.8", null), "51,229.8");
  assert.equal(priceText("0.0730", null), "0.0730");
  assert.equal(priceText("1234567", null), "1,234,567");
  assert.equal(priceText("3782.9512", 2), "3,782.95");
});

test("the scale: a small move is not blown up to fill the chart, and guide lines are round values inside it", () => {
  const calm = trendScale([100, 100.2, 100.1]);
  assert.ok(calm.max - calm.min >= 100 * 0.04, "at least four percent of the level tall");
  assert.ok(calm.min < 100 && calm.max > 100.2);
  const wide = trendScale([100, 150]);
  assert.ok(wide.min < 100 && wide.max > 150 && wide.max - wide.min < 60);
  assert.deepEqual(trendScale([42, 42]), { min: 42 - 42 * 0.02 * 1.08, max: 42 + 42 * 0.02 * 1.08 });
  for (const [min, max] of [
    [11_000, 15_200],
    [41.2, 47.9],
    [0.0612, 0.0791],
    [3_400, 5_500],
    [1_190_000, 1_310_000],
  ] as const) {
    const ticks = valueTicks(min, max);
    assert.ok(ticks.length >= 2 && ticks.length <= 6, `${min}–${max}: ${ticks.map((t) => t.text).join(" ")}`);
    for (const tick of ticks) {
      assert.ok(tick.value > min && tick.value < max);
      assert.equal(Number(tick.text.replaceAll(",", "")), tick.value, "the label is the value of its line");
    }
    const steps = ticks.slice(1).map((tick, index) => Number((tick.value - ticks[index]!.value).toPrecision(10)));
    assert.equal(new Set(steps).size, 1, "evenly spaced");
  }
  assert.deepEqual(valueTicks(5, 5), []);
});

test("going over from one window to another, every period travels to where the other has it", () => {
  for (const points of [DAILY, PERIODS]) {
    const [all, few] = [chartGeometry(points, FRAME), chartGeometry(points.slice(-3), FRAME)];
    for (const [from, to, shift, other] of [
      [few, all, points.length - 3, points.slice(-3)],
      [all, few, 3 - points.length, points],
    ] as const) {
      const [a, , , d, e, f] = between(other, from, to);
      from.marks.forEach((mark, index) => {
        const there = to.marks[index + shift];
        if (!there) return;
        assert.ok(Math.abs(a * mark.x + e - there.x) < 1e-6 && Math.abs(d * mark.y + f - there.y) < 1e-6, `${other[index]!.label}`);
      });
    }
  }
});

test("ranges and their summary come from the same published periods", () => {
  const year = Array.from({ length: 370 }, (_, index) => {
    const date = new Date(Date.UTC(2025, 11, 1) + index * 86400_000).toISOString().slice(0, 10);
    return day(date, (1000 + ((index * 37) % 211) - index * 0.5).toFixed(2));
  });
  const last = year.at(-1)!;
  for (const [range, days] of [
    ["1m", 31],
    ["3m", 93],
    ["1y", 366],
  ] as const) {
    const shown = trendWindow(year, days);
    assert.equal(shown.at(-1), last, `${range} ends on the latest period`);
    assert.ok(shown.length === days + 1 && shown.every((point) => dayNumber(last.end) - dayNumber(point.end) <= days));
    const stats = rangeStats(shown);
    assert.equal(stats.high.value, Math.max(...shown.map((point) => point.value)));
    assert.equal(stats.low.value, Math.min(...shown.map((point) => point.value)));
    assert.deepEqual([stats.first, stats.last], [shown[0], last]);
    const percent = ((last.value - shown[0]!.value) / shown[0]!.value) * 100;
    assert.equal(stats.change!.text, `${percent < 0 ? "−" : "+"}${Math.abs(percent).toFixed(1)}%`);
    assert.equal(stats.change!.direction, percent < 0 ? "down" : "up");
  }
  assert.deepEqual(
    trendRanges(year).map((range) => range.key),
    ["1m", "3m", "1y"],
  );
  // A range that would show nothing more than the one before it is not offered; fewer than two periods offers none.
  assert.deepEqual(
    trendRanges(PERIODS).map((range) => range.key),
    ["1m", "3m"],
  );
  assert.deepEqual(
    trendRanges(DAILY.slice(0, 5)).map((range) => range.key),
    ["1m"],
  );
  assert.deepEqual(trendRanges(DAILY.slice(0, 1)), []);
  assert.equal(rangeStats([day("2026-11-02", "100.04"), day("2026-11-03", "100.00")]).change!.text, "0.0%");
  assert.equal(rangeStats(DAILY.slice(0, 1)).change, null);
});

test("history that is not all numbers draws nothing instead of a guessed line; time labels stay on the axis", () => {
  const quote = (history: Array<{ value: string }>) =>
    ({
      history: history.map((point, index) => ({ value: point.value, period: { start: `2026-11-0${index + 1}`, end: `2026-11-0${index + 1}`, label: "x" } })),
    }) as never;
  assert.deepEqual(trendPoints(quote([{ value: "1" }, { value: "n/a" }])), []);
  assert.deepEqual(trendPoints({ history: undefined } as never), []);
  assert.equal(trendPoints(quote([{ value: "1.50" }, { value: "2" }]))[0]!.raw, "1.50");
  for (const points of [DAILY, PERIODS]) {
    const geometry = chartGeometry(points, FRAME);
    const ticks = timeTicks(points, geometry);
    assert.ok(ticks.length >= 2 && ticks.length <= 6);
    for (const tick of ticks) assert.ok(tick.x >= 0 && tick.x <= FRAME.width);
    assert.ok("index" in ticks[0]! && ticks[0]!.index === 0 && "index" in ticks.at(-1)! && (ticks.at(-1) as { index: number }).index === points.length - 1);
  }
  const months = Array.from({ length: 200 }, (_, index) =>
    day(new Date(Date.UTC(2026, 4, 20) + index * 86400_000).toISOString().slice(0, 10), String(100 + index)),
  );
  const geometry = chartGeometry(months, FRAME);
  const ticks = timeTicks(months, geometry);
  assert.deepEqual(
    ticks.map((tick) => ("month" in tick ? tick.month : null)),
    [6, 8, 10, 12],
  );
  assert.equal(ticks[0]!.x, geometry.xOf("2026-06-01"));
});
