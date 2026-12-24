import { CURRENT_SOURCE_TIME, publicSourceTime, readerAnchor, sourceInstant } from "./source-time.ts";
import { attachRepresentativePriority, pickRepresentative, type RepresentativeIdentity } from "./representative.ts";
import { readerAttribution, attachSourcePolicies } from "./reader-context.ts";
import { JURISDICTIONS, jurisdictionDescendants } from "@amp/industry/jurisdictions";
import { geographyRecipe, compatibleGeographyRecipes } from "../editorial/geography.ts";
import type { ReadMatcherValues } from "./mentions.ts";
// Public read layer, item level. Every exit (site API, v1, RSS, MCP, sitemap) reads
// items through these functions; visibility, release gate and body licences are applied here.
import { categoryFilterKeys, isCategoryFilterKey, toPublicApiCategory, type CategoryFilterKey, type ChannelKey } from "@amp/contracts/taxonomy";
import { LEGACY_MINING_CATEGORY_KEYS, LEGACY_MINING_CATEGORY_TARGETS, isLegacyMiningCategoryKey } from "@amp/contracts/mining-taxonomy";
import { addCalendarMonths, addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { AUTOMATIC_BACKFILL_REASONS } from "../content/timeline.ts";
import type { XPostData } from "../content/materials.ts";
import type { FeedItemSummary, ItemSummary, SourceKind } from "@amp/contracts/site";
import { sql, type Db, type Tx } from "../db.ts";
import { SELECTION } from "@amp/industry/selection";
import { publicationTextMatches, publicBodyTextMatches } from "./read-predicates.ts";
import { displayTags, independentSelectedSources } from "./rules.ts";
import { postFeedView, publicPostSummary } from "./post-view.ts";
import { config } from "../config.ts";
import { cached } from "../lib/cache.ts";
import { placeholderClockSources } from "../content/date-evidence.ts";
import { midnightClock } from "../sources/date-extraction.ts";

export interface ItemRow {
  post_summary_kind?: string | null;
  original_post_admission_required?: boolean | null;
  is_original_post?: boolean;
  x_post?: unknown;
  x_post_revision?: number | null;
  content_revision?: number;
  source_site_fulltext?: boolean;
  id: string;
  revision: number;
  title: string;
  original_title: string | null;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  eligible: boolean;
  channel: "news";
  url: string;
  published_at: Date | null;
  source_time?: unknown;
  first_public_at?: Date | null;
  discovered_at: Date;
  timeline_at: Date;
  /** Reading-group anchor for a selected item (timeline_at otherwise). */
  sort_at: Date;
  first_party: boolean;
  visibility: string;
  body_mode: "full" | "summary";
  syndicate: boolean;
  indexable: boolean;
  visible_after: Date | null;
  backfill: boolean;
  fact_id: number | null;
  story_id: number | null;
  source_id: string;
  source_name: string;
  source_policy?: unknown;
  source_kind: SourceKind;
  /** Participation mode of the source now (editorial, hot_signal, isolated). */
  source_mode: string;
  author: string | null;
  language: string | null;
  story_public_id: string | null;
  story_title: string | null;
  /** The English copy matching the current Chinese copy (TASK-0595); both null when there is none. */
  title_en?: string | null;
  summary_en?: string | null;
}

/** Columns every item listing selects. Internal judgement details never leave this layer. */
export const ITEM_COLUMNS = () => sql`
  p.article_id AS id, p.revision, p.title, p.original_title, p.title_en, p.summary_en,
  p.is_original_post,p.x_post->>'summaryKind' AS post_summary_kind,p.original_post_admission_required,p.x_post,p.x_post_revision,a.revision AS content_revision,
  coalesce(p.summary, CASE WHEN s.site_fulltext AND p.visibility = 'public' AND ${originalPostAdmissionCondition()} THEN p.source_excerpt END) AS summary, p.reason, p.category, p.tags, p.score,
  (${confirmedSelected()}) AS selected, p.eligible, p.channel, p.url, p.published_at, ${CURRENT_SOURCE_TIME()} AS source_time,p.first_public_at, p.discovered_at, p.timeline_at, p.sort_at, p.first_party, p.visibility,
  p.body_mode, p.syndicate, p.indexable, p.visible_after, p.backfill, p.fact_id, p.story_id,
  s.id AS source_id, s.name AS source_name, s.kind AS source_kind, s.participation_mode AS source_mode,s.site_fulltext AS source_site_fulltext,
  a.author, a.language,
  st.public_id::text AS story_public_id,
  st.title AS story_title`;

/** Public API listings never render article bodies or story metadata. */
export type ApiItemRow = Pick<
  ItemRow,
  | "id"
  | "title"
  | "original_title"
  | "summary"
  | "source_name"
  | "url"
  | "published_at"
  | "discovered_at"
  | "category"
  | "score"
  | "selected"
  | "reason"
  | "source_time"
> &
  Pick<ItemRow, "source_id" | "source_policy" | "is_original_post" | "post_summary_kind">;
export const API_ITEM_COLUMNS = () => sql`
  p.article_id AS id, p.title, p.original_title, p.summary, s.name AS source_name, p.url,s.id AS source_id,p.is_original_post,p.x_post->>'summaryKind' AS post_summary_kind,
  p.published_at,${CURRENT_SOURCE_TIME()} AS source_time,p.discovered_at, p.category, p.score, (${confirmedSelected()}) AS selected, p.reason`;
export const API_ITEM_FROM = () => sql`FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id=p.article_id`;

/** Apply the same current summary grant to every machine listing, including sync cursors. */
export async function protectApiPostRows<T extends ApiItemRow>(rows: T[], db: Db = sql, now = Date.now()): Promise<T[]> {
  const posts = rows.filter((row) => row.is_original_post);
  await attachSourcePolicies(posts, db);
  for (const row of posts) {
    row.original_title = null;
    Object.assign(row, publicPostSummary(row, now));
  }
  return rows;
}

/** A translation of an older revision is left out: the original changed after it (the worker translates it again). */
export const ITEM_FROM = () => sql`
  FROM publications p
  JOIN sources s ON s.id = p.source_id
  JOIN articles a ON a.id = p.article_id
  LEFT JOIN stories st ON st.id = p.story_id AND st.merged_into IS NULL
  LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh' AND tr.revision >= a.revision`;

/** Both flags are written together only by the current confirmed publication projection.
 * Legacy selected=true rows have selection_candidate=false until that projection is rebuilt.
 * Non-representative confirmed members remain selected; seat is a separate distribution choice.
 *
 * The selection gates, and which one each read uses:
 * - confirmedSelected() (this): reader-facing 精选 lists, the browse floor's exception and public counts.
 * - `NOT p.selected OR p.visible_after <= now`: the release delay only. A pick is held back until its release
 *   time on every list; this says nothing about whether it is a pick.
 * - bare `p.selected`: reads of a recent window (report candidates, the next-release time, full-text
 *   translation of picks) where the current projection writes both flags together; admin counts.
 */
export function confirmedSelected() {
  return sql`p.selected AND p.selection_candidate`;
}

/** Projection-only gate: unknown original-post classifications fail closed; ordinary articles are unchanged. */
export const originalPostAdmissionCondition = () =>
  sql`(${config.originalPostAdmissionEnabled} OR NOT p.is_original_post OR p.original_post_admission_required IS FALSE)`;

/** Preserve stored seats unless this admission gate removes that fact's ordinary representative. */
export async function admissionReplacementSeats(now: Date, db: Db = sql): Promise<string[]> {
  if (config.originalPostAdmissionEnabled) return [];
  const independent = independentSelectedSources();
  const rows = await db<{ article_id: string; fact_id: number; representative_priority: number; body_mode: string; score: number | null; timeline_at: Date }[]>`
    SELECT p.article_id,p.fact_id,p.representative_priority,p.body_mode,p.score,p.timeline_at FROM publications p
    WHERE ${selectedCondition(now)} AND p.source_id<>ALL(${independent}::text[])
      AND p.fact_id IN (SELECT blocked.fact_id FROM publications blocked WHERE blocked.seat AND blocked.is_original_post
        AND blocked.original_post_admission_required IS DISTINCT FROM false AND blocked.source_id<>ALL(${independent}::text[]))`;
  const facts = new Map<number, Array<(typeof rows)[number]>>();
  for (const row of rows) facts.set(row.fact_id, [...(facts.get(row.fact_id) ?? []), row]);
  return [...facts.values()].map((members) => pickRepresentative(members).article_id);
}

/**
 * The browse floor (Owner 2026-11-05): an unsearched "all" list (web, API, RSS) leaves out items scored below
 * SELECTION.browseFloor; picks and unscored items stay, and a search still finds everything. Empty when inactive.
 */
export function browseFloorCondition(active: boolean) {
  return active ? sql`AND (p.score IS NULL OR p.score >= ${SELECTION.browseFloor} OR ${confirmedSelected()})` : sql``;
}

/** Listed items: public, and a selected item only after its release gate. */
export function listedCondition(now: Date) {
  return sql`p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND (NOT p.selected OR p.visible_after <= ${now})`;
}

/** Selected set: the 精选 mark, 全部矿业动态, topics, v1 selected mode, RSS and daily issues. No age window. */
export function selectedCondition(now: Date) {
  return sql`p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND p.eligible AND ${confirmedSelected()} AND p.visible_after <= ${now}`;
}

/**
 * Homepage featured list and its category tabs. Three Beijing calendar months, by the article's
 * archive date (`timeline_at`), not the crawl time. Older picks leave this entrance only.
 */
export function featuredEntryCondition(now: Date) {
  const start = beijingMidnight(addCalendarMonths(beijingDate(now), -3));
  return sql`${selectedCondition(now)} AND p.timeline_at >= ${start}`;
}

export function channelCondition(channel: ChannelKey | null | undefined) {
  return sql`AND (${!channel || channel === "all"} OR (${channel === "firstParty"} AND p.first_party) OR (${channel !== "firstParty"} AND p.channel=${channel ?? null}))`;
}
/**
 * The stored keys a category filter matches (ADR-0031): a retired key covers its successors, and a current key
 * also covers rows still stored under a retired key whose only successor it is, so filters stay complete until
 * history is reclassified. A key split in two (company_project) is left to the model reclassification.
 */
export function categoryKeys(category: string | null | undefined): string[] | null {
  if (!category) return null;
  if (!isCategoryFilterKey(category)) return [category];
  const keys: string[] = categoryFilterKeys(category);
  if (isLegacyMiningCategoryKey(category)) return keys;
  const retired = LEGACY_MINING_CATEGORY_KEYS.filter((key) => {
    const targets = LEGACY_MINING_CATEGORY_TARGETS[key];
    return targets.length === 1 && targets[0] === category;
  });
  return [...keys, ...retired];
}
export function categoryCondition(category: CategoryFilterKey | null | undefined) {
  return sql`AND (${!category} OR p.category=ANY(${categoryKeys(category) ?? []}::text[]))`;
}

export function tagCondition(values: ReadMatcherValues) {
  return sql`AND (${values.tagTags}::text[] IS NULL OR p.tags && ${values.tagTags}::text[] OR ${publicationTextMatches(values.tagText)})`;
}
export function topicCondition(values: ReadMatcherValues) {
  return sql`AND (${values.topicTags}::text[] IS NULL OR CASE WHEN ${values.topicJurisdiction}::text IS NOT NULL
    THEN ${currentGeographyMatch(values.topicJurisdiction, values.topicJurisdictionCodes, values.topicRecipe)}
    ELSE p.tags && ${values.topicTags}::text[] OR ${publicationTextMatches(values.topicText)} END)`;
}

export function toItemSummary(row: ItemRow): ItemSummary {
  const copy = publicPostSummary(row);
  return {
    id: row.id,
    revision: row.revision,
    title: copy.title,
    originalTitle: row.is_original_post ? null : row.original_title,
    summary: copy.summary,
    reason: row.selected ? copy.reason : null,
    source: {
      id: row.source_id,
      name: row.source_name,
      kind: row.source_kind,
      firstParty: row.first_party,
    },
    links: { original: row.url },
    publishedAt: sourceInstant(row.source_time)?.toISOString() ?? null,
    sourceTime: publicSourceTime(row.source_time),
    firstPublicAt: row.first_public_at?.toISOString() ?? null,
    discoveredAt: row.discovered_at.toISOString(),
    timelineAt: readerAnchor(row.timeline_at, row.published_at, row.source_time).toISOString(),
    category: toPublicApiCategory(row.category),
    tags: displayTags(row.tags),
    // One decimal: scores are weighted from one-decimal axes (industry/selection.ts).
    score: row.score === null ? null : Math.round(Number(row.score) * 10) / 10,
    selected: row.selected,
    channel: row.channel,
    story: row.story_public_id ? { publicId: row.story_public_id, title: row.story_title ?? "" } : null,
  };
}

/**
 * The English title and summary the English interface shows (TASK-0595), or null: the pages then show the Chinese
 * copy. Website responses only; machine exits (v1, RSS, MCP, sync) do not carry it.
 */
export function englishCopyOf(row: Pick<ItemRow, "title_en" | "summary_en" | "is_original_post">): { title: string; summary: string } | null {
  return !row.is_original_post && row.title_en && row.summary_en ? { title: row.title_en, summary: row.summary_en } : null;
}

/** Project the shared public article into the exact fields a site card renders. */
export function toFeedItemSummary(row: ItemRow): FeedItemSummary {
  const item = toItemSummary(row);
  return {
    id: item.id,
    title: item.title,
    summary: item.summary,
    reason: item.reason,
    source: { name: item.source.name },
    attribution: readerAttribution(row.source_name, row.url, row.source_policy),
    publishedAt: item.publishedAt,
    sourceTime: item.sourceTime,
    firstPublicAt: item.firstPublicAt,
    timelineAt: item.timelineAt,
    category: item.category,
    tags: item.tags,
    score: item.score,
    selected: item.selected,
    channel: item.channel,
    ...(row.is_original_post ? { x: postFeedView(row) } : {}),
    ...withEnglish(row),
  };
}
const withEnglish = (row: ItemRow) => {
  const english = englishCopyOf(row);
  return english ? { english } : {};
};

export async function fetchItemsByIds(ids: string[], db: Db = sql): Promise<Map<string, ItemRow>> {
  if (ids.length === 0) return new Map();
  const rows = await db<ItemRow[]>`SELECT ${ITEM_COLUMNS()} ${ITEM_FROM()} WHERE p.article_id IN ${db(ids)} AND ${originalPostAdmissionCondition()}`;
  await attachSourcePolicies(rows, db);
  for (const row of rows) Object.assign(row, publicPostSummary(row));
  return new Map(rows.map((r) => [r.id, r]));
}

/** Both branches bind to the article's current source revision, not the publication's independent revision counter. */
export function newsJurisdictionScope(value: string | null | undefined) {
  return { jurisdictionCodes: jurisdictionDescendants(value ?? ""), jurisdictionRecipe: geographyRecipe(), jurisdictionRecipes: compatibleGeographyRecipes() };
}
export function jurisdictionCondition(value: string | null, descendants: string[] | undefined, recipe: string, _values: ReadMatcherValues) {
  // Country filters use evidenced locations; country mentions remain available through text search.
  return sql`AND (${value}::text IS NULL OR ${currentGeographyMatch(value, descendants ?? [], recipe)})`;
}
/**
 * Cross-lane facet port: known membership only; unknown also counts partially inspected material. No cache or paid work.
 * With a range, only items whose archive time (`timeline_at`) falls in it count (the reader's news map).
 */
export async function currentNewsJurisdictionCounts(range?: { from: Date; to: Date }): Promise<{ counts: Record<string, number>; unknown: number }> {
  const now = new Date(),
    rows = await sql<{ codes: string[] | null; state: string | null }[]>`
    SELECT g.jurisdictions AS codes, g.state
    FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id
    LEFT JOIN publication.news_geography g ON g.article_id=p.article_id AND g.article_revision=a.revision AND g.analysis_id IS NOT DISTINCT FROM p.analysis_id AND g.recipe=ANY(${compatibleGeographyRecipes()}::text[])
    WHERE p.channel='news' AND s.lane='news' AND s.participation_mode='editorial' AND p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND (NOT p.selected OR p.visible_after<=${now})
      ${publicationDateCondition(range?.from, range?.to)}`;
  const counts = Object.fromEntries(JURISDICTIONS.map((j) => [j.id, 0]));
  let unknown = 0;
  for (const row of rows) {
    if (!row.state || row.state === "unknown" || row.state === "partial") unknown += 1;
    for (const id of jurisdictionHits(row.codes ?? [])) counts[id] = (counts[id] ?? 0) + 1;
  }
  return { counts, unknown };
}

/**
 * The all-time counts the shared country list shows (/api/site/jurisdictions), kept for 60 seconds like the news map
 * (site/stats.ts loadNewsMap): every filtered page reads that list, and a full count per page view is not needed.
 */
const allTimeJurisdictionCounts = cached(() => currentNewsJurisdictionCounts(), { freshMs: 60_000, maxStaleMs: 60_000 });
export function cachedNewsJurisdictionCounts(): Promise<{ counts: Record<string, number>; unknown: number }> {
  return allTimeJurisdictionCounts.get();
}

/** For each code, the jurisdictions whose country filter covers it: itself and the ones above it. */
const COVERED_BY = new Map<string, string[]>();
for (const { id } of JURISDICTIONS) for (const code of jurisdictionDescendants(id)) COVERED_BY.set(code, [...(COVERED_BY.get(code) ?? []), id]);

/** The jurisdictions whose country filter shows an item with these evidenced codes (as currentGeographyMatch). */
export function jurisdictionHits(codes: readonly string[]): string[] {
  return [...new Set(codes.flatMap((code) => COVERED_BY.get(code) ?? []))];
}

/** Public evidence used by the event judge, bound to the caller's current material revisions. */
export async function newsRelationJurisdictions(materials: { id: string; revision: number }[], db: Db = sql) {
  if (!materials.length) return [];
  const rows = await db<
    { id: string; revision: number; jurisdiction: string | null }[]
  >`SELECT article_id AS id,article_revision AS revision,primary_jurisdiction AS jurisdiction
    FROM publication.news_geography WHERE article_id=ANY(${materials.map((m) => m.id)}::text[])`;
  return rows.filter((r) => materials.some((m) => m.id === r.id && m.revision === r.revision));
}
export async function publicNewsDigestInput(ids: string[], db: Db = sql) {
  return db<{ article_id: string; title: string; summary: string | null }[]>`SELECT article_id,title,summary FROM publications p
    WHERE article_id=ANY(${ids}::text[]) AND visibility='public' AND ${originalPostAdmissionCondition()} AND eligible ORDER BY article_id`;
}

/**
 * Public news for explicit news/policy navigation: the current public state, applied on every read, so a withdrawn
 * or hidden report disappears at once. The links themselves come from publication.news_links (TASK-0567).
 */
const newsLinkPublic = () => sql`p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND s.participation_mode='editorial'
  AND (NOT p.selected OR p.visible_after<=now())`;

/** Public news whose stored links include the URL: a lookup in the links index; no article body is read. */
export async function readPublicNewsLinking(url: string, limit: number, db: Db = sql) {
  return db<{ id: string; title: string; timeline_at: Date }[]>`SELECT p.article_id AS id,p.title,p.timeline_at
    FROM publication.news_links l JOIN publications p ON p.article_id=l.article_id JOIN sources s ON s.id=p.source_id
    WHERE l.urls @> ARRAY[${url}::text] AND ${newsLinkPublic()}
    ORDER BY p.timeline_at DESC,p.article_id DESC LIMIT ${limit}`;
}

/**
 * News whose stored links were read after the cursor, oldest first (TASK-0923 新闻反查官方原文): the policy line looks
 * among them for official originals its sources would accept. Only rows already read (urls not null). Not filtered on
 * the report's public state: a report that becomes public later keeps its links' timestamp and would be passed by the
 * cursor, and the official original is judged on its own (source pattern, permission, identity, gate), never shown as
 * news. The timestamp travels as Postgres text with microseconds; a JS Date would cut it to milliseconds and re-read the row.
 */
export async function readNewsLinksAfter(after: { updatedAt: string; articleId: string }, limit: number, db: Db = sql) {
  return db<{ article_id: string; updated_at: string; urls: string[] }[]>`SELECT l.article_id,l.updated_at::text AS updated_at,l.urls
    FROM publication.news_links l WHERE l.urls IS NOT NULL AND (l.updated_at,l.article_id)>(${after.updatedAt}::text::timestamptz,${after.articleId})
    ORDER BY l.updated_at,l.article_id LIMIT ${Math.min(Math.max(limit, 1), 1000)}`;
}

/** Public news whose links have not been read yet (the publication.news-links repair has them queued). */
export async function readPublicNewsLinksPending(db: Db = sql) {
  const rows = await db<{ id: string }[]>`SELECT p.article_id AS id
    FROM publication.news_links l JOIN publications p ON p.article_id=l.article_id JOIN sources s ON s.id=p.source_id
    WHERE l.urls IS NULL AND ${newsLinkPublic()}`;
  return rows.map((row) => row.id);
}

/** One public report's explicit links as stored, or its body while they have not been read yet. */
export async function readPublicNewsLinks(articleId: string) {
  const [row] = await sql<{ urls: string[] | null; body_html: string | null }[]>`SELECT l.urls,CASE WHEN l.urls IS NULL THEN a.body_html END AS body_html
    FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id
    LEFT JOIN publication.news_links l ON l.article_id=p.article_id
    WHERE p.article_id=${articleId} AND ${newsLinkPublic()}`;
  return row ?? null;
}

/**
 * Public news among `among` whose body contains the URL: only for reports whose links are not read yet, so the
 * caller passes those articles; the body text is a candidate test, the caller confirms the explicit link.
 */
export async function readPublicNewsLinkCandidates(officialUrl: string, among: string[], db: Db = sql) {
  const urlPattern = `%${officialUrl.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
  return db<{ id: string; title: string; timeline_at: Date; body_html: string }[]>`SELECT p.article_id AS id,p.title,p.timeline_at,a.body_html
    FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id
    WHERE p.article_id=ANY(${among}::text[]) AND ${newsLinkPublic()} AND a.body_html LIKE ${urlPattern}
    ORDER BY p.timeline_at DESC,p.article_id DESC LIMIT 100`;
}

/** The current body of each article, share-locked until the caller's transaction ends (link projection repair). */
export async function newsLinkBodies(ids: string[], tx: Tx) {
  return tx<{ id: string; revision: number; body_html: string | null }[]>`SELECT id,revision,body_html FROM articles
    WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
}

export interface NewsGeographyArticle {
  id: string;
  revision: number;
  url: string;
  title: string;
  body_text: string | null;
  body_html: string | null;
  excerpt: string | null;
  body_status: string;
  x_post: XPostData | null;
  x_article: { title?: string; text?: string } | null;
}

/**
 * One article's current text, share-locked until the caller's transaction ends (place role repair). Publishing holds
 * the article row while it writes the geography projection, so the same lock keeps the two apart. One article at a time:
 * publishing can hold several articles, and a second one locked here could deadlock with it.
 */
export async function newsGeographyArticle(id: string, tx: Tx): Promise<NewsGeographyArticle | null> {
  const [row] = await tx<NewsGeographyArticle[]>`SELECT id,revision,url,title,body_text,body_html,excerpt,body_status,x_post,x_article FROM articles
    WHERE id=${id} FOR SHARE`;
  return row ?? null;
}

/** Beijing day bounds apply to the timeline; source dates and their precision remain unchanged. */
export function publicationDateCondition(start: Date | null | undefined, end: Date | null | undefined) {
  return sql`AND (${start ?? null}::timestamptz IS NULL OR p.timeline_at>=${start ?? null})
    AND (${end ?? null}::timestamptz IS NULL OR p.timeline_at<${end ?? null})`;
}

/** Geography qualification stays in this established article/publication read port. */
export function currentGeographyMatch(code: string | null, codes: string[], recipe: string) {
  return sql`CASE WHEN ${code}='unknown' THEN EXISTS (SELECT 1 FROM articles ga LEFT JOIN publication.news_geography g
    ON g.article_id=ga.id AND g.article_revision=ga.revision AND g.analysis_id IS NOT DISTINCT FROM p.analysis_id AND g.recipe=ANY(${compatibleGeographyRecipes(recipe)}::text[])
    WHERE ga.id=p.article_id AND (g.state IS NULL OR g.state IN ('unknown','partial')))
    WHEN ${code}='none' THEN EXISTS (SELECT 1 FROM articles ga LEFT JOIN publication.news_geography g
      ON g.article_id=ga.id AND g.article_revision=ga.revision AND g.analysis_id IS NOT DISTINCT FROM p.analysis_id AND g.recipe=ANY(${compatibleGeographyRecipes(recipe)}::text[])
      WHERE ga.id=p.article_id AND g.state='none')
    ELSE EXISTS (SELECT 1 FROM articles ga JOIN publication.news_geography g
      ON g.article_id=ga.id AND g.article_revision=ga.revision AND g.analysis_id IS NOT DISTINCT FROM p.analysis_id AND g.recipe=ANY(${compatibleGeographyRecipes(recipe)}::text[])
      WHERE ga.id=p.article_id AND g.jurisdictions && ${codes}::text[]) END`;
}
export interface PublicReadScope {
  category: string | null;
  source: string | null;
  jurisdiction: string | null;
  jurisdictionCodes: string[];
  jurisdictionRecipe: string;
  rangeStart: Date | null;
  rangeEnd: Date | null;
  selected: boolean;
}

export interface PublicApiReadScope extends PublicReadScope {
  by: "timeline" | "published";
  now: Date;
  windowStart: Date | null;
  afterAt: Date | null;
  afterId: string | null;
  limit: number;
}
export interface PublicStoryReadScope extends PublicReadScope {
  merged: boolean;
  now: Date;
}
export async function readPublicApiItems(db: Db, query: PublicApiReadScope, matchers: ReadMatcherValues): Promise<Array<ApiItemRow & { sort_at: Date }>> {
  const countryScope = !!query.jurisdiction || !!matchers.topicJurisdiction;
  const replacements = query.selected && !countryScope ? await admissionReplacementSeats(query.now, db) : [];
  const sort = sql`CASE WHEN ${query.by}='published' THEN coalesce(p.published_at,p.discovered_at) WHEN ${query.selected} THEN p.sort_at ELSE p.timeline_at END`;
  const rows = await db<(ApiItemRow & { sort_at: Date })[]>`SELECT ${API_ITEM_COLUMNS()},${sort} AS sort_at ${API_ITEM_FROM()}
    WHERE p.visibility='public' AND ${originalPostAdmissionCondition()} AND (NOT p.selected OR p.visible_after<=${query.now})
      AND p.eligible AND (${!query.selected} OR (${confirmedSelected()} AND (${countryScope} OR p.seat OR p.article_id=ANY(${replacements}::text[]))))
      ${browseFloorCondition(!query.selected && !matchers.term0.active)}

    AND (${categoryKeys(query.category)}::text[] IS NULL OR p.category=ANY(${categoryKeys(query.category)}::text[]))
    AND (${query.source}::text IS NULL OR p.source_id=${query.source})
    ${publicationDateCondition(query.rangeStart, query.rangeEnd)}
    AND (${matchers.tagTags}::text[] IS NULL OR p.tags && ${matchers.tagTags}::text[] OR (${matchers.tagText.active} AND ${publicationTextMatches(matchers.tagText)}))
    ${topicCondition(matchers)}
    ${jurisdictionCondition(query.jurisdiction, query.jurisdictionCodes, query.jurisdictionRecipe, matchers)}
    AND (${!matchers.term0.active} OR ${publicationTextMatches(matchers.term0)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term0)} OFFSET 0))
    AND (${!matchers.term1.active} OR ${publicationTextMatches(matchers.term1)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term1)} OFFSET 0))
    AND (${!matchers.term2.active} OR ${publicationTextMatches(matchers.term2)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term2)} OFFSET 0))
    AND (${!matchers.term3.active} OR ${publicationTextMatches(matchers.term3)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term3)} OFFSET 0))
    AND (${!matchers.term4.active} OR ${publicationTextMatches(matchers.term4)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term4)} OFFSET 0))
    AND (${!matchers.term5.active} OR ${publicationTextMatches(matchers.term5)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term5)} OFFSET 0))
    AND (${query.windowStart}::timestamptz IS NULL OR ${sort}>=${query.windowStart}) AND ${sort}<=${query.now}
    AND (${query.afterAt}::timestamptz IS NULL OR (${sort},p.article_id)<(${query.afterAt},${query.afterId}))
    ORDER BY ${sort} DESC,p.article_id DESC LIMIT ${query.limit}`;
  return protectApiPostRows(rows, db, query.now.getTime());
}
export async function readPublicStoryDirectory(db: Db, query: PublicStoryReadScope, matchers: ReadMatcherValues): Promise<Array<{ id: string; latest: Date }>> {
  return db<{ id: string; latest: Date }[]>`SELECT st.public_id::text AS id,max(p.timeline_at) AS latest
    FROM stories st JOIN publications p ON p.story_id=st.id
    WHERE ((${query.merged} AND st.merged_into IS NOT NULL) OR (${!query.merged} AND st.merged_into IS NULL))
      AND p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND (NOT p.selected OR p.visible_after<=${query.now}) AND (${!query.selected} OR (${confirmedSelected()}))
      ${browseFloorCondition(!query.selected && !matchers.term0.active)}

    AND (${categoryKeys(query.category)}::text[] IS NULL OR p.category=ANY(${categoryKeys(query.category)}::text[]))
    AND (${query.source}::text IS NULL OR p.source_id=${query.source})
    ${publicationDateCondition(query.rangeStart, query.rangeEnd)}
    AND (${matchers.tagTags}::text[] IS NULL OR p.tags && ${matchers.tagTags}::text[] OR (${matchers.tagText.active} AND ${publicationTextMatches(matchers.tagText)}))
    ${topicCondition(matchers)}
    ${jurisdictionCondition(query.jurisdiction, query.jurisdictionCodes, query.jurisdictionRecipe, matchers)}
    AND (${!matchers.term0.active} OR ${publicationTextMatches(matchers.term0)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term0)} OFFSET 0))
    AND (${!matchers.term1.active} OR ${publicationTextMatches(matchers.term1)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term1)} OFFSET 0))
    AND (${!matchers.term2.active} OR ${publicationTextMatches(matchers.term2)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term2)} OFFSET 0))
    AND (${!matchers.term3.active} OR ${publicationTextMatches(matchers.term3)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term3)} OFFSET 0))
    AND (${!matchers.term4.active} OR ${publicationTextMatches(matchers.term4)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term4)} OFFSET 0))
    AND (${!matchers.term5.active} OR ${publicationTextMatches(matchers.term5)} OR EXISTS (SELECT 1 FROM pool_search ps WHERE ps.article_id=p.article_id AND ${publicBodyTextMatches(matchers.term5)} OFFSET 0))
    GROUP BY st.public_id ORDER BY latest DESC,st.public_id DESC`;
}

/** Reports reuse current item qualification but machine citations never use the website excerpt fallback. */
export async function fetchMachineReportItems(ids: string[]): Promise<Map<string, ItemRow>> {
  if (!ids.length) return new Map();
  const rows = await sql<(ItemRow & { machine_summary: string | null })[]>`SELECT ${ITEM_COLUMNS()},p.summary AS machine_summary
    ${ITEM_FROM()} WHERE p.article_id IN ${sql(ids)} AND ${originalPostAdmissionCondition()}`;
  await attachSourcePolicies(rows);
  return new Map(rows.map((row) => [row.id, { ...row, ...publicPostSummary({ ...row, summary: row.machine_summary }) }]));
}

/** Version, withdrawal and original time for event evidence, inside the caller's transaction. */
export async function readGroupingEvidencePublications(articleIds: string[], db: Db) {
  if (!articleIds.length) return [];
  return db<{ article_id: string; revision: number; withdrawn: boolean; order_time: string }[]>`
    SELECT article_id,revision,(visibility='withdrawn' OR operator_withdrawn OR (${originalPostAdmissionCondition()}) IS FALSE) AS withdrawn,
    (extract(epoch from coalesce(published_at,discovered_at))*1000000)::bigint::text AS order_time
    FROM publications p WHERE article_id=ANY(${articleIds}::text[])`;
}

/** The title and summary of each publication, whatever its state: the text event recall compares (events/relate.ts reportText). */
export async function readGroupingReportTexts(articleIds: string[], db: Db = sql) {
  if (!articleIds.length) return [];
  return db<{ article_id: string; title: string; summary: string | null }[]>`
    SELECT article_id,title,summary FROM publications WHERE article_id=ANY(${articleIds}::text[])`;
}

/**
 * News items whose public title contains one of the given LIKE patterns, by original time since `since`:
 * the publication side of document-identity recall (events/group.ts). Titles only, no text or state.
 */
export async function readDocumentTitleMatches(patterns: string[], since: Date, limit: number, db: Db = sql) {
  if (!patterns.length) return [];
  return db<{ article_id: string; title: string; original_title: string | null }[]>`SELECT p.article_id,p.title,p.original_title FROM publications p
    WHERE p.timeline_at>${since} AND (p.title LIKE ANY(${patterns}::text[]) OR p.original_title LIKE ANY(${patterns}::text[]))
    ORDER BY p.timeline_at DESC,p.article_id LIMIT ${limit}`;
}

/**
 * The selected cards readers were first shown after `since`, the latest `limit` of them, each with the live story it
 * belongs to: what story convergence reads to look for two stories about one event (pipeline/events/converge.ts).
 * A card is a selected report readers see in the selected list: it holds a seat, or stands in for a seat the
 * admission gate hides (admissionReplacementSeats). The other selected reports of a fact are not read.
 * shown_at is the first public time, or the archive time of a row published before that time was recorded.
 */
export async function readStoryKeyCards(since: Date, now: Date, limit: number, db: Db = sql) {
  const replacements = await admissionReplacementSeats(now, db);
  return db<
    { article_id: string; story_id: number; title: string; summary: string | null; original_title: string | null; source_id: string; shown_at: Date }[]
  >`
    SELECT p.article_id,p.story_id,p.title,p.summary,p.original_title,p.source_id,coalesce(p.first_public_at,p.timeline_at) AS shown_at
    FROM publications p JOIN stories st ON st.id=p.story_id AND st.merged_into IS NULL
    WHERE ${selectedCondition(now)} AND (p.seat OR p.article_id=ANY(${replacements}::text[])) AND coalesce(p.first_public_at,p.timeline_at)>${since}
    ORDER BY shown_at DESC,p.article_id LIMIT ${limit}`;
}

export interface GroupingSelectionSnapshot extends Partial<RepresentativeIdentity> {
  article_id: string;
  source_id: string;
  material_revision: number;
  publication_revision: number;
  fact_id: number | null;
  title: string;
  summary: string | null;
  source_name: string;
  first_party: boolean;
  published_at: Date | null;
  discovered_at: Date;
  timeline_at: Date;
  body_mode: string;
  score: number | null;
}

/** Only already visible, current confirmed picks can be evidence of what readers have seen. */
export async function readGroupingSelectionSnapshot(excludeArticleId: string, factIds: number[], db: Db = sql, selectedIds?: string[]) {
  const rows = await db<GroupingSelectionSnapshot[]>`SELECT p.article_id,p.source_id,a.revision AS material_revision,p.revision AS publication_revision,
    p.fact_id,p.title,p.summary,s.name AS source_name,p.first_party,p.published_at,p.discovered_at,p.timeline_at,p.body_mode,p.score
    FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id
    WHERE p.article_id<>${excludeArticleId} AND p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND p.selected AND p.visible_after<=now()
      AND a.grouping_status='complete' AND a.grouping_input_revision=a.revision
      AND (${selectedIds ?? null}::text[] IS NULL OR p.article_id=ANY(${selectedIds ?? []}::text[]))
      AND (${selectedIds !== undefined} OR p.fact_id=ANY(${factIds}::bigint[]) OR (p.discovered_at>now()-interval '60 days' AND (p.fact_id IS NULL OR p.discovered_at<=now()-interval '14 days')))
    ORDER BY p.timeline_at DESC,p.article_id`;
  return attachRepresentativePriority(rows, db);
}

export function readConfirmedGroupingItems(ids: string[], db: Db = sql) {
  return readGroupingSelectionSnapshot("", [], db, ids);
}

/** Current public seats of the requested inputs; withdrawn or unreleased copies are never repair candidates. */
export async function selectedGroupingRecipeInputs(ids: string[], db: Db) {
  if (!ids.length) return [];
  const replacements = await admissionReplacementSeats(new Date(), db);
  return db<{ article_id: string; source_id: string; fact_id: number | null }[]>`SELECT article_id,source_id,fact_id FROM publications p
    WHERE p.article_id=ANY(${ids}::text[]) AND p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND ${confirmedSelected()} AND (p.seat OR p.article_id=ANY(${replacements}::text[])) AND p.visible_after<=now()
      AND NOT p.operator_withdrawn`;
}

/** Historical sync cursors carry only today's publishable selected seats and current corrections. */
export async function currentSyncItems(ids: string[], now: Date, db: Db = sql): Promise<ApiItemRow[]> {
  if (!ids.length) return [];
  const replacements = await admissionReplacementSeats(now, db);
  const rows = await db<ApiItemRow[]>`SELECT ${API_ITEM_COLUMNS()} ${API_ITEM_FROM()}
    WHERE p.article_id=ANY(${ids}::text[]) AND p.visibility='public' AND ${originalPostAdmissionCondition()} AND p.eligible AND ${confirmedSelected()} AND (p.seat OR p.article_id=ANY(${replacements}::text[]))
      AND p.visible_after<=${now} AND s.participation_mode='editorial' AND s.lane='news'`;
  return protectApiPostRows(rows, db, now.getTime());
}

/** Small source-time projection for story/report/group references, with no body reads or private date observations. */
export async function publicTimeMetadata(ids: string[], db: Db = sql) {
  if (!ids.length) return new Map<string, { sourceTime: ReturnType<typeof publicSourceTime>; publishedAt: string | null; firstPublicAt: string | null }>();
  const rows = await db<
    { id: string; source_time: unknown; first_public_at: Date | null }[]
  >`SELECT p.article_id AS id,${CURRENT_SOURCE_TIME()} AS source_time,p.first_public_at
    FROM publications p JOIN sources s ON s.id=p.source_id JOIN articles a ON a.id=p.article_id WHERE p.article_id=ANY(${ids}::text[])`;
  return new Map(
    rows.map((row) => [
      row.id,
      {
        sourceTime: publicSourceTime(row.source_time),
        publishedAt: sourceInstant(row.source_time)?.toISOString() ?? null,
        firstPublicAt: row.first_public_at?.toISOString() ?? null,
      },
    ]),
  );
}

/**
 * Current material/configuration mismatches, newest first; an acknowledged unknown date is not retried forever.
 * Then projections that still show a placeholder midnight as a clock (content/date-evidence placeholderClockSources):
 * re-projected once, they read as dates.
 */
export async function pendingSourceTimeProjectionIds(limit: number) {
  const rows = await sql<
    { article_id: string }[]
  >`SELECT p.article_id FROM publications p JOIN articles a ON a.id=p.article_id JOIN sources s ON s.id=p.source_id
    WHERE s.lane='news' AND (p.source_time_material_revision IS DISTINCT FROM a.revision OR p.source_date_version IS DISTINCT FROM a.source_date_version OR p.source_date_config_hash IS DISTINCT FROM s.source_date_config_hash)
    ORDER BY p.timeline_at DESC,p.article_id LIMIT ${limit}`;
  const ids = rows.map((row) => row.article_id);
  if (ids.length >= limit) return ids;
  const midnights = (
    await sql<{ article_id: string; source_id: string; precision: "minute" | "second"; local_time: string }[]>`
    SELECT p.article_id,p.source_id,p.source_time->>'precision' AS precision,p.source_time->>'local_time' AS local_time
    FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE s.lane='news' AND p.source_time->>'precision' IN ('minute','second') AND p.source_time->>'local_time' LIKE '00:00%'
    ORDER BY p.timeline_at DESC,p.article_id`
  ).filter(midnightClock);
  const placeholders = await placeholderClockSources(midnights.map((row) => row.source_id));
  return [...new Set([...ids, ...midnights.filter((row) => placeholders.has(row.source_id)).map((row) => row.article_id)])].slice(0, limit);
}

// ---- Counts for the daily reconciliation (operations/reconcile.ts) -------------------------------------------------

/**
 * Reports first shown to readers, and reports first shown as selected, in the window. Two separate events: a report is
 * often selected on a later day than it became public, so neither count is a part of the other.
 */
export async function publicationFlow(start: Date, end: Date): Promise<{ public: number; selected: number }> {
  const [row] = await sql<{ public: number; selected: number }[]>`
    SELECT count(*) FILTER (WHERE first_public_at >= ${start} AND first_public_at < ${end})::int AS public,
           count(*) FILTER (WHERE first_selected_at >= ${start} AND first_selected_at < ${end})::int AS selected
    FROM publications
    WHERE (first_public_at >= ${start} AND first_public_at < ${end}) OR (first_selected_at >= ${start} AND first_selected_at < ${end})`;
  return row!;
}

/** How many of these articles readers cannot see in the public pool now. */
export async function notPublicAmong(articleIds: readonly string[]): Promise<number> {
  if (!articleIds.length) return 0;
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM publications
    WHERE article_id = ANY(${articleIds as string[]}::text[]) AND visibility = 'public' AND eligible`;
  return articleIds.length - row!.n;
}

/**
 * Foreign-language news reports shown with their full text and first public between `start` and `cutoff`, and those
 * among them whose Chinese translation is still to come. Both sides are the translator's own definitions
 * (editorial/translate.ts translatePending), so the count is what its sweep would still pick up: only a report stored
 * with its full body is ever translated, and a row in `translations` is claimed before any text exists, so a row
 * alone does not mean readers have the translation.
 */
export async function translationLag(start: Date, cutoff: Date): Promise<{ due: number; missing: number }> {
  if (cutoff <= start) return { due: 0, missing: 0 };
  const [row] = await sql<{ due: number; missing: number }[]>`
    SELECT count(*)::int AS due,
           count(*) FILTER (WHERE t.article_id IS NULL
             OR (t.origin <> 'source' AND (t.revision < a.revision OR NOT t.complete)))::int AS missing
    FROM publications p
    JOIN articles a ON a.id = p.article_id
    JOIN sources s ON s.id = p.source_id
    LEFT JOIN translations t ON t.article_id = p.article_id AND t.lang = 'zh'
    WHERE p.visibility = 'public' AND p.eligible AND p.body_mode = 'full' AND s.lane = 'news'
      AND a.language IS NOT NULL AND split_part(a.language, '-', 1) <> 'zh'
      AND p.first_public_at >= ${start} AND p.first_public_at < ${cutoff}`;
  return row!;
}

/** A news item first public in a window, with the times its lateness is read from (TASK-0782 timeliness report). */
export interface FreshnessRow {
  /** When the source says it published: its stated moment, or the end of its stated day; null when it gave neither. */
  sourceAt: Date | null;
  discoveredAt: Date;
  publicAt: Date;
  /** Old material brought in on purpose: a new source's first week, or a history import a person asked for. */
  imported: boolean;
}

/** End of a source's stated day when it gave no clock: the most lenient reading, so a date-only item is never called late by the hour. */
function sourceMoment(value: unknown): Date | null {
  const time = publicSourceTime(value);
  if (!time) return null;
  if (time.utc && time.meaning !== "registered") return new Date(time.utc);
  return time.precision === "date" && time.local_date ? beijingMidnight(addDays(time.local_date, 1)) : null;
}

/** News items first shown to readers between two times, with source, discovery and public times. */
export async function freshnessRows(start: Date, end: Date): Promise<FreshnessRow[]> {
  const rows = await sql<{ source_time: unknown; discovered_at: Date; first_public_at: Date; imported: boolean }[]>`
    SELECT ${CURRENT_SOURCE_TIME()} AS source_time, a.discovered_at, p.first_public_at,
           (a.discovered_at < s.created_at + interval '7 days'
             OR (a.backfill AND coalesce(a.backfill_reason, '') <> ALL(${AUTOMATIC_BACKFILL_REASONS as string[]}::text[]))) AS imported
    FROM publications p JOIN articles a ON a.id = p.article_id JOIN sources s ON s.id = p.source_id
    WHERE s.lane = 'news' AND p.first_public_at >= ${start} AND p.first_public_at < ${end}`;
  return rows.map((r) => ({ sourceAt: sourceMoment(r.source_time), discoveredAt: r.discovered_at, publicAt: r.first_public_at, imported: r.imported }));
}
