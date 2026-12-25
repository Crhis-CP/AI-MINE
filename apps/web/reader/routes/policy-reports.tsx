// The laws' weekly and monthly reports, newest first.
import { PolicyReportQuery, schemas } from "@amp/contracts/http/public";
import { useRef } from "react";
import { data } from "react-router";

import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { localeOf } from "../i18n/locale.ts";
import { block } from "../laws/read.server.ts";
import { readSite } from "../lib/api.server.ts";
import { useAsked } from "../lib/asked.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useStillTrue } from "../lib/still-true.ts";
import { ListBody } from "../parts/awaited.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Facts } from "../parts/facts.tsx";
import { IntentLink, Link } from "../parts/link.tsx";
import { ROW_CARD, ROWS } from "../parts/list.tsx";
import { Pagination } from "../parts/pagination.tsx";
import { Said } from "../parts/said.tsx";
import { conditionsOf, ReportFilters, withQuery } from "../policy-reports/filters.tsx";
import { PolicyError, Top, useLawReports } from "../policy-reports/frame.tsx";
import { placeNames, reportRows } from "../policy-reports/view.ts";
import { lawReportWords } from "../policy-reports/words.ts";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/policy-reports";

const REPORTS = "/policies/reports";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const asked = PolicyReportQuery.safeParse({ kind: "weekly", ...Object.fromEntries([...url.searchParams].filter(([, value]) => value !== "")) });
  if (!asked.success) throw data(null, { status: 400 });
  const query = asked.data;
  const [{ body: list }, scope] = await Promise.all([
    // The list itself is always there: whatever the service answers instead of it, it is this reading that failed.
    readSite(request, `/api/site${REPORTS}`, schemas.PolicyReportList, query).catch(() => {
      throw data(null, { status: 503 });
    }),
    block(readSite(request, "/api/site/policies/scope", schemas.PolicyScopeList)),
  ]);
  const locale = localeOf(url.pathname);
  return {
    ...reportRows(list, locale),
    kind: query.kind,
    page: list.page,
    pageCount: Math.max(list.page + Number(list.has_more), Math.ceil(list.total / list.page_size)),
    version: list.content_version,
    /** Where the same list is asked for again. */
    source: `/api/site${REPORTS}?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`,
    places: placeNames(scope?.items.map(({ jurisdiction }) => jurisdiction) ?? [], locale),
    base: siteAddress(),
  };
}

export const headers = () => ({ "Cache-Control": "no-store" });

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  // A page that could not be read says so itself.
  if (!loaderData) return [];
  return pageMeta({ base: loaderData.base, locale, title: lawReportWords(locale).reports, path: location.pathname + location.search });
}

/** Which reports, and what they are narrowed to; lit as they are chosen. */
function ReportsTop({ places, heading = false }: { places: Array<{ value: string; name: string }>; heading?: boolean }) {
  const { locale, words } = useLawReports();
  const { params } = useAsked();
  const asked = params.get("kind") === "monthly" ? "monthly" : "weekly";
  const conditions = conditionsOf(params);
  return (
    <>
      <Top />
      {heading && <h1 className="pb-4 pt-3 text-[34px] font-bold leading-[43px] text-ink lg:pt-1">{words.reports}</h1>}
      <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-3">
        <PillTabs
          items={(["weekly", "monthly"] as const).map((key) => ({ key, label: words.kind[key], to: withQuery(REPORTS, { ...conditions, kind: key }) }))}
          active={asked}
          layoutId="law-reports"
          size="lg"
          label={words.kinds}
          locale={locale}
          words={feedWords(locale)}
        />
        <ReportFilters path={REPORTS} asked={params} places={places} keep={{ kind: asked }} />
      </div>
    </>
  );
}

/** The reports could not be read: the reader stays among them, with the other kind where it was. */
export function ErrorBoundary() {
  return (
    <div className="pb-6">
      <ReportsTop places={[]} />
      <PolicyError list={REPORTS} />
    </div>
  );
}

export default function PolicyReportsPage({ loaderData: { rows, note, kind, page, pageCount, version, source, places } }: Route.ComponentProps) {
  const { locale, words, lang, to } = useLawReports();
  const { params, pending } = useAsked();
  const conditions = conditionsOf(params);
  const size = params.get("page_size");
  const narrowed = Object.keys(conditions).length > 0;
  const list = useRef<HTMLDivElement>(null);
  useStillTrue(source, version);
  return (
    <div className="pb-6 lg:pb-10">
      <ReportsTop places={places} heading />
      <ListBody id={`${version} ${kind} ${page}`} pending={pending} className="pt-5 lg:pt-6">
        <div ref={list} className="scroll-mt-16">
          {rows.length ? (
            <ul className={`${ROW_CARD} ${ROWS}`}>
              {rows.map((report) => (
                <li key={report.id}>
                  <IntentLink
                    to={to(withQuery(`${REPORTS}/${encodeURIComponent(report.id)}`, conditions))}
                    className="press-row grid grid-cols-[minmax(0,1fr)_20px] items-center gap-x-3 px-4 py-3.5 hover:bg-accent-softer lg:px-[22px]"
                  >
                    <div className="min-w-0">
                      <h2 lang={lang(report.title)} className="text-[17px] font-semibold leading-6 text-ink">
                        {report.title}
                      </h2>
                      <Facts className="mt-[3px]" facts={[report.period, words.documents(report.count), words.issued(report.issued)]} />
                      {[report.summary, report.note].map(
                        (text) =>
                          text && (
                            <p key={text} lang={lang(text)} className="mt-1 max-w-[60em] text-[15px] leading-[22px] text-ink-3">
                              {text}
                            </p>
                          ),
                      )}
                    </div>
                    <Icon name="chevronRight" size={18} className="text-ink-4" />
                  </IntentLink>
                </li>
              ))}
            </ul>
          ) : (
            <Said
              title={(narrowed ? words.noneHere : words.none)[kind]}
              action={
                narrowed && (
                  <Link to={to(withQuery(REPORTS, { kind }))} className={TEXT_BUTTON}>
                    {words.clear}
                  </Link>
                )
              }
            >
              {words.noneText}
            </Said>
          )}
        </div>
        {note && (
          <p lang={lang(note)} className="mt-4 max-w-[60em] text-[13px] leading-5 text-ink-4">
            {note}
          </p>
        )}
        <Pagination
          page={page}
          pageCount={pageCount}
          href={(p) => withQuery(REPORTS, { ...conditions, kind, ...(p > 1 && { page: String(p) }), ...(size && { page_size: size }) })}
          list={list}
          words={feedWords(locale)}
          locale={locale}
        />
      </ListBody>
    </div>
  );
}
