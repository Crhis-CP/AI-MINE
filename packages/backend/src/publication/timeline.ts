// Reports of the same fact share a card and its first appearance. New developments in the same
// story remain separate cards; changing the representative never brings an old fact back to today.
import {
  originalPostAdmissionCondition,
  categoryCondition,
  jurisdictionCondition,
  newsJurisdictionScope,
  channelCondition,
  tagCondition,
  topicCondition,
} from "./items.ts";
import { readMatcherValues } from "./mentions.ts";
import { loadReportGroupedPage } from "./report-group-reading.ts";
import type { TimelineResponse } from "@amp/contracts/site";
import { addCalendarMonths, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { sql } from "../db.ts";
import type { TimelineQuery } from "./timeline-facts.ts";

export async function loadTimeline(q: TimelineQuery): Promise<Omit<TimelineResponse, "hot" | "generatedAt"> & { total: number }> {
  q = { ...q, ...newsJurisdictionScope(q.jurisdiction) };
  const now = q.now ?? new Date(),
    scope = q.scope ?? "selected";
  const featuredSince = scope === "all" ? undefined : beijingMidnight(addCalendarMonths(beijingDate(now), -3));
  // The release deadline is independent of the page: read it alongside.
  const [{ cards, total, dayCounts, nextCursor }, refreshAt] = await Promise.all([
    loadReportGroupedPage({ ...q, scope, featuredSince }, now),
    nextRelease(q, now),
  ]);
  return {
    cards,
    total,
    dayCounts,
    nextCursor,
    refreshAt,
    filters: { channel: q.channel, category: q.category, tag: q.tag, topic: q.topic ?? null, ...(q.jurisdiction ? { jurisdiction: q.jurisdiction } : {}) },
  };
}

/** Earliest pending release in this scope; caches of this scope must expire by then. */
async function nextRelease(q: TimelineQuery, now: Date): Promise<string | null> {
  q = { ...q, ...newsJurisdictionScope(q.jurisdiction) };
  const matchers = readMatcherValues(
    q.tag,
    q.topicTags,
    q.jurisdictionCodes?.length ? q.jurisdictionCodes : q.jurisdiction ? [q.jurisdiction] : [],
    [],
    q.jurisdictionRecipe ?? newsJurisdictionScope(q.jurisdiction).jurisdictionRecipe,
  );
  const [row] = await sql<{ t: Date | null }[]>`
    SELECT min(p.visible_after) AS t FROM publications p
    WHERE p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND p.selected AND p.visible_after > ${now} ${channelCondition(q.channel)} ${categoryCondition(q.category)} ${tagCondition(matchers)} ${topicCondition(matchers)} ${jurisdictionCondition(q.jurisdiction ?? null, q.jurisdictionCodes, q.jurisdictionRecipe ?? "", matchers)}`;
  return row?.t ? row.t.toISOString() : null;
}
