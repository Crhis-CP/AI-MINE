// The copies of one document that this site has made public, newest first.
import { schemas } from "@amp/contracts/http/public";
import { useState } from "react";
import { localeOf } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useStillTrue } from "../lib/still-true.ts";
import { BackBar } from "../parts/back-bar.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Facts } from "../parts/facts.tsx";
import { IntentLink, Link } from "../parts/link.tsx";
import { ROW_CARD, ROWS } from "../parts/list.tsx";
import { Said } from "../parts/said.tsx";
import { MoreSheet } from "../parts/share.tsx";
import { PolicyError, Rest, useLawReports } from "../policy-reports/frame.tsx";
import { PART, useWhole } from "../policy-reports/rest.ts";
import { historyView } from "../policy-reports/view.ts";
import { lawReportWords } from "../policy-reports/words.ts";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/policy-history";

export async function loader({ request, params: { id } }: Route.LoaderArgs) {
  const { pathname, searchParams } = new URL(request.url);
  const source = `/api/site/policies/${encodeURIComponent(id)}/history`;
  const { body } = await readSite(request, source, schemas.PolicyHistoryPage, { limit: PART, cursor: searchParams.get("cursor") });
  return {
    history: historyView(body, localeOf(pathname)),
    document: `/policies/${encodeURIComponent(id)}`,
    source: `${source}?limit=${PART}`,
    base: siteAddress(),
  };
}

export const headers = () => ({ "Cache-Control": "no-store" });

export function meta({ loaderData, location }: Route.MetaArgs) {
  // A page that could not be read says so itself.
  if (!loaderData) return [];
  const locale = localeOf(location.pathname);
  const { base, document } = loaderData;
  return pageMeta({ base, locale, title: lawReportWords(locale).copiesTitle, path: `${document}/history`, noindex: true });
}

export const ErrorBoundary = () => <PolicyError />;

export default function PolicyHistoryPage({ loaderData: { history, document, source, base } }: Route.ComponentProps) {
  const { locale, words, lang, marked, to } = useLawReports();
  const [more, setMore] = useState(false);
  const { whole, failed, box } = useWhole(
    source,
    history,
    (answer, { shapes, view }) => view.historyView(shapes.PolicyHistoryPage.parse(answer), locale),
    (here, part, view) => view.joinHistory(here, part),
  );
  useStillTrue(source, history.version);
  return (
    <div className="pb-6 lg:pb-10">
      <BackBar to={document} name={words.thisDocument} onMore={() => setMore(true)} />
      <header className="pb-5 pt-3 lg:pt-1">
        <h1 className="text-[34px] font-bold leading-[43px] text-ink">{words.copiesTitle}</h1>
        <p className="mt-1.5 max-w-[60em] text-pretty text-[15px] leading-6 text-ink-3">{words.copiesText}</p>
      </header>
      <div ref={box} className="grid gap-4">
        {whole.copies.length ? (
          <ol className={`${ROW_CARD} ${ROWS}`}>
            {whole.copies.map(({ key, to: copy, compare, current, title, facts, days }) => (
              <li key={key} data-stays="" className="relative flex flex-wrap items-center gap-x-5 press-row px-4 py-3.5 hover:bg-accent-softer lg:px-[22px]">
                <div className="min-w-0 flex-1 basis-[280px]">
                  <h2 className="text-[17px] font-semibold leading-6 text-ink">
                    <IntentLink to={to(copy)} lang={lang(title)} className="feed-title after:absolute after:inset-0 after:content-['']">
                      {title}
                    </IntentLink>
                    {current && (
                      <span className="ml-2.5 inline-block rounded-mark bg-accent-soft px-2 text-[13px] font-semibold leading-[22px] text-accent-ink">
                        {words.current}
                      </span>
                    )}
                  </h2>
                  <Facts className="pointer-events-none mt-[3px]" facts={marked([...facts, ...days])} />
                </div>
                {compare && (
                  <Link to={to(compare)} className={`${TEXT_BUTTON} relative z-10`}>
                    {words.compare}
                  </Link>
                )}
                <Icon name="chevronRight" size={18} className="text-ink-4 max-sm:hidden" />
              </li>
            ))}
          </ol>
        ) : (
          <Said title={words.noCopies}>{words.noCopiesText}</Said>
        )}
        <Rest failed={failed} next={whole.next} />
      </div>
      <MoreSheet title={words.copiesTitle} url={`${base}${to(document)}/history`} open={more} onClose={() => setMore(false)} />
    </div>
  );
}
