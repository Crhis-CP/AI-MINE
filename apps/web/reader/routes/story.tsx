// One event's page (TASK-1043): what changed, what comes next, how it came to this and what it rests on, in that order
// (docs/design/reader-design-principles.md). Everything is read from the public v3 answer (/api/v3/stories/:id) on the
// server, but for the week of heat, which is the site's own (story/heat.tsx). The old page is app/routes/story.tsx;
// READER_IMPL=old:story sends this address back to it (apps/web/reader-impl.ts).
import { useEffect, useMemo, useState } from "react";
import { data, redirect, useLocation } from "react-router";
import { SITE } from "@amp/industry/site";
import { V3Story } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { scrollToAnchor } from "../../app/lib/motion.ts";
import { placeOf } from "../../app/lib/tracking-progress.ts";
import { type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import { PhoneBar } from "../item/tools.tsx";
import { Link } from "../parts/link.tsx";
import { MoreSheet, shareWords } from "../parts/share.tsx";
import { itemWords } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import { useBack } from "../lib/back.ts";
import { allPassed } from "../lib/dates.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { Beside } from "../parts/columns.tsx";
import { Icon } from "../shell/icons.tsx";
import { HeadingActions, PhoneActions, type Shared, useReaderPlace } from "../story/actions.tsx";
import { Heat } from "../story/heat.tsx";
import { type Change, heatKnown, type Story, statedChanges, storyOutline } from "../story/model.ts";
import { Background, Changes, ComingUp, Evidence, Outlets, Related, StoryHeading, Summary, useStandsAt } from "../story/parts.tsx";
import { SECTION } from "../story/sections.ts";
import { Timeline, useTimelineState } from "../story/timeline.tsx";
import { headlineParts } from "../story/title.server.ts";
import { StoryViewProvider, useStoryView } from "../story/view.tsx";
import { type StoryWords, storyWords } from "../story/words.ts";
import type { Route } from "./+types/story";
import "../styles/events.css";

export async function loader({ params, request }: Route.LoaderArgs) {
  const { body } = await readSite(request, `/api/v3/stories/${encodeURIComponent(params.id)}`, V3Story);
  // The API sends a merged event's readers on to the one it became, and the read follows: a different id means this
  // page does the same, so an address has one event and an event one address.
  if (body.id.toLowerCase() !== params.id.toLowerCase())
    throw redirect(localizedPath(`/story/${encodeURIComponent(body.id)}`, localeOf(new URL(request.url).pathname)), 308);
  // Left out: the answer's stamp, so the same event renders the same page (TASK-0672), and what the page has under other names.
  const { content_version: _version, generated_at: _read, events: _events, timeline: _timeline, sources: _sources, ...story } = body;
  return data({ story, title: headlineParts(story.title), today: beijingDate(new Date()), base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = storyWords(locale);
  if (!loaderData) return [{ title: titled(words.missing) }, { name: "robots", content: "noindex" }];
  const { story, base } = loaderData;
  const path = `/story/${story.id}`;
  return pageMeta({
    base,
    locale,
    title: story.title,
    description: story.summary?.slice(0, 150) ?? words.describe(story.source_count, story.report_count),
    path,
    image: `/og/stories/${story.id}.png`,
    type: "article",
    // The old page's trail, in Chinese on both interfaces as before.
    jsonLd: breadcrumbLd(base, [
      { name: SITE.name, path: "/" },
      { name: "热点榜", path: "/hot" },
      { name: story.title, path },
    ]),
  });
}

export default function StoryPage({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  return (
    <StoryViewProvider locale={locale} today={loaderData.today}>
      <StoryBody key={loaderData.story.id} {...loaderData} locale={locale} />
    </StoryViewProvider>
  );
}

/** The sections this event has, in the order a phone shows them. */
function sectionsOf(story: Story, changes: Change[], words: StoryWords, today: string, heat: boolean) {
  return [
    ...(changes.length ? [{ id: SECTION.changes, label: words.changed }] : []),
    ...(story.next.length ? [{ id: SECTION.next, label: allPassed(story.next, today) ? words.planned : words.next }] : []),
    { id: SECTION.summary, label: words.story },
    { id: SECTION.timeline, label: words.unfolded },
    { id: SECTION.evidence, label: words.evidence },
    ...(story.report_count > 1 ? [{ id: SECTION.outlets, label: words.who }] : []),
    ...(heat ? [{ id: SECTION.heat, label: words.heat }] : []),
    ...(story.related.length ? [{ id: SECTION.related, label: words.related }] : []),
    ...(story.background.length ? [{ id: SECTION.background, label: words.background }] : []),
  ];
}

function StoryBody({ story, title, base, locale }: { story: Story; title: string[]; base: string; locale: Locale }) {
  const { words, today, to } = useStoryView();
  const [more, setMore] = useState(false);
  const timeline = useTimelineState();
  const since = useReaderPlace(story);
  const heat = heatKnown(story, today);
  const changes = useMemo(() => statedChanges(story), [story]);
  const url = `${base}${to(`/story/${story.id}`)}`;
  const standsAt = useStandsAt()(story);
  const shared = useMemo<Shared>(
    () => ({ id: story.id, place: placeOf(story.developments), title: story.title, url, outline: storyOutline(story, words, url, standsAt) }),
    [story, words, url, standsAt],
  );

  const [target, setTarget] = useState<string | null>(null);
  // Jumping waits for the section to show what it was asked for, then lands on it and takes the keyboard along.
  useEffect(() => {
    if (!target) return;
    scrollToAnchor(target);
    document.getElementById(target)?.focus({ preventScroll: true });
    setTarget(null);
  }, [target]);
  const showNow = () => {
    timeline.showStep(story.developments[0]!.fact_id);
    setTarget(SECTION.timeline);
  };
  const showOfficials = () => {
    timeline.showReports({ filter: "official" });
    setTarget(SECTION.timeline);
  };

  const goBack = useBack(to("/"));
  const back = (
    <Link
      to={to("/")}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        goBack();
      }}
      className="-ml-1.5 inline-flex min-h-11 items-center gap-1.5 rounded-full px-1.5 text-[15px] text-ink-3 hover:text-ink"
    >
      <Icon name="arrowLeft" size={17} /> {itemWords(locale).back}
    </Link>
  );
  // On phones the two columns dissolve and `order` puts the sections of both in one reading order (sectionsOf).
  return (
    <div className="pb-6 lg:pb-10">
      <PhoneBar back={back} moreLabel={shareWords(locale).more} onMore={() => setMore(true)} locale={locale} />
      <div className="hidden lg:block">{back}</div>
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_392px]">
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-5">
          <StoryHeading story={story} parts={title} onNow={showNow} className="order-1 lg:order-none">
            <HeadingActions {...shared} />
          </StoryHeading>
          <Changes changes={changes} className="order-2 lg:order-none" />
          <Summary story={story} className="order-4 lg:order-none" />
          <Timeline story={story} state={timeline} since={since} className="order-5 lg:order-none" />
          <Background story={story} className="order-10 lg:order-none" />
        </div>
        <Beside>
          <ComingUp story={story} className="order-3 lg:order-none" />
          <Evidence story={story} onAll={showOfficials} className="order-6 lg:order-none" />
          <Outlets story={story} className="order-7 lg:order-none" />
          {heat && <Heat story={story} className="order-8 lg:order-none" />}
          <Related story={story} className="order-9 lg:order-none" />
        </Beside>
      </div>
      <PhoneActions {...shared} />
      <MoreSheet
        title={story.title}
        url={url}
        outline={shared.outline}
        open={more}
        onClose={() => setMore(false)}
        sections={sectionsOf(story, changes, words, today, heat)}
        onSection={setTarget}
      />
    </div>
  );
}
