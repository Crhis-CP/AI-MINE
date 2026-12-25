// Documents that name each other in their own words, in the order they came.
import { schemas } from "@amp/contracts/http/public";
import { localeOf } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useStillTrue } from "../lib/still-true.ts";
import { Facts } from "../parts/facts.tsx";
import { IntentLink } from "../parts/link.tsx";
import { ROW_CARD, ROWS } from "../parts/list.tsx";
import { Name, PolicyError, Top, useLawReports } from "../policy-reports/frame.tsx";
import { type ThreadView, threadView } from "../policy-reports/view.ts";
import { lawReportWords } from "../policy-reports/words.ts";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/policy-thread";

export async function loader({ request, params: { id } }: Route.LoaderArgs) {
  const path = `/policy-threads/${encodeURIComponent(id)}`;
  const { body } = await readSite(request, `/api/site${path}`, schemas.PolicyThread);
  return { thread: threadView(body, localeOf(new URL(request.url).pathname)), path, base: siteAddress() };
}

export const headers = () => ({ "Cache-Control": "no-store" });

export function meta({ loaderData, location }: Route.MetaArgs) {
  // A page that could not be read says so itself.
  if (!loaderData) return [];
  const locale = localeOf(location.pathname);
  return pageMeta({ base: loaderData.base, locale, title: lawReportWords(locale).chain, path: loaderData.path, noindex: true });
}

export const ErrorBoundary = () => <PolicyError />;

function Step({ step: { iso, date, relation, document } }: { step: ThreadView["steps"][number] }) {
  const { words, lang, marked, to } = useLawReports();
  return (
    <li className="press-row relative grid grid-cols-[minmax(0,1fr)_20px] items-center gap-x-3 px-4 py-3.5 hover:bg-accent-softer lg:grid-cols-[168px_minmax(0,1fr)_20px] lg:gap-x-5 lg:px-[22px]">
      <div className="num self-start text-[15px] leading-6 text-ink-3 max-lg:flex max-lg:flex-wrap max-lg:gap-x-2.5">
        {iso ? <time dateTime={iso}>{date}</time> : words.undated}
        {relation && (
          <p lang={lang(relation)} className="font-semibold text-accent-ink">
            {relation}
          </p>
        )}
      </div>
      {document && (
        <div className="min-w-0 max-lg:col-start-1">
          <h2 className="text-[17px] font-semibold leading-6 text-ink">
            <IntentLink to={to(`/policies/${encodeURIComponent(document.id)}`)} className="feed-title after:absolute after:inset-0 after:content-['']">
              <Name title={document.title} part={document.part} />
            </IntentLink>
          </h2>
          {document.original && <p className="mt-0.5 text-[13px] leading-[18px] text-ink-4">{document.original}</p>}
          {document.summary && (
            <p lang={lang(document.summary)} className="mt-1.5 max-w-[44em] text-[15px] leading-6 text-ink-2">
              {document.summary}
            </p>
          )}
          {document.applies && (
            <p lang={lang(document.applies)} className="mt-1 max-w-[44em] text-[15px] leading-6 text-ink-3">
              {words.applies}
              {document.applies}
            </p>
          )}
          <Facts className="mt-1" facts={marked(document.facts)} />
          <Facts facts={document.days} />
        </div>
      )}
      {document && <Icon name="chevronRight" size={18} className="text-ink-4 max-lg:col-start-2 max-lg:row-span-2 max-lg:row-start-1" />}
    </li>
  );
}

export default function PolicyThreadPage({ loaderData: { thread, path } }: Route.ComponentProps) {
  const { words, lang } = useLawReports();
  // Its answer has no version to tell one from another by, so it is read afresh each time.
  useStillTrue(`/api/site${path}`, "");
  return (
    <div className="pb-6 lg:pb-10">
      <Top />
      <header className="pb-5 pt-3 lg:pt-1">
        <h1 lang={lang(thread.title)} className="text-pretty text-[34px] font-bold leading-[43px] text-ink">
          {thread.title}
        </h1>
        <Facts className="mt-1.5" facts={[thread.places, words.stated, words.documents(thread.count)]} />
        {[thread.summary, words.chainText].map(
          (text) =>
            text && (
              <p key={text} lang={lang(text)} className="mt-1.5 max-w-[44em] text-[15px] leading-6 text-ink-3">
                {text}
              </p>
            ),
        )}
      </header>
      <ol className={`${ROW_CARD} ${ROWS}`}>
        {thread.steps.map((step, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the steps of one chain never move, and one document may take several.
          <Step key={i} step={step} />
        ))}
      </ol>
    </div>
  );
}
