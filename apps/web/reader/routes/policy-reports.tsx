import { apiFetch } from "../../shared/http.ts";
import { Link } from "../i18n/navigation.tsx";
import { useTr } from "../i18n/index.ts";
import { data as withHeaders, useLoaderData } from "react-router";
import type { LoaderFunctionArgs, MetaArgs } from "react-router";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { PolicyReportQuery } from "@amp/contracts/http/public";
import { PolicyReportFilters } from "../policy-reports/PolicyReportFilters.tsx";
import { apiBaseFor } from "../../api-target.ts";
import { pageMeta } from "../lib/seo.ts";
import { EmptyState } from "../lists/Page.tsx";
import { PolicyTabs, PolicyError, policyCache, usePolicyRecheck } from "../policy-reports/PolicyUI.tsx";
import { usePolicyText } from "../policy-reports/reader.ts";
export async function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url),
    parsed = PolicyReportQuery.safeParse({
      kind: "weekly",
      ...Object.fromEntries([...url.searchParams].filter(([key, value]) => key !== "_routes" && value !== "")),
    });
  if (!parsed.success) throw withHeaders(null, { status: 400 });
  const result = await apiFetch("/api/site/policies/reports", {
    params: { query: parsed.data },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    baseUrl: apiBaseFor(),
  });
  if (!result.ok) throw withHeaders(null, { status: 503 });
  const scope = await apiFetch("/api/site/policies/scope", { signal: request.signal, baseUrl: apiBaseFor() });
  return {
    listing: publicSchemas.PolicyReportList.parse(await result.json()),
    query: parsed.data,
    scope: scope.ok ? publicSchemas.PolicyScopeList.parse(await scope.json()) : null,
  };
}
export const headers = policyCache;
export const ErrorBoundary = PolicyError;
export function meta({ location }: MetaArgs<typeof loader>) {
  return pageMeta({ title: "法规周报与月报", path: location.pathname + location.search });
}
export default function PolicyReportsPage() {
  const tr = useTr();
  const text = usePolicyText();
  const { listing, query, scope } = useLoaderData<typeof loader>(),
    { kind } = query;
  const filters = new URLSearchParams();
  if (query.jurisdiction) filters.set("jurisdiction", query.jurisdiction);
  if (query.theme) filters.set("theme", query.theme);
  const pageHref = (page: number) =>
    `/policies/reports?${new URLSearchParams({ ...Object.fromEntries(filters), kind, page: String(page), page_size: String(query.page_size) })}`;
  usePolicyRecheck();
  return (
    <article className="mx-auto max-w-[var(--page-max-reading)] pb-10 pt-5">
      <h1 className="text-[24px] font-semibold">{tr("法规政策动态")}</h1>
      <PolicyTabs active={kind} />
      <PolicyReportFilters query={query} jurisdictions={scope?.items.map((row) => row.jurisdiction) ?? []} />
      {listing.items.length ? (
        <ul className="mt-5 divide-y divide-line">
          {listing.items.map((report) => (
            <li key={report.id} className="py-4">
              <Link
                to={`/policies/reports/${encodeURIComponent(report.id)}${filters.size ? `?${filters}` : ""}`}
                className="text-[18px] font-semibold text-accent"
              >
                {report.title}
              </Link>
              {report.summary && <p className="mt-2 text-[13px] text-ink-3">{report.summary}</p>}
              <p className="mt-2 text-[12px] text-ink-4">{text.coverage(report.coverage_note)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={kind === "weekly" ? tr("暂未生成可公开的法规周报") : tr("暂未生成可公开的法规月报")}>
          {tr("没有汇总不代表有关法域没有新法规。")}
        </EmptyState>
      )}
      {(listing.page > 1 || listing.has_more) && (
        <nav aria-label={tr("法规汇总分页")} className="mt-5 flex justify-between text-[13px] text-accent">
          {listing.page > 1 ? <Link to={pageHref(listing.page - 1)}>{tr("上一页")}</Link> : <span />}
          {listing.has_more && <Link to={pageHref(listing.page + 1)}>{tr("下一页")}</Link>}
        </nav>
      )}
    </article>
  );
}
