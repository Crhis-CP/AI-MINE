// 本周重要法规 (TASK-0924): the week a document belongs to and the order the policy home lists a week in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Policy, PolicyCard, PolicyListQuery } from "@amp/contracts/http/public";
import { importanceRank, inPolicyWeek } from "../modules/policy/backend/week.ts";

const base = (() => {
  const p = Policy.parse(JSON.parse(readFileSync(new URL("./fixtures/policy-public/complete.json", import.meta.url), "utf8")));
  return PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((k) => [k, p[k as keyof typeof p]])));
})();
type Card = typeof base;
const day = (date: string | null) => ({ ...base.sort_time!, raw: date ?? "", local_date: date, label: date ?? "", beijing_date: date });
/** A card published on `published` (null: unknown) and first shown on the site at `shown` (UTC instant). */
const card = (published: string | null, shown: string, extra: Partial<Card> = {}): Card => ({
  ...base,
  sort_time: published ? day(published) : null,
  sort_kind: published ? "published" : null,
  published_time: day(published),
  first_public_at: { ...base.first_public_at, utc: shown },
  ...extra,
});

test("a week holds what was published in it and what was first shown in it with an earlier or unknown date", () => {
  // 2026-W50 is Monday 2026-12-07 to Sunday 2026-12-13 (Beijing).
  assert.equal(inPolicyWeek(card("2026-12-07", "2026-12-08T02:00:00Z"), "2026-W50"), true, "published on Monday");
  assert.equal(inPolicyWeek(card("2026-12-13", "2026-12-14T02:00:00Z"), "2026-W50"), true, "published on Sunday, shown later");
  assert.equal(inPolicyWeek(card("2026-11-20", "2026-12-09T02:00:00Z"), "2026-W50"), true, "older document first shown this week");
  assert.equal(inPolicyWeek(card(null, "2026-12-09T02:00:00Z"), "2026-W50"), true, "unknown date, first shown this week");
  // Sunday 2026-12-06 23:30 Beijing is 15:30 UTC: the previous week.
  assert.equal(inPolicyWeek(card("2026-11-20", "2026-12-06T15:30:00Z"), "2026-W50"), false, "shown last Sunday night, Beijing time");
  assert.equal(inPolicyWeek(card("2026-11-20", "2026-12-06T16:30:00Z"), "2026-W50"), true, "shown Monday 00:30 Beijing time");
  assert.equal(inPolicyWeek(card("2026-12-14", "2026-12-09T02:00:00Z"), "2026-W50"), false, "a later publication date belongs to its own week");
  assert.equal(inPolicyWeek(card("2026-12-01", "2026-12-02T02:00:00Z"), "2026-W50"), false, "last week's document");
  // A source time with a clock is read on the Beijing calendar, as the weekly report reads it: Sunday 23:30 in Buenos
  // Aires (UTC−3) is Monday 10:30 in Beijing.
  const clocked = (local: string, utc: string) => ({
    ...day(local),
    precision: "minute" as const,
    local_time: "23:30",
    timezone: "America/Argentina/Buenos_Aires",
    utc,
  });
  const sundayNight = card("2026-12-06", "2026-12-07T03:00:00Z", { sort_time: clocked("2026-12-06", "2026-12-07T02:30:00Z") });
  assert.equal(inPolicyWeek(sundayNight, "2026-W50"), true, "Sunday night in Buenos Aires is Monday in Beijing");
  assert.equal(inPolicyWeek(sundayNight, "2026-W49"), false);
  assert.equal(
    inPolicyWeek(card("2026-11-20", "2026-12-09T02:00:00Z", { first_public_basis: "unknown" }), "2026-W50"),
    false,
    "an imported document's first public time is not known",
  );
});

test("importance orders AI judgements first; documents not judged yet sit between 3 and 2, national laws first", () => {
  const country = base.jurisdictions,
    province = [...country, { code: "AR-A", label: "萨尔塔省", kind: "subdivision" as const, parent: "AR" }];
  const law = { code: "law" as const, label: "法律" },
    notice = { code: "notice" as const, label: "通知" };
  const ranks = {
    five: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { importance: 5 })),
    three: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { importance: 3 })),
    nationalLaw: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { importance: null, jurisdictions: country, nature: law })),
    provincialLaw: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { importance: undefined, jurisdictions: province, nature: law })),
    provincialNotice: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { jurisdictions: province, nature: notice })),
    two: importanceRank(card("2026-12-07", "2026-12-08T02:00:00Z", { importance: 2 })),
  };
  const order = Object.entries(ranks)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
  assert.deepEqual(order, ["five", "three", "nationalLaw", "provincialLaw", "provincialNotice", "two"]);
});

test("the list query takes a valid ISO week and the importance order only", () => {
  assert.equal(PolicyListQuery.safeParse({ week: "2026-W50", order: "importance" }).success, true);
  assert.equal(PolicyListQuery.safeParse({ week: "2026-W54" }).success, false);
  assert.equal(PolicyListQuery.safeParse({ week: "2026-50" }).success, false);
  assert.equal(PolicyListQuery.safeParse({ order: "score" }).success, false);
});
