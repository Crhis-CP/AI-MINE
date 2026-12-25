import { apiFetch } from "../../shared/http.ts";
import { Link } from "../i18n/navigation.tsx";
import { useTr } from "../i18n/index.ts";
import { data as withHeaders, useLoaderData } from "react-router";
import type { LoaderFunctionArgs, MetaArgs } from "react-router";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { apiBaseFor } from "../../api-target.ts";
import { pageMeta } from "../lib/seo.ts";
import { PolicyBack, PolicyCardList, PolicyError, policyCache, policyHref, usePolicyRecheck } from "../policy-reports/PolicyUI.tsx";
import { policyTitle, usePolicyText } from "../policy-reports/reader.ts";
export async function loader({ request, params }: LoaderFunctionArgs) {
  const result = await apiFetch("/api/site/policy-threads/{id}", {
    params: { path: { id: params.id! } },
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    baseUrl: apiBaseFor(),
  });
  if (!result.ok) throw withHeaders(null, { status: [400, 404, 409, 410].includes(result.status) ? result.status : 503 });
  return publicSchemas.PolicyThread.parse(await result.json());
}
export const headers = policyCache;
export const ErrorBoundary = PolicyError;
export function meta({ params }: MetaArgs<typeof loader>) {
  return pageMeta({ title: "政策脉络", path: `/policy-threads/${encodeURIComponent(params.id!)}`, noindex: true });
}
export default function PolicyThreadPage() {
  const tr = useTr();
  const text = usePolicyText();
  const thread = useLoaderData<typeof loader>();
  usePolicyRecheck();
  return (
    <article className="mx-auto max-w-[var(--page-max-reading)] pb-12 pt-5">
      <PolicyBack />
      <header className="mb-7 mt-5 border-b border-line pb-6">
        <p className="mb-2 text-[12px] font-medium tracking-wide text-accent">
          {thread.jurisdictions.map(text.place).join(" · ")} {tr("· 原文明示关系")}
        </p>
        <h1 className="text-[28px] font-semibold leading-tight text-ink">{tr.maybe(thread.title)}</h1>
        {thread.summary && <p className="mt-3 max-w-[70ch] text-[14px] leading-7 text-ink-3">{tr.maybe(thread.summary)}</p>}
        <p className="mt-3 text-[12px] text-ink-4">{tr("不是完整法定沿革。每份文书的效力、适用条件和施行安排，请进入文书分别查看。")}</p>
      </header>
      <nav aria-label={tr("政策文书脉络")} className="mb-8">
        <ol className="ml-2 border-l border-line-strong pl-6">
          {thread.stages.map((stage) => {
            const policy = thread.policies.find((p) => p.id === stage.policy_id);
            return (
              <li key={stage.policy_id ?? stage.event_id ?? stage.relation} className="relative pb-6 last:pb-0">
                <span aria-hidden="true" className="absolute -left-[29px] top-1.5 h-2 w-2 rounded-full bg-accent" />
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12px] text-ink-3">
                  {text.date(stage.time) && <time dateTime={text.date(stage.time)!}>{text.dateTime(stage.time)}</time>}
                  <span className="rounded-mark bg-accent/5 px-2 py-0.5 text-accent">{tr.maybe(stage.relation)}</span>
                </div>
                {policy && (
                  <Link className="mt-2 block text-[16px] font-semibold leading-7 hover:text-accent" to={policyHref(policy.id)}>
                    {policyTitle(policy).title}
                  </Link>
                )}
                {policy?.instrument_number && <p className="mt-1 text-[12px] text-ink-4">{policy.instrument_number}</p>}
              </li>
            );
          })}
        </ol>
      </nav>
      <section aria-labelledby="documents">
        <h2 id="documents" className="text-[18px] font-semibold">
          {tr("相关文书")}{" "}
          <span className="text-[13px] font-normal text-ink-4">
            {thread.policies.length} {tr("份")}
          </span>
        </h2>
        <PolicyCardList items={thread.policies} />
      </section>
    </article>
  );
}
