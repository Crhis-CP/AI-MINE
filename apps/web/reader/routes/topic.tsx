// One topic's news (/topics/:slug, its later pages also at /page/N): the list of 全部动态 under a head of its own, with
// what it is, how much there is of it, what is near it, and the way to its laws.
import { useMemo } from "react";
import { data, redirect, useLocation } from "react-router";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { SITE } from "@amp/industry/site";
import { readerPageHeaders } from "../../shared/api.server.ts";
import { count } from "../../shared/format.ts";
import { hrefWith } from "../feed/address.ts";
import { FeedBar, FeedPanel } from "../feed/filters.tsx";
import { FeedList, NoSuchDays } from "../feed/list.tsx";
import { askedOf, namedPlace, readFeed } from "../feed/reads.server.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { fill, localeOf, localizedPath, navLabel } from "../i18n/locale.ts";
import { lawsPath } from "../laws/address.ts";
import { readSite } from "../lib/api.server.ts";
import { useAsked } from "../lib/asked.ts";
import { countryName } from "../lib/countries.ts";
import { useUnanswered } from "../lib/last-read.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Swap } from "../parts/motion.tsx";
import { SearchField } from "../parts/search-field.tsx";
import { Icon } from "../shell/icons.tsx";
import { letterOf } from "../topics/directory.ts";
import { Mark } from "../topics/mark.tsx";
import { topicLabel } from "../topics/names.ts";
import { topicWords } from "../topics/topic-words.ts";
import type { Route } from "./+types/topic";

/** A control character in an address is no topic, and must not reach the read's own. */
const CONTROL = /[\p{Cc}]/u;

export async function loader({ params, request }: Route.LoaderArgs) {
  const { slug } = params;
  const url = new URL(request.url),
    locale = localeOf(url.pathname);
  const base = `/topics/${encodeURIComponent(slug)}`;
  if (CONTROL.test(slug) || (params.page !== undefined && !/^0*[1-9]\d*$/.test(params.page))) throw new Response("Not found", { status: 404 });
  // The first page lives at the topic's own address.
  if (params.page === "1") throw redirect(localizedPath(base, locale), 308);
  const asked = askedOf(url.searchParams);
  if (params.page !== undefined) asked.page = Number(params.page);
  // Both are asked for at once; an unknown topic still answers 404 first.
  const topicRead = readSite(request, `/api/site${base}`, publicSchemas.TopicPage, { page: 1, items: "none" });
  const listRead = asked.fault ? null : readFeed(request, asked, slug);
  listRead?.catch(() => {});
  const { related, group, brand, latestAt: _latest, ...topic } = (await topicRead).body.topic;
  const read = await listRead;
  const label = topicLabel(topic, locale);
  // A country's topic leads to its laws; any other to a search of the laws for its name.
  const country = group === "genre" ? JURISDICTIONS.find((place) => place.name_zh === topic.name)?.id : undefined;
  const { filters, fault } = asked;
  return data(
    {
      base: siteAddress(),
      topic: { ...topic, label },
      mark: brand ? letterOf({ name: topic.name, label, brand }) : null,
      /** What its page is called in search results: a country by its name in the page's language, any other as the directory has it. */
      title: country ? countryName(country, locale) : topic.name,
      related: related.map((one) => ({ slug: one.slug, label: topicLabel(one, locale) })),
      laws: country ? lawsPath("changes", { jurisdiction: country }) : lawsPath("documents", { q: topic.name }),
      place: filters.jurisdiction ? namedPlace(filters.jurisdiction, locale)?.name : null,
      fault,
      list: read && { ...read, filters },
    },
    { status: fault ? 400 : 200, headers: readerPageHeaders() },
  );
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled("主题不存在") }, { name: "robots", content: "noindex" }];
  const { base, topic, title, list } = loaderData;
  const page = list?.feed.page ?? 1;
  const path = `/topics/${topic.slug}`;
  return pageMeta({
    base,
    locale: localeOf(location.pathname),
    title: page > 1 ? `${title} · 第 ${page} 页` : title,
    description: topic.definition,
    path: page > 1 ? `${path}/page/${page}` : path,
    image: `/og/topics/${topic.slug}.png`,
    noindex: !topic.indexable,
    jsonLd: breadcrumbLd(base, [
      { name: SITE.name, path: "/" },
      { name: "分类", path: "/topics" },
      { name: topic.name, path },
    ]),
  });
}

/** Another topic is another page: nothing of the last one's is left open on it. */
export default function TopicPage(props: Route.ComponentProps) {
  return <Topic key={props.loaderData.topic.slug} {...props} />;
}

function Topic({ loaderData }: Route.ComponentProps) {
  const { topic, mark, related, laws, place, fault, list } = loaderData;
  const locale = localeOf(useLocation().pathname);
  const own = topicWords(locale);
  const words = useMemo(() => ({ ...feedWords(locale), anyPlace: own.anyPlace }), [locale, own]);
  const { params: asked, pending } = useAsked();
  const unanswered = useUnanswered();
  const base = `/topics/${topic.slug}`;
  const to = (path: string) => localizedPath(path, locale);
  const q = asked.get("q")?.trim() ?? "";
  const common = { base, words, locale };
  const conditions = {
    category: list?.filters.category ?? null,
    jurisdiction: list?.filters.jurisdiction ?? null,
    place,
    facets: list?.feed.facets ?? null,
    ...common,
  };
  const picks = asked.get("selected") === "true";
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar under="/topics" {...conditions}>
        <div className="hidden lg:block">
          <BackButton to="/topics" />
        </div>
        <header className="pt-3 lg:pt-1">
          <h1 data-page-title="" className="flex items-center gap-3 text-[34px] font-bold leading-[41px] text-ink">
            {mark && <Mark letter={mark} size="lg" />}
            <span className="min-w-0 text-pretty break-words">{topic.label}</span>
          </h1>
          <p lang={locale === "en" ? "zh-CN" : undefined} className="mt-2 max-w-[640px] text-pretty text-[17px] leading-[25px] text-ink-2">
            {topic.definition}
          </p>
          <p className="num mt-1 text-[15px] leading-[22px] text-ink-3">
            <Swap id={topic.total} roll>
              {fill(own.total[topic.basis], { total: count(topic.total) })}
            </Swap>
            {" · "}
            <Swap id={topic.recent} roll>
              {fill(own.recent, { count: count(topic.recent) })}
            </Swap>
          </p>
          {related.length > 0 && (
            <nav aria-label={own.related} className="mt-3 flex flex-wrap items-center gap-2 text-[15px] leading-5 text-ink-3">
              <span aria-hidden="true" className="mr-1">
                {own.related}
              </span>
              {related.map(({ slug, label }) => (
                <Link
                  key={slug}
                  to={to(`/topics/${slug}`)}
                  className="press inline-flex min-h-11 items-center rounded-full bg-bg-sunk px-4 font-medium text-ink dark:bg-bg-muted/60"
                >
                  {label}
                </Link>
              ))}
            </nav>
          )}
        </header>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 pb-2.5 pt-4">
          <PillTabs
            size="lg"
            layoutId="topic-scope"
            label={own.scope}
            active={picks ? "picks" : "all"}
            locale={locale}
            words={words}
            items={[
              { key: "picks", label: words.picks, to: hrefWith(base, asked, { selected: "true" }) },
              { key: "all", label: words.all, to: hrefWith(base, asked, { selected: null }) },
            ]}
          />
          <Link to={to(laws)} className={`${TEXT_BUTTON} ml-auto`}>
            {navLabel("/policies", locale)} <Icon name="chevronRight" size={16} />
          </Link>
          <div className="flex w-full lg:-order-1 lg:w-[360px]">
            <SearchField
              q={q}
              pathOf={(next) => hrefWith(base, asked, { q: next, ...(next ? {} : { tab: null }) })}
              size="md"
              label={fill(own.search, { name: topic.label })}
              clearLabel={words.clear}
              longest={200}
              found={list?.filters.q && !unanswered ? fill(words.foundCount, { count: list.feed.total }) : null}
            />
          </div>
        </div>
      </FeedBar>
      {!list ? (
        <NoSuchDays fault={fault!} {...common} />
      ) : (
        <>
          <FeedPanel {...conditions} />
          <div data-waiting={pending} className="waiting">
            <FeedList
              read={list}
              topic={topic.slug}
              none={{
                title: list.filters.selected ? own.noPicks : own.none,
                way: (
                  <Link to={to(list.filters.selected ? hrefWith(base, asked, { selected: null }) : "/all")} className={TEXT_BUTTON}>
                    {own.seeAll}
                  </Link>
                ),
              }}
              wider={
                <Link to={to(`/all?q=${encodeURIComponent(list.filters.q ?? "")}`)} className={TEXT_BUTTON}>
                  {own.everywhere}
                </Link>
              }
              {...common}
            />
          </div>
        </>
      )}
    </div>
  );
}
