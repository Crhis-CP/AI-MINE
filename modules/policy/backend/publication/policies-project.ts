import * as cheerio from "cheerio";
import { policySemanticHtml } from "../core/semantic-html.ts";
import { Policy, PolicyCard, PolicyReadingBlock } from "@amp/contracts/http/public";
import { normalizeSourceTime, type SourceDateEvidence } from "@amp/contracts/time-assertion";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { SITE } from "@amp/industry/site";
import { fileName, type ReadAttachments } from "../core/extraction-parse.ts";
import type { PolicyMetadataObservation } from "../core/metadata.ts";
import type { z } from "zod";
export type PublicIds = {
  policy: string;
  version: string;
  originalExpression: string;
  originalRevision: string;
  translationExpression: string;
  translationRevision: string;
  authority: string;
  publisher: string;
};
export function policyTime(meaning: "published" | "site_public" | "checked", instant: string | null) {
  const iso = instant ? new Date(instant).toISOString() : null;
  return normalizeSourceTime(
    {
      meaning,
      raw: iso ?? "",
      local_date: iso?.slice(0, 10) ?? null,
      local_time: iso?.slice(11, -1) ?? null,
      utc: iso,
      timezone: iso ? "UTC" : null,
      precision: iso ? "second" : "unknown",
      basis: meaning === "published" ? "来源未提供已核实公布日期" : meaning === "checked" ? "实际元数据取得时刻" : "本站首次公开记录",
      condition_text: null,
    },
    { instantBasis: iso ? "explicit" : null, timezoneEvidence: iso ? "系统UTC时钟" : null },
  );
}
export function policyCard(value: Policy): PolicyCard {
  return PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((k) => [k, value[k as keyof Policy]])));
}
/** What the projection reads of a captured document's metadata. */
export type PolicyDocumentFacts = Pick<
  PolicyMetadataObservation,
  "originalTitle" | "titleZh" | "documentNumber" | "authority" | "jurisdiction" | "officialUrl" | "observedAt" | "discoveredAt"
> & {
  publicationDate?: Pick<SourceDateEvidence, "origin" | "interpretation" | "time"> | null;
  /** Who published the page, where that is not the issuing body: a gazette, a ministry's law portal. */
  publisher?: string | null;
  /** Where readers are sent for the original, where that is not the address it was read from. */
  link?: string;
};
/** A title within the length the public interface takes; `original_title` has it in full. */
const heading = (title: string) => (title.length > 250 ? `${title.slice(0, 249)}…` : title);
type Place = (typeof JURISDICTIONS)[number];
const place = (row: Place) => ({
  code: row.id,
  label: row.name_zh,
  kind: row.kind,
  ...("parent" in row && row.parent ? { parent: row.parent } : {}),
});
/** The province whose body made the document, by the name of that body: “萨尔塔省政府”, “… de la Provincia de Salta”. */
const provinceOf = (country: Place, authority: string) =>
  JURISDICTIONS.find(
    (row) =>
      "parent" in row &&
      row.parent === country.id &&
      (authority.startsWith(row.name_zh) || authority.toLowerCase().endsWith(`provincia de ${row.name_en.toLowerCase()}`)),
  );
export function basicPolicy(meta: PolicyDocumentFacts, ids: PublicIds, at: string, sequence: number) {
  const country = JURISDICTIONS.find((j) => j.id === meta.jurisdiction);
  if (!country || !meta.authority) return null;
  const province = provinceOf(country, meta.authority);
  const unknown = { value: "unknown", basis: null, evidence_ids: [] },
    brief = { stage: "unknown", in_force: "unknown", repeal: "unknown" };
  const sourceDate = meta.publicationDate;
  const observedDate =
    sourceDate?.origin === "source" && sourceDate.interpretation === "parsed" && sourceDate.time.local_date && !sourceDate.time.condition_text
      ? sourceDate.time
      : null;
  const published = observedDate?.meaning === "published" ? observedDate : null;
  const sortDate = published ?? (observedDate?.meaning === "formally_published" ? observedDate : null);
  return Policy.parse({
    id: ids.policy,
    title: heading(meta.titleZh ?? (meta.documentNumber ? `文书 ${meta.documentNumber}` : meta.originalTitle)),
    original_title: meta.originalTitle,
    jurisdictions: [place(country), ...(province ? [place(province)] : [])],
    authority: { id: ids.authority, name: meta.authority },
    instrument_number: meta.documentNumber,
    nature: { code: "unknown", label: "尚未确认" },
    themes: [],
    change_kind: null,
    published_time: published ?? policyTime("published", null),
    sort_time: sortDate,
    sort_kind: sortDate ? "published" : null,
    first_public_at: policyTime("site_public", at),
    first_public_basis: "live",
    source_checked_at: policyTime("checked", meta.observedAt),
    is_backfill: policyBackfill(sortDate, meta.discoveredAt),
    legal_brief: brief,
    interpretation_state: "basic_facts",
    summary: null,
    applicability_summary: null,
    thread_id: null,
    original_url: officialHref(meta.link ?? meta.officialUrl),
    attributions: [{ name: meta.publisher ?? meta.authority, url: officialHref(meta.link ?? meta.officialUrl) }],
    ai_label: "ai_generated",
    legal_state: {
      nature: unknown,
      legislative_stage: unknown,
      publication: { ...unknown, time: null },
      enforcement: { ...unknown, arrangements: [] },
      applicability: [],
      deadlines: [],
      repeal: unknown,
    },
    dates: observedDate
      ? [
          {
            ...observedDate,
            event_kind:
              observedDate.meaning === "registered"
                ? "registration"
                : ["published", "formally_published"].includes(observedDate.meaning)
                  ? "original_publication"
                  : "other",
            occurrence: "occurred",
          },
        ]
      : [],
    attachment_inventory: [],
    versions: [
      {
        id: ids.version,
        version_label: `本站取得修订 ${sequence}（法定版本标签未核实）`,
        expression_ids: [ids.originalExpression],
        current: true,
        legal_brief: brief,
      },
    ],
    expressions: [
      {
        id: ids.originalExpression,
        policy_version_id: ids.version,
        document_revision_id: ids.originalRevision,
        language: meta.titleZh ? "zh-CN" : "und",
        kind: "original",
        issuing_body: meta.authority,
        instrument_number: meta.documentNumber,
        checked_at: policyTime("checked", meta.observedAt),
        reading_state: "unavailable",
      },
    ],
    selected_policy_version_id: ids.version,
    selected_expression_id: ids.originalExpression,
    reading: null,
    main_points: [],
    guide: null,
    gaps: ["完整解读尚不可用"],
    impacts: [],
    sections: [],
    relationships: [],
    related_items: [],
    evidence: [],
    limitation: "仅展示已核原题、文号与官方入口；不作为完整政策解读。",
    ai_metadata: { provider: SITE.name, content_id: ids.policy },
  });
}
export function policyBackfill(time: Policy["published_time"] | null, discoveredAt: string | null) {
  if (!time?.local_date || !time.timezone || !discoveredAt) return false;
  try {
    const discoveredDay = new Intl.DateTimeFormat("en-CA", { timeZone: time.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
      new Date(discoveredAt),
    );
    return time.local_date < discoveredDay;
  } catch {
    return false;
  }
}
export const natureLabels = {
  law: "法律",
  regulation: "法规",
  amendment: "修正",
  draft: "草案",
  notice: "通知",
  guidance: "指引",
  treaty: "条约",
  judgment: "裁决",
  unknown: "尚未确认",
};
function grid(html: string) {
  const $ = cheerio.load(html, null, false),
    out: string[][] = [];
  $("table")
    .first()
    .find("tr")
    .each((r, tr) => {
      out[r] ??= [];
      let col = 0;
      $(tr)
        .children("th,td")
        .each((_i, cell) => {
          while (out[r]![col] !== undefined) col++;
          const cs = Number($(cell).attr("colspan") ?? 1),
            rs = Number($(cell).attr("rowspan") ?? 1);
          if (!Number.isInteger(cs) || !Number.isInteger(rs) || cs < 1 || rs < 1 || cs > 100 || rs > 100)
            throw new Error("Policy table layout exceeds public capacity");
          for (let y = 0; y < rs; y++) {
            out[r + y] ??= [];
            for (let x = 0; x < cs; x++) out[r + y]![col + x] = $(cell).text();
          }
          col += cs;
        });
    });
  const width = Math.max(0, ...out.map((r) => r.length));
  return out.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
}
export function readingBlock(id: string, content: string, format: "text" | "html", base: string, evidence_ids: string[]): z.infer<typeof PolicyReadingBlock> {
  const $ = cheerio.load(content, null, false),
    tag = $.root().children().first()[0]?.tagName;
  const links: z.infer<typeof PolicyReadingBlock>["links"] = [];
  if (format === "html")
    $("a[href]").each((_i, a) => {
      try {
        const href = new URL($(a).attr("href")!, base);
        if (["http:", "https:"].includes(href.protocol)) links.push({ label: $(a).text() || href.toString(), href: href.toString() });
      } catch {}
    });
  return PolicyReadingBlock.parse({
    block_id: id,
    kind: tag === "table" ? "table" : /^h[1-6]$/.test(tag ?? "") ? "heading" : tag === "li" ? "list_item" : tag === "blockquote" ? "quote" : "paragraph",
    text: format === "html" ? $.root().text() : content,
    table_rows: tag === "table" ? grid(content) : null,
    ...(format === "html" ? { semantic_html: policySemanticHtml(content, base) } : {}),
    evidence_ids,
    links,
  });
}

/**
 * The official address as a URL parser writes it (dot segments resolved, host lower-cased and in ASCII, default port
 * dropped), so the stored card and the news-link index compare the same spelling (Codex review #355, P2).
 */
export function officialHref(value: string) {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

/** One attachment in the list of the page. */
export const listedAttachment = (
  file: { url: string; state: "acquired" | "missing" | "failed" | "blocked_capacity" },
  reading: ReadAttachments,
  link = file.url,
): Policy["attachment_inventory"][number] => ({
  title: reading.titles.get(file.url) ?? fileName(file.url),
  url: link,
  decisive: reading.decisive.has(file.url),
  rights: "public",
  status: file.state === "acquired" ? "complete" : file.state === "blocked_capacity" ? "blocked_capacity" : "missing",
});
