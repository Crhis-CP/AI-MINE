// The hotspot board above 全部动态 (TASK-0906): one folded event per row, and its heat when it is a positive number.
// Heat and trend are the site's web form only (AC-OUT-22): the page reads them from /api/site/hot, never from v3.
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { Link } from "../parts/link.tsx";
import { Icon } from "../shell/icons.tsx";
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
  if (trend === "new") return <span className="rounded-full bg-accent-soft px-1.5 text-[13px] font-semibold leading-[18px] text-accent">{words.hotNew}</span>;
  if (trend === "unknown") return null; // sources behind on collection: no comparison to show
  return <Icon name="minus" size={14} strokeWidth={2.2} className="text-ink-4" aria-label={words.hotFlat} aria-hidden={undefined} />;
}

export function HotTopics({ entries, words, locale }: { entries: HotEntry[]; words: FeedWords; locale: Locale }) {
  return (
    <section
      aria-labelledby="hot-topics"
      className="card relative mb-6 overflow-hidden bg-[radial-gradient(120%_90%_at_100%_0%,var(--hot-soft),transparent_55%)] px-4 pb-2 pt-2 lg:px-5"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="hot-topics" className="flex items-center gap-2 text-[17px] font-bold leading-6 text-ink">
          <span className="size-2 rounded-full bg-hot" aria-hidden="true" />
          {words.hotTitle}
        </h2>
        <Link to={localizedPath("/hot", locale)} className="inline-flex min-h-11 items-center gap-1 text-[15px] text-ink-3 hover:text-accent">
          {words.hotFull} <Icon name="chevronRight" size={16} />
        </Link>
      </div>
      <ol lang={locale === "en" ? "zh-CN" : undefined}>
        {entries.slice(0, 5).map((e, i) => (
          <li key={e.storyId ?? e.itemId ?? e.rank} data-glide={`hot ${e.storyId ?? e.itemId ?? e.rank}`}>
            <Link
              to={localizedPath(hotPath(e), locale)}
              className="press-row group -mx-2 grid min-h-11 grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-tile px-2 py-2 hover:bg-bg-sunk/70 sm:grid-cols-[20px_minmax(0,1fr)_64px_20px] sm:gap-x-4 dark:hover:bg-bg-muted/40"
            >
              <span className={`num text-center text-[17px] font-bold leading-none ${rankColor(i)}`}>{e.rank}</span>
              <span className="line-clamp-2 text-[15px] font-semibold leading-[22px] text-ink transition-colors group-hover:text-accent lg:line-clamp-1">
                {e.title}
              </span>
              <span className="flex items-center justify-end gap-2.5 sm:contents">
                {Number.isFinite(e.heat) && e.heat > 0 ? (
                  <span className="whitespace-nowrap text-right text-[13px] text-ink-4" title={words.heatIndex} lang={locale}>
                    <span className="num text-[15px] font-semibold text-ink-2">{Math.round(e.heat)}</span> {words.heat}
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
        ))}
      </ol>
    </section>
  );
}
