// Published dates on list pages: a date without a zone is read in the source's offset, whatever zone
// the server runs in (Docker runs in UTC; run this file with TZ=UTC and TZ=Asia/Shanghai to see both).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLooseDate, sourcePublishedAt } from "@amp/backend/sources/published-at";

const iso = (v: string, offset?: string) => parseLooseDate(v, offset)?.toISOString() ?? null;

test("a date and time without a zone is in the source's offset, not the server's", () => {
  assert.equal(iso("2026-09-26 10:00"), "2026-09-26T02:00:00.000Z");
  assert.equal(iso("2026-09-26T10:00:00"), "2026-09-26T02:00:00.000Z");
  assert.equal(iso("2026/09/26 10:00"), "2026-09-26T02:00:00.000Z");
  assert.equal(iso("2026年9月26日 10:00"), "2026-09-26T02:00:00.000Z");
  assert.equal(iso("2026-09-26 10:00", "-07:00"), "2026-09-26T17:00:00.000Z");
});

test("a bare date is midnight in the source's offset; an ISO date alone stays UTC midnight", () => {
  assert.equal(iso("2026/09/26"), "2026-09-25T16:00:00.000Z");
  assert.equal(iso("2026年9月26日"), "2026-09-25T16:00:00.000Z");
  assert.equal(iso("Sep 26, 2026"), "2026-09-25T16:00:00.000Z");
  assert.equal(iso("2026-09-26"), "2026-09-26T00:00:00.000Z");
  assert.equal(iso("September 26th, 2026", "+00:00"), "2026-09-26T00:00:00.000Z");
});

test("a date that carries its zone keeps it", () => {
  assert.equal(iso("2026-09-26T10:00:00Z"), "2026-09-26T10:00:00.000Z");
  assert.equal(iso("2026-09-26T10:00:00.000+09:00"), "2026-09-26T01:00:00.000Z");
  assert.equal(iso("Sat, 26 Sep 2026 10:00:00 GMT"), "2026-09-26T10:00:00.000Z");
  assert.equal(iso("Sat, 26 Sep 2026 10:00:00 +0200", "-07:00"), "2026-09-26T08:00:00.000Z");
});

test("no date at all is null", () => {
  assert.equal(iso(""), null);
  assert.equal(iso("yesterday"), null);
});

test("at joins a source date and its clock in the legacy offset adapter", () => {
  assert.equal(iso("Sep 26, 2026 at 10:30"), "2026-09-26T02:30:00.000Z");
  assert.equal(iso("2026-09-26 at 10:30", "-07:00"), "2026-09-26T17:30:00.000Z");
});

test("the published time kept for a parsed source date: its instant; a date alone the start of that day in the source's offset", () => {
  const day = (raw: string, localDate: string, offset?: string) =>
    sourcePublishedAt({ raw, utc: null, local_date: localDate, local_time: null }, offset)?.toISOString() ?? null;
  const timed = { raw: "2026-09-26 10:00", utc: "2026-09-26T02:00:00Z", local_date: "2026-09-26", local_time: "10:00" };
  assert.equal(sourcePublishedAt(timed)?.toISOString(), "2026-09-26T02:00:00.000Z");
  assert.equal(day("2026/09/26", "2026-09-26"), "2026-09-25T16:00:00.000Z", "a date alone: the start of that day in Beijing");
  assert.equal(day("2026-09-26", "2026-09-26"), "2026-09-25T16:00:00.000Z", "an ISO date alone too, not UTC midnight (Beijing 08:00)");
  assert.equal(day("2026年9月26日", "2026-09-26", "-07:00"), "2026-09-26T07:00:00.000Z");
  assert.equal(day("2026-09-26 10:00", "2026-09-26"), "2026-09-25T16:00:00.000Z", "an unconfirmed clock keeps only the calendar day");
  assert.equal(day("2026-09-26 10:00", "2026-09-26", "-07:00"), "2026-09-26T17:00:00.000Z");
  assert.equal(day("2026-09-26 10:00", "2026-09-27"), "2026-09-26T16:00:00.000Z", "a time read onto another day falls back to the stated day's start");
  assert.equal(sourcePublishedAt({ raw: "", utc: null, local_date: null, local_time: null }), null);
  assert.equal(sourcePublishedAt(null), null);
});
