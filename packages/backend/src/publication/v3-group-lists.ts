// TASK-0798: the three lists the reading page opens beside the reading, as /api/v3 reads. Each is the same read the
// old page makes on /api/site (loadGroupReports, loadReportGroupReports, loadStoryFollowups) with the item page's
// own filters (none: every channel, every category, all reports), renamed to v3 fields. No new query.
import type { z } from "zod";
import type { V3FactReportsQuery, V3ReportGroupReportsQuery } from "@amp/contracts/http/v3";
import type { GroupReport } from "@amp/contracts/site";
import { decodeCursor, encodeCursor, InvalidCursorError } from "../lib/cursor.ts";
import { loadGroupReports } from "./groups.ts";
import { loadReportGroupReports } from "./report-group-reading.ts";
import { loadStoryFollowups } from "./followups.ts";
import { v3Envelope } from "./v3.ts";
import { V3ReadError } from "./v3-error.ts";
import { v3ListFilters } from "./v3-lists.ts";

const NO_FILTERS = { channel: "all", category: null, tag: null, topic: null, topicTags: null, scope: "all" } as const;
const CURSOR = "v3-group";
type Query = z.infer<typeof V3FactReportsQuery> | z.infer<typeof V3ReportGroupReportsQuery>;
/**
 * The filters of the list the group was opened from (TASK-0905), as the site group reads take them. None given is the
 * reading page's read: every channel, every category, all reports. An absent scope reads as "all" in both group reads.
 */
const listFilters = async (q: Query) => ({ ...NO_FILTERS, ...(await v3ListFilters(q)), scope: ("scope" in q && q.scope) || "all" });

/** The list's own cursor and the revision it was read at travel together, bound to the group they page. */
function readCursor(kind: "fact" | "report-group", id: string, cursor: string | undefined) {
  if (!cursor) return { cursor: null, revision: null };
  const value = decodeCursor<{ k?: unknown; g?: unknown; c?: unknown; r?: unknown }>(CURSOR, cursor);
  if (value.k !== kind || value.g !== id || typeof value.c !== "string" || typeof value.r !== "string")
    throw new InvalidCursorError("cursor belongs to another list");
  return { cursor: value.c, revision: value.r };
}
const nextCursor = (kind: "fact" | "report-group", id: string, cursor: string | null, revision: string) =>
  cursor ? encodeCursor(CURSOR, { k: kind, g: id, c: cursor, r: revision }) : null;

const report = (r: GroupReport) => ({
  id: r.id,
  title: r.title,
  guide: r.summary,
  publisher: { id: r.source.id, name: r.source.name, first_party: r.source.firstParty },
  source_kind: r.source.kind,
  published_time: r.sourceTime ?? null,
  timeline_at: r.timelineAt,
  original_url: r.originalUrl,
  featured: r.selected,
});
const changed = () => new V3ReadError(409, "group_changed", "这组报道已更新，请重新读取第一页");

export async function v3FactReports(id: string, q: z.infer<typeof V3FactReportsQuery>, now = new Date()) {
  const page = readCursor("fact", id, q.cursor);
  const result = await loadGroupReports({ factPublicId: id, ...(await listFilters(q)), cursor: page.cursor, take: q.limit, revision: page.revision }, now);
  if (result.kind === "not_found") return null;
  if (result.kind === "changed") throw changed();
  const body = result.body;
  return {
    ...(await v3Envelope(now)),
    group_id: id,
    revision: body.revision,
    reports: body.reports.map(report),
    next_cursor: nextCursor("fact", id, body.nextCursor, body.revision),
  };
}

export async function v3ReportGroupReports(id: string, q: z.infer<typeof V3ReportGroupReportsQuery>, now = new Date()) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const page = readCursor("report-group", id, q.cursor);
  const result = await loadReportGroupReports(
    {
      ...(await listFilters(q)),
      readingGroups: "reports-v1",
      reportGroupId: id,
      q: q.q ?? null,
      tab: q.tab ?? "time",
      cursor: page.cursor,
      take: q.limit,
      revision: page.revision,
    },
    now,
  );
  if (result.kind === "not_found") return null;
  if (result.kind === "changed") throw changed();
  const body = result.body;
  return {
    ...(await v3Envelope(now)),
    group_id: id,
    revision: body.revision,
    reports: body.reports.map(report),
    next_cursor: nextCursor("report-group", id, body.nextCursor, body.revision),
  };
}

export async function v3StoryFollowups(id: string, now = new Date()) {
  const result = await loadStoryFollowups(id);
  if (!result) return null;
  return {
    ...(await v3Envelope(now)),
    story_id: id,
    items: result.items.map((f) => ({
      fact_id: f.factId,
      item: {
        id: f.representative.id,
        title: f.representative.title,
        guide: f.representative.summary ?? null,
        publisher_name: f.representative.source.name,
        timeline_at: f.representative.timelineAt,
        published_time: f.representative.sourceTime ?? null,
      },
    })),
    more: result.more,
  };
}
