// TASK-0797: the reader-page fields of /api/v3/items/:id, mapped one to one from the same detail read the old page's
// /api/site/items/:id?readingGroups=reports-v1 answer uses, so the rewritten page shows exactly what the old one shows.
// No new query: the detail and the reading group are the same reads; only the names change to v3's.
import type { ItemDetail, ItemSummary, ReportGroupInfo, XPostDetailView } from "@amp/contracts/site";

type Media = XPostDetailView["media"][number];
const media = (m: Media) => ({
  kind: m.kind,
  url: m.url,
  full_url: m.fullUrl ?? null,
  width: m.width,
  height: m.height,
  alt: m.alt,
  poster: m.poster,
  srcset: m.srcSet ?? null,
});

export function v3SocialPost(post: XPostDetailView | null | undefined) {
  if (!post) return null;
  return {
    author_name: post.authorName,
    handle: post.handle,
    avatar_url: post.avatarUrl,
    avatar_srcset: post.avatarSrcSet ?? null,
    media: post.media.map(media),
    // The quoted text and its translation stay in the reading blocks (postQuoteHtml), which are emptied when the
    // source does not allow redistribution; repeating them here would publish restricted text (Codex #670).
    quoted: post.quoted ? { author_name: post.quoted.authorName, handle: post.quoted.handle, url: post.quoted.url } : null,
  };
}

const coverageItem = (item: ItemSummary) => ({
  id: item.id,
  title: item.title,
  guide: item.summary,
  publisher: { id: item.source.id, name: item.source.name, first_party: !!item.source.firstParty },
  published_time: item.sourceTime ?? null,
  discovered_at: item.discoveredAt,
});

/**
 * `machineSummary` is the report's own guide (publications.summary). Without one, the website detail's summary is the
 * source excerpt it falls back to under the source's site full-text permission (ITEM_COLUMNS), which the page shows
 * as the source's words (TASK-0911).
 */
export function v3ReaderFields(item: ItemDetail, reportGroup: ReportGroupInfo | null, machineSummary: string | null) {
  const group = item.group;
  return {
    author: item.author,
    tags: item.tags,
    license: item.attribution?.license ?? null,
    legal_url: item.attribution?.legalUrl ?? null,
    reading_page: {
      state: item.readingState ?? null,
      mode: item.readingMode === "summary-only" ? ("summary_only" as const) : ("full" as const),
      body: item.body ? { zh: !!item.body.zh, original: !!item.body.original, zh_kind: item.body.zhKind, complete: item.body.complete } : null,
      quote_translated: !!item.x?.quoted?.translation,
    },
    english: item.english ?? null,
    source_excerpt: machineSummary ? null : item.summary || null,
    indexable: item.indexable,
    discovered_at: item.discoveredAt,
    manual_revision_label: item.manualRevisionLabel ?? null,
    social_post: v3SocialPost(item.x),
    story: item.story ? { id: item.story.publicId, title: item.story.title } : null,
    related_stories: item.relatedStories.map((story) => ({ id: story.publicId, title: story.title })),
    coverage: item.eventCoverage
      ? {
          representative: coverageItem(item.eventCoverage.representative),
          latest: coverageItem(item.eventCoverage.latest),
          report_count: item.eventCoverage.reportCount,
        }
      : null,
    fact_group: group
      ? {
          id: group.factId,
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
  };
}
