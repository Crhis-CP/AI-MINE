// The rewritten policy home (TASK-0924), after docs/design/reader-ios-quality.md. Without list conditions the page
// opens on 本周重要法规 (the week's documents ordered by importance, /api/site/policies?week=…&order=importance), then
// by country, by topic and the latest; with any list condition (the old page's parameters, theme=all and theme=none
// included) it is the filtered list. Each home block reads on its own and fails on its own; the list's failure is the
// page's. The old page (modules/policy/web/policies.tsx) stays the default until TASK-0926 switches the page.
import { useState } from "react";
import { data, Form, Link, useLocation } from "react-router";
import { PolicyListQuery, schemas as publicSchemas } from "@amp/contracts/http/public";
import type { PolicyCard } from "@amp/contracts/http/public";
import { addDays, beijingDate, isoWeekLabel, isoWeekRange } from "@amp/contracts/time";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { fill, type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Pagination } from "../feed/days.tsx";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { Icon } from "../shell/icons.tsx";
import { Group, NavRow, PolicyRow, Quiet, Section } from "../policies/ui.tsx";
import { NATURES, type PolicyWords, policyWords, STAGES, THEMES, type ThemeKey } from "../policies/words.ts";
import type { Route } from "./+types/policies";

const ALL_THEMES = "all",
  NO_THEME = "none";
/** The address parameters that make the page a list. */
const LIST_KEYS = ["jurisdiction", "theme", "q", "nature", "stage", "from", "to", "week", "order", "page"] as const;
/** How many of a week the home shows before “view all”; below MIN the previous week follows. */
const WEEK_SHOWN = 8,
  WEEK_MIN = 3,
  PAGE_SIZE = 20;
type Listing = ReturnType<typeof publicSchemas.PolicyListResponse.parse>;
type Scope = ReturnType<typeof publicSchemas.PolicyScopeList.parse>;

/** The week a reader on the Beijing calendar is in, its dates, and the week before. */
function weekOf(now: number) {
  const week = isoWeekLabel(beijingDate(now));
  const range = isoWeekRange(week)!;
  const previous = isoWeekLabel(addDays(range.start, -7));
  return { week, range, previous, previousRange: isoWeekRange(previous)! };
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const base = siteAddress();
  const theme = params.get("theme");
  const allThemes = theme === ALL_THEMES,
    noTheme = theme === NO_THEME;
  const input = Object.fromEntries([...params].filter(([key, value]) => value && !(key === "theme" && (allThemes || noTheme))));
  const parsed = PolicyListQuery.safeParse({ ...input, page_size: PAGE_SIZE });
  const repeated = [...params.keys()].some((key) => params.getAll(key).length > 1);
  const isList = LIST_KEYS.some((key) => params.has(key));
  const headers = { "Cache-Control": "no-store" };
  const read = <T,>(path: string, schema: { parse(value: unknown): T }, query: Record<string, string | number | undefined> = {}) =>
    readSite(request, path, schema, query).then(({ body }) => body);
  const list = (query: Record<string, string | number | undefined>) => read("/api/site/policies", publicSchemas.PolicyListResponse, query);
  const scopeRead = read("/api/site/policies/scope", publicSchemas.PolicyScopeList).catch(() => null);
  const themeCounts = (query: Record<string, string | undefined>) =>
    Promise.all(
      THEMES.map((key) =>
        list({ ...query, theme: key, page_size: 1 }).then(
          (r) => r.total,
          () => null,
        ),
      ),
    ).then((totals) => Object.fromEntries(THEMES.map((key, i) => [key, totals[i]])) as Record<ThemeKey, number | null>);

  if (!parsed.success || repeated) {
    return data(
      { mode: "list" as const, base, status: 400 as const, filters: input, allThemes, noTheme, listing: null, scope: await scopeRead, counts: null },
      { status: 400, headers },
    );
  }
  const query = parsed.data;

  if (!isList) {
    const now = weekOf(Date.now());
    const [week, previous, scope, counts, latest] = await Promise.all([
      list({ week: now.week, order: "importance", page_size: 50 }).catch(() => null),
      list({ week: now.previous, order: "importance", page_size: WEEK_SHOWN }).catch(() => null),
      scopeRead,
      themeCounts({}),
      list({ page_size: 5 }).catch(() => null),
    ]);
    if (!week || !latest) markDegraded();
    return data({ mode: "home" as const, base, now, week, previous, scope, counts, latest }, { headers });
  }

  const { page_size: _size, ...filters } = query;
  const onlyPlace = !!query.jurisdiction && !theme && LIST_KEYS.every((key) => key === "jurisdiction" || !params.has(key));
  let listing: Promise<Listing>;
  if (noTheme) {
    // Documents not given a theme yet: none on the card shown and none in any theme's answer. The API matches a theme on
    // every current language version of a document, not only the card shown, so a theme's answer can hold a document
    // whose shown card has no theme (as the old page does, Codex review #352). Bounded: past 20 pages the list fails.
    const every = async (q: Record<string, string | number | undefined>) => {
      const first = await list({ ...q, page: 1, page_size: 50 });
      const pages = Math.ceil(first.total / 50);
      if (pages > 20) throw new Error("too many documents to list without a theme");
      const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => list({ ...q, page: i + 2, page_size: 50 })));
      return { first, items: [first, ...rest].flatMap((p) => p.items) };
    };
    listing = (async () => {
      const [all, ...themed] = await Promise.all([every(filters), ...THEMES.map((key) => every({ ...filters, theme: key }))]);
      const withTheme = new Set(themed.flatMap((answer) => answer.items.map((card) => card.id)));
      const items = all.items.filter((card) => card.themes.length === 0 && !withTheme.has(card.id));
      return {
        ...all.first,
        items: items.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE),
        page: query.page,
        page_size: PAGE_SIZE,
        total: items.length,
      };
    })();
  } else listing = list({ ...filters, page_size: PAGE_SIZE });
  const [listed, scope, counts] = await Promise.all([
    listing.catch(() => null),
    scopeRead,
    onlyPlace ? themeCounts({ jurisdiction: query.jurisdiction }) : Promise.resolve(null),
  ]);
  const status = listed ? 200 : 503;
  if (!listed) markDegraded();
  return data({ mode: "list" as const, base, status, filters: query, allThemes, noTheme, listing: listed, scope, counts, onlyPlace }, { status, headers });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = policyWords(locale);
  const keys = [...new URLSearchParams(location.search).keys()];
  return pageMeta({
    base: loaderData?.base ?? siteAddress(),
    locale,
    title: words.title,
    description: words.lead,
    path: `/policies${location.search}`,
    noindex: keys.some((key) => key !== "page"),
  });
}

/** The operator's restart switch, as the old page shows it: paused or the pilot, and where the notice is. */
function UpdateNotice({ updates, words, locale }: { updates: Scope["updates"] | undefined; words: PolicyWords; locale: Locale }) {
  if (!updates) return null;
  return (
    <p className="mt-3 px-1 text-[13px] leading-[18px] text-ink-3" data-policy-updates={updates}>
      <span className="font-medium text-ink-2">{updates === "pilot" ? words.pilot : words.paused}</span>
      {" · "}
      {updates === "pilot" ? words.pilotBody : words.pausedBody}{" "}
      <Link to={localizedPath("/changelog", locale)} className="whitespace-nowrap text-accent underline underline-offset-2">
        {words.notice}
      </Link>
    </p>
  );
}

function SearchBox({ q, keep, words, locale }: { q?: string; keep: Record<string, string | undefined>; words: PolicyWords; locale: Locale }) {
  const [value, setValue] = useState(q ?? "");
  return (
    <Form method="get" action={localizedPath("/policies", locale)} role="search" className="mt-4 flex gap-2" data-policy-search>
      {Object.entries(keep).map(([key, v]) => (v ? <input key={key} type="hidden" name={key} value={v} /> : null))}
      <label className="relative min-w-0 flex-1">
        <span className="sr-only">{words.searchLabel}</span>
        <Icon name="search" size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-4" />
        <input
          name="q"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={words.searchPlaceholder}
          maxLength={120}
          autoComplete="off"
          enterKeyHint="search"
          className="h-11 w-full rounded-full border border-line-strong bg-surface pl-10 pr-4 text-[16px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]"
        />
      </label>
      <button type="submit" className="press h-11 shrink-0 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast">
        {words.search}
      </button>
    </Form>
  );
}

/** 法规 / 周报 / 月报: the reports keep a real country and theme, as the old tabs did. */
function SectionTabs({ filters, words, locale }: { filters: Record<string, unknown>; words: PolicyWords; locale: Locale }) {
  const keep = new URLSearchParams();
  for (const key of ["jurisdiction", "theme"] as const) {
    const value = filters[key];
    if (typeof value === "string" && value) keep.set(key, value);
  }
  const report = (kind: string) => {
    const next = new URLSearchParams(keep);
    next.set("kind", kind);
    return localizedPath(`/policies/reports?${next}`, locale);
  };
  return (
    <div className="mt-5">
      <PillTabs
        items={[
          { key: "policies", label: words.tabPolicies, to: localizedPath("/policies", locale) },
          { key: "weekly", label: words.tabWeekly, to: report("weekly") },
          { key: "monthly", label: words.tabMonthly, to: report("monthly") },
        ]}
        active="policies"
        layoutId="policy-sections"
        size="sm"
        label={words.tabsLabel}
        locale={locale}
        words={feedWords(locale)}
      />
    </div>
  );
}

const shortDate = (date: string, locale: Locale) => {
  const [, m, d] = date.split("-").map(Number);
  return locale === "en" ? new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : `${m}月${d}日`;
};

function WeekBlock({
  id,
  title,
  range,
  week,
  listing,
  limit,
  words,
  locale,
}: {
  id: string;
  title: string;
  range: { start: string; end: string };
  week: string;
  listing: Listing;
  limit: number;
  words: PolicyWords;
  locale: Locale;
}) {
  const shown = listing.items.slice(0, limit);
  const more = listing.total > shown.length;
  return (
    <Section
      id={id}
      title={title}
      aside={
        <span>
          {fill(words.weekRange, { start: shortDate(range.start, locale), end: shortDate(range.end, locale) })}
          {listing.total > 0 && <> · {fill(words.weekCount, { count: listing.total })}</>}
        </span>
      }
    >
      <Group label={title}>
        {shown.map((card) => (
          <PolicyRow key={card.id} card={card} words={words} locale={locale} />
        ))}
      </Group>
      {more && (
        <p className="mt-2 px-1 text-right">
          <Link to={localizedPath(`/policies?week=${week}&order=importance`, locale)} className="text-[13px] font-medium text-accent">
            {fill(words.viewAll, { count: listing.total })} →
          </Link>
        </p>
      )}
    </Section>
  );
}

function Home({
  loaderData,
  words,
  locale,
}: {
  loaderData: Extract<Route.ComponentProps["loaderData"], { mode: "home" }>;
  words: PolicyWords;
  locale: Locale;
}) {
  const { now, week, previous, scope, counts, latest } = loaderData;
  const to = (path: string) => localizedPath(path, locale);
  const showPrevious = !!week && week.total < WEEK_MIN && !!previous && previous.total > 0;
  const groups = [
    ["country", words.countries],
    ["organization", words.organizations],
  ] as const;
  const empty = scope?.items.filter((i) => i.readable_count === 0 && i.jurisdiction.kind !== "subdivision") ?? [];
  return (
    <>
      {!week ? (
        <Section id="policy-week" title={words.thisWeek}>
          <Quiet title={words.weekFailed}>{words.weekFailedBody}</Quiet>
        </Section>
      ) : week.total === 0 && !showPrevious ? (
        <Section id="policy-week" title={words.thisWeek}>
          <Quiet title={words.weekEmpty}>{words.weekEmptyBody}</Quiet>
        </Section>
      ) : week.total === 0 ? (
        <Section
          id="policy-week"
          title={words.thisWeek}
          aside={fill(words.weekRange, { start: shortDate(now.range.start, locale), end: shortDate(now.range.end, locale) })}
        >
          <Quiet title={words.weekEmpty}>{words.weekEmptyBody}</Quiet>
        </Section>
      ) : (
        <WeekBlock id="policy-week" title={words.thisWeek} range={now.range} week={now.week} listing={week} limit={WEEK_SHOWN} words={words} locale={locale} />
      )}
      {showPrevious && (
        <WeekBlock
          id="policy-last-week"
          title={words.lastWeek}
          range={now.previousRange}
          week={now.previous}
          listing={previous}
          limit={WEEK_SHOWN}
          words={words}
          locale={locale}
        />
      )}
      {week && week.total > 0 && <p className="mt-2 px-1 text-[12px] leading-4 text-ink-4">{words.weekOrderNote}</p>}

      <Section id="policy-countries" title={words.byCountry} note={scope ? words.byCountryNote : undefined}>
        {!scope ? (
          <Quiet
            title={words.countryFailed}
            action={
              <Link to="." reloadDocument className="text-accent underline">
                {words.retry}
              </Link>
            }
          />
        ) : (
          <div className="space-y-4">
            {groups.map(([kind, label]) => {
              const items = scope.items.filter((i) => i.jurisdiction.kind === kind && i.readable_count > 0);
              if (!items.length) return null;
              return (
                <div key={kind}>
                  <h3 className="mb-1.5 px-1 text-[13px] font-medium uppercase tracking-wide text-ink-4">{label}</h3>
                  <Group label={label}>
                    {items.map((i) => (
                      <NavRow
                        key={i.jurisdiction.code}
                        to={to(`/policies?jurisdiction=${encodeURIComponent(i.jurisdiction.code)}`)}
                        label={words.place(i.jurisdiction)}
                        count={i.readable_count}
                      />
                    ))}
                  </Group>
                </div>
              );
            })}
            {empty.length > 0 && (
              <p className="px-1 text-[13px] leading-[18px] text-ink-4" data-testid="policy-empty-jurisdictions">
                {words.noneYet}
                {empty.map((i, n) => (
                  <span key={i.jurisdiction.code}>
                    {n > 0 && "、"}
                    <Link to={to(`/policies?jurisdiction=${encodeURIComponent(i.jurisdiction.code)}`)} className="hover:text-accent">
                      {words.place(i.jurisdiction)}
                    </Link>
                  </span>
                ))}
              </p>
            )}
          </div>
        )}
      </Section>

      <Section id="policy-themes" title={words.byTheme} note={words.themeNote}>
        <Group label={words.byTheme}>
          {THEMES.map((key) => (
            <NavRow key={key} to={to(`/policies?theme=${key}`)} label={words.theme(key)} count={counts?.[key] ?? null} />
          ))}
        </Group>
      </Section>

      <Section
        id="policy-latest"
        title={words.latest}
        aside={
          latest && latest.total > 5 ? (
            <Link to={to(`/policies?theme=${ALL_THEMES}`)} className="font-medium text-accent">
              {fill(words.viewAll, { count: latest.total })} →
            </Link>
          ) : undefined
        }
      >
        {!latest ? (
          <Quiet title={words.listFailed}>{words.listFailedBody}</Quiet>
        ) : latest.items.length === 0 ? (
          <Quiet title={words.listEmpty}>{words.listEmptyBody}</Quiet>
        ) : (
          <Group label={words.latest}>
            {latest.items.map((card) => (
              <PolicyRow key={card.id} card={card} words={words} locale={locale} />
            ))}
          </Group>
        )}
      </Section>
    </>
  );
}

/** One row of filter choices (nature, stage): “any” first, the chosen one marked, each a link that keeps the rest. */
function ChoiceRow({
  name,
  label,
  values,
  current,
  href,
  text,
}: {
  name: string;
  label: string;
  values: readonly string[];
  current?: string;
  href: (value?: string) => string;
  text: (v: string) => string | null;
}) {
  const chip = (active: boolean) =>
    `press inline-flex h-8 items-center whitespace-nowrap rounded-full px-3 text-[13px] ${active ? "bg-ink text-surface dark:bg-ink dark:text-bg" : "bg-surface text-ink-2 ring-1 ring-line hover:text-ink"}`;
  return (
    <div className="flex items-center gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" data-policy-choice={name}>
      <span className="shrink-0 text-[13px] text-ink-4">{label}</span>
      <Link to={href()} className={chip(!current)} aria-current={!current ? "true" : undefined}>
        {text("") ?? ""}
      </Link>
      {values.map((value) => (
        <Link key={value} to={href(value)} className={chip(current === value)} aria-current={current === value ? "true" : undefined}>
          {text(value)}
        </Link>
      ))}
    </div>
  );
}

function List({
  loaderData,
  words,
  locale,
}: {
  loaderData: Extract<Route.ComponentProps["loaderData"], { mode: "list" }>;
  words: PolicyWords;
  locale: Locale;
}) {
  const { status, filters, allThemes, noTheme, listing, scope, counts } = loaderData;
  const onlyPlace = "onlyPlace" in loaderData && loaderData.onlyPlace;
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const to = (path: string) => localizedPath(path, locale);
  const f = filters as Record<string, string | number | undefined>;
  const jurisdiction = typeof f.jurisdiction === "string" ? f.jurisdiction : undefined;
  const known = jurisdiction
    ? (scope?.items.find((i) => i.jurisdiction.code === jurisdiction)?.jurisdiction ??
      listing?.items.flatMap((p) => p.jurisdictions).find((j) => j.code === jurisdiction))
    : null;
  const place = jurisdiction ? words.place(known ?? { code: jurisdiction, label: jurisdiction }) : null;
  const themeLabel = noTheme ? words.noTheme : typeof f.theme === "string" ? words.theme(f.theme) : allThemes ? words.allThemes : null;
  const weekRange = typeof f.week === "string" ? isoWeekRange(f.week) : null;
  const with_ = (key: string, value?: string) => {
    const next = new URLSearchParams(params);
    next.delete("page");
    if (value) next.set(key, value);
    else next.delete(key);
    return `/policies?${next}`;
  };
  const crumbs = [
    { label: words.allPolicies, to: to("/policies") },
    ...(place ? [{ label: place, to: themeLabel ? to(`/policies?jurisdiction=${encodeURIComponent(jurisdiction!)}`) : undefined }] : []),
    ...(themeLabel ? [{ label: themeLabel }] : []),
    ...(weekRange ? [{ label: `${shortDate(weekRange.start, locale)} – ${shortDate(weekRange.end, locale)}` }] : []),
  ];
  const heading = typeof f.q === "string" ? fill(words.resultsFor, { q: f.q }) : (themeLabel ?? place ?? (weekRange ? crumbs.at(-1)!.label : words.allThemes));
  const pages = listing ? Math.max(1, Math.ceil(listing.total / PAGE_SIZE)) : 1;
  return (
    <>
      <nav aria-label={words.breadcrumb} className="mt-5 flex flex-wrap items-center gap-1 px-1 text-[13px] text-ink-3">
        {crumbs.map((crumb, i) => (
          <span key={`${crumb.to ?? ""}|${crumb.label}`} className="flex items-center gap-1">
            {i > 0 && <Icon name="chevronRight" size={12} className="text-ink-4" />}
            {crumb.to ? (
              <Link to={crumb.to} className="hover:text-accent">
                {crumb.label}
              </Link>
            ) : (
              <span aria-current="page" className="text-ink-2">
                {crumb.label}
              </span>
            )}
          </span>
        ))}
      </nav>
      <h2 className="mt-3 px-1 text-[22px] font-semibold leading-[28px] text-ink" data-policy-heading>
        {heading}
      </h2>
      {status === 400 ? (
        <div className="mt-4">
          <Quiet title={words.badRequest}>{words.badRequestBody}</Quiet>
        </div>
      ) : !listing ? (
        <div className="mt-4">
          <Quiet title={words.listFailed}>{words.listFailedBody}</Quiet>
        </div>
      ) : (
        <>
          {onlyPlace && counts && listing.total > 0 && (
            <Section id="policy-place-themes" title={fill(words.themesOf, { place: place ?? "" })} note={words.themeNote}>
              <Group label={fill(words.themesOf, { place: place ?? "" })}>
                {THEMES.filter((key) => counts[key] !== 0).map((key) => (
                  <NavRow
                    key={key}
                    to={to(`/policies?jurisdiction=${encodeURIComponent(jurisdiction!)}&theme=${key}`)}
                    label={words.theme(key)}
                    count={counts[key]}
                  />
                ))}
              </Group>
            </Section>
          )}
          <div className="mt-5 space-y-2">
            <ChoiceRow
              name="nature"
              label={words.natureLabel}
              values={NATURES}
              current={typeof f.nature === "string" ? f.nature : undefined}
              href={(v) => to(with_("nature", v))}
              text={(v) => (v ? words.nature(v) : words.any)}
            />
            <ChoiceRow
              name="stage"
              label={words.stageLabel}
              values={STAGES}
              current={typeof f.stage === "string" ? f.stage : undefined}
              href={(v) => to(with_("stage", v))}
              text={(v) => (v ? words.stage(v) : words.any)}
            />
          </div>
          {listing.total === 0 ? (
            <div className="mt-4">
              {onlyPlace ? (
                <Quiet title={fill(words.placeEmpty, { name: place ?? "" })}>{words.placeEmptyBody}</Quiet>
              ) : (
                <Quiet title={words.listEmpty}>{words.listEmptyBody}</Quiet>
              )}
            </div>
          ) : (
            <section aria-labelledby="policy-results" className="mt-4">
              <p id="policy-results" className="mb-2 px-1 text-[13px] text-ink-4">
                {fill(words.results, { count: listing.total })}
                {pages > 1 && <> · {fill(words.pageOf, { page: listing.page, pages })}</>}
              </p>
              <Group label={heading}>
                {listing.items.map((card: PolicyCard) => (
                  <PolicyRow key={card.id} card={card} words={words} locale={locale} />
                ))}
              </Group>
              <Pagination
                page={listing.page}
                pageCount={pages}
                href={(p) => {
                  const next = new URLSearchParams(params);
                  next.set("page", String(p));
                  return `/policies?${next}`;
                }}
                words={feedWords(locale)}
                locale={locale}
              />
            </section>
          )}
        </>
      )}
    </>
  );
}

export default function Policies({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const words = policyWords(locale);
  const filters = loaderData.mode === "list" ? (loaderData.filters as Record<string, unknown>) : {};
  const keep = {
    jurisdiction: typeof filters.jurisdiction === "string" ? filters.jurisdiction : undefined,
    theme:
      loaderData.mode === "list"
        ? typeof filters.theme === "string"
          ? filters.theme
          : loaderData.noTheme
            ? NO_THEME
            : loaderData.allThemes
              ? ALL_THEMES
              : undefined
        : undefined,
  };
  return (
    <div className="mx-auto max-w-[860px] pb-12 pt-4 lg:pt-2" data-policies data-policy-mode={loaderData.mode}>
      <header className="px-1">
        <h1 className="text-[34px] font-bold leading-[41px] text-ink lg:text-[28px] lg:leading-[34px]">{words.title}</h1>
        <p className="mt-2 max-w-[62ch] text-[15px] leading-[22px] text-ink-3">{words.lead}</p>
      </header>
      <SearchBox q={typeof filters.q === "string" ? filters.q : undefined} keep={keep} words={words} locale={locale} />
      <UpdateNotice updates={loaderData.scope?.updates} words={words} locale={locale} />
      <SectionTabs filters={filters} words={words} locale={locale} />
      {loaderData.mode === "home" ? (
        <Home loaderData={loaderData} words={words} locale={locale} />
      ) : (
        <List loaderData={loaderData} words={words} locale={locale} />
      )}
    </div>
  );
}
