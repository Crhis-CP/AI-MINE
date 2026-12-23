// The calendar puts a stated next step on a day only when its words are a date and nothing else (TASK-1043). The wordings
// are the ones the public site carried on 2026-12-22.
import assert from "node:assert/strict";
import { test } from "node:test";
import { milestoneDay } from "../packages/backend/src/events/milestone-day.ts";

const on = (start: string) => ({ start, end: null, by: false });
const by = (start: string) => ({ start, end: null, by: true });

test("a full date, a date without its year, a span and a deadline each name their day", () => {
  for (const [when, written, expected] of [
    ["2028年1月1日", "2026-12-04", on("2028-01-01")],
    ["2027年3月5日", "2026-12-11", on("2027-03-05")],
    ["12月22日", "2026-12-22", on("2026-12-22")],
    ["周二（12月22日）", "2026-12-22", on("2026-12-22")],
    ["1月10日（周日）", "2026-12-22", on("2027-01-10")],
    ["1月10日至15日", "2026-12-22", { start: "2027-01-10", end: "2027-01-15", by: false }],
    ["12月28日至1月3日", "2026-12-22", { start: "2026-12-28", end: "2027-01-03", by: false }],
    ["2026年12月31日至2027年6月30日", "2026-12-22", { start: "2026-12-31", end: "2027-06-30", by: false }],
    ["2027年6月30日前", "2026-12-22", by("2027-06-30")],
    ["最迟2028年3月1日", "2026-12-05", by("2028-03-01")],
    ["2027 年 1 月 1 日起", "2026-12-17", on("2027-01-01")],
    ["2027年3月底前", "2026-12-18", by("2027-03-31")],
    ["2月底前", "2026-12-11", by("2027-02-28")],
    ["2028年2月底", "2026-12-11", by("2028-02-29")],
  ] as const)
    assert.deepEqual(milestoneDay(when, written), expected, when);
});

test("a date without its year is the nearest one: recent days stay in this year, older ones are next year's", () => {
  assert.deepEqual(milestoneDay("11月20日", "2026-12-22"), on("2026-11-20"));
  assert.deepEqual(milestoneDay("10月1日", "2026-12-22"), on("2027-10-01"));
  assert.deepEqual(milestoneDay("1月2日", "2027-01-05"), on("2027-01-02"));
});

test("words that name no day, or qualify it, stay words", () => {
  for (const when of [
    "2027年",
    "12月",
    "7月",
    "2027年1月",
    "2027年3月前",
    "2027年8月前",
    "2030年前",
    "2027年第一季度",
    "2027年一季度",
    "2027 年第二季度",
    "2027年上半年",
    "2027年中",
    "2027年年中",
    "2027年初至2028年初",
    "2027财年下半年",
    "预计1月10日",
    "不早于1月10日",
    "1月10日左右",
    "1月10日后",
    "每月10日",
    "1月10日或15日",
    "1月10日、2月10日",
    "2027年13月1日",
    "2027年2月30日",
    "1月15日至10日",
    "mid-January 2027",
    "",
  ])
    assert.equal(milestoneDay(when, "2026-12-22"), null, when);
});
