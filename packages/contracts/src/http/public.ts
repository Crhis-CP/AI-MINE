import { agentRoutes, agentSchemas } from "./agent.ts";
import { siteInformationSchemas, siteInformationRoutes } from "./site-information.ts";
export { SiteInformation, OfficialMetalLink } from "./site-information.ts";
import { z } from "zod";
import { postMediaSourceSet, postMediaUrl } from "./media.ts";
import { SourceTimeProjection } from "../time-assertion.ts";
import { isValidDate } from "../time.ts";
import { CATEGORY_FILTER_KEYS, CATEGORY_KEYS, CHANNEL_KEYS } from "../taxonomy.ts";
import { Problem, ProblemResponse, V3Problem } from "./common.ts";
import { policySchemas, policyRoutes } from "./policy.ts";
import { ModuleParts, ModuleNotice, ModuleBrand } from "./module-outputs.ts";
export { ModuleNotice, ModuleBrand } from "./module-outputs.ts";
export * from "./policy.ts";

/** Existing about-page figures, read from the public publication layer. */
export const SiteStats = z.strictObject({
  sources: z.number(),
  sourceKinds: z.record(z.string(), z.number()),
  heatOnlySources: z.number(),
  items: z.number(),
  selected: z.number(),
  dailies: z.number(),
  day: z.strictObject({ collected: z.number(), selected: z.number() }),
  /**
   * The same last 24 hours hour by hour, oldest first (TASK-0943: the About page draws when the day's news came in).
   * Each hour ends where the next begins and the last ends at the snapshot, so the hours add up to `day` exactly.
   * `collected` counts by discovery time and `selected` by timeline time, as `day` does. Optional and additive.
   */
  hours: z
    .array(z.strictObject({ start: z.iso.datetime(), collected: z.int().nonnegative(), selected: z.int().nonnegative() }))
    .length(24)
    .optional(),
  sampleSources: z
    .array(z.strictObject({ name: z.string(), kind: z.string(), heatOnly: z.boolean() }))
    .max(180)
    .optional(),
  latest: z
    .array(z.strictObject({ id: z.string(), title: z.string(), source: z.string() }))
    .max(8)
    .optional(),
});
export type SiteStats = z.infer<typeof SiteStats>;
/** Filing and licence numbers set by the deployer at run time (DEC-78); null means not configured and not shown. */
export const SiteFilings = z.strictObject({
  icp: z.string().min(1).max(80).nullable(),
  publicSecurity: z.strictObject({ text: z.string().min(1).max(80), code: z.string().regex(/^\d{10,20}$/) }).nullable(),
  newsLicense: z.string().min(1).max(80).nullable(),
});
export type SiteFilings = z.infer<typeof SiteFilings>;
/** Reader shell metadata: the latest product-update version and the footer filing numbers. */
export const SiteMeta = z.strictObject({
  changelogVersion: z.string().min(1).max(40).nullable(),
  filings: SiteFilings,
});
export type SiteMeta = z.infer<typeof SiteMeta>;
/** Reader news map windows: the last day, week or month by archive time. */
export const NewsMapWindow = z.enum(["1d", "7d", "30d"]);
/**
 * Country news counts for the reader's map over one window, with the window before it for the trend. Same
 * membership as the country filter's counts; countries with nothing in either window are left out.
 */
export const SiteNewsMap = z.strictObject({
  window: NewsMapWindow,
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  countries: z.array(
    z.strictObject({ code: z.string().min(2).max(12), label: z.string().min(1).max(40), count: z.int().nonnegative(), previous: z.int().nonnegative() }),
  ),
});
export type SiteNewsMap = z.infer<typeof SiteNewsMap>;
export type NewsMapWindow = z.infer<typeof NewsMapWindow>;
export const SourceAttribution = z.strictObject({
  publishers: z.array(z.strictObject({ name: z.string(), url: z.url({ protocol: /^https?$/ }) })),
  license: z.strictObject({ name: z.string(), url: z.url({ protocol: /^https?$/ }).nullable() }).nullable(),
  notice: z.string().nullable(),
  legalUrl: z.url({ protocol: /^https?$/ }).nullable(),
});

/**
 * The English title and summary of a news item for the English interface (TASK-0595, Owner 2026-11-08). Optional and
 * additive: absent means the English pages show the Chinese copy as before; machine exits (v1, RSS, MCP) never carry it.
 */
export const EnglishCopy = z.strictObject({ title: z.string().min(1), summary: z.string().min(1) });

/** These views contain only permitted public fields; parsing never grants source or media rights. */
export const MediaView = z.strictObject({
  kind: z.enum(["image", "video"]),
  url: postMediaUrl,
  fullUrl: postMediaUrl.optional(),
  width: z.number().nonnegative().nullable(),
  height: z.number().nonnegative().nullable(),
  alt: z.string().nullable(),
  poster: postMediaUrl.nullable(),
  srcSet: postMediaSourceSet.optional(),
});
export const XPostQuotedView = z.strictObject({
  authorName: z.string(),
  handle: z.string(),
  text: z.string(),
  url: z.url({ protocol: /^https?$/ }),
  translation: z.string().nullable(),
});
export const XPostView = z.strictObject({
  authorName: z.string(),
  handle: z.string(),
  avatarUrl: postMediaUrl.nullable(),
  avatarSrcSet: postMediaSourceSet.optional(),
  text: z.string(),
  translation: z.string().nullable(),
  quoted: XPostQuotedView.nullable(),
  media: z.array(MediaView),
});
/** The main text uses the existing body projection, not a second bilingual copy inside x. */
export const XPostDetailView = XPostView.omit({ text: true, translation: true });
export const XPostFeedView = XPostDetailView.extend({ quoted: XPostQuotedView.omit({ url: true }).nullable() });
export const XPostDetailFields = z.strictObject({ x: XPostDetailView.nullable().optional() });
export const ContentVersion = z.strictObject({ version: z.string(), withdrawalVersion: z.string() });
export const Freshness = z.strictObject({
  generated_at: z.iso.datetime(),
  release: z.string(),
  lanes: z
    .array(
      z.strictObject({
        lane: z.enum(["news", "policy"]),
        last_public_at: z.iso.datetime().nullable(),
        last_scheduled_check_ok_at: z.iso.datetime().nullable(),
      }),
    )
    .length(2),
});
export const SiteFilters = z.strictObject({
  channel: z.enum(CHANNEL_KEYS),
  // The filter as requested: current keys, or company_project, which filters both of its successors (ADR-0031).
  category: z.enum(CATEGORY_FILTER_KEYS).nullable(),
  tag: z.string().nullable(),
  topic: z.string().nullable().optional(),
  jurisdiction: z.string().max(16).nullable().optional(),
  source: z.string().max(120).nullable().optional(),
  mineral: z.string().max(80).nullable().optional(),
  on: z.iso.date().nullable().optional(),
  from: z.iso.date().nullable().optional(),
  to: z.iso.date().nullable().optional(),
  selected: z.boolean().optional(),
  scope: z.enum(["all", "selected"]).optional(),
});
/** Strict evidence shapes for fully migrated consumers; existing responses accept optional evidence without guessing legacy times. */
export const SourceDatedItemTime = SourceTimeProjection.extend({ firstPublicAt: z.iso.datetime({ offset: true }).nullable() });
const FeedItemSummaryCore = z.strictObject({
  id: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  reason: z.string().nullable(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  timelineAt: z.iso.datetime({ offset: true }),
  category: z.enum(CATEGORY_KEYS).nullable(),
  tags: z.array(z.string()),
  score: z.number().nullable(),
  selected: z.boolean(),
  channel: z.literal("news"),
  source: z.strictObject({ name: z.string() }),
  attribution: SourceAttribution.nullable().optional(),
  x: XPostFeedView.nullable().optional(),
  english: EnglishCopy.optional(),
});
export const SourceDatedFeedItemSummary = FeedItemSummaryCore.extend(SourceDatedItemTime.shape);
export const FeedItemSummary = FeedItemSummaryCore.extend(SourceDatedItemTime.partial().shape);
/** Historical context has no fact identity; a source date never borrows the discovery clock. */
export const StoryBackgroundReport = FeedItemSummary.pick({ id: true, title: true, summary: true, source: true, publishedAt: true, selected: true })
  .extend({ sourceTime: SourceTimeProjection.shape.sourceTime, originalUrl: z.url({ protocol: /^https?$/ }) })
  .refine((item) => item.sourceTime === null || item.sourceTime.meaning === "published", "Background source time must describe publication")
  .refine((item) => item.publishedAt === (item.sourceTime?.utc ?? null), "Published instant must match current source-time evidence");
export const StoryBackground = z.strictObject({ relation: z.enum(["SAME_OCCURRENCE", "SAME_STORY"]), item: StoryBackgroundReport });
/** Optional addition: existing StoryDetail producers may omit it until the background consumer is connected. */
export const StoryBackgroundFields = z.strictObject({ background: z.array(StoryBackground).optional() });
/** One quantity whose earlier and current values are both stated in the story's reports. */
export const StoryKeyChange = z.strictObject({
  item: z.string().trim().min(1).max(40),
  before: z.string().trim().min(1).max(60),
  after: z.string().trim().min(1).max(60),
});
/** An upcoming milestone whose date the reports state; `when` keeps the reports' wording. */
export const StoryNextMilestone = z.strictObject({ what: z.string().trim().min(1).max(80), when: z.string().trim().min(1).max(40) });
/** Optional digest structure; digests written before it existed have neither field. */
export const StoryDigestFields = z.strictObject({
  keyChanges: z.array(StoryKeyChange).max(4).optional(),
  next: z.array(StoryNextMilestone).max(3).optional(),
});
export const SavedItems = z.strictObject({ items: z.array(FeedItemSummary), unavailableIds: z.array(z.string()) });
export const TopicSummary = z.strictObject({
  brand: ModuleBrand.optional(),
  slug: z.string(),
  name: z.string(),
  group: z.enum(["company", "field", "genre", "project"]),
  definition: z.string(),
  total: z.number().int().nonnegative(),
  recent: z.number().int().nonnegative(),
  indexable: z.boolean(),
  latestAt: z.iso.datetime({ offset: true }).nullable(),
  basis: z.enum(["selected", "all"]),
});
export const TopicDirectory = z.strictObject({ topics: z.array(TopicSummary) });
export const TopicPage = z.strictObject({
  topic: TopicSummary.extend({ related: z.array(z.strictObject({ slug: z.string(), name: z.string() })) }),
  items: z.array(FeedItemSummary),
  page: z.number().int().positive(),
  pageCount: z.number().int().positive(),
  parts: ModuleParts.optional(),
});

const PoolResponseCore = z.strictObject({
  filters: SiteFilters.extend({ q: z.string().nullable(), tab: z.enum(["time", "relevance"]) }),
  items: z.array(FeedItemSummary),
  cards: z.lazy(() => z.array(TimelineCardCore)).optional(),
  hot: z.lazy(() => z.array(HotStripEntry)).optional(),
  reportTotal: z.int().nonnegative().optional(),
  facets: z
    .strictObject({
      sources: z.array(z.strictObject({ id: z.string(), name: z.string(), count: z.int().nonnegative() })),
      minerals: z.array(z.string()),
    })
    .optional(),
  page: z.number(),
  pageCount: z.number(),
  total: z.number(),
  todayCount: z.number(),
  freshness: z.iso.datetime({ offset: true }),
  generatedAt: z.iso.datetime({ offset: true }),
});
export const PoolResponse = PoolResponseCore;

// Documentation/client parameters only: the live route retains looseQuery and its existing parser.
export const PoolQuery = z.object({
  channel: z.enum(CHANNEL_KEYS).optional(),
  category: z.enum(CATEGORY_FILTER_KEYS).optional(),
  tag: z.string().optional(),
  topic: z.string().optional(),
  jurisdiction: z.string().max(16).optional(),
  q: z.string().optional(),
  tab: z.enum(["time", "relevance"]).optional(),
  page: z.number().int().positive().optional(),
  source: z.string().max(120).optional(),
  mineral: z.string().max(80).optional(),
  on: z.iso.date().describe("时间线的北京自然日；来源日期未知的合格内容也按时间线日期筛选。").optional(),
  from: z.iso.date().describe("时间线的北京自然日起日（包含）。").optional(),
  to: z.iso.date().describe("时间线的北京自然日止日（包含）。").optional(),
  selected: z.boolean().optional(),
  scope: z.enum(["all", "selected"]).optional(),
});
export const StoryRef = z.strictObject({ publicId: z.string(), title: z.string() });
export const GroupInfo = z.strictObject({
  factId: z.string(),
  /** Public selected members under the same filters; browser read marks never leave the device. */
  memberIds: z.array(z.string()).optional(),
  story: StoryRef.nullable(),
  /** Other public sources of the represented fact, matching the expandable reports. */
  additionalSourceCount: z.number(),
  /** Distinct public reports across the group's facts. */
  reportCount: z.number(),
  /** Facts with at least one selected item under the current filters. */
  developmentCount: z.number(),
  /** Newest development when it differs from the represented fact. */
  latestDevelopment: z
    .strictObject({ factId: z.string(), title: z.string(), at: z.iso.datetime({ offset: true }) })
    .nullable()
    .optional(),
});
const TimelineCardCore = z.strictObject({
  key: z.string(),
  anchorAt: z.iso.datetime({ offset: true }),
  item: FeedItemSummary,
  group: GroupInfo.nullable(),
});
export const SourceDatedTimelineCard = TimelineCardCore.extend({
  day: z.string().refine(isValidDate, "Invalid source calendar day"),
  item: SourceDatedFeedItemSummary,
});
export const TimelineCard = TimelineCardCore;

export const HotStripEntry = z.strictObject({
  rank: z.number(),
  title: z.string(),
  heat: z.number(),
  trend: z.enum(["up", "down", "flat", "new", "unknown"]),
  storyPublicId: z.string().nullable(),
  itemId: z.string().nullable(),
});
const TimelineResponseCore = z.strictObject({
  filters: SiteFilters,
  cards: z.array(TimelineCardCore),
  nextCursor: z.string().nullable(),
  /** Absolute time when a pending item in this scope becomes visible. */
  refreshAt: z.iso.datetime({ offset: true }).nullable(),
  hot: z.array(HotStripEntry).nullable(),
  dayCounts: z.record(z.string(), z.number()),
  generatedAt: z.iso.datetime({ offset: true }),
});
export const SourceDatedTimelineResponse = TimelineResponseCore.extend({ cards: z.array(SourceDatedTimelineCard) });
export const TimelineResponse = TimelineResponseCore;

export const TimelineQuery = PoolQuery.pick({ channel: true, category: true, tag: true, topic: true, jurisdiction: true }).extend({
  cursor: z.string().optional(),
  limit: z.number().optional(),
});

/** Explicit reader capability: omitted requests retain their existing strict shape and pagination. */
export const ReportGroupReading = z.literal("reports-v1");
export const ReportGroupedPoolQuery = PoolQuery.extend({ readingGroups: ReportGroupReading.optional() });
export const ReportGroupedTimelineQuery = TimelineQuery.extend({ readingGroups: ReportGroupReading.optional() });
export const ReportGroupedItemQuery = z.object({ readingGroups: ReportGroupReading.optional() });

/** A reading group is not a fact or story; only currently public members leave the projection. */
export const ReportGroupInfo = z
  .strictObject({
    id: z.uuid(),
    memberIds: z.array(z.string().min(1)).min(1),
    reportCount: z.int().positive(),
    additionalSourceCount: z.int().nonnegative(),
  })
  .refine((group) => new Set(group.memberIds).size === group.memberIds.length, "Duplicate reading-group member")
  .refine((group) => group.memberIds.length <= group.reportCount && group.additionalSourceCount < group.reportCount, "Invalid reading-group counts");
export const ReportGroupDetailFields = z.strictObject({ reportGroup: ReportGroupInfo.nullable().optional() });
/** Where a card's development sits in its story; present only when the story has more than one development or background. */
export const StoryProgress = z.strictObject({
  story: StoryRef,
  /** Developments with a currently public report, the card's included. */
  developmentCount: z.int().positive(),
  /** 1-based chronological position of the card's development. */
  position: z.int().positive(),
  /** The development just before the card's, by first report. */
  previous: z.strictObject({ title: z.string(), at: z.iso.datetime({ offset: true }) }).nullable(),
  /** The newest development when it is not the card's. */
  latest: z.strictObject({ title: z.string(), at: z.iso.datetime({ offset: true }) }).nullable(),
  /** Confirmed historical background reports shown on the story page. */
  backgroundCount: z.int().nonnegative(),
});
export const StoryProgressFields = z.strictObject({ storyProgress: StoryProgress.nullable().optional() });
export const ReportGroupedTimelineCard = TimelineCardCore.extend(ReportGroupDetailFields.shape).extend(StoryProgressFields.shape);
export const ReportGroupedTimelineResponse = TimelineResponseCore.extend({ cards: z.array(ReportGroupedTimelineCard) });
export const ReportGroupedPoolResponse = PoolResponseCore.extend({ cards: z.array(ReportGroupedTimelineCard).optional() });

/** Same report item as the existing fact-group expansion; no model proof or private text. */
export const GroupReport = z.strictObject({
  id: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  source: z.strictObject({
    id: z.string(),
    name: z.string(),
    kind: z.enum(["rss", "web_list", "json_list", "mp_account", "external"]),
    firstParty: z.boolean(),
  }),
  timelineAt: z.iso.datetime({ offset: true }),
  sourceTime: SourceTimeProjection.shape.sourceTime.optional(),
  originalUrl: z.url({ protocol: /^https?$/ }),
  selected: z.boolean(),
});
export const ReportGroupReportsQuery = PoolQuery.omit({ page: true }).extend({
  cursor: z.string().optional(),
  take: z.int().min(1).max(40).optional(),
  revision: z.string().optional(),
});
export const ReportGroupReportsResponse = z.strictObject({
  reportGroupId: z.uuid(),
  revision: z.string().min(1),
  reports: z.array(GroupReport),
  nextCursor: z.string().nullable(),
});

const priceText = z.string().regex(/\S/, "must not be blank");
const priceUrl = z.url({ protocol: /^https$/ });
const priceValue = z
  .string()
  .regex(/^\d+(?:\.\d+)?$/)
  .refine((value) => /[1-9]/.test(value), "must be a positive decimal string");
const pricePeriod = z.strictObject({ start: z.iso.date(), end: z.iso.date(), label: priceText }).refine((p) => p.start <= p.end, "invalid period order");
const priceLink = z.strictObject({ name: priceText, url: priceUrl });

/** Site-only prices; decimal strings keep source precision without floating-point conversion. */
export const MetalPrices = z
  .strictObject({
    generatedAt: z.iso.datetime({ offset: true }),
    intro: priceText,
    latest: z.array(
      z.strictObject({
        tag: priceText,
        label: priceText.nullable(),
        stale: z.boolean(),
        extras: z.array(z.strictObject({ metals: z.array(priceText).min(1), label: priceText, stale: z.boolean() })),
      }),
    ),
    sources: z
      .array(
        z.strictObject({
          key: priceText,
          name: priceText,
          tag: priceText,
          status: z.enum(["fresh", "stale", "empty"]),
          latest: z.strictObject({ label: priceText, release: z.strictObject({ label: priceText, url: priceUrl, date: z.iso.date().nullable() }) }).nullable(),
        }),
      )
      .min(1),
    metals: z
      .array(
        z.strictObject({
          key: priceText,
          name: priceText,
          quotes: z
            .array(
              z.strictObject({
                key: priceText,
                source: priceText,
                title: priceText,
                spec: priceText.nullable(),
                footnote: z.int().positive().nullable(),
                value: priceValue.nullable(),
                unit: priceText,
                currency: z.enum(["CNY", "USD"]),
                decimals: z.int().min(0).max(6).nullable(),
                period: pricePeriod.nullable(),
                change: z
                  .strictObject({
                    percent: z
                      .string()
                      .regex(/^-?(?:0|[1-9]\d*)\.\d$/)
                      .refine((value) => value !== "-0.0", "negative zero is not allowed"),
                    previous: z.strictObject({ value: priceValue, period: pricePeriod }),
                  })
                  .nullable(),
                /**
                 * The same price in another currency, beside the published one (TASK-0572: a 元/吨 quote also in 美元/吨),
                 * converted with the exchange rate published on the quote's period end or the latest day before it; the
                 * rate is never one published later. Absent or null: no such rate, nothing is shown.
                 */
                converted: z
                  .strictObject({
                    value: priceValue,
                    unit: priceText,
                    currency: z.enum(["CNY", "USD"]),
                    rate: z.strictObject({ source: priceText, name: priceText, date: z.iso.date(), label: priceText }),
                  })
                  .nullable()
                  .optional(),
                /**
                 * Earlier periods of the same quote, oldest first, the current one last (TASK-0627: a trend line under
                 * the price). Same unit and currency as `value` (converted the same way where the quote is converted);
                 * one point per published period, never interpolated. Absent: fewer than two comparable periods.
                 */
                history: z
                  .array(z.strictObject({ period: pricePeriod, value: priceValue }))
                  .min(2)
                  .max(400)
                  .optional(),
              }),
            )
            .min(1),
        }),
      )
      .min(1),
    notes: z.array(z.strictObject({ ref: z.int().positive().nullable(), text: priceText, link: priceLink.nullable() })),
    officialLinks: z.array(priceLink.extend({ note: priceText })),
  })
  .superRefine((data, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const sourceKeys = new Set<string>(),
      tags = new Set<string>(),
      metalKeys = new Set<string>(),
      quoteKeys = new Set<string>();
    const refs = new Set<number>(),
      usedRefs = new Set<number>();
    for (const [i, source] of data.sources.entries()) {
      if (sourceKeys.has(source.key)) issue(["sources", i, "key"], "duplicate source");
      sourceKeys.add(source.key);
      tags.add(source.tag);
      if ((source.status === "empty") !== (source.latest === null)) issue(["sources", i, "latest"], "empty status and latest must agree");
    }
    const latestTags = new Set<string>();
    for (const [i, latest] of data.latest.entries()) {
      if (latestTags.has(latest.tag) || !tags.has(latest.tag)) issue(["latest", i, "tag"], "duplicate or unknown frequency tag");
      latestTags.add(latest.tag);
      if (latest.label === null && (latest.stale || latest.extras.length)) issue(["latest", i], "an empty frequency has no stale flag or extras");
    }
    if ([...tags].some((tag) => !latestTags.has(tag))) issue(["latest"], "missing source frequency tag");
    let nextRef = 1,
      plainNotes = false;
    for (const [i, note] of data.notes.entries()) {
      if (note.ref === null) plainNotes = true;
      else {
        if (plainNotes || note.ref !== nextRef++) issue(["notes", i, "ref"], "footnotes must come first, numbered consecutively from one");
        refs.add(note.ref);
      }
      const links = note.text.match(/\{link\}/g)?.length ?? 0;
      if (links !== (note.link ? 1 : 0) || /[{}]/.test(note.text.replaceAll("{link}", ""))) issue(["notes", i, "text"], "invalid link placeholder");
    }
    for (const [i, metal] of data.metals.entries()) {
      if (metalKeys.has(metal.key)) issue(["metals", i, "key"], "duplicate metal");
      metalKeys.add(metal.key);
      for (const [j, quote] of metal.quotes.entries()) {
        const path = ["metals", i, "quotes", j];
        if (quoteKeys.has(quote.key)) issue([...path, "key"], "duplicate quote");
        quoteKeys.add(quote.key);
        const source = data.sources.find((s) => s.key === quote.source);
        if (!source) issue([...path, "source"], "unknown source");
        if ((quote.value === null) !== (quote.period === null)) issue([...path, "period"], "price and period must be present together");
        if (quote.change && quote.value === null) issue([...path, "change"], "a comparison requires a price");
        if (quote.converted) {
          if (quote.value === null || quote.period === null) issue([...path, "converted"], "a conversion requires a price");
          else if (quote.converted.rate.date > quote.period.end) issue([...path, "converted", "rate", "date"], "the rate must not be later than the period");
          if (quote.converted.currency === quote.currency) issue([...path, "converted", "currency"], "a conversion changes the currency");
          if (!data.sources.some((s) => s.key === quote.converted!.rate.source)) issue([...path, "converted", "rate", "source"], "unknown rate source");
        }
        if (source?.status === "empty" && quote.value !== null) issue([...path, "value"], "an empty source has no price");
        if (quote.footnote !== null) {
          if (!refs.has(quote.footnote)) issue([...path, "footnote"], "unknown footnote");
          usedRefs.add(quote.footnote);
        }
      }
    }
    if ([...refs].some((ref) => !usedRefs.has(ref))) issue(["notes"], "unused footnote");
  });
export type MetalPrices = z.infer<typeof MetalPrices>;

/**
 * First-party page-view beacon (TASK-0571): a reader page sends this JSON as text/plain (navigator.sendBeacon) to
 * VISIT_BEACON_PATH once per page shown. No cookie or stored browser identifier; always answered 204 without a body.
 * referrer is sent only with the first page of a load (document.referrer), and only its host is ever kept.
 */
export const VISIT_BEACON_PATH = "/api/site/visit";
export const VisitBeacon = z.strictObject({ path: z.string().min(1).max(512), referrer: z.string().max(2048).nullish() });

/** A stable client submission identity, not a credential. */
/** Shared submission limits; activated by the unified reader and worker release. */
export const FEEDBACK_LIMITS = {
  minText: 2,
  maxText: 5000,
  maxEmail: 200,
  screenshotBytes: 8 * 1024 * 1024,
  imagePixels: 60_000_000,
  perMinute: 5,
  perHour: 3,
  attemptsPerHour: 20,
  pauseSeconds: 3600,
  emailPauseSeconds: 48 * 3600,
} as const;
export const FeedbackSubmissionFields = z.strictObject({
  content: z.string().trim().min(FEEDBACK_LIMITS.minText).max(FEEDBACK_LIMITS.maxText),
  email: z
    .string()
    .trim()
    .max(FEEDBACK_LIMITS.maxEmail)
    .refine((value) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    .nullish(),
  pageUrl: z.string().max(2048).nullish(),
});

export const FeedbackIdempotencyHeaders = z.looseObject({ "idempotency-key": z.uuid() });
export const StoryFollowupsResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      factId: z.string(),
      representative: z.strictObject({
        id: z.string(),
        title: z.string(),
        summary: z.string().nullable().optional(),
        source: z.strictObject({ name: z.string() }),
        timelineAt: z.string(),
        sourceTime: SourceTimeProjection.shape.sourceTime.optional(),
      }),
    }),
  ),
  more: z.boolean(),
});

/** Lightweight navigation only: opening search never requests article bodies or starts processing. */
export const SearchSuggestions = z.strictObject({
  topics: z.array(z.strictObject({ slug: z.string().min(1), name: z.string().min(1), group: z.enum(["company", "field", "genre", "project"]) })),
  hot: z.array(z.strictObject({ rank: z.number().int().positive(), title: z.string().min(1), to: z.string().regex(/^\/story\/[a-zA-Z0-9_-]{1,100}$/) })).max(5),
});

/**
 * What the site itself reads. /api/v3's own are in v3.ts and stay out of here: every page's scripts carry this file, and
 * would carry them along. The published contract is the two together (scripts/contracts/generate.ts).
 */
export const schemas = {
  ModuleNotice,
  ModuleBrand,
  ...agentSchemas,
  SearchSuggestions,
  StoryBackgroundReport,
  StoryBackground,
  StoryBackgroundFields,
  StoryKeyChange,
  StoryNextMilestone,
  StoryDigestFields,
  ...siteInformationSchemas,
  ...policySchemas,
  SiteStats,
  SiteFilings,
  SiteMeta,
  NewsMapWindow,
  SiteNewsMap,
  FeedbackIdempotencyHeaders,
  StoryFollowupsResponse,
  SourceAttribution,
  EnglishCopy,
  MediaView,
  XPostQuotedView,
  XPostView,
  XPostDetailView,
  XPostFeedView,
  XPostDetailFields,
  ContentVersion,
  SavedItems,
  Freshness,
  SiteFilters,
  FeedItemSummary,
  PoolResponse,
  TopicSummary,
  TopicDirectory,
  TopicPage,
  StoryRef,
  GroupInfo,
  TimelineCard,
  HotStripEntry,
  TimelineResponse,
  ReportGroupInfo,
  ReportGroupDetailFields,
  StoryProgress,
  StoryProgressFields,
  ReportGroupedTimelineCard,
  ReportGroupedTimelineResponse,
  ReportGroupedPoolResponse,
  GroupReport,
  ReportGroupReportsResponse,
  MetalPrices,
  Problem,
};
/**
 * Built in a call marked pure, with the modules' route helpers marked the same way: the pages use only the schemas, and
 * without the marks a bundler keeps the whole table in every page's download (apps/web/tests/page-budget.test.ts).
 */
export const routes = /* @__PURE__ */ (() => ({
  siteTopics: {
    method: "GET" as const,
    url: "/api/site/topics",
    schema: { operationId: "siteTopics", response: { 200: TopicDirectory, 304: z.undefined(), 503: ProblemResponse } },
  },
  siteTopicPage: {
    method: "GET" as const,
    url: "/api/site/topics/:slug",
    schema: {
      operationId: "siteTopicPage",
      params: z.strictObject({ slug: z.string().min(1) }),
      querystring: z.object({ page: z.string().optional() }),
      response: { 200: TopicPage, 304: z.undefined(), 404: ProblemResponse, 503: ProblemResponse },
    },
  },
  ...agentRoutes,
  ...siteInformationRoutes,
  ...policyRoutes,
  siteSearchSuggestions: {
    method: "GET" as const,
    url: "/api/site/search/suggestions",
    schema: { operationId: "siteSearchSuggestions", response: { 200: SearchSuggestions, 304: z.undefined(), 503: ProblemResponse } },
  },
  siteStoryFollowups: {
    method: "GET" as const,
    url: "/api/site/stories/:publicId/followups",
    schema: {
      operationId: "siteStoryFollowups",
      params: z.strictObject({ publicId: z.string() }),
      response: { 200: StoryFollowupsResponse, 404: ProblemResponse, 503: ProblemResponse },
    },
  },
  siteContentVersion: {
    method: "GET" as const,
    url: "/api/site/content-version",
    schema: { operationId: "siteContentVersion", response: { 200: ContentVersion, 503: ProblemResponse } },
  },
  siteSavedItems: {
    method: "GET" as const,
    url: "/api/site/items/saved",
    schema: {
      operationId: "siteSavedItems",
      querystring: z.strictObject({ ids: z.string().max(8099) }),
      response: { 200: SavedItems, 400: ProblemResponse, 503: ProblemResponse },
    },
  },
  freshness: {
    method: "GET" as const,
    url: "/api/v3/freshness",
    schema: { operationId: "freshness", response: { 200: Freshness, 429: V3Problem, 503: V3Problem } },
  },
  siteTimeline: {
    method: "GET" as const,
    url: "/api/site/timeline",
    schema: {
      operationId: "siteTimeline",
      querystring: ReportGroupedTimelineQuery,
      response: { 200: ReportGroupedTimelineResponse, 304: z.undefined(), 400: ProblemResponse, 503: ProblemResponse },
    },
  },
  sitePool: {
    method: "GET" as const,
    url: "/api/site/pool",
    schema: {
      operationId: "sitePool",
      querystring: ReportGroupedPoolQuery,
      response: { 200: ReportGroupedPoolResponse, 304: z.undefined(), 400: ProblemResponse, 503: ProblemResponse },
    },
  },
  siteReportGroupReports: {
    method: "GET" as const,
    url: "/api/site/report-groups/:reportGroupId/reports",
    schema: {
      operationId: "siteReportGroupReports",
      params: z.strictObject({ reportGroupId: z.uuid() }),
      querystring: ReportGroupReportsQuery,
      response: { 200: ReportGroupReportsResponse, 304: z.undefined(), 400: ProblemResponse, 404: ProblemResponse, 409: ProblemResponse, 503: ProblemResponse },
    },
  },
  siteStats: {
    method: "GET" as const,
    url: "/api/site/stats",
    schema: { operationId: "siteStats", response: { 200: SiteStats, 304: z.undefined(), 503: ProblemResponse } },
  },
  siteMeta: {
    method: "GET" as const,
    url: "/api/site/meta",
    schema: { operationId: "siteMeta", response: { 200: SiteMeta, 304: z.undefined(), 503: ProblemResponse } },
  },
  siteNewsMap: {
    method: "GET" as const,
    url: "/api/site/news-map",
    schema: {
      operationId: "siteNewsMap",
      querystring: z.strictObject({ window: NewsMapWindow.optional() }),
      response: { 200: SiteNewsMap, 304: z.undefined(), 400: ProblemResponse, 503: ProblemResponse },
    },
  },
  siteMetalPrices: {
    method: "GET" as const,
    url: "/api/site/metal-prices",
    schema: { operationId: "siteMetalPrices", response: { 200: MetalPrices, 304: z.undefined(), 503: ProblemResponse } },
  },
}))();
