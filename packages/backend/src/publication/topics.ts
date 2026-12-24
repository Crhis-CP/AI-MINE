import { originalPostReadVersion } from "../lib/original-post-admission.ts";
import { attachSourcePolicies } from "./reader-context.ts";
import type { FeedItemSummary } from "@amp/contracts/site";
import type { ModuleBrand } from "@amp/contracts/modules";
import { ModuleBrand as BrandSchema } from "@amp/contracts/http/public";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { REPO_ROOT } from "../config.ts";
import { sql } from "../db.ts";
import { cached, type Cached } from "../lib/cache.ts";
import { serverModules, type ServerModule } from "../modules.ts";
import {
  ITEM_COLUMNS,
  ITEM_FROM,
  listedCondition,
  toFeedItemSummary,
  topicCondition,
  newsJurisdictionScope,
  type ItemRow,
  browseFloorCondition,
} from "./items.ts";
import { readMatcherValues, topicMatcher } from "./mentions.ts";

export interface TopicRow {
  slug: string;
  name: string;
  grp: "company" | "field" | "genre" | "project";
  entity_id: string | null;
  tags: string[];
  definition: string;
  related: string[];
  position: number;
}

/**
 * Topic pages list 全部矿业动态 by current country evidence, or mineral/company tags and aliases.
 * The homepage 精选 filter stays 精选-only (Owner 2026-10-10).
 * `selected` remains in the type so older responses still parse; new counts are `all`.
 */
export type TopicBasis = "selected" | "all";
type TopicCount = { slug: string; total: number; recent: number; pages: number; indexable: boolean; latest: Date | null; basis: TopicBasis };
const topicsCache = cached(() => sql<TopicRow[]>`SELECT slug, name, grp, entity_id, tags, definition, related, position FROM topics ORDER BY position`, {
  freshMs: 60_000,
  maxStaleMs: 10 * 60_000,
});
// Counts may lag by about a minute, like the public directory cache; item reads always check visibility.
const countsCache = cached(queryTopicCounts, { freshMs: 60_000, maxStaleMs: 10 * 60_000 });
type PartIndex = { bySlug: Map<string, FeedItemSummary[]>; modules: Map<string, unknown> };
let partIndexes = new WeakMap<readonly ServerModule[], Cached<PartIndex>>();
let admissionVersion = originalPostReadVersion("topics");
function currentAdmissionCache() {
  const current = originalPostReadVersion("topics");
  if (current !== admissionVersion) {
    admissionVersion = current;
    countsCache.clear();
    partIndexes = new WeakMap();
  }
}

async function readPartIndex(modules: readonly ServerModule[], now: Date): Promise<PartIndex> {
  const [topics, rows] = await Promise.all([
    listTopics(),
    sql<(ItemRow & { topic_search: string; jurisdictions: string[] | null })[]>`
      SELECT ${ITEM_COLUMNS()},coalesce(p.search_text,'') AS topic_search,module_geo.jurisdictions ${ITEM_FROM()}
      LEFT JOIN publication.news_geography module_geo ON module_geo.article_id=p.article_id AND module_geo.article_revision=a.revision
        AND module_geo.analysis_id IS NOT DISTINCT FROM p.analysis_id AND module_geo.recipe=ANY(${newsJurisdictionScope(null).jurisdictionRecipes}::text[])
      WHERE ${listedCondition(now)} AND p.eligible ${browseFloorCondition(true)} ORDER BY p.timeline_at DESC,p.article_id DESC`,
  ]);
  await attachSourcePolicies(rows);
  const summaries = new Map(rows.map((row) => [row.id, toFeedItemSummary(row)]));
  const bySlug = new Map(
    topics.map((topic) => {
      const matches = topicMatcher(topicMatchTags(topic));
      return [topic.slug, rows.filter((row) => matches(row.tags, row.topic_search.toLowerCase(), row.jurisdictions)).map((row) => summaries.get(row.id)!)];
    }),
  );
  const ids = new Set([...bySlug.values()].flatMap((members) => members.map((member) => member.id)));
  const members = rows.filter((row) => ids.has(row.id)).map((row) => summaries.get(row.id)!);
  const indexes = modules.flatMap((module) => (module.topics?.page?.index ? [{ name: module.name, read: module.topics.page.index }] : []));
  return { bySlug, modules: new Map(await Promise.all(indexes.map(async ({ name, read }) => [name, await read(members, now)] as const))) };
}

function partIndex(modules: readonly ServerModule[], now?: Date) {
  currentAdmissionCache();
  if (now) return readPartIndex(modules, now);
  let index = partIndexes.get(modules);
  if (!index) {
    index = cached(() => readPartIndex(modules, new Date()), { freshMs: 60_000, maxStaleMs: 60_000 });
    partIndexes.set(modules, index);
  }
  return index.get();
}

/**
 * The topics (stable slugs, names, definitions, related topics) come from the industry pack
 * (industry/topics.json); every environment seeds them from there. Re-runnable.
 */
export async function seedTopics(): Promise<number> {
  const data = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/topics.json"), "utf8")) as {
    topics: Array<{ slug: string; name: string; group: string; entityId?: string | null; tags: string[]; definition: string; related?: string[] }>;
  };
  let position = 0;
  for (const t of data.topics) {
    await sql`
      INSERT INTO topics (slug, name, grp, entity_id, tags, definition, related, position)
      VALUES (${t.slug}, ${t.name}, ${t.group}, ${t.entityId ?? null}, ${t.tags}, ${t.definition}, ${t.related ?? []}, ${position++})
      ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, grp = EXCLUDED.grp, entity_id = EXCLUDED.entity_id,
        tags = EXCLUDED.tags, definition = EXCLUDED.definition, related = EXCLUDED.related, position = EXCLUDED.position`;
  }
  topicsCache.clear();
  countsCache.clear();
  partIndexes.get(serverModules())?.clear();
  return data.topics.length;
}

export function listTopics(): Promise<TopicRow[]> {
  return topicsCache.get();
}

export async function loadTopic(slug: string): Promise<TopicRow | null> {
  return (await listTopics()).find((t) => t.slug === slug) ?? null;
}

/**
 * Tags that put an article in a topic. A company topic takes its entity subject tag.
 * Title and summary aliases are matched separately, so a display tag alone is not a company hit.
 */
export function topicMatchTags(t: Pick<TopicRow, "entity_id" | "tags">): string[] {
  return t.entity_id ? [`entity:${t.entity_id}`] : t.tags;
}

export async function loadTopicTags(slug: string): Promise<string[] | null> {
  const t = await loadTopic(slug);
  return t ? topicMatchTags(t) : null;
}

export const TOPIC_PAGE_SIZE = 20;

/** Topic pages exist for every topic; only topics with enough content are listed and indexed. */
export function topicPageCounts(): Promise<TopicCount[]> {
  currentAdmissionCache();
  return countsCache.get();
}

/**
 * One pass over 全部矿业动态, using the same country evidence and non-country aliases as item reads.
 */
async function queryTopicCounts(): Promise<TopicCount[]> {
  const now = new Date();
  const basis: TopicBasis = "all";
  const [topics, items] = await Promise.all([
    sql<Array<Pick<TopicRow, "slug" | "entity_id" | "tags">>>`SELECT slug, entity_id, tags FROM topics ORDER BY position`,
    sql<{ tags: string[]; timeline_at: Date; search_text: string; jurisdictions: string[] | null }[]>`
      SELECT p.tags, p.timeline_at, coalesce(p.search_text, '') AS search_text,g.jurisdictions
      FROM publications p JOIN articles a ON a.id=p.article_id
      LEFT JOIN publication.news_geography g ON g.article_id=p.article_id AND g.article_revision=a.revision
        AND g.analysis_id IS NOT DISTINCT FROM p.analysis_id AND g.recipe=ANY(${newsJurisdictionScope(null).jurisdictionRecipes}::text[])
      WHERE ${listedCondition(now)} AND p.eligible ${browseFloorCondition(true)}`,
  ]);
  const recentFrom = Date.now() - 30 * 86400_000;
  const counted = topics.map((t) => ({ slug: t.slug, matches: topicMatcher(topicMatchTags(t)), total: 0, recent: 0, latest: null as Date | null }));
  for (const [i, it] of items.entries()) {
    // Every report against every topic is about a second of work for fifty thousand: other requests get a turn in between.
    if (i % 500 === 499) await nextTurn();
    const text = it.search_text.toLowerCase();
    for (const topic of counted) {
      if (!topic.matches(it.tags, text, it.jurisdictions)) continue;
      topic.total += 1;
      if (it.timeline_at.getTime() > recentFrom) topic.recent += 1;
      if (!topic.latest || it.timeline_at > topic.latest) topic.latest = it.timeline_at;
    }
  }
  return counted.map(({ slug, total, recent, latest }) => ({
    slug,
    total,
    recent,
    latest,
    pages: Math.max(1, Math.ceil(total / TOPIC_PAGE_SIZE)),
    indexable: total >= 50 || (total >= 20 && recent > 0),
    basis,
  }));
}

export interface TopicSummary {
  brand?: ModuleBrand;
  slug: string;
  name: string;
  group: "company" | "field" | "genre" | "project";
  definition: string;
  total: number;
  recent: number;
  indexable: boolean;
  latestAt: string | null;
  basis: TopicBasis;
}

export async function listTopicSummaries(): Promise<TopicSummary[]> {
  const topics = await listTopics();
  const counts = new Map((await topicPageCounts()).map((c) => [c.slug, c]));
  const marks = new Map<string, ModuleBrand>();
  const companies = new Set(topics.filter((topic) => topic.grp === "company").map((topic) => topic.slug));
  for (const module of serverModules()) {
    if (!module.topics?.marks) continue;
    try {
      for (const [slug, value] of Object.entries(await module.topics.marks())) {
        const mark = BrandSchema.safeParse(value);
        if (companies.has(slug) && !marks.has(slug) && mark.success) marks.set(slug, mark.data);
      }
    } catch {
      // Optional artwork must not make the topic directory unavailable.
    }
  }
  return topics.map((t) => {
    const c = counts.get(t.slug);
    return {
      slug: t.slug,
      name: t.name,
      group: t.grp,
      ...(t.grp === "company" ? { brand: marks.get(t.slug) ?? { src: null, monogram: [...t.name.trim()][0] ?? "矿", raster: false } } : {}),
      definition: t.definition,
      total: c?.total ?? 0,
      recent: c?.recent ?? 0,
      indexable: c?.indexable ?? false,
      latestAt: c?.latest?.toISOString() ?? null,
      basis: c?.basis ?? "selected",
    };
  });
}

export interface TopicPage {
  topic: TopicSummary & { related: Array<{ slug: string; name: string }> };
  items: FeedItemSummary[];
  page: number;
  pageCount: number;
  parts?: Record<string, unknown>;
}

/** `items: false` leaves the page's list out (an empty list) for callers that read it elsewhere; the rest is unchanged. */
export async function loadTopicPage(slug: string, page: number, now?: Date, opts: { items?: boolean } = {}): Promise<TopicPage | null> {
  const at = now ?? new Date();
  const row = await loadTopic(slug);
  if (!row || !Number.isInteger(page) || page < 1) return null;
  const topics = await listTopicSummaries();
  const topic = topics.find((t) => t.slug === slug);
  if (!topic) return null;
  const pageCount = Math.max(1, Math.ceil(topic.total / TOPIC_PAGE_SIZE));
  if (page < 1 || page > pageCount) return null;
  // Page ids from the set the counts follow first, then the joins for those rows only.
  const match = readMatcherValues(null, topicMatchTags(row), [], [], newsJurisdictionScope(null).jurisdictionRecipe);
  const offset = (page - 1) * TOPIC_PAGE_SIZE;
  const modules = serverModules();
  const index = modules.some((module) => module.topics?.page) ? await partIndex(modules, now) : null;
  const parts = index
    ? modules.flatMap((module) => {
        const result = module.topics?.page?.read({ topic, page, members: index.bySlug.get(slug) ?? [], index: index.modules.get(module.name), now: at });
        return result ? [{ name: module.name, ...result }] : [];
      })
    : [];
  const recheck = [...new Set(parts.flatMap((part) => part.recheck))];
  const rows =
    opts.items === false
      ? []
      : await sql<ItemRow[]>`
    WITH page AS (
      SELECT p.article_id FROM publications p
      WHERE ${match.topicTags !== null} AND ${listedCondition(at)} AND p.eligible ${browseFloorCondition(true)} ${topicCondition(match)}
      ORDER BY p.timeline_at DESC, p.article_id DESC
      LIMIT ${TOPIC_PAGE_SIZE} OFFSET ${offset})
    SELECT ${ITEM_COLUMNS()} ${ITEM_FROM()} WHERE p.article_id IN (SELECT article_id FROM page)
    ORDER BY p.timeline_at DESC, p.article_id DESC`;
  const related = row.related
    .map((r) => topics.find((t) => t.slug === r))
    .filter((t): t is TopicSummary => !!t)
    .map((t) => ({ slug: t.slug, name: t.name }));
  const live = recheck.length
    ? await sql<ItemRow[]>`
    SELECT ${ITEM_COLUMNS()} ${ITEM_FROM()} WHERE p.article_id=ANY(${recheck}::text[])
      AND ${match.topicTags !== null} AND ${listedCondition(at)} AND p.eligible ${browseFloorCondition(true)} ${topicCondition(match)}
    ORDER BY p.timeline_at DESC,p.article_id DESC`
    : [];
  await attachSourcePolicies([...rows, ...live]);
  const current = new Map(live.map((row) => [row.id, toFeedItemSummary(row)]));
  return {
    topic: { ...topic, related },
    items: rows.map(toFeedItemSummary),
    page,
    pageCount,
    ...(parts.length
      ? {
          parts: JSON.parse(
            JSON.stringify(
              Object.fromEntries(
                parts.map((part) => {
                  const allowed = new Set(part.recheck);
                  return [part.name, part.part(new Map([...current].filter(([id]) => allowed.has(id))))];
                }),
              ),
            ),
          ),
        }
      : {}),
  };
}

/** Search navigation needs catalogue identities only, never an article-count scan. */
export async function topicBrowseLinks() {
  return (await listTopics()).map(({ slug, name, grp }) => ({ slug, name, group: grp }));
}
