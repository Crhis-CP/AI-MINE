import { languageHeaders } from "../lib/http-fetch.ts";
// Web list pages: HTML with selectors, and Markdown through Jina Reader.
import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import type { z } from "zod";
import { contentDocument } from "../lib/page-content.ts";
import { crawlFetch as guardedFetch, crawlExternal, crawlReadKey } from "../acquisition/crawl.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { readable, type ExtractedBody } from "../content/extract.ts";
import { jinaRead } from "../providers/jina.ts";
import {
  conditionalListingHeaders,
  FetchError,
  listingNotModified,
  listingValidator,
  type Candidate,
  type ConditionalListing,
  type ListingValidator,
  type SourceRow,
} from "./types.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { observeSourceDate, previewSourceDate, toDateCandidate } from "./date-extraction.ts";
import { readLabeledPublicationDate } from "./labeled-date.ts";
import { sourcePublishedAt } from "./published-at.ts";
import { getPath } from "./json-list.ts";
import type { SourceDateObservationInput } from "@amp/contracts/time-assertion";
import { identityKeyForUrl } from "../lib/url.ts";
import { isSignInUrl } from "../lib/auth-page.ts";
import { throughForms } from "./form-address.ts";
import type { ListAddress } from "./config-keys.ts";

export { parseLooseDate, sourcePublishedAt } from "./published-at.ts";
export { formUrls, throughForms } from "./form-address.ts";

const JINA_PREFIX = "https://r.jina.ai/";

/** Only structured data identifying this article can contribute a publication date. */
function jsonLdDates($: cheerio.CheerioAPI, url: string, keepFragment = false): Array<{ raw: string; locator: string }> {
  const values: Array<{ raw: string; locator: string }> = [];
  const samePage = (value: unknown) => {
    if (typeof value !== "string") return false;
    try {
      const candidate = identityKeyForUrl(new URL(value, url).href, { keepFragment });
      return candidate !== null && candidate === identityKeyForUrl(url, { keepFragment });
    } catch {
      return false;
    }
  };
  const visit = (value: unknown, locator: string, depth = 0) => {
    if (depth > 6 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        visit(item, `${locator}[${i}]`, depth + 1);
      });
      return;
    }
    const row = value as Record<string, unknown>;
    const types = Array.isArray(row["@type"]) ? row["@type"] : [row["@type"]];
    const page = row.mainEntityOfPage;
    const identity = typeof page === "object" && page !== null ? (page as Record<string, unknown>)["@id"] : page;
    if (
      types.some((type) => typeof type === "string" && /(?:^|\/)(Article|NewsArticle|BlogPosting)$/.test(type)) &&
      [row.url, row["@id"], identity].some(samePage) &&
      typeof row.datePublished === "string"
    )
      values.push({ raw: row.datePublished, locator: `${locator}.datePublished` });
    visit(row["@graph"], `${locator}.@graph`, depth + 1);
  };
  $('script[type="application/ld+json"]').each((i, element) => {
    try {
      visit(JSON.parse($(element).text()), `script[type=application/ld+json][${i}]`);
    } catch {
      /* Broken JSON is not a date claim. */
    }
  });
  return values;
}

function detailDate(text: string, url: string, source: SourceRow, $: cheerio.CheerioAPI | null, observedAt: string): SourceDateObservationInput {
  const d = source.config.detail ?? {},
    candidates: SourceDateObservationInput[] = [];
  const add = (raw: string, locator: string, standard = false) => {
    const item = observeSourceDate(source, url, raw, locator, { detail: true, observedAt, ...(standard ? { format: "unknown" } : {}) });
    if (standard) {
      item.meaning = "published";
      item.publicationBasis = "source_published";
      item.basis = `Source field: ${locator}`;
    }
    candidates.push(item);
  };
  if (d.publishedAtSelector) {
    const node = $?.(d.publishedAtSelector).first();
    const raw = node?.attr("datetime") ?? node?.attr("content") ?? node?.attr("title") ?? node?.text() ?? "";
    if (raw.trim()) add(raw, `selector:${d.publishedAtSelector}`);
  } else if (d.publishedAtRegex) {
    const raw = new RegExp(d.publishedAtRegex).exec(text)?.[1] ?? "";
    if (raw.trim()) add(raw, `regex:${d.publishedAtRegex}`);
  }
  if ($) {
    $('meta[property="article:published_time"], meta[name="pubdate"], meta[itemprop="datePublished"], time[itemprop="datePublished"]').each((i, el) => {
      const node = $(el),
        raw = node.attr("content") ?? node.attr("datetime") ?? node.text();
      const scope = node.closest("[itemscope]"),
        itemId = scope.attr("itemid");
      let bound = false;
      if (itemId) {
        try {
          const keepFragment = source.config.preserveUrlFragment === true;
          const identity = identityKeyForUrl(new URL(itemId, url).href, { keepFragment });
          bound = identity !== null && identity === identityKeyForUrl(url, { keepFragment });
        } catch {
          /* An invalid identity cannot describe this article. */
        }
      }
      const fragmentIdentity = source.config.preserveUrlFragment === true && !!new URL(url).hash;
      const pageMeta = node.is("meta") && node.parent().is("head") && (!itemId || bound) && (!fragmentIdentity || bound);
      const articleScope = bound && (scope.attr("itemtype") ?? "").split(/\s+/).some((type) => /(?:^|\/)(Article|NewsArticle|BlogPosting)$/.test(type));
      if (!pageMeta && !articleScope) return;
      if (raw.trim()) add(raw, `${pageMeta && !fragmentIdentity ? "head" : `itemscope:${itemId}`}/publication-metadata[${i}]`, true);
    });
    for (const item of jsonLdDates($, url, source.config.preserveUrlFragment === true)) add(item.raw, item.locator, true);
  }
  // A configured rule that found nothing must not hide a date the page itself labels as published.
  if (!candidates.some((c) => c.raw.trim()) && !(source.config.preserveUrlFragment === true && new URL(url).hash)) {
    const labeled = readLabeledPublicationDate(text, { metadata: false });
    if (labeled) add(labeled.raw, "page label 发布日期", true);
  }
  const filled = candidates.filter((c) => c.raw.trim());
  const primary = filled.shift() ?? candidates[0] ?? observeSourceDate(source, url, "", "page publication metadata absent", { detail: true, observedAt });
  if (filled.length) primary.alternatives = filled.map(toDateCandidate);
  return primary;
}

/** Prefix rules ignore the scheme: a Jina listing of an http:// address links its posts over http. */
const overHttps = (url: string) => url.replace(/^http:\/\//i, "https://");

export function allowed(url: string, source: SourceRow): boolean {
  const allow: string[] = (source.config.allowUrlPrefixes ?? []).map(overHttps);
  const deny: string[] = (source.config.denyUrlPrefixes ?? []).map(overHttps);
  const target = overHttps(url);
  if (deny.some((p) => target.startsWith(p))) return false;
  return allow.length === 0 || allow.some((p) => target.startsWith(p));
}

/** A link back to the listing page itself (skip links, in-page anchors such as #paper, #blog). */
function listingItself(url: string, listing: string): boolean {
  const bare = (x: URL) => `${x.host}${x.pathname.replace(/\/$/, "")}`;
  return bare(new URL(url)) === bare(new URL(listing));
}

/**
 * Navigation a listing links to but that is no post: the listing itself, year archives, and taxonomy,
 * author and pagination pages.
 */
function navigationLink(url: string, listing: string): boolean {
  if (listingItself(url, listing) || isSignInUrl(url)) return true;
  const u = new URL(url);
  return /\/(label|labels|tag|tags|category|categories|author|authors|page)(\/|$)/i.test(u.pathname) || /\/(19|20)\d{2}(\/\d{1,2})?\/?$/.test(u.pathname);
}

/** Absolute http(s) URL; a link to the listing's own https site keeps https. */
function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null;
  try {
    const u = new URL(href, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const b = new URL(base);
    if (u.protocol === "http:" && b.protocol === "https:" && u.host === b.host) u.protocol = "https:";
    return u.toString();
  } catch {
    return null;
  }
}

/** The lists this source reads: `url` and `alsoUrls`; {year} and {lastYear} stand for the years of a list kept by year. */
function listingUrls(source: SourceRow): string[] {
  const year = new Date().getUTCFullYear();
  return [source.config.url ?? "", ...(source.config.alsoUrls ?? [])].map((url) =>
    String(url)
      .replaceAll("{year}", String(year))
      .replaceAll("{lastYear}", String(year - 1)),
  );
}

async function fetchListingText(
  source: SourceRow,
  url: string,
  conditional?: { previous: ListingValidator | null; configHash: string },
): Promise<{ text: string; viaJina: boolean; base: string; validator?: ListingValidator; notModified?: boolean }> {
  if (!url) throw new FetchError("url missing");
  if (url.startsWith(JINA_PREFIX)) {
    const target = url.slice(JINA_PREFIX.length);
    const page = await crawlExternal(target, "source_listing", () =>
      jinaRead(target, {
        purpose: "source_listing",
        lane: source.lane,
        runtimeControl: source.collectionControl,
        signal: source.collectionSignal,
        subject: `source:${source.id}`,
        cacheToleranceSeconds: source.config.cacheToleranceSeconds,
        perRead: true,
        readKey: source.collectionReadKey ?? crawlReadKey(),
      }),
    );
    return { text: page.markdown, viaJina: true, base: source.config.baseUrl ?? target };
  }
  const usable = conditional?.previous?.configHash === conditional?.configHash ? (conditional?.previous ?? null) : null;
  const read = (validators: ListingValidator | null) =>
    throughForms(source.config, guardedFetch)(url, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        ...languageHeaders(source.config.acceptLanguage),
        ...conditionalListingHeaders(validators),
      },
      timeoutMs: 25_000,
      retryDropped: true,
    });
  let res = await read(usable);
  // A redirect may have changed destinations, whose validators are unrelated to the old ones.
  if (res.status === 304 && usable && res.url !== usable.responseUrl) res = await read(null);
  const base = source.config.baseUrl ?? url;
  const validator = conditional ? listingValidator(conditional.configHash, res, usable) : undefined;
  if (listingNotModified(res, usable)) return { text: "", viaJina: false, base, validator, notModified: true };
  if (res.status !== 200) throw new FetchError(`HTTP ${res.status}`, res.status);
  // Some listings are filled in by script from JSON that carries the list HTML (MOFCOM's page units
  // answer {"data":{"html":"<ul>…"}}): read that string, then parse it like any page.
  const path = source.config.htmlJsonPath;
  if (!path) return { text: res.text(), viaJina: false, base, validator };
  let html: unknown;
  try {
    html = getPath(JSON.parse(res.text()), String(path));
  } catch {
    throw new FetchError("htmlJsonPath: the listing is not JSON");
  }
  if (typeof html !== "string") throw new FetchError(`htmlJsonPath: no string at ${path}`);
  return { text: html, viaJina: false, base, validator };
}

export function fromMarkdown(md: string, base: string, source: SourceRow): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  const listing = String(source.config.url ?? base).replace(JINA_PREFIX, "");
  // Card links wrap an image and the text, [![alt](img) ##### Title …](url "Title"): images go first so the
  // link text is plain; a bare image link is then left without a title and skipped, as are nav-length labels.
  // Each pattern takes in what has no address, too: a page of open brackets is read once, not from every bracket again.
  const text = md.slice(0, md.lastIndexOf(")") + 1).replace(/!\[[^\]]*(?:\](\([^)]*\))?|$)/g, (as, address) => (address ? "" : as));
  // Listings whose teasers link other articles in their prose (Axios: "capping a [chaotic three weeks](…)")
  // take only links that begin their line, after heading, list, quote or emphasis marks and image links.
  const startsLine = (at: number) => {
    const before = text.slice(Math.max(0, at - 1000), at);
    return /^[\s>#*+_|-]*(?:\d+[.)]\s*)?[\s*_]*$/.test(before.slice(before.lastIndexOf("\n") + 1).replace(/\[\]\([^)]*\)/g, ""));
  };
  for (const m of text.matchAll(/\[([^\]]*)(?:\](?:\((https?:\/\/[^)\s]{1,4000}|\/[^)\s]{0,4000})(?:\s+"([^"]*)")?\))?|$)/g)) {
    if (!m[2]) continue;
    // A bracket left open long before is no part of the label: it begins at the first one within 1,000 characters.
    const skipped = m[1]!.length > 1000 ? m[1]!.indexOf("[", m[1]!.length - 1001) + 1 : 0;
    if (m[1]!.length - skipped > 1000) continue;
    const url = absolute(m[2], base);
    if (!url || seen.has(url) || !allowed(url, source) || navigationLink(url, listing)) continue;
    if (source.config.linksStartLine === true && !startsLine(m.index! + skipped)) continue;
    const label = collapseWhitespace(m[1]!.slice(skipped).replace(/[*_`#]/g, ""));
    // A title attribute the card text already contains is the clean title, without dates and blurbs.
    const attr = collapseWhitespace(m[3] ?? "");
    const title = attr.length >= 6 && label.includes(attr) ? attr : label;
    if (title.length < 6) continue;
    seen.add(url);
    out.push({ url, title });
  }
  return out;
}

/** The address a link stands for that only a script follows: its attributes filled into {data-id}, its own absolute link into {href}. */
function templateLink(template: string, link: cheerio.Cheerio<AnyNode>, base: string): string | undefined {
  let complete = true;
  const url = template.replace(/\{([\w-]+)\}/g, (_, name: string) => {
    const value = name === "href" ? absolute(link.attr("href"), base) : link.attr(name);
    complete &&= !!value;
    return name === "href" ? (value ?? "") : encodeURIComponent(value ?? "");
  });
  return complete ? url : undefined;
}

/** `issue` is the publication date the issue itself states: it dates every entry, whatever date an entry prints of its own. */
export function htmlListDocument(html: string, base: string, source: SourceRow, observedAt?: string, issue?: { raw: string; locator: string }) {
  const c = source.config;
  contentDocument(html);
  const $ = cheerio.load(html);
  const out: { html: string; candidate: Candidate | null }[] = [];
  const itemSel: string | undefined = c.itemSelector;
  const nodes = itemSel ? $(itemSel).toArray() : $("a[href]").toArray();
  for (const node of nodes) {
    const el = $(node);
    const linkEl = c.linkSelector ? (el.is(c.linkSelector) ? el : el.find(c.linkSelector).first()) : el.is("a") ? el : el.find("a[href]").first();
    const url = absolute(c.linkTemplate ? templateLink(c.linkTemplate, linkEl, base) : linkEl.attr("href"), base);
    if (!url) {
      out.push({ html: $.html(node), candidate: null });
      continue;
    }
    const titleEl = c.titleSelector ? (el.is(c.titleSelector) ? el : el.find(c.titleSelector).first()) : linkEl;
    const title = collapseWhitespace(titleEl.text() || linkEl.attr("title") || "");
    if (!title) {
      out.push({ html: $.html(node), candidate: null });
      continue;
    }
    let raw = "",
      locator = "listing publication field absent";
    if (issue) ({ raw, locator } = issue);
    else if (Array.isArray(c.publishedAtSelectors) && c.publishedAtSelectors.length) {
      const separator = typeof c.publishedAtPartSeparator === "string" ? c.publishedAtPartSeparator : "";
      const selectors = c.publishedAtSelectors.filter((selector: unknown): selector is string => typeof selector === "string" && selector.trim().length > 0);
      raw = selectors
        .map((selector) => collapseWhitespace(el.find(selector).first().text()))
        .filter(Boolean)
        .join(separator);
      locator = `selectors:${selectors.join("|")}`;
    } else if (c.publishedAtSelector) {
      const node = el.find(c.publishedAtSelector).first();
      raw = node.attr("datetime") ?? node.attr("title") ?? node.text();
      locator = `selector:${c.itemSelector ?? "a[href]"}/${c.publishedAtSelector}`;
    } else if (c.publishedAtRegex) {
      raw = new RegExp(c.publishedAtRegex).exec($.html(el))?.[1] ?? "";
      locator = `regex:${c.publishedAtRegex}`;
    }
    const sourceDateObservation = observeSourceDate(source, url, raw, locator, { observedAt });
    const time = previewSourceDate(sourceDateObservation);
    out.push({ html: $.html(node), candidate: { url, title, publishedAt: sourcePublishedAt(time, c.publishedAtUtcOffset), sourceDateObservation } });
  }
  return out;
}

export function fromHtml(html: string, base: string, source: SourceRow, issue?: { raw: string; locator: string }): Candidate[] {
  const seen = new Set<string>(),
    listing = String(source.config.url ?? base).replace(JINA_PREFIX, "");
  return htmlListDocument(html, base, source, undefined, issue).flatMap(({ candidate }) => {
    if (
      !candidate ||
      seen.has(candidate.url) ||
      isSignInUrl(candidate.url) ||
      !allowed(candidate.url, source) ||
      (!source.config.preserveUrlFragment && listingItself(candidate.url, listing))
    )
      return [];
    seen.add(candidate.url);
    return [candidate];
  });
}

export function listingFormPages(firstPage: number | undefined, maxPages: number | undefined) {
  const start = Number.isInteger(firstPage) ? firstPage! : 1;
  const count = Math.min(5, Math.max(1, Number.isInteger(maxPages) ? maxPages! : 1));
  return { firstPage: start, pageCount: count };
}

export function formPageRequest(html: string, baseUrl: string, selector: string, pageField: string, page: number) {
  const $ = cheerio.load(html);
  const form = $(selector).first();
  if (!form.length) throw new FetchError("翻页表单不存在");
  const method = (form.attr("method") ?? "get").toUpperCase() === "POST" ? "POST" : "GET";
  const action = new URL(form.attr("action") || baseUrl, baseUrl);
  const fields = new URLSearchParams();
  form.find("input, select, textarea").each((_, element) => {
    const node = $(element);
    const name = node.attr("name");
    if (!name || name === pageField) return;
    const type = (node.attr("type") ?? "").toLowerCase();
    if ((type === "checkbox" || type === "radio") && node.attr("checked") === undefined) return;
    fields.append(name, node.is("textarea") ? node.text() : (node.attr("value") ?? ""));
  });
  fields.set(pageField, String(page));
  if (method === "GET") {
    for (const [key, value] of fields) action.searchParams.set(key, value);
    return { url: action.href, method: "GET" as const, body: undefined, contentType: undefined };
  }
  return { url: action.href, method: "POST" as const, body: fields.toString(), contentType: "application/x-www-form-urlencoded" };
}

/**
 * One direct, single-page HTML listing revalidated with the previous response's ETag/Last-Modified. Reader-rendered,
 * form-paginated listings and lists read in several steps have no single validator and are read as before.
 */
export async function fetchWebListConditional(source: SourceRow, previous: ListingValidator | null): Promise<ConditionalListing> {
  const c = source.config,
    url = listingUrls(source)[0]!;
  const configHash = sha256(stableJson(c));
  if (url.startsWith(JINA_PREFIX) || c.pageForm || c.listAddress || c.alsoUrls || c.parseMode === "markdown")
    return { candidates: await fetchWebList(source), validator: { configHash, responseUrl: url, etag: null, lastModified: null }, notModified: false };
  const listing = await fetchListingText(source, url, { previous, configHash });
  if (listing.notModified) return { candidates: [], validator: listing.validator!, notModified: true };
  const out = fromHtml(listing.text, listing.base, source);
  if (out.length === 0) throw new FetchError("no items matched (html)");
  return { candidates: out, validator: listing.validator!, notModified: false };
}

/**
 * An empty list is passed over while another list of the source has entries (a year that has no laws yet); a source all
 * of whose lists are empty has changed or is down.
 */
export async function fetchWebList(source: SourceRow): Promise<Candidate[]> {
  const urls = listingUrls(source);
  const mode = source.config.parseMode ?? (urls[0]!.startsWith(JINA_PREFIX) ? "markdown" : "html");
  const out = new Map<string, Candidate>();
  for (const url of urls) for (const item of await readList(source, url, mode)) if (!out.has(item.url)) out.set(item.url, item);
  if (!out.size) throw new FetchError(`no items matched (${mode})`);
  return [...out.values()];
}

async function readList(source: SourceRow, url: string, mode: string): Promise<Candidate[]> {
  let { text, base } = await fetchListingText(source, url);
  if (mode === "markdown") return fromMarkdown(text, base, source);
  // A gazette whose first page only names the current issue: the list is the page its number and date lead to.
  const named = source.config.listAddress as z.infer<typeof ListAddress> | undefined;
  let issue: { raw: string; locator: string } | undefined;
  if (named) {
    const parts = new RegExp(named.pattern, "u").exec(text)?.groups;
    if (!parts) throw new FetchError("listAddress: the page names no list");
    if (parts.published) issue = { raw: parts.published, locator: `listAddress:${named.pattern}` };
    const list = named.url.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(parts[name] ?? ""));
    ({ text, base } = await fetchListingText(source, list));
  }
  const out = fromHtml(text, base, source, issue);
  const form = source.config.pageForm as { selector?: string; pageField?: string; firstPage?: number; maxPages?: number } | undefined;
  if (form?.selector && form.pageField) {
    const pages = listingFormPages(form.firstPage, form.maxPages);
    const firstPage = pages.firstPage;
    const pageCount = pages.pageCount;
    let html = text;
    const seen = new Set(out.map((item) => item.url));
    for (let page = firstPage + 1; page < firstPage + pageCount; page++) {
      const request = formPageRequest(html, base, form.selector, form.pageField, page);
      const response = await guardedFetch(request.url, {
        method: request.method,
        headers: { ...languageHeaders(source.config.acceptLanguage), ...(request.contentType ? { "content-type": request.contentType } : {}) },
        body: request.body,
        timeoutMs: 25_000,
        retryDropped: request.method === "GET",
      });
      if (response.status !== 200) break;
      html = response.text();
      const more = fromHtml(html, base, source, issue).filter((item) => !seen.has(item.url));
      if (!more.length) break;
      for (const item of more) seen.add(item.url);
      out.push(...more);
    }
  }
  return out;
}

export interface DetailNeed {
  date: boolean;
  title: boolean;
  summary: boolean;
  /** Reuse HTML already needed for metadata; never fetch a page just for this hint. */
  body?: boolean;
}

/**
 * What a listing's detail pages add (config.detail): the date, title and summary its rules find. Each
 * rule reads the rendering it was written for. For a listing read through Jina, regexes match Jina's
 * text ("Published Time: …", "# Heading"), so that paid rendering is bought only when such a rule is
 * needed; selectors and page metadata read the page's own HTML.
 */
export async function fetchDetail(
  url: string,
  source: SourceRow,
  need: DetailNeed,
): Promise<{
  publishedAt: Date | null;
  sourceDateObservation?: SourceDateObservationInput;
  title: string | null;
  summary: string | null;
  body: ExtractedBody | null;
}> {
  let observedAt = new Date().toISOString();
  const d = source.config.detail ?? {};
  const jinaListing = String(source.config.url ?? "").startsWith(JINA_PREFIX);
  const dateInJina = need.date && jinaListing && !!d.publishedAtRegex;
  const titleInJina = need.title && jinaListing && !!d.titleRegex;
  const jina =
    dateInJina || titleInJina
      ? (
          await crawlExternal(url, "source_detail", () =>
            jinaRead(url, { purpose: "source_detail", lane: source.lane, runtimeControl: source.collectionControl, subject: `source:${source.id}` }),
          )
        ).raw
      : null;
  let html: string | null = null;
  let body: ExtractedBody | null = null;
  if ((need.date && !dateInJina) || (need.title && !titleInJina) || need.summary || need.body) {
    const res = await throughForms(source.config, guardedFetch)(url, { headers: languageHeaders(source.config.acceptLanguage), timeoutMs: 20_000 });
    if (res.status !== 200) throw new FetchError(`Detail HTTP ${res.status}`, res.status);
    if (res.status === 200) {
      observedAt = res.fetchedAt ?? observedAt;
      html = res.text();
      contentDocument(html);
      if (need.body && /html/.test(res.headers.get("content-type") ?? "")) {
        try {
          body = readable(html, res.url, { preserve: source.config.detail?.preserve, reveal: source.config.detail?.reveal });
        } catch {
          /* A failed extraction must not discard the detail metadata. */
        }
      }
    }
  }
  const $ = html === null ? null : cheerio.load(html);

  const dateText = dateInJina ? jina : html;
  const sourceDateObservation = need.date && dateText !== null ? detailDate(dateText, url, source, dateInJina ? null : $, observedAt) : undefined;

  let title: string | null = null;
  if (need.title) {
    const titleText = titleInJina ? jina : html;
    if (d.titleRegex && titleText !== null) title = collapseWhitespace(new RegExp(d.titleRegex, "m").exec(titleText)?.[1] ?? "") || null;
    else if (d.titleSelector && $) title = collapseWhitespace($(d.titleSelector).first().text()) || null;
  }

  let summary: string | null = null;
  if (need.summary && $) {
    const el = $(d.summarySelector).first();
    summary = collapseWhitespace(el.attr("content") ?? el.text()) || null;
  }
  const time = sourceDateObservation ? previewSourceDate(sourceDateObservation) : null;
  return { publishedAt: sourcePublishedAt(time, d.publishedAtUtcOffset), sourceDateObservation, title, summary, body };
}
