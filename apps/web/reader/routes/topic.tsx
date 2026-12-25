import { PhoneBar } from "../lists/PhoneBar.tsx";
import { localizedFrom, useTr } from "../i18n/index.ts";
import { apiFetch } from "../../shared/http.ts";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { SITE } from "@amp/industry/site";
import { redirect, useLoaderData, useSearchParams } from "react-router";
import { Link } from "../i18n/navigation.tsx";
import type { Route } from "./+types/topic";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { apiBaseFor } from "../../api-target.ts";
import { SearchField, SourceDateFilters, JurisdictionFilter, hrefWith } from "../lists/Filters.tsx";
import { PillTabs } from "../lists/Tabs.tsx";
import { apiGet, contractResult, queryString, loadOr404, readerPageHeaders } from "../../shared/api.server.ts";
import { breadcrumbLd, pageMeta, titled } from "../lib/seo.ts";
import { DayList, Pagination } from "../lists/DayList.tsx";
import { EmptyState, MoreLink } from "../lists/Page.tsx";

/** Topic lists retain their mining scope and current country evidence. */
/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export async function loader({ params, request }: Route.LoaderArgs) {
  if ([...params.slug].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Response("Not found", { status: 404 });
  const search = new URL(request.url).searchParams;
  const page = params.page ? Number(params.page) : Math.max(1, Number.parseInt(search.get("page") ?? "1", 10) || 1);
  if (params.page !== undefined && (!/^\d+$/.test(params.page) || page < 1)) throw new Response("Not found", { status: 404 });
  // Page 1 lives at the topic's own address (308).
  if (params.page === "1") throw redirect(localizedFrom(request.url, `/topics/${encodeURIComponent(params.slug)}`), 308);
  const topicPath = `/api/site/topics/${encodeURIComponent(params.slug)}`;
  // The page's list comes from the pool below, so the topic is read without its own (TASK-0714).
  const readTopic = async () =>
    publicSchemas.TopicPage.parse(
      await apiGet<unknown>(`${topicPath}?page=1&items=none`, {
        signal: request.signal,
        baseUrl: apiBaseFor(),
      }),
    );
  const query = {
    readingGroups: "reports-v1",
    topic: params.slug,
    page,
    q: search.get("q") || undefined,
    tab: search.get("tab") === "relevance" ? "relevance" : undefined,
    source: search.get("source") || undefined,
    mineral: search.get("mineral") || undefined,
    jurisdiction: search.get("jurisdiction") || undefined,
    on: search.get("on") || undefined,
    from: search.get("from") || undefined,
    to: search.get("to") || undefined,
    selected: search.get("selected") === "true" || undefined,
  };
  // The topic and the list are independent: both are asked for at once. An unknown topic still answers 404 first.
  const topicRead = loadOr404(readTopic, { signal: request.signal });
  const poolRead = loadOr404(
    () =>
      apiFetch("/api/site/pool", {
        params: { query },
        querySerializer: () => queryString({ ...query, selected: query.selected ? "true" : undefined }).slice(1),
        headers: { accept: "application/json", "x-amp-ssr": "1" },
        signal: request.signal,
        baseUrl: apiBaseFor(),
      }).then((result) => contractResult(result, publicSchemas.ReportGroupedPoolResponse)),
    { signal: request.signal },
  );
  poolRead.catch(() => {});
  const data = await topicRead;
  const pool = await poolRead;
  // A country's topic leads to its laws; any other to a search of the laws for its name.
  const country = data.topic.group === "genre" ? JURISDICTIONS.find((place) => place.name_zh === data.topic.name) : undefined;
  const policyLink = country ? `/policies?jurisdiction=${country.id}` : `/policies?q=${encodeURIComponent(data.topic.name)}`;
  return { data: { ...data, items: pool.items, page: pool.page, pageCount: pool.pageCount }, pool, policyLink };
}

export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled("主题不存在") }, { name: "robots", content: "noindex" }];
  const { topic, page } = loaderData.data;
  const path = page > 1 ? `/topics/${topic.slug}/page/${page}` : `/topics/${topic.slug}`;
  const crumbs = breadcrumbLd([
    { name: SITE.name, path: "/" },
    { name: "分类", path: "/topics" },
    { name: topic.name, path: `/topics/${topic.slug}` },
  ]);
  return pageMeta({
    title: page > 1 ? `${topic.name} · 第 ${page} 页` : topic.name,
    description: topic.definition,
    path,
    image: `/og/topics/${topic.slug}.png`,
    noindex: !topic.indexable,
    jsonLd: crumbs,
  });
}

export default function TopicPage() {
  const tr = useTr();
  const { data, pool, policyLink } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const { topic, items, page, pageCount } = data;
  const picks = pool.filters.selected === true;
  const base = `/topics/${topic.slug}`;
  const href = (p: number) => {
    const query = new URLSearchParams(params);
    if (p <= 1) query.delete("page");
    else query.set("page", String(p));
    return `${base}${query.size ? `?${query}` : ""}`;
  };
  const first = (page - 1) * 20 + 1;
  const last = first + items.length - 1;
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <PhoneBar back={{ to: "/topics", label: tr("全部分类") }} title={topic.name} />
      <header className="pb-4 pt-5 lg:pt-1">
        <div className="flex items-start justify-between gap-4">
          <h1 data-page-title="" className="flex items-center gap-2.5 text-[22px] font-bold leading-[1.35] text-ink">
            {topic.brand && (
              <span
                aria-hidden="true"
                className="inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[9px] border border-line bg-accent-soft text-[13px] text-accent"
              >
                {topic.brand.monogram}
              </span>
            )}
            {topic.name}
          </h1>
          <span className="hidden pt-2 lg:block">
            <MoreLink to="/topics">{tr("全部分类")}</MoreLink>
          </span>
        </div>
        <p className="mt-1 max-w-[640px] text-[14px] leading-relaxed text-ink-3">{topic.definition}</p>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <span className="text-[13.5px] text-ink-4">
            <span className="num mr-1 text-[20px] font-bold text-ink">{pool.total.toLocaleString("zh-CN")}</span>
            {tr("条")}
            {picks ? tr("精选") : tr("动态")}
          </span>
          <span className="num text-[13.5px] text-ink-4">
            {tr("近 30 天")} {topic.recent ?? 0}
          </span>
          {topic.related.length > 0 && (
            <span className="flex flex-wrap items-center gap-1.5 text-[13.5px]">
              <span className="text-ink-4">{tr("相关主题")}</span>
              {topic.related.map((r) => (
                <Link key={r.slug} to={`/topics/${r.slug}`} className="chip">
                  {r.name}
                </Link>
              ))}
            </span>
          )}
        </div>
      </header>

      {/* One switch and one filter panel (UI update, Owner 2026-11-05) instead of loose links and stacked forms. */}
      <div className="my-4 flex flex-wrap items-center justify-between gap-3">
        <PillTabs
          label={tr("主题栏目")}
          layoutId="topic-scope"
          active={picks ? "picks" : "all"}
          items={[
            { key: "all", label: tr("最新动态"), to: hrefWith(base, params, { selected: null }), resetScroll: true },
            { key: "picks", label: tr("精选"), to: hrefWith(base, params, { selected: "true" }), resetScroll: true },
          ]}
        />
        <Link
          to={policyLink}
          className="inline-flex h-9 items-center gap-1 rounded-control border border-line bg-surface px-3 text-[13.5px] font-medium text-accent hover:bg-bg-sunk"
        >
          {tr("法规")} →
        </Link>
      </div>
      <div className="mb-5 rounded-card border border-line bg-surface px-3 py-3">
        <SearchField
          action={base}
          defaultValue={params.get("q") ?? ""}
          keep={Object.fromEntries([...params].filter(([key]) => !["page", "q"].includes(key)))}
        />
        <div className="mt-2.5 border-t border-line-soft pt-2.5">
          <JurisdictionFilter base={base} value={params.get("jurisdiction")} compact />
        </div>
        <SourceDateFilters base={base} facets={pool.facets} flat />
      </div>
      <div className="mb-1 mt-2 flex items-baseline justify-between">
        <h2 className="text-[18px] font-bold text-ink">{picks ? tr("最新精选") : tr("最新动态")}</h2>
        {items.length > 0 && (
          <span className="num text-[13px] text-ink-4">
            {tr("第 {first}–{last} 条 · 共 {total} 条", { first, last, total: pool.total.toLocaleString("zh-CN") })}
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <div className="lg:card">
          <EmptyState title={picks ? tr("这个主题暂时还没有精选内容") : tr("这个主题暂时还没有内容")} />
        </div>
      ) : (
        <DayList items={items} cards={pool.cards} filters={pool.filters} />
      )}
      {page > pageCount && (
        <Link to={href(1)} className="block py-4 text-center text-accent">
          {tr("回到第 1 页")}
        </Link>
      )}
      <Pagination page={page} pageCount={pageCount} href={href} />
    </div>
  );
}
