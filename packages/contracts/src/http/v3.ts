import { ReportReading } from "./report-reading.ts";
import { z } from "zod";
import { TimeAssertion } from "../time-assertion.ts";
import { postMediaSourceSet, postMediaUrl } from "./media.ts";
import { CATEGORY_FILTER_KEYS } from "../taxonomy.ts";
import { AgentBriefQuery } from "./agent.ts";
import { V3Problem } from "./common.ts";
export { V3Problem } from "./common.ts";
import {
  Policy,
  PolicyCard,
  PolicyCursorQuery,
  PolicyCursorResponse,
  PolicyDetailQuery,
  PolicyHistoryQuery,
  PolicyHistoryPage,
  PolicyJurisdictionList,
  PolicyReport,
  PolicyReportCard,
  PolicyReportDetailQuery,
  PolicyScopeList,
  PolicyThread,
} from "./policy.ts";
import {
  LawChangesQuery,
  LawDatesQuery,
  LawDocumentsQuery,
  LawProgressQuery,
  LawRuleSetQuery,
  LawRuleSetsQuery,
  lawSchemas,
  V3LawBrief,
  V3LawChanges,
  V3LawDates,
  V3LawDocuments,
  V3LawProgress,
  V3LawRuleSet,
  V3LawRuleSets,
} from "./laws.ts";
const text = z.string(),
  id = text
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/),
  instant = z.iso.datetime({ offset: true });
const link = z.url({ protocol: /^https?$/ });
const envelope = { content_version: text, generated_at: instant };
const Labeled = z.strictObject({ code: text, label: text });
const Attribution = z.strictObject({ name: text, url: link });
const Metadata = z.strictObject({ provider: text, content_id: text });
const Jurisdiction = z.strictObject({ code: text, label: text, kind: z.enum(["country", "subdivision", "organization"]), parent: text.optional() });
/** A place the item names and what it is to the news; `jurisdictions` keeps only the first three roles. */
const PlaceRole = z.enum(["event_location", "rule_scope", "affected_location", "headquarters", "issuer_location", "background"]);
export const V3ItemCard = z.strictObject({
  id,
  revision: z.int().nonnegative(),
  content_kind: z.literal("news"),
  title: text,
  original_title: text,
  guide: text,
  reason: text.nullable(),
  category: Labeled.nullable(),
  jurisdictions: z.array(Jurisdiction),
  /** null: not known; empty: the whole text was read and names no place. */
  places: z.array(Jurisdiction.extend({ roles: z.array(PlaceRole).min(1) })).nullable(),
  minerals: z.array(Labeled),
  publisher: z.strictObject({ id: text, name: text }),
  source_id: text,
  original_url: link,
  insecure_transport: z.boolean(),
  attributions: z.array(Attribution).min(1),
  published_time: TimeAssertion,
  updated_time: TimeAssertion.nullable(),
  first_public_at: TimeAssertion,
  first_public_basis: z.enum(["live", "unknown"]),
  reading_status: z.enum(["full_translation", "source_original", "summary_only", "translating", "guide_only"]),
  event_ids: z.array(text),
  story_id: text.nullable(),
  thread_id: text.nullable(),
  featured: z.boolean(),
  /** One decimal, as on the website (DEC-78 supplement on scoring). */
  score: z.number().min(0).max(100).nullable(),
  independent_source_count: z.int().nonnegative(),
  ai_label: z.enum(["ai_generated", "ai_assisted_human_edited"]),
  license_note: text.nullable(),
});
export const V3ReadingBlock = z.strictObject({
  block_id: text,
  kind: z.enum(["heading", "paragraph", "list_item", "table", "quote", "footnote"]),
  text,
  table_rows: z.array(z.array(text)),
  evidence_ids: z.array(text),
  links: z.array(z.strictObject({ label: text, href: link })),
});
export const V3Reading = z.strictObject({
  mode: z.enum(["original", "official_translation", "ai_translation"]).nullable(),
  state: z.enum(["not_needed", "pending", "in_progress", "complete", "guide_only", "failed_terminal"]),
  guide_only_reason: z.enum(["summary_only_permission", "body_unobtainable", "over_limit", "in_attachment"]).nullable(),
  completeness: z.enum(["complete", "partial", "excerpt", "unavailable"]),
  completed_blocks: z.int().nonnegative(),
  total_blocks: z.int().nonnegative(),
  blocks: z.array(V3ReadingBlock),
  next_cursor: text.nullable(),
  attribution: text,
  limitation: text.nullable(),
  language: text,
  document_revision_id: text,
  expression_id: text,
  redistribution: z.enum(["allowed", "restricted"]),
});
export const V3ReadingPage = z.strictObject({
  ...envelope,
  subject_id: id,
  document_revision_id: text,
  expression_id: text,
  language: text,
  mode: z.enum(["original", "official_translation", "ai_translation"]).nullable(),
  resource_completeness: z.enum(["complete", "partial", "excerpt", "unavailable"]),
  total_blocks: z.int().nonnegative(),
  blocks: z.array(V3ReadingBlock),
  next_cursor: text.nullable(),
  redistribution: z.enum(["allowed", "restricted"]),
  limitation: text.nullable(),
});
const V3StoryRef = z.strictObject({ id: text, title: text });
const V3Media = z.strictObject({
  kind: z.enum(["image", "video"]),
  url: postMediaUrl,
  full_url: postMediaUrl.nullable(),
  width: z.number().nonnegative().nullable(),
  height: z.number().nonnegative().nullable(),
  alt: text.nullable(),
  poster: postMediaUrl.nullable(),
  srcset: postMediaSourceSet.nullable(),
});
/**
 * A social post's author, media and the quoted post's author and link. Its own text and the quoted text are in the
 * reading blocks, which carry the redistribution permission; they are never repeated here. Parsing never grants media rights.
 */
const V3SocialPost = z.strictObject({
  author_name: text,
  handle: text,
  avatar_url: postMediaUrl.nullable(),
  avatar_srcset: postMediaSourceSet.nullable(),
  media: z.array(V3Media),
  quoted: z.strictObject({ author_name: text, handle: text, url: link }).nullable(),
});
const V3CoverageItem = z.strictObject({
  id,
  title: text,
  guide: text.nullable(),
  publisher: z.strictObject({ id: text, name: text, first_party: z.boolean() }),
  published_time: TimeAssertion.nullable(),
  discovered_at: instant,
});
/**
 * What the reading page shows beside the reading (TASK-0797, additive): the item detail only, never the list card.
 * A value the site cannot know is null or empty, never invented.
 */
const V3ItemReaderFields = {
  author: text.nullable(),
  /** The report's topic tags as the site files them (TASK-0900); `minerals` stays the mineral subset. */
  tags: z.array(text),
  /** The source's licence and legal page, beside `attributions` (its publishers) and `notice` (TASK-0900). */
  license: z.strictObject({ name: text, url: link.nullable() }).nullable(),
  legal_url: link.nullable(),
  /**
   * What the reading page can show, without any text (TASK-0900): the reading state and mode, which body languages
   * the site holds, whether the Chinese one is a translation or the Chinese original and whether it is complete, and
   * whether a quoted post has a translation. The text itself is read by the site page only (site full-text permission).
   */
  reading_page: z.strictObject({
    state: z.enum(["available", "pending", "restricted", "unavailable"]).nullable(),
    mode: z.enum(["full", "summary_only"]),
    body: z.strictObject({ zh: z.boolean(), original: z.boolean(), zh_kind: z.enum(["translation", "original"]).nullable(), complete: z.boolean() }).nullable(),
    quote_translated: z.boolean(),
  }),
  /** English title and guide for the English interface (TASK-0595); null until written. */
  english: z.strictObject({ title: text.min(1), summary: text.min(1) }).nullable(),
  /**
   * Passages from the original that the reading page shows where `guide` is empty (TASK-0911): the source's own
   * excerpt, only where the source allows the site to show its text, as the old page's summary fallback. Never a
   * machine guide, so a client labels it as the source's words; null when there is a guide or nothing may be shown.
   */
  source_excerpt: text.nullable(),
  /** false: search engines are asked not to index the page. */
  indexable: z.boolean(),
  discovered_at: instant,
  manual_revision_label: text.nullable(),
  social_post: V3SocialPost.nullable(),
  story: V3StoryRef.nullable(),
  related_stories: z.array(V3StoryRef),
  /** The event's representative report and its newest development, when the event has at least two reports. */
  coverage: z.strictObject({ representative: V3CoverageItem, latest: V3CoverageItem, report_count: z.int().nonnegative() }).nullable(),
  /** The fact this report belongs to: other public sources of it and the developments of its event. */
  fact_group: z
    .strictObject({
      id: text,
      story: V3StoryRef.nullable(),
      additional_source_count: z.int().nonnegative(),
      report_count: z.int().nonnegative(),
      development_count: z.int().nonnegative(),
      latest_development: z.strictObject({ id: text, title: text, at: instant }).nullable(),
    })
    .nullable(),
  /** The reading group (reports of one fact folded together), when the report has one. */
  report_group: z
    .strictObject({
      id: z.uuid(),
      member_ids: z.array(text.min(1)).min(1),
      report_count: z.int().positive(),
      additional_source_count: z.int().nonnegative(),
    })
    .nullable(),
};
export const V3ItemDetail = V3ItemCard.extend({
  ...envelope,
  times: z.array(TimeAssertion),
  reading_zh: V3Reading,
  reading_original: V3Reading.nullable(),
  company_notes: z.array(z.strictObject({ name_zh: text.nullable(), original_name: text, description: text.nullable(), sources: z.array(Attribution) })),
  related_policies: z.array(z.strictObject({ id, title: text, jurisdiction: text.nullable(), document_number: text.nullable() })),
  notice: text.nullable(),
  ai_metadata: Metadata,
  ...V3ItemReaderFields,
});
/** One report in a list beside the reading page (TASK-0798): the same public fields a list card shows, no body. */
const V3ListReport = z.strictObject({
  id,
  title: text,
  guide: text.nullable(),
  publisher: z.strictObject({ id: text, name: text, first_party: z.boolean() }),
  source_kind: z.enum(["rss", "web_list", "json_list", "mp_account", "external"]),
  published_time: TimeAssertion.nullable(),
  timeline_at: instant,
  original_url: link,
  featured: z.boolean(),
});
/** Other public sources of one fact, or of one reading group, newest first; a cursor binds the list's revision. */
export const V3GroupReports = z.strictObject({
  ...envelope,
  group_id: text,
  revision: text,
  reports: z.array(V3ListReport),
  next_cursor: text.nullable(),
});
/** The event's other developments, newest first, each by its representative report. */
export const V3StoryFollowups = z.strictObject({
  ...envelope,
  story_id: text,
  items: z.array(
    z.strictObject({
      fact_id: text,
      item: z.strictObject({ id, title: text, guide: text.nullable(), publisher_name: text, timeline_at: instant, published_time: TimeAssertion.nullable() }),
    }),
  ),
  more: z.boolean(),
});
export const V3GroupReportsQuery = z.strictObject({ cursor: text.min(1).optional(), limit: z.coerce.number().int().min(1).max(40).default(20) });
export const V3EventCard = z.strictObject({
  id,
  revision: z.int().nonnegative(),
  title: text,
  summary: text.nullable(),
  stage: text,
  occurred_time: TimeAssertion,
  representative_id: text.nullable(),
  latest_progress_id: text.nullable(),
  member_count: z.int().nonnegative(),
  independent_source_count: z.int().nonnegative(),
  report_count: z.int().nonnegative(),
  story_id: text.nullable(),
  status: z.enum(["active", "merged"]),
  merged_into: text.nullable(),
});
export const V3Event = V3EventCard.extend({
  ...envelope,
  items: z.array(V3ItemCard),
  relations: z.array(z.strictObject({ event_id: text, relation: z.enum(["updates", "related"]), evidence_ids: z.array(text) })),
});
/** One quantity of an event whose earlier and current values the reports both state. */
const V3KeyChange = z.strictObject({ item: text, before: text, after: text });
/**
 * What an event's reports say comes next, in their own words (TASK-1043). `day` is the calendar day those words name:
 * null when they name none ("2027年第一季度"), `end` for a span, `by` when the words set a deadline.
 */
const V3Milestone = z.strictObject({
  what: text,
  when: text,
  day: z.strictObject({ start: z.iso.date(), end: z.iso.date().nullable(), by: z.boolean() }).nullable(),
});
/**
 * One development of an event: its fact, when it happened where the reports say so, and when it was first reported.
 * `day` is the Beijing day it is told under: the day it happened, or was first reported where no plausible day is stated.
 */
const V3StoryStep = z.strictObject({
  fact_id: text,
  title: text,
  day: z.iso.date(),
  occurred_at: instant.nullable(),
  first_report_at: instant,
  /** When this site first had a public report of it, however long after that; null where it had one before it kept the time. */
  first_public_at: instant.nullable(),
  report_count: z.int().positive(),
});
const V3StoryState = {
  /** By the newest report: within 24 hours, within 72 hours, or older. */
  status: z.enum(["active", "watching", "settled"]),
  /** Where the event stands, in one line: its newest step (`developments[0]`), or for an event of a single step a sentence of its AI digest. */
  latest: text.nullable(),
  report_count: z.int().nonnegative(),
  source_count: z.int().nonnegative(),
  /** Reports published by an authority or a party of the event itself. */
  official_count: z.int().nonnegative(),
  first_report_at: instant,
  latest_at: instant,
  key_changes: z.array(V3KeyChange),
  next: z.array(V3Milestone),
};
export const V3StoryReport = z.strictObject({
  id,
  title: text,
  summary: text.nullable(),
  publisher: z.strictObject({ id: text, name: text, first_party: z.boolean() }),
  /** Its place on the line: the publication time, or the discovery time where the source gave none. */
  at: instant,
  published_time: TimeAssertion.nullable(),
  featured: z.boolean(),
  /** The development (`developments[].fact_id`) that carries it. */
  fact_id: text,
  original_url: link,
});
export const V3Story = z.strictObject({
  ...envelope,
  id,
  title: text,
  summary: text.nullable(),
  events: z.array(V3EventCard),
  timeline: z.array(
    z.strictObject({
      event_id: text,
      item_id: text,
      title: text,
      relation: z.enum(["same_event", "substantive_update", "correction", "related"]),
      time: TimeAssertion,
    }),
  ),
  sources: z.array(Attribution),
  // What the event page shows (TASK-1043).
  ...V3StoryState,
  /** `report_id` is the listed report (`reports[].id`, `earlier_official_reports[].id`) that states the new value, the first to do so; null when none does. */
  key_changes: z.array(V3KeyChange.extend({ report_id: id.nullable() })),
  /** Whose words `summary` is: the AI digest of the reports, or a stated summary of the fact. Null when there is neither. */
  summary_kind: z.enum(["digest", "stated"]).nullable(),
  summary_updated_at: instant.nullable(),
  /** The first development's own report, quoted where the event has no summary yet. */
  excerpt: z.strictObject({ text, publisher_name: text }).nullable(),
  /** Newest `day` first; those of one day by their first report, newest first. */
  developments: z.array(V3StoryStep.extend({ representative_id: id })),
  /** Newest first, copies of one report once; at most 100. */
  reports: z.array(V3StoryReport),
  /** The official ones that came out before those, newest first: empty unless the event has more reports than `reports` carries. */
  earlier_official_reports: z.array(V3StoryReport),
  /** Earlier public reports of the same matter, confirmed as its background. */
  background: z.array(
    z.strictObject({
      relation: z.enum(["same_occurrence", "same_story"]),
      id,
      title: text,
      summary: text.nullable(),
      publisher_name: text,
      published_time: TimeAssertion.nullable(),
      original_url: link,
    }),
  ),
  related: z.array(z.strictObject({ id: text, title: text, relation: z.enum(["storyline", "related"]), latest_at: instant.nullable() })),
  /** How widely it is being reported now, in counts; the heat value itself is the site's web form only (AC-OUT-22). */
  activity: z.strictObject({
    outlets_48h: z.int().nonnegative(),
    new_outlets_6h: z.int().nonnegative(),
    reports_24h: z.int().nonnegative(),
    /** false: some sources were behind schedule, so the counts may be low. */
    observation_complete: z.boolean(),
    hot_rank: z.int().positive().nullable(),
  }),
});
/** An event in a list: what changed, where it stands and what comes next, without its reports (TASK-1043). */
export const V3StoryCard = z.strictObject({
  id,
  title: text,
  ...V3StoryState,
  development_count: z.int().positive(),
  /** The newest twelve, newest first. */
  developments: z.array(V3StoryStep).max(12),
  /** The first development, when it is not among them. */
  first_development: V3StoryStep.nullable(),
});
export const V3StoriesQuery = z.strictObject({
  ids: text
    .min(1)
    .max(4859)
    .refine((value) => value.split(",").length <= 60 && value.split(",").every((part) => /^[A-Za-z0-9_-]{1,80}$/.test(part))),
});
export const V3Stories = z.strictObject({
  ...envelope,
  /** The events asked for that are public now, in the order asked; an event merged into another answers as the surviving one. */
  items: z.array(V3StoryCard),
  moved: z.array(z.strictObject({ from: text, to: text })),
  unavailable_ids: z.array(text),
});
/** Dated next steps of events with a featured report, soonest first (TASK-1043): a day the reports name, today or later. */
export const V3MilestonesQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(180).default(75),
  limit: z.coerce.number().int().min(1).max(100).default(60),
});
export const V3Milestones = z.strictObject({
  ...envelope,
  /** The Beijing day the list was made. */
  today: z.iso.date(),
  items: z.array(V3Milestone.extend({ day: V3Milestone.shape.day.unwrap(), event: V3StoryRef })),
});
export const V3ReportCard = z.strictObject({
  id: text,
  type: z.enum(["daily", "weekly", "monthly"]),
  period_key: text,
  title: text,
  summary: text.nullable(),
  period_start: instant,
  period_end: instant,
  timezone: z.literal("Asia/Shanghai"),
  issued_at: instant,
  edition: z.int().positive(),
  item_count: z.int().nonnegative(),
  status: z.enum(["compiled", "synthesizing", "ready", "synthesis_failed"]),
  coverage_note: text,
  ai_label: z.enum(["ai_generated", "ai_assisted_human_edited"]),
});
export const V3Report = V3ReportCard.extend({
  ...envelope,
  reading: ReportReading.optional(),
  sections: z.array(z.strictObject({ title: text, paragraphs: z.array(z.strictObject({ text, item_ids: z.array(text) })) })),
  items: z.array(V3ItemCard),
  limitation: text.nullable(),
  attributions: z.array(Attribution),
  ai_metadata: Metadata,
  corrections: z.array(z.strictObject({ revision: z.int().positive(), reason: text, at: instant })).optional(),
});
export const V3Topic = z.strictObject({
  id: text,
  kind: z.enum(["country", "mineral", "company", "project", "policy"]),
  slug: text,
  title: text,
  summary: text,
  count: z.int().nonnegative(),
});
export const V3ProductUpdate = z.strictObject({
  id: text,
  type: z.strictObject({ code: z.enum(["announcement", "update", "improvement", "retirement"]), label: text }),
  title: text,
  paragraphs: z.array(text),
  published_time: TimeAssertion,
});
export const V3Items = z.strictObject({
  ...envelope,
  items: z.array(V3ItemCard),
  next_cursor: text.nullable(),
  facets: z.strictObject({ sources: z.array(z.strictObject({ id: text, name: text, count: z.number() })), minerals: z.array(text) }).optional(),
});
export const V3Events = z.strictObject({ ...envelope, items: z.array(V3EventCard), next_cursor: text.nullable() });
export const V3Hot = z.strictObject({
  ...envelope,
  computed_at: instant.nullable(),
  rule_version: text.nullable(),
  entries: z.array(
    z.strictObject({
      rank: z.int().positive(),
      event: V3EventCard,
      representative: V3ItemCard,
      independent_source_count: z.int().nonnegative(),
      report_count: z.int().nonnegative(),
    }),
  ),
});
export const V3Saved = z.strictObject({
  ...envelope,
  items: z.array(V3ItemCard),
  events: z.array(V3EventCard),
  policies: z.array(PolicyCard),
  unavailable_ids: z.array(text),
});
export const V3Version = z.strictObject({ content_version: text.nullable(), generated_at: instant, state: z.enum(["available", "empty"]) });
export const V3Snapshot = z.strictObject({
  ...envelope,
  as_of: instant,
  cursor: text,
  count: z.int().nonnegative(),
  has_more: z.boolean(),
  next_page: text.nullable(),
  items: z.array(V3ItemCard),
});
export const V3Changes = z.strictObject({
  ...envelope,
  cursor: text,
  count: z.int().nonnegative(),
  has_more: z.boolean(),
  changes: z.array(
    z.discriminatedUnion("op", [
      z.strictObject({ op: z.literal("upsert"), changed_at: instant, item: V3ItemCard }),
      z.strictObject({ op: z.literal("remove"), changed_at: instant, id: text }),
    ]),
  ),
});
const cursor = { cursor: text.min(1).optional(), limit: z.coerce.number().int().min(1).max(100).default(20) };
export const V3CursorQuery = z.strictObject(cursor);
const filters = {
  view: z.enum(["all", "featured"]).default("all"),
  q: text.trim().min(1).max(200).optional(),
  category: z.enum(CATEGORY_FILTER_KEYS).optional(),
  jurisdiction: text.optional(),
  mineral: text.optional(),
  source: text.optional(),
  topic: text.optional(),
  on: z.iso.date().describe("时间线的北京自然日；来源日期未知的合格内容也按时间线日期筛选。").optional(),
  from: z.iso.date().describe("时间线的北京自然日起日（包含）。").optional(),
  to: z.iso.date().describe("时间线的北京自然日止日（包含）。").optional(),
  facets: z.enum(["true", "false"]).optional(),
};
const dates = (q: { on?: string; from?: string; to?: string }) => !(q.on && (q.from || q.to)) && (!q.from || !q.to || q.from <= q.to);
export const V3ItemsQuery = z.strictObject({ ...cursor, ...filters }).refine(dates, "日期条件冲突");
export const V3EventsQuery = z.strictObject({ ...cursor, ...filters, status: z.enum(["active", "merged"]).optional() }).refine(dates, "日期条件冲突");
export const V3ReadingQuery = z.strictObject({
  expression_id: text.optional(),
  cursor: text.min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const V3ReportQuery = V3CursorQuery.extend({ type: z.enum(["daily", "weekly", "monthly"]).default("daily") });
export const V3TopicQuery = V3CursorQuery.extend({ kind: z.enum(["country", "mineral", "company", "project", "policy"]).optional() });
export const V3PolicyReportQuery = V3CursorQuery.extend({
  type: z.enum(["policy_weekly", "policy_monthly"]),
  jurisdiction: text.optional(),
  theme: text.optional(),
});
// ── TASK-0905: the reader's list pages (首页, 全部动态) as /api/v3 reads. Each is the site read the old pages make, renamed
// to v3 fields and narrowed to what a list shows: a list card never needs the per-item detail read V3ItemCard takes.
// The hotspot board is not here: its heat and trend stay in the site's web form only (AC-OUT-22), so the reader reads
// /api/site/hot for it, and /api/v3/hot keeps the ranks-only machine form.
const V3ListSocialPost = V3SocialPost.extend({ quoted: z.strictObject({ author_name: text, handle: text }).nullable() });
/** One report as a list shows it: no body, no detail-only fields. */
export const V3ListItem = z.strictObject({
  id,
  title: text,
  guide: text.nullable(),
  reason: text.nullable(),
  category: Labeled.nullable(),
  tags: z.array(text),
  minerals: z.array(Labeled),
  publisher_name: text,
  published_time: TimeAssertion.nullable(),
  first_public_at: instant.nullable(),
  timeline_at: instant,
  featured: z.boolean(),
  score: z.number().min(0).max(100).nullable(),
  attribution: z
    .strictObject({
      publishers: z.array(Attribution),
      license: z.strictObject({ name: text, url: link.nullable() }).nullable(),
      notice: text.nullable(),
      legal_url: link.nullable(),
    })
    .nullable(),
  social_post: V3ListSocialPost.nullable(),
  english: z.strictObject({ title: text.min(1), summary: text.min(1) }).nullable(),
  /** Same as the item card's: AI generated, or AI assisted and revised by a person (DEC-38). */
  ai_label: z.enum(["ai_generated", "ai_assisted_human_edited"]),
});
const V3ListFactGroup = z.strictObject({
  id: text,
  /** Public featured members under the same filters; null when the list does not name them. */
  member_ids: z.array(text).nullable(),
  story: V3StoryRef.nullable(),
  additional_source_count: z.int().nonnegative(),
  report_count: z.int().nonnegative(),
  development_count: z.int().nonnegative(),
  latest_development: z.strictObject({ id: text, title: text, at: instant }).nullable(),
});
const V3ListReportGroup = z.strictObject({
  id: z.uuid(),
  member_ids: z.array(text.min(1)).min(1),
  report_count: z.int().positive(),
  additional_source_count: z.int().nonnegative(),
});
const V3StoryProgress = z.strictObject({
  story: V3StoryRef,
  development_count: z.int().positive(),
  position: z.int().positive(),
  previous: z.strictObject({ title: text, at: instant }).nullable(),
  latest: z.strictObject({ title: text, at: instant }).nullable(),
  background_count: z.int().nonnegative(),
});
export const V3ListCard = z.strictObject({
  key: text,
  anchor_at: instant,
  item: V3ListItem,
  fact_group: V3ListFactGroup.nullable(),
  report_group: V3ListReportGroup.nullable(),
  story_progress: V3StoryProgress.nullable(),
});
const listFilters = {
  category: z.enum(CATEGORY_FILTER_KEYS).optional(),
  tag: text.trim().min(1).max(60).optional(),
  topic: text.optional(),
  jurisdiction: text.max(16).optional(),
};
const feedFilters = {
  ...listFilters,
  q: text.trim().min(1).max(200).optional(),
  tab: z.enum(["time", "relevance"]).default("time"),
  source: text.regex(/^[a-zA-Z0-9_-]{1,120}$/).optional(),
  mineral: text.max(80).optional(),
  on: z.iso.date().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  featured: z.enum(["true", "false"]).optional(),
};
export const V3TimelineQuery = z.strictObject({ cursor: text.min(1).optional(), limit: z.coerce.number().int().min(1).max(40).default(20), ...listFilters });
export const V3Timeline = z.strictObject({
  ...envelope,
  cards: z.array(V3ListCard),
  next_cursor: text.nullable(),
  /** When a report waiting in this scope becomes public: the page may be reused until then at most. */
  refresh_at: instant.nullable(),
  day_counts: z.record(text, z.int().nonnegative()),
  /** Unfiltered first page with no cards only: whether any report was ever featured; null otherwise or when unknown. */
  featured_started: z.boolean().nullable(),
});
export const V3FeedQuery = z
  .strictObject({ page: z.coerce.number().int().min(1).default(1), lean: z.enum(["true"]).optional(), ...feedFilters })
  .refine(dates, "日期条件冲突");
export const V3Feed = z.strictObject({
  ...envelope,
  cards: z.array(V3ListCard),
  page: z.int().positive(),
  page_count: z.int().nonnegative(),
  total: z.int().nonnegative(),
  today_count: z.int().nonnegative(),
  report_total: z.int().nonnegative().nullable(),
  facets: z.strictObject({ sources: z.array(z.strictObject({ id: text, name: text, count: z.int().nonnegative() })), minerals: z.array(text) }).nullable(),
  freshness: instant,
});
export const V3NewsMapQuery = z.strictObject({ window: z.enum(["1d", "7d", "30d"]).default("7d") });
export const V3NewsMap = z.strictObject({
  ...envelope,
  window: z.enum(["1d", "7d", "30d"]),
  from: instant,
  to: instant,
  countries: z.array(z.strictObject({ code: text, label: text, count: z.int().nonnegative(), previous: z.int().nonnegative() })),
});
/**
 * The list filters an expanded group keeps (TASK-0905), each only where the site read applies it: a fact's reports and an
 * event's developments take category, tag and topic; a reading group takes every list filter and the search. None given
 * reads the group as the reading page does. A filter the read cannot apply is refused, never silently ignored.
 */
const groupScope = { scope: z.enum(["all", "selected"]).optional(), tab: z.enum(["time", "relevance"]).optional() };
export const V3FactReportsQuery = V3GroupReportsQuery.extend(listFilters).omit({ jurisdiction: true });
export const V3ReportGroupReportsQuery = V3GroupReportsQuery.extend({ ...feedFilters, ...groupScope }).refine(dates, "日期条件冲突");
export const V3StoryDevelopmentsQuery = z
  .strictObject({ cursor: text.min(1).optional(), limit: z.coerce.number().int().min(1).max(20).default(10), ...listFilters, scope: groupScope.scope })
  .omit({ jurisdiction: true });
/** The event's developments, oldest first, each by its representative report under the list's filters. */
export const V3StoryDevelopments = z.strictObject({
  ...envelope,
  story: V3StoryRef,
  revision: text,
  developments: z.array(
    z.strictObject({ fact_id: text, title: text, occurred_at: instant.nullable(), representative: V3ListItem, report_count: z.int().nonnegative() }),
  ),
  next_cursor: text.nullable(),
});
/** Part of the published contract: any answer may carry a note of the site's beside its content. None does now. */
const ModuleNotice = z.record(z.string(), z.unknown());
const response = (body: z.ZodObject) => ({
  200: body.safeExtend({ module_notice: ModuleNotice.optional() }),
  304: z.undefined(),
  308: z.undefined(),
  400: V3Problem,
  404: V3Problem,
  409: V3Problem,
  410: V3Problem,
  429: V3Problem,
  503: V3Problem,
});
/* @__NO_SIDE_EFFECTS__ */ // so that pages can leave the route table out: see `routes` in public.ts
const route = (operationId: string, suffix: string, body: z.ZodObject, querystring: z.ZodType = z.strictObject({})) => ({
  method: "GET" as const,
  url: `/api/v3${suffix}`,
  schema: { operationId, querystring, ...(suffix.includes(":id") ? { params: z.strictObject({ id: text.min(1).max(160) }) } : {}), response: response(body) },
});
/**
 * The daily brief an agent reads as Markdown (/api/v1/agent/brief, TASK-1010), as data for the /agent page's preview
 * (TASK-1011): the same read and the same choices, narrowed to what the preview shows.
 */
export const V3Brief = z.strictObject({
  ...envelope,
  news: z.array(z.strictObject({ id, title: text, source: text, published_at: instant.nullable(), url: link })),
  /** null when laws were not asked for (law=0). The first ten; `laws_total` counts them all. */
  laws: z.array(z.strictObject({ id: text, title: text, authority: text, published: text, important: z.boolean(), url: link })).nullable(),
  /** Laws the brief lists for these choices; null when they were not asked for or could not be read. */
  laws_total: z.number().int().min(0).nullable(),
  /** The policy read failed: the news is still the brief's, and "no laws" must not be said. */
  laws_unavailable: z.boolean(),
});
export const v3Routes = {
  v3Version: route("v3Version", "/version", V3Version),
  v3Items: route("v3Items", "/items", V3Items, V3ItemsQuery),
  v3Item: route("v3Item", "/items/:id", V3ItemDetail),
  v3Reading: route("v3Reading", "/items/:id/reading", V3ReadingPage, V3ReadingQuery),
  v3Saved: route(
    "v3Saved",
    "/saved",
    V3Saved,
    z.strictObject({
      ids: text
        .min(1)
        .max(8099)
        .refine((value) => value.split(",").length <= 100 && value.split(",").every((part) => /^[A-Za-z0-9_-]{1,80}$/.test(part))),
    }),
  ),
  v3Events: route("v3Events", "/events", V3Events, V3EventsQuery),
  v3Event: route("v3Event", "/events/:id", V3Event),
  v3Stories: route("v3Stories", "/stories", V3Stories, V3StoriesQuery),
  v3Story: route("v3Story", "/stories/:id", V3Story),
  v3StoryFollowups: route("v3StoryFollowups", "/stories/:id/followups", V3StoryFollowups),
  v3FactReports: route("v3FactReports", "/facts/:id/reports", V3GroupReports, V3FactReportsQuery),
  v3ReportGroupReports: route("v3ReportGroupReports", "/report-groups/:id/reports", V3GroupReports, V3ReportGroupReportsQuery),
  v3Hot: route("v3Hot", "/hot", V3Hot),
  v3Brief: route("v3Brief", "/brief", V3Brief, AgentBriefQuery),
  v3Timeline: route("v3Timeline", "/timeline", V3Timeline, V3TimelineQuery),
  v3Feed: route("v3Feed", "/feed", V3Feed, V3FeedQuery),
  v3NewsMap: route("v3NewsMap", "/news-map", V3NewsMap, V3NewsMapQuery),
  v3Milestones: route("v3Milestones", "/milestones", V3Milestones, V3MilestonesQuery),
  v3StoryDevelopments: route("v3StoryDevelopments", "/stories/:id/developments", V3StoryDevelopments, V3StoryDevelopmentsQuery),
  v3Snapshot: route(
    "v3Snapshot",
    "/featured/snapshot",
    V3Snapshot,
    z.strictObject({ limit: z.coerce.number().int().min(1).max(1000).default(500), page: text.min(1).optional() }),
  ),
  v3Changes: route(
    "v3Changes",
    "/featured/changes",
    V3Changes,
    z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(100), cursor: text.min(1) }),
  ),
  v3Topics: route("v3Topics", "/topics", z.strictObject({ ...envelope, items: z.array(V3Topic), next_cursor: text.nullable() }), V3TopicQuery),
  v3Topic: route("v3Topic", "/topics/:id", V3Topic.extend({ ...envelope, items: z.array(V3ItemCard), next_cursor: text.nullable() }), V3CursorQuery),
  v3Reports: route(
    "v3Reports",
    "/reports",
    z.strictObject({ ...envelope, items: z.array(V3ReportCard), status: z.enum(["available", "empty"]), next_cursor: text.nullable() }),
    V3ReportQuery,
  ),
  v3Report: route("v3Report", "/reports/:id", V3Report),
  v3Changelog: route(
    "v3Changelog",
    "/changelog",
    z.strictObject({ ...envelope, items: z.array(V3ProductUpdate), next_cursor: text.nullable() }),
    V3CursorQuery,
  ),
  v3Jurisdictions: route(
    "v3Jurisdictions",
    "/jurisdictions",
    z.strictObject({ ...envelope, items: PolicyJurisdictionList }),
    z.strictObject({
      kind: z.enum(["country", "subdivision", "organization"]).optional(),
      news_scope: z.enum(["true", "false"]).optional(),
      policy_scope: z.enum(["true", "false"]).optional(),
    }),
  ),
  v3Policies: route("v3Policies", "/policies", PolicyCursorResponse, PolicyCursorQuery),
  v3Policy: route("v3Policy", "/policies/:id", Policy, PolicyDetailQuery),
  v3PolicyScope: route("v3PolicyScope", "/policies/scope", PolicyScopeList),
  v3LawChanges: route("v3LawChanges", "/policies/changes", V3LawChanges, LawChangesQuery),
  v3LawDates: route("v3LawDates", "/policies/dates", V3LawDates, LawDatesQuery),
  v3LawRuleSets: route("v3LawRuleSets", "/policies/rule-sets", V3LawRuleSets, LawRuleSetsQuery),
  v3LawRuleSet: route("v3LawRuleSet", "/policies/rule-sets/:id", V3LawRuleSet, LawRuleSetQuery),
  v3LawDocuments: route("v3LawDocuments", "/policies/documents", V3LawDocuments, LawDocumentsQuery),
  v3LawProgress: route("v3LawProgress", "/policies/progress", V3LawProgress, LawProgressQuery),
  v3LawBrief: route("v3LawBrief", "/policies/:id/brief", V3LawBrief),
  v3PolicyReading: route(
    "v3PolicyReading",
    "/policies/:id/reading",
    V3ReadingPage,
    V3ReadingQuery.extend({ policy_version_id: id.optional(), document_revision_id: id.optional() }),
  ),
  v3PolicyHistory: route("v3PolicyHistory", "/policies/:id/history", PolicyHistoryPage, PolicyHistoryQuery),
  v3PolicyThread: route("v3PolicyThread", "/policy-threads/:id", PolicyThread),
  v3PolicyReports: route(
    "v3PolicyReports",
    "/policies/reports",
    z.strictObject({ ...envelope, items: z.array(PolicyReportCard), next_cursor: text.nullable(), status: z.enum(["available", "empty"]) }),
    V3PolicyReportQuery,
  ),
  v3PolicyReport: route("v3PolicyReport", "/policies/reports/:id", PolicyReport, PolicyReportDetailQuery),
};
export const v3Schemas = {
  ModuleNotice,
  V3Problem,
  V3ItemCard,
  V3Items,
  V3ItemDetail,
  V3GroupReports,
  V3StoryFollowups,
  V3Reading,
  V3ReadingBlock,
  V3ReadingPage,
  V3EventCard,
  V3Event,
  V3Events,
  V3Story,
  V3StoryReport,
  V3StoryCard,
  V3Stories,
  V3Milestones,
  V3Hot,
  V3ListItem,
  V3ListCard,
  V3Timeline,
  V3Feed,
  V3NewsMap,
  V3StoryDevelopments,
  V3Saved,
  V3Snapshot,
  V3Changes,
  V3ReportCard,
  V3Report,
  V3Topic,
  V3ProductUpdate,
  V3Version,
  ...lawSchemas,
};
