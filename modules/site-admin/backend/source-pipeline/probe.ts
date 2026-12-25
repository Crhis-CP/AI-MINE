// Probe one candidate news source (TASK-0770, docs/runbooks/source-pipeline.md §4): read its entry page under
// the normal robots and host pacing, list configurations worth trying (the reviewer's own, declared feeds, a known
// platform layout, WordPress feeds, a guessed list layout), preview each through the production collectors and keep
// the first one whose items pass the quality gate. Nothing is stored here and no model is called.
import * as cheerio from "cheerio";
import { setTimeout as delay } from "node:timers/promises";
import { matchesLexicon, PLATFORM_TEMPLATES, SOURCE_PIPELINE } from "@amp/industry/source-pipeline";
import { CrawlBlocked, CrawlDeferred } from "@amp/backend/acquisition/pacing";
import { crawlFetch, withSourceCrawl } from "@amp/backend/acquisition/crawl";
import { assertSupportedConfig } from "@amp/backend/sources/config-keys";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import type { SourceRow } from "@amp/backend/sources/types";

export interface ProbeCandidate {
  id: string;
  url: string;
  name: string;
  language: string | null;
  hint: { feed?: string; kind?: string; config?: Record<string, unknown> };
  /** Only configurations of this collector kind: an existing source keeps its kind when it is repaired. */
  kind?: Attempt["kind"];
}
export type Attempt = { origin: string; kind: "rss" | "web_list" | "json_list"; config: Record<string, unknown> };
export interface PreviewItem {
  title: string;
  url: string;
  publishedAt: string | null;
  excerpt?: string;
}
export type PreviewResult = { count: number; items: PreviewItem[]; status?: string; retryAt?: string };
export type Preview = (draft: { id: string; kind: Attempt["kind"]; config: Record<string, unknown> }) => Promise<PreviewResult>;
export interface ProbeMetrics {
  count: number;
  valid: number;
  sameSite: number;
  dated: number;
  newestAgeDays: number | null;
  relevance: number;
}
export type ProbeOutcome =
  | { ok: true; attempt: Attempt; filtered: boolean; metrics: ProbeMetrics; tried: string[] }
  | { ok: false; reason: string; retryAt?: Date; metrics?: ProbeMetrics; tried: string[] };

const share = (n: number, d: number) => (d ? Math.round((n / d) * 100) / 100 : 0);
const siteOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");
const sameSite = (url: string, site: string) => {
  try {
    const host = siteOf(url);
    return host === site || host.endsWith(`.${site}`) || site.endsWith(`.${host}`);
  } catch {
    return false;
  }
};

export function rssAttempt(origin: string, feedUrl: string, entry: string, language: string | null, atom = false): Attempt {
  const lang = language ?? "en";
  return {
    origin,
    kind: "rss",
    config: {
      feedUrl,
      language: lang,
      publishedAtField: atom ? "published" : "pubDate",
      sortByPublishedAt: true,
      allowUrlPrefixes: [`${new URL(entry).origin}/`],
      sourceDate: { format: atom ? "iso8601" : "rfc2822", language: lang },
    },
  };
}

type Selection = ReturnType<cheerio.CheerioAPI>;

/** Repeated blocks of headline links on a list page: the largest group sharing one container signature. An item is the
 * nearest container that holds a single headline (the same link may appear twice, on the picture and on the title). */
export function guessListConfig(html: string, entry: string, language: string | null): Record<string, unknown> | null {
  const $ = cheerio.load(html),
    site = siteOf(entry),
    groups = new Map<string, { count: number; linkClass: string | null }>();
  const headline = (link: Selection): string | null => {
    const text = link.text().replace(/\s+/g, " ").trim();
    let href: URL;
    try {
      href = new URL(String(link.attr("href")), entry);
    } catch {
      return null;
    }
    href.hash = "";
    if (text.length < 25 || !sameSite(href.href, site) || href.pathname.split("/").filter(Boolean).length < 1 || href.href === entry) return null;
    return href.href;
  };
  const signatureOf = (node: Selection) => {
    const tag = String(node.prop("tagName") ?? "").toLowerCase();
    const classes = String(node.attr("class") ?? "")
      .split(/\s+/)
      .filter((c) => /^[a-zA-Z][\w-]*$/.test(c) && !/^(col|row|active|first|last|odd|even|clearfix)/.test(c))
      .slice(0, 2);
    return `${tag}${classes.map((c) => `.${c}`).join("")}`;
  };
  $("a[href]").each((_, a) => {
    const href = headline($(a));
    if (!href) return;
    let item: Selection | null = null;
    for (const node of $(a).parents("article, li, tr, div[class]").toArray()) {
      const hrefs = new Set(
        $(node)
          .find("a[href]")
          .toArray()
          .map((x) => headline($(x)))
          .filter(Boolean),
      );
      if (hrefs.size > 1) break;
      item = $(node);
    }
    if (!item) return;
    const signature = signatureOf(item);
    if (signature === "div") return;
    const linkClass =
      String($(a).attr("class") ?? "")
        .split(/\s+/)
        .find((c) => /^[a-zA-Z][\w-]*$/.test(c)) ?? null;
    const group = groups.get(signature) ?? { count: 0, linkClass };
    group.count++;
    if (group.linkClass !== linkClass) group.linkClass = null;
    groups.set(signature, group);
  });
  const [best] = [...groups.entries()].filter(([, g]) => g.count >= 5).sort((a, b) => b[1].count - a[1].count);
  if (!best) return null;
  const [itemSelector, group] = best;
  const item = $(itemSelector).first();
  const heading = ["h1", "h2", "h3", "h4", "h5"].find((h) => item.find(`${h} a[href]`).length);
  const lang = language ?? "en";
  return {
    url: entry,
    language: lang,
    itemSelector,
    linkSelector: heading ? `${heading} a[href]` : group.linkClass ? `a.${group.linkClass}[href]` : "a[href]",
    ...(heading ? { titleSelector: heading } : {}),
    ...listDate(item, $, lang),
    detail: { maxFetches: 10, publishedAtSelector: 'meta[property="article:published_time"]', sourceDate: { format: "iso8601", language: lang } },
    allowUrlPrefixes: [`${new URL(entry).origin}/`],
  };
}

/** A date printed in each list item: a <time> element, an ISO date or a day/month/year date (not for English). */
function listDate(item: Selection, $: cheerio.CheerioAPI, lang: string): Record<string, unknown> {
  if (item.find("time[datetime]").length) return { publishedAtSelector: "time", sourceDate: { format: "iso8601", language: lang } };
  const html = $.html(item);
  if (/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/.test(html))
    return { publishedAtRegex: "(?<!\\d)(\\d{4}-\\d{2}-\\d{2})(?!\\d)", sourceDate: { format: "iso8601", language: lang } };
  const text = item.text();
  if (!lang.startsWith("en") && /(?<!\d)\d{1,2}\/\d{1,2}\/\d{4}(?!\d)/.test(text))
    return {
      publishedAtRegex: "(?<![\\d/])(\\d{1,2}/\\d{1,2}/\\d{4})(?![\\d/])",
      sourceDate: { format: "declared", formatPattern: "DD/MM/YYYY", language: lang },
    };
  if (/^(es|pt)/.test(lang) && /\d{1,2}\s+de\s+\p{L}+\s+de\s+\d{4}/iu.test(text))
    return {
      publishedAtRegex: "(\\d{1,2}\\s+de\\s+[A-Za-z\\u00C0-\\u00FF]+\\s+de\\s+\\d{4})",
      sourceDate: { format: "declared", formatPattern: "D MMMM YYYY", language: lang },
    };
  return {};
}

/** Configurations worth previewing, best first, without repeats. */
export function attemptsFor(candidate: ProbeCandidate, entry: { url: string; contentType: string; body: string } | null): Attempt[] {
  const out: Attempt[] = [],
    seen = new Set<string>();
  const add = (a: Attempt | null) => {
    if (!a) return;
    const key = sha256(stableJson([a.kind, a.config]));
    if (seen.has(key)) return;
    try {
      assertSupportedConfig(a.kind, a.config);
    } catch {
      return;
    }
    seen.add(key);
    out.push(a);
  };
  const { hint, url, language } = candidate;
  if (hint.kind && hint.config) add({ origin: "catalogue", kind: hint.kind as Attempt["kind"], config: hint.config });
  if (hint.feed) add(rssAttempt("catalogue-feed", hint.feed, url, language));
  if (entry) {
    const text = entry.body.slice(0, 2000).trimStart();
    if (/xml|rss|atom/.test(entry.contentType) || /^(<\?xml[^>]*>\s*)?<(rss|feed|rdf:RDF)\b/.test(text))
      add(rssAttempt("entry-is-feed", url, url, language, /<feed\b/.test(text)));
    else {
      const $ = cheerio.load(entry.body);
      $('link[rel~="alternate"][href]').each((_, el) => {
        const type = String($(el).attr("type") ?? "");
        if (!/rss|atom/.test(type)) return;
        const feed = new URL(String($(el).attr("href")), entry.url).href;
        if (sameSite(feed, siteOf(url)) && !/comments?\/feed|\/comments\b/.test(feed)) add(rssAttempt("declared-feed", feed, url, language, /atom/.test(type)));
      });
    }
  }
  for (const t of PLATFORM_TEMPLATES) if (t.match.test(url)) add({ origin: `template:${t.name}`, kind: "web_list", config: t.config(url) });
  if (entry && /\/wp-content\/|name="generator" content="WordPress/i.test(entry.body)) {
    const path = new URL(url).pathname.replace(/\/+$/, "");
    if (path) add(rssAttempt("wordpress", `${new URL(url).origin}${path}/feed/`, url, language));
    add(rssAttempt("wordpress", `${new URL(url).origin}/feed/`, url, language));
  }
  if (entry && !/xml|rss|atom/.test(entry.contentType)) {
    const guessed = guessListConfig(entry.body, url, language);
    if (guessed) add({ origin: "guessed-list", kind: "web_list", config: guessed });
  }
  return out.slice(0, SOURCE_PIPELINE.configsPerProbe);
}

/** The quality gate of docs/runbooks/source-pipeline.md §4.3; null reason when the items pass. */
export function judgePreview(result: PreviewResult, entryUrl: string, now = Date.now()): { reason: string | null; metrics: ProbeMetrics } {
  const gate = SOURCE_PIPELINE.probe,
    items = result.items,
    site = siteOf(entryUrl),
    window = items.slice(0, 10);
  const dates = window.flatMap((i) => (i.publishedAt ? [Date.parse(i.publishedAt)] : [])).filter(Number.isFinite);
  const newest = dates.length ? Math.max(...dates) : null;
  const metrics: ProbeMetrics = {
    count: result.count,
    valid: share(items.filter((i) => i.title.trim().length >= 8 && /^https?:\/\//.test(i.url)).length, items.length),
    sameSite: share(items.filter((i) => sameSite(i.url, site)).length, items.length),
    dated: share(dates.length, window.length),
    newestAgeDays: newest === null ? null : Math.max(0, Math.floor((now - newest) / 86400_000)),
    relevance: share(items.filter((i) => matchesLexicon("mining", `${i.title}\n${i.excerpt ?? ""}`)).length, items.length),
  };
  const reason =
    result.count < gate.minItems || !items.length
      ? "too_few_items"
      : metrics.valid < gate.minValidShare || metrics.sameSite < gate.minSameSiteShare || metrics.dated < gate.minDatedShare
        ? "no_config"
        : metrics.newestAgeDays === null || metrics.newestAgeDays > gate.maxNewestAgeDays
          ? "stale"
          : metrics.relevance === 0
            ? "off_topic"
            : null;
  return { reason, metrics };
}

/** Adds the mining filter to a general source: only mining items are stored, so nothing else is ever judged. */
export function withMiningFilter(config: Record<string, unknown>): Record<string, unknown> {
  const noise = (config.ingestNoiseFilter ?? {}) as Record<string, unknown>;
  return { ...config, ingestNoiseFilter: { ...noise, requireAnyLexicon: "mining" } };
}

const ORDER = ["too_few_items", "no_config", "stale", "off_topic"];

/**
 * The article:published_time of each article page the configuration would read (the first ten items, as the collector's
 * detail step does), keyed by URL; pages without the meta are simply absent. A long host deferral propagates (CrawlDeferred)
 * so the candidate is retried at that time instead of being judged on a partial sample.
 */
async function detailDates(source: SourceRow, candidateId: string, urls: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const url of urls) {
    let res: Awaited<ReturnType<typeof crawlFetch>>;
    try {
      res = await paced(() => withSourceCrawl(source, `probe-detail:${candidateId}:${url}`, () => crawlFetch(url, { timeoutMs: 30_000, maxBytes: 4_000_000 })));
    } catch (error) {
      if (error instanceof CrawlDeferred) throw error;
      continue;
    }
    const value = res.status === 200 ? cheerio.load(res.text())('meta[property="article:published_time"]').attr("content") : undefined;
    if (value && Number.isFinite(Date.parse(value))) out.set(url, new Date(value).toISOString());
  }
  return out;
}

/** Host pacing defers a request by seconds; the same crawl session keeps its reserved slot, so wait and repeat. */
async function paced<T>(run: () => Promise<T>): Promise<T> {
  for (let round = 0; ; round++) {
    try {
      return await run();
    } catch (error) {
      const wait = error instanceof CrawlDeferred ? error.retryAt.getTime() - Date.now() : Number.POSITIVE_INFINITY;
      if (round >= 5 || wait > 15_000) throw error;
      await delay(Math.max(wait, 0) + 50);
    }
  }
}

export async function probeCandidate(candidate: ProbeCandidate, preview: Preview, now = Date.now()): Promise<ProbeOutcome> {
  const probeSource = {
    id: `probe-${candidate.id}`,
    name: candidate.name,
    kind: "web_list",
    config: { url: candidate.url, ...(candidate.language ? { language: candidate.language } : {}) },
    tier: "T2",
    participation_mode: "isolated",
    lane: "news",
    first_party: false,
    interval_minutes: 1440,
    enabled: true,
    cursor: null,
    fail_count: 0,
  } satisfies SourceRow;
  let entry: { url: string; contentType: string; body: string } | null = null;
  const tried: string[] = [];
  try {
    const res = await paced(() =>
      withSourceCrawl(probeSource, `probe:${candidate.id}`, () => crawlFetch(candidate.url, { timeoutMs: 30_000, maxBytes: 4_000_000 })),
    );
    const body = res.text();
    if (res.status === 401 || res.status === 403 || /cf-chl|challenge-platform|captcha|Just a moment\.\.\./i.test(body.slice(0, 20000)))
      return { ok: false, reason: "challenge", tried };
    if (res.status >= 400) return { ok: false, reason: "unreachable", tried };
    entry = { url: res.url || candidate.url, contentType: res.headers.get("content-type") ?? "", body };
  } catch (error) {
    if (error instanceof CrawlDeferred) return { ok: false, reason: "deferred", retryAt: error.retryAt, tried };
    if (error instanceof CrawlBlocked) return { ok: false, reason: error.code === "robots_disallowed" ? "robots_disallowed" : "unreachable", tried };
    // A reviewer's feed or configuration may still work when the list page itself does not answer.
    if (!candidate.hint.feed && !candidate.hint.config) return { ok: false, reason: "unreachable", tried };
  }
  let best: { reason: string; metrics: ProbeMetrics } | null = null;
  for (const attempt of attemptsFor(candidate, entry).filter((a) => !candidate.kind || a.kind === candidate.kind)) {
    tried.push(attempt.origin);
    let result: PreviewResult;
    try {
      result = await paced(async () => {
        const r = await preview({ id: probeSource.id, kind: attempt.kind, config: attempt.config });
        if (r.status === "deferred") throw new CrawlDeferred(new Date(r.retryAt ?? Date.now() + 60_000), "", "preview");
        return r;
      });
    } catch (error) {
      if (error instanceof CrawlDeferred) return { ok: false, reason: "deferred", retryAt: error.retryAt, tried };
      continue;
    }
    let judged = judgePreview(result, candidate.url, now);
    // A list without dates whose configuration reads them from each article page: read those pages, and count only the
    // dates actually found, each on its own item.
    if (judged.reason === "no_config" && judged.metrics.dated < SOURCE_PIPELINE.probe.minDatedShare && attempt.config.detail) {
      let dates: Map<string, string>;
      try {
        dates = await detailDates(
          probeSource,
          candidate.id,
          result.items.slice(0, 10).map((i) => i.url),
        );
      } catch (error) {
        if (error instanceof CrawlDeferred) return { ok: false, reason: "deferred", retryAt: error.retryAt, tried };
        throw error;
      }
      if (dates.size)
        judged = judgePreview(
          { ...result, items: result.items.map((item) => ({ ...item, publishedAt: item.publishedAt ?? dates.get(item.url) ?? null })) },
          candidate.url,
          now,
        );
    }
    if (!judged.reason) {
      const filtered = judged.metrics.relevance < SOURCE_PIPELINE.probe.filterBelowRelevance;
      return { ok: true, attempt: filtered ? { ...attempt, config: withMiningFilter(attempt.config) } : attempt, filtered, metrics: judged.metrics, tried };
    }
    if (!best || ORDER.indexOf(judged.reason) > ORDER.indexOf(best.reason)) best = { reason: judged.reason, metrics: judged.metrics };
  }
  return best ? { ok: false, reason: best.reason, metrics: best.metrics, tried } : { ok: false, reason: "no_config", tried };
}
