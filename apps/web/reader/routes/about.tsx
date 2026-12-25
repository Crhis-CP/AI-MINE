// The rewritten About page (TASK-0943), after docs/design/reader-design-principles.md: the page answers "what is this
// site and is it alive" with four figures, one picture of how news becomes the daily, when the last day's news came
// in, what was picked last and who is being followed. Everything the old page shows is here (app/routes/about.tsx):
// the headline, the operator's paragraph, the four figures with the last day's counts, the latest picks, the source
// names, the ways on to the picks and the daily, contact, the takedown note and the rules; the licence number is in
// the shell's footer on every page. Figures are read again every 30 seconds while the page is seen, and a figure
// moves only when its number did.
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { data, useLocation, useRevalidator } from "react-router";
import { schemas as publicSchemas, type SiteStats } from "@amp/contracts/http/public";
import { Flow, type FlowShape } from "../about/flow.tsx";
import { beadUnit, count, hourColumns, sourceNames } from "../about/hours.ts";
import { type AboutWords, aboutWords } from "../about/words.ts";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { organizationLd, pageMeta, siteAddress } from "../lib/meta.ts";
import { EASE, still, TIME } from "../lib/motion.ts";
import { useSeen } from "../lib/seen.ts";
import { Link } from "../parts/link.tsx";
import { Swap } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useMending } from "../shell/Offline.tsx";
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
function useFreshFigures(): void {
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
}

const KEPT = 5 * 60_000;
/** What was read a moment ago goes on standing while a later reading fails; after a while it would no longer be true. */
function useKept<T>(read: T | null): T | null {
  const last = useRef<{ read: T; at: number } | null>(null);
  useEffect(() => {
    if (read !== null) last.current = { read, at: Date.now() };
  }, [read]);
  return read ?? (last.current && Date.now() - last.current.at < KEPT ? last.current.read : null);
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
  every: 14,
};

/** A line with a number in it that rolls when it is another one. */
function Counted({ line, value }: { line: string; value: number }) {
  const [before, after] = line.split("{count}");
  return (
    <span>
      {before}
      <Swap id={value} roll>
        {count(value)}
      </Swap>
      {after}
    </span>
  );
}

const CHIP = "inline-flex h-7 items-center rounded-[8px] px-2.5 text-[15px] font-semibold leading-[20px] tabular-nums";

function Station({ name, label, value, unit, children }: { name: string; label: string; value: number; unit: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col items-start justify-center gap-1 lg:justify-start lg:gap-1.5" data-figure={name}>
      <dt className="text-[15px] leading-[20px] text-ink-2">{label}</dt>
      <dd className="flex items-baseline text-[34px] font-bold leading-[41px] tracking-[-0.02em] text-ink tabular-nums lg:text-[44px] lg:leading-[48px]">
        <Swap id={value} roll>
          <span data-figure-value="">{count(value)}</span>
        </Swap>
        {unit && <span className="ml-1.5 text-[17px] font-normal leading-[22px] tracking-normal text-ink-2">{unit}</span>}
      </dd>
      <dd className="flex min-h-7 items-center text-[15px] leading-[20px] text-ink-2">{children}</dd>
    </div>
  );
}

function How({ stats, words, locale }: { stats: SiteStats; words: AboutWords; locale: Locale }) {
  return (
    <section
      ref={useSeen<HTMLElement>()}
      aria-label={words.how}
      className="card mt-5 grid grid-cols-[76px_minmax(0,1fr)] py-5 pr-5 lg:mt-8 lg:block lg:px-8 lg:pb-7 lg:pt-8"
      data-about-how=""
    >
      <Flow {...TALL_FLOW} className="lg:hidden" />
      <div className="min-w-0">
        <dl className="grid auto-rows-[112px] grid-cols-[minmax(0,1fr)] lg:auto-rows-auto lg:grid-cols-4 lg:gap-x-4">
          <Station name="sources" label={words.sources} value={stats.sources} unit={words.sourcesUnit}>
            {words.sourceKinds}
          </Station>
          <Station name="items" label={words.items} value={stats.items} unit={words.itemsUnit}>
            <span className={`${CHIP} bg-bg-sunk text-ink-2`}>
              <Counted line={words.lastDay} value={stats.day.collected} />
            </span>
          </Station>
          <Station name="selected" label={words.selected} value={stats.selected} unit={words.selectedUnit}>
            <span className={`${CHIP} bg-accent-soft text-accent`}>
              <Counted line={words.lastDay} value={stats.day.selected} />
            </span>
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
            <Flow {...WIDE_FLOW} />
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

const HOUR = 3600_000;
/** How many hours the picture has moved on since the page was met. Its hours end now, so between two readings a moment apart they are the same ones. */
function useHoursPassed(start: number): number {
  const [seen, setSeen] = useState({ start, passed: 0 });
  if (seen.start !== start) setSeen({ start, passed: seen.passed + Math.round((start - seen.start) / HOUR) });
  return seen.passed;
}

function Hours({ hours, day, words }: { hours: NonNullable<SiteStats["hours"]>; day: SiteStats["day"]; words: AboutWords }) {
  const unit = beadUnit(hours);
  const columns = hourColumns(hours, unit);
  const passed = useHoursPassed(Date.parse(hours[0]!.start));
  const last = useRef(passed);
  const picture = useRef<HTMLDivElement>(null);
  // An hour later every column stands one place further left, and the new hour comes in at the right.
  useLayoutEffect(() => {
    const places = passed - last.current;
    last.current = passed;
    if (places <= 0 || places >= columns.length || still()) return;
    for (const beads of picture.current!.querySelectorAll("[data-beads]"))
      beads.animate([{ transform: `translateX(${places * 100}%)` }, { transform: "none" }], { duration: TIME.sheet, easing: EASE });
  }, [passed, columns.length]);
  return (
    <section className="card flex flex-col p-5 lg:px-7 lg:py-6" aria-labelledby="about-hours" data-about-hours="">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
        <h2 id="about-hours" className={TITLE}>
          {words.hoursTitle}
        </h2>
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-[15px] leading-[20px] text-ink-2 tabular-nums">
          <span className="inline-flex items-center gap-2">
            <i aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[var(--bead)]" />
            <Counted line={words.collected} value={day.collected} />
          </span>
          <span className="inline-flex items-center gap-2">
            <i aria-hidden="true" className="h-[9px] w-[9px] rounded-full bg-[var(--gold)]" />
            <Counted line={words.picked} value={day.selected} />
          </span>
          {unit > 1 && <span data-bead-unit={unit}>{fill(words.beadUnit, { count: count(unit) })}</span>}
        </p>
      </div>
      <div
        ref={picture}
        role="img"
        aria-label={fill(words.hoursLabel, { collected: count(day.collected), selected: count(day.selected) })}
        className="mt-5 grid h-[120px] grid-cols-[repeat(24,minmax(0,1fr))] items-end overflow-x-clip lg:h-auto lg:min-h-[200px] lg:flex-1"
      >
        {columns.map((column, index) => {
          const ago = columns.length - index;
          const hour = passed + index;
          const when = ago === 1 ? words.lastHour : fill(words.hoursAgo, { hours: ago });
          return (
            <div
              key={hour}
              className="flex h-full min-w-0 flex-col items-center justify-end gap-2"
              title={fill(words.hourDetail, { when, collected: count(column.collected), selected: count(column.selected) })}
              data-hour={ago}
              data-collected={column.collected}
              data-selected={column.selected}
            >
              <div data-beads="" className="flex w-full justify-center">
                <div className="flex w-[12px] flex-wrap-reverse content-start gap-[2px] lg:w-[23px] lg:gap-[3px]">
                  {Array.from({ length: column.beads }, (_, bead) => (
                    <i
                      // biome-ignore lint/suspicious/noArrayIndexKey: beads are alike and are only added or removed at the top of a column.
                      key={bead}
                      data-bead={bead < column.gold ? "gold" : ""}
                      className={`pop-in h-[5px] w-[5px] rounded-full transition-colors lg:h-[10px] lg:w-[10px] ${bead < column.gold ? "bg-[var(--gold)] lg:shadow-[0_0_0_3px_var(--accent-soft)]" : "bg-[var(--bead)]"}`}
                    />
                  ))}
                </div>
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
 * The latest picks, three at a time, moving up one every four seconds and starting over after the last. It waits while
 * the pointer, a finger or the keyboard is on it, and what it shows is not replaced meanwhile. A finger can move it as
 * any list; once it has, or for a reader who asked for less motion, it is moved by hand alone.
 */
function Picks({ latest, words, locale }: { latest: NonNullable<SiteStats["latest"]>; words: AboutWords; locale: Locale }) {
  const section = useSeen<HTMLElement>();
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [byHand, setByHand] = useState(false);
  const [list, setList] = useState(latest);
  const held = pointed || focused;
  if (!held && list !== latest) setList(latest);
  const total = list.length;
  /** The pick at the top, and whether one has come in above it. */
  const top = useRef(list[0]?.id);
  const news = useRef(false);
  const [at, setAt] = useState(0);
  const go = (to: number) => {
    const el = box.current!;
    // After the last pick the first ones stand again as copies; from there it goes on from the real ones.
    const from = Math.round(el.scrollTop / ROW) % total;
    el.scrollTop = to * ROW;
    if (to !== from && !still())
      el.firstElementChild!.animate([{ transform: `translateY(${(to - from) * ROW}px)` }, { transform: "none" }], { duration: TIME.sheet, easing: EASE });
  };
  useLayoutEffect(() => {
    const el = box.current!;
    const place = list.findIndex(({ id }) => id === top.current);
    if (place <= 0 || (el.scrollTop === 0 && still())) return;
    el.scrollTop = place * ROW;
    news.current = true;
  }, [list]);
  const step = useRef(go);
  step.current = go;
  useEffect(() => {
    if (held || byHand || total <= SHOWN || still()) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || box.current!.closest("[data-unseen]")) return;
      step.current(news.current ? 0 : (Math.round(box.current!.scrollTop / ROW) % total) + 1);
      news.current = false;
    }, 4000);
    return () => window.clearInterval(timer);
  }, [held, byHand, total]);
  return (
    <section
      ref={section}
      className="card p-5 lg:px-7 lg:py-6"
      aria-labelledby="about-picks"
      data-about-picks=""
      onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(true)}
      onPointerLeave={(event) => event.pointerType === "mouse" && setPointed(false)}
      onTouchStart={() => {
        touched.current = true;
        setPointed(true);
      }}
      onTouchEnd={() => {
        touched.current = false;
        setPointed(false);
      }}
      onTouchCancel={() => {
        touched.current = false;
        setPointed(false);
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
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
        ref={box}
        className="mt-2 snap-y snap-mandatory overflow-y-hidden scrollbar-none motion-reduce:overflow-y-auto pointer-coarse:overflow-y-auto"
        // One pixel short, so the rule under the last row shown stays out of sight.
        style={{ height: Math.min(total, SHOWN) * ROW - 1 }}
        onScroll={(event) => {
          const place = Math.round(event.currentTarget.scrollTop / ROW) % total;
          top.current = list[place]!.id;
          setAt(place);
          if (touched.current) setByHand(true);
        }}
      >
        <ul data-picks-at={at}>
          {(total > SHOWN ? [...list, ...list.slice(0, SHOWN)] : list).map((pick, index) => {
            const copy = index >= total;
            return (
              <li key={copy ? `copy:${pick.id}` : pick.id} aria-hidden={copy || undefined} className={`snap-start ${copy ? "motion-reduce:hidden" : ""}`}>
                <Link
                  to={localizedPath(`/items/${pick.id}`, locale)}
                  tabIndex={copy ? -1 : undefined}
                  // Reached by keyboard, a pick comes to the top.
                  onFocus={(event) => event.currentTarget.matches(":focus-visible") && go(index)}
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
    <section ref={useSeen<HTMLElement>()} className="card mt-4 p-5 lg:mt-5 lg:px-7 lg:py-6" aria-labelledby="about-tracking" data-about-tracking="">
      <div className="flex items-center justify-between gap-4">
        <h2 id="about-tracking" className={TITLE}>
          {words.trackingTitle}
        </h2>
        <span className="text-[15px] leading-[20px] text-ink-2 tabular-nums">
          <Counted line={words.trackingCount} value={stats.sources} />
        </span>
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
  const stats = useKept(loaderData.stats);
  const information = useKept(loaderData.information);
  useFreshFigures();
  const { busy, again } = useMending(!loaderData.stats || !loaderData.information);
  const [waited] = useState(!loaderData.stats);
  const quiet = "hit hover:text-accent";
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
          <span data-waiting={busy} className="waiting">
            <button
              type="button"
              onClick={again}
              className="press inline-grid min-h-[44px] place-items-center rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-contrast"
            >
              {wordsFor(locale).retry}
            </button>
          </span>
        </div>
      ) : (
        <div className={waited ? "fade-in" : ""}>
          <How stats={stats} words={words} locale={locale} />
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:mt-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-5">
            {stats.hours && <Hours hours={stats.hours} day={stats.day} words={words} />}
            {stats.latest?.length ? <Picks latest={stats.latest} words={words} locale={locale} /> : null}
          </div>
          <Tracking stats={stats} words={words} />
        </div>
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
          <Link to={localizedPath(feedbackPath(pathname, search), locale)} className="hit text-accent hover:underline">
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
