import type { ReportGroupInfo, ReportGroupedTimelineCard, ReportGroupReportsResponse } from "@amp/contracts/site";
import type { PoolQuery } from "./pool.ts";
import { beijingDate } from "@amp/contracts/time";
import { sql, type Db } from "../db.ts";
import { readerAnchor } from "./source-time.ts";
import { queryBinding, decodeCursor, encodeCursor, InvalidCursorError } from "../lib/cursor.ts";
import { shortHash } from "../lib/ids.ts";
import { withSearchCapacity } from "./pool.ts";
import { fetchItemsByIds, publicTimeMetadata, toFeedItemSummary } from "./items.ts";
import { readReportReadingRows } from "./groups.ts";
import { pickRepresentative, type RepresentativeRow } from "./representative.ts";
import { loadTimelineFactGroups } from "./timeline.ts";
import { currentReportMemberships, timedReportMemberships } from "./report-groups.ts";
import { loadStoryProgress } from "./story-progress.ts";

export interface ReadingGroupQuery extends PoolQuery {
  scope?: "all" | "selected";
  featuredSince?: Date;
  cursor?: string | null;
  offset?: number;
  limit?: number;
  reportGroupId?: string;
  revision?: string | null;
  take?: number;
}
export interface ReadingRow extends RepresentativeRow {
  id: string;
  revision: number;
  source_id: string;
  sort_at: Date;
  fact_id: number | null;
  fact_public_id: string | null;
  own_fact: boolean;
  foldable: boolean;
  rel: number;
  tie: number;
}
interface Plan {
  key: string;
  anchor: number;
  members: ReadingRow[];
  representative: ReadingRow;
  reportGroup: ReportGroupInfo | null;
}

function reportInfo(id: string, members: ReadingRow[], representative: ReadingRow): ReportGroupInfo {
  return {
    id,
    memberIds: members.map((m) => m.id).sort(),
    reportCount: members.length,
    additionalSourceCount: new Set(members.filter((m) => m.source_id !== representative.source_id).map((m) => m.source_id)).size,
  };
}
async function plans(q: ReadingGroupQuery, now: Date, db: Db) {
  const rows = await readReportReadingRows(q, now, db),
    { members: membership, validUntil } = await timedReportMemberships(
      rows.map((r) => r.id),
      db,
      now,
    );
  const grouped = new Map<string, ReadingRow[]>();
  for (const row of rows) {
    const groupId = row.foldable && !row.own_fact ? membership.get(row.id)?.groupId : null;
    const key = groupId ? `r${groupId}` : row.foldable && row.own_fact && row.fact_id !== null ? `f${row.fact_id}` : `a${row.id}`;
    const members = grouped.get(key);
    if (members) members.push(row);
    else grouped.set(key, [row]);
  }
  const list: Plan[] = [...grouped].map(([key, members]) => {
    const representative = pickRepresentative(members);
    return {
      key,
      anchor: Math.min(...members.map((m) => m.sort_at.getTime())),
      members,
      representative,
      reportGroup: key.startsWith("r") && members.length > 1 ? reportInfo(key.slice(1), members, representative) : null,
    };
  });
  list.sort(
    (a, b) =>
      (q.q && q.tab === "relevance"
        ? Math.max(...b.members.map((m) => m.rel)) - Math.max(...a.members.map((m) => m.rel)) ||
          Math.max(...b.members.map((m) => m.tie)) - Math.max(...a.members.map((m) => m.tie))
        : 0) ||
      b.anchor - a.anchor ||
      b.key.localeCompare(a.key),
  );
  const revision = shortHash(list.map((g) => [g.key, ...g.members.map((m) => `${m.id}:${m.revision}`)].join(",")).join("|"), 16);
  return { list, revision, reportTotal: rows.length, validUntil };
}
type Plans = Awaited<ReturnType<typeof plans>>;

/**
 * Every list page, its later pages and the reports under a card read the whole grouped list of their scope; computing it
 * takes the full scope (all of 全部动态 on every request). A computed list is reused only for a request whose time falls
 * inside the list's validity: from the instant it was computed for, until the earliest of PLANS_TTL_MS later, the next
 * held pick's release, and the next instant a member's release or a source permission or grant expiry could change a
 * report group (timedReportMemberships); and only while the news read watermark (bumped in the same transaction as any
 * publication, report-group, source permission or withdrawal change) is the one it was computed under. Identical
 * requests arriving together share one computation under the same rule: a request that arrives after that computation's
 * validity ends computes its own. Reads with an explicit clock (tests, replays), searches and single-group reads are
 * computed each time.
 */
const PLANS_TTL_MS = 5_000;
const PLANS_MAX_ROWS = 300_000;
interface PlansEntry {
  /** The instant the list was computed for, and the first instant it may no longer hold. */
  from: number;
  until: number;
  version: string;
  rows: number;
  value: Plans;
}
const plansCache = new Map<string, PlansEntry>();
const plansPending = new Map<string, Promise<PlansEntry>>();
let plansCachedRows = 0;

function cacheablePlans(q: ReadingGroupQuery) {
  return q.now === undefined && !q.q?.trim() && !q.reportGroupId;
}

async function readWatermark(now: Date, db: Db): Promise<{ version: string; releaseAt: number }> {
  const [row] = await db<{ version: string | null; release_at: Date | null }[]>`
    SELECT (SELECT version::text FROM publication.read_watermarks WHERE lane='news') AS version,
      (SELECT min(p.visible_after) FROM publications p WHERE p.selected AND p.visibility='public' AND p.visible_after>${now}) AS release_at`;
  return { version: row?.version ?? "", releaseAt: row?.release_at ? row.release_at.getTime() : Number.POSITIVE_INFINITY };
}

function holds(entry: PlansEntry, version: string, at: number) {
  return entry.version === version && entry.from <= at && at < entry.until;
}

function storePlans(key: string, entry: PlansEntry) {
  const previous = plansCache.get(key);
  if (previous) {
    plansCache.delete(key);
    plansCachedRows -= previous.rows;
  }
  // Oldest first: a scope read again moves to the end.
  for (const [oldest, old] of plansCache) {
    if (plansCache.size < 50 && plansCachedRows + entry.rows <= PLANS_MAX_ROWS) break;
    plansCache.delete(oldest);
    plansCachedRows -= old.rows;
  }
  if (entry.rows > PLANS_MAX_ROWS) return;
  plansCache.set(key, entry);
  plansCachedRows += entry.rows;
}

async function sharedPlans(q: ReadingGroupQuery, now: Date, db: Db): Promise<Plans> {
  if (!cacheablePlans(q)) return plans(q, now, db);
  const { version, releaseAt } = await readWatermark(now, db);
  const key = binding(q),
    at = now.getTime();
  const hit = plansCache.get(key);
  if (hit && holds(hit, version, at)) return hit.value;
  const pendingKey = `${key}:${version}`;
  const pending = plansPending.get(pendingKey);
  if (pending) {
    const shared = await pending;
    return holds(shared, version, at) ? shared.value : plans(q, now, db);
  }
  const load = plans(q, now, db).then((value) => ({
    from: at,
    until: Math.min(at + PLANS_TTL_MS, releaseAt, value.validUntil),
    version,
    rows: value.reportTotal,
    value,
  }));
  plansPending.set(pendingKey, load);
  try {
    const entry = await load;
    storePlans(key, entry);
    return entry.value;
  } finally {
    plansPending.delete(pendingKey);
  }
}

/** Tests: forget every computed list. */
export function clearReadingPlansCache() {
  plansCache.clear();
  plansPending.clear();
  plansCachedRows = 0;
}

function binding(q: ReadingGroupQuery) {
  const { now: _now, cursor: _cursor, offset: _offset, limit: _limit, page: _page, revision: _revision, take: _take, ...filters } = q;
  return queryBinding({ ...filters, readingGroups: "reports-v1" });
}

export async function loadReportGroupedPage(q: ReadingGroupQuery, now: Date, db: Db = sql) {
  const read = async (db: Db) => {
    const { list, revision, reportTotal } = await sharedPlans(q, now, db),
      bind = binding(q);
    let offset = q.offset ?? 0;
    if (q.cursor) {
      const cursor = decodeCursor<{ o: number; b: string; r: string }>("rg1", q.cursor);
      if (cursor.b !== bind || cursor.r !== revision || !Number.isSafeInteger(cursor.o) || cursor.o < 0)
        throw new InvalidCursorError("reading groups changed or cursor does not match this query");
      offset = cursor.o;
    }
    const limit = Math.max(1, Math.min(q.limit ?? 20, 40)),
      page = list.slice(offset, offset + limit);
    const rows = await fetchItemsByIds(
      page.map((g) => g.representative.id),
      db,
    );
    const facts = page.filter((g) => g.key.startsWith("f"));
    const factGroups = await loadTimelineFactGroups(
      q,
      now,
      facts.flatMap((g) => (rows.get(g.representative.id) ? [rows.get(g.representative.id)!] : [])),
      facts.flatMap((g) => g.members.map((member) => member.id)),
      db,
    );
    const progress = await loadStoryProgress([...rows.values()], now, db);
    const cards: ReportGroupedTimelineCard[] = page.flatMap((g) => {
      const row = rows.get(g.representative.id);
      if (!row) return [];
      const storyProgress = progress.get(row.id);
      return [
        {
          key: g.key,
          anchorAt: readerAnchor(new Date(g.anchor), row.published_at, row.source_time).toISOString(),
          item: toFeedItemSummary(row),
          group: factGroups.get(row.id) ?? null,
          ...(g.reportGroup ? { reportGroup: g.reportGroup } : {}),
          ...(storyProgress ? { storyProgress } : {}),
        },
      ];
    });
    const dayCounts: Record<string, number> = {};
    for (const g of list) {
      const day = beijingDate(g.anchor);
      dayCounts[day] = (dayCounts[day] ?? 0) + 1;
    }
    return {
      cards,
      total: list.length,
      reportTotal,
      dayCounts,
      nextCursor: offset + limit < list.length ? encodeCursor("rg1", { o: offset + limit, b: bind, r: revision }) : null,
    };
  };
  return db === sql ? sql.begin("isolation level repeatable read read only", read) : read(db);
}

export interface ReportGroupReportsInput extends ReadingGroupQuery {
  reportGroupId: string;
  take: number;
  revision: string | null;
}
export type ReportGroupReportsResult = { kind: "ok"; body: ReportGroupReportsResponse } | { kind: "not_found" } | { kind: "changed" };
export async function loadReportGroupReports(q: ReportGroupReportsInput, now = new Date()): Promise<ReportGroupReportsResult> {
  const read = async (db: Db): Promise<ReportGroupReportsResult> => {
    const { list } = await sharedPlans(q, now, db),
      group = list.find((g) => g.key === `r${q.reportGroupId}`);
    if (!group) return { kind: "not_found" };
    const members = [...group.members].sort((a, b) => b.timeline_at.getTime() - a.timeline_at.getTime() || a.id.localeCompare(b.id));
    const revision = shortHash(members.map((m) => `${m.id}:${m.revision}`).join(","), 16),
      bind = binding({ ...q, revision: null });
    let offset = 0;
    if (q.cursor) {
      const c = decodeCursor<{ o: number; b: string; r: string }>("rgr1", q.cursor);
      if (c.b !== bind || !Number.isSafeInteger(c.o) || c.o < 0) throw new InvalidCursorError("cursor does not match this reading group");
      if (c.r !== revision) return { kind: "changed" };
      offset = c.o;
    } else if (q.revision && q.revision !== revision) return { kind: "changed" };
    const take = Math.max(1, Math.min(q.take, 40)),
      page = members.slice(offset, offset + take),
      rows = await fetchItemsByIds(
        page.map((m) => m.id),
        db,
      ),
      dates = await publicTimeMetadata(
        page.map((m) => m.id),
        db,
      );
    return {
      kind: "ok",
      body: {
        reportGroupId: q.reportGroupId,
        revision,
        reports: page.flatMap((m) => {
          const r = rows.get(m.id);
          return r
            ? [
                {
                  id: r.id,
                  title: r.title,
                  summary: r.summary,
                  source: { id: r.source_id, name: r.source_name, kind: r.source_kind, firstParty: r.first_party },
                  timelineAt: r.timeline_at.toISOString(),
                  sourceTime: dates.get(r.id)?.sourceTime ?? null,
                  originalUrl: r.url,
                  selected: r.selected,
                },
              ]
            : [];
        }),
        nextCursor: offset + take < members.length ? encodeCursor("rgr1", { o: offset + take, b: bind, r: revision }) : null,
      },
    };
  };
  return q.q ? withSearchCapacity(read) : sql.begin("isolation level repeatable read read only", read);
}
export async function readItemReportGroup(articleId: string, now = new Date()): Promise<ReportGroupInfo | null> {
  return sql.begin("isolation level repeatable read read only", async (db) => {
    const member = (await currentReportMemberships([articleId], db, now)).get(articleId);
    if (!member) return null;
    const { list } = await plans({ channel: "all", category: null, tag: null, scope: "all", reportGroupId: member.groupId }, now, db);
    const group = list.find((g) => g.key === `r${member.groupId}`),
      own = group?.members.find((r) => r.id === articleId);
    return group && own && group.members.length > 1 ? reportInfo(member.groupId, group.members, own) : null;
  });
}
