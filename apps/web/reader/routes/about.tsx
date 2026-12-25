// The rewritten About page (TASK-0943), after docs/design/reader-design-principles.md: the page answers "what is this
// site and is it alive" with four figures, one picture of how news becomes the daily, when the last day's news came
// in, what was picked last and who is being followed. Everything the old page shows is here (app/routes/about.tsx):
// the headline, the operator's paragraph, the four figures with the last day's counts, the latest picks, the source
// names, the ways on to the picks and the daily, contact, the takedown note and the rules; the licence number is in
// the shell's footer on every page. Figures are read again every 30 seconds while the page is seen, and a figure
// moves only when its number did.
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { data, useLocation, useRevalidator } from "react-router";
import { schemas as publicSchemas, type SiteStats } from "@amp/contracts/http/public";
import { Flow, type FlowShape } from "../about/flow.tsx";
import { beadUnit, count, hourColumns, sourceNames } from "../about/hours.ts";
import { type AboutWords, aboutWords } from "../about/words.ts";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { fill, type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { organizationLd, pageMeta, siteAddress } from "../lib/meta.ts";
import { Link } from "../parts/link.tsx";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/about";

export async function loader({ request }: Route.LoaderArgs) {
  // Either read may fail on its own: the page then says which part is missing and shows the rest.
  const read = <T,>(path: string, schema: { parse(value: unknown): T }) =>
    readSite(request, path, schema).then(
      ({ body }) => body,
      (error: unknown) => {
        if (request.signal.aborted) throw error;
        markDegraded();
        return null;
      },
    );
  const [stats, information] = await Promise.all([
    read("/api/site/stats", publicSchemas.SiteStats),
    read("/api/site/information", publicSchemas.SiteInformation),
  ]);
  return data({ stats, information, base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = aboutWords(locale);
  const base = loaderData?.base ?? siteAddress();
  return pageMeta({
    base,
    locale,
    title: words.title,
    description: words.description,
    path: "/about",
    image: "/og/pages/about.png",
    jsonLd: organizationLd(base),
  });
}

/** The figures are read again every 30 seconds while the page is seen, and at once when the reader comes back to it. */
function useFreshFigures() {
  const revalidator = useRevalidator();
  const latest = useRef(revalidator);
  latest.current = revalidator;
  useEffect(() => {
    let pending = false;
    const update = () => {
      if (document.visibilityState !== "visible" || pending || latest.current.state !== "idle") return;
      pending = true;
      void latest.current.revalidate().finally(() => {
        pending = false;
      });
    };
    const timer = window.setInterval(update, 30_000);
    window.addEventListener("focus", update);
    window.addEventListener("pageshow", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("pageshow", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return revalidator;
}

// The picture's rows: on a desktop nine rows join into five and run left to right under the figures; on a phone
// five rows join into three and run down beside them, one figure to each quarter of its length.
const WIDE_FLOW: FlowShape = {
  id: "fh",
  len: 1010,
  across: 148,
  join: [0, 0, 1, 1, 2, 3, 3, 4, 4],
  picks: [
    [2, 0],
    [5, 5],
    [4, 9],
  ],
};
const TALL_FLOW: FlowShape = {
  id: "fv",
  vertical: true,
  len: 448,
  across: 76,
  join: [0, 0, 1, 2, 2],
  picks: [
    [0, 0],
    [3, 5],
    [2, 9],
  ],
  pitch: 11,
  size: 6,
  gap: 13,
  speed: 22,
};

const CHIP = "inline-flex h-7 items-center rounded-[8px] px-2.5 text-[15px] font-semibold leading-[20px] tabular-nums";

function Station({ name, label, value, unit, children }: { name: string; label: string; value: number; unit: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col items-start justify-center gap-1 lg:justify-start lg:gap-1.5" data-figure={name}>
      <dt className="text-[15px] leading-[20px] text-ink-2">{label}</dt>
      <dd className="flex items-baseline text-[34px] font-bold leading-[41px] tracking-[-0.02em] text-ink tabular-nums lg:text-[44px] lg:leading-[48px]">
        {/* Keyed by the number, so it rises in again only when the number changed. */}
        <span key={value} className="rise-in inline-block" data-figure-value="">
          {count(value)}
        </span>
        {unit && <span className="ml-1.5 text-[17px] font-normal leading-[22px] tracking-normal text-ink-2">{unit}</span>}
      </dd>
      <dd className="flex min-h-7 items-center text-[15px] leading-[20px] text-ink-2">{children}</dd>
    </div>
  );
}

function How({ stats, words, locale, busy }: { stats: SiteStats; words: AboutWords; locale: Locale; busy: boolean }) {
  return (
    <section
      aria-label={words.how}
      aria-busy={busy}
      className="card mt-5 grid grid-cols-[76px_minmax(0,1fr)] py-5 pr-5 lg:mt-8 lg:block lg:px-8 lg:pb-7 lg:pt-8"
      data-about-how=""
    >
      <Flow {...TALL_FLOW} className="h-[448px] w-[76px] lg:hidden" />
      <div className="min-w-0">
        <dl className="grid auto-rows-[112px] grid-cols-[minmax(0,1fr)] lg:auto-rows-auto lg:grid-cols-4 lg:gap-x-4">
          <Station name="sources" label={words.sources} value={stats.sources} unit={words.sourcesUnit}>
            {words.sourceKinds}
          </Station>
          <Station name="items" label={words.items} value={stats.items} unit={words.itemsUnit}>
            <span className={`${CHIP} bg-bg-sunk text-ink-2`}>{fill(words.lastDay, { count: count(stats.day.collected) })}</span>
          </Station>
          <Station name="selected" label={words.selected} value={stats.selected} unit={words.selectedUnit}>
            <span className={`${CHIP} bg-accent-soft text-accent`}>{fill(words.lastDay, { count: count(stats.day.selected) })}</span>
          </Station>
          <Station name="dailies" label={words.dailies} value={stats.dailies} unit={words.dailiesUnit}>
            <Link to={localizedPath("/daily", locale)} className="-my-2 inline-flex min-h-[44px] items-center gap-1 font-semibold text-accent hover:underline">
              {words.readDaily}
              <Icon name="arrowRight" size={16} />
            </Link>
          </Station>
        </dl>
        <div className="relative mt-7 max-lg:hidden">
          <div className="mr-[62px]">
            <Flow {...WIDE_FLOW} className="block h-auto w-full" />
          </div>
          {/* Where the gold beads arrive: the daily. */}
          <span className="absolute right-0 top-1/2 -mt-7 grid h-14 w-11 place-items-center rounded-[10px] bg-surface text-accent shadow-[0_0_0_1px_var(--gold),0_6px_16px_rgba(192,138,44,0.25)]">
            <span aria-hidden="true" className="ping-soft absolute inset-0 rounded-[10px] shadow-[0_0_0_1px_var(--gold)]" />
            <Icon name="doc" size={24} />
          </span>
        </div>
        <p className="sr-only">{words.flowText}</p>
      </div>
    </section>
  );
}

const TITLE = "text-[22px] font-bold leading-[28px] text-ink";
/** The hours that carry a label: the first, every sixth and the last. A phone has room for three of them. */
const TICKS: Record<number, string> = { 0: "self-start", 6: "max-lg:invisible", 12: "", 18: "max-lg:invisible", 23: "self-end font-semibold text-accent" };

function Hours({ stats, words }: { stats: SiteStats; words: AboutWords }) {
  if (!stats.hours) return null;
  const unit = beadUnit(stats.hours);
  const columns = hourColumns(stats.hours, unit);
  const totals = { collected: count(stats.day.collected), selected: count(stats.day.selected) };
  return (
    <section className="card flex flex-col p-5 lg:px-7 lg:py-6" aria-labelledby="about-hours" data-about-hours="">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <h2 id="about-hours" className={TITLE}>
          {words.hoursTitle}
        </h2>
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-[15px] leading-[20px] text-ink-2 tabular-nums">
          <span className="inline-flex items-center gap-2">
            <i aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[var(--bead)]" />
            {fill(words.collected, { count: totals.collected })}
          </span>
          <span className="inline-flex items-center gap-2">
            <i aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[var(--gold)]" />
            {fill(words.picked, { count: totals.selected })}
          </span>
          {unit > 1 && <span data-bead-unit={unit}>{fill(words.beadUnit, { count: count(unit) })}</span>}
        </p>
      </div>
      <div
        role="img"
        aria-label={fill(words.hoursLabel, totals)}
        className="mt-5 grid h-[120px] grid-cols-[repeat(24,minmax(0,1fr))] items-end lg:h-auto lg:min-h-[200px] lg:flex-1"
      >
        {columns.map((column, index) => {
          const ago = columns.length - index;
          const when = ago === 1 ? words.lastHour : fill(words.hoursAgo, { hours: ago });
          return (
            <div
              key={ago}
              className="flex h-full min-w-0 flex-col items-center justify-end gap-2"
              title={fill(words.hourDetail, { when, collected: count(column.collected), selected: count(column.selected) })}
              data-hour={ago}
              data-collected={column.collected}
              data-selected={column.selected}
            >
              <div className="flex w-[12px] flex-wrap-reverse content-start gap-[2px] lg:w-[23px] lg:gap-[3px]">
                {Array.from({ length: column.beads }, (_, bead) => (
                  <i
                    // biome-ignore lint/suspicious/noArrayIndexKey: beads are alike and are only added or removed at the top of a column.
                    key={bead}
                    data-bead={bead < column.gold ? "gold" : ""}
                    className={`pop-in h-[5px] w-[5px] rounded-full lg:h-[10px] lg:w-[10px] ${bead < column.gold ? "bg-[var(--gold)] lg:shadow-[0_0_0_3px_var(--accent-soft)]" : "bg-[var(--bead)]"}`}
                  />
                ))}
              </div>
              <span className={`h-[18px] whitespace-nowrap text-[13px] leading-[18px] text-ink-3 ${TICKS[index] ?? ""}`}>
                {index in TICKS ? (index === columns.length - 1 ? words.now : fill(words.hoursAgo, { hours: ago })) : ""}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const ROW = 88;
const SHOWN = 3;

/**
 * The latest picks, three at a time, moving up one every four seconds and starting over after the last. It waits
 * while the pointer or the keyboard is on it, and does not move by itself for a reader who asked for less motion:
 * the list is then scrolled by hand.
 */
function Picks({ latest, words, locale }: { latest: NonNullable<SiteStats["latest"]>; words: AboutWords; locale: Locale }) {
  const total = latest.length;
  const [slide, setSlide] = useState({ at: 0, glide: true });
  const [still, setStill] = useState(false);
  const held = useRef(false);
  const rolls = total > SHOWN && !still;
  useEffect(() => {
    if (total <= SHOWN) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    setStill(calm.matches);
    if (calm.matches) return;
    const timer = window.setInterval(() => {
      if (held.current || document.visibilityState !== "visible") return;
      // Past the last pick the first ones are shown again as copies: from there, back to the real ones without moving.
      setSlide((now) => (now.at >= total ? { at: 0, glide: false } : { at: now.at + 1, glide: true }));
    }, 4000);
    return () => window.clearInterval(timer);
  }, [total]);
  const at = Math.min(slide.at, total);
  const rows = rolls ? [...latest, ...latest.slice(0, SHOWN)] : latest;
  return (
    <section
      className="card p-5 lg:px-7 lg:py-6"
      aria-labelledby="about-picks"
      data-about-picks=""
      onPointerEnter={() => {
        held.current = true;
      }}
      onPointerLeave={() => {
        held.current = false;
      }}
      onFocus={() => {
        held.current = true;
      }}
      onBlur={() => {
        held.current = false;
      }}
    >
      <div className="flex items-center justify-between">
        <h2 id="about-picks" className={TITLE}>
          {words.picksTitle}
        </h2>
        <Link
          to={localizedPath("/", locale)}
          className="-my-3 inline-grid min-h-[44px] place-items-center text-[15px] font-semibold leading-[20px] text-accent hover:underline"
        >
          {words.all}
        </Link>
      </div>
      <div
        className={`mt-2 ${still ? "overflow-y-auto" : "overflow-hidden"}`}
        // One pixel short, so the rule under the last row shown stays out of sight.
        style={{ height: Math.min(total, SHOWN) * ROW - 1 }}
        // A link reached by keyboard is brought to the top by the list itself, never by the browser scrolling the box.
        onScroll={
          still
            ? undefined
            : (event) => {
                event.currentTarget.scrollTop = 0;
              }
        }
      >
        <ul
          className={slide.glide ? "transition-transform duration-700 ease-[var(--ease-ios)]" : ""}
          style={rolls ? { transform: `translateY(${-at * ROW}px)` } : undefined}
          onTransitionEnd={() => setSlide((now) => (now.at >= total ? { at: 0, glide: false } : now))}
          data-picks-at={at}
        >
          {rows.map((pick, index) => {
            const copy = index >= total;
            return (
              <li key={copy ? `copy:${pick.id}` : pick.id} aria-hidden={copy || undefined}>
                <Link
                  to={localizedPath(`/items/${pick.id}`, locale)}
                  tabIndex={copy ? -1 : undefined}
                  onFocus={rolls ? () => setSlide({ at: index, glide: true }) : undefined}
                  className="group flex items-center gap-3 border-b border-line-soft"
                  style={{ height: ROW }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[17px] font-semibold leading-[22px] text-ink group-hover:text-accent">{pick.title}</span>
                    <span className="mt-1 block truncate text-[13px] leading-[18px] text-ink-3">{pick.source.split(" · ")[0]}</span>
                  </span>
                  <Icon name="chevronRight" size={18} className="shrink-0 text-ink-4" />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** Seconds one name takes to cross, so a longer row moves at the same pace. */
const PER_NAME = 3.4;

function Tracking({ stats, words }: { stats: SiteStats; words: AboutWords }) {
  const names = sourceNames(stats.sampleSources ?? []);
  const half = Math.ceil(names.length / 2);
  // Enough names fill two rows that drift; a handful simply sit there.
  const rows = names.length >= 24 ? [names.slice(0, half), names.slice(half)] : [];
  const chip = "h-9 flex-none whitespace-nowrap rounded-full bg-bg px-3.5 text-[15px] leading-9 text-ink-2";
  return (
    <section className="card mt-4 p-5 lg:mt-5 lg:px-7 lg:py-6" aria-labelledby="about-tracking" data-about-tracking="">
      <div className="flex items-center justify-between gap-4">
        <h2 id="about-tracking" className={TITLE}>
          {words.trackingTitle}
        </h2>
        <span className="text-[15px] leading-[20px] text-ink-2 tabular-nums">{fill(words.trackingCount, { count: count(stats.sources) })}</span>
      </div>
      {names.length === 0 ? (
        <p className="mt-4 text-[15px] leading-[20px] text-ink-3">{words.noSources}</p>
      ) : rows.length === 0 ? (
        <ul className="mt-4 flex flex-wrap gap-2.5">
          {names.map((name) => (
            <li key={name} className={chip}>
              {name}
            </li>
          ))}
        </ul>
      ) : (
        rows.map((row, index) => (
          <div
            key={row[0]}
            className={`marquee flex overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_6%,#000_94%,transparent)] motion-reduce:overflow-x-auto motion-reduce:[mask-image:none] ${index ? "marquee-back mt-2.5" : "mt-4"}`}
            style={{ "--marquee-time": `${Math.round(row.length * PER_NAME)}s` } as CSSProperties}
          >
            {[false, true].map((copy) => (
              <ul key={String(copy)} aria-hidden={copy || undefined} className={`flex flex-none gap-2.5 pr-2.5 ${copy ? "motion-reduce:hidden" : ""}`}>
                {row.map((name) => (
                  <li key={name} className={chip}>
                    {name}
                  </li>
                ))}
              </ul>
            ))}
          </div>
        ))
      )}
    </section>
  );
}

export default function About({ loaderData }: Route.ComponentProps) {
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = aboutWords(locale);
  const { stats, information } = loaderData;
  const revalidator = useFreshFigures();
  const busy = revalidator.state !== "idle";
  const quiet = "hover:text-accent";
  return (
    <article data-about="" className="pb-12">
      <header className="pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[42px] tracking-[-0.02em] text-ink lg:text-[44px] lg:leading-[54px]">
          {words.headline[0]}
          <br />
          <span className="text-accent">{words.headline[1]}</span>
        </h1>
        {information === null ? (
          <p role="status" className="mt-3 text-[15px] leading-[20px] text-ink-3">
            {words.infoUnavailable}
          </p>
        ) : (
          information.about && <p className="mt-3 max-w-[34em] whitespace-pre-wrap text-[17px] leading-[26px] text-ink-2">{information.about}</p>
        )}
      </header>

      {stats === null ? (
        <div role="status" className="card mt-5 flex flex-col items-center gap-4 px-6 py-12 text-center lg:mt-8" data-about-unavailable="">
          <p className="text-[17px] font-semibold leading-[22px] text-ink-2">{words.statsUnavailable}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void revalidator.revalidate()}
            className="press inline-grid min-h-[44px] place-items-center rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-contrast disabled:opacity-50"
          >
            {words.retry}
          </button>
        </div>
      ) : (
        <>
          <How stats={stats} words={words} locale={locale} busy={busy} />
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:mt-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-5">
            <Hours stats={stats} words={words} />
            {stats.latest?.length ? <Picks latest={stats.latest} words={words} locale={locale} /> : null}
          </div>
          <Tracking stats={stats} words={words} />
        </>
      )}

      {information && (information.contactEmail || information.contactPage) && (
        <section className="card mt-4 p-5 lg:mt-5 lg:px-7 lg:py-6" aria-labelledby="about-contact" data-about-contact="">
          <h2 id="about-contact" className={TITLE}>
            {words.contact}
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-x-6 text-[17px] leading-[22px]">
            {information.contactEmail && (
              <a href={`mailto:${information.contactEmail}`} className="inline-flex min-h-[44px] items-center break-all text-accent hover:underline">
                {information.contactEmail}
              </a>
            )}
            {information.contactPage && (
              <a
                href={information.contactPage}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-1 text-accent hover:underline"
              >
                {words.contactPage}
                <Icon name="arrowUpRight" size={16} />
                <span className="sr-only">{words.newWindow}</span>
              </a>
            )}
          </div>
        </section>
      )}

      <footer
        className="mt-7 flex flex-col gap-3 text-[13px] leading-[20px] text-ink-3 lg:flex-row lg:items-baseline lg:justify-between lg:gap-6"
        data-about-foot=""
      >
        <p className="max-w-[52em]">
          {words.copyright}
          <Link to={localizedPath(feedbackPath(pathname, search), locale)} className="text-accent hover:underline">
            {words.feedbackPage}
          </Link>
          {words.copyrightEnd}
        </p>
        <nav className="flex flex-none gap-5" aria-label={words.rules}>
          <Link to={localizedPath("/terms", locale)} className={quiet}>
            {words.terms}
          </Link>
          <Link to={localizedPath("/privacy", locale)} className={quiet}>
            {words.privacy}
          </Link>
        </nav>
      </footer>
    </article>
  );
}
