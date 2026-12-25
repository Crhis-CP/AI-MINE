// 日报, 周报 and 月报: the latest issue of each, with the others beside it.
import type { ReportDetail, ReportNavigationEntry } from "@amp/contracts/site";
import { SITE, withSubject } from "@amp/industry/site";
import { loadOr404, readerPageHeaders } from "../../shared/api.server.ts";
import { beijingDate } from "../../shared/format.ts";
import { localeOf } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Banner } from "../parts/banner.tsx";
import { Said } from "../parts/said.tsx";
import { kindFromPath } from "../report/dates.ts";
import { Issue } from "../report/paper.tsx";
import { expectedReportKey } from "../report/report-period.ts";
import { ReportShell } from "../report/shell.tsx";
import { useReport } from "../report/view.ts";
import { reportWords } from "../report/words.ts";
import type { Route } from "./+types/report-latest";

export async function loader({ request }: Route.LoaderArgs) {
  const kind = kindFromPath(new URL(request.url).pathname);
  const { index, report } = await loadOr404<{ index: ReportNavigationEntry[]; report: ReportDetail | null }>(`/api/site/reports/${kind}/latest-page`, {
    signal: request.signal,
  });
  return { kind, report, index, today: beijingDate(Date.now()), expected: expectedReportKey(kind), base: siteAddress() };
}

const ABOUT = {
  zh: { daily: `${SITE.name} 每天 08:00（北京时间）发布的${withSubject("日报")}。`, weekly: "每周综合回顾。", monthly: "每月盘点。" },
  en: {
    daily: "The AI-MINE mining daily, published every day at 08:00 Beijing time.",
    weekly: "The AI-MINE weekly review of metal mining.",
    monthly: "The AI-MINE monthly review of metal mining.",
  },
};

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const kind = loaderData?.kind ?? "daily";
  return pageMeta({
    base: loaderData?.base ?? "",
    locale,
    title: reportWords(locale).name[kind],
    description: ABOUT[locale][kind],
    path: location.pathname,
    image: `/og/pages/${kind}.png`,
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export default function ReportLatestPage({ loaderData: { kind, report, index, today, expected, base } }: Route.ComponentProps) {
  const { words } = useReport();
  if (!report)
    return (
      <ReportShell kind={kind} index={index} current={null} today={today}>
        <h1 className="mb-4 mt-5 text-[34px] font-bold leading-[41px] text-ink lg:mt-0">{words.name[kind]}</h1>
        <Said title={words.none(kind)}>{words.noneText}</Said>
      </ReportShell>
    );
  return (
    <Issue report={report} index={index} today={today} base={base}>
      {report.key < expected && (
        <Banner role="status" className="mt-4 lg:mt-0">
          {words.notYet(expected)}
        </Banner>
      )}
    </Issue>
  );
}
