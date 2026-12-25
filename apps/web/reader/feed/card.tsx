// One report in a news list (TASK-0906), the old card's markup and words (app/features/feed/FeedItem.tsx, parts.tsx,
// StoryProgressLine.tsx), read from a public v3 list card; a post's pictures and quote are in post.tsx.
// Desktop (≥ 961px): a white card beside the time rail. Phones: a compact row with a divider and a short recommendation.
// A quoted post's text is not in v3 (it carries the source's redistribution permission): the page's loader reads it
// from the site's own answer for the few cards that quote a post, and passes it here.
import { memo } from "react";
import type { z } from "zod";
import type { V3ListCard } from "@amp/contracts/http/v3";
import { beijingDate, beijingTime, dateFormatFor, isDateOnlyInstant, NO_TIME } from "../../app/lib/format.ts";
import { markRead, useIsRead } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { Attribution, ScoreLabel, SelectedBadge } from "../item/parts.tsx";
import { KeepMark } from "../parts/keep.tsx";
import { PostAuthor } from "../item/post.tsx";
import { CATEGORY_EN, type ItemWords, tagLabel } from "../item/words.ts";
import { IntentLink, Link } from "../parts/link.tsx";
import { Icon } from "../shell/icons.tsx";
import { GroupDevelopments, GroupSources, type GroupFilters } from "./groups.tsx";
import { PostMedia, QuotedPost } from "./post.tsx";
import type { FeedWords } from "./words.ts";

export type Card = z.infer<typeof V3ListCard>;
export type ListItem = Card["item"];

/**
 * Whether only the day of a report is known. The anchor orders the site timeline; an explicit source instant can prove
 * that midnight is a real clock time.
 */
export const dayOnly = ({ anchor_at, item: { published_time: time } }: Pick<Card, "anchor_at" | "item">): boolean =>
  isDateOnlyInstant(anchor_at) && !(time?.utc && Date.parse(time.utc) === Date.parse(anchor_at) && time.precision !== "date");
/** Whether other reports are folded under a card: its reading group's, or its fact's. */
export const foldsReports = ({ fact_group: fact, report_group: group }: Pick<Card, "fact_group" | "report_group">): boolean =>
  group ? group.report_count > 1 : !!fact && (fact.additional_source_count > 0 || (fact.development_count <= 1 && fact.report_count > 1));

/** The credited publisher when there is exactly one and it is the source itself; null when the credit adds a name. */
export function soleCredit(item: ListItem) {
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

/** "事件进展 · 第 2 步，共 3 步 · 上一步：11月1日 下调指引": where a report sits on its story's line. */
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
  const dateOnly = dayOnly(card);
  const showSources = foldsReports(card);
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
            <KeepMark type="item" id={item.id} />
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
