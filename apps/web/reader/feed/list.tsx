// The page of news every list under conditions shows: 全部动态 and a topic's. How many there are and in which order, the
// cards by day, the other pages, and what is said where there are none. `base` is the list's own Chinese site path.
import { type ReactNode, useRef } from "react";
import { useSearchParams } from "react-router";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { cardWords } from "../item/card-words.ts";
import { useAsked } from "../lib/asked.ts";
import { useUnanswered } from "../lib/last-read.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { toFilters } from "../parts/filters.tsx";
import { Link } from "../parts/link.tsx";
import { Said } from "../parts/said.tsx";
import { hrefWith, pagePath, withoutFilters } from "./address.ts";
import { DayList, Pagination } from "./days.tsx";
import { isNarrowed, SourceDateFields } from "./filters.tsx";
import type { FeedFault, FeedFilters, readFeed } from "./reads.server.ts";
import { PillTabs } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

type Read = Awaited<ReturnType<typeof readFeed>> & { filters: FeedFilters };

/** The way out of everything that narrows the list. */
function ClearFilters({ base, words, locale }: { base: string; words: FeedWords; locale: Locale }) {
  const { params } = useAsked();
  return (
    <Link to={localizedPath(withoutFilters(base, params), locale)} onClick={toFilters} className={TEXT_BUTTON}>
      {words.clearAll}
    </Link>
  );
}

export function FeedList({
  base,
  read,
  topic,
  none,
  wider,
  elsewhere,
  words,
  locale,
}: {
  base: string;
  read: Read;
  topic?: string;
  /** What is said of a list with nothing in it that nothing narrows. */
  none?: { title: string; way: ReactNode };
  /** Where what was searched for may be found when it is not here. */
  wider?: ReactNode;
  /** Beside the news, a search found something. */
  elsewhere?: boolean;
  words: FeedWords;
  locale: Locale;
}) {
  const { feed, quoted, inText, filters: f } = read;
  const [params] = useSearchParams();
  const { params: asked } = useAsked();
  const list = useRef<HTMLDivElement>(null);
  const narrowed = isNarrowed(params);
  const unanswered = useUnanswered();
  const { selected, ...conditions } = f;
  const tab = inText ? "relevance" : f.tab;
  /** The address with the reading the page took by itself, for what goes on from it. */
  const shown = new URLSearchParams(params);
  if (inText) shown.set("tab", tab);
  const noSuchPage = feed.page > Math.max(1, feed.page_count);
  return (
    <>
      <div ref={list} className="scroll-mt-12 lg:scroll-mt-0">
        {(f.q || narrowed || selected) && feed.cards.length > 0 && (
          <div
            className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[15px] leading-[22px] text-ink-3 ${f.q ? "my-2 min-h-11" : "mb-2 mt-1"}`}
          >
            {inText ? (
              <p>{words.onlyInText}</p>
            ) : (
              f.q && (
                <PillTabs
                  size="lg"
                  layoutId="search-sort"
                  label={words.searchSort}
                  active={f.tab}
                  locale={locale}
                  words={words}
                  items={[
                    { key: "time", label: words.latest, to: hrefWith(base, asked, { tab: null }) },
                    { key: "relevance", label: words.mostRelevant, to: hrefWith(base, asked, { tab: "relevance" }) },
                  ]}
                />
              )
            )}
            {/* How many another choice found says nothing about this one. */}
            {!unanswered && <span className="num">{fill(words.foundCount, { count: feed.total })}</span>}
          </div>
        )}
        {feed.cards.length > 0 ? (
          <DayList
            cards={feed.cards}
            quoted={quoted}
            filters={{ ...conditions, tab, topic, featured: selected ? "true" : null }}
            todayCount={f.q ? null : feed.today_count}
            words={words}
            itemWords={cardWords(locale)}
            locale={locale}
          />
        ) : noSuchPage ? (
          <Said
            title={words.noSuchPage}
            action={
              <Link to={localizedPath(pagePath(base, params, 1), locale)} className={TEXT_BUTTON}>
                {words.firstPage}
              </Link>
            }
          >
            {null}
          </Said>
        ) : f.q || narrowed || !none ? (
          <Said
            title={f.q ? fill(elsewhere ? words.noNewsFound : words.noneFound, { q: f.q }) : words.noneHere}
            action={
              (narrowed || (f.q && wider)) && (
                <>
                  {narrowed && <ClearFilters base={base} words={words} locale={locale} />}
                  {f.q && wider}
                </>
              )
            }
          >
            {f.q && words.otherWords}
          </Said>
        ) : (
          <Said title={none.title} action={none.way}>
            {null}
          </Said>
        )}
      </div>
      {!noSuchPage && (
        <Pagination page={feed.page} pageCount={feed.page_count} href={(page) => pagePath(base, shown, page)} list={list} words={words} locale={locale} />
      )}
    </>
  );
}

/** In place of the list where the days it is asked for are none: what is wrong with them, and the fields to put it right. */
export function NoSuchDays({ base, fault, words, locale }: { base: string; fault: FeedFault; words: FeedWords; locale: Locale }) {
  return (
    <>
      <p role="alert" className="my-4 text-[17px] leading-[25px] text-ink">
        {fault === "date" ? words.invalidDate : words.invalidRange}
      </p>
      <div className="noscript:hidden">
        <SourceDateFields base={base} words={words} locale={locale} />
      </div>
      <p className="mt-4">
        <ClearFilters base={base} words={words} locale={locale} />
      </p>
    </>
  );
}
