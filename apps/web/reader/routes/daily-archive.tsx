// 日报合订本: every daily there is, bound by month.
import type { ReportIndexEntry } from "@amp/contracts/site";
import { SITE } from "@amp/industry/site";
import { loadOr404, readerPageHeaders } from "../../shared/api.server.ts";
import { beijingDate } from "../../shared/format.ts";
import { localeOf } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { IntentLink } from "../parts/link.tsx";
import { archiveGroups, archiveMark, reportPath } from "../report/dates.ts";
import { Nameplate } from "../report/Nameplate.tsx";
import { Pairs, PaperPage } from "../report/paper.tsx";
import { ReportShell } from "../report/shell.tsx";
import { useReport } from "../report/view.ts";
import type { Route } from "./+types/daily-archive";

export async function loader({ request }: Route.LoaderArgs) {
  const { items: index } = await loadOr404<{ items: ReportIndexEntry[] }>("/api/site/reports/daily", { signal: request.signal });
  return { index, today: beijingDate(Date.now()), base: siteAddress() };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  return pageMeta({
    base: loaderData?.base ?? "",
    locale,
    title: locale === "en" ? "Daily brief · Archive" : "矿业日报 · 历史存档",
    description: locale === "en" ? "Past issues of the AI-MINE daily report, by date." : `${SITE.name} 历史日报，按日期归档。`,
    path: "/daily/archive",
    image: "/og/pages/daily.png",
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export default function DailyArchive({ loaderData: { index, today } }: Route.ComponentProps) {
  const { locale, english, words, contentLang, to } = useReport();
  return (
    <ReportShell kind="daily" index={index} current={null} today={today}>
      <div className="@container">
        <header className="border-b border-line-strong pb-6 pt-6 @[880px]:pb-8 lg:pt-3">
          <h1 id="report-start">
            <span className="sr-only">{words.bound}</span>
            {/* The longer English nameplate scales down to a phone's column. */}
            <Nameplate which="archive" locale={locale} className="block h-[50px] w-auto max-w-full @[520px]:h-[70px] @[880px]:h-[98px]" />
          </h1>
          <p className="num mt-3 text-[13px] leading-[18px] text-ink-4">{words.issueCount(index.length)}</p>
        </header>
        {archiveGroups("daily", index, english).map(({ id, label, entries }) => (
          <PaperPage key={id} id={`m-${id}`} title={label} note={words.issueCount(entries.length)}>
            <Pairs items={entries as ReportIndexEntry[]}>
              {({ key, title, count }, pressed) => {
                const { big, small } = archiveMark("daily", key, english);
                return (
                  <IntentLink to={to(reportPath("daily", key))} className={`${pressed} flex gap-4 py-3.5 hover:bg-bg-sunk/70`}>
                    <span className="flex w-9 shrink-0 flex-col items-center">
                      <span className="num text-[22px] font-bold leading-7 text-ink">{big}</span>
                      <span className="text-[13px] leading-[18px] text-ink-4">{small}</span>
                    </span>
                    <span className="min-w-0">
                      <span lang={contentLang} className="block text-pretty text-[15px] font-semibold leading-6 text-ink">
                        {title ?? words.untitled("daily", key)}
                      </span>
                      <span className="num block text-[13px] leading-[18px] text-ink-4">{words.told(count)}</span>
                    </span>
                  </IntentLink>
                );
              }}
            </Pairs>
          </PaperPage>
        ))}
      </div>
    </ReportShell>
  );
}
