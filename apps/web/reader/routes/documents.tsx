// 法律法规, every document (TASK-1071): by when it was published, narrowed or searched. Read on the server from
// /api/v3/policies/documents. The old page's list (/policies with conditions) leads here: laws/address.ts.
import { redirect, useLocation } from "react-router";
import { V3LawDocuments } from "@amp/contracts/http/laws";
import { beijingDate } from "@amp/contracts/time";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { filtersOf } from "../laws/address.ts";
import { Documents, type DocumentsPage, MonthRow, pagePath } from "../laws/all.tsx";
import { Coverage, NotRead, ReportsLink, ToList } from "../laws/common.tsx";
import { ListBody } from "../parts/awaited.tsx";
import { useStillTrue } from "../lib/still-true.ts";
import { held } from "../lib/held.ts";
import { block, page } from "../laws/read.server.ts";
import { entryOf, provinceOf } from "../laws/lists.ts";
import { LawSearch } from "../laws/search.tsx";
import { LawsTop, ListError, useNarrowed } from "../laws/top.tsx";
import { LawViewProvider } from "../laws/view.tsx";
import { lawWords } from "../laws/words.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useMending } from "../shell/Offline.tsx";
import type { Route } from "./+types/documents";
import "../styles/laws.css";

const DOCUMENTS = "/api/v3/policies/documents",
  PAGE_SIZE = 50;
const pageOf = (params: URLSearchParams): number => {
  const value = Number(params.get("page"));
  return Number.isInteger(value) && value > 1 && value < 10_000 ? value : 1;
};

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const filters = filtersOf("documents", url.searchParams),
    asked = pageOf(url.searchParams);
  const read = await block(readSite(request, DOCUMENTS, held(V3LawDocuments), { ...filters, page: asked, page_size: PAGE_SIZE }));
  // Past the end, as an old address may be once the list is shorter: its last page.
  if (read && read.items.length === 0 && read.total > 0)
    throw redirect(localizedPath(pagePath(filters, Math.ceil(read.total / PAGE_SIZE)), localeOf(url.pathname)));
  const list: DocumentsPage | null = read && {
    entries: read.items.map(entryOf),
    total: read.total,
    page: read.page,
    pageSize: read.page_size,
    months: read.months,
  };
  return page(
    {
      filters,
      list,
      choices: { places: read?.places ?? [], themes: read?.themes ?? [], statuses: read?.statuses ?? [] },
      coverage: read?.coverage ?? [],
      today: read?.as_of ?? beijingDate(Date.now()),
      version: read?.content_version ?? "",
      base: siteAddress(),
    },
    read !== null,
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = lawWords(locale);
  const params = new URLSearchParams(location.search),
    paged = pageOf(params);
  return pageMeta({
    base: loaderData?.base ?? siteAddress(),
    locale,
    title: `${words.lists.documents} · ${words.section}`,
    description: words.about.documents,
    path: pagePath({}, paged),
    // The plain list stays open to search engines page by page; a narrowed one is the same documents again.
    noindex: Object.keys(filtersOf("documents", params)).length > 0,
  });
}

export default function AllDocuments({ loaderData }: Route.ComponentProps) {
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = lawWords(locale);
  const { filters, list, choices, coverage, today, version } = loaderData;
  const params = new URLSearchParams(search);
  useStillTrue(`${DOCUMENTS}?${new URLSearchParams({ ...filters, page: String(pageOf(params)), page_size: String(PAGE_SIZE) })}`, version);
  const { filters: asked, pending } = useNarrowed("documents");
  useMending(!list);
  const province = provinceOf(choices.places, filters.jurisdiction, locale === "en");
  return (
    <LawViewProvider locale={locale} today={today}>
      <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
        <LawsTop list="documents" {...choices} />
        <h1 className="sr-only">{words.lists.documents}</h1>
        <div className="flex items-center gap-8 pt-3.5 lg:pt-5">
          <LawSearch
            list="documents"
            label={words.searchDocuments}
            longest={120}
            found={filters.q && list ? words.documentsFound(filters.q, list.total) : null}
          />
          <ReportsLink className="max-lg:hidden" />
        </div>
        {list && <MonthRow months={list.months} filters={asked} />}
        <ListBody id={`${version} ${list?.page} ${JSON.stringify(filters)}`} pending={pending} className="pt-6 lg:pt-7">
          {list ? <Documents list={list} filters={filters} /> : <NotRead title={words.documentsFailed} list="changes" filters={filters} />}
        </ListBody>
        <div className="mt-4 flex flex-col items-start">
          {province && (
            <ToList list="documents" filters={{ ...filters, jurisdiction: province.country.code }}>
              {words.nationwideDocuments(province.name, province.country.name)}
            </ToList>
          )}
          <ReportsLink className="lg:hidden" />
          <Coverage coverage={coverage} />
        </div>
      </div>
    </LawViewProvider>
  );
}

export function ErrorBoundary() {
  return <ListError list="documents" />;
}
