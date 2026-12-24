// The config keys each kind of source implements. Anything else is refused: a key a collector does not
// know would otherwise fall back silently to the generic parse (menus and sentence fragments as
// articles, dates never found).
import type { SourceRow } from "./types.ts";
import { z } from "zod";
import { directoryContract } from "./directory-profile.ts";
import { SourceDateParseInput } from "@amp/contracts/time-assertion";
import { sha256, stableJson } from "../lib/ids.ts";
import { LEXICONS } from "@amp/industry/source-pipeline";

export { sourceCheckpointIdentity } from "./directory-profile.ts";

const languageNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
/** Declared BCP47 only; absent, unidentified or unsupported tags never become a language guess. */
export function normalizeSourceLanguage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const locale = new Intl.Locale(value.trim()),
      language = locale.language;
    if (!language || ["und", "mul", "mis", "zxx"].includes(language) || !languageNames.of(language)) return null;
    return locale.baseName;
  } catch {
    return null;
  }
}

export const SourceCrawlProfile = z.strictObject({ sensitive: z.boolean().optional(), minimumIntervalSeconds: z.number().min(2).max(86400).optional() });

/** Forms whose answers this source reads as pages (form-address.ts). `file` says which field of a JSON answer holds a file as base64. */
export const SourceForms = z
  .array(
    z.strictObject({
      url: z.string().regex(/^https?:\/\/[^\s/?#]+\/[^\s?#]*$/),
      file: z.strictObject({ field: z.string().trim().min(1).max(100), mediaType: z.string().trim().min(1).max(100) }).optional(),
    }),
  )
  .min(1)
  .max(5);

const groups = (pattern: string) => Object.keys(new RegExp(`${pattern}|`, "u").exec("")!.groups ?? {});
/**
 * A first page that only names the list to read, such as a gazette's current issue: named groups of `pattern` fill the
 * {names} of `url`. A group called `published` is the date of publication of everything on that list.
 */
export const ListAddress = z.strictObject({ pattern: z.string().min(1).max(500), url: z.string().min(1).max(500) }).refine(({ pattern, url }) => {
  try {
    const named = groups(pattern),
      asked = [...url.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
    return asked.length > 0 && asked.every((name) => named.includes(name)) && /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
});

const preservationRules = z
  .array(
    z
      .strictObject({
        selector: z.string().trim().min(1).max(500),
        as: z.enum(["pre", "table"]),
        code: z.string().trim().min(1).max(500).optional(),
        caption: z.string().trim().min(1).max(500).optional(),
      })
      .refine((rule) => rule.as === "pre" || (!rule.code && !rule.caption)),
  )
  .max(30);
/** Elements holding a page's text version that only a script would show (detail.reveal, TASK-0598). */
const revealSelectors = z.array(z.string().trim().min(1).max(500)).min(1).max(10);
const acceptLanguage = z
  .string()
  .min(1)
  .max(256)
  .refine((value) =>
    value.split(",").every((part) => /^(?:\*|[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*)(?:\s*;\s*q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/.test(part.trim())),
  );

// Rules applied in collect.ts to every kind read through collectSource.
const COLLECTED = [
  "identityQueryParams",
  "policyProfile",
  "directoryProfile",
  "crawlProfile",
  "sourceDate",
  "_amp",
  "language",
  "acceptLanguage",
  "allowUrlPrefixes",
  "denyUrlPrefixes",
  "ingestNoiseFilter",
  "itemUrlPrefixRewrite",
  "sortByPublishedAt",
  "detail",
  "fetchPublicContent",
];

const KEYS: Record<SourceRow["kind"], string[]> = {
  rss: [...COLLECTED, "feedUrl", "publishedAtField", "summaryIsBody", "preserveUrlFragment", "allowCategories", "denyCategories"],
  web_list: [
    ...COLLECTED,
    "url",
    "baseUrl",
    "htmlJsonPath",
    "parseMode",
    "cacheToleranceSeconds",
    "linksStartLine",
    "preserveUrlFragment",
    "itemSelector",
    "linkSelector",
    "titleSelector",
    "publishedAtSelector",
    "publishedAtSelectors",
    "publishedAtPartSeparator",
    "publishedAtRegex",
    "publishedAtUtcOffset",
    "pageForm",
    "forms",
    "listAddress",
    "alsoUrls",
    "linkTemplate",
  ],
  json_list: [
    ...COLLECTED,
    "url",
    "mode",
    "method",
    "headers",
    "bodyJson",
    "jsonKey",
    "windowVar",
    "attributeSelector",
    "attributeName",
    "itemsPath",
    "itemsObjectValues",
    "itemsShape",
    "itemJsonPath",
    "literalFormat",
    "titleTemplate",
    "includeValues",
    "titlePaths",
    "summaryPaths",
    "summaryIsBody",
    "authorPaths",
    "publishedAtPath",
    "publishedAtUnit",
    "externalIdPath",
    "urlTemplate",
    "urlTemplateFallback",
    "rawDropKeys",
    "requireBoolean",
    "minNumeric",
  ],
  mp_account: ["wxid", "ghid", "nickname", "sourceDate"],
  external: ["sourceDate"],
};

// Keys that only a list read as HTML can use.
const HTML_LISTS = {
  forms: SourceForms,
  listAddress: ListAddress,
  alsoUrls: z
    .array(z.string().regex(/^https?:\/\/[^\s/]+\/\S*$/))
    .min(1)
    .max(10),
  linkTemplate: z
    .string()
    .max(500)
    .regex(/\{[\w-]+\}/),
};

// Objects with fixed keys (headers and bodyJson are request data, free-form).
const NESTED: Record<string, string[]> = {
  crawlProfile: ["sensitive", "minimumIntervalSeconds"],
  _amp: ["initialBackfillLimit", "initialBackfillMonths"],
  ingestNoiseFilter: ["dropMarkers", "dropMarkersTitleOnly", "keepIfMatches", "requireAnyLexicon"],
  itemUrlPrefixRewrite: ["from", "to"],
  pageForm: ["selector", "pageField", "firstPage", "maxPages"],
  requireBoolean: ["path", "equals"],
  includeValues: ["path", "values"],
  minNumeric: ["path", "min"],
  detail: [
    "sourceDate",
    "maxFetches",
    "publishedAtSelector",
    "publishedAtRegex",
    "publishedAtUtcOffset",
    "publishedAtAuthoritative",
    "upgradeDatePrecision",
    "titleSelector",
    "titleRegex",
    "titleAuthoritative",
    "summarySelector",
    "preserve",
    "reveal",
  ],
};

const VALUES: Record<string, string[]> = {
  publishedAtField: ["pubDate", "published", "dc:date", "updated"],
  parseMode: ["html", "markdown"],
  literalFormat: ["json", "static"],
  itemsShape: ["rows", "columns"],
};

const DATE_PROFILE = z.strictObject({
  format: SourceDateParseInput.shape.format.default("unknown"),
  formatPattern: SourceDateParseInput.shape.formatPattern.default(null),
  language: SourceDateParseInput.shape.language.default(null),
  timezone: SourceDateParseInput.shape.timezone.default(null),
  timezoneEvidence: SourceDateParseInput.shape.timezoneEvidence.default(null),
  meaning: SourceDateParseInput.shape.meaning.default("published"),
  publicationBasis: SourceDateParseInput.shape.publicationBasis.default("source_published"),
  basis: SourceDateParseInput.shape.basis.nullable().default(null),
});
/** A profile is only a parsing declaration; timezoneEvidence does not come from a country default. */
export function sourceDateProfile(config: Record<string, unknown>, detail = false) {
  const base = DATE_PROFILE.parse(config.sourceDate ?? {});
  const page = config.detail as Record<string, unknown> | undefined;
  return detail && page?.sourceDate ? DATE_PROFILE.parse({ ...base, ...z.record(z.string(), z.unknown()).parse(page.sourceDate) }) : base;
}

/**
 * Excludes names, health/cursors, polling, limits, forms and other edits that cannot change date attribution: a changed
 * hash leaves every document that is no longer on the list without its date.
 */
export function sourceDateConfigHash(kind: SourceRow["kind"], config: Record<string, unknown>): string {
  const keys =
    kind === "rss"
      ? ["feedUrl", "publishedAtField", "preserveUrlFragment", "itemUrlPrefixRewrite"]
      : kind === "web_list"
        ? [
            "url",
            "baseUrl",
            "htmlJsonPath",
            "parseMode",
            "itemSelector",
            "linkSelector",
            "publishedAtSelector",
            "publishedAtSelectors",
            "publishedAtPartSeparator",
            "publishedAtRegex",
            "preserveUrlFragment",
            "itemUrlPrefixRewrite",
            "listAddress",
            "alsoUrls",
            "linkTemplate",
          ]
        : kind === "json_list"
          ? [
              "url",
              "method",
              "headers",
              "bodyJson",
              "mode",
              "jsonKey",
              "windowVar",
              "attributeSelector",
              "attributeName",
              "itemsPath",
              "itemsObjectValues",
              "itemsShape",
              "itemJsonPath",
              "literalFormat",
              "titleTemplate",
              "includeValues",
              "urlTemplate",
              "urlTemplateFallback",
              "publishedAtPath",
              "publishedAtUnit",
              "itemUrlPrefixRewrite",
            ]
          : kind === "mp_account"
            ? ["ghid", "wxid"]
            : [];
  const page = (config.detail ?? {}) as Record<string, unknown>;
  return sha256(
    stableJson({
      recipe: "source-date/1",
      kind,
      profile: sourceDateProfile(config),
      detailProfile: sourceDateProfile(config, true),
      selectors: Object.fromEntries([...keys, "acceptLanguage"].filter((key) => config[key] !== undefined).map((key) => [key, config[key]])),
      detail: Object.fromEntries(
        ["publishedAtSelector", "publishedAtRegex", "publishedAtAuthoritative", "upgradeDatePrecision"]
          .filter((key) => page[key] !== undefined)
          .map((key) => [key, page[key]]),
      ),
    }),
  );
}

/** The config entries a source of this kind would ignore or cannot run, e.g. ["parseMode=site_cards", "detail.titleFoo"]. */
export function unsupportedConfig(kind: SourceRow["kind"], config: Record<string, unknown>): string[] {
  const allowed = new Set(KEYS[kind] ?? []);
  const out: string[] = [];
  if (config.acceptLanguage !== undefined && !acceptLanguage.safeParse(config.acceptLanguage).success) out.push("acceptLanguage");
  const detail = config.detail as Record<string, unknown> | undefined;
  if (detail?.preserve !== undefined && !preservationRules.safeParse(detail.preserve).success) out.push("detail.preserve");
  if (detail?.reveal !== undefined && !revealSelectors.safeParse(detail.reveal).success) out.push("detail.reveal");
  if (config.directoryProfile !== undefined && !directoryContract({ kind, config })) out.push("directoryProfile");
  if (config?.crawlProfile !== undefined && !SourceCrawlProfile.safeParse(config.crawlProfile).success) out.push("crawlProfile");
  const lexicon = (config.ingestNoiseFilter as Record<string, unknown> | undefined)?.requireAnyLexicon;
  if (lexicon !== undefined && !(typeof lexicon === "string" && lexicon in LEXICONS)) out.push(`ingestNoiseFilter.requireAnyLexicon=${String(lexicon)}`);
  for (const [key, value] of Object.entries(config ?? {})) {
    if (!allowed.has(key)) out.push(key);
    else if (VALUES[key] && !VALUES[key]!.includes(String(value))) out.push(`${key}=${String(value)}`);
    else if (NESTED[key] && value && typeof value === "object") {
      for (const sub of Object.keys(value)) if (!NESTED[key]!.includes(sub)) out.push(`${key}.${sub}`);
    }
  }
  if (
    config.identityQueryParams !== undefined &&
    !z
      .array(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/))
      .min(1)
      .max(20)
      .safeParse(config.identityQueryParams).success
  )
    out.push("identityQueryParams");
  if (
    config.includeValues !== undefined &&
    !z.strictObject({ path: z.string().min(1), values: z.array(z.string()).min(1).max(100) }).safeParse(config.includeValues).success
  )
    out.push("includeValues");
  if (config.literalFormat === "static" && !["html_attribute", "html_window_var"].includes(String(config.mode)))
    out.push("literalFormat without embedded data mode");
  if (config.itemsShape === "columns" && config.itemsObjectValues) out.push("itemsShape+itemsObjectValues");
  if (
    config.titleTemplate !== undefined &&
    !z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1).max(10)]).safeParse(config.titleTemplate).success
  )
    out.push("titleTemplate");
  if (config.itemJsonPath !== undefined && (typeof config.itemJsonPath !== "string" || !config.itemJsonPath.trim())) out.push("itemJsonPath");
  // htmlJsonPath reads list HTML out of a direct JSON response: through Jina or as Markdown it would be
  // ignored or misread, so those combinations are refused like an unknown key. The endpoint is not the page
  // the links belong to, so that page is named explicitly (baseUrl) instead of resolving against the endpoint.
  if (kind === "web_list" && config?.htmlJsonPath !== undefined) {
    if (typeof config.htmlJsonPath !== "string" || !config.htmlJsonPath.trim()) out.push("htmlJsonPath");
    else if (String(config.url ?? "").startsWith("https://r.jina.ai/")) out.push("htmlJsonPath+jina");
    else if (config.parseMode === "markdown") out.push("htmlJsonPath+parseMode=markdown");
    else if (typeof config.baseUrl !== "string" || !config.baseUrl.trim()) out.push("htmlJsonPath without baseUrl");
  }
  if (kind === "web_list") {
    const markdown = config.parseMode === "markdown" || String(config.url ?? "").startsWith("https://r.jina.ai/");
    for (const [key, schema] of Object.entries(HTML_LISTS))
      if (config[key] !== undefined && (markdown || !schema.safeParse(config[key]).success)) out.push(markdown ? `${key}+markdown` : key);
  }
  return out;
}

export class UnsupportedConfig extends Error {
  readonly statusCode = 400;
}

/** Refuses a config with entries its kind does not implement (admin create, edit and preview). */
export function assertSupportedConfig(kind: SourceRow["kind"], config: Record<string, unknown>): void {
  const bad = unsupportedConfig(kind, config);
  if (bad.length) throw new UnsupportedConfig(`不支持的配置项：${bad.join("、")}`);
  sourceDateProfile(config);
  sourceDateProfile(config, true);
}
