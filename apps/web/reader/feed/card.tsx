// One report in a news list (TASK-0906), the old card's markup and words (app/features/feed/FeedItem.tsx, parts.tsx,
// StoryProgressLine.tsx; the compact post parts of app/features/item/OriginalPost.tsx), read from a public v3 list card.
// Desktop (≥ 961px): a white card beside the time rail. Phones: a compact row with a divider and a short recommendation.
// A quoted post's text is not in v3 (it carries the source's redistribution permission): the page's loader reads it
// from the site's own answer for the few cards that quote a post, and passes it here.
import { memo, useState } from "react";
import { Link } from "react-router";
import type { z } from "zod";
import type { V3ListCard } from "@amp/contracts/http/v3";
import { beijingDate, beijingTime, dateFormatFor, isDateOnlyInstant, NO_TIME } from "../../app/lib/format.ts";
import { markRead, useIsRead } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { ArticleBody } from "../item/ArticleBody.tsx";
import type { QuotedText } from "../item/body.ts";
import { Attribution, ScoreLabel, SelectedBadge, StarButton } from "../item/parts.tsx";
import { PostAuthor } from "../item/post.tsx";
import { CATEGORY_EN, type ItemWords, tagLabel } from "../item/words.ts";
import { Icon } from "../shell/icons.tsx";
import { GroupDevelopments, GroupSources, type GroupFilters } from "./groups.tsx";
import { IntentLink } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

export type Card = z.infer<typeof V3ListCard>;
export type ListItem = Card["item"];
type Post = NonNullable<ListItem["social_post"]>;

/** The credited publisher when there is exactly one and it is the source itself; null when the credit adds a name. */
function soleCredit(item: ListItem) {
  const publishers = item.attribution?.publishers ?? [];
  return publishers.length === 1 && publishers[0]!.name.trim() === item.publisher_name.trim() ? publishers[0]! : null;
}

/** The source's name; when the only credited publisher is the source, the name itself is the credit and its link. */
function SourceLine({ item }: { item: ListItem }) {
  const credit = soleCredit(item);
  if (credit)
    return (
      <a href={credit.url} target="_blank" rel="noopener noreferrer" className="relative z-10 min-w-0 truncate hover:text-accent hover:underline text-ink-4">
        {item.publisher_name}
      </a>
    );
  return <span className="min-w-0 truncate text-ink-4">{item.publisher_name}</span>;
}

/** A category's name in the page's language. */
export function categoryName(code: string, label: string, locale: Locale): string {
  return locale === "en" ? (CATEGORY_EN[code] ?? label) : label;
}

/** "事件进展 · 第 2 次（共 3 次） · 上次：11月1日 下调指引": where a report sits on its story's line. */
function StoryProgressLine({ progress, words, locale }: { progress: NonNullable<Card["story_progress"]>; words: FeedWords; locale: Locale }) {
  const df = dateFormatFor(locale === "en");
  const day = (iso: string) => df.monthDay(beijingDate(iso));
  const single = progress.development_count <= 1;
  const step = single
    ? fill(words.backgroundCount, { count: progress.background_count })
    : fill(words.stepOf, { n: progress.position, count: progress.development_count });
  const other = progress.position > 1 ? progress.previous : progress.latest;
  return (
    <IntentLink
      to={localizedPath(`/story/${progress.story.id}`, locale)}
      className="group/progress relative z-10 mt-2.5 flex min-w-0 items-baseline gap-1.5 text-[14px] leading-relaxed"
      data-story-progress={progress.story.id}
    >
      <span className="shrink-0 font-medium text-accent">{single ? words.storyline : words.storyProgress}</span>
      <span className="shrink-0 text-ink-4">· {step}</span>
      {!single && other && (
        <span className="line-clamp-1 min-w-0 text-ink-3 transition-colors group-hover/progress:text-accent">
          · {progress.position > 1 ? words.previousStep : words.latestStep}
          <span className="num">{day(other.at)}</span> {other.title}
        </span>
      )}
      <Icon name="chevronRight" size={13} className="shrink-0 self-center text-ink-4" />
    </IntentLink>
  );
}

/** "最新进展 · 9月27日 01:21 · …": why a folded event card sits where it does. */
function LatestDevelopment({ group, words, locale }: { group: NonNullable<Card["fact_group"]>; words: FeedWords; locale: Locale }) {
  if (!group.latest_development || group.development_count <= 1) return null;
  return (
    <p className="relative z-10 mt-2.5 flex items-baseline gap-1.5 text-[14px] leading-relaxed">
      <span className="shrink-0 font-medium text-accent">{words.latestDevelopment}</span>
      <span className="num shrink-0 text-ink-4">{dateFormatFor(locale === "en").sourceMonthDayTime(group.latest_development.at)}</span>
      <span className="line-clamp-1 text-ink-3">{group.latest_development.title}</span>
    </p>
  );
}

// The existing image policy permits site resources; a public media URL does not create a proxy.
const localImage = (url: string | null | undefined): url is string => !!url && /^\/(?!\/)[^\\\s]*$/.test(url);
const localSrcSet = (value?: string | null) =>
  value
    ?.split(",")
    .filter((candidate) => localImage(candidate.trim().split(/\s+/)[0]))
    .join(",") || undefined;

/** Up to four of a post's pictures and videos; a missing one and every video lead to the article. */
function PostMedia({ media, href, words, itemWords }: { media: Post["media"]; href: string; words: FeedWords; itemWords: ItemWords }) {
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  if (!media.length) return null;
  const unique = [...new Map(media.map((entry) => [`${entry.kind}:${entry.url}`, entry])).values()];
  const shown = unique.slice(0, 4);
  return (
    <ArticleBody words={itemWords}>
      <div className={`relative z-10 mt-3 grid gap-2 ${shown.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
        {shown.map((entry) => {
          const preview = entry.poster ?? entry.url;
          const fallback = !localImage(preview) || failed[preview];
          const image = !fallback && (
            <img
              src={preview}
              srcSet={localSrcSet(entry.srcset)}
              data-full-src={entry.kind === "image" && localImage(entry.full_url) ? entry.full_url : undefined}
              width={entry.width ?? undefined}
              height={entry.height ?? undefined}
              alt={entry.alt ?? words.postImage}
              loading="lazy"
              decoding="async"
              // A picture that failed before the page came alive fired its error to no one: ask again, now that we listen.
              ref={(node) => {
                if (node?.complete && node.naturalWidth === 0) node.src = node.getAttribute("src") ?? "";
              }}
              onError={() => setFailed((current) => ({ ...current, [preview]: true }))}
              className="block w-full rounded-control object-cover h-28"
            />
          );
          return (
            <div key={`${entry.kind}:${entry.url}`} className="min-w-0 overflow-hidden rounded-control border border-line-soft bg-bg-sunk">
              {fallback || entry.kind === "video" ? (
                <a href={href} rel="noopener noreferrer" className="block text-[13px] leading-relaxed text-accent">
                  {image}
                  <span className="block px-3 py-2">{fallback ? words.mediaUnavailablePost : words.playVideo}</span>
                </a>
              ) : (
                image
              )}
            </div>
          );
        })}
      </div>
      {unique.length > shown.length && (
        <a href={href} className="relative z-10 mt-1 inline-block text-[12px] text-accent">
          {words.viewAll} {unique.length} {words.mediaItems}
        </a>
      )}
    </ArticleBody>
  );
}

/** The quoted post in two lines: who, and what (its AI translation when there is one). */
function QuotedPost({ quoted, text, words }: { quoted: NonNullable<Post["quoted"]>; text: QuotedText | null; words: FeedWords }) {
  const translated = !!text?.translation?.trim();
  return (
    <figure className="mt-3 min-w-0 rounded-control border border-line-soft px-3 py-2 text-[13px]">
      <figcaption className="flex flex-wrap items-baseline gap-x-1.5 text-[12px] text-ink-4">
        <span>{translated ? words.quoteTranslated : words.quoteOriginal}</span>
        <span className="break-words font-semibold text-ink-2">{quoted.author_name || `@${quoted.handle}`}</span>
        {quoted.author_name && quoted.handle && <span className="break-all">@{quoted.handle}</span>}
      </figcaption>
      {text && (
        <blockquote className="mt-1 whitespace-pre-line break-words leading-[1.75] text-ink-3 line-clamp-2">
          {translated ? text.translation : text.text}
        </blockquote>
      )}
    </figure>
  );
}

export const FeedCard = memo(function FeedCard({
  card,
  quoted,
  filters,
  showTags = false,
  read: readOverride,
  words,
  itemWords,
  locale,
}: {
  card: Card;
  /** The quoted post's text, read from the site's answer for a card that quotes one. */
  quoted?: QuotedText | null;
  /** The list's filters, which the group expansions keep; undefined: the groups read without filters. */
  filters?: GroupFilters;
  /** Category and tags under the text (全部动态, topics, search). */
  showTags?: boolean;
  /** Overrides whether the card reads as read (the timeline's "只看未读" shows every card as unread). */
  read?: boolean;
  words: FeedWords;
  itemWords: ItemWords;
  locale: Locale;
}) {
  const { item, fact_group: group, report_group: reportGroup, story_progress: storyProgress } = card;
  const at = card.anchor_at;
  // On the English interface a card shows the item's English title and summary when it has them (TASK-0595);
  // otherwise its Chinese copy, marked as Chinese.
  const english = locale === "en";
  const copy = english ? item.english : null;
  const title = copy?.title ?? item.title;
  const summary = copy?.summary ?? item.guide;
  const contentLang = english && !copy ? "zh-CN" : undefined;
  const reasonLang = copy ? "zh-CN" : undefined;
  const markedRead = useIsRead(item.id);
  const read = readOverride ?? markedRead;
  const time = item.published_time;
  const dateOnly = isDateOnlyInstant(at) && !(time?.utc && Date.parse(time.utc) === Date.parse(at) && time.precision !== "date");
  const showSources = reportGroup
    ? reportGroup.report_count > 1
    : !!group && (group.additional_source_count > 0 || (group.development_count <= 1 && group.report_count > 1));
  const showDevelopments = !!group?.story && group.development_count > 1;
  const tags = showTags ? item.tags.slice(0, 3) : [];
  const post = item.social_post;
  const href = localizedPath(`/items/${item.id}`, locale);
  const credit = item.attribution
    ? { publishers: item.attribution.publishers, license: item.attribution.license, notice: item.attribution.notice, legalUrl: item.attribution.legal_url }
    : null;

  return (
    <article
      lang={contentLang}
      className="relative min-w-0 lg:card lg:card-hover lg:px-[18px] lg:pb-[14px] lg:pt-[15px]"
      data-item-id={item.id}
      data-member-ids={JSON.stringify(reportGroup?.member_ids ?? group?.member_ids ?? [])}
    >
      <header className="flex min-h-[18px] items-center gap-2 text-[13.5px] leading-[18px] text-ink-4">
        <SourceLine item={item} />
        <time
          dateTime={dateOnly ? beijingDate(at) : at}
          title={dateOnly ? words.dateArchive : words.siteTimeline}
          className="mono shrink-0 text-[13px] lg:hidden"
        >
          · {dateOnly ? NO_TIME : beijingTime(at)}
        </time>
        {read && <span className="shrink-0 text-[12px] text-ink-4">{words.read}</span>}
        {item.featured && (
          <span className="hidden lg:inline-flex">
            <SelectedBadge words={itemWords} />
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
          <span className="hidden lg:inline-flex">
            <ScoreLabel score={item.score} words={itemWords} />
          </span>
          <span className="lg:hidden">
            <ScoreLabel score={item.score} words={itemWords} compact />
          </span>
          <span className="-my-1 inline-flex">
            <StarButton id={item.id} words={itemWords} />
          </span>
        </span>
      </header>
      {post && <PostAuthor post={post} words={itemWords} />}

      <h3 className={`mt-2 line-clamp-2 text-[17px] font-bold leading-[1.55] lg:line-clamp-none lg:font-[650] ${read ? "text-ink-3" : "text-ink"}`}>
        <IntentLink onClick={() => markRead(item.id)} to={href} className="feed-title after:absolute after:inset-0 after:content-['']">
          {title}
        </IntentLink>
      </h3>
      <Attribution value={credit} publishers={!soleCredit(item)} words={itemWords} />
      {summary && <p className="mt-1.5 line-clamp-2 text-[15.5px] leading-[1.75] text-ink-3 lg:mt-2 lg:line-clamp-3 lg:text-[16px]">{summary}</p>}
      {post && <PostMedia key={item.id} media={post.media} href={href} words={words} itemWords={itemWords} />}
      {post?.quoted && <QuotedPost quoted={post.quoted} text={quoted ?? null} words={words} />}

      {(tags.length > 0 || (showTags && item.category)) && (
        <div className="relative z-10 mt-2 hidden flex-wrap gap-x-2.5 gap-y-1 text-[13px] text-ink-4 lg:flex">
          {showTags && item.category && (
            <Link to={localizedPath(`/all?category=${item.category.code}`, locale)} className="hover:text-accent">
              {categoryName(item.category.code, item.category.label, locale)}
            </Link>
          )}
          {tags.map((t) => (
            <Link key={t} to={localizedPath(`/all?tag=${encodeURIComponent(t)}`, locale)} className="hover:text-accent">
              #{tagLabel(t, locale)}
            </Link>
          ))}
        </div>
      )}

      {storyProgress ? (
        <StoryProgressLine progress={storyProgress} words={words} locale={locale} />
      ) : (
        group && <LatestDevelopment group={group} words={words} locale={locale} />
      )}
      {(showSources || showDevelopments) && (
        <div className="mt-2 flex flex-wrap items-start gap-x-4 gap-y-1">
          {showSources && <GroupSources card={card} filters={filters} words={words} locale={locale} />}
          {showDevelopments && <GroupDevelopments card={card} filters={filters} words={words} locale={locale} />}
        </div>
      )}

      {item.reason && (
        <div className="mt-2.5 lg:mt-3 lg:border-t lg:border-line-soft lg:bg-transparent lg:px-0 lg:pb-0 lg:pt-3 lg:dark:bg-transparent">
          <p className="line-clamp-1 text-[14px] leading-[1.65] text-ink-3 lg:line-clamp-none lg:leading-[1.75] lg:text-note">
            {words.reason}
            <span lang={reasonLang}>{item.reason}</span>
          </p>
        </div>
      )}
    </article>
  );
});
