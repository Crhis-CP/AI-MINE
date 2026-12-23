// The rewritten 全部动态 (TASK-0906): the old page's layout and words (app/routes/all.tsx), read from the public v3 feed
// (/api/v3/feed, TASK-0905) on the server. Three side reads stay on the site's own answers, each for a reason of its own:
// the hotspot board's heat and trend are the site's web form only (/api/site/hot, AC-OUT-22); a chosen place's name is in
// the site's list of places (/api/site/jurisdictions); and a quoted post's text carries the source's redistribution
// permission, so v3 lists leave it out and the few cards that quote a post read it from the site's reading answer
// (/api/site/items/:id). A search also names the laws that match, the first of what the laws' own list finds
// (/api/v3/policies/documents, TASK-1071). Each side read fails on its own: the page shows the list without it.
import { data, Link, redirect, useLocation, useNavigation, useSearchParams } from "react-router";
import { SITE, withSubject } from "@amp/industry/site";
import { type LawListed, V3LawDocuments } from "@amp/contracts/http/laws";
import { V3Feed } from "@amp/contracts/http/v3";
import { isValidDate } from "@amp/contracts/time";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { basePath, fill, type Locale, localeOf, localizedPath, navLabel } from "../i18n/locale.ts";
import { itemWords, tagLabel } from "../item/words.ts";
import { lawPath } from "../laws/address.ts";
import { placeName } from "../laws/model.ts";
import { lawWords } from "../laws/words.ts";
import { held } from "../lib/held.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { DayList, Pagination } from "../feed/days.tsx";
import { FeedBar, FeedToolbar, SearchField, SourceDateFilters } from "../feed/filters.tsx";
import type { GroupFilters } from "../feed/groups.tsx";
import { HotTopics } from "../feed/hot.tsx";
import { readHot, readPlace, readQuotes } from "../feed/reads.server.ts";
import { EmptyState, PillTabs } from "../feed/ui.tsx";
import { feedWords, lawSearchWords } from "../feed/words.ts";
import type { Route } from "./+types/all";

/** The list's filters as the address gives them; their names on the v3 read differ only in `featured` (the address's `selected`). */
function filtersOf(params: URLSearchParams) {
  const value = (name: string) => params.get(name)?.trim() || null;
  const category = params.get("category") ? canonicalCategoryFilter(params.get("category")) : null;
  return {
    category,
    tag: params.get("tag")?.trim().slice(0, 60) || null,
    jurisdiction: value("jurisdiction"),
    q: params.get("q")?.trim().slice(0, 200) || null,
    tab: params.get("tab") === "relevance" ? ("relevance" as const) : ("time" as const),
    source: params.get("source") || null,
    mineral: params.get("mineral") || null,
    on: params.get("on") || null,
    from: params.get("from") || null,
    to: params.get("to") || null,
    selected: params.get("selected") === "true",
  };
}
type Filters = ReturnType<typeof filtersOf>;

const unfiltered = (f: Filters) => !f.q && !f.category && !f.tag && !f.jurisdiction && !f.source && !f.mineral && !f.on && !f.from && !f.to && !f.selected;

/** What a search says of a law it found, in the page's language; its own name only where the headline is not that. */
function lawFound({ id, headline, label, place, status }: LawListed, locale: Locale) {
  return { id, headline, label: label === headline ? null : label, place: placeName(place, locale === "en"), status: lawWords(locale).status[status] };
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  // Old links move to their address today: a retired category to its successor (ADR-0031), and the channel switch,
  // gone since TASK-0587 (every public report is in the news channel), is dropped.
  const categoryParam = params.get("category");
  const category = categoryParam ? canonicalCategoryFilter(categoryParam) : null;
  if (params.has("channel") || (categoryParam && category && category !== categoryParam)) {
    params.delete("channel");
    if (category) params.set("category", category);
    throw redirect(`${url.pathname}${url.search}`, 301);
  }
  const asked = filtersOf(params);
  const base = siteAddress();
  // Legacy deep-paging parameters (deep, anchorAt) still open a normal page.
  const page = Math.max(Number.parseInt(params.get("page") ?? "1", 10) || 1, 1);
  const invalidDate = (["on", "from", "to"] as const).some((name) => !!asked[name] && !isValidDate(asked[name]!));
  if (invalidDate || (asked.from && asked.to && asked.from > asked.to))
    return data({ feed: null, filters: asked, base, hot: null, place: null, quoted: {}, laws: null, filterError: invalidDate ? "date" : "range" } as const, {
      status: 400,
      headers: readerPageHeaders(),
    });
  // A single day overrides a range, as the site's list reads it (and v3 refuses both together).
  const f = asked.on ? { ...asked, from: null, to: null } : asked;
  const query = {
    page: page > 1 ? page : undefined,
    category: f.category ?? undefined,
    tag: f.tag ?? undefined,
    jurisdiction: f.jurisdiction ?? undefined,
    q: f.q ?? undefined,
    tab: f.tab === "relevance" ? "relevance" : undefined,
    source: f.source ?? undefined,
    mineral: f.mineral ?? undefined,
    on: f.on ?? undefined,
    from: f.from ?? undefined,
    to: f.to ?? undefined,
    featured: f.selected ? "true" : undefined,
  };
  // The side reads start alongside the list, each with its own short deadline.
  const lawRead = f.q
    ? readSite(request, "/api/v3/policies/documents", held(V3LawDocuments), { q: f.q.slice(0, 120), page_size: 5 }, 3000).then(
        ({ body: { items, total } }) => ({ total, items: items.map((law) => lawFound(law, localeOf(url.pathname))) }),
        () => null,
      )
    : null;
  const hotRead = unfiltered(f) ? readHot(request) : null;
  const placeRead = f.jurisdiction ? readPlace(request, f.jurisdiction, localeOf(url.pathname)) : null;
  const { body } = await readSite(request, "/api/v3/feed", V3Feed, query);
  // The answer's stamp is not the list: left out, the same list renders the same page (TASK-0672).
  const { content_version: _version, generated_at: _read, ...feed } = body;
  const quoted = await readQuotes(request, feed.cards);
  const [laws, hot, place] = await Promise.all([lawRead, hotRead, placeRead]);
  // A search is never shared anyway; a failed search of the laws is also kept out of the browser's own reuse.
  if (f.q && laws === null) markDegraded();
  // The HTML may be shared briefly (TASK-0672); its data is read fresh.
  return data({ feed, filters: f, base, hot, place, quoted, laws, filterError: null }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The page's address with its list conditions, as the old page names itself to search engines. */
function listPath(f: Filters, page: number): string {
  const sp = new URLSearchParams();
  const entries: Array<[string, string | number | null]> = [
    ["category", f.category],
    ["tag", f.tag],
    ["jurisdiction", f.jurisdiction],
    ["source", f.source],
    ["mineral", f.mineral],
    ["on", f.on],
    ["from", f.from],
    ["to", f.to],
    ["q", f.q],
    ["tab", f.tab === "relevance" ? "relevance" : null],
    ["page", page > 1 ? page : null],
  ];
  for (const [key, value] of entries) if (value !== null && value !== "") sp.set(key, String(value));
  const qs = sp.toString();
  return qs ? `/all?${qs}` : "/all";
}

const allTitle = (locale: Locale) => (locale === "en" ? feedWords("en").allNews : `全部${withSubject("动态")}`);

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  if (!loaderData) return [{ title: allTitle(locale) }];
  const f = loaderData.filters;
  const page = loaderData.feed?.page ?? 1;
  return pageMeta({
    base: loaderData.base,
    locale,
    title: f.q ? `搜索：${f.q}` : allTitle(locale),
    description:
      locale === "en"
        ? "Every mining story on AI-MINE, filtered by country, region, category and tag, searchable in Chinese and English."
        : `${SITE.name} 收录的全部${withSubject("动态")}，可按国家、地区、类别与标签筛选，支持中英文搜索。`,
    path: listPath(f, page),
    noindex: !!f.q,
  });
}

/** Another page of the same list (Chinese site path). */
function pageHref(params: URLSearchParams, page: number) {
  const sp = new URLSearchParams(params);
  sp.delete("deep");
  sp.delete("anchorAt");
  sp.delete("search");
  if (page <= 1) sp.delete("page");
  else sp.set("page", String(page));
  const s = sp.toString();
  return s ? `/all?${s}` : "/all";
}

export default function AllPage({ loaderData }: Route.ComponentProps) {
  const { feed, filters: f, hot, quoted, laws, filterError } = loaderData;
  const { pathname } = useLocation();
  const locale = localeOf(pathname);
  const words = feedWords(locale),
    found = lawSearchWords(locale);
  const iw = itemWords(locale);
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const to = (path: string) => localizedPath(path, locale);
  if (!feed)
    return (
      <div className="pb-12">
        <h1 className="pt-5 text-[24px] font-semibold text-ink">{words.allNews}</h1>
        <p role="alert" className="mt-3 text-[14px] text-hot">
          {filterError === "date" ? words.invalidDate : words.invalidRange}
        </p>
        <SourceDateFilters base="/all" words={words} locale={locale} />
      </div>
    );
  const busy = navigation.state === "loading" && !!navigation.location && basePath(navigation.location.pathname) === "/all";
  const keep = Object.fromEntries([...params].filter(([key]) => !["q", "page", "cursor", "search"].includes(key)));
  const searchTabHref = (tab: "time" | "relevance") => {
    const sp = new URLSearchParams(params);
    sp.delete("page");
    if (tab === "relevance") sp.set("tab", "relevance");
    else sp.delete("tab");
    return `/all?${sp}`;
  };
  const title = f.q ? fill(words.searchTitle, { q: f.q }) : f.tag ? `#${tagLabel(f.tag, locale)}` : null;
  const updated = new Date(feed.freshness).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" });
  const groupFilters: GroupFilters = {
    category: f.category,
    tag: f.tag,
    jurisdiction: f.jurisdiction,
    q: f.q,
    tab: f.tab,
    source: f.source,
    mineral: f.mineral,
    on: f.on,
    from: f.from,
    to: f.to,
    featured: f.selected ? "true" : null,
  };

  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar
        base="/all"
        category={f.category}
        jurisdiction={f.jurisdiction}
        place={loaderData.place?.name}
        facets={feed.facets}
        words={words}
        itemWords={iw}
        locale={locale}
      />
      <FeedToolbar
        title={title ?? allTitle(locale)}
        base="/all"
        category={f.category}
        jurisdiction={f.jurisdiction}
        layoutId="all-cat-desk"
        search={<SearchField variant="track" defaultValue={f.q ?? ""} keep={keep} words={words} locale={locale} />}
        advanced={<SourceDateFilters base="/all" facets={feed.facets} flat words={words} locale={locale} />}
        words={words}
        locale={locale}
      />
      {hot && <HotTopics entries={hot} words={words} locale={locale} />}
      {f.q && (
        <section aria-label={navLabel("/policies", locale)} className="card my-4 px-4 pb-2 pt-1 text-[15px] leading-[22px]">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-semibold">
              {navLabel("/policies", locale)}
              {laws ? fill(found.count, { total: laws.total }) : ""}
            </h2>
            <Link to={to(`/policies?q=${encodeURIComponent(f.q)}`)} className="flex min-h-11 items-center text-accent">
              {found.all}
            </Link>
          </div>
          {laws?.items.length ? (
            <ul>
              {laws.items.map(({ id, headline, place, label, status }) => (
                <li key={id}>
                  <Link to={to(lawPath(id))} className="block py-2 text-ink transition-colors hover:text-accent">
                    <span lang={locale === "en" ? "zh-CN" : undefined}>{headline}</span>
                    <span className="block text-[13px] leading-[18px] text-ink-4">
                      {place} · {label && <span lang={locale === "en" ? "zh-CN" : undefined}>{label} · </span>}
                      {status}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pb-2 text-ink-3">{laws ? found.none : found.failed}</p>
          )}
        </section>
      )}
      <p className="my-3 text-[12px] text-ink-4">
        {words.pageWord} {feed.page} {words.pageOfTotal} {feed.total} {words.groupsWord}
        {feed.report_total !== null ? fill(words.reportTotal, { reportTotal: feed.report_total }) : ""}
      </p>
      {f.q && (
        <div className="mb-3 mt-3 flex flex-wrap items-center justify-between gap-2 lg:mt-0">
          <PillTabs
            size="xs"
            layoutId="all-search-sort"
            label={words.searchSort}
            active={f.tab}
            locale={locale}
            words={words}
            items={(["time", "relevance"] as const).map((t) => ({
              key: t,
              label: t === "time" ? words.sortTime : words.sortRelevance,
              to: searchTabHref(t),
            }))}
          />
          <span className="text-[12px] text-ink-4">
            {words.found} <span className="num">{feed.total}</span> {words.foundUpdated} <span className="num">{updated}</span>
          </span>
        </div>
      )}

      <div className={`transition-opacity duration-200 ${busy ? "opacity-50" : ""}`}>
        {feed.cards.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState
              title={laws?.items.length ? found.noNews : words.nothingFound}
              action={
                f.q && f.tab === "time" ? (
                  <Link to={to(searchTabHref("relevance"))} className="text-[13px] font-medium text-accent hover:underline">
                    {words.tryRelevance}
                  </Link>
                ) : undefined
              }
            >
              {f.q ? words.searchEmpty : words.filterEmpty}
            </EmptyState>
          </div>
        ) : (
          <DayList
            cards={feed.cards}
            quoted={quoted}
            filters={groupFilters}
            todayCount={f.q ? null : feed.today_count}
            showTags
            words={words}
            itemWords={iw}
            locale={locale}
          />
        )}
      </div>
      <Pagination page={feed.page} pageCount={feed.page_count} href={(p) => pageHref(params, p)} words={words} locale={locale} />
      {feed.page > Math.max(1, feed.page_count) && (
        <Link to={to(pageHref(params, 1))} className="block py-4 text-center text-accent">
          {words.firstPage}
        </Link>
      )}
    </div>
  );
}
