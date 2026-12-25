// 法律法规, the rules as they stand (TASK-1071): what one comes back to look up. Read on the server from
// /api/v3/policies/rule-sets. A new page: before it, the rules were only to be found document by document.
import { useLocation } from "react-router";
import { V3LawRuleSets } from "@amp/contracts/http/laws";
import { beijingDate } from "@amp/contracts/time";
import { localeOf } from "../i18n/locale.ts";
import { filtersOf } from "../laws/address.ts";
import { Matches, RuleBook } from "../laws/book.tsx";
import { useStillTrue } from "../lib/still-true.ts";
import { held } from "../lib/held.ts";
import { block, page } from "../laws/read.server.ts";
import { Coverage, NotRead } from "../laws/common.tsx";
import { ListBody } from "../parts/awaited.tsx";
import { provinceOf } from "../laws/lists.ts";
import { LawSearch } from "../laws/search.tsx";
import { LawsTop, ListError, useNarrowed } from "../laws/top.tsx";
import { LawViewProvider } from "../laws/view.tsx";
import { lawWords } from "../laws/words.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useMending } from "../shell/Offline.tsx";
import type { Route } from "./+types/rules";
import "../styles/laws.css";

const RULE_SETS = "/api/v3/policies/rule-sets";

export async function loader({ request }: Route.LoaderArgs) {
  const filters = filtersOf("rules", new URL(request.url).searchParams);
  const read = await block(readSite(request, RULE_SETS, held(V3LawRuleSets), { ...filters }));
  return page(
    {
      filters,
      rules: read && {
        sets: read.items,
        nationwide: read.nationwide,
        matches: read.matches,
        total: read.matches_total ?? 0,
        coverage: read.coverage,
      },
      places: read?.places ?? [],
      today: read?.as_of ?? beijingDate(Date.now()),
      version: read?.content_version ?? "",
      base: siteAddress(),
    },
    read !== null,
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = lawWords(locale);
  return pageMeta({
    base: loaderData?.base ?? siteAddress(),
    locale,
    title: `${words.lists.rules} · ${words.section}`,
    description: words.about.rules,
    path: "/policies/rules",
    noindex: location.search !== "",
  });
}

export default function RuleSets({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const words = lawWords(locale);
  const { filters, rules, places, today, version } = loaderData;
  useStillTrue(`${RULE_SETS}?${new URLSearchParams({ ...filters })}`, version);
  const { pending } = useNarrowed("rules");
  useMending(!rules);
  return (
    <LawViewProvider locale={locale} today={today}>
      <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
        <LawsTop list="rules" places={places} />
        <h1 className="sr-only">{words.lists.rules}</h1>
        <div className="flex pb-7 pt-3.5 lg:pb-8 lg:pt-5">
          <LawSearch list="rules" label={words.searchRules} longest={60} found={filters.q && rules?.matches ? words.found(filters.q, rules.total) : null} />
        </div>
        <ListBody id={`${version} ${JSON.stringify(filters)}`} pending={pending}>
          {!rules ? (
            <NotRead title={words.setsPageFailed} list="documents" filters={filters} />
          ) : filters.q && rules.matches ? (
            <Matches q={filters.q} matches={rules.matches} total={rules.total} filters={filters} />
          ) : (
            <RuleBook sets={rules.sets} nationwide={rules.nationwide} province={provinceOf(places, filters.jurisdiction, locale === "en")} filters={filters} />
          )}
        </ListBody>
        <div className="mt-4">{rules && <Coverage coverage={rules.coverage} />}</div>
      </div>
    </LawViewProvider>
  );
}

export function ErrorBoundary() {
  return <ListError list="rules" />;
}
