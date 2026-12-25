import {
  browseFloorCondition,
  confirmedSelected,
  categoryKeys,
  publicationDateCondition,
  jurisdictionCondition,
  newsJurisdictionScope,
  listedCondition,
  topicCondition,
} from "./items.ts";
import { originalPostReadVersion } from "../lib/original-post-admission.ts";
import { sharedSearch } from "../lib/cache.ts";
// Public pool (/all) with numeric pages, and search in its two orderings.
import { loadReportGroupedPage, readWatermark, startReadingPlansWarming } from "./report-group-reading.ts";
import { watermarkCache } from "./watermark-cache.ts";
import type { PoolResponse, TimelineFilters } from "@amp/contracts/site";
import { addDays, isValidDate, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { one, sql, withCustomPlans } from "../db.ts";
import { publicationTextMatches } from "./read-predicates.ts";
import { readMatcherValues } from "./mentions.ts";
import { MINERAL_TAGS } from "@amp/industry/taxonomy";
import { withSearchCapacity, searchTerms } from "./search.ts";

export const POOL_PAGE_SIZE = 20;
/** A lean read (the home page's country block): the newest few items, without source facets (TASK-0714). */
const LEAN_POOL_SIZE = 5;

export interface PoolQuery extends TimelineFilters {
  source?: string | null;
  mineral?: string | null;
  on?: string | null;
  from?: string | null;
  to?: string | null;
  selected?: boolean;
  jurisdictionCodes?: string[];
  jurisdictionRecipe?: string;
  q?: string | null;
  tab?: "time" | "relevance";
  page?: number;
  topicTags?: string[] | null;
  now?: Date;
  /** Only the first LEAN_POOL_SIZE items of each page and no source facets, for callers that show neither. */
  lean?: boolean;
}

// Sharing happens before search capacity admission, and retains every site-specific filter in the key.
const searchPool = sharedSearch(
  (query: PoolQuery) =>
    originalPostReadVersion(
      JSON.stringify([
        query.channel ?? "all",
        query.category ?? null,
        query.tag ?? null,
        query.topic ?? null,
        query.topicTags ?? null,
        query.jurisdiction ?? null,
        query.source ?? null,
        query.mineral ?? null,
        query.on ?? null,
        query.from ?? null,
        query.to ?? null,
        query.selected ?? false,
        query.q?.trim() ?? null,
        query.tab ?? "time",
        query.page ?? 1,
        query.lean ?? false,
      ]),
    ),
  queryPool,
  (query) => !!query.q?.trim(),
);
export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  query = { ...query, ...newsJurisdictionScope(query.jurisdiction) };
  const page = Number.isSafeInteger(query.page) ? Math.max(query.page!, 1) : 1;
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const { on, from, to } = poolDates(query);
  const size = query.lean ? LEAN_POOL_SIZE : POOL_PAGE_SIZE;
  // Freshness and source facets do not depend on the page: browsing reads them alongside it, while a search keeps
  // them behind its capacity admission, as before.
  const side = (at = now) => Promise.all([poolUpdatedAt(), query.lean ? null : poolFacets(query, at)]);
  // Browsing (no search, the live clock) reads them from the whole scope on every page: they are shared like the
  // grouped list itself (watermark-cache.ts), and kept warm like it (startListWarming).
  const sideValue = async (at: Date) => {
    const value = await side(at);
    return { value, rows: 1 + (value[1]?.sources.length ?? 0) };
  };
  const sharedSide = () => poolSideCache.read(originalPostReadVersion(JSON.stringify(sideKey(query))), now, sql, () => sideValue(now), sideValue);
  const early = q ? null : query.now ? side() : sharedSide();
  early?.catch(() => {});
  const grouped = await (q ? withSearchCapacity : withCustomPlans)((db) =>
    loadReportGroupedPage({ ...query, scope: query.selected ? "selected" : "all", offset: (page - 1) * size, limit: size }, now, db),
  );
  const [updatedAt, facets] = await (early ?? side());
  return {
    filters: {
      source: query.source ?? null,
      mineral: query.mineral ?? null,
      on,
      from: on ? null : from,
      to: on ? null : to,
      selected: query.selected ?? false,
      channel: query.channel,
      category: query.category,
      tag: query.tag,
      topic: query.topic ?? null,
      ...(query.jurisdiction ? { jurisdiction: query.jurisdiction } : {}),
      q,
      tab,
    },
    items: grouped.cards.map((card) => card.item),
    cards: grouped.cards,
    reportTotal: grouped.reportTotal,
    ...(facets ? { facets } : {}),
    page,
    pageCount: Math.max(1, Math.ceil(grouped.total / size)),
    total: grouped.total,
    todayCount: grouped.dayCounts[beijingDate(now)] ?? 0,
    freshness: (updatedAt ?? now).toISOString(),
    generatedAt: now.toISOString(),
  };
}

async function poolUpdatedAt() {
  return one(await sql<{ at: Date | null }[]>`SELECT max(p.updated_at) AS at FROM publications p WHERE p.eligible`).at;
}

const poolSideCache = watermarkCache<[Date | null, Awaited<ReturnType<typeof poolFacets>> | null]>({
  watermark: readWatermark,
  ttlMs: 5_000,
  maxEntries: 200,
  maxRows: 50_000,
});
/** Every filter the side reads depend on; the page, the search (never shared) and the clock are not among them. */
function sideKey(query: PoolQuery) {
  const { page: _page, q: _q, tab: _tab, now: _now, ...filters } = query;
  return Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
}
/**
 * Keep recently opened list pages ready (TASK-0799): their grouped lists (startReadingPlansWarming) and side reads are
 * computed again in the background before their five seconds end. The API process starts this; returns the stop.
 */
export function startListWarming(): () => void {
  const stops = [startReadingPlansWarming(), poolSideCache.warm({ windowMs: 180_000, maxKeys: 4, leadMs: 1_000, intervalMs: 500, run: (fn) => fn(sql) })];
  return () => {
    for (const stop of stops) stop();
  };
}

/** Tests: forget every shared side read. */
export function clearPoolSideCache() {
  poolSideCache.clear();
}

/** The days a list names, and the Beijing instants they span. */
function poolDates(query: Pick<PoolQuery, "on" | "from" | "to">) {
  const day = (value: string | null | undefined) => (value && isValidDate(value) ? value : null);
  const on = day(query.on),
    from = on ?? day(query.from),
    to = on ?? day(query.to);
  return { on, from, to, rangeStart: from ? beijingMidnight(from) : null, rangeEnd: to ? beijingMidnight(addDays(to, 1)) : null };
}

/** What a list can be narrowed by: its sources with their counts, under every filter but the source itself, and the minerals. */
export async function poolFacets(query: PoolQuery, now: Date) {
  const { jurisdictionCodes: codes, jurisdictionRecipe: recipe } = newsJurisdictionScope(query.jurisdiction),
    { rangeStart, rangeEnd } = poolDates(query);
  const names = readMatcherValues(query.tag, query.topicTags, codes, searchTerms(query.q?.trim() ?? ""), recipe),
    minerals = readMatcherValues(query.mineral, null, [], []);
  const sources = await withCustomPlans(
    (db) => db<{ id: string; name: string; count: number }[]>`
    SELECT s.id,s.name,count(*) AS count FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE ${listedCondition(now)} AND p.eligible ${browseFloorCondition(!names.term0.active && !query.selected)}
      AND (${query.channel}='all' OR (${query.channel}='firstParty' AND p.first_party) OR p.channel=${query.channel})
      AND (${categoryKeys(query.category)}::text[] IS NULL OR p.category=ANY(${categoryKeys(query.category)}::text[]))
      AND (${query.selected ?? false}=false OR (${confirmedSelected()}))
      ${publicationDateCondition(rangeStart, rangeEnd)}
      AND (${names.tagTags}::text[] IS NULL OR p.tags && ${names.tagTags}::text[] OR (${names.tagText.active} AND ${publicationTextMatches(names.tagText)}))
      AND (${minerals.tagTags}::text[] IS NULL OR p.tags && ${minerals.tagTags}::text[] OR (${minerals.tagText.active} AND ${publicationTextMatches(minerals.tagText)}))
      ${topicCondition(names)}
      ${jurisdictionCondition(query.jurisdiction ?? null, codes, recipe, names)}
      AND (${!names.term0.active} OR ${publicationTextMatches(names.term0)})
      AND (${!names.term1.active} OR ${publicationTextMatches(names.term1)})
      AND (${!names.term2.active} OR ${publicationTextMatches(names.term2)})
      AND (${!names.term3.active} OR ${publicationTextMatches(names.term3)})
      AND (${!names.term4.active} OR ${publicationTextMatches(names.term4)})
      AND (${!names.term5.active} OR ${publicationTextMatches(names.term5)})
    GROUP BY s.id,s.name ORDER BY count DESC,s.name`,
  );
  return { sources: sources.map((row) => ({ ...row, count: Number(row.count) })), minerals: [...MINERAL_TAGS] };
}
