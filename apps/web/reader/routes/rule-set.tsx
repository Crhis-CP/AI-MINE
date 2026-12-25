// One set of rules (TASK-1071): what every rule in it says today and said on any day it changed, what comes next, whom it
// has let in, and the documents it was made of. Read on the server from /api/v3/policies/rule-sets/:id; turning to
// another day needs no further read, for each rule comes with all its steps. `?on=` opens the page on a day.
import { useMemo, useState } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation, useNavigate } from "react-router";
import { V3LawRuleSet } from "@amp/contracts/http/laws";
import { SITE } from "@amp/industry/site";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { localeOf } from "../i18n/locale.ts";
import { MoreSheet } from "../parts/share.tsx";
import { HeadingActions, PhoneActions, type Shared } from "../laws/actions.tsx";
import { DatesCard, PathCard } from "../laws/blocks.tsx";
import { ruleSetPath } from "../laws/address.ts";
import { BackBar, jumpTo, LawError, useStillTrue } from "../laws/frame.tsx";
import { generalDocuments, projectsOf, type RuleSet, setOutline } from "../laws/model.ts";
import { Projects, Rules, SET_SECTION, SetHeading, SetNews, setPath } from "../laws/rules.tsx";
import { LawViewProvider, useLawView } from "../laws/view.tsx";
import { type LawWords, lawWords } from "../laws/words.ts";
import { useAsked, useAskedPath } from "../lib/asked.ts";
import { sameEntry } from "../lib/entry-state.ts";
import { held, plain } from "../lib/held.ts";
import { readSite } from "../lib/api.server.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { Beside } from "../parts/columns.tsx";
import { SinceLast } from "../laws/since.tsx";
import { titleParts } from "../laws/title.server.ts";
import type { Route } from "./+types/rule-set";
import "../styles/laws.css";

export async function loader({ params, request }: Route.LoaderArgs) {
  const { body } = await readSite(request, `/api/v3/policies/rule-sets/${encodeURIComponent(params.id)}`, held(V3LawRuleSet));
  const { content_version: version, generated_at: _read, ...set } = body;
  return data({ set, version, title: titleParts(set.set.name), base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The rules came with all their days: nothing is read again for another, and with no network it can be turned to all the same. */
export const handle = { whole: true };
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search ? false : defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  if (!loaderData) return [{ title: titled(lawWords(locale).missingSet) }, { name: "robots", content: "noindex" }];
  const { set, base } = loaderData;
  const path = ruleSetPath(set.set.id);
  return pageMeta({
    base,
    locale,
    title: locale === "en" ? set.set.name_en : set.set.name,
    description: plain(set.set.summary),
    path,
    type: "article",
    jsonLd: breadcrumbLd(base, [
      { name: SITE.name, path: "/" },
      { name: lawWords("zh").section, path: "/policies" },
      { name: set.set.name, path },
    ]),
  });
}

export default function RuleSetPage({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  useStillTrue(`/api/v3/policies/rule-sets/${encodeURIComponent(loaderData.set.set.id)}`, loaderData.version);
  return (
    <LawViewProvider locale={locale} today={loaderData.set.as_of}>
      <RuleSetBody key={loaderData.set.set.id} {...loaderData} />
    </LawViewProvider>
  );
}

/** What is on the page, in the order a phone shows it; the groups of rules each on their own, for the table is long. */
function sectionsOf({ dates, groups, documents }: RuleSet, words: LawWords, english: boolean) {
  return [
    ...(dates.length ? [{ id: SET_SECTION.next, label: words.next }] : []),
    ...groups.map(({ title, title_en }, i) => ({ id: SET_SECTION.group(i), label: english ? title_en : title })),
    ...(projectsOf(documents).length ? [{ id: SET_SECTION.projects, label: words.projects }] : []),
    ...(generalDocuments(documents).length ? [{ id: SET_SECTION.path, label: words.path }] : []),
  ];
}

const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
/** The day an address asks for, or today. Past both today and the last change announced nothing is known of the rules: such a day is no day to read them on. */
function dayIn(params: URLSearchParams, { as_of: today, changed_on }: RuleSet): string {
  const asked = params.get("on");
  return asked && DAY.test(asked) && [today, ...changed_on.map(({ date }) => date)].some((known) => asked <= known) ? asked : today;
}

function RuleSetBody({ set, title, base }: { set: RuleSet; title: string[]; base: string }) {
  const view = useLawView();
  const { words, english, to, today } = view;
  const [more, setMore] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const goingTo = useAskedPath();
  const asked = dayIn(useAsked().params, set);
  const [turned, setTurned] = useState({ asked, day: asked });
  if (turned.asked !== asked) setTurned({ asked, day: asked });
  const { day } = turned;
  // The address keeps the day for a reload, a shared link, the other language and the way back, without a step of its own in the history.
  const onDay = (next: string) => {
    setTurned({ asked, day: next });
    // A late press must not call off the way to another page.
    if (next === day || goingTo !== location.pathname) return;
    void navigate({ search: next === today ? "" : `?on=${next}` }, { replace: true, preventScrollReset: true, state: sameEntry(location) });
  };
  const name = english ? set.set.name_en : set.set.name;
  const url = `${base}${to(ruleSetPath(set.set.id))}${day === today ? "" : `?on=${day}`}`;
  const shared = useMemo<Shared>(
    () => ({
      id: set.set.id,
      olderId: null,
      track: words.trackSet,
      title: name,
      url,
      original: null,
      outline: setOutline(set, day, words, url, view),
    }),
    [set, name, day, words, url, view],
  );
  const order = "lg:order-none";
  return (
    <div className="pb-6 lg:pb-10">
      <BackBar to="/policies/rules" name={words.lists.rules} onMore={() => setMore(true)} />
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_392px]">
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-5">
          <SetHeading set={set} parts={english ? [name] : title} className={`order-1 ${order}`}>
            <HeadingActions {...shared} />
          </SetHeading>
          <SinceLast id={shared.id} olderId={null} className={`order-1 ${order}`} />
          <SetNews set={set} className={`order-1 ${order}`} />
          <Rules set={set} day={day} onDay={onDay} className={`order-3 ${order}`} />
        </div>
        <Beside>
          <DatesCard id={SET_SECTION.next} dates={set.dates} className={`order-2 ${order}`} />
          <Projects set={set} className={`order-4 ${order}`} />
          <PathCard
            id={SET_SECTION.path}
            title={words.path}
            note={`${words.documents(generalDocuments(set.documents).length)}${words.comma}${words.byPublished}`}
            steps={setPath(set.documents)}
            className={`order-5 ${order}`}
          />
        </Beside>
      </div>
      <PhoneActions {...shared} label={words.setTools} />
      <MoreSheet
        title={shared.title}
        url={url}
        outline={shared.outline}
        open={more}
        onClose={() => setMore(false)}
        sections={sectionsOf(set, words, english)}
        onSection={jumpTo}
      />
    </div>
  );
}

export function ErrorBoundary() {
  return <LawError missing={(words) => [words.missingSet, words.missingText]} to="/policies/rules" />;
}
