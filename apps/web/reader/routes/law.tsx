// One law or regulation (TASK-1071): what it changed, who must do what and by when, the rules it belongs to and how it
// came about (docs/design/reader-design-principles.md). Everything is read on the server from /api/v3/policies/:id/brief.
// The old page is modules/policy/web/policy.tsx; the five pages of the laws are sent back to the old reader together
// (apps/web/reader-impl.ts).
import { useEffect, useMemo, useState } from "react";
import { data, redirect, useLocation } from "react-router";
import { V3LawBrief } from "@amp/contracts/http/laws";
import { SITE } from "@amp/industry/site";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markRead } from "../../app/lib/local-state.ts";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { useToast } from "../item/tools.tsx";
import { HeadingActions, MoreSheet, olderIdOf, PhoneActions, type Shared } from "../laws/actions.tsx";
import {
  Changes,
  ComingUp,
  Comment,
  DocumentHeading,
  Duties,
  Info,
  Notices,
  Open,
  Path,
  Points,
  Project,
  Reports,
  SECTION,
  Sets,
  Why,
} from "../laws/document.tsx";
import { BackBar, LawError, useJump, useStillTrue } from "../laws/frame.tsx";
import { lawPath } from "../laws/address.ts";
import { type Brief, blockOf, briefOutline, otherDates } from "../laws/model.ts";
import { held, plain } from "../lib/held.ts";
import { readText } from "../laws/text.server.ts";
import { TextSection } from "../laws/text.tsx";
import { FullTextProvider, TEXT_SECTION } from "../laws/text-context.tsx";
import type { LawText } from "../laws/text-model.ts";
import { LawViewProvider, useLawView } from "../laws/view.tsx";
import { type LawWords, lawWords } from "../laws/words.ts";
import { readSite } from "../lib/api.server.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { Beside } from "../parts/columns.tsx";
import { SinceLast } from "../laws/since.tsx";
import { titleParts } from "../laws/title.server.ts";
import type { Route } from "./+types/law";
import "../styles/laws.css";

export async function loader({ params, request }: Route.LoaderArgs) {
  const url = new URL(request.url),
    locale = localeOf(url.pathname);
  // A number of the library's own is the one its text is kept under: both are read at once.
  const early = params.id.startsWith("pol_") ? readText(request, params.id, locale) : null;
  const { body } = await readSite(request, `/api/v3/policies/${encodeURIComponent(params.id)}/brief`, held(V3LawBrief));
  // A document checked line by line answers under its own number, also when asked for by the one it had in the library.
  // Not for good: should it be taken back out of the register, the library's number is the page's address again.
  if (body.id !== params.id) throw redirect(localizedPath(lawPath(body.id), locale) + url.search);
  const { content_version: version, generated_at: _read, ...brief } = body;
  const text = await (brief.policy_id === params.id && early ? early : brief.policy_id && readText(request, brief.policy_id, locale));
  return data(
    {
      brief,
      version,
      title: titleParts(brief.headline),
      base: siteAddress(),
      text: text || null,
      // One language, an earlier copy or a comparison of the same document.
      variant: url.searchParams.has("expression_id") || url.searchParams.has("compare_from"),
    },
    { headers: readerPageHeaders() },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = lawWords(locale);
  if (!loaderData) return [{ title: titled(words.missing) }, { name: "robots", content: "noindex" }];
  const { brief, base, variant } = loaderData;
  const path = lawPath(brief.id);
  return pageMeta({
    base,
    locale,
    title: plain(brief.headline),
    description: plain(brief.summary ?? brief.title).slice(0, 150),
    path,
    type: "article",
    noindex: variant,
    jsonLd: breadcrumbLd(base, [
      { name: SITE.name, path: "/" },
      { name: lawWords("zh").section, path: "/policies" },
      { name: plain(brief.headline), path },
    ]),
  });
}

export default function LawPage({ loaderData }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const { brief, text, version } = loaderData;
  useStillTrue(`/api/v3/policies/${encodeURIComponent(brief.id)}/brief`, version);
  useEffect(() => {
    markRead(brief.id);
  }, [brief.id]);
  const readable = text === "unread" ? null : text;
  // Another copy of the text, or another way into it, starts afresh.
  const key = readable && `${readable.shown}|${readable.languages.map(({ revision }) => revision).join("|")}|${readable.compare}`;
  return (
    <LawViewProvider locale={locale} today={brief.as_of}>
      <FullTextProvider key={`${brief.id}|${key}`} text={readable}>
        <LawBody {...loaderData} />
      </FullTextProvider>
    </LawViewProvider>
  );
}

/** The sections this document has, in the order a phone shows them. */
function sectionsOf(brief: Brief, text: LawText | "unread" | null, words: LawWords) {
  const has: Array<[boolean, string, string]> = [
    [brief.status === "consultation" && !!(brief.comment_until || brief.comment_how), SECTION.comment, words.comment],
    [otherDates(brief).length > 0, SECTION.next, words.next],
    [brief.project !== null, SECTION.project, words.project],
    [brief.changes.length > 0, SECTION.changes, words[blockOf(brief)]],
    [brief.duties.length > 0, SECTION.duties, words.duties],
    [brief.why !== null, SECTION.why, words.why],
    [brief.guide !== null || brief.points.length > 0, SECTION.points, words.points],
    [brief.set_facts.length > 0, SECTION.sets, words.sets],
    [brief.path.length > 1, SECTION.path, words.path],
    [brief.open.length > 0, SECTION.open, words.open],
    [true, SECTION.info, words.info],
    [brief.reports.length > 0, SECTION.reports, words.reports],
    [text !== null, TEXT_SECTION, words.fullText],
  ];
  return has.filter(([shown]) => shown).map(([, id, label]) => ({ id, label }));
}

function LawBody({ brief, title, base, text }: { brief: Brief; title: string[]; base: string; text: LawText | "unread" | null }) {
  const view = useLawView();
  const { words, to } = view;
  const [toast, say] = useToast();
  const [more, setMore] = useState(false);
  const url = base + to(lawPath(brief.id));
  const shared = useMemo<Shared>(
    () => ({
      id: brief.id,
      olderId: olderIdOf(brief),
      track: words.trackDocument,
      title: brief.headline,
      url,
      original: brief.url,
      outline: briefOutline(brief, words, url, view),
      say,
    }),
    [brief, words, url, view, say],
  );

  const jump = useJump();
  const readFull = text === null ? undefined : () => jump(TEXT_SECTION);
  // On phones the two columns dissolve and `order` puts the sections of both in one reading order (sectionsOf).
  return (
    <div className="pb-6 lg:pb-10">
      <BackBar to="/policies" onMore={() => setMore(true)} />
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_392px]">
        <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-5">
          <DocumentHeading brief={brief} parts={title} className="order-1 lg:order-none">
            <HeadingActions {...shared} onText={readFull} />
          </DocumentHeading>
          <SinceLast id={shared.id} olderId={shared.olderId} className="order-1 lg:order-none" />
          <Notices brief={brief} className="order-2 lg:order-none" />
          <Project brief={brief} className="order-4 lg:order-none" />
          <Changes brief={brief} className="order-5 lg:order-none" />
          <Duties brief={brief} className="order-6 lg:order-none" />
          <Why brief={brief} className="order-7 lg:order-none" />
          <Points brief={brief} className="order-8 lg:order-none" />
          <Open brief={brief} className="order-11 lg:order-none" />
          <TextSection text={text} url={brief.url} className="order-[14] lg:order-none" />
        </div>
        <Beside>
          <Comment brief={brief} className="order-3 lg:order-none" />
          <ComingUp brief={brief} className="order-3 lg:order-none" />
          <Sets brief={brief} className="order-9 lg:order-none" />
          <Path brief={brief} className="order-10 lg:order-none" />
          <Info brief={brief} className="order-12 lg:order-none" />
          <Reports brief={brief} className="order-[13] lg:order-none" />
        </Beside>
      </div>
      <PhoneActions {...shared} onText={readFull} label={words.tools} />
      <MoreSheet {...shared} open={more} onClose={() => setMore(false)} sections={sectionsOf(brief, text, words)} onSection={jump} />
      {toast}
    </div>
  );
}

export function ErrorBoundary() {
  return <LawError missing={(words) => [words.missing, words.missingText]} to="/policies" />;
}
