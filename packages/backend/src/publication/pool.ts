import { browseFloorCondition } from "./items.ts";
import { originalPostReadVersion } from "../lib/original-post-admission.ts";
import { sharedSearch } from "../lib/cache.ts";
import { attachSourcePolicies } from "./reader-context.ts";
// Public pool (/all) with numeric pages, and search in its two orderings.
import { loadReportGroupedPage, readWatermark, startReadingPlansWarming } from "./report-group-reading.ts";
import { watermarkCache } from "./watermark-cache.ts";
import type { ReportGroupedPoolResponse as PoolResponse, TimelineFilters } from "@amp/contracts/site";
import { addDays, isValidDate, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { one, sql, withCustomPlans, type Db } from "../db.ts";
import {
  confirmedSelected,
  categoryCondition,
  categoryKeys,
  publicationDateCondition,
  jurisdictionCondition,
  newsJurisdictionScope,
  channelCondition,
  ITEM_COLUMNS,
  ITEM_FROM,
  listedCondition,
  tagCondition,
  toFeedItemSummary,
  topicCondition,
  type ItemRow,
} from "./items.ts";
import { publicationTextMatches, poolDirectTextMatches, bodyTextMatches, searchPartScore, searchTitleScore } from "./read-predicates.ts";
import { termExpands, readMatcherValues, searchScoreValues, type ReadMatcherValues } from "./mentions.ts";
import { loadTimeline } from "./timeline.ts";
import { MINERAL_TAGS } from "@amp/industry/taxonomy";

export const POOL_PAGE_SIZE = 20;
/** A lean read (the home page's country block): the newest few items, without source facets (TASK-0714). */
export const LEAN_POOL_SIZE = 5;

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

// Search capacity guard: bounded concurrency with a short queue. Overflow answers 503 + Retry-After
// instead of letting machine traffic drag list browsing down.
const MAX_CONCURRENT_SEARCHES = Number(process.env.SEARCH_MAX_CONCURRENCY || 4);
const MAX_QUEUED_SEARCHES = Number(process.env.SEARCH_MAX_QUEUE || 8);
let running = 0;
const waiters: Array<() => void> = [];

export async function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SEARCHES) {
    if (waiters.length >= MAX_QUEUED_SEARCHES) throw new SearchBusyError(5);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(go);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SearchBusyError(5));
      }, 3000);
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      waiters.push(go);
    });
  }
  running += 1;
  try {
    return await withCustomPlans(fn);
  } finally {
    running -= 1;
    waiters.shift()?.();
  }
}

/** Search terms: whitespace separated, lower-cased, LIKE metacharacters escaped. */
export function searchTerms(q: string): string[] {
  return (
    q
      .toLowerCase()
      .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
      // A lone letter before Chinese is one word with it (A股, H股): split off, "a" or "h" would match almost every item.
      .replace(/(?<![a-z0-9])([a-z0-9]*[a-z][a-z0-9]*)(?=\p{Script=Han})/gu, (run) => (run.length > 1 ? `${run} ` : run))
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((t) => t.replace(/[\\%_]/g, (m) => `\\${m}`))
  );
}

/** Unfiltered-by-search totals only set the page count; they are reused for 30 seconds per filter. */
const countCache = new Map<string, { at: number; n: number }>();
const countPending = new Map<string, Promise<number>>();
async function poolCount(key: string | null, query: () => Promise<Array<{ n: number }>>): Promise<number> {
  if (key === null) return Number(one(await query()).n);
  key = originalPostReadVersion(key);
  const hit = countCache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.n;
  const pending = countPending.get(key);
  if (pending) return pending;
  const load = (async () => {
    const n = Number(one(await query()).n);
    if (countCache.size >= 200) countCache.delete(countCache.keys().next().value!);
    countCache.set(key, { at: Date.now(), n });
    return n;
  })();
  countPending.set(key, load);
  try {
    return await load;
  } finally {
    countPending.delete(key);
  }
}

export interface PoolQuery extends TimelineFilters {
  readingGroups?: "reports-v1";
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
  rangeStart?: Date | null;
  rangeEnd?: Date | null;
  /** Only the first LEAN_POOL_SIZE items of each page and no source facets, for callers that show neither. */
  lean?: boolean;
}

// Sharing happens before search capacity admission, and retains every site-specific filter in the key.
const searchPool = sharedSearch(
  ({ query }: { query: PoolQuery; matchers?: ReadMatcherValues }) =>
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
        query.readingGroups ?? null,
        query.lean ?? false,
      ]),
    ),
  ({ query, matchers }, now) => queryPool(query, matchers, now),
  ({ query, matchers }) => !!query.q?.trim() && matchers === undefined,
);
export function loadPool(query: PoolQuery, matchers?: ReadMatcherValues): Promise<PoolResponse> {
  return searchPool({ query, matchers }, query.now);
}

async function queryPool(
  query: PoolQuery,
  matchers: ReadMatcherValues = readMatcherValues(
    query.mineral,
    query.topicTags,
    newsJurisdictionScope(query.jurisdiction).jurisdictionCodes,
    query.q ? searchTerms(query.q.trim()) : [],
    newsJurisdictionScope(query.jurisdiction).jurisdictionRecipe,
  ),
  now = query.now ?? new Date(),
): Promise<PoolResponse> {
  query = { ...query, ...newsJurisdictionScope(query.jurisdiction) };
  const page = Number.isSafeInteger(query.page) ? Math.max(query.page!, 1) : 1;
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const terms = q ? searchTerms(q) : [];
  const on = query.on && isValidDate(query.on) ? query.on : null;
  const from = on ?? (query.from && isValidDate(query.from) ? query.from : null);
  const to = on ?? (query.to && isValidDate(query.to) ? query.to : null);
  query = { ...query, rangeStart: from ? beijingMidnight(from) : null, rangeEnd: to ? beijingMidnight(addDays(to, 1)) : null };
  const dateFilter = publicationDateCondition(query.rangeStart, query.rangeEnd);
  const names = readMatcherValues(
    query.tag,
    query.topicTags,
    query.jurisdictionCodes?.length ? query.jurisdictionCodes : query.jurisdiction ? [query.jurisdiction] : [],
    [],
    query.jurisdictionRecipe ?? newsJurisdictionScope(query.jurisdiction).jurisdictionRecipe,
  );
  const filters = sql`${channelCondition(query.channel)} ${categoryCondition(query.category)} ${tagCondition(names)} ${topicCondition(names)} ${dateFilter}
    ${query.selected ? sql`AND ${confirmedSelected()}` : sql``} ${query.source ? sql`AND p.source_id = ${query.source}` : sql``} ${browseFloorCondition(!q && !query.selected)}
    AND (${matchers.tagTags}::text[] IS NULL OR p.tags && ${matchers.tagTags}::text[] OR (${matchers.tagText.active} AND ${publicationTextMatches(matchers.tagText)}))`;
  const size = query.lean ? LEAN_POOL_SIZE : POOL_PAGE_SIZE;
  const offset = (page - 1) * size;
  // A fixed clock (tests, replays) never shares cached totals.
  const filterKey =
    query.now || query.jurisdiction
      ? null
      : JSON.stringify([query.channel, query.category, query.tag, query.topicTags ?? null, query.source, query.mineral, from, to, query.selected]);

  // Searches go through pool_search (eligible items only): trigram indexes for longer terms, a small
  // table to scan for one- and two-character ones.
  const scores = searchScoreValues(terms);
  const textMatchers = readMatcherValues(null, null, [], terms);
  const run = async (db: Db) => {
    if (!q) {
      // Page ids from the timeline index first, then the joins for those rows only.
      const rows = await db<ItemRow[]>`
        WITH page AS (
          SELECT p.article_id FROM publications p WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)}
          ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${size} OFFSET ${offset})
        SELECT ${ITEM_COLUMNS()} ${ITEM_FROM()} WHERE p.article_id IN (SELECT article_id FROM page)
        ORDER BY p.timeline_at DESC, p.article_id DESC`;
      return {
        rows,
        total: await poolCount(
          filterKey,
          () => db<{ n: number }[]>`
        SELECT count(*) AS n FROM (SELECT 1 FROM publications p WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)}) t`,
        ),
      };
    }
    if (tab === "relevance") {
      // Rank narrow rows first: no article bodies or translations enter the sort/count. The public
      // total is exact and ranking considers every matching item.
      // For an unfiltered trigram search, match each indexed field separately. OR across fields
      // can make PostgreSQL scan every toasted body instead. Keep other searches inline so short
      // terms, additional terms and selective publication filters retain their existing plans.
      const splitFields =
        terms.length === 1 &&
        /[\p{L}\p{N}]{3}/u.test(terms[0]!) &&
        !termExpands(terms[0]!) &&
        (!query.channel || query.channel === "all") &&
        !query.category &&
        !query.tag &&
        !query.topicTags?.length;
      const partScore = searchPartScore(scores);
      const titleScore = searchTitleScore(scores);
      const anyMatch = sql`(${!textMatchers.term0.active} OR (${poolDirectTextMatches(textMatchers.term0)} OR ${bodyTextMatches(textMatchers.term0)}))
        AND (${!textMatchers.term1.active} OR (${poolDirectTextMatches(textMatchers.term1)} OR ${bodyTextMatches(textMatchers.term1)}))
        AND (${!textMatchers.term2.active} OR (${poolDirectTextMatches(textMatchers.term2)} OR ${bodyTextMatches(textMatchers.term2)}))
        AND (${!textMatchers.term3.active} OR (${poolDirectTextMatches(textMatchers.term3)} OR ${bodyTextMatches(textMatchers.term3)}))
        AND (${!textMatchers.term4.active} OR (${poolDirectTextMatches(textMatchers.term4)} OR ${bodyTextMatches(textMatchers.term4)}))
        AND (${!textMatchers.term5.active} OR (${poolDirectTextMatches(textMatchers.term5)} OR ${bodyTextMatches(textMatchers.term5)}))`;
      type RankedRow = Omit<ItemRow, "id"> & { id: string | null; rel: number; total: number };
      const tie = sql`(CASE WHEN p.selected AND p.seat THEN 1000 ELSE 0 END) + coalesce(p.score, 0)`;
      const result = splitFields
        ? await db<RankedRow[]>`
        WITH matches AS MATERIALIZED (
        SELECT coalesce(d.article_id,b.article_id) AS article_id,
          (CASE WHEN d.article_id IS NOT NULL THEN 3 ELSE 0 END)+(CASE WHEN b.article_id IS NOT NULL THEN 1 ELSE 0 END) AS part
        FROM (SELECT article_id FROM pool_search WHERE direct LIKE ${"%" + terms[0]! + "%"})d
        FULL JOIN (SELECT article_id FROM pool_search WHERE body LIKE ${"%" + terms[0]! + "%"})b ON b.article_id=d.article_id), scored AS MATERIALIZED (
          SELECT p.article_id, p.timeline_at, matches.part + (${titleScore}) AS rel, ${tie} AS tie
          FROM matches JOIN publications p ON p.article_id = matches.article_id JOIN sources s ON s.id = p.source_id
          WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)}
        ), page AS MATERIALIZED (
          SELECT article_id, rel, tie FROM scored ORDER BY rel DESC, tie DESC, timeline_at DESC, article_id DESC
          LIMIT ${size} OFFSET ${offset}
        ), total AS (SELECT count(*) AS n FROM (SELECT 1 FROM scored) capped)
        SELECT hydrated.*, total.n AS total FROM total LEFT JOIN LATERAL (
          SELECT ${ITEM_COLUMNS()}, page.rel, page.tie ${ITEM_FROM()} JOIN page ON page.article_id = p.article_id
        ) hydrated ON true ORDER BY hydrated.rel DESC, hydrated.tie DESC, hydrated.timeline_at DESC, hydrated.id DESC`
        : await db<RankedRow[]>`
        WITH matches AS NOT MATERIALIZED (SELECT ps.article_id,(${partScore}) AS part FROM pool_search ps WHERE ${anyMatch}), scored AS MATERIALIZED (
          SELECT p.article_id, p.timeline_at, matches.part + (${titleScore}) AS rel, ${tie} AS tie
          FROM matches JOIN publications p ON p.article_id = matches.article_id JOIN sources s ON s.id = p.source_id
          WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)}
        ), page AS MATERIALIZED (
          SELECT article_id, rel, tie FROM scored ORDER BY rel DESC, tie DESC, timeline_at DESC, article_id DESC
          LIMIT ${size} OFFSET ${offset}
        ), total AS (SELECT count(*) AS n FROM (SELECT 1 FROM scored) capped)
        SELECT hydrated.*, total.n AS total FROM total LEFT JOIN LATERAL (
          SELECT ${ITEM_COLUMNS()}, page.rel, page.tie ${ITEM_FROM()} JOIN page ON page.article_id = p.article_id
        ) hydrated ON true ORDER BY hydrated.rel DESC, hydrated.tie DESC, hydrated.timeline_at DESC, hydrated.id DESC`;
      const rows = result.filter((r): r is ItemRow & { rel: number; total: number } => r.id !== null);
      return { rows, total: Number(result[0]!.total) };
    }
    // Default search: newest first straight from the timeline index; the total from the pool's
    // search rows, where one- and two-character terms scan a small table instead of every item.
    const rows = await db<ItemRow[]>`
      WITH page AS (
        SELECT p.article_id FROM publications p WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)} AND (${!textMatchers.term0.active} OR ${publicationTextMatches(textMatchers.term0)})
          AND (${!textMatchers.term1.active} OR ${publicationTextMatches(textMatchers.term1)})
          AND (${!textMatchers.term2.active} OR ${publicationTextMatches(textMatchers.term2)})
          AND (${!textMatchers.term3.active} OR ${publicationTextMatches(textMatchers.term3)})
          AND (${!textMatchers.term4.active} OR ${publicationTextMatches(textMatchers.term4)})
          AND (${!textMatchers.term5.active} OR ${publicationTextMatches(textMatchers.term5)})
        ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${size} OFFSET ${offset})
      SELECT ${ITEM_COLUMNS()} ${ITEM_FROM()} WHERE p.article_id IN (SELECT article_id FROM page)
      ORDER BY p.timeline_at DESC, p.article_id DESC`;
    const direct = sql`(${!textMatchers.term0.active} OR ${poolDirectTextMatches(textMatchers.term0)})
      AND (${!textMatchers.term1.active} OR ${poolDirectTextMatches(textMatchers.term1)})
      AND (${!textMatchers.term2.active} OR ${poolDirectTextMatches(textMatchers.term2)})
      AND (${!textMatchers.term3.active} OR ${poolDirectTextMatches(textMatchers.term3)})
      AND (${!textMatchers.term4.active} OR ${poolDirectTextMatches(textMatchers.term4)})
      AND (${!textMatchers.term5.active} OR ${poolDirectTextMatches(textMatchers.term5)})`;
    const { n } = one(
      await db<{ n: number }[]>`
      SELECT count(*) AS n FROM (SELECT 1 FROM pool_search ps JOIN publications p ON p.article_id = ps.article_id
        WHERE ${listedCondition(now)} AND p.eligible ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)} AND ${direct}) t`,
    );
    return { rows, total: Number(n) };
  };

  const grouping = query.readingGroups === "reports-v1";
  const today = beijingDate(now);
  const readMeta = async (at: Date) =>
    one(
      await sql<{ today_count: number; updated_at: Date | null }[]>`
    SELECT (SELECT count(*) FROM publications p
      WHERE ${listedCondition(at)} AND p.eligible AND p.timeline_at >= ${beijingMidnight(today)} ${filters} ${jurisdictionCondition(query.jurisdiction ?? null, query.jurisdictionCodes, query.jurisdictionRecipe ?? "", names)}) AS today_count,
      (SELECT max(p.updated_at) FROM publications p WHERE p.eligible) AS updated_at`,
    );
  // Freshness and source facets do not depend on the page: browsing reads them alongside it, while a search keeps
  // them behind its capacity admission, as before.
  const side = (at = now) =>
    Promise.all([
      readMeta(at),
      query.lean
        ? null
        : loadPoolSourceFacets(
            query,
            readMatcherValues(
              query.tag,
              query.topicTags,
              query.jurisdictionCodes ?? [],
              terms,
              query.jurisdictionRecipe ?? newsJurisdictionScope(query.jurisdiction).jurisdictionRecipe,
            ),
            matchers,
            at,
            query.jurisdictionCodes ?? [],
            query.jurisdictionRecipe ?? "",
          ),
    ]);
  // Browsing (no search, the live clock) reads them from the whole scope on every page: they are shared like the
  // grouped list itself (watermark-cache.ts), and also end at the next Beijing midnight, when "today" moves.
  // Kept warm like the grouped list (startListWarming); a value is only ever for the day in its key.
  const sideValue = async (at: Date) => {
    if (beijingDate(at) !== today) throw new Error("the side reads of another day");
    const value = await side(at);
    return { value, rows: 1 + (value[1]?.length ?? 0), validUntil: beijingMidnight(addDays(today, 1)).getTime() };
  };
  const sharedSide = () => poolSideCache.read(originalPostReadVersion(JSON.stringify([sideKey(query), today])), now, sql, () => sideValue(now), sideValue);
  const early = q ? null : query.now ? side() : sharedSide();
  early?.catch(() => {});
  const negotiated = grouping
    ? await (q ? withSearchCapacity : withCustomPlans)((db) =>
        loadReportGroupedPage({ ...query, scope: query.selected ? "selected" : "all", offset, limit: size }, now, db),
      )
    : null;
  const { rows, total } = negotiated
    ? { rows: [] as ItemRow[], total: negotiated.reportTotal }
    : q
      ? await withSearchCapacity(run)
      : await withCustomPlans(run);
  await attachSourcePolicies(rows);

  const unfiltered =
    !q &&
    (!query.channel || query.channel === "all") &&
    !query.category &&
    !query.tag &&
    !query.topic &&
    !query.topicTags?.length &&
    !query.jurisdiction &&
    !query.source &&
    !query.mineral &&
    !from &&
    !to &&
    !query.selected;
  const [legacyGrouped, [meta, sourceFacets]] = await Promise.all([
    !negotiated && unfiltered ? loadTimeline({ ...query, scope: "all", offset, limit: size, now }) : null,
    early ?? side(),
  ]);
  const grouped = negotiated ?? legacyGrouped;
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
    items: grouped ? grouped.cards.map((card) => card.item) : rows.map(toFeedItemSummary),
    ...(grouped ? { cards: grouped.cards, reportTotal: total } : {}),
    ...(sourceFacets ? { facets: { sources: sourceFacets.map((row) => ({ ...row, count: Number(row.count) })), minerals: [...MINERAL_TAGS] } } : {}),
    page,
    pageCount: Math.max(1, Math.ceil((grouped?.total ?? total) / size)),
    total: grouped?.total ?? total,
    todayCount: negotiated ? (negotiated.dayCounts[today] ?? 0) : Number(meta.today_count),
    freshness: (meta.updated_at ?? now).toISOString(),
    generatedAt: now.toISOString(),
  };
}

const poolSideCache = watermarkCache<[{ today_count: number; updated_at: Date | null }, { id: string; name: string; count: number }[] | null]>({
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

/** Source facets share the same bound aliases, dates and geography without changing the source-independent count scope. */
async function loadPoolSourceFacets(query: PoolQuery, names: ReadMatcherValues, minerals: ReadMatcherValues, now: Date, codes: string[], recipe: string) {
  return withCustomPlans(
    async (db) => db<{ id: string; name: string; count: number }[]>`
    SELECT s.id,s.name,count(*) AS count FROM publications p JOIN sources s ON s.id=p.source_id
    WHERE ${listedCondition(now)} AND p.eligible ${browseFloorCondition(!names.term0.active && !query.selected)}
      AND (${query.channel}='all' OR (${query.channel}='firstParty' AND p.first_party) OR p.channel=${query.channel})
      AND (${categoryKeys(query.category)}::text[] IS NULL OR p.category=ANY(${categoryKeys(query.category)}::text[]))
      AND (${query.selected ?? false}=false OR (${confirmedSelected()}))
      ${publicationDateCondition(query.rangeStart, query.rangeEnd)}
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
}
