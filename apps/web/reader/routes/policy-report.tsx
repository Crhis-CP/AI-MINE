// One weekly or monthly report on the laws: the documents that belong to it, by where they apply, and those it knows of
// but cannot explain yet.
import { PolicyReportDetailQuery, schemas } from "@amp/contracts/http/public";
import { useState } from "react";
import { data, useSearchParams } from "react-router";
import { localeOf } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { useAsked } from "../lib/asked.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { jumpTo } from "../lib/scroll.ts";
import { useStillTrue } from "../lib/still-true.ts";
import { ListBody } from "../parts/awaited.tsx";
import { BackBar } from "../parts/back-bar.tsx";
import { Banner, BANNER_BUTTON } from "../parts/banner.tsx";
import { Beside } from "../parts/columns.tsx";
import { Facts } from "../parts/facts.tsx";
import { IntentLink, Link } from "../parts/link.tsx";
import { ROW_CARD, ROWS } from "../parts/list.tsx";
import { Said } from "../parts/said.tsx";
import { Section } from "../parts/section.tsx";
import { MoreSheet, ShareMenu } from "../parts/share.tsx";
import { DocumentInIssue } from "../policy-reports/document.tsx";
import { conditionsOf, ReportFilters, withQuery } from "../policy-reports/filters.tsx";
import { Name, PolicyError, Rest, useLawReports } from "../policy-reports/frame.tsx";
import { PART, useWhole } from "../policy-reports/rest.ts";
import { reportView } from "../policy-reports/view.ts";
import type { Route } from "./+types/policy-report";

const REPORTS = "/policies/reports";

export async function loader({ request, params: { id } }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const asked = PolicyReportDetailQuery.safeParse({ limit: PART, ...Object.fromEntries([...url.searchParams].filter(([, value]) => value !== "")) });
  if (!asked.success) throw data(null, { status: 400 });
  const { cursor, ...query } = asked.data;
  const path = `/api/site${REPORTS}/${encodeURIComponent(id)}`;
  const { body } = await readSite(request, path, schemas.PolicyReport, { ...query, cursor });
  return {
    report: reportView(body, localeOf(url.pathname)),
    /** What the head calls it: its own title, in either language. */
    title: body.title,
    path: `${REPORTS}/${encodeURIComponent(body.id)}`,
    /** Where the same report is asked for again. */
    source: `${path}?${new URLSearchParams(Object.entries(query).flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])))}`,
    base: siteAddress(),
  };
}

export const headers = () => ({ "Cache-Control": "no-store" });

export function meta({ loaderData, location, params }: Route.MetaArgs) {
  // A page that could not be read says so itself.
  if (!loaderData) return [];
  return pageMeta({ base: loaderData.base, locale: localeOf(location.pathname), title: loaderData.title, path: `${REPORTS}/${params.id}` });
}

export const ErrorBoundary = () => <PolicyError list={REPORTS} />;

const PENDING = "report-pending",
  ABOUT = "report-about";

export default function PolicyReportPage({ loaderData: { report, path, source, base } }: Route.ComponentProps) {
  const { locale, words, lang, marked, to } = useLawReports();
  const [search] = useSearchParams();
  const { params, pending } = useAsked();
  const [more, setMore] = useState(false);
  const { whole, failed, box } = useWhole(
    source,
    report,
    (answer, { shapes, view }) => view.reportView(shapes.PolicyReport.parse(answer), locale),
    (here, part, view) => view.joinReport(here, part),
  );
  useStillTrue(source, report.version);
  const groups = whole.groups.filter(({ documents }) => documents.length > 0);
  const kind = report.monthly ? "monthly" : "weekly";
  const edition = search.get("edition");
  const sections = [
    ...groups.map(({ kind }) => ({ id: kind, label: words.groups[kind] })),
    { id: PENDING, label: words.pending },
    { id: ABOUT, label: words.about },
  ];
  const shared = { title: report.title, url: base + to(path) };
  return (
    <div className="pb-6 lg:pb-10">
      <BackBar to={withQuery(REPORTS, { ...conditionsOf(search), kind })} name={words.reportsShort} onMore={() => setMore(true)} />
      <header className="flex items-start justify-between gap-4 pb-5 pt-3 lg:pt-1">
        <div className="min-w-0">
          <h1 lang={lang(report.title)} className="text-pretty text-[34px] font-bold leading-[43px] text-ink">
            {report.title}
          </h1>
          <Facts className="mt-1.5" facts={[words.covers(report.period), words.documents(report.count), words.issued(report.issued)]} />
        </div>
        <div className="hidden shrink-0 lg:block">
          <ShareMenu {...shared} />
        </div>
      </header>
      {edition ? (
        <Banner data-report-earlier="">
          {words.earlier}
          <Link to={to(withQuery(path, conditionsOf(search)))} className={BANNER_BUTTON}>
            {words.toCurrent}
          </Link>
        </Banner>
      ) : (
        report.removed > 0 && (
          <Banner data-report-correction="">
            <span className="font-semibold">{words.correction}</span>
            {words.removed(report.removed)}
          </Banner>
        )
      )}
      <ReportFilters path={path} asked={params} places={report.places} keep={edition ? { edition } : {}} />
      <ListBody
        id={`${whole.version} ${search}`}
        pending={pending}
        className="flex flex-col gap-6 pt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start xl:grid-cols-[minmax(0,1fr)_392px]"
      >
        <div ref={box} className="flex min-w-0 flex-col gap-6">
          {groups.map(({ kind, documents }) => (
            <section key={kind} id={kind} tabIndex={-1} aria-labelledby={`${kind}-title`} className="scroll-mt-16 rounded-panel outline-none">
              <h2 id={`${kind}-title`} className="pb-2.5 text-[22px] font-bold leading-7">
                {words.groups[kind]}
              </h2>
              <ul className={`${ROW_CARD} ${ROWS}`}>
                {documents.map((document) => (
                  <DocumentInIssue key={document.id} document={document} />
                ))}
              </ul>
            </section>
          ))}
          {groups.length === 0 && whole.next === null && <Said title={words.noneHere[kind]}>{words.noneText}</Said>}
          <Rest failed={failed} next={whole.next} />
        </div>
        <Beside>
          <Section id={PENDING} title={words.pending}>
            {whole.pending.length ? (
              <ul className="mt-1">
                {whole.pending.map(({ id, title, part, facts }) => (
                  <li key={id}>
                    <IntentLink
                      to={to(`/policies/${encodeURIComponent(id)}`)}
                      className="press-row -mx-2 block rounded-control px-2 py-[11px] hover:text-accent"
                    >
                      <p className="text-[15px] leading-[22px]">
                        <Name title={title} part={part} />
                      </p>
                      <Facts className="mt-0.5" facts={marked(facts)} />
                    </IntentLink>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[15px] leading-6 text-ink-3">{words.noPending}</p>
            )}
          </Section>
          <Section id={ABOUT} title={words.about}>
            <ul className="mt-2 grid gap-2 text-[15px] leading-6 text-ink-3">
              {[...report.about, words.byAi].map((sentence) => (
                <li key={sentence} lang={lang(sentence)}>
                  {sentence}
                </li>
              ))}
            </ul>
          </Section>
        </Beside>
      </ListBody>
      <MoreSheet {...shared} open={more} onClose={() => setMore(false)} sections={sections} onSection={jumpTo} />
    </div>
  );
}
