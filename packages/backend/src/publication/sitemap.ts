import { originalPostAdmissionCondition } from "./items.ts";
// Read current qualified metadata on every request. Withdrawals must not survive in a disk fallback.
import { sql } from "../db.ts";
import { escapeXml } from "../lib/text.ts";
import { siteUrl } from "./links.ts";
import { topicPageCounts } from "./topics.ts";
import { PolicyReadError, policyDiscoveryEntries } from "./policies.ts";
import { policyReport } from "./policies-reports.ts";
import { serverModules, type SitemapEntry } from "../modules.ts";
import { z } from "zod";

const MAX_URLS = 45_000;
// Keep in sync with the web's HOME_COUNTRIES; the backend never imports web code.
const COUNTRY_PAGES = ["CN", "AR"];
type Entry = SitemapEntry;
const moduleEntries = z.array(
  z.object({
    loc: z
      .string()
      .regex(/^\/(?!\/)[^\\\s#]*$/)
      .refine((loc) => [...loc].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)),
    revision: z.string().optional(),
    lastmod: z.date().nullish(),
    changefreq: z.enum(["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"]).optional(),
    priority: z.number().min(0).max(1).optional(),
  }),
);

async function entriesForSitemap(): Promise<Entry[]> {
  const entries: Entry[] = [];
  const [latestItem] = await sql<
    { t: Date | null }[]
  >`SELECT max(timeline_at) AS t FROM publications p WHERE visibility = 'public' AND ${originalPostAdmissionCondition()} AND selected`;
  const [latestDaily] = await sql<
    { key: string | null; t: Date | null }[]
  >`SELECT max(key) AS key, max(generated_at) AS t FROM reports r WHERE kind = 'daily' AND NOT EXISTS(SELECT 1 FROM publication.withdrawal_targets w WHERE w.active AND w.lane='news' AND w.target_type='report' AND w.target_key=r.kind||':'||r.key)`;
  const now = latestItem?.t ?? new Date();
  entries.push(
    { loc: "/", lastmod: now, changefreq: "hourly", priority: 1 },
    { loc: "/all", lastmod: now, changefreq: "hourly", priority: 0.9 },
    { loc: "/daily", lastmod: latestDaily?.t, changefreq: "daily", priority: 0.9 },
    { loc: "/hot", lastmod: now, changefreq: "hourly", priority: 0.9 },
    { loc: "/daily/archive", lastmod: latestDaily?.t, changefreq: "daily", priority: 0.7 },
    { loc: "/weekly", changefreq: "weekly", priority: 0.7 },
    { loc: "/monthly", changefreq: "monthly", priority: 0.6 },
    { loc: "/topics", changefreq: "daily", priority: 0.7 },
    { loc: "/metals", changefreq: "daily", priority: 0.7 },
    { loc: "/policies", changefreq: "daily", priority: 0.8 },
    { loc: "/agent", lastmod: now, changefreq: "weekly", priority: 0.7 },
    { loc: "/about", changefreq: "monthly", priority: 0.5 },
    { loc: "/terms", changefreq: "monthly", priority: 0.4 },
    { loc: "/privacy", changefreq: "monthly", priority: 0.4 },
    { loc: "/changelog", lastmod: now, changefreq: "weekly", priority: 0.5 },
  );
  for (const code of COUNTRY_PAGES) entries.push({ loc: `/country/${code}`, lastmod: now, changefreq: "hourly", priority: 0.8 });
  const reports = await sql<
    { kind: string; key: string; generated_at: Date }[]
  >`SELECT kind, key, generated_at FROM reports r WHERE NOT EXISTS(SELECT 1 FROM publication.withdrawal_targets w WHERE w.active AND w.lane='news' AND w.target_type='report' AND w.target_key=r.kind||':'||r.key) ORDER BY kind, key DESC`;
  for (const r of reports)
    entries.push({
      loc: `/${r.kind}/${r.key}`,
      lastmod: r.generated_at,
      changefreq: r.kind === "daily" ? "never" : "monthly",
      priority: r.kind === "daily" ? 0.6 : 0.6,
    });
  for (const t of await topicPageCounts()) {
    if (!t.indexable) continue;
    entries.push({ loc: `/topics/${t.slug}`, lastmod: t.latest, changefreq: "daily", priority: 0.6 });
    for (let p = 2; p <= t.pages; p++) entries.push({ loc: `/topics/${t.slug}/page/${p}`, lastmod: t.latest, changefreq: "weekly", priority: 0.3 });
  }
  // Stories with reports of their own; pages that only gather reports grouped elsewhere (imported story
  // levels, regrouped history) are reachable but not listed.
  const stories = await sql<{ public_id: string; latest_at: Date | null }[]>`
    SELECT public_id::text, latest_at FROM stories WHERE merged_into IS NULL AND EXISTS (
      SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
      WHERE f.story_id = stories.id AND fa.role IN ('primary', 'report') AND p.visibility = 'public' AND ${originalPostAdmissionCondition()} AND p.eligible)
    ORDER BY latest_at DESC NULLS LAST LIMIT 500`;
  for (const s of stories) entries.push({ loc: `/story/${s.public_id}`, lastmod: s.latest_at, changefreq: "daily", priority: 0.5 });
  for (const policy of await policyDiscoveryEntries())
    entries.push({ loc: `/policies/${encodeURIComponent(policy.id)}`, lastmod: policy.lastModified, changefreq: "monthly", priority: 0.6 });
  const policyReports = await sql<{ id: string }[]>`SELECT id FROM publication.policy_reports WHERE current_revision>0 ORDER BY period_key DESC,id`;
  for (const row of policyReports) {
    let report: Awaited<ReturnType<typeof policyReport>>;
    try {
      report = await policyReport(row.id, { limit: 1 });
    } catch (error) {
      if (error instanceof PolicyReadError && [404, 410].includes(error.status)) continue;
      throw error;
    }
    if (report.item_count)
      entries.push({ loc: `/policies/reports/${encodeURIComponent(row.id)}`, lastmod: new Date(report.issued_at), changefreq: "monthly", priority: 0.6 });
  }
  const items = await sql<{ id: string; t: Date }[]>`
    SELECT article_id AS id, updated_at AS t FROM publications p WHERE visibility = 'public' AND ${originalPostAdmissionCondition()} AND indexable ORDER BY timeline_at DESC,article_id`;
  for (const it of items) entries.push({ loc: `/items/${it.id}`, lastmod: it.t, changefreq: "monthly", priority: 0.5 });
  const seen = new Set(entries.map((entry) => entry.loc));
  for (const module of serverModules()) {
    if (!module.sitemap?.entries) continue;
    for (const entry of moduleEntries.parse(await module.sitemap.entries())) {
      if (seen.has(entry.loc)) continue;
      entries.push(entry);
      seen.add(entry.loc);
    }
  }
  return entries;
}

export class SitemapPageNotFound extends Error {}

/** Addresses that are not reader pages have no English version (the web's SHARED rule in i18n/locale.ts). */
const SHARED = /^\/(?:api|feed|admin|rss|og|media|v1|v3|mcp)(?:[/?#.]|$)|\.(?:xml|json|png|svg|ico|txt)(?:[?#]|$)/;
/** The English interface's address of a reader page, or null when the page has one address in every language. */
export function englishLoc(loc: string): string | null {
  if (SHARED.test(loc) || loc === "/en" || loc.startsWith("/en/")) return null;
  return loc === "/" ? "/en" : loc.startsWith("/?") ? `/en${loc.slice(1)}` : `/en${loc}`;
}

type SitemapUrl = Entry & { alternates?: { zh: string; en: string } };
/**
 * Every reader page twice, Chinese and English, each naming both versions and Chinese as the default
 * (TASK-0590, Owner 2026-11-08: readers worldwide should find the site): Google's sitemap form of hreflang.
 */
function withLanguages(entries: Entry[]): SitemapUrl[] {
  return entries.flatMap((entry) => {
    const en = englishLoc(entry.loc);
    if (!en) return [entry];
    const alternates = { zh: entry.loc, en };
    return [
      { ...entry, alternates },
      { ...entry, loc: en, alternates },
    ];
  });
}

/** Split instead of silently dropping entries after the single-file capacity. */
export function renderSitemap(pageEntries: Entry[], page?: number, capacity = MAX_URLS): string {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_URLS) throw new Error("Invalid sitemap capacity");
  const entries = withLanguages(pageEntries);
  const pages = Math.max(1, Math.ceil(entries.length / capacity));
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1 || page > pages)) throw new SitemapPageNotFound("Sitemap page not found");
  if (page === undefined && pages > 1)
    return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${Array.from(
      { length: pages },
      (_, i) => `<sitemap><loc>${escapeXml(siteUrl(`/sitemaps/${i + 1}.xml`))}</loc></sitemap>`,
    ).join("\n")}\n</sitemapindex>\n`;
  const start = ((page ?? 1) - 1) * capacity;
  const body = entries
    .slice(start, start + capacity)
    .map((e) => {
      const parts = [`<loc>${escapeXml(siteUrl(e.loc))}</loc>`];
      if (e.lastmod) parts.push(`<lastmod>${e.lastmod.toISOString()}</lastmod>`);
      if (e.changefreq) parts.push(`<changefreq>${e.changefreq}</changefreq>`);
      if (e.priority !== undefined) parts.push(`<priority>${e.priority}</priority>`);
      if (e.alternates)
        for (const [lang, loc] of [
          ["zh-CN", e.alternates.zh],
          ["en", e.alternates.en],
          ["x-default", e.alternates.zh],
        ] as const)
          parts.push(`<xhtml:link rel="alternate" hreflang="${lang}" href="${escapeXml(siteUrl(loc))}"/>`);
      return `<url>\n${parts.join("\n")}\n</url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${body}\n</urlset>\n`;
}

export async function sitemapXml(page?: number): Promise<string> {
  return renderSitemap(await entriesForSitemap(), page);
}
