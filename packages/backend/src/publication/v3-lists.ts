// TASK-0905: the reader's list pages (首页, 全部动态) as /api/v3 reads. Each is the site read the old pages make
// (loadTimeline, loadPool, loadNewsMap, loadDevelopments) under the same filters, renamed to v3 fields and
// narrowed to what a list shows. No new query and no per-item detail read: a page of 20 cards is one list read, as on
// /api/site, where /api/v3/items reads each card's detail.
import type { z } from "zod";
import type { V3FeedQuery, V3ListCard, V3ListItem, V3NewsMapQuery, V3StoryDevelopmentsQuery, V3TimelineQuery } from "@amp/contracts/http/v3";
import type { FeedItemSummary, ItemSummary, ReportGroupedTimelineCard } from "@amp/contracts/site";
import { canonicalCategoryFilter, type CategoryFilterKey } from "@amp/contracts/taxonomy";
import { validNewsJurisdiction } from "@amp/industry/jurisdictions";
import { CATEGORY_LABELS, MINERAL_TAGS } from "@amp/industry/taxonomy";
import { sql } from "../db.ts";
import { decodeCursor, encodeCursor, InvalidCursorError } from "../lib/cursor.ts";
import { loadNewsMap, loadSiteStats } from "../site/stats.ts";
import { loadDevelopments } from "./groups.ts";
import { loadPool } from "./pool.ts";
import { loadTimeline } from "./timeline.ts";
import { loadTopicTags } from "./topics.ts";
import { v3Envelope, V3ReadError } from "./v3.ts";

type ListItem = z.infer<typeof V3ListItem>;
type ListCard = z.infer<typeof V3ListCard>;

/** The list filters a v3 list request names, as the site reads take them (same checks as /api/site parseFilters). */
export interface V3ListFilters {
  channel: "all";
  category: CategoryFilterKey | null;
  tag: string | null;
  topic: string | null;
  topicTags: string[] | null;
  jurisdiction?: string;
  source?: string;
  mineral?: string;
  on?: string;
  from?: string;
  to?: string;
  selected?: boolean;
  scope?: "all" | "selected";
}
type FilterInput = {
  category?: string;
  tag?: string;
  topic?: string;
  jurisdiction?: string;
  source?: string;
  mineral?: string;
  on?: string;
  from?: string;
  to?: string;
  featured?: "true" | "false";
  scope?: "all" | "selected";
};
export async function v3ListFilters(q: FilterInput): Promise<V3ListFilters> {
  const category = q.category === undefined ? null : canonicalCategoryFilter(q.category);
  if (q.category !== undefined && category === null) throw new V3ReadError(400, "invalid_request", "类别条件不存在");
  const jurisdiction = q.jurisdiction?.trim() || undefined;
  if (jurisdiction && !validNewsJurisdiction(jurisdiction)) throw new V3ReadError(400, "invalid_request", "地区条件不存在");
  const topic = q.topic?.trim() || null;
  const topicTags = topic ? await loadTopicTags(topic) : null;
  if (topic && !topicTags) throw new V3ReadError(400, "invalid_request", "主题条件不存在");
  return {
    channel: "all",
    category,
    tag: q.tag?.trim() || null,
    topic,
    topicTags,
    ...(jurisdiction ? { jurisdiction } : {}),
    ...(q.source ? { source: q.source } : {}),
    ...(q.mineral?.trim() ? { mineral: q.mineral.trim() } : {}),
    ...(q.on ? { on: q.on } : {}),
    ...(q.from ? { from: q.from } : {}),
    ...(q.to ? { to: q.to } : {}),
    ...(q.featured ? { selected: q.featured === "true" } : {}),
    ...(q.scope ? { scope: q.scope } : {}),
  };
}
/** True when a list request names no filter at all: the "featured started" answer goes with it. */
export const unfiltered = (f: V3ListFilters) =>
  !f.category && !f.tag && !f.topic && !f.jurisdiction && !f.source && !f.mineral && !f.on && !f.from && !f.to && f.selected === undefined && !f.scope;

const score = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
const minerals = (tags: readonly string[]) => MINERAL_TAGS.filter((mineral) => tags.includes(mineral)).map((mineral) => ({ code: mineral, label: mineral }));

type AiLabel = ListItem["ai_label"];
/**
 * The AI label of each listed report, as the item card reads it (v3Item): AI assisted and revised by a person when a
 * current manual copy of its material carries a label or a body. One read for the whole list.
 */
export async function v3AiLabels(ids: readonly string[]): Promise<(id: string) => AiLabel> {
  const edited = ids.length
    ? new Set(
        (
          await sql<{ id: string }[]>`
            SELECT DISTINCT a.id FROM articles a
            JOIN publication.manual_copies m ON m.article_id = a.id AND m.material_revision = a.revision AND m.state IN ('active','needs_review')
            WHERE a.id = ANY(${[...ids]}::text[]) AND (coalesce(m.label, '') <> '' OR coalesce(m.body_html, '') <> '')`
        ).map((row) => row.id),
      )
    : new Set<string>();
  return (id) => (edited.has(id) ? "ai_assisted_human_edited" : "ai_generated");
}

/** A site feed card's report as a v3 list item: the same values, renamed. */
export function v3ListItem(item: FeedItemSummary, ai_label: AiLabel): ListItem {
  const x = item.x ?? null;
  return {
    id: item.id,
    title: item.title,
    guide: item.summary,
    reason: item.reason,
    category: item.category ? { code: item.category, label: CATEGORY_LABELS[item.category] } : null,
    tags: item.tags,
    minerals: minerals(item.tags),
    publisher_name: item.source.name,
    published_time: item.sourceTime ?? null,
    first_public_at: item.firstPublicAt ?? null,
    timeline_at: item.timelineAt,
    featured: item.selected,
    score: score(item.score),
    attribution: item.attribution
      ? {
          publishers: item.attribution.publishers,
          license: item.attribution.license,
          notice: item.attribution.notice,
          legal_url: item.attribution.legalUrl,
        }
      : null,
    social_post: x
      ? {
          author_name: x.authorName,
          handle: x.handle,
          avatar_url: x.avatarUrl,
          avatar_srcset: x.avatarSrcSet ?? null,
          media: x.media.map((m) => ({
            kind: m.kind,
            url: m.url,
            full_url: m.fullUrl ?? null,
            width: m.width,
            height: m.height,
            alt: m.alt,
            poster: m.poster,
            srcset: m.srcSet ?? null,
          })),
          quoted: x.quoted ? { author_name: x.quoted.authorName, handle: x.quoted.handle } : null,
        }
      : null,
    english: item.english ?? null,
    ai_label,
  };
}

/** A development's representative (the site's item summary, which carries no post view or English copy). */
function v3SummaryItem(item: ItemSummary, ai_label: AiLabel): ListItem {
  return {
    id: item.id,
    title: item.title,
    guide: item.summary,
    reason: item.reason,
    category: item.category ? { code: item.category, label: CATEGORY_LABELS[item.category] } : null,
    tags: item.tags,
    minerals: minerals(item.tags),
    publisher_name: item.source.name,
    published_time: item.sourceTime ?? null,
    first_public_at: item.firstPublicAt ?? null,
    timeline_at: item.timelineAt,
    featured: item.selected,
    score: score(item.score),
    attribution: null,
    social_post: null,
    english: null,
    ai_label,
  };
}

export function v3ListCard(card: ReportGroupedTimelineCard, label: (id: string) => AiLabel): ListCard {
  const group = card.group,
    reportGroup = card.reportGroup ?? null,
    progress = card.storyProgress ?? null;
  return {
    key: card.key,
    anchor_at: card.anchorAt,
    item: v3ListItem(card.item, label(card.item.id)),
    fact_group: group
      ? {
          id: group.factId,
          member_ids: group.memberIds ?? null,
          story: group.story ? { id: group.story.publicId, title: group.story.title } : null,
          additional_source_count: group.additionalSourceCount,
          report_count: group.reportCount,
          development_count: group.developmentCount,
          latest_development: group.latestDevelopment
            ? { id: group.latestDevelopment.factId, title: group.latestDevelopment.title, at: group.latestDevelopment.at }
            : null,
        }
      : null,
    report_group: reportGroup
      ? {
          id: reportGroup.id,
          member_ids: reportGroup.memberIds,
          report_count: reportGroup.reportCount,
          additional_source_count: reportGroup.additionalSourceCount,
        }
      : null,
    story_progress: progress
      ? {
          story: { id: progress.story.publicId, title: progress.story.title },
          development_count: progress.developmentCount,
          position: progress.position,
          previous: progress.previous,
          latest: progress.latest,
          background_count: progress.backgroundCount,
        }
      : null,
  };
}

/** 首页 精选时间线: /api/site/timeline?readingGroups=reports-v1 under the same filters. */
export async function v3Timeline(q: z.infer<typeof V3TimelineQuery>, now = new Date()) {
  const filters = await v3ListFilters(q);
  const first = unfiltered(filters) && !q.cursor;
  const [timeline, envelope] = await Promise.all([
    loadTimeline({ ...filters, readingGroups: "reports-v1", cursor: q.cursor ?? null, limit: q.limit }),
    v3Envelope(now),
  ]);
  // The hotspot board is the site's web form (/api/site/hot, AC-OUT-22). "Featured started" is asked only when the
  // page would otherwise be empty, as the old home page does (DEC-13); a failed read is unknown.
  const started =
    first && timeline.cards.length === 0
      ? await loadSiteStats().then(
          (stats) => stats.selected > 0,
          () => null,
        )
      : null;
  const label = await v3AiLabels(timeline.cards.map((card) => card.item.id));
  return {
    ...envelope,
    cards: (timeline.cards as ReportGroupedTimelineCard[]).map((card) => v3ListCard(card, label)),
    next_cursor: timeline.nextCursor,
    refresh_at: timeline.refreshAt,
    day_counts: timeline.dayCounts,
    featured_started: started,
  };
}

/** 全部动态: /api/site/pool?readingGroups=reports-v1 under the same filters, search and page. */
export async function v3Feed(q: z.infer<typeof V3FeedQuery>, now = new Date()) {
  const filters = await v3ListFilters(q);
  const lean = q.lean === "true";
  const search = q.q ?? null;
  const [pool, envelope] = await Promise.all([
    loadPool({ ...filters, readingGroups: "reports-v1", q: search, tab: q.tab, page: q.page, ...(lean ? { lean } : {}) }),
    v3Envelope(now),
  ]);
  const cards = (pool.cards ?? []) as ReportGroupedTimelineCard[],
    label = await v3AiLabels(cards.map((card) => card.item.id));
  return {
    ...envelope,
    cards: cards.map((card) => v3ListCard(card, label)),
    page: pool.page,
    page_count: pool.pageCount,
    total: pool.total,
    today_count: pool.todayCount,
    report_total: pool.reportTotal ?? null,
    facets: pool.facets ?? null,
    freshness: pool.freshness,
  };
}

export async function v3NewsMap(q: z.infer<typeof V3NewsMapQuery>, now = new Date()) {
  const [map, envelope] = await Promise.all([loadNewsMap(q.window), v3Envelope(now)]);
  return { ...envelope, window: map.window, from: map.from, to: map.to, countries: map.countries };
}

const DEVELOPMENTS = "v3-developments";
/** An event's developments under the list's filters; the cursor carries the list revision, bound to the event. */
export async function v3StoryDevelopments(id: string, q: z.infer<typeof V3StoryDevelopmentsQuery>, now = new Date()) {
  const filters = await v3ListFilters(q);
  let cursor: string | null = null,
    revision: string | null = null;
  if (q.cursor) {
    const value = decodeCursor<{ s?: unknown; c?: unknown; r?: unknown }>(DEVELOPMENTS, q.cursor);
    if (value.s !== id || typeof value.c !== "string" || typeof value.r !== "string") throw new InvalidCursorError("cursor belongs to another list");
    cursor = value.c;
    revision = value.r;
  }
  const result = await loadDevelopments({ storyPublicId: id, ...filters, cursor, take: q.limit, revision }, now);
  if (result.kind === "not_found") return null;
  if (result.kind === "changed") throw new V3ReadError(409, "group_changed", "这组进展已更新，请重新读取第一页");
  const body = result.body;
  const label = await v3AiLabels(body.developments.map((d) => d.representative.id));
  return {
    ...(await v3Envelope(now)),
    story: { id: body.story.publicId, title: body.story.title },
    revision: body.revision,
    developments: body.developments.map((d) => ({
      fact_id: d.factId,
      title: d.title,
      occurred_at: d.occurredAt,
      representative: v3SummaryItem(d.representative, label(d.representative.id)),
      report_count: d.reportCount,
    })),
    next_cursor: body.nextCursor ? encodeCursor(DEVELOPMENTS, { s: id, c: body.nextCursor, r: body.revision }) : null,
  };
}
