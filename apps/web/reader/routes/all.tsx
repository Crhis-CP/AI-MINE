// 全部动态 (TASK-0906): the list of /api/v3/feed with a page's own beside it, each failing on its own: the hotspot board
// (feed/hot.tsx), and the laws a search finds, the first of what their own list does (/api/v3/policies/documents, TASK-1071).
import { data, redirect, useLocation } from "react-router";
import { V3LawDocuments } from "@amp/contracts/http/laws";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { SITE, withSubject } from "@amp/industry/site";
import { readerPageHeaders } from "../../shared/api.server.ts";
import { markDegraded } from "../../shared/cache.server.ts";
import { FeedBar, FeedPanel } from "../feed/filters.tsx";
import { HotTopics } from "../feed/hot.tsx";
import { LawsCard } from "../feed/laws.tsx";
import { FeedList, NoSuchDays } from "../feed/list.tsx";
import { askedOf, type FeedFilters, namedPlace, readFeed, readHot } from "../feed/reads.server.ts";
import { feedWords } from "../feed/words.ts";
import { fill, type Locale, localeOf } from "../i18n/locale.ts";
import { tagLabel } from "../item/card-words.ts";
import { lawsFound } from "../laws/found.ts";
import { readSite } from "../lib/api.server.ts";
import { useAsked } from "../lib/asked.ts";
import { held } from "../lib/held.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Collapse } from "../parts/motion.tsx";
import type { Route } from "./+types/all";

const unfiltered = ({ tab: _order, ...conditions }: FeedFilters) => !Object.values(conditions).some(Boolean);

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
  const asked = askedOf(params);
  const { filters, page, fault } = asked;
  const base = siteAddress(),
    locale = localeOf(url.pathname);
  if (fault) return data({ fault, filters, base }, { status: 400, headers: readerPageHeaders() });
  // The side reads start alongside the list, each with its own short deadline.
  const lawRead = filters.q
    ? readSite(request, "/api/v3/policies/documents", held(V3LawDocuments), { q: filters.q.slice(0, 120), page_size: 5 }, 3000).then(
        ({ body }) => lawsFound(body, locale),
        () => null,
      )
    : null;
  const hotRead = page === 1 && unfiltered(filters) ? readHot(request) : null;
  const read = await readFeed(request, asked);
  const [laws, hot] = await Promise.all([lawRead, hotRead]);
  const place = filters.jurisdiction ? namedPlace(filters.jurisdiction, locale) : null;
  // A search is never shared anyway; a failed search of the laws is also kept out of the browser's own reuse.
  if (filters.q && laws === null) markDegraded();
  // The HTML may be shared briefly (TASK-0672); its data is read fresh.
  return data({ fault: null, filters, base, ...read, hot, place, laws }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The page's address with its list conditions, as the old page names itself to search engines. */
function listPath(f: FeedFilters, page: number): string {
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
  const page = loaderData.fault === null ? loaderData.feed.page : 1;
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

export default function AllPage({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const words = feedWords(locale);
  const { pending } = useAsked();
  const common = { base: "/all", words, locale };
  if (loaderData.fault !== null)
    return (
      <div className="pb-12">
        <h1 className="pt-3 text-[34px] font-bold leading-[41px] text-ink lg:pt-1">{words.allNews}</h1>
        <NoSuchDays fault={loaderData.fault} {...common} />
      </div>
    );
  const { feed, filters: f, place, hot, laws } = loaderData;
  const conditions = { category: f.category, jurisdiction: f.jurisdiction, place: place?.name, facets: feed.facets, ...common };
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar {...conditions} />
      <h1 className="text-pretty break-words text-[34px] font-bold leading-[41px] text-ink max-lg:sr-only">
        {f.q ? fill(words.searchTitle, { q: f.q }) : f.tag ? `#${tagLabel(f.tag, locale)}` : allTitle(locale)}
      </h1>
      <FeedPanel {...conditions} />
      <div data-waiting={pending} className="waiting">
        <Collapse key={feed.page} open={!!hot?.length}>
          <HotTopics entries={hot ?? []} words={words} locale={locale} />
        </Collapse>
        {f.q && (!laws || !!laws.total) && <LawsCard laws={laws} all={`/policies?q=${encodeURIComponent(f.q)}`} locale={locale} />}
        <FeedList read={loaderData} elsewhere={!!laws?.total} {...common} />
      </div>
    </div>
  );
}
