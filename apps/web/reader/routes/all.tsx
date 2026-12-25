// 全部动态 (TASK-0906), read from the public v3 feed (/api/v3/feed, TASK-0905) on the server. Two side reads stay on the site's own answers, each for a reason of its own:
// the hotspot board's heat and trend are the site's web form only (/api/site/hot, AC-OUT-22); and a quoted post's text
// carries the source's redistribution permission, so v3 lists leave it out and the few cards that quote a post read it
// from the site's reading answer (/api/site/items/:id). A search also names the laws that match, the first of what the
// laws' own list finds (/api/v3/policies/documents, TASK-1071). Each side read fails on its own: the page shows the list
// without it.
import { useRef } from "react";
import { data, redirect, useLocation, useSearchParams } from "react-router";
import { SITE, withSubject } from "@amp/industry/site";
import { type LawListed, V3LawDocuments } from "@amp/contracts/http/laws";
import { V3Feed } from "@amp/contracts/http/v3";
import { isValidDate } from "@amp/contracts/time";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { readerPageHeaders } from "../../shared/api.server.ts";
import { markDegraded } from "../../shared/cache.server.ts";
import { fill, type Locale, localeOf, localizedPath, navLabel } from "../i18n/locale.ts";
import { itemWords, tagLabel } from "../item/words.ts";
import { lawPath } from "../laws/address.ts";
import { placeName } from "../laws/model.ts";
import { lawWords } from "../laws/words.ts";
import { useAsked } from "../lib/asked.ts";
import { held } from "../lib/held.ts";
import { readSite } from "../lib/api.server.ts";
import { useUnanswered } from "../lib/last-read.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { withoutFilters } from "../feed/address.ts";
import { DayList, Pagination } from "../feed/days.tsx";
import { FeedBar, FeedToolbar, isNarrowed, SourceDateFields } from "../feed/filters.tsx";
import type { GroupFilters } from "../feed/groups.tsx";
import { HotTopics } from "../feed/hot.tsx";
import { namedPlace, readHot, readQuotes } from "../feed/reads.server.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords, lawSearchWords } from "../feed/words.ts";
import { toFilters } from "../parts/filters.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Retry } from "../parts/retry.tsx";
import { Said } from "../parts/said.tsx";
import { Collapse } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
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
    return data(
      { feed: null, filters: asked, base, hot: null, place: null, quoted: {}, laws: null, inText: false, filterError: invalidDate ? "date" : "range" } as const,
      {
        status: 400,
        headers: readerPageHeaders(),
      },
    );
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
  const hotRead = page === 1 && unfiltered(f) ? readHot(request) : null;
  let { body } = await readSite(request, "/api/v3/feed", V3Feed, query);
  // What no title or summary says may still be said in a text.
  const inText = !!f.q && f.tab === "time" && body.total === 0;
  if (inText) ({ body } = await readSite(request, "/api/v3/feed", V3Feed, { ...query, tab: "relevance" }));
  // The answer's stamp is not the list: left out, the same list renders the same page (TASK-0672).
  const { content_version: _version, generated_at: _read, ...feed } = body;
  const quoted = await readQuotes(request, feed.cards);
  const [laws, hot] = await Promise.all([lawRead, hotRead]);
  const place = f.jurisdiction ? namedPlace(f.jurisdiction, localeOf(url.pathname)) : null;
  // A search is never shared anyway; a failed search of the laws is also kept out of the browser's own reuse.
  if (f.q && laws === null) markDegraded();
  // The HTML may be shared briefly (TASK-0672); its data is read fresh.
  return data({ feed, filters: f, base, hot, place, quoted, laws, inText: inText && feed.total > 0, filterError: null }, { headers: readerPageHeaders() });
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
    title: !f.q ? allTitle(locale) : locale === "en" ? fill(feedWords("en").searchTitle, { q: f.q }) : `搜索：${f.q}`,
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
  const { feed, filters: f, hot, quoted, laws, inText, filterError } = loaderData;
  const { pathname } = useLocation();
  const locale = localeOf(pathname);
  const words = feedWords(locale),
    found = lawSearchWords(locale);
  const [params] = useSearchParams();
  const { params: asked, pending } = useAsked();
  const list = useRef<HTMLDivElement>(null);
  const to = (path: string) => localizedPath(path, locale);
  const narrowed = isNarrowed(params);
  const unanswered = useUnanswered();
  const clear = narrowed && (
    <Link to={to(withoutFilters("/all", asked))} onClick={toFilters} className={TEXT_BUTTON}>
      {words.clearAll}
    </Link>
  );
  if (!feed)
    return (
      <div className="pb-12">
        <h1 className="pt-3 text-[34px] font-bold leading-[41px] text-ink lg:pt-1">{words.allNews}</h1>
        <p role="alert" className="my-4 text-[17px] leading-[25px] text-ink">
          {filterError === "date" ? words.invalidDate : words.invalidRange}
        </p>
        <div className="noscript:hidden">
          <SourceDateFields words={words} locale={locale} />
        </div>
        <p className="mt-4">{clear}</p>
      </div>
    );
  /** The address with the reading the page took by itself, for what goes on from it. */
  const shown = new URLSearchParams(params);
  if (inText) shown.set("tab", "relevance");
  const sortHref = (tab: "time" | "relevance") => {
    const sp = new URLSearchParams(asked);
    sp.delete("page");
    if (tab === "relevance") sp.set("tab", "relevance");
    else sp.delete("tab");
    return `/all?${sp}`;
  };
  const title = f.q ? fill(words.searchTitle, { q: f.q }) : f.tag ? `#${tagLabel(f.tag, locale)}` : allTitle(locale);
  const conditions = { category: f.category, jurisdiction: f.jurisdiction, place: loaderData.place?.name, facets: feed.facets, words, locale };
  const groupFilters: GroupFilters = {
    category: f.category,
    tag: f.tag,
    jurisdiction: f.jurisdiction,
    q: f.q,
    tab: inText ? "relevance" : f.tab,
    source: f.source,
    mineral: f.mineral,
    on: f.on,
    from: f.from,
    to: f.to,
    featured: f.selected ? "true" : null,
  };
  const noSuchPage = feed.page > Math.max(1, feed.page_count);

  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar base="/all" {...conditions} />
      <FeedToolbar title={title} {...conditions} />
      <div data-waiting={pending} className="waiting">
        <Collapse key={feed.page} open={!!hot?.length}>
          <HotTopics entries={hot ?? []} words={words} locale={locale} />
        </Collapse>
        {f.q && (!laws || !!laws.total) && (
          <section aria-label={navLabel("/policies", locale)} className="card my-4 px-4 py-1 text-[15px] leading-[22px]">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-[17px] font-bold leading-6 text-ink">
                {navLabel("/policies", locale)}
                {laws ? fill(found.count, { total: laws.total }) : ""}
              </h2>
              <Link to={to(`/policies?q=${encodeURIComponent(f.q)}`)} className={TEXT_BUTTON}>
                {found.all} <Icon name="chevronRight" size={16} />
              </Link>
            </div>
            {laws ? (
              <ul>
                {laws.items.map(({ id, headline, place, label, status }) => (
                  <li key={id}>
                    <Link to={to(lawPath(id))} className="press-row -mx-2 block rounded-tile px-2 py-2 text-ink hover:text-accent">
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
              <p role="status" className="flex flex-wrap items-center gap-x-3 text-ink-3">
                {found.failed}
                <Retry missing />
              </p>
            )}
          </section>
        )}
        <div ref={list} className="scroll-mt-12 lg:scroll-mt-0">
          {(f.q || narrowed) && feed.cards.length > 0 && (
            <div
              className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[15px] leading-[22px] text-ink-3 ${f.q ? "my-2 min-h-11" : "mb-2 mt-1"}`}
            >
              {inText ? (
                <p>{words.onlyInText}</p>
              ) : (
                f.q && (
                  <PillTabs
                    size="lg"
                    layoutId="all-search-sort"
                    label={words.searchSort}
                    active={f.tab}
                    locale={locale}
                    words={words}
                    items={[
                      { key: "time", label: words.latest, to: sortHref("time") },
                      { key: "relevance", label: words.mostRelevant, to: sortHref("relevance") },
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
              filters={groupFilters}
              todayCount={f.q ? null : feed.today_count}
              showTags
              words={words}
              itemWords={itemWords(locale)}
              locale={locale}
            />
          ) : noSuchPage ? (
            <Said
              title={words.noSuchPage}
              action={
                <Link to={to(pageHref(params, 1))} className={TEXT_BUTTON}>
                  {words.firstPage}
                </Link>
              }
            >
              {null}
            </Said>
          ) : (
            <Said title={f.q ? fill(laws?.total ? words.noNewsFound : words.noneFound, { q: f.q }) : words.noneHere} action={clear}>
              {f.q && words.otherWords}
            </Said>
          )}
        </div>
        {!noSuchPage && <Pagination page={feed.page} pageCount={feed.page_count} href={(p) => pageHref(shown, p)} list={list} words={words} locale={locale} />}
      </div>
    </div>
  );
}
