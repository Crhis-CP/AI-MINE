import { createHash } from "node:crypto";
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
// About figures share one public snapshot. A short cache expires before serving another response.
import type { SiteStats } from "@amp/contracts/site";
import type { SiteNewsMap } from "@amp/contracts/http/public";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { sql } from "../db.ts";
import { cached } from "../lib/cache.ts";
import { selectedCondition, originalPostAdmissionCondition, admissionReplacementSeats, currentNewsJurisdictionCounts } from "../publication/items.ts";
import { originalPostReadVersion } from "../lib/original-post-admission.ts";
import { contentVersion } from "../publication/availability.ts";

export type { SiteStats };
export { loadMetalPrices } from "../publication/metal-prices/read.ts";
export { currentNewsJurisdictionCounts } from "../publication/items.ts";

/**
 * The reader's news map (DEC-78, Owner 2026-11-05): country counts over today, the last 7 or the last 30
 * Beijing days by archive time, beside the same number of days before, so the map follows where the news
 * is rather than the all-time totals. Windows start at a Beijing midnight (TASK-0568), so a country's
 * count is exactly what 全部动态 lists for that country from that date on (`/all?jurisdiction=XX&from=…`).
 * Same membership as the country filter; cached briefly per window like the About figures.
 */
const WINDOW_DAYS = { "1d": 1, "7d": 7, "30d": 30 } as const;
const maps = new Map<SiteNewsMap["window"], ReturnType<typeof cached<SiteNewsMap>>>();
export function loadNewsMap(window: SiteNewsMap["window"] = "7d"): Promise<SiteNewsMap> {
  let entry = maps.get(window);
  if (!entry) {
    entry = cached(() => queryNewsMap(window, new Date()), { freshMs: 60_000, maxStaleMs: 60_000 });
    maps.set(window, entry);
  }
  return entry.get();
}
export async function queryNewsMap(window: SiteNewsMap["window"], now: Date): Promise<SiteNewsMap> {
  const days = WINDOW_DAYS[window],
    today = beijingDate(now);
  const from = beijingMidnight(addDays(today, 1 - days)),
    before = beijingMidnight(addDays(today, 1 - 2 * days));
  const [current, previous] = await Promise.all([currentNewsJurisdictionCounts({ from, to: now }), currentNewsJurisdictionCounts({ from: before, to: from })]);
  const countries = JURISDICTIONS.filter((j) => j.kind === "country")
    .map((j) => ({ code: j.id, label: j.name_zh, count: current.counts[j.id] ?? 0, previous: previous.counts[j.id] ?? 0 }))
    .filter((c) => c.count > 0 || c.previous > 0)
    .sort((a, b) => b.count - a.count || b.previous - a.previous || a.code.localeCompare(b.code));
  return { window, from: from.toISOString(), to: now.toISOString(), countries };
}

const stats = cached(() => querySiteStats(new Date()), { freshMs: 30_000, maxStaleMs: 30_000 });
let version: string | null = null;

export async function loadSiteStats(): Promise<SiteStats> {
  const current = await contentVersion();
  const key = originalPostReadVersion(`${current.version}:${current.withdrawalVersion}`);
  if (version !== key) {
    version = key;
    stats.clear();
  }
  return stats.get();
}

async function querySiteStats(now: Date): Promise<SiteStats> {
  return sql.begin("isolation level repeatable read read only", async (db) => {
    const dayAgo = new Date(now.getTime() - 24 * 3600_000);
    const replacements = await admissionReplacementSeats(now, db);
    // Hour by hour: how many arrived after each of the last 24 hour marks (`since[0]` is an hour before the snapshot,
    // `since[23]` is `dayAgo`), in one pass each; an hour's own count is the difference between two marks. The newest
    // mark has no upper bound, as `day` has none, so the hours add up to `day` exactly. Written out mark by mark so
    // the data-ownership check reads plain SQL.
    const since = Array.from({ length: 24 }, (_, index) => new Date(now.getTime() - (index + 1) * 3600_000));
    const [[row], kinds, sample, latest, collectedHours, selectedHours] = await Promise.all([
      db<Array<Omit<SiteStats, "sourceKinds" | "day" | "hours" | "sampleSources" | "latest"> & { collected: number; selectedDay: number }>>`
      SELECT (SELECT count(*) FROM sources WHERE enabled AND lane = 'news')::int AS sources,
             (SELECT count(*) FROM sources WHERE enabled AND lane = 'news' AND participation_mode = 'hot_signal')::int AS "heatOnlySources",
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn' AND ${originalPostAdmissionCondition()})::int AS items,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)} AND (p.seat OR p.article_id=ANY(${replacements}::text[])))::int AS selected,
             (SELECT count(*) FROM reports r WHERE kind = 'daily' AND NOT EXISTS(
               SELECT 1 FROM publication.withdrawal_targets w WHERE w.active AND w.lane='news'
                 AND w.target_type='report' AND w.target_key=r.kind||':'||r.key))::int AS dailies,
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn' AND ${originalPostAdmissionCondition()} AND p.discovered_at > ${dayAgo})::int AS collected,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)} AND (p.seat OR p.article_id=ANY(${replacements}::text[])) AND p.timeline_at > ${dayAgo})::int AS "selectedDay"`,
      db<{ kind: string; n: number }[]>`SELECT kind, count(*)::int AS n FROM sources WHERE enabled AND lane = 'news' GROUP BY kind`,
      db<{ id: string; name: string; kind: string; heatOnly: boolean }[]>`SELECT id,name,kind,participation_mode='hot_signal' AS "heatOnly" FROM sources
      WHERE enabled AND lane='news' ORDER BY id`,
      db<{ id: string; title: string; source: string }[]>`SELECT p.article_id AS id,p.title,s.name AS source
      FROM publications p JOIN sources s ON s.id=p.source_id WHERE ${selectedCondition(now)} AND (p.seat OR p.article_id=ANY(${replacements}::text[])) ORDER BY p.sort_at DESC,p.article_id DESC LIMIT 8`,
      db<Array<Record<string, number>>>`SELECT
        count(*) FILTER (WHERE p.discovered_at > ${since[0]!})::int AS h0, count(*) FILTER (WHERE p.discovered_at > ${since[1]!})::int AS h1, count(*) FILTER (WHERE p.discovered_at > ${since[2]!})::int AS h2,
        count(*) FILTER (WHERE p.discovered_at > ${since[3]!})::int AS h3, count(*) FILTER (WHERE p.discovered_at > ${since[4]!})::int AS h4, count(*) FILTER (WHERE p.discovered_at > ${since[5]!})::int AS h5,
        count(*) FILTER (WHERE p.discovered_at > ${since[6]!})::int AS h6, count(*) FILTER (WHERE p.discovered_at > ${since[7]!})::int AS h7, count(*) FILTER (WHERE p.discovered_at > ${since[8]!})::int AS h8,
        count(*) FILTER (WHERE p.discovered_at > ${since[9]!})::int AS h9, count(*) FILTER (WHERE p.discovered_at > ${since[10]!})::int AS h10, count(*) FILTER (WHERE p.discovered_at > ${since[11]!})::int AS h11,
        count(*) FILTER (WHERE p.discovered_at > ${since[12]!})::int AS h12, count(*) FILTER (WHERE p.discovered_at > ${since[13]!})::int AS h13, count(*) FILTER (WHERE p.discovered_at > ${since[14]!})::int AS h14,
        count(*) FILTER (WHERE p.discovered_at > ${since[15]!})::int AS h15, count(*) FILTER (WHERE p.discovered_at > ${since[16]!})::int AS h16, count(*) FILTER (WHERE p.discovered_at > ${since[17]!})::int AS h17,
        count(*) FILTER (WHERE p.discovered_at > ${since[18]!})::int AS h18, count(*) FILTER (WHERE p.discovered_at > ${since[19]!})::int AS h19, count(*) FILTER (WHERE p.discovered_at > ${since[20]!})::int AS h20,
        count(*) FILTER (WHERE p.discovered_at > ${since[21]!})::int AS h21, count(*) FILTER (WHERE p.discovered_at > ${since[22]!})::int AS h22, count(*) FILTER (WHERE p.discovered_at > ${since[23]!})::int AS h23
      FROM publications p WHERE p.visibility <> 'withdrawn' AND ${originalPostAdmissionCondition()} AND p.discovered_at > ${dayAgo}`,
      db<Array<Record<string, number>>>`SELECT
        count(*) FILTER (WHERE p.timeline_at > ${since[0]!})::int AS h0, count(*) FILTER (WHERE p.timeline_at > ${since[1]!})::int AS h1, count(*) FILTER (WHERE p.timeline_at > ${since[2]!})::int AS h2,
        count(*) FILTER (WHERE p.timeline_at > ${since[3]!})::int AS h3, count(*) FILTER (WHERE p.timeline_at > ${since[4]!})::int AS h4, count(*) FILTER (WHERE p.timeline_at > ${since[5]!})::int AS h5,
        count(*) FILTER (WHERE p.timeline_at > ${since[6]!})::int AS h6, count(*) FILTER (WHERE p.timeline_at > ${since[7]!})::int AS h7, count(*) FILTER (WHERE p.timeline_at > ${since[8]!})::int AS h8,
        count(*) FILTER (WHERE p.timeline_at > ${since[9]!})::int AS h9, count(*) FILTER (WHERE p.timeline_at > ${since[10]!})::int AS h10, count(*) FILTER (WHERE p.timeline_at > ${since[11]!})::int AS h11,
        count(*) FILTER (WHERE p.timeline_at > ${since[12]!})::int AS h12, count(*) FILTER (WHERE p.timeline_at > ${since[13]!})::int AS h13, count(*) FILTER (WHERE p.timeline_at > ${since[14]!})::int AS h14,
        count(*) FILTER (WHERE p.timeline_at > ${since[15]!})::int AS h15, count(*) FILTER (WHERE p.timeline_at > ${since[16]!})::int AS h16, count(*) FILTER (WHERE p.timeline_at > ${since[17]!})::int AS h17,
        count(*) FILTER (WHERE p.timeline_at > ${since[18]!})::int AS h18, count(*) FILTER (WHERE p.timeline_at > ${since[19]!})::int AS h19, count(*) FILTER (WHERE p.timeline_at > ${since[20]!})::int AS h20,
        count(*) FILTER (WHERE p.timeline_at > ${since[21]!})::int AS h21, count(*) FILTER (WHERE p.timeline_at > ${since[22]!})::int AS h22, count(*) FILTER (WHERE p.timeline_at > ${since[23]!})::int AS h23
      FROM publications p WHERE ${selectedCondition(now)} AND (p.seat OR p.article_id=ANY(${replacements}::text[])) AND p.timeline_at > ${dayAgo}`,
    ]);
    /** Counts per hour, oldest first, from the counts after each mark. */
    const perHour = ([after]: Array<Record<string, number>>) =>
      Array.from({ length: 24 }, (_, index) => {
        const mark = 23 - index;
        return after![`h${mark}`]! - (mark ? after![`h${mark - 1}`]! : 0);
      });
    const collectedBy = perHour(collectedHours),
      selectedBy = perHour(selectedHours);
    const { collected, selectedDay, ...totals } = row!;
    const value: SiteStats = {
      ...totals,
      sourceKinds: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
      sampleSources: sample
        .map(({ id, ...view }) => ({
          view,
          rank: createHash("md5")
            .update(id + beijingDate(now))
            .digest("hex"),
        }))
        .sort((a, b) => a.rank.localeCompare(b.rank))
        .slice(0, 180)
        .map(({ view }) => view),
      day: { collected, selected: selectedDay },
      hours: Array.from({ length: 24 }, (_, index) => ({
        start: new Date(now.getTime() - (24 - index) * 3600_000).toISOString(),
        collected: collectedBy[index]!,
        selected: selectedBy[index]!,
      })),
      latest,
    };
    return value;
  });
}

export { loadSiteInformation } from "../publication/site-information.ts";
