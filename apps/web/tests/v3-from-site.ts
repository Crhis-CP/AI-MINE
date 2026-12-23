// Test support (TASK-0904): the public v3 detail (/api/v3/items/:id) a synthetic site detail stands for, so a test
// that feeds the page a hand-made /api/site/items answer feeds the rewritten article page the same item. The names
// follow packages/backend/src/publication/v3.ts and v3-detail-reader.ts (TASK-0797/0900); reader-item.test.ts holds
// the real mapping to the old page's output with answers the backend itself wrote. The result is parsed, so a field
// the contract does not allow fails the test that made it.
import type { z } from "zod";
import { V3Feed, V3ItemDetail, V3Stories, V3Story, V3StoryCard, V3Timeline } from "@amp/contracts/http/v3";
import { occurrenceDay } from "@amp/contracts/time";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { CATEGORY_LABELS, MINERAL_TAGS } from "@amp/industry/taxonomy";

// biome-ignore lint/suspicious/noExplicitAny: a test's synthetic site answer is whatever subset its page reads.
type Site = Record<string, any>;

const unknownTime = (meaning: "published" | "site_public") =>
  normalizeSourceTime(
    {
      meaning,
      raw: "",
      local_date: null,
      local_time: null,
      timezone: null,
      utc: null,
      precision: "unknown",
      basis: "本站尚未确认这个时间",
      condition_text: null,
    },
    { instantBasis: null, timezoneEvidence: null },
  );

const sitePublic = (at: string) =>
  normalizeSourceTime(
    {
      meaning: "site_public",
      raw: at,
      local_date: at.slice(0, 10),
      local_time: at.slice(11, -1),
      timezone: "UTC",
      utc: at,
      precision: "second",
      basis: "本站首次公开记录",
      condition_text: null,
    },
    { instantBasis: "explicit", timezoneEvidence: "本站数据库以UTC保存的首次公开时间" },
  );

const reading = (language: string) => ({
  mode: null,
  state: "guide_only" as const,
  guide_only_reason: "summary_only_permission" as const,
  completeness: "unavailable" as const,
  completed_blocks: 0,
  total_blocks: 0,
  blocks: [],
  next_cursor: null,
  attribution: "来源原文",
  limitation: "全文站外再分发未获许可，请到本站或原文阅读。",
  language,
  document_revision_id: "test",
  expression_id: "test",
  redistribution: "restricted" as const,
});

// biome-ignore lint/suspicious/noExplicitAny: mirrors v3-detail-reader.ts over the site's camelCase names.
const coverageItem = (item: any) => ({
  id: item.id,
  title: item.title,
  guide: item.summary ?? null,
  publisher: { id: item.source?.id ?? "source", name: item.source?.name ?? "", first_party: !!item.source?.firstParty },
  published_time: item.sourceTime ?? null,
  discovered_at: item.discoveredAt ?? item.timelineAt,
});

/** The v3 detail for a synthetic site detail; `now` stamps the envelope. */
export function v3FromSite(site: Site, now = new Date()) {
  const body = site.body ?? null;
  const original = site.links?.original ?? "https://source.invalid/";
  const publishers = site.attribution?.publishers?.length ? site.attribution.publishers : [{ name: site.source.name, url: original }];
  const group = site.group ?? null;
  const post = site.x ?? null;
  return V3ItemDetail.parse({
    id: site.id,
    revision: site.revision ?? 1,
    content_kind: "news",
    title: site.title,
    original_title: site.originalTitle ?? site.title,
    guide: site.summary ?? "",
    reason: site.reason ?? null,
    category: site.category ? { code: site.category, label: (CATEGORY_LABELS as Record<string, string>)[site.category] ?? site.category } : null,
    jurisdictions: [],
    places: null,
    minerals: [],
    publisher: { id: site.source?.id ?? "source", name: site.source.name },
    source_id: site.source?.id ?? "source",
    original_url: original,
    insecure_transport: original.startsWith("http:"),
    attributions: publishers,
    published_time: site.sourceTime ?? unknownTime("published"),
    updated_time: null,
    first_public_at: site.firstPublicAt ? sitePublic(site.firstPublicAt) : unknownTime("site_public"),
    first_public_basis: site.firstPublicAt ? "live" : "unknown",
    reading_status:
      site.readingMode === "summary-only"
        ? "summary_only"
        : body?.zh && body.complete
          ? body.zhKind === "translation"
            ? "full_translation"
            : "source_original"
          : body?.zh || site.readingState === "pending"
            ? "translating"
            : "guide_only",
    event_ids: site.story ? [site.story.publicId] : [],
    story_id: site.story?.publicId ?? null,
    thread_id: null,
    featured: !!site.selected,
    score: site.score === null || site.score === undefined ? null : Math.round(site.score * 10) / 10,
    independent_source_count: group ? group.additionalSourceCount + 1 : 1,
    ai_label: site.manualRevisionLabel ? "ai_assisted_human_edited" : "ai_generated",
    license_note: site.attribution?.notice ?? site.attribution?.license?.name ?? null,
    content_version: "test",
    generated_at: now.toISOString(),
    times: site.sourceTime ? [site.sourceTime] : [],
    reading_zh: reading("zh"),
    reading_original: body?.original || body?.zhKind === "translation" ? reading(site.language ?? "en") : null,
    // biome-ignore lint/suspicious/noExplicitAny: the site's company context as the test wrote it.
    company_notes: (site.companyContext ?? []).map((company: any) => ({
      name_zh: company.name || null,
      original_name: company.originalName ?? company.name,
      description: company.description ?? null,
      sources: company.sources ?? [],
    })),
    // biome-ignore lint/suspicious/noExplicitAny: the site's related policies as the test wrote them.
    related_policies: (site.relatedPolicies ?? []).map((policy: any) => ({
      id: policy.id,
      title: policy.title,
      jurisdiction: policy.jurisdiction ?? null,
      document_number: policy.documentNumber ?? null,
    })),
    notice: site.attribution?.notice ?? null,
    ai_metadata: { provider: "AI矿策", content_id: site.id },
    author: site.author ?? null,
    tags: site.tags ?? [],
    license: site.attribution?.license ?? null,
    legal_url: site.attribution?.legalUrl ?? null,
    reading_page: {
      state: site.readingState ?? null,
      mode: site.readingMode === "summary-only" ? "summary_only" : "full",
      // A Chinese reading answer leaves the original out; a translation always has one.
      body: body
        ? { zh: !!body.zh, original: !!body.original || body.zhKind === "translation", zh_kind: body.zhKind ?? null, complete: !!body.complete }
        : null,
      quote_translated: !!post?.quoted?.translation,
    },
    english: site.english ?? null,
    // The stand-in takes the site summary as the guide, so it never has a source excerpt of its own.
    source_excerpt: null,
    indexable: site.indexable ?? true,
    discovered_at: site.discoveredAt,
    manual_revision_label: site.manualRevisionLabel ?? null,
    social_post: post
      ? {
          author_name: post.authorName,
          handle: post.handle,
          avatar_url: post.avatarUrl ?? null,
          avatar_srcset: post.avatarSrcSet ?? null,
          // biome-ignore lint/suspicious/noExplicitAny: the post's media as the test wrote them.
          media: (post.media ?? []).map((m: any) => ({
            kind: m.kind,
            url: m.url,
            full_url: m.fullUrl ?? null,
            width: m.width ?? null,
            height: m.height ?? null,
            alt: m.alt ?? null,
            poster: m.poster ?? null,
            srcset: m.srcSet ?? null,
          })),
          quoted: post.quoted ? { author_name: post.quoted.authorName, handle: post.quoted.handle, url: post.quoted.url } : null,
        }
      : null,
    story: site.story ? { id: site.story.publicId, title: site.story.title } : null,
    // biome-ignore lint/suspicious/noExplicitAny: the site's related stories as the test wrote them.
    related_stories: (site.relatedStories ?? []).map((story: any) => ({ id: story.publicId, title: story.title })),
    coverage: site.eventCoverage
      ? {
          representative: coverageItem(site.eventCoverage.representative),
          latest: coverageItem(site.eventCoverage.latest),
          report_count: site.eventCoverage.reportCount,
        }
      : null,
    fact_group: group
      ? {
          id: group.factId,
          story: group.story ? { id: group.story.publicId, title: group.story.title } : null,
          additional_source_count: group.additionalSourceCount,
          report_count: group.reportCount,
          development_count: group.developmentCount ?? 0,
          latest_development: group.latestDevelopment
            ? { id: group.latestDevelopment.factId, title: group.latestDevelopment.title, at: group.latestDevelopment.at }
            : null,
        }
      : null,
    report_group: site.reportGroup
      ? {
          id: site.reportGroup.id,
          member_ids: site.reportGroup.memberIds,
          report_count: site.reportGroup.reportCount,
          additional_source_count: site.reportGroup.additionalSourceCount,
        }
      : null,
  });
}

// ── The list reads (TASK-0907): a site list card as v3 lists it (packages/backend/src/publication/v3-lists.ts v3ListCard).

const MINERAL_SET = new Set(MINERAL_TAGS as readonly string[]);

/** A site feed card's report as a v3 list item. */
// biome-ignore lint/suspicious/noExplicitAny: a test's synthetic card is whatever subset its page reads.
export function v3ListItemFromSite(item: any) {
  const x = item.x ?? null;
  const tags: string[] = item.tags ?? [];
  return {
    id: item.id,
    title: item.title,
    guide: item.summary ?? null,
    reason: item.reason ?? null,
    category: item.category ? { code: item.category, label: (CATEGORY_LABELS as Record<string, string>)[item.category] ?? item.category } : null,
    tags,
    minerals: (MINERAL_TAGS as readonly string[]).filter((m) => MINERAL_SET.has(m) && tags.includes(m)).map((m) => ({ code: m, label: m })),
    publisher_name: item.source.name,
    published_time: item.sourceTime ?? null,
    first_public_at: item.firstPublicAt ?? null,
    timeline_at: item.timelineAt,
    featured: !!item.selected,
    score: item.score === null || item.score === undefined ? null : Math.round(item.score * 10) / 10,
    attribution: item.attribution
      ? {
          publishers: item.attribution.publishers,
          license: item.attribution.license ?? null,
          notice: item.attribution.notice ?? null,
          legal_url: item.attribution.legalUrl ?? null,
        }
      : null,
    social_post: x
      ? {
          author_name: x.authorName,
          handle: x.handle,
          avatar_url: x.avatarUrl ?? null,
          avatar_srcset: x.avatarSrcSet ?? null,
          // biome-ignore lint/suspicious/noExplicitAny: the post's media as the test wrote them.
          media: (x.media ?? []).map((m: any) => ({
            kind: m.kind,
            url: m.url,
            full_url: m.fullUrl ?? null,
            width: m.width ?? null,
            height: m.height ?? null,
            alt: m.alt ?? null,
            poster: m.poster ?? null,
            srcset: m.srcSet ?? null,
          })),
          quoted: x.quoted ? { author_name: x.quoted.authorName, handle: x.quoted.handle } : null,
        }
      : null,
    english: item.english ?? null,
    ai_label: item.manualRevisionLabel ? "ai_assisted_human_edited" : "ai_generated",
  };
}

// biome-ignore lint/suspicious/noExplicitAny: a test's synthetic card is whatever subset its page reads.
export function v3ListCardFromSite(card: any) {
  const group = card.group ?? null,
    reportGroup = card.reportGroup ?? null,
    progress = card.storyProgress ?? null;
  return {
    key: card.key,
    anchor_at: card.anchorAt,
    item: v3ListItemFromSite(card.item),
    fact_group: group
      ? {
          id: group.factId,
          member_ids: group.memberIds ?? null,
          story: group.story ? { id: group.story.publicId, title: group.story.title } : null,
          additional_source_count: group.additionalSourceCount,
          report_count: group.reportCount,
          development_count: group.developmentCount,
          latest_development: group.latestDevelopment
            ? { id: group.latestDevelopment.factId, title: group.latestDevelopment.title, at: group.latestDevelopment.at }
            : null,
        }
      : null,
    report_group: reportGroup
      ? {
          id: reportGroup.id,
          member_ids: reportGroup.memberIds,
          report_count: reportGroup.reportCount,
          additional_source_count: reportGroup.additionalSourceCount,
        }
      : null,
    story_progress: progress
      ? {
          story: { id: progress.story.publicId, title: progress.story.title },
          development_count: progress.developmentCount,
          position: progress.position,
          previous: progress.previous ?? null,
          latest: progress.latest ?? null,
          background_count: progress.backgroundCount ?? 0,
        }
      : null,
  };
}

/** The v3 timeline for a synthetic site timeline; `featuredStarted` answers for an empty unfiltered first page. */
export function v3TimelineFromSite(site: Site, featuredStarted: boolean | null = null, now = new Date()) {
  return V3Timeline.parse({
    content_version: "test",
    generated_at: site.generatedAt ?? now.toISOString(),
    cards: (site.cards ?? []).map(v3ListCardFromSite),
    next_cursor: site.nextCursor ?? null,
    refresh_at: site.refreshAt ?? null,
    day_counts: site.dayCounts ?? {},
    featured_started: (site.cards ?? []).length === 0 ? featuredStarted : null,
  });
}

/** The v3 feed for a synthetic site pool page. */
export function v3FeedFromSite(site: Site, now = new Date()) {
  return V3Feed.parse({
    content_version: "test",
    generated_at: site.generatedAt ?? now.toISOString(),
    cards: (site.cards ?? []).map(v3ListCardFromSite),
    page: site.page ?? 1,
    page_count: site.pageCount ?? 1,
    total: site.total ?? (site.cards ?? []).length,
    today_count: site.todayCount ?? 0,
    report_total: site.reportTotal ?? null,
    facets: site.facets ?? null,
    freshness: site.freshness ?? now.toISOString(),
  });
}

// ── An event (TASK-1043): a site story detail as v3 answers it (packages/backend/src/publication/v3-stories.ts).
// tests/public-v3-stories.test.ts holds this to the real mapping, except what the backend reads out of the reports'
// words: the day a milestone names, which a test states as `day` when its page needs one, and the report a change rests
// on, here simply the first that gives the new value word for word.

/** The v3 event for a synthetic site story; a report the test left without an original gets an address that leads nowhere. */
export function v3StoryFromSite(site: Site, now = new Date()) {
  const timeline: Site[] = site.timeline ?? [];
  const latest = site.latestAt ?? now.toISOString();
  const developments = ((site.developments ?? []) as Site[])
    .map((step) => ({ ...step, day: occurrenceDay(step.occurredAt ?? null, step.firstReportAt ?? latest) }) as Site)
    .sort((a, b) => b.day.localeCompare(a.day));
  const officials: Site[] = site.officialReports ?? timeline.filter((r) => r.source?.firstParty),
    earlierOfficials = officials.filter((r) => !timeline.some((other) => other.id === r.id));
  const states = (value: string) => [...timeline, ...earlierOfficials].reverse().find((r) => `${r.title} ${r.summary ?? ""}`.includes(value))?.id ?? null;
  // biome-ignore lint/suspicious/noExplicitAny: the site's reports as the test wrote them.
  const report = (r: any) => ({
    id: r.id,
    title: r.title,
    summary: r.summary ?? null,
    publisher: { id: r.source?.id ?? "source", name: r.source?.name ?? "", first_party: !!r.source?.firstParty },
    at: r.publishedAt ?? r.timelineAt ?? latest,
    published_time: r.sourceTime ?? null,
    featured: !!r.selected,
    fact_id: r.factId ?? null,
    original_url: r.originalUrl ?? r.links?.original ?? "https://source.invalid/",
  });
  return V3Story.parse({
    content_version: "test",
    generated_at: now.toISOString(),
    id: site.publicId,
    title: site.title,
    summary: site.digest ?? site.summary ?? null,
    // What older v3 clients read; the page does not.
    events: [],
    timeline: [],
    sources: [],
    status: site.status ?? "active",
    latest: (developments.length > 1 ? null : site.latest) ?? developments[0]?.title ?? null,
    report_count: site.reportCount ?? timeline.length,
    source_count: site.sourceCount ?? new Set(timeline.map((r) => r.source?.name)).size,
    official_count: site.officialCount ?? officials.length,
    first_report_at: site.firstReportAt ?? latest,
    latest_at: latest,
    // biome-ignore lint/suspicious/noExplicitAny: the site's changes as the test wrote them.
    key_changes: (site.keyChanges ?? []).map((change: any) => ({ ...change, report_id: states(change.after) })),
    // biome-ignore lint/suspicious/noExplicitAny: the site's milestones as the test wrote them.
    next: (site.next ?? []).map((next: any) => ({ what: next.what, when: next.when, day: next.day ?? null })),
    summary_kind: site.digest ? "digest" : site.summary ? "stated" : null,
    summary_updated_at: site.digest ? (site.digestUpdatedAt ?? null) : null,
    excerpt: site.excerpt ? { text: site.excerpt.text, publisher_name: site.excerpt.sourceName } : null,
    developments: developments.map((step) => ({
      fact_id: step.factId,
      title: step.title,
      day: step.day,
      occurred_at: step.occurredAt ?? null,
      first_report_at: step.firstReportAt ?? latest,
      // A test that says nothing of it: the site had the step when it was first reported.
      first_public_at: step.firstPublicAt === undefined ? (step.firstReportAt ?? latest) : step.firstPublicAt,
      report_count: step.reportCount ?? 1,
      representative_id: step.representative.id,
    })),
    reports: timeline.map(report),
    earlier_official_reports: earlierOfficials.map(report),
    // biome-ignore lint/suspicious/noExplicitAny: the site's background as the test wrote it.
    background: (site.background ?? []).map(({ relation, item }: any) => ({
      relation: relation === "SAME_OCCURRENCE" ? "same_occurrence" : "same_story",
      id: item.id,
      title: item.title,
      summary: item.summary ?? null,
      publisher_name: item.source.name,
      published_time: item.sourceTime ?? null,
      original_url: item.originalUrl,
    })),
    // biome-ignore lint/suspicious/noExplicitAny: the site's related events as the test wrote them.
    related: (site.related ?? []).map((other: any) => ({
      id: other.publicId,
      title: other.title,
      relation: other.relation ?? "related",
      latest_at: other.latestAt ?? null,
    })),
    activity: {
      outlets_48h: site.whyHot?.participants48h ?? 0,
      new_outlets_6h: site.whyHot?.newParticipants6h ?? 0,
      reports_24h: site.whyHot?.recentReports24h ?? 0,
      observation_complete: site.whyHot?.observationComplete ?? true,
      hot_rank: site.whyHot?.rank ?? null,
    },
  });
}

type StoryPage = z.infer<typeof V3Story>;
const STEPS_LISTED = 12;
/** The event as an answer for several of them gives it: the newest of its steps, and the first when it is not among them. */
export function v3StoryCard(story: StoryPage): z.infer<typeof V3StoryCard> {
  const { id, title, status, latest, report_count, source_count, official_count, first_report_at, latest_at, next } = story;
  const steps = story.developments.map(({ representative_id: _report, ...step }) => step);
  return V3StoryCard.parse({
    ...{ id, title, status, latest, report_count, source_count, official_count, first_report_at, latest_at, next },
    key_changes: story.key_changes.map(({ report_id: _report, ...change }) => change),
    development_count: steps.length,
    developments: steps.slice(0, STEPS_LISTED),
    first_development: steps.length > STEPS_LISTED ? steps.at(-1)! : null,
  });
}

/** Several events at once (/api/v3/stories?ids=): `storyOf` gives the event an id stands for now, null for none. */
export function v3StoriesFrom(ids: string, storyOf: (id: string) => StoryPage | null, now = new Date()) {
  const asked = [...new Set(ids.split(","))].map((id) => ({ id, story: storyOf(id) }));
  const stories = new Map(asked.flatMap(({ story }) => (story ? [[story.id, story] as const] : [])));
  return V3Stories.parse({
    content_version: "test",
    generated_at: now.toISOString(),
    items: [...stories.values()].map(v3StoryCard),
    moved: asked.flatMap(({ id, story }) => (story && story.id !== id.toLowerCase() ? [{ from: id, to: story.id }] : [])),
    unavailable_ids: asked.flatMap(({ id, story }) => (story ? [] : [id])),
  });
}
