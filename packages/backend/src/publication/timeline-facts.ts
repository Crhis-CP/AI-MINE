// The reports behind one card of a list: which of them count, under the filters of the list.
import {
  browseFloorCondition,
  listedCondition,
  originalPostAdmissionCondition,
  selectedCondition,
  confirmedSelected,
  categoryCondition,
  jurisdictionCondition,
  newsJurisdictionScope,
  channelCondition,
  tagCondition,
  topicCondition,
  type ItemRow,
  API_ITEM_COLUMNS,
  API_ITEM_FROM,
  type ApiItemRow,
  type PublicApiReadScope,
  protectApiPostRows,
} from "./items.ts";
import { readMatcherValues } from "./mentions.ts";
import type { GroupInfo, TimelineFilters } from "@amp/contracts/site";
import { sql, type Db } from "../db.ts";
import { foldCopies } from "./story-lines.ts";
import { REPRESENTATIVE_SCORE_LEAD } from "./representative.ts";

export interface TimelineQuery extends TimelineFilters {
  readingGroups?: "reports-v1";
  scope?: "all" | "selected";
  featuredSince?: Date;
  offset?: number;
  jurisdictionCodes?: string[];
  jurisdictionRecipe?: string;
  cursor?: string | null;
  limit?: number;
  topicTags?: string[] | null;
  now?: Date;
}

export function entryCondition(q: TimelineQuery, now: Date) {
  if (q.scope === "all") return sql`${listedCondition(now)} AND p.eligible ${browseFloorCondition(true)}`;
  return sql`${selectedCondition(now)} AND (${q.featuredSince ?? null}::timestamptz IS NULL OR p.timeline_at >= ${q.featuredSince ?? null})`;
}

/** Only a report still belonging to its fact can share that fact's card. Mentions stay independent. */
export function ownFactEvidence() {
  return sql`EXISTS (SELECT 1 FROM fact_articles fa WHERE fa.fact_id=p.fact_id AND fa.article_id=p.article_id AND fa.role IN ('primary', 'report'))`;
}

/** Unfiltered machine lists share the website's fact membership and representative ranking. */
export async function readAllFactApiItems(db: Db, query: PublicApiReadScope): Promise<Array<ApiItemRow & { sort_at: Date }>> {
  const time = sql`CASE WHEN ${query.by}='published' THEN coalesce(p.published_at,p.discovered_at) ELSE p.sort_at END`;
  const rows = await db<(ApiItemRow & { sort_at: Date })[]>`
    WITH base AS MATERIALIZED (
      SELECT p.article_id,${time} AS at,p.representative_priority,p.body_mode,p.score,p.timeline_at,
        CASE WHEN p.fact_id IS NOT NULL AND ${ownFactEvidence()} THEN 'f'||p.fact_id::text ELSE 'a'||p.article_id END AS gk
      FROM publications p WHERE p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND (NOT p.selected OR p.visible_after<=${query.now}) AND ${time}<=${query.now}
        ${browseFloorCondition(!query.selected)}
    ), anchors AS (
      SELECT gk,min(at) AS anchor,max(coalesce(score,0)) AS best_score FROM base GROUP BY gk
    ), ranked AS (
      SELECT DISTINCT ON(gk) gk,article_id FROM base JOIN anchors USING(gk)
      ORDER BY gk,best_score-coalesce(score,0)>=${REPRESENTATIVE_SCORE_LEAD}::numeric,representative_priority,(body_mode='full') DESC,coalesce(score,0) DESC,timeline_at,article_id COLLATE "C"
    ), page AS MATERIALIZED (
      SELECT article_id,anchor FROM ranked JOIN anchors USING(gk)
      WHERE (${query.windowStart}::timestamptz IS NULL OR anchor>=${query.windowStart})
        AND (${query.afterAt}::timestamptz IS NULL OR (anchor,article_id)<(${query.afterAt},${query.afterId}))
      ORDER BY anchor DESC,article_id DESC LIMIT ${query.limit}
    )
    SELECT ${API_ITEM_COLUMNS()},page.anchor AS sort_at ${API_ITEM_FROM()} JOIN page ON page.article_id=p.article_id
    WHERE p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND (NOT p.selected OR p.visible_after<=${query.now})
    ORDER BY page.anchor DESC,p.article_id DESC`;
  return protectApiPostRows(rows, db, query.now.getTime());
}

/** Public evidence behind the same fact's expandable source list, under the current filters. */
async function groupPool(q: TimelineQuery, now: Date, factIds: number[], db: Db = sql) {
  const matchers = readMatcherValues(
    q.tag,
    q.topicTags,
    q.jurisdictionCodes?.length ? q.jurisdictionCodes : q.jurisdiction ? [q.jurisdiction] : [],
    [],
    q.jurisdictionRecipe ?? newsJurisdictionScope(q.jurisdiction).jurisdictionRecipe,
  );
  if (!factIds.length) return [];
  return db<
    {
      story_id: number | null;
      fact_id: number;
      article_id: string;
      source_id: string;
      at: Date;
      reported_at: Date;
      title: string;
      original_title: string | null;
      first_party: boolean;
    }[]
  >`
    SELECT DISTINCT f.story_id, f.id AS fact_id, p.article_id, p.source_id, p.timeline_at AS at, coalesce(p.published_at, p.discovered_at) AS reported_at,
      p.title, p.original_title, p.first_party
    FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    WHERE f.id IN ${sql(factIds)} AND fa.role IN ('primary', 'report')
      AND p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND p.eligible AND (NOT p.selected OR p.visible_after <= ${now}) ${channelCondition(q.channel)} ${categoryCondition(q.category)} ${tagCondition(matchers)} ${topicCondition(matchers)} ${jurisdictionCondition(q.jurisdiction ?? null, q.jurisdictionCodes, q.jurisdictionRecipe ?? "", matchers)}`;
}

/** Existing fact cards count every readable source, while read marks cover current selected members. */
export async function loadTimelineFactGroups(
  q: TimelineQuery,
  now: Date,
  representatives: ItemRow[],
  candidateIds: string[],
  db: Db = sql,
): Promise<Map<string, GroupInfo | null>> {
  const factIds = [...new Set(representatives.flatMap((row) => (row.fact_id === null ? [] : [row.fact_id])))];
  if (!factIds.length) return new Map();
  const matchers = readMatcherValues(
    q.tag,
    q.topicTags,
    q.jurisdictionCodes?.length ? q.jurisdictionCodes : q.jurisdiction ? [q.jurisdiction] : [],
    [],
    q.jurisdictionRecipe ?? newsJurisdictionScope(q.jurisdiction).jurisdictionRecipe,
  );
  const [pool, facts, currentMembers] = await Promise.all([
    groupPool(q, now, factIds, db),
    db<{ id: number; public_id: string }[]>`SELECT id,public_id FROM facts WHERE id IN ${sql(factIds)}`,
    db<{ id: string; fact_id: number }[]>`SELECT p.article_id AS id,p.fact_id FROM publications p WHERE p.article_id=ANY(${candidateIds}::text[])
      AND ${confirmedSelected()} AND ${entryCondition(q, now)} AND ${ownFactEvidence()} ${channelCondition(q.channel)} ${categoryCondition(q.category)} ${tagCondition(matchers)} ${topicCondition(matchers)} ${jurisdictionCondition(q.jurisdiction ?? null, q.jurisdictionCodes, q.jurisdictionRecipe ?? "", matchers)}`,
  ]);
  const factInfo = new Map(facts.map((fact) => [fact.id, fact.public_id]));
  return new Map(
    representatives.map((row): [string, GroupInfo | null] => {
      // A copy of a report already counted (one syndicated article, two outlets) is not another report.
      const reports = foldCopies(
        pool.filter((report) => report.fact_id === row.fact_id).map((report) => ({ ...report, id: report.article_id, at: report.reported_at })),
      );
      const reportCount = new Set(reports.map((report) => report.article_id)).size;
      if (reportCount <= 1) return [row.id, null];
      return [
        row.id,
        {
          factId: factInfo.get(row.fact_id!) ?? String(row.fact_id),
          story: row.story_public_id ? { publicId: row.story_public_id, title: row.story_title ?? "" } : null,
          additionalSourceCount: new Set(reports.filter((report) => report.source_id !== row.source_id).map((report) => report.source_id)).size,
          reportCount,
          memberIds: [...new Set(currentMembers.filter((member) => member.fact_id === row.fact_id).map((member) => member.id))],
          developmentCount: 1,
          latestDevelopment: null,
        },
      ];
    }),
  );
}
