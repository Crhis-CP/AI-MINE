import { readCurrentPublicPolicies } from "../sources/permission-store.ts";
import { publicPostSummary } from "./post-view.ts";
import { attachSourcePolicies } from "./reader-context.ts";
import {
  originalPostAdmissionCondition,
  selectedCondition,
  confirmedSelected,
  newsJurisdictionScope,
  readPublicStoryDirectory,
  publicTimeMetadata,
} from "./items.ts";
import { readHistoricalBackground } from "./historical-background.ts";
import { publicHeatSeries, publicHeatSeriesMany } from "../events/participation-read.ts";
import { attachRepresentativePriority, pickRepresentative } from "./representative.ts";
import type { z } from "zod";
import type { V3EventsQuery } from "@amp/contracts/http/v3";
import { addDays, beijingMidnight } from "@amp/contracts/time";
import { readMatcherValues } from "./mentions.ts";
import { searchTerms } from "./search.ts";
import { loadTopicTags } from "./topics.ts";
// Stories (events) and the hot ranking through the public read layer. The website sees heat values;
// v1 / MCP / Skill only see ranks and counts.
import type { HeatPoint, HotResponse, StoryDetail, StoryReportView } from "@amp/contracts/site";
import { sql, withCustomPlans } from "../db.ts";
import { latestHotRanking, rankingExtras, storyParticipation, type RankingChecks } from "../events/hot-read.ts";
import { storyTextNeedsRefresh, storyWithdrawalAffected, storiesWithdrawalAffected, originalPostAffectedStories } from "./withdrawals.ts";
import { readDigestDetail, storyStatusFor } from "../events/digest.ts";
import { siteUrl, storyUrl } from "./links.ts";
import { readerAnchor } from "./source-time.ts";
import { SITE } from "@amp/industry/site";
import { listedFact, type LineReport, storyLine, developmentTitle, readStoryReportLines } from "./story-lines.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type StoryLookup = { kind: "found"; storyId: number; publicId: string } | { kind: "merged"; target: string } | { kind: "not_found" };

export async function resolveStory(publicId: string): Promise<StoryLookup> {
  if (!UUID.test(publicId)) return { kind: "not_found" };
  const [s] = await sql<{ id: number; merged_into: number | null }[]>`SELECT id, merged_into FROM stories WHERE public_id = ${publicId}`;
  let targetId: number | null = s ? (s.merged_into ?? null) : null;
  if (!s) {
    const [alias] = await sql<{ story_id: number }[]>`SELECT story_id FROM story_aliases WHERE public_id = ${publicId}`;
    if (!alias) return { kind: "not_found" };
    targetId = alias.story_id;
  }
  if (targetId) {
    // Follow merge chains to the surviving story.
    for (let i = 0; i < 10; i++) {
      const rows: Array<{ id: number; public_id: string; merged_into: number | null }> =
        await sql`SELECT id, public_id::text, merged_into FROM stories WHERE id = ${targetId}`;
      const t = rows[0];
      if (!t) return { kind: "not_found" };
      if (!t.merged_into) return { kind: "merged", target: t.public_id };
      targetId = t.merged_into;
    }
    return { kind: "not_found" };
  }
  return { kind: "found", storyId: s!.id, publicId };
}

/** The surviving story of each public id asked for (lower case), merge chains and aliases followed as resolveStory does. */
export async function survivingStories(ids: string[]) {
  const known = ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase());
  if (!known.length) return new Map<string, { id: number; publicId: string }>();
  const rows = await sql<{ asked: string; id: number; public_id: string }[]>`
    WITH RECURSIVE asked AS (
      SELECT public_id::text AS asked, id FROM stories WHERE public_id = ANY(${known}::uuid[])
      UNION ALL SELECT a.public_id::text, a.story_id FROM story_aliases a WHERE a.public_id = ANY(${known}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.public_id = a.public_id)
    ), chain AS (
      SELECT asked.asked, s.id, s.public_id, s.merged_into, 0 AS hops FROM asked JOIN stories s ON s.id = asked.id
      UNION ALL SELECT chain.asked, s.id, s.public_id, s.merged_into, chain.hops + 1 FROM chain JOIN stories s ON s.id = chain.merged_into WHERE chain.hops < 10
    ) SELECT asked, id, public_id::text FROM chain WHERE merged_into IS NULL`;
  return new Map(rows.map((row) => [row.asked, { id: Number(row.id), publicId: row.public_id }]));
}

interface ReportRow extends LineReport {
  sourceTime?: import("@amp/contracts/time-assertion").TimeAssertion | null;
  id: string;
  title: string;
  summary: string | null;
  source_excerpt: string | null;
  url: string;
  selected: boolean;
  score: number | null;
  body_mode: string;
  timeline_at: Date;
  at: Date;
  source_id: string;
  source_name: string;
  source_kind: string;
  first_party: boolean;
  fact_public_id: string;
  fact_id: number;
  is_original_post: boolean;
  post_summary_kind: string | null;
  source_policy?: unknown;
}

/**
 * Every report linked to the story's facts that has a public page (rules.hasItemPage: editorial source,
 * summarised or not), mentions included (an article's other events). New grouping only links
 * pool-eligible articles; imported hot stories also carry reports the AI pool leaves out, which the live
 * pages showed. hot_signal material only adds heat and is not listed, as on the live pages.
 */
async function storyReports(storyId: number, now: Date): Promise<ReportRow[]> {
  const rows = await sql<ReportRow[]>`
    SELECT DISTINCT ON (p.article_id) p.article_id AS id, p.title, p.original_title, p.summary,
      CASE WHEN s.site_fulltext THEN p.source_excerpt END AS source_excerpt, p.url, (${confirmedSelected()}) AS selected, p.score, p.body_mode, p.timeline_at,
      coalesce(p.published_at, p.discovered_at) AS at, p.first_public_at, s.id AS source_id, s.name AS source_name, s.kind AS source_kind,
      p.first_party, f.public_id AS fact_public_id, f.id AS fact_id,p.is_original_post,p.x_post->>'summaryKind' AS post_summary_kind
    FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE f.story_id = ${storyId} AND p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND s.participation_mode = 'editorial'
      AND (NOT p.selected OR p.visible_after <= ${now})
    ORDER BY p.article_id, ${listedFact()}`;
  await attachSourcePolicies(rows);
  for (const row of rows) {
    if (!row.is_original_post) continue;
    Object.assign(row, publicPostSummary({ ...row, summary: row.summary ?? row.source_excerpt }, now.getTime()));
    row.source_excerpt = null;
  }
  const dates = await publicTimeMetadata(rows.map((row) => row.id));
  for (const row of rows) row.sourceTime = dates.get(row.id)?.sourceTime ?? null;
  return attachRepresentativePriority(rows);
}

function reportView(r: ReportRow): StoryReportView {
  return {
    id: r.id,
    title: r.title,
    summary: r.summary ?? r.source_excerpt,
    source: { id: r.source_id, name: r.source_name, kind: r.source_kind as never, firstParty: r.first_party },
    publishedAt: r.at.toISOString(),
    sourceTime: r.sourceTime ?? null,
    originalUrl: r.url,
    selected: r.selected,
    factId: r.fact_public_id,
  };
}

interface StoryRow {
  id: number;
  public_id: string;
  text_stale: boolean;
  origin: string;
  version: number;
  updated_at: Date;
  title: string;
  summary: string | null;
  first_report_at: Date | null;
  latest_at: Date | null;
  digest: string | null;
  digest_updated_at: Date | null;
  latest: string | null;
  digest_detail: unknown;
}

async function readStoryRows(ids: number[]) {
  return sql<StoryRow[]>`
    SELECT id,public_id::text,origin,version,updated_at,((digest_updated_at IS NULL AND version>1) OR coalesce(updated_at>digest_updated_at,false)) AS text_stale,
      title, summary, first_report_at, latest_at, digest, digest_updated_at, latest, digest_detail FROM stories WHERE id = ANY(${ids}::bigint[])`;
}

/**
 * A story's stored words as readers may see them now, one rule for its page and every list that names it. While its
 * text waits for a rewrite, or an original post it drew on lost its grant (`admission`), the AI text goes and its newest
 * report names it. A withdrawal (`withdrawn`) also drops the stated summary and a title an operator wrote.
 */
function currentStoryText(s: StoryRow, newestTitle: string, admission: boolean, withdrawn: boolean) {
  const pending = storyTextNeedsRefresh(s) || admission;
  return {
    title: pending || (withdrawn && s.origin === "manual") ? newestTitle : s.title,
    summary: pending || withdrawn ? null : s.summary,
    digest: pending ? null : s.digest,
    latest: pending ? null : s.latest,
    digest_detail: pending ? null : s.digest_detail,
  };
}

async function storyContent(storyId: number, now: Date) {
  const [stored] = await readStoryRows([storyId]);
  if (!stored) return null;
  const listed = await storyReports(storyId, now);
  if (listed.length === 0) return null;
  const facts = await sql<{ id: number; public_id: string; title: string; occurred_at: Date | null; created_at: Date }[]>`
    SELECT id, public_id, title, occurred_at, created_at FROM facts WHERE story_id = ${storyId}`;
  const factRow = new Map(facts.map((f) => [f.id, f]));
  // Copies of one report are listed once, under the development that carries it (storyLine).
  const line = storyLine(listed);
  const reports = line.developments.flatMap((d) =>
    d.members.map((r) => ({ ...r, fact_id: d.factId, fact_public_id: factRow.get(d.factId)?.public_id ?? r.fact_public_id })),
  );
  reports.sort((a, b) => b.at.getTime() - a.at.getTime());
  const admissionAffected = (await originalPostAffectedStories([storyId])).has(storyId);
  const affected = await storyWithdrawalAffected(
    storyId,
    stored.public_id,
    facts.map((f) => f.public_id),
  );
  const s = { ...stored, ...currentStoryText(stored, reports[0]!.title, admissionAffected, affected) };
  // Newest first; the story page and feed cards read the same line oldest first.
  const developments = line.developments
    .map((d) => {
      const f = factRow.get(d.factId)!;
      const members = reports.filter((r) => r.fact_id === d.factId);
      const rep = pickRepresentative(members);
      return {
        factId: f.public_id,
        title: developmentTitle(f.title, members, admissionAffected || affected),
        occurredAt: f.occurred_at?.toISOString() ?? null,
        firstReportAt: d.first.toISOString(),
        firstPublicAt: d.firstPublic?.toISOString() ?? null,
        reportCount: members.length,
        representative: rep,
      };
    })
    .reverse();

  return { s, reports, developments };
}

/** One development of a story in brief: its fact, what it is called, when it happened and was first reported, and when the site first had it. */
export interface StoryStep {
  factId: string;
  title: string;
  occurredAt: Date | null;
  firstReportAt: Date;
  firstPublicAt: Date | null;
  reportCount: number;
}
/** What a story's own page says at its top and along its line, without the page. */
export interface StorySummary {
  id: number;
  publicId: string;
  title: string;
  latest: string | null;
  digestUpdatedAt: Date | null;
  keyChanges: ReturnType<typeof readDigestDetail>["keyChanges"];
  next: ReturnType<typeof readDigestDetail>["next"];
  reportCount: number;
  sourceCount: number;
  officialCount: number;
  firstReportAt: Date;
  latestAt: Date;
  /** Newest first, as on the page. */
  developments: StoryStep[];
}

/**
 * Many stories at once, each as its own page has it (storyContent): the same listed reports with copies folded, the
 * same original-post projection of titles, and the same rule for stored words that wait for a rewrite or touch
 * withdrawn material. Stories with no public report are left out, as their pages are.
 */
export async function readStorySummaries(storyIds: number[], now: Date): Promise<Map<number, StorySummary>> {
  const ids = [...new Set(storyIds)];
  if (!ids.length) return new Map();
  const [stories, rows, admission, withdrawn] = await Promise.all([
    readStoryRows(ids),
    readStoryReportLines(ids, now),
    originalPostAffectedStories(ids),
    storiesWithdrawalAffected(ids),
  ]);
  const posts = rows.filter((row) => row.is_original_post);
  const sources = [...new Set(posts.map((row) => row.source_id))],
    policies = new Map<string, unknown>();
  for (let offset = 0; offset < sources.length; offset += 100)
    for (const [id, policy] of await readCurrentPublicPolicies(sources.slice(offset, offset + 100))) policies.set(id, policy);
  for (const row of posts) row.title = publicPostSummary({ ...row, source_policy: policies.get(row.source_id) ?? null, summary: null }, now.getTime()).title;
  const byStory = Map.groupBy(rows, (row) => Number(row.story_id));
  const out = new Map<number, StorySummary>();
  for (const story of stories) {
    const id = Number(story.id);
    const own = byStory.get(id);
    if (!own?.length) continue;
    const { developments } = storyLine(own);
    // The kept reports as storyContent orders them: developments oldest first, then newest first by time.
    const reports = developments.flatMap((d) => d.members).sort((a, b) => b.at.getTime() - a.at.getTime());
    const text = currentStoryText(story, reports[0]!.title, admission.has(id), withdrawn.has(id));
    const facts = new Map(own.map((row) => [row.fact_id, row]));
    const guarded = admission.has(id) || withdrawn.has(id);
    out.set(id, {
      id,
      publicId: story.public_id,
      title: text.title,
      latest: text.latest,
      digestUpdatedAt: story.digest_updated_at,
      ...(text.digest ? readDigestDetail(text.digest_detail) : { keyChanges: [], next: [] }),
      reportCount: reports.length,
      sourceCount: new Set(reports.map((r) => r.source_id)).size,
      officialCount: reports.filter((r) => r.first_party).length,
      firstReportAt: story.first_report_at ?? reports.at(-1)!.at,
      latestAt: story.latest_at ?? reports[0]!.at,
      developments: developments
        .map((d) => {
          const fact = facts.get(d.factId)!;
          return {
            factId: fact.fact_public_id,
            title: developmentTitle(fact.fact_title, d.members, guarded),
            occurredAt: fact.occurred_at,
            firstReportAt: d.first,
            firstPublicAt: d.firstPublic,
            reportCount: d.members.length,
          };
        })
        .reverse(),
    });
  }
  return out;
}

/** Stories whose digest names a next step, with a featured report and one since `since`: what the calendar is read from. */
export async function readStoriesWithNext(since: Date, now: Date) {
  return sql<{ id: number; digest_detail: unknown; digest_updated_at: Date | null }[]>`
    SELECT st.id, st.digest_detail, st.digest_updated_at FROM stories st
    WHERE st.merged_into IS NULL AND st.digest IS NOT NULL AND st.latest_at >= ${since}
      AND jsonb_typeof(st.digest_detail->'next') = 'array' AND jsonb_array_length(st.digest_detail->'next') > 0
      AND EXISTS (SELECT 1 FROM publications p WHERE p.story_id = st.id AND ${selectedCondition(now)})`;
}

export async function relatedStories(storyId: number, now = new Date()) {
  const rows = await sql<{ id: number; public_id: string; title: string; relation: "storyline" | "related"; latest_at: Date | null }[]>`
    SELECT st.id,st.public_id::text, st.title, l.relation, st.latest_at FROM story_links l JOIN stories st ON st.id = l.other_id
    WHERE l.story_id = ${storyId} AND st.merged_into IS NULL ORDER BY st.latest_at DESC NULLS LAST LIMIT 8`;
  // One read for every neighbour's title, not each neighbour's whole page (TASK-0714).
  const neighbours = await readStorySummaries(
    rows.map((row) => Number(row.id)),
    now,
  );
  return rows.flatMap((row) => {
    const title = neighbours.get(Number(row.id))?.title;
    return title === undefined ? [] : [{ public_id: row.public_id, title, relation: row.relation, latest_at: row.latest_at }];
  });
}

/**
 * `heat: false` leaves the hourly series out for an answer that does not carry it (/api/v3), which saves its read.
 * `officials` is how many official reports to give, newest first: they are taken from every report of the story, so one
 * older than the hundred `timeline` carries is still among them.
 */
export async function loadStoryDetail(storyId: number, now = new Date(), { heat: withHeat = true, officials = 12 } = {}): Promise<StoryDetail | null> {
  const content = await storyContent(storyId, now);
  if (!content) return null;
  const { s, reports, developments } = content;
  // The rest of the page depends only on the story: read it together. Only hours observed in full are drawn (the chart leaves a gap otherwise).
  const [ranking, why, heat, related, background] = await Promise.all([
    latestHotRanking(),
    storyParticipation(storyId, now),
    withHeat ? publicHeatSeries(storyId, now) : [],
    relatedStories(storyId),
    readHistoricalBackground(s.public_id),
  ]);
  const entry = ranking?.entries.find((e) => e.storyId === storyId && e.evidenceHash === why?.evidenceHash) ?? null;
  const latestAt = s.latest_at ?? reports[0]!.at;
  // Without a digest or a summary of its own, the story opens with its first development's representative report.
  const origin = developments[developments.length - 1]?.representative;
  const originSummary = origin?.summary ?? origin?.source_excerpt;
  return {
    publicId: s.public_id,
    title: s.title,
    status: storyStatusFor(latestAt, now.getTime()),
    reportCount: reports.length,
    sourceCount: new Set(reports.map((r) => r.source_id)).size,
    officialCount: reports.filter((r) => r.first_party).length,
    firstReportAt: (s.first_report_at ?? reports[reports.length - 1]!.at).toISOString(),
    latestAt: latestAt.toISOString(),
    digest: s.digest,
    digestUpdatedAt: s.digest_updated_at?.toISOString() ?? null,
    // Older digests have no structure; the parts are only shown beside the digest they were written with.
    ...(s.digest ? readDigestDetail(s.digest_detail) : {}),
    summary: s.summary,
    excerpt: !s.digest && !s.summary && originSummary ? { text: originSummary, sourceName: origin!.source_name } : null,
    latest: s.latest,
    whyHot: {
      participants48h: why?.participants48h ?? 0,
      newParticipants6h: why?.newParticipants6h ?? 0,
      recentReports24h: why?.recentReports24h ?? 0,
      observationComplete: why?.complete ?? false,
      rank: entry?.rank ?? null,
      heat: entry?.heat ?? null,
    },
    developments: developments.map((d) => ({ ...d, representative: reportView(d.representative) })),
    officialReports: reports
      .filter((r) => r.first_party)
      .slice(0, officials)
      .map(reportView),
    timeline: reports.slice(0, 100).map(reportView),
    background,
    heat: heat.map((h): HeatPoint => ({ hour: h.hour.toISOString(), heat: Number(h.heat), participants: h.participants })),
    related: related.map((r) => ({ publicId: r.public_id, title: r.title, relation: r.relation, latestAt: r.latest_at?.toISOString() ?? null })),
  };
}

/** What an event's card says, without the rest of its page: no ranking, activity, neighbours or background is read. */
export async function loadStoryBrief(storyId: number, now: Date) {
  const content = await storyContent(storyId, now);
  if (!content) return null;
  const { s, reports, developments } = content;
  return {
    revision: s.version,
    title: s.title,
    status: storyStatusFor(s.latest_at ?? reports[0]!.at, now.getTime()),
    digest: s.digest,
    summary: s.summary,
    reportCount: reports.length,
    sourceCount: new Set(reports.map((r) => r.source_id)).size,
    developments,
    timeline: reports.slice(0, 100),
  };
}

const SPARK_HOURS = 24;

/** Hourly heat of the ranked stories over the day before the ranking, one slot per hour. */
async function sparklines(storyIds: number[], at: Date): Promise<Map<number, Array<number | null>>> {
  const end = Math.floor(at.getTime() / 3600000) * 3600000;
  const start = end - SPARK_HOURS * 3600000;
  // Every slot from 24 hours before to the ranking's hour, zero before a story's first report (TASK-0930).
  const series = await publicHeatSeriesMany(storyIds, at, SPARK_HOURS / 24, true);
  const rows = [...series].flatMap(([story_id, points]) => points.map((point) => ({ story_id, ...point })));
  const out = new Map<number, Array<number | null>>(storyIds.map((id) => [id, Array.from({ length: SPARK_HOURS + 1 }, () => null)]));
  for (const r of rows) {
    const slot = Math.round((r.hour.getTime() - start) / 3600000);
    const line = out.get(Number(r.story_id));
    if (line && slot >= 0 && slot <= SPARK_HOURS) line[slot] = Number(r.heat);
  }
  return out;
}

/**
 * Each story's newest development title (storyLine), named as on the story page (developmentTitle). Exported for tests.
 * `known` passes checks this request already made for these stories (the hot ranking's), so they are not read again.
 */
export async function newestDevelopments(storyIds: number[], now: Date, known?: RankingChecks): Promise<Map<number, string>> {
  const ids = [...new Set(storyIds)];
  if (!ids.length) return new Map();
  const [rows, admission, withdrawn] = await Promise.all([
    readStoryReportLines(ids, now),
    known?.admission ?? originalPostAffectedStories(ids),
    known?.withdrawn ?? storiesWithdrawalAffected(ids),
  ]);
  const out = new Map<number, string>();
  for (const id of ids) {
    const own = rows.filter((r) => r.story_id === id);
    const last = storyLine(own).developments.at(-1);
    const factTitle = own.find((r) => r.fact_id === last?.factId)?.fact_title ?? "";
    if (last) out.set(id, developmentTitle(factTitle, last.members, admission.has(id) || withdrawn.has(id)));
  }
  return out;
}

export async function loadHot(): Promise<HotResponse> {
  const ranking = await latestHotRanking();
  if (!ranking) return { computedAt: null, ruleVersion: null, windowHours: 48, entries: [] };
  const at = new Date(ranking.computedAt);
  // The ranking read already checked original-post grants and withdrawals for every listed story: one check per request.
  const [sparks, extras, newest] = await Promise.all([
    sparklines(
      ranking.entries.map((e) => e.storyId),
      at,
    ),
    rankingExtras(ranking),
    newestDevelopments(
      ranking.entries.map((e) => e.storyId),
      new Date(),
      ranking.checks,
    ),
  ]);
  return {
    computedAt: ranking.computedAt,
    ruleVersion: ranking.ruleVersion,
    // The window the ranking was computed with: 72 hours every day since TASK-0642; a ranking stored before it keeps its own value.
    windowHours: Number(ranking.coverage?.windowHours) || 48,
    entries: ranking.entries.map((e) => {
      const text = extras.text(e);
      return {
        rank: e.rank,
        story: { publicId: e.storyPublicId, title: e.title },
        heat: e.heat,
        trend: e.trend,
        trendPct: e.trendPct,
        badges: e.badges,
        participantCount: e.participantCount,
        sourceCount: e.sourceCount,
        signalCount: e.signalCount,
        reportCount: e.reportCount,
        sourceNames: e.sourceNames,
        latestAt: e.latestAt,
        firstReportAt: e.firstReportAt,
        representative: e.representativeItemId
          ? { id: e.representativeItemId, url: e.representativeUrl ?? "", sourceName: e.representativeSource ?? "" }
          : null,
        spark: sparks.get(e.storyId) ?? [],
        summary: text.summary,
        // The same 最新进展 as the story page: the newest development of its line, not a separately written sentence.
        latest: newest.has(e.storyId) ? newest.get(e.storyId)! : text.latest,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// v1 shapes (ranks and counts only; no heat values)
// ---------------------------------------------------------------------------

/** The public API, MCP and RSS keep the top 10; the web page lists every qualified event (TASK-0642). */
export const V1_HOT_LIMIT = 10;

export async function v1HotTopics() {
  const ranking = await latestHotRanking();
  const items = (ranking?.entries ?? []).slice(0, V1_HOT_LIMIT).map((e) => ({
    rank: e.rank,
    id: e.representativeItemId ?? e.storyPublicId,
    title: e.title,
    source: { name: e.representativeSource ?? e.sourceNames[0] ?? SITE.name },
    links: {
      original: e.representativeUrl ?? storyUrl(e.storyPublicId),
      story: storyUrl(e.storyPublicId),
    },
    sourceCount: e.sourceCount,
    signalCount: e.signalCount,
    participantCount: e.participantCount,
    sourceNames: e.sourceNames,
    latestAt: new Date(e.latestAt).toISOString(),
  }));
  return { schemaVersion: 1 as const, count: items.length, items };
}

export async function v1Story(storyId: number) {
  const now = new Date();
  const content = await storyContent(storyId, now);
  if (!content) return null;
  const { s, reports, developments } = content;
  const latestAt = s.latest_at ?? reports[0]!.at;
  const neighbors = (await relatedStories(storyId)).map((r) => ({
    publicId: r.public_id,
    title: r.title,
    relation: r.relation,
    links: { api: siteUrl(`/api/v1/stories/${r.public_id}`) },
  }));
  return {
    schemaVersion: 1 as const,
    story: {
      publicId: s.public_id,
      title: s.title,
      status: storyStatusFor(latestAt, now.getTime()) === "settled" ? ("settled" as const) : ("active" as const),
      sourceCount: new Set(reports.map((r) => r.source_id)).size,
      reportCount: reports.length,
      firstReportAt: (s.first_report_at ?? reports[reports.length - 1]!.at).toISOString(),
      latestAt: latestAt.toISOString(),
      // The story page's 最新进展: the newest development of the line.
      latest: developments[0]?.title ?? s.latest ?? s.title,
      digest: s.digest,
      digestUpdatedAt: s.digest_updated_at?.toISOString() ?? null,
      reports: reports.slice(0, 50).map((r) => ({
        id: r.id,
        title: r.title,
        summary: r.summary,
        source: { name: r.source_name, firstParty: r.first_party },
        // A report whose source gave only a date sits at the start of that day in Beijing (BR-TIME-01), never at a stored foreign midnight.
        publishedAt: readerAnchor(r.at, r.at, r.sourceTime).toISOString(),
        links: { original: r.url },
      })),
      storyline: neighbors.filter((n) => n.relation === "storyline"),
      related: neighbors.filter((n) => n.relation === "related"),
    },
  };
}

export async function publicStoryVersion(id: number): Promise<number> {
  const [row] = await sql<{ version: number }[]>`SELECT version FROM stories WHERE id=${id}`;
  return row?.version ?? 1;
}
/** Narrow event directory from the same currently public, eligible material scope. */
export async function publicStoryDirectory(q: z.infer<typeof V3EventsQuery>) {
  const topic = q.topic ? await loadTopicTags(q.topic) : null;
  if (q.topic && !topic) return [];
  const now = new Date(),
    geo = newsJurisdictionScope(q.jurisdiction),
    start = q.on ?? q.from,
    end = q.on ?? q.to;
  const matchers = readMatcherValues(q.mineral, topic, geo.jurisdictionCodes, searchTerms(q.q ?? ""), geo.jurisdictionRecipe);
  const query = {
    category: q.category ?? null,
    source: q.source ?? null,
    jurisdiction: q.jurisdiction ?? null,
    jurisdictionCodes: geo.jurisdictionCodes,
    jurisdictionRecipe: geo.jurisdictionRecipe,
    rangeStart: start ? beijingMidnight(start) : null,
    rangeEnd: end ? beijingMidnight(addDays(end, 1)) : null,
    selected: q.view === "featured",
    merged: q.status === "merged",
    now,
  };
  return withCustomPlans((db) => readPublicStoryDirectory(db, query, matchers));
}
