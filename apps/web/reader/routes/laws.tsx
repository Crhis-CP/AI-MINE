// 法律法规, what is new (TASK-1071): what changed, what it was before, what must be done soon
// (docs/design/reader-design-principles.md). Read on the server from /api/v3/policies/{changes,dates,rule-sets}, each on
// its own. The old page is modules/policy/web/policies.tsx. The five pages of the laws link to one another and the old
// reader has only two of them, so they are sent back together (docs/runbooks/reader-impl.md).
import { redirect, useLocation } from "react-router";
import { V3LawChanges, V3LawDates, V3LawRuleSets } from "@amp/contracts/http/laws";
import { beijingDate } from "@amp/contracts/time";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { filtersOf, oldListPath } from "../laws/address.ts";
import { Changes, type ChangesPage } from "../laws/changes.tsx";
import { ListBody } from "../laws/common.tsx";
import { useStillTrue } from "../laws/frame.tsx";
import { held } from "../lib/held.ts";
import { block, page } from "../laws/read.server.ts";
import { dayLineOf, lastChangedSets, provinceOf, rowOf } from "../laws/lists.ts";
import { LawsTop, ListError, useNarrowed } from "../laws/top.tsx";
import { LawViewProvider } from "../laws/view.tsx";
import { lawWords } from "../laws/words.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { titleParts } from "../laws/title.server.ts";
import { useMending } from "../shell/Offline.tsx";
import type { Route } from "./+types/laws";
import "../styles/laws.css";

const CHANGES = "/api/v3/policies/changes",
  MONTHS = 3,
  /** Days loaded; a year of them fits, and more than that is not read here. */
  DAYS = 40,
  SETS = 5;

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const moved = oldListPath(url.searchParams);
  if (moved) throw redirect(localizedPath(moved, localeOf(url.pathname)));
  const filters = filtersOf("changes", url.searchParams);
  const [changes, dates, sets] = await Promise.all([
    block(readSite(request, CHANGES, held(V3LawChanges), { ...filters, months: MONTHS })),
    block(readSite(request, "/api/v3/policies/dates", held(V3LawDates), { ...filters, limit: DAYS })),
    // Rules are not sorted by topic: narrowed to one, the page has nothing to say about them.
    filters.theme ? undefined : block(readSite(request, "/api/v3/policies/rule-sets", held(V3LawRuleSets), { jurisdiction: filters.jurisdiction })),
  ]);
  const ruleSets = sets && [...sets.items, ...sets.nationwide];
  const shown: ChangesPage = {
    changes: changes && {
      days: changes.days,
      lead: changes.lead && rowOf(changes.lead),
      leadParts: changes.lead ? titleParts(changes.lead.headline) : [],
      recent: changes.recent.map(rowOf),
      earlier: changes.earlier.map(({ month, items }) => ({ month, items: items.map(rowOf) })),
      nationwide: changes.nationwide.map(rowOf),
      coverage: changes.coverage,
    },
    days: dates?.items.map(dayLineOf) ?? null,
    sets: ruleSets && { lines: lastChangedSets(ruleSets, SETS), total: ruleSets.length },
  };
  return page(
    {
      shown,
      filters,
      choices: { places: changes?.places ?? [], themes: changes?.themes ?? [] },
      today: (changes ?? dates ?? sets)?.as_of ?? beijingDate(Date.now()),
      version: changes?.content_version ?? "",
      base: siteAddress(),
    },
    changes !== null,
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
    title: words.section,
    description: words.about.changes,
    path: "/policies",
    noindex: location.search !== "",
  });
}

export default function LawChanges({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const { shown, filters, choices, today, version } = loaderData;
  useStillTrue(`${CHANGES}?${new URLSearchParams({ ...filters, months: String(MONTHS) })}`, version);
  const { pending } = useNarrowed("changes");
  useMending(!shown.changes || !shown.days || shown.sets === null);
  return (
    <LawViewProvider locale={locale} today={today}>
      <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
        <LawsTop list="changes" {...choices} />
        <h1 className="sr-only">{lawWords(locale).section}</h1>
        <ListBody id={`${version} ${JSON.stringify(filters)}`} pending={pending}>
          <Changes page={shown} filters={filters} province={provinceOf(choices.places, filters.jurisdiction, locale === "en")} />
        </ListBody>
      </div>
    </LawViewProvider>
  );
}

export function ErrorBoundary() {
  return <ListError list="changes" />;
}
