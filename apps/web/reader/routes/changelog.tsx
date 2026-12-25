// 更新日志: every entry under its own day, strictly newest first (Owner 2026-11-21: “更新日志为什么把11月6日置顶，没有必要”).
// The large ones stand in a card of their own with what shows them (changelog/); the plain ones of a day share one.
import { type ReactNode, useEffect } from "react";
import { useLocation } from "react-router";
import { FeatureNotice, isFeature } from "../changelog/MajorNotice.tsx";
import { filmsFor } from "../changelog/films/recordings.server.ts";
import { type Release, releaseKey } from "../changelog/release.ts";
import { dayOf, kindOf, ReleaseBody } from "../changelog/text.tsx";
import { type ChangelogWords, changelogWords } from "../changelog/words.ts";
import { fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { Outline } from "../item/outline.tsx";
import { setChangelogSeen } from "../lib/local-state.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { useCurrentPart } from "../lib/scroll.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { apiGet } from "../../shared/api.server.ts";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Route } from "./+types/changelog";

/** Shared caches may keep this page for five minutes. */
export function headers() {
  return { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" };
}

/** The changelog, and the films among its entries with their recordings (TASK-0367): fixed files, no further reads. */
export async function loader({ request }: Route.LoaderArgs) {
  const { releases } = await apiGet<{ releases: Release[] }>("/api/site/changelog", { signal: request.signal });
  return { base: siteAddress(), releases, films: filmsFor(releases.map(releaseKey)) };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const { title, description } = changelogWords(locale);
  return pageMeta({ base: loaderData?.base ?? siteAddress(), locale, title, description, path: "/changelog", image: "/og/pages/changelog.png" });
}

const DOT: Record<Release["kind"], string> = { 重大更新: "bg-hot", 更新: "bg-accent", 优化: "bg-ok", 公告: "bg-amber", 下线: "bg-ink-4" };
const CARD = "card rounded-panel px-[18px] lg:px-7";

/** Entries by what `keyOf` says of them, in the order they come in. */
function grouped(releases: readonly Release[], keyOf: (release: Release) => string): Array<[string, Release[]]> {
  const groups = new Map<string, Release[]>();
  for (const release of releases) groups.set(keyOf(release), [...(groups.get(keyOf(release)) ?? []), release]);
  return [...groups];
}

export default function ChangelogPage({ loaderData: { releases, films } }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const site = wordsFor(locale);
  const words = changelogWords(locale);
  // The newest entry is the first: the unread mark's version (the site meta's changelogVersion names the same one).
  const newest = releases[0] ? releaseKey(releases[0]) : null;
  useEffect(() => {
    if (newest) setChangelogSeen(newest);
  }, [newest]);
  // A month is gone to by the newest of its days.
  const months = grouped(releases, ({ date }) => date.slice(0, 7)).map(([month, held]) => {
    const [year, number] = month.split("-").map(Number) as [number, number];
    return { id: `d-${held[0]!.date}`, text: fill(words.month, { year, month: number, count: held.length }), level: 2 };
  });
  const [at, go] = useCurrentPart(months.map(({ id }) => id));
  return (
    <div className="pb-12">
      <ListBar leading={<BackButton to="/" />} center={null} actions={<SearchButton locale={locale} words={site} />} locale={locale} words={site} />
      <header className="pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px]">
          {words.title}
        </h1>
        <p className="mt-2 text-[17px] leading-[25px] text-ink-2">{words.lead}</p>
      </header>
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:mt-7 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4 lg:space-y-5">
          {grouped(releases, ({ date }) => date).map(([date, day]) => (
            <div key={date} id={`d-${date}`} className="scroll-mt-16 space-y-4 lg:scroll-mt-6 lg:space-y-5">
              {cardsOf(day, films).map((held, i) =>
                Array.isArray(held) ? (
                  <Plain key={held[0]!.title} date={date} releases={held} heading={i === 0} locale={locale} words={words} />
                ) : (
                  <FeatureNotice key={held.title} release={held} film={films[releaseKey(held)]} locale={locale} words={words} />
                ),
              )}
            </div>
          ))}
        </div>
        <div className="grid gap-4 lg:sticky lg:top-6 lg:gap-5">
          <Beside title={words.byMonth} className="hidden lg:block">
            <Outline entries={months} at={at} onChoose={go} label={words.byMonth} />
          </Beside>
          <Beside title={words.ideas}>
            <p className="text-[15px] leading-[22px] text-ink-2">{words.ideasText}</p>
            <Link to={localizedPath("/feedback", locale)} className={`${TEXT_BUTTON} mt-1`}>
              {words.feedback} <Icon name="chevronRight" size={16} />
            </Link>
          </Beside>
        </div>
      </div>
    </div>
  );
}

/** A day's cards, strictly by time: a large entry by itself, the plain ones between two of them together. */
function cardsOf(day: Release[], films: Record<string, unknown>): Array<Release | Release[]> {
  const cards: Array<Release | Release[]> = [];
  for (const release of day) {
    const last = cards.at(-1);
    if (isFeature(release) || films[releaseKey(release)]) cards.push(release);
    else if (Array.isArray(last)) last.push(release);
    else cards.push([release]);
  }
  return cards;
}

function Beside({ title, className = "", children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`${CARD} py-[18px] lg:!px-[22px] lg:py-5 ${className}`}>
      <h2 className="mb-3 text-[17px] font-bold leading-6">{title}</h2>
      {children}
    </section>
  );
}

/** `heading`: the day is named once, by its first card; a large entry names it in its own head. */
function Plain({ date, releases, heading, locale, words }: { date: string; releases: Release[]; heading: boolean; locale: Locale; words: ChangelogWords }) {
  const day = dayOf(date, locale);
  return (
    <section className={CARD}>
      {heading && (
        <h2 className="flex items-baseline gap-3 border-b border-line-soft py-4">
          <time dateTime={date} className="num text-[22px] font-bold leading-7">
            {day.label}
          </time>
          <span className="text-[13px] leading-[18px] text-ink-4">{day.weekday}</span>
        </h2>
      )}
      <ol className="divide-y divide-line-soft">
        {releases.map((release) => (
          <li key={release.title} className="grid gap-x-7 gap-y-1.5 py-5 sm:grid-cols-[96px_minmax(0,1fr)]">
            <div className="flex items-center gap-3 text-[13px] leading-[18px] sm:block sm:pt-1">
              {release.time && <span className="num block text-ink-3">{release.time}</span>}
              <span className={`inline-flex items-center gap-1.5 text-ink-3 ${release.time ? "sm:mt-1" : ""}`}>
                <span className={`size-1.5 rounded-full ${DOT[release.kind]}`} aria-hidden="true" />
                {kindOf(release, words)}
              </span>
            </div>
            <article className="min-w-0">
              <h3 className="text-[17px] font-semibold leading-[26px]">{release.title}</h3>
              <ReleaseBody lines={release.body} className="mt-1.5 text-[15px] leading-[25px]" />
            </article>
          </li>
        ))}
      </ol>
    </section>
  );
}
