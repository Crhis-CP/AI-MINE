// The rewritten home page (TASK-0907): the old page's layout and words (app/routes/home.tsx), read from the public v3
// timeline (/api/v3/timeline, TASK-0905) on the server. The hotspot board and a quoted post's text are the side reads
// the lists share (reads.server.ts); the news map and the reader's own country are drawn in the browser from v3 after
// hydration, so the page stays one page for every reader. Until the first pick exists, the unfiltered page shows the
// newest of 全部动态 instead of an empty feed (Owner, 2026-10-05; DEC-13), and switches back to picks by itself.
import { data, Link, redirect, useLocation } from "react-router";
import { V3Feed, V3Timeline } from "@amp/contracts/http/v3";
import { addCalendarMonths } from "@amp/contracts/time";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { SITE } from "@amp/industry/site";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { beijingDate } from "../../app/lib/format.ts";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { itemWords, tagLabel } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import { HOME_TITLE_EN, organizationLd, pageMeta, siteAddress, websiteLd } from "../lib/meta.ts";
import type { Card } from "../feed/card.tsx";
import { DayList } from "../feed/days.tsx";
import { FeedBar, FeedToolbar } from "../feed/filters.tsx";
import { HomeCountry } from "../feed/home-country.tsx";
import { HotTopics } from "../feed/hot.tsx";
import { WorldMap } from "../feed/map.tsx";
import { readHot, readQuotes } from "../feed/reads.server.ts";
import { Timeline } from "../feed/timeline.tsx";
import { EmptyState } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/home";

/** The first page of 全部动态 while no pick exists; "empty" or "failed" when there is nothing to show (DR-85). */
function readLatest(request: Request) {
  return readSite(request, "/api/v3/feed", V3Feed, {}).then(
    ({ body }) => (body.cards.length > 0 ? { cards: body.cards as Card[], page_count: body.page_count, today_count: body.today_count } : ("empty" as const)),
    () => "failed" as const,
  );
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const q = params.get("q");
  // Search lives on 全部动态; the parameters go along so old links still land on results.
  if (q?.trim()) throw redirect(`${localizedPath("/all", localeOf(url.pathname))}${url.search}`);
  // Old links move to their address today: a retired category to its successor (ADR-0031), and the channel switch,
  // gone since TASK-0587 (every public report is in the news channel), is dropped.
  const categoryParam = params.get("category");
  const category = categoryParam ? canonicalCategoryFilter(categoryParam) : null;
  if (params.has("channel") || (categoryParam && category && category !== categoryParam)) {
    params.delete("channel");
    if (category) params.set("category", category);
    throw redirect(`${url.pathname}${url.search}`, 301);
  }
  const filters = {
    category,
    tag: params.get("tag")?.trim() || null,
    jurisdiction: params.get("jurisdiction")?.trim() || null,
  };
  const unfiltered = !filters.category && !filters.tag && !filters.jurisdiction;
  const hotRead = unfiltered ? readHot(request) : null;
  const { body, upstream } = await readSite(request, "/api/v3/timeline", V3Timeline, {
    category: filters.category ?? undefined,
    tag: filters.tag ?? undefined,
    jurisdiction: filters.jurisdiction ?? undefined,
  });
  const timeline = { cards: body.cards, next_cursor: body.next_cursor, day_counts: body.day_counts };
  // A featured group lists its reports from three months before the list was read, as the old feed's groups do; a date,
  // so the same list renders the same page all day.
  const groupFrom = addCalendarMonths(beijingDate(body.generated_at), -3);
  // An empty three-month window is not "no picks yet": older picks still exist, so the page stays the featured entrance.
  const unfilteredEmpty = timeline.cards.length === 0 && unfiltered;
  const started = unfilteredEmpty ? body.featured_started : false;
  const waiting = unfilteredEmpty && started === false;
  const [latest, quoted, hot] = await Promise.all([waiting ? readLatest(request) : null, readQuotes(request, timeline.cards), hotRead]);
  const shownLatest = latest && typeof latest === "object" ? latest : null;
  const latestQuotes = shownLatest ? await readQuotes(request, shownLatest.cards) : {};
  const unavailable = (unfilteredEmpty && started === null) || latest === "failed";
  // A failed read is not kept: the next request tries again. Otherwise the HTML may be shared until the next scheduled
  // release in this scope at the latest (TASK-0672).
  if (unavailable) markDegraded();
  return data(
    {
      timeline,
      groupFrom,
      quoted: { ...quoted, ...latestQuotes },
      hot,
      waiting,
      unavailable,
      latest: shownLatest,
      filters,
      base: siteAddress(),
    },
    { headers: unavailable ? { "Cache-Control": "no-store" } : readerPageHeaders(body.refresh_at, upstream) },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The page's address with its list conditions, as the old page names itself to search engines. */
function listPath(f: { category: string | null; tag: string | null; jurisdiction: string | null }) {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(f)) if (value) sp.set(key, value);
  const qs = sp.toString();
  return qs ? `/?${qs}` : "/";
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const title = locale === "en" ? HOME_TITLE_EN : SITE.homeTitle;
  if (!loaderData) return [{ title }];
  const path = listPath(loaderData.filters);
  const base = loaderData.base;
  return pageMeta({ base, locale, title, rawTitle: true, path, jsonLd: path === "/" ? [organizationLd(base), websiteLd(base)] : undefined });
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { timeline, groupFrom, quoted, hot, waiting, unavailable, latest, filters } = loaderData;
  const locale = localeOf(useLocation().pathname);
  const words = feedWords(locale);
  const iw = itemWords(locale);
  const to = (path: string) => localizedPath(path, locale);
  const title = filters.tag ? `#${tagLabel(filters.tag, locale)}` : latest ? words.latest : words.picks;
  // While there are no picks, “全部” stays on this page and the other tabs lead to 全部动态, where the items are.
  const tabsBase = waiting ? "/all" : "/";
  const allTo = waiting ? "/" : undefined;
  const viewAll = (
    <Link to={to("/all")} className="text-[13px] font-medium text-accent hover:underline">
      {words.viewAllNews}
    </Link>
  );
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar base="/" category={filters.category} jurisdiction={filters.jurisdiction} words={words} itemWords={iw} locale={locale} />
      {/* The reader's country first, the world below; only on the unfiltered page, where no country was asked for. */}
      {!filters.jurisdiction && !filters.category && !filters.tag && <HomeCountry words={words} locale={locale} />}
      {/* The hotspot board beside the survey map on desktop; phones and tablets show the map under the board. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start lg:gap-5">
        {hot && <HotTopics entries={hot} cards={timeline.cards} words={words} locale={locale} />}
        <div className="min-w-0">
          <WorldMap base={tabsBase} selected={filters.jurisdiction} words={words} locale={locale} />
        </div>
      </div>
      <FeedToolbar
        title={title}
        base={tabsBase}
        allTo={allTo}
        category={filters.category}
        jurisdiction={filters.jurisdiction}
        layoutId="home-cat-desk"
        words={words}
        locale={locale}
      />

      {unavailable ? (
        <EmptyState title={words.picksUnavailable} action={viewAll}>
          {words.retryOrAll}
        </EmptyState>
      ) : latest ? (
        <div className="mt-2">
          <p className="mb-2 text-[13px] text-ink-3">{words.picksNotStarted}</p>
          <DayList cards={latest.cards} quoted={quoted} filters={{}} todayCount={latest.today_count} showTags words={words} itemWords={iw} locale={locale} />
          {latest.page_count > 1 && (
            <div className="mt-4 text-center">
              <Link
                to={to("/all?page=2")}
                className="inline-flex items-center gap-0.5 whitespace-nowrap text-[12px] font-semibold text-accent hover:text-accent-ink"
              >
                {words.moreNews}
                <Icon name="chevronRight" size={13} />
              </Link>
            </div>
          )}
        </div>
      ) : waiting ? (
        <div className="lg:card">
          <EmptyState title={words.noPicks} action={viewAll}>
            {words.noPicksHint}
          </EmptyState>
        </div>
      ) : (
        <Timeline initial={timeline} quoted={quoted} filters={filters} groupFrom={groupFrom} words={words} itemWords={iw} locale={locale} />
      )}
    </div>
  );
}
