import { languageHeaders } from "../lib/http-fetch.ts";
// RSS 2.0 / Atom / RDF feeds.
import { XMLParser } from "fast-xml-parser";
import { crawlFetch as guardedFetch } from "../acquisition/crawl.ts";
import { collapseWhitespace, stripTags } from "../lib/text.ts";
import { sanitizeBody } from "../content/sanitize.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";
import { observeSourceDate, previewSourceDate } from "./date-extraction.ts";
import { feedPublishedAt } from "./published-at.ts";

const parserOptions = {
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  cdataPropName: "#cdata",
  processEntities: true,
  htmlEntities: true,
  trimValues: true,
  // XHTML is mixed content: keep its markup and text order for stripTags/sanitizeBody below.
  // Only XHTML stops parsing; escaped HTML and CDATA retain their existing entity handling.
  stopNodes: ["feed.entry.title[type=xhtml]", "feed.entry.summary[type=xhtml]", "feed.entry.content[type=xhtml]"],
};
const parser = new XMLParser(parserOptions);
// Preserve the original date string without changing the established title/body XML handling.
const dateParser = new XMLParser({ ...parserOptions, trimValues: false, parseTagValue: false });
type DateFields = Record<string, unknown>;
type DateDocument = {
  rss?: { channel?: { item?: DateFields | DateFields[] } };
  "rdf:RDF"?: { item?: DateFields | DateFields[] };
  feed?: { entry?: DateFields | DateFields[] };
};

function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("#cdata" in o) return text(o["#cdata"]);
    if ("#text" in o) return text(o["#text"]);
  }
  return "";
}

function arr<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function parseDate(v: string): Date | null {
  if (!v) return null;
  const t = Date.parse(v);
  if (Number.isFinite(t)) return new Date(t);
  // RFC 822 variants with Chinese weekday or odd zones
  const cleaned = v
    .replace(/星期[一二三四五六日天]/, "")
    .replace(/\s+/g, " ")
    .trim();
  const t2 = Date.parse(cleaned);
  return Number.isFinite(t2) ? new Date(t2) : null;
}

function atomLink(links: unknown): string {
  const list = arr(links as Record<string, string> | Array<Record<string, string>>);
  const alt = list.find((l) => typeof l === "object" && (!l["@rel"] || l["@rel"] === "alternate"));
  if (alt && typeof alt === "object") return alt["@href"] ?? "";
  const first = list[0];
  return typeof first === "string" ? first : (first?.["@href"] ?? "");
}

export function imagesFrom(html: string, base: string): Array<{ kind: "image"; url: string }> {
  const out: Array<{ kind: "image"; url: string }> = [];
  // Tag by tag, so that a page of "<img " is read once.
  for (const [tag] of html.matchAll(/<img\b[^>]*/gi)) {
    const m = /^<img\b[^>]*\bsrc="([^"]+)"/i.exec(tag);
    if (!m) continue;
    try {
      out.push({ kind: "image", url: new URL(m[1]!, base).toString() });
    } catch {
      // ignore bad urls
    }
    if (out.length >= 6) break;
  }
  return out;
}

/**
 * Feed text of an editorial source that only teases the article: short and ending in a "read more"
 * mark (The Verge's "Read the full story at The Verge."). Treated as a summary, so extraction fetches
 * the page before the article is judged.
 */
const TEASER_BELOW = 1200;
const TEASER_MARKS = [
  /\bappeared first on\b/i,
  /\bread (?:the )?full (?:story|article)\b/i,
  /\bcontinue reading\b/i,
  /\bread more\b/i,
  /…\s*$/,
  /\[\s*(?:…|\.\.\.)\s*\]\s*$/,
];

export function isTeaser(text: string): boolean {
  const t = text.trim();
  return t.length < TEASER_BELOW && TEASER_MARKS.some((m) => m.test(t));
}

/**
 * The body and excerpt of a feed entry: its text when it is the article, else no body (a summary, or
 * a teaser that stands in as the excerpt when the entry has none).
 */
function feedText(bodyHtml: string | null, summaryHtml: string, source: SourceRow): Pick<Candidate, "excerpt" | "bodyHtml" | "bodyText" | "bodyStatus"> {
  const bodyText = bodyHtml ? stripTags(bodyHtml) : null;
  const teaser = !!bodyText && source.participation_mode === "editorial" && isTeaser(bodyText);
  const excerpt = summaryHtml ? collapseWhitespace(stripTags(summaryHtml)).slice(0, 2000) : teaser ? collapseWhitespace(bodyText!) : null;
  return bodyText && bodyText.length > 280 && !teaser
    ? { excerpt, bodyHtml, bodyText, bodyStatus: "ok" }
    : { excerpt, bodyHtml: null, bodyText: null, bodyStatus: "pending" };
}

interface RssValidator {
  configHash: string;
  responseUrl: string;
  etag: string | null;
  lastModified: string | null;
}

export interface RssRead {
  candidates: Candidate[];
  validator: RssValidator;
  notModified: boolean;
}

export async function fetchRss(source: SourceRow, opts: { force?: boolean } = {}): Promise<RssRead> {
  let observedAt = new Date().toISOString();
  const url = String(source.config.feedUrl ?? "");
  if (!url) throw new FetchError("feedUrl missing");
  // Config changes can alter parsing/filtering even when the upstream bytes did not change.
  const configHash = sha256(stableJson(source.config));
  const previous = !opts.force && source.cursor?.rss?.configHash === configHash ? (source.cursor.rss as RssValidator) : null;
  const plainHeaders = {
    accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8",
    ...languageHeaders(source.config.acceptLanguage),
  };
  const headers: Record<string, string> = { ...plainHeaders };
  if (previous?.etag) headers["if-none-match"] = previous.etag;
  if (previous?.lastModified) headers["if-modified-since"] = previous.lastModified;
  let res = await guardedFetch(url, { headers, timeoutMs: 25_000, retryDropped: true });
  // A redirect may have changed destinations, whose ETag namespace is unrelated to the old one.
  if (res.status === 304 && previous && res.url !== previous.responseUrl) {
    res = await guardedFetch(url, { headers: plainHeaders, timeoutMs: 25_000, retryDropped: true });
  }
  const validator: RssValidator = {
    configHash,
    responseUrl: res.url,
    etag: res.headers.get("etag") ?? (res.status === 304 ? (previous?.etag ?? null) : null),
    lastModified: res.headers.get("last-modified") ?? (res.status === 304 ? (previous?.lastModified ?? null) : null),
  };
  if (res.status === 304 && previous && (previous.etag || previous.lastModified) && res.url === previous.responseUrl) {
    return { candidates: [], validator, notModified: true };
  }
  if (res.status !== 200) throw new FetchError(`HTTP ${res.status}`, res.status);
  observedAt = res.fetchedAt ?? observedAt;
  let doc: Record<string, any>;
  let dateDoc: DateDocument;
  try {
    doc = parser.parse(res.text());
    dateDoc = dateParser.parse(res.text());
  } catch (e) {
    throw new FetchError(`feed parse error: ${String(e).slice(0, 200)}`);
  }
  const summaryIsBody = source.config.summaryIsBody === true;
  // Entries that are sections of one page (#september-24-2026 …) keep their fragment as identity.
  const identity = (link: string) =>
    source.config.preserveUrlFragment === true ? { identityKey: identityKeyForUrl(link, { keepFragment: true }) ?? undefined } : {};
  const out: Candidate[] = [];

  const channel = doc.rss?.channel ?? doc["rdf:RDF"];
  if (channel) {
    const items = arr(doc.rss?.channel?.item ?? doc["rdf:RDF"]?.item);
    const dateItems = arr(dateDoc.rss?.channel?.item ?? dateDoc["rdf:RDF"]?.item);
    for (const [index, it] of items.entries()) {
      const href = text(it.link) || text(it.guid);
      const title = collapseWhitespace(stripTags(text(it.title)));
      if (!href || !title) continue;
      const link = new URL(href, url).toString();
      const contentEncoded = text(it["content:encoded"]);
      const description = text(it.description);
      const bodyHtmlRaw = contentEncoded || (summaryIsBody ? description : "");
      const bodyHtml = bodyHtmlRaw ? sanitizeBody(bodyHtmlRaw, link) : null;
      const enclosure = arr(it.enclosure as Record<string, string> | Array<Record<string, string>>).find((e) => /^image\//.test(e?.["@type"] ?? ""));
      const media = [...(enclosure ? [{ kind: "image" as const, url: enclosure["@url"]! }] : []), ...(bodyHtmlRaw ? imagesFrom(bodyHtmlRaw, link) : [])];
      const dateFields = dateItems[index] ?? {};
      const dateField = source.config.publishedAtField ?? ["pubDate", "published", "dc:date"].find((field) => text(dateFields[field]).trim()) ?? "pubDate";
      const sourceDateObservation = observeSourceDate(source, link, text(dateFields[dateField]), `feed.item[${index}].${dateField}`, { observedAt });
      const declared = source.config.sourceDate;
      if (
        dateField === "dc:date" &&
        !(source.config.publishedAtField === "dc:date" && declared?.meaning && declared?.publicationBasis && declared?.basis?.trim())
      ) {
        sourceDateObservation.publicationBasis = "other";
        sourceDateObservation.basis = "RSS dc:date 日期候选；与发布时间的关系尚未核实";
      }
      const time = previewSourceDate(sourceDateObservation);
      out.push({
        url: link,
        ...identity(link),
        title,
        author: text(it["dc:creator"]) || text(it.author) || null,
        publishedAt: feedPublishedAt(time, sourceDateObservation.raw),
        sourceDateObservation,
        ...feedText(bodyHtml, description, source),
        media: media.slice(0, 6),
        categories: arr(it.category)
          .map((c) => text(c))
          .filter(Boolean),
        raw: { guid: text(it.guid) || null },
      });
    }
    return { candidates: out, validator, notModified: false };
  }

  const feed = doc.feed;
  if (feed) {
    const dateEntries = arr(dateDoc.feed?.entry);
    for (const [index, e] of arr(feed.entry).entries()) {
      const link = atomLink(e.link);
      const title = collapseWhitespace(stripTags(text(e.title)));
      if (!link || !title) continue;
      const content = text(e.content);
      const summary = text(e.summary);
      const bodyHtml = content ? sanitizeBody(content, link) : null;
      const entryUrl = new URL(link, url).toString();
      const dateField = source.config.publishedAtField === "updated" ? "updated" : "published";
      const sourceDateObservation = observeSourceDate(
        source,
        entryUrl,
        text(dateEntries[index]?.[dateField]),
        `${dateField === "updated" ? "Atom updated:" : ""}feed.entry[${index}].${dateField}`,
        { observedAt },
      );
      if (dateField === "updated" && !source.config.sourceDate?.basis?.trim()) sourceDateObservation.basis = "Atom updated";
      const time = previewSourceDate(sourceDateObservation);
      out.push({
        url: entryUrl,
        ...identity(entryUrl),
        title,
        author: text(arr(e.author)[0]?.name) || null,
        publishedAt: feedPublishedAt(time, sourceDateObservation.raw),
        sourceDateObservation,
        sourceUpdatedAt: parseDate(text(e.updated)),
        ...feedText(bodyHtml, summary, source),
        media: content ? imagesFrom(content, link) : [],
        categories: arr(e.category)
          .map((c: any) => c?.["@term"] ?? text(c))
          .filter(Boolean),
        raw: { id: text(e.id) || null },
      });
    }
    return { candidates: out, validator, notModified: false };
  }
  throw new FetchError("not an RSS/Atom document");
}
