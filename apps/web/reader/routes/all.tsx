// The rewritten 全部动态 (TASK-0906): the old page's layout and words (app/routes/all.tsx), read from the public v3 feed
// (/api/v3/feed, TASK-0905) on the server. Three side reads stay on the site's own answers, each for a reason of its own:
// the hotspot board's heat and trend are the site's web form only (/api/site/hot, AC-OUT-22); a search's policy
// matches come from the policy lane, which is rewritten later (/api/site/policies); and a quoted post's text carries
// the source's redistribution permission, so v3 lists leave it out and the few cards that quote a post read it from
// the site's reading answer (/api/site/items/:id). Each side read fails on its own: the page shows the list without it.
import { data, Link, redirect, useLocation, useNavigation, useSearchParams } from "react-router";
import { z } from "zod";
import { SITE, withSubject } from "@amp/industry/site";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { V3Feed } from "@amp/contracts/http/v3";
import { isValidDate } from "@amp/contracts/time";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { basePath, fill, type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { itemWords, tagLabel } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { DayList, Pagination } from "../feed/days.tsx";
import { FeedBar, FeedToolbar, SearchField, SourceDateFilters } from "../feed/filters.tsx";
import type { GroupFilters } from "../feed/groups.tsx";
import { type HotEntry, HotTopics } from "../feed/hot.tsx";
import { EmptyState, PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import type { Route } from "./+types/all";

/** The site's hotspot answer, as much of it as the board shows. */
const SiteHot = z.object({
  entries: z.array(
    z.object({
      rank: z.number(),
      story: z.object({ publicId: z.string().nullable(), title: z.string() }),
      heat: z.number(),
      trend: z.enum(["up", "down", "flat", "new", "unknown"]),
      representative: z.object({ id: z.string() }).nullable(),
    }),
  ),
});
/** A quoted post's text and translation from the site's reading answer. */
const SiteQuote = z.object({
  x: z
    .object({ quoted: z.object({ text: z.string(), translation: z.string().nullable().optional() }).nullable().optional() })
    .nullable()
    .optional(),
});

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
      { feed: null, filters: asked, base, hot: null, quoted: {}, policies: null, policyFailed: false, filterError: invalidDate ? "date" : "range" } as const,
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
  const policyRead = f.q
    ? readSite(request, "/api/site/policies", publicSchemas.PolicyListResponse, { q: f.q, page: 1, page_size: 5 }, 3000).then(
        (read) => read.body,
        () => null,
      )
    : null;
  const hotRead = unfiltered(f)
    ? readSite(request, "/api/site/hot", SiteHot, {}, 3000).then(
        (read) =>
          read.body.entries.slice(0, 5).map(
            (e): HotEntry => ({
              rank: e.rank,
              title: e.story.title,
              heat: e.heat,
              trend: e.trend,
              storyId: e.story.publicId,
              itemId: e.representative?.id ?? null,
            }),
          ),
        () => null,
      )
    : null;
  const { body } = await readSite(request, "/api/v3/feed", V3Feed, query);
  // The answer's stamp is not the list: left out, the same list renders the same page (TASK-0672).
  const { content_version: _version, generated_at: _read, ...feed } = body;
  const quotes = await Promise.all(
    feed.cards
      .filter((card) => card.item.social_post?.quoted)
      .map((card) =>
        readSite(request, `/api/site/items/${encodeURIComponent(card.item.id)}`, SiteQuote, {}, 3000).then(
          (read) => [card.item.id, read.body.x?.quoted ?? null] as const,
          () => [card.item.id, null] as const,
        ),
      ),
  );
  const quoted: Record<string, QuotedText> = {};
  for (const [id, quote] of quotes) if (quote) quoted[id] = { text: quote.text, translation: quote.translation ?? null };
  const [policies, hot] = await Promise.all([policyRead, hotRead]);
  // A search is never shared anyway; a failed policy search is also kept out of the browser's own reuse.
  if (f.q && policies === null) markDegraded();
  // The HTML may be shared briefly (TASK-0672); its data is read fresh.
  return data({ feed, filters: f, base, hot, quoted, policies, policyFailed: !!f.q && policies === null, filterError: null }, { headers: readerPageHeaders() });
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
  const { feed, filters: f, hot, quoted, policies, policyFailed, filterError } = loaderData;
  const { pathname } = useLocation();
  const locale = localeOf(pathname);
  const words = feedWords(locale);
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
      <FeedBar base="/all" category={f.category} jurisdiction={f.jurisdiction} facets={feed.facets} words={words} itemWords={iw} locale={locale} />
      {params.get("search") === "1" && (
        <div className="py-2 lg:hidden">
          <SearchField variant="bar" autoFocus defaultValue={f.q ?? ""} keep={keep} words={words} locale={locale} />
        </div>
      )}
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
        <section aria-label={words.policyResults} className="my-4 rounded-card border border-line px-4 py-3">
          <div className="flex justify-between text-[14px]">
            <h2 className="font-semibold">
              {words.policies}
              {policies ? fill(words.policyCount, { total: policies.total }) : ""}
            </h2>
            <Link to={to(`/policies?q=${encodeURIComponent(f.q)}`)} className="text-accent">
              {words.allPolicyResults}
            </Link>
          </div>
          {policyFailed ? (
            <p className="mt-2 text-[13px] text-ink-3">{words.policyFailed}</p>
          ) : policies?.items.length ? (
            <ul className="mt-2 divide-y divide-line">
              {policies.items.slice(0, 5).map((policy) => (
                <li key={policy.id} className="py-2 text-[14px]">
                  <Link to={to(`/policies/${encodeURIComponent(policy.id)}`)} className="text-accent">
                    {policy.title}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[13px] text-ink-3">{words.policyNone}</p>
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
              title={words.nothingFound}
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
      {feed.page > feed.page_count && (
        <Link to={to(pageHref(params, 1))} className="block py-4 text-center text-accent">
          {words.firstPage}
        </Link>
      )}
    </div>
  );
}
