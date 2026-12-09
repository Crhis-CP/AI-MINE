// What the rewritten About page (TASK-0943) works out from the public figures before it draws anything: how many
// pieces of news one bead stands for, how many beads each hour gets and how many of them are gold, and the names
// shown as being followed. The drawing is checked on the built page (reader-about.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { BEAD_UNITS, beadUnit, count, type Hour, hourColumns, sourceNames } from "../reader/about/hours.ts";

const day = (collected: number[], selected: number[] = []): Hour[] =>
  Array.from({ length: 24 }, (_, index) => ({
    start: new Date(Date.UTC(2026, 11, 7, index)).toISOString(),
    collected: collected[index] ?? 0,
    selected: selected[index] ?? 0,
  }));

test("one bead is one piece of news until an hour would not fit, then the next round size that fits", () => {
  assert.equal(beadUnit(day([])), 1, "a day with nothing");
  assert.equal(beadUnit(day([24])), 1);
  assert.equal(beadUnit(day([25])), 2);
  assert.equal(beadUnit(day([48, 3])), 2);
  assert.equal(beadUnit(day([49])), 5);
  assert.equal(beadUnit(day([0, 240])), 10);
  assert.equal(beadUnit(day([241])), 20);
  assert.equal(beadUnit(day([3], [60])), 5, "picks count towards the busiest hour too");
  assert.equal(beadUnit(day([12]), 6), 2, "a shorter card takes fewer beads");
  assert.equal(beadUnit(day([10_000_000])), BEAD_UNITS.at(-1), "beyond the last size the last size stands");
  for (const busiest of [1, 7, 24, 25, 99, 480, 1840, 23_999, 240_000]) assert.ok(busiest / beadUnit(day([busiest])) <= 24, `${busiest} fits in 24 beads`);
});

test("an hour's beads are its count in units: none for nothing, at least one for anything, gold for its picks", () => {
  const hours = day([0, 1, 4, 5, 14, 15, 240, 0, 3], [0, 0, 0, 1, 0, 30, 12, 2, 3]);
  const columns = hourColumns(hours, 10);
  assert.deepEqual(
    columns.slice(0, 9).map((column) => [column.beads, column.gold]),
    [
      [0, 0], // nothing found, nothing picked
      [1, 0], // one piece is still a bead
      [1, 0],
      [1, 1], // 5 rounds to one bead, and the hour's pick makes it gold
      [1, 0],
      [3, 3], // 15 rounds to 2 beads, 30 picks to 3: never more gold than beads, so the column grows
      [24, 1],
      [1, 1], // a pick in an hour that found nothing (found earlier, picked now) still shows
      [1, 1],
    ],
  );
  assert.ok(columns.slice(9).every((column) => column.beads === 0 && column.gold === 0));
  // The counts themselves pass through untouched and in order: the page labels each column with them.
  assert.deepEqual(
    columns.map((column) => [column.start, column.collected, column.selected]),
    hours.map((hour) => [hour.start, hour.collected, hour.selected]),
  );
  // One piece to a bead: the beads are the counts.
  const exact = hourColumns(day([0, 1, 7, 24], [0, 1, 2, 0]), 1);
  assert.deepEqual(
    exact.slice(0, 4).map((column) => [column.beads, column.gold]),
    [
      [0, 0],
      [1, 1],
      [7, 2],
      [24, 0],
    ],
  );
});

test("the names being followed: each source's own name once, short enough for a chip, in the order given", () => {
  const names = sourceNames([
    { name: "合成矿业报 · 要闻" },
    { name: "Synthetic Metals · 官方动态" },
    { name: "合成矿业报 · 公告" },
    { name: "合成部门—规章" },
    { name: "Plain Weekly" },
    { name: "  " },
    { name: "一二三四五六七八九十一二三四五六七八九 · 太长" },
    { name: "Exactly Eighteen Ch" },
    { name: "Exactly Eighteen C" },
  ]);
  assert.deepEqual(names, ["合成矿业报", "Synthetic Metals", "合成部门", "Plain Weekly", "Exactly Eighteen C"]);
  assert.deepEqual(sourceNames([]), []);
  assert.deepEqual(sourceNames([{ name: "一二三四五六" }], 5), []);
});

test("figures are whole numbers with separators, the same in both languages", () => {
  assert.equal(count(0), "0");
  assert.equal(count(442), "442");
  assert.equal(count(16422), "16,422");
  assert.equal(count(1264208), "1,264,208");
});
