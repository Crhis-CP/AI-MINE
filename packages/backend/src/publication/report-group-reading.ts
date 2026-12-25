import type { ReportGroupInfo, ReportGroupReportsResponse, TimelineCard } from "@amp/contracts/site";
import type { PoolQuery } from "./pool.ts";
import { beijingDate } from "@amp/contracts/time";
import { sql, withCustomPlans, type Db } from "../db.ts";
import { readerAnchor } from "./source-time.ts";
import { originalPostReadVersion } from "../lib/original-post-admission.ts";
import { queryBinding, decodeCursor, encodeCursor, InvalidCursorError } from "../lib/cursor.ts";
import { shortHash } from "../lib/ids.ts";
import { createHash } from "node:crypto";
import { withSearchCapacity } from "./search.ts";
import { fetchItemsByIds, publicTimeMetadata, toFeedItemSummary } from "./items.ts";
import { readReportReadingRows } from "./groups.ts";
import { pickRepresentative, type RepresentativeRow } from "./representative.ts";
import { loadTimelineFactGroups } from "./timeline-facts.ts";
import { currentReportMemberships, timedReportMemberships } from "./report-groups.ts";
import { loadStoryProgress } from "./story-progress.ts";
import { watermarkCache } from "./watermark-cache.ts";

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
    const groupId = row.own_fact ? null : membership.get(row.id)?.groupId;
    const key = groupId ? `r${groupId}` : row.own_fact && row.fact_id !== null ? `f${row.fact_id}` : `a${row.id}`;
    const members = grouped.get(key);
    if (members) members.push(row);
    else grouped.set(key, [row]);
  }
  const list: Plan[] = [];
  for (const [key, members] of grouped) {
    // Most cards hold one report: it is its own representative and anchor.
    if (members.length === 1) {
      const only = members[0]!;
      list.push({ key, anchor: only.sort_at.getTime(), members, representative: only, reportGroup: null });
      continue;
    }
    const representative = pickRepresentative(members);
    list.push({
      key,
      anchor: Math.min(...members.map((m) => m.sort_at.getTime())),
      members,
      representative,
      reportGroup: key.startsWith("r") ? reportInfo(key.slice(1), members, representative) : null,
    });
  }
  if (q.q && q.tab === "relevance") {
    // Each group's best match, computed once rather than in every comparison.
    const rank = new Map(list.map((g) => [g, [Math.max(...g.members.map((m) => m.rel)), Math.max(...g.members.map((m) => m.tie))]]));
    list.sort((a, b) => rank.get(b)![0]! - rank.get(a)![0]! || rank.get(b)![1]! - rank.get(a)![1]! || b.anchor - a.anchor || b.key.localeCompare(a.key));
  } else list.sort((a, b) => b.anchor - a.anchor || b.key.localeCompare(a.key));
  const revision = listRevision(list);
  // Per-day card counts depend on the whole list only, so they are computed with it, not on every page read. Cards of
  // one Beijing day share one date string, computed once.
  const dayCounts: Record<string, number> = {};
  const days = new Map<number, string>();
  for (const g of list) {
    const index = Math.floor((g.anchor + BEIJING_OFFSET_MS) / DAY_MS);
    let day = days.get(index);
    if (day === undefined) {
      day = beijingDate(g.anchor);
      days.set(index, day);
    }
    dayCounts[day] = (dayCounts[day] ?? 0) + 1;
  }
  return { list, revision, reportTotal: rows.length, validUntil, dayCounts };
}
type Plans = Awaited<ReturnType<typeof plans>>;
const BEIJING_OFFSET_MS = 8 * 3600_000,
  DAY_MS = 86_400_000;

/**
 * The cursor revision: a short hash of every card key with its members' ids and revisions, the text
 * `key,id:rev,id:rev|key,…`. Hashed piece by piece rather than joined into one string first; the digest is the same.
 */
export function listRevision(list: { key: string; members: { id: string; revision: number }[] }[]) {
  const hash = createHash("sha256");
  list.forEach((g, i) => {
    hash.update(i ? `|${g.key}` : g.key);
    for (const m of g.members) hash.update(`,${m.id}:${m.revision}`);
  });
  return hash.digest("hex").slice(0, 16);
}

/**
 * Every list page, its later pages and the reports under a card read the whole grouped list of their scope; computing it
 * takes the full scope (all of 全部动态 on every request). A computed list is shared under the rule in watermark-cache.ts
 * for five seconds at most, and also ends at the next instant a member's release or a source permission or grant expiry
 * could change a report group (timedReportMemberships). Reads with an explicit clock (tests, replays), searches and
 * single-group reads are computed each time.
 */
export async function readWatermark(now: Date, db: Db): Promise<{ version: string; releaseAt: number }> {
  const [row] = await db<{ version: string | null; release_at: Date | null }[]>`
    SELECT (SELECT version::text FROM publication.read_watermarks WHERE lane='news') AS version,
      (SELECT min(p.visible_after) FROM publications p WHERE p.selected AND p.visibility='public' AND p.visible_after>${now}) AS release_at`;
  return { version: row?.version ?? "", releaseAt: row?.release_at ? row.release_at.getTime() : Number.POSITIVE_INFINITY };
}
const plansCache = watermarkCache<Plans>({ watermark: readWatermark, ttlMs: 5_000, maxEntries: 50, maxRows: 300_000 });

function cacheablePlans(q: ReadingGroupQuery) {
  return q.now === undefined && !q.q?.trim() && !q.reportGroupId;
}

async function sharedPlans(q: ReadingGroupQuery, now: Date, db: Db): Promise<Plans> {
  if (!cacheablePlans(q)) return plans(q, now, db);
  const compute = async (at: Date, db: Db) => {
    const value = await plans(q, at, db);
    return { value, rows: value.reportTotal, validUntil: value.validUntil };
  };
  return plansCache.read(originalPostReadVersion(binding(q)), now, db, () => compute(now, db), compute);
}

/**
 * Keep the grouped lists readers opened in the last three minutes ready (TASK-0799): each is computed again in the
 * background shortly before its five seconds end, or as soon as the watermark moves, so the next reader takes it ready.
 * At most four lists; the API process starts this, tests and the worker do not.
 */
export function startReadingPlansWarming(): () => void {
  return plansCache.warm({ windowMs: 180_000, maxKeys: 4, leadMs: 1_000, intervalMs: 500, run: withCustomPlans });
}

/** Tests: forget every computed list. */
export function clearReadingPlansCache() {
  plansCache.clear();
}

function binding(q: ReadingGroupQuery) {
  const { now: _now, cursor: _cursor, offset: _offset, limit: _limit, page: _page, revision: _revision, take: _take, ...filters } = q;
  return queryBinding({ ...filters, readingGroups: "reports-v1" });
}

export async function loadReportGroupedPage(q: ReadingGroupQuery, now: Date, db: Db = sql) {
  const read = async (db: Db) => {
    const { list, revision, reportTotal, dayCounts } = await sharedPlans(q, now, db),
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
    const cards: TimelineCard[] = page.flatMap((g) => {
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

interface ReportGroupReportsInput extends ReadingGroupQuery {
  reportGroupId: string;
  take: number;
  revision: string | null;
}
type ReportGroupReportsResult = { kind: "ok"; body: ReportGroupReportsResponse } | { kind: "not_found" } | { kind: "changed" };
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
