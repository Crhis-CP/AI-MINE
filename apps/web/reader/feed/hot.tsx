// The hotspot board above a news list (TASK-0906), the old board's markup and words (app/features/feed/HotTopics.tsx):
// one folded event per row, heat when it is a positive number, and an honest empty state when nothing qualifies.
// Heat and trend are the site's web form only (AC-OUT-22): the page reads them from /api/site/hot, never from v3.
import { Link } from "react-router";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import type { Card } from "./card.tsx";
import { EmptyState } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

export type HotEntry = {
  rank: number;
  title: string;
  heat: number;
  trend: "up" | "down" | "flat" | "new" | "unknown";
  storyId: string | null;
  itemId: string | null;
};

/** As on the ranking: the first three in the ranking's colours. */
export const rankColor = (place: number): string => ["text-rank-1", "text-rank-2", "text-rank-3"][place] ?? "text-rank-rest";

/** Where an entry leads (a Chinese site path). */
export function hotPath(e: HotEntry): string {
  return e.storyId ? `/story/${e.storyId}` : e.itemId ? `/items/${e.itemId}` : "/hot";
}

/** Where the heat is heading, as a small arrow (a "新" mark for a story new to the ranking). */
export function TrendMark({ trend, words }: { trend: HotEntry["trend"]; words: FeedWords }) {
  if (trend === "up") return <Icon name="trendUp" size={14} strokeWidth={2.2} className="text-hot" aria-label={words.hotUp} aria-hidden={undefined} />;
  if (trend === "down") return <Icon name="trendDown" size={14} strokeWidth={2.2} className="text-ink-4" aria-label={words.hotDown} aria-hidden={undefined} />;
  if (trend === "new") return <span className="rounded-full bg-accent-soft px-1.5 text-[11.5px] font-semibold leading-4 text-accent">{words.hotNew}</span>;
  if (trend === "unknown") return null; // sources behind on collection: no comparison to show
  return <Icon name="minus" size={14} strokeWidth={2.2} className="text-ink-4" aria-label={words.hotFlat} aria-hidden={undefined} />;
}

/** The representative source already on this page's card, plus how many other outlets folded under it. */
function sourcesUnder(entry: HotEntry, cards: Card[] | undefined, words: FeedWords): string | null {
  const card = cards?.find(
    (c) =>
      (entry.itemId != null && (c.item.id === entry.itemId || c.report_group?.member_ids.includes(entry.itemId))) ||
      (entry.storyId != null && c.fact_group?.story?.id === entry.storyId),
  );
  if (!card?.item.publisher_name) return null;
  const group = card.report_group ?? card.fact_group;
  const others = group && group.report_count > 1 ? group.additional_source_count : 0;
  return others > 0 ? fill(words.hotOthers, { source: card.item.publisher_name, count: others }) : card.item.publisher_name;
}

export function HotTopics({ entries, cards, words, locale }: { entries: HotEntry[]; cards?: Card[]; words: FeedWords; locale: Locale }) {
  const contentLang = locale === "en" ? "zh-CN" : undefined;
  return (
    <section
      aria-labelledby="hot-topics"
      className="card relative mb-6 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-4 pb-2 pt-3.5 lg:px-5"
    >
      <div className="mb-1 flex items-center justify-between">
        <h2 id="hot-topics" className="flex items-center gap-2 text-[15px] font-semibold text-ink">
          <span className="relative flex size-2" aria-hidden="true">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-hot opacity-40" />
            <span className="relative inline-flex size-2 rounded-full bg-hot" />
          </span>
          {words.hotTitle}
        </h2>
        <Link to={localizedPath("/hot", locale)} className="group inline-flex items-center gap-1 text-[13.5px] text-ink-3 transition-colors hover:text-accent">
          {words.hotFull} <Icon name="arrowRight" size={13} className="transition-transform duration-200 group-hover:translate-x-0.5" />
        </Link>
      </div>
      {entries.length === 0 ? (
        <EmptyState title={words.hotEmptyTitle}>{words.hotEmpty}</EmptyState>
      ) : (
        <ol>
          {entries.slice(0, 5).map((e, i) => {
            const sources = sourcesUnder(e, cards, words);
            return (
              <li key={e.rank} lang={contentLang}>
                <Link
                  to={localizedPath(hotPath(e), locale)}
                  className="group -mx-2 grid grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-tile px-2 py-2 transition-colors hover:bg-bg-sunk/70 sm:grid-cols-[20px_minmax(0,1fr)_64px_20px] sm:gap-x-4 dark:hover:bg-bg-muted/40"
                >
                  <span className={`num text-center leading-none ${rankColor(i)} ${i < 3 ? "text-[16px] font-black" : "text-[15px] font-bold"}`}>{e.rank}</span>
                  <span className="min-w-0">
                    <span className="line-clamp-2 block text-[15px] font-semibold leading-[1.5] text-ink transition-colors group-hover:text-accent lg:line-clamp-1">
                      {e.title}
                    </span>
                    {sources && <span className="mt-0.5 block truncate text-[13px] leading-snug text-ink-4">{sources}</span>}
                  </span>
                  <span className="flex items-center justify-end gap-2.5 sm:contents">
                    {Number.isFinite(e.heat) && e.heat > 0 ? (
                      <span className="whitespace-nowrap text-right text-[13.5px] text-ink-4" title={words.heatIndex}>
                        <span className="num text-[14.5px] font-semibold text-ink-2">{Math.round(e.heat)}</span> {words.heat}
                      </span>
                    ) : (
                      <span />
                    )}
                    <span className="flex w-5 justify-center">
                      <TrendMark trend={e.trend} words={words} />
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
