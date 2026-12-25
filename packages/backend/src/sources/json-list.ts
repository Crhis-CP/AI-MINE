import { languageHeaders } from "../lib/http-fetch.ts";
// JSON sources: plain JSON APIs, JSON embedded in HTML (script tags, window variables).
import * as cheerio from "cheerio";
import { staticLiteralJson } from "./static-literal.ts";
import { credential } from "../config.ts";
import { crawlFetch as guardedFetch } from "../acquisition/crawl.ts";
import { collapseWhitespace, stripTags } from "../lib/text.ts";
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
import { observeSourceDate, previewSourceDate } from "./date-extraction.ts";
import { feedPublishedAt } from "./published-at.ts";

const primitiveSources = new WeakMap<object, Map<string, string>>();
export function parseSourceJson(text: string): unknown {
  return JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
    if (context?.source) {
      const fields = primitiveSources.get(this) ?? new Map<string, string>();
      fields.set(key, context.source);
      primitiveSources.set(this, fields);
    }
    return value;
  });
}
export function rawDateAt(item: unknown, path: string | undefined): string {
  if (!path) return "";
  const value = getPath(item, path);
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  const segments = path.split("."),
    key = segments.pop()!;
  const parent = segments.length ? getPath(item, segments.join(".")) : item;
  return parent && typeof parent === "object" ? (primitiveSources.get(parent)?.get(key) ?? "") : "";
}

export function getPath(obj: unknown, path: string): unknown {
  if (!path) return obj;
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(seg)) cur = cur[Number(seg)];
    else if (typeof cur === "object" && Object.hasOwn(cur, seg)) cur = (cur as Record<string, unknown>)[seg];
    else return undefined;
  }
  return cur;
}

function firstString(obj: unknown, paths: string[] | undefined): string | null {
  for (const p of paths ?? []) {
    const v = getPath(obj, p);
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
}

/** "{path}" → encoded value, "{raw:path}" → raw value. Returns null when a referenced value is missing. */
export function renderTemplate(template: string, item: unknown): string | null {
  let missing = false;
  const out = template.replace(/\{(raw:|compact:)?([^}]+)\}/g, (_m, mode: string | undefined, path: string) => {
    const v = getPath(item, path);
    if (v === undefined || v === null || v === "") {
      missing = true;
      return "";
    }
    const literal = typeof v === "number" ? rawDateAt(item, path) : "";
    const value = literal && /^-?\d+$/.test(literal) ? literal : String(v);
    if (mode === "compact:") {
      if (!/^\d+(?:-\d+)*$/.test(value)) {
        missing = true;
        return "";
      }
      return value.replaceAll("-", "");
    }
    return mode === "raw:" ? value : encodeURIComponent(value).replace(/%2F/g, "/");
  });
  return missing ? null : out;
}

function findKey(obj: unknown, key: string, depth = 0): unknown {
  if (depth > 12 || obj === null || typeof obj !== "object") return undefined;
  if (!Array.isArray(obj) && key in (obj as Record<string, unknown>)) {
    const v = (obj as Record<string, unknown>)[key];
    if (Array.isArray(v)) return v;
  }
  for (const v of Object.values(obj as Record<string, unknown>)) {
    const found = findKey(v, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function embeddedJson(html: string, source: SourceRow): unknown {
  const mode = source.config.mode;
  const parse = (raw: string) => parseSourceJson(source.config.literalFormat === "static" ? staticLiteralJson(raw) : raw);
  if (mode === "html_attribute") {
    const raw = cheerio.load(html)(String(source.config.attributeSelector)).first().attr(String(source.config.attributeName));
    if (!raw?.trim()) throw new FetchError("attribute list not found");
    return parse(raw);
  }
  if (mode === "html_window_var") {
    const name = String(source.config.windowVar);
    const re = new RegExp(`(?:window\\.)?${name.replace(/[$]/g, "\\$")}\\s*=\\s*`);
    const m = re.exec(html);
    if (!m) throw new FetchError(`window.${name} not found`);
    const start = m.index + m[0].length;
    // Balanced-brace scan to find the object literal's end.
    let depth = 0,
      inStr: string | null = null,
      esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") inStr = ch;
      else if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") {
        depth--;
        if (depth === 0) return parse(html.slice(start, i + 1));
      }
    }
    throw new FetchError(`window.${name} not terminated`);
  }
  // html_json_key: scan JSON script blocks (e.g. __NEXT_DATA__) for the key.
  const key = String(source.config.jsonKey);
  for (const block of html.split(/<\/script>/i).slice(0, -1)) {
    const opening = /<script[^<>]*>/i.exec(block);
    if (!opening) continue;
    const body = block.slice(opening.index + opening[0].length).trim();
    // Flight payloads carry the key escaped inside a string (\"items\").
    if (!body.includes(`"${key}"`) && !body.includes(`\\"${key}\\"`)) continue;
    const candidates = [body, body.replace(/^[^{[]*/, "").replace(/;$/, "")];
    for (const c of candidates) {
      try {
        const parsed = parseSourceJson(c);
        const found = findKey(parsed, key);
        if (found) return { [key]: found };
      } catch {
        // Next.js flight payloads: self.__next_f.push([1,"..."])
      }
    }
    const flight = /"((?:[^"\\]|\\.)*)"\]\)\s*$/.exec(body);
    if (flight) {
      try {
        const decoded = parseSourceJson(`"${flight[1]}"`) as string;
        const idx = decoded.indexOf(`"${key}"`);
        if (idx >= 0) {
          const objStart = decoded.lastIndexOf("{", idx);
          const parsed = parseSourceJson(decoded.slice(objStart, decoded.indexOf("]", idx) + 1) + "}");
          const found = findKey(parsed, key);
          if (found) return { [key]: found };
        }
      } catch {
        // keep scanning
      }
    }
  }
  throw new FetchError(`embedded key ${key} not found`);
}

export async function fetchJsonList(source: SourceRow): Promise<Candidate[]> {
  return (await fetchJsonListConditional(source, null)).candidates;
}

/** A GET listing may be revalidated with the previous response's ETag/Last-Modified; 304 means nothing changed. */
export async function fetchJsonListConditional(source: SourceRow, previous: ListingValidator | null): Promise<ConditionalListing> {
  let observedAt = new Date().toISOString();
  const c = source.config;
  const url = String(c.url ?? "");
  const headers: Record<string, string> = { accept: "application/json, text/html;q=0.9", ...languageHeaders(c.acceptLanguage), ...(c.headers ?? {}) };
  if (/^https:\/\/api\.github\.com\//.test(url)) {
    const token = credential("collectors", "GITHUB_TOKEN");
    if (token) headers.authorization = `Bearer ${token}`;
  }
  const method = c.method ?? "GET",
    configHash = sha256(stableJson(c)),
    usable = method === "GET" && previous?.configHash === configHash ? previous : null;
  const read = (validators: ListingValidator | null) =>
    guardedFetch(url, {
      retryDropped: true,
      method,
      headers: c.bodyJson ? { ...headers, "content-type": "application/json" } : { ...headers, ...conditionalListingHeaders(validators) },
      body: c.bodyJson ? JSON.stringify(c.bodyJson) : undefined,
      timeoutMs: 25_000,
    });
  let res = await read(usable);
  // A redirect may have changed destinations, whose validators are unrelated to the old ones.
  if (res.status === 304 && usable && res.url !== usable.responseUrl) res = await read(null);
  const validator = listingValidator(configHash, res, usable);
  if (listingNotModified(res, usable)) return { candidates: [], validator, notModified: true };
  if (res.status !== 200) throw new FetchError(`HTTP ${res.status}`, res.status);
  observedAt = res.fetchedAt ?? observedAt;
  return { candidates: jsonListDocument(res.text(), source, observedAt).candidates, validator, notModified: false };
}

/** The same raw parse and item mapping, with the original source items retained for structural receipts. */
export function jsonListDocument(text: string, source: SourceRow, observedAt: string) {
  const c = source.config;
  let data: unknown;
  if (c.mode === "html_json_key" || c.mode === "html_window_var" || c.mode === "html_attribute") data = embeddedJson(text, source);
  else {
    try {
      data = parseSourceJson(text);
    } catch {
      throw new FetchError("response is not JSON");
    }
  }
  let items = c.itemsPath ? getPath(data, c.itemsPath) : c.jsonKey ? getPath(data, c.jsonKey) : data;
  if (c.itemsShape === "columns") items = columnRows(items);
  if (c.itemsObjectValues && items && typeof items === "object" && !Array.isArray(items)) items = Object.values(items);
  if (!Array.isArray(items)) throw new FetchError("items path did not resolve to an array");

  const out: Candidate[] = [];
  let embeddedItems = 0;
  for (const [index, listed] of items.entries()) {
    // itemJsonPath: each listed item carries its record as a JSON string (SAIJ's documentAbstract); every other path reads
    // the parsed record. An item whose string is missing or malformed is skipped, and a page where none parse fails below.
    const item = c.itemJsonPath ? embeddedItem(listed, c.itemJsonPath) : listed;
    if (item === undefined) continue;
    embeddedItems++;
    if (c.requireBoolean && getPath(item, c.requireBoolean.path) !== c.requireBoolean.equals) continue;
    if (c.minNumeric && !(Number(getPath(item, c.minNumeric.path)) >= Number(c.minNumeric.min))) continue;
    if (c.includeValues && !c.includeValues.values.includes(getPath(item, c.includeValues.path))) continue;
    const title = firstTemplate(c.titleTemplate, item) || firstString(item, c.titlePaths);
    const url = (c.urlTemplate && renderTemplate(c.urlTemplate, item)) || (c.urlTemplateFallback && renderTemplate(c.urlTemplateFallback, item));
    if (!title || !url) continue;
    const externalId = c.externalIdPath ? getPath(item, c.externalIdPath) : null;
    const summary = firstString(item, c.summaryPaths);
    const raw = item && typeof item === "object" ? { ...(item as Record<string, unknown>) } : { value: item };
    for (const k of c.rawDropKeys ?? []) delete (raw as Record<string, unknown>)[k];
    const summaryIsBody = c.summaryIsBody === true && !!summary;
    const sourceDateObservation = observeSourceDate(
      source,
      url,
      rawDateAt(item, c.publishedAtPath),
      `json.items[${index}].${c.itemJsonPath ? `${c.itemJsonPath}(json).` : ""}${c.publishedAtPath ?? "(unconfigured)"}`,
      {
        observedAt,
        format:
          c.publishedAtUnit === "epoch_ms"
            ? "epoch_milliseconds"
            : c.publishedAtUnit === "epoch_s"
              ? "epoch_seconds"
              : c.publishedAtUnit === "yyyymmdd"
                ? "declared"
                : undefined,
        ...(c.publishedAtUnit === "yyyymmdd" ? { formatPattern: "YYYYMMDD", language: "und" } : {}),
      },
    );
    const time = previewSourceDate(sourceDateObservation);
    out.push({
      url,
      title: collapseWhitespace(stripTags(title)),
      author: firstString(item, c.authorPaths),
      publishedAt: feedPublishedAt(time, sourceDateObservation.raw),
      sourceDateObservation,
      excerpt: summary ? collapseWhitespace(stripTags(summary)).slice(0, 2000) : null,
      bodyText: summaryIsBody ? stripTags(summary!) : null,
      bodyStatus: summaryIsBody ? "ok" : "pending",
      raw: { externalId: externalId ?? null },
    });
  }
  if (c.itemJsonPath && items.length > 0 && embeddedItems === 0) throw new FetchError(`no item carried JSON at ${c.itemJsonPath}`);
  if (items.length > 0 && out.length === 0 && !c.requireBoolean && !c.minNumeric && !c.includeValues)
    throw new FetchError("no items mapped (check title/url paths)");
  return { data, items, candidates: out };
}

/** The record an item holds as a JSON string at `path`, parsed with literal tracking; undefined when absent or not an object. */
function embeddedItem(item: unknown, path: string): object | undefined {
  const text = getPath(item, path);
  if (typeof text !== "string") return undefined;
  try {
    const parsed = parseSourceJson(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A title template, or several tried in order: the first whose every value is present (e.g. with a province, then without). */
function firstTemplate(template: unknown, item: unknown): string | null {
  for (const candidate of typeof template === "string" ? [template] : Array.isArray(template) ? template : []) {
    const rendered = typeof candidate === "string" ? renderTemplate(candidate, item) : null;
    if (rendered) return rendered;
  }
  return null;
}

/** Every column must have the same length; a partial column cannot shift filing dates onto other documents. */
function columnRows(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FetchError("column list must be an object");
  const columns = Object.entries(value);
  if (!columns.length) return [];
  const count = Array.isArray(columns[0]![1]) ? columns[0]![1].length : -1;
  if (count < 0 || columns.some(([, values]) => !Array.isArray(values) || values.length !== count)) throw new FetchError("column lengths do not match");
  return Array.from({ length: count }, (_, index) => {
    const row = Object.fromEntries(columns.map(([key, values]) => [key, values[index]]));
    primitiveSources.set(
      row,
      new Map(
        columns.flatMap(([key, values]) => {
          const raw = primitiveSources.get(values)?.get(String(index));
          return raw === undefined ? [] : [[key, raw] as [string, string]];
        }),
      ),
    );
    return row;
  });
}
