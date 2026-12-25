// One issue of 日报, 周报 or 月报 at its own address.
import type { ReportDetail, ReportKind, ReportNavigationEntry } from "@amp/contracts/site";
import { SITE, withSubject } from "@amp/industry/site";
import { data } from "react-router";
import { loadOr404, readerPageHeaders } from "../../shared/api.server.ts";
import { beijingDate } from "../../shared/format.ts";
import { localeOf } from "../i18n/locale.ts";
import { pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { kindFromPath } from "../report/dates.ts";
import { Issue } from "../report/paper.tsx";
import { KIND_LABEL, reportWords } from "../report/words.ts";
import type { Route } from "./+types/report-detail";

const PATTERN: Record<ReportKind, RegExp> = {
  daily: /^\d{4}-\d{2}-\d{2}$/,
  weekly: /^\d{4}-W\d{2}$/,
  monthly: /^\d{4}-\d{2}$/,
};

export async function loader({ request, params: { key } }: Route.LoaderArgs) {
  const kind = kindFromPath(new URL(request.url).pathname);
  if (!PATTERN[kind].test(key)) throw data({ message: "not_found" }, { status: 404 });
  const read = <T,>(path: string) => loadOr404<T>(`/api/site/reports/${kind}/${path}`, { signal: request.signal });
  const [report, { items: index }] = await Promise.all([read<ReportDetail>(key), read<{ items: ReportNavigationEntry[] }>(`navigation/${key}`)]);
  return { report, index, today: beijingDate(Date.now()), base: siteAddress() };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  if (!loaderData) return [{ title: titled(reportWords(locale).missing) }, { name: "robots", content: "noindex" }];
  const { base, report } = loaderData;
  return pageMeta({
    base,
    locale,
    title: report.kind === "daily" ? `${reportWords(locale).name.daily} ${report.key}` : report.title.replace(`${SITE.name} `, `${SITE.subject} `),
    description: report.lead?.leadParagraph ?? report.overview?.slice(0, 150) ?? `${SITE.name} ${report.key} 的${withSubject(KIND_LABEL[report.kind])}。`,
    path: `/${report.kind}/${report.key}`,
    image: `/og/reports/${report.kind}/${report.key}.png`,
    type: "article",
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export default function ReportDetailPage({ loaderData }: Route.ComponentProps) {
  return <Issue {...loaderData} opened />;
}
