import { SITE, withSubject } from "@amp/industry/site";
import { useTr, useDateFormat } from "../i18n/index.ts";
import { useLoaderData } from "react-router";
import { IntentLink as Link } from "../lists/IntentLink.tsx";
import type { ReportIndexEntry } from "@amp/contracts/site";
import { apiGet, readerPageHeaders } from "../../shared/api.server.ts";
import { pageMeta } from "../lib/seo.ts";
import { beijingDate } from "../../shared/format.ts";
import { ReportLayout } from "../report/ReportLayout.tsx";
import { useReportFormat } from "../lib/report-format.ts";
import { Rows, SectionPage } from "../report/ReportPaper.tsx";
import { Nameplate } from "../report/Nameplate.tsx";

export async function loader({ request }: { request: Request }) {
  const { items: index } = await apiGet<{ items: ReportIndexEntry[] }>("/api/site/reports/daily", { signal: request.signal });
  return { index, today: beijingDate(Date.now()) };
}

export function meta() {
  return pageMeta({
    title: `${withSubject("日报")} · 历史存档`,
    description: `${SITE.name} 历史日报，按日期归档。`,
    descriptionEn: "Past issues of the AI-MINE daily report, by date.",
    path: "/daily/archive",
    image: "/og/pages/daily.png",
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export default function DailyArchive() {
  const df = useDateFormat();
  const tr = useTr();
  const rf = useReportFormat();
  const { index, today } = useLoaderData<typeof loader>();
  const months = rf.archiveGroups("daily", index);
  return (
    <ReportLayout kind="daily" index={index} current={null} today={today}>
      <div className="@container">
        <header className="pt-5 lg:pt-0">
          <div className="flex items-center justify-between gap-4 text-[12px] text-ink-4">
            <span>
              {SITE.name} · {rf.name.daily}
            </span>
            <span>
              {tr("共")} <span className="num">{index.length}</span> {tr("期")}
            </span>
          </div>
          <div className="py-6 @[880px]:py-8">
            <h1 id="report-start">
              <span className="sr-only">{tr("日报合订本")}</span>
              {/* max-w-full: the longer English nameplate scales down to a phone's column. */}
              <Nameplate which="archive" className="block h-[50px] w-auto max-w-full @[520px]:h-[70px] @[880px]:h-[98px]" />
            </h1>
          </div>
          <div aria-hidden="true" className="border-t border-line-strong" />
        </header>
        {months.map((m) => (
          <SectionPage key={m.id} id={`m-${m.id}`} label={m.label}>
            <Rows items={m.entries}>
              {(e, cell) => (
                <Link key={e.key} to={`/daily/${e.key}`} className={`group flex gap-4 py-4 ${cell}`}>
                  <span className="flex w-9 shrink-0 flex-col items-center">
                    <span className="num text-[24px] font-black leading-none tracking-[-0.03em] text-ink transition-colors group-hover:text-accent">
                      {e.key.slice(8, 10)}
                    </span>
                    <span className="mt-1.5 text-[10.5px] leading-none text-ink-4">{df.weekday(e.key).replace("星期", "周").slice(0, 3)}</span>
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[15px] font-bold leading-[1.55] text-ink transition-colors group-hover:text-accent">
                      {e.title ?? `${rf.name.daily} ${e.key}`}
                    </span>
                    <span className="mt-1 block text-[12px] text-ink-4">
                      <span className="num">{e.count}</span> {tr("件大事")}
                    </span>
                  </span>
                </Link>
              )}
            </Rows>
          </SectionPage>
        ))}
      </div>
    </ReportLayout>
  );
}
