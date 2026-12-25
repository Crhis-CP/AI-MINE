// The rewritten metal prices page (TASK-0941), after docs/design/reader-design-principles.md: prices are something to
// compare, so the page is one table of every metal (name, a small line, the latest price, its change) beside the chosen
// metal's chart; on a phone the chart opens under the row pressed. Everything the old page shows is here
// (modules/metals/web/prices.tsx): the leading quote and the others, the converted price, earlier-data and held marks,
// sources with their licences and footnotes, the notes and official lookups, and the five-minute refresh.
// What is chosen lives in the address (?m= metal, ?q= quote, ?r= range, ?fold=1 closed on a phone), so a link opens
// the same view and the rows work without scripts; choosing does not read the prices again.
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation } from "react-router";
import { type MetalPrices, schemas as publicSchemas } from "@amp/contracts/http/public";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { useEntrance } from "../../app/lib/hydration.ts";
import { EmptyState, PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { EASE, still, TIME, track } from "../lib/motion.ts";
import { goTo } from "../lib/scroll.ts";
import { siteShapes } from "../lib/shapes.ts";
import { Figure, Sparkline, TrendChart } from "../metals/chart.tsx";
import {
  changeText,
  groupMetals,
  headlineIndex,
  isBehind,
  isHeld,
  licenceNotes,
  type Metal,
  type Note,
  noteParts,
  priceText,
  type Quote,
  shortLabel,
  sourceLinks,
  tagOf,
  trendPoints,
  trendRanges,
  trendWindow,
} from "../metals/quotes.ts";
import { type MetalWords, metalWords } from "../metals/words.ts";
import { Link } from "../parts/link.tsx";
import { Collapse } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useMending } from "../shell/Offline.tsx";
import type { Route } from "./+types/metals";

const PRICES = "/api/site/metal-prices";

export async function loader({ request }: Route.LoaderArgs) {
  const base = siteAddress();
  try {
    const { body } = await readSite(request, PRICES, publicSchemas.MetalPrices);
    return data({ prices: body, base }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" } });
  } catch (error) {
    if (request.signal.aborted) throw error;
    // A failed read is not kept: the page says so and the next request tries again.
    markDegraded();
    return data({ prices: null, base }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** Choosing a metal, a quote or a range changes only the address's query: the prices on the page are the same ones. */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search) return false;
  return defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = metalWords(locale);
  return pageMeta({ base: loaderData?.base ?? siteAddress(), locale, title: words.title, description: words.description, path: "/metals" });
}

type View = { prices: MetalPrices; words: MetalWords; locale: Locale };

/** The frequency mark (日, 周, 旬, 月) in front of a period or a source. */
const Tag = ({ value }: { value: string }) =>
  value ? (
    <span className="mr-1.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-mark bg-bg-sunk px-1 align-[1px] text-[13px] font-medium leading-none text-ink-3">
      {value}
    </span>
  ) : null;

/** A link out. Where it stands it is given room for a finger by padding, never over the words of the link before it. */
function External({
  href,
  title,
  children,
  words,
  className = "",
}: {
  href: string;
  title?: string;
  children: ReactNode;
  words: MetalWords;
  className?: string;
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={title} className={`text-accent hover:underline ${className}`}>
      {children}
      <span className="sr-only">{words.newWindow}</span>
    </a>
  );
}

function NoteText({ note, words }: { note: Note; words: MetalWords }) {
  const [before, after] = noteParts(note);
  return (
    <>
      {before}
      {note.link && (
        <External href={note.link.url} words={words} className="py-1 underline underline-offset-2">
          {note.link.name}
        </External>
      )}
      {after}
    </>
  );
}

const TONE = { up: "bg-hot text-white dark:text-[#141310]", down: "bg-ok text-white dark:text-[#141310]", flat: "bg-bg-sunk text-ink-3" } as const;

/**
 * How far the price moved from the period it is compared with: red up, green down, with an arrow and a word for
 * readers who do not see colour. A quote with a price but nothing to compare shows a dash that says why.
 */
function ChangePill({ quote, words, size = "md" }: { quote: Quote; words: MetalWords; size?: "md" | "sm" }) {
  const box = size === "sm" ? "h-6 w-[72px] text-[13px]" : "h-7 w-[84px] text-[15px]";
  if (!quote.change) {
    return quote.value === null ? (
      <span aria-hidden="true" className={`block shrink-0 ${box}`} />
    ) : (
      <span className={`grid shrink-0 place-items-center text-ink-4 ${box}`} title={words.noChangeHint} data-change="none">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{words.noChange}</span>
      </span>
    );
  }
  const { text, size: amount, direction } = changeText(quote.change.percent);
  return (
    <span
      className={`inline-grid shrink-0 place-items-center rounded-[8px] font-semibold tabular-nums transition-colors ${box} ${TONE[direction]}`}
      data-change={text}
    >
      <Figure of={quote.key} value={Number(quote.change.percent)}>
        <span className="flex items-center gap-1">
          {direction !== "flat" && (
            <svg aria-hidden="true" width="9" height="8" viewBox="0 0 9 8">
              <path fill="currentColor" d={direction === "up" ? "M4.5 0L9 8H0z" : "M0 0h9L4.5 8z"} />
            </svg>
          )}
          <span className="sr-only">{words[direction]}</span>
          {amount}
        </span>
      </Figure>
    </span>
  );
}

/** “较早期数据” and “待下期确认”, where the API marks the quote so. */
function Marks({ prices, metal, quote, words }: View & { metal: Metal; quote: Quote }) {
  return (
    <>
      {isBehind(prices, metal, quote) && (
        <span className="ml-1.5 text-amber-ink" data-mark="behind">
          {words.behind}
        </span>
      )}
      {isHeld(prices, quote) && (
        <span className="ml-1.5 text-amber-ink" title={words.heldHint} data-mark="held">
          {words.held}
        </span>
      )}
    </>
  );
}

/** The published price; it rolls when the quote has a new one. */
const Price = ({ quote, words }: { quote: Quote; words: MetalWords }) => (
  <Figure of={quote.key} value={quote.value === null ? words.missing : Number(quote.value)}>
    {quote.value === null ? words.missing : priceText(quote.value, quote.decimals)}
  </Figure>
);

const periodOf = (prices: MetalPrices, quote: Quote, words: MetalWords) => (quote.period ? shortLabel(prices, quote.period.label) : words.missing);

/** The published price in another currency (元/吨 also in 美元/吨), with the rate's own date and name. */
function Converted({ prices, quote, words, locale }: View & { quote: Quote }) {
  const converted = quote.converted;
  if (!converted || quote.value === null) return null;
  const value = priceText(converted.value, null);
  const date = locale === "en" ? converted.rate.date : shortLabel(prices, converted.rate.label);
  return (
    <span data-converted="" className="tabular-nums">
      {converted.unit === "美元/吨" ? fill(words.approxUsd, { value }) : fill(words.approx, { value, unit: converted.unit })}
      {locale === "en" ? " " : ""}
      <span className="text-ink-4">{fill(words.rateNote, { date, name: words.rateNames[converted.rate.name] ?? converted.rate.name })}</span>
    </span>
  );
}

/** The address of a view: the metal, the quote when it is not the leading one, the range when it is not the longest. */
function viewSearch(next: { m: string; q?: string | null; r?: string | null; fold?: boolean }) {
  const sp = new URLSearchParams({ m: next.m });
  if (next.q) sp.set("q", next.q);
  if (next.r) sp.set("r", next.r);
  if (next.fold) sp.set("fold", "1");
  return `?${sp}`;
}

function MetalRow({ prices, words, locale, metal, quote, chosen, to }: View & { metal: Metal; quote: Quote; chosen: boolean; to: string }) {
  return (
    <Link
      to={{ search: to }}
      replace
      preventScrollReset
      aria-current={chosen ? "true" : undefined}
      data-metal-row=""
      className={`press-row flex min-h-[72px] scroll-mt-3 items-center gap-2 rounded-[14px] px-3 hover:bg-line-soft lg:min-h-[68px] lg:gap-3.5 lg:px-4 ${chosen ? "lg:bg-bg" : ""}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-semibold leading-[22px] text-ink" data-metal-name="">
          {metal.name}
        </span>
        <span className="block truncate text-[13px] leading-[18px] text-ink-3">
          {quote.unit} · <span data-period="">{periodOf(prices, quote, words)}</span>
          <Marks prices={prices} words={words} locale={locale} metal={metal} quote={quote} />
        </span>
      </span>
      {/* Left out where the list is the narrow column beside the big chart (961–1279px), so the name keeps its room. */}
      <Sparkline points={trendPoints(quote)} className="max-lg:w-14 max-[359px]:hidden lg:max-xl:hidden" />
      <span className="flex w-[94px] shrink-0 flex-col items-end gap-1 lg:w-auto lg:flex-row lg:items-center lg:gap-3">
        <span
          className={`text-[17px] leading-[22px] tabular-nums lg:min-w-[104px] lg:text-right ${quote.value === null ? "text-ink-4" : "font-semibold text-ink"}`}
          data-price=""
        >
          <Price quote={quote} words={words} />
        </span>
        <span className="lg:hidden">
          <ChangePill quote={quote} words={words} size="sm" />
        </span>
        <span className="max-lg:hidden">
          <ChangePill quote={quote} words={words} />
        </span>
      </span>
    </Link>
  );
}

/** Where a quote comes from: the source (linked to its latest release), its licence, the spec and the footnote. */
function QuoteInfo({ prices, words, quote }: View & { quote: Quote }) {
  const source = prices.sources.find((candidate) => candidate.key === quote.source)!;
  const footnote = quote.footnote === null ? undefined : prices.notes.find((note) => note.ref === quote.footnote);
  return (
    <div className="mt-5 space-y-1 text-[13px] leading-[20px] text-ink-3" data-quote-info="">
      <p className="text-[15px] leading-[20px]">
        {words.source}
        {words.colon}
        {source.latest ? (
          <External href={source.latest.release.url} title={source.latest.release.label} words={words} className="py-3 font-semibold">
            {source.name}
            <Icon name="external" size={14} className="ml-1 inline align-[-2px]" />
          </External>
        ) : (
          source.name
        )}
        {licenceNotes(prices.notes, source).map((note) => (
          <span key={note.link!.url}>
            {" · "}
            {words.licence}{" "}
            <External href={note.link!.url} words={words} className="pb-3 pt-1">
              {note.link!.name}
            </External>
          </span>
        ))}
      </p>
      {quote.spec && <p>{quote.spec}</p>}
      {footnote && (
        <p>
          <NoteText note={footnote} words={words} />
        </p>
      )}
    </div>
  );
}

/** What another quote brings comes up where the last one's stood; what the page came with simply is there. */
function Brought({ className = "", children }: { className?: string; children: ReactNode }) {
  const later = useEntrance();
  return <div className={`${later ? "fade-in" : ""} ${className}`}>{children}</div>;
}

/** The parts under one another carry `data-glide`: where another quote has fewer or more of them, the rest move up or down. */
function Detail({
  prices,
  words,
  locale,
  metal,
  quote,
  range,
  inline,
  drawn,
}: View & { metal: Metal; quote: Quote; range: string | null; inline: boolean; drawn: RefObject<boolean> }) {
  const all = trendPoints(quote);
  const ranges = trendRanges(all);
  const current = ranges.find((candidate) => candidate.key === range) ?? ranges.at(-1);
  const points = current ? trendWindow(all, current.days) : [];
  const lead = metal.quotes[headlineIndex(prices, metal)]!;
  const others = metal.quotes.filter((other) => other.key !== quote.key);
  const q = quote.key === lead.key ? null : quote.key;
  return (
    <div data-metal-detail={metal.key} data-quote={quote.key} className="relative">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="min-w-0">
          <Brought key={quote.key} className="flex flex-wrap items-baseline gap-x-2.5">
            <span className={`text-[22px] font-bold leading-[28px] text-ink ${inline ? "sr-only" : ""}`}>{metal.name}</span>
            <span className="text-[15px] font-normal leading-[20px] text-ink-3" data-quote-title="">
              {quote.title}
            </span>
          </Brought>
        </h2>
        {ranges.length > 1 && (
          <div data-ranges="">
            <PillTabs
              label={words.range}
              size="lg"
              layoutId="metal-range"
              replace
              locale={locale}
              words={feedWords(locale)}
              active={current!.key}
              items={ranges.map(({ key }) => ({
                key,
                label: words.ranges[key],
                to: `/metals${viewSearch({ m: metal.key, q, r: key === ranges.at(-1)!.key ? null : key })}`,
              }))}
            />
          </div>
        )}
      </div>
      <p className="mt-4 flex flex-wrap items-baseline gap-x-3">
        <span
          className={`font-bold tracking-[-0.02em] tabular-nums ${inline ? "text-[34px] leading-[41px]" : "text-[44px] leading-[48px]"} ${quote.value === null ? "text-ink-4" : "text-ink"}`}
          data-price=""
        >
          <Price quote={quote} words={words} />
        </span>
        <span className="text-[17px] leading-[22px] text-ink-3">{quote.unit}</span>
      </p>
      <Brought key={quote.key} className="text-[15px] leading-[20px] text-ink-3">
        {quote.converted && quote.value !== null && (
          <p className="mt-1">
            <Converted prices={prices} words={words} locale={locale} quote={quote} />
          </p>
        )}
        <p className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="inline-flex items-center">
            <Tag value={tagOf(prices, quote)} />
            <span data-period="">{periodOf(prices, quote, words)}</span>
            <Marks prices={prices} words={words} locale={locale} metal={metal} quote={quote} />
          </span>
          {quote.change ? (
            <>
              <ChangePill quote={quote} words={words} />
              <span title={words.againstHint} data-against="">
                {fill(words.against, { period: shortLabel(prices, quote.change.previous.period.label) })}
              </span>
            </>
          ) : (
            quote.value !== null && (
              <span className="text-ink-4" title={words.noChangeHint} data-change="none">
                {words.noChange}
              </span>
            )
          )}
        </p>
      </Brought>
      <div data-glide="trend">
        {points.length > 1 ? (
          <TrendChart prices={prices} quote={quote} metal={`${metal.name} ${quote.title}`} points={points} words={words} locale={locale} drawn={drawn} />
        ) : (
          quote.value !== null && <p className="mt-5 rounded-[14px] bg-bg px-4 py-3.5 text-[15px] leading-[20px] text-ink-3">{words.noTrend}</p>
        )}
      </div>
      <div data-glide="info">
        <Brought key={quote.key}>
          <QuoteInfo prices={prices} words={words} locale={locale} quote={quote} />
        </Brought>
      </div>
      {others.length > 0 && (
        <>
          <h3 data-glide="others" className="mt-7 text-[17px] font-semibold leading-[22px] text-ink">
            {words.others}
          </h3>
          <ul className="mt-2" data-other-quotes="">
            {others.map((other) => (
              <li key={other.key} data-glide={other.key} className="border-t border-line first:border-t-0" data-other={other.key}>
                <Link
                  to={{ search: viewSearch({ m: metal.key, q: other.key === lead.key ? null : other.key, r: range }) }}
                  replace
                  preventScrollReset
                  className="press-row -mx-3 flex min-h-[60px] items-center gap-3 rounded-[14px] px-3 py-2.5 hover:bg-line-soft"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] leading-[20px] text-ink">{other.title}</span>
                    <span className="block truncate text-[13px] leading-[18px] text-ink-3">
                      <Tag value={tagOf(prices, other)} />
                      <span data-period="">{periodOf(prices, other, words)}</span>
                      <Marks prices={prices} words={words} locale={locale} metal={metal} quote={other} />
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span
                      className={`block text-[15px] leading-[20px] tabular-nums ${other.value === null ? "text-ink-4" : "font-semibold text-ink"}`}
                      data-price=""
                    >
                      <Price quote={other} words={words} />
                    </span>
                    <span className="block text-[13px] leading-[18px] text-ink-3">{other.unit}</span>
                  </span>
                  <ChangePill quote={other} words={words} size="sm" />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function OfficialLinks({ links, words }: { links: MetalPrices["officialLinks"]; words: MetalWords }) {
  if (!links.length) return null;
  return (
    <div className="mt-5">
      <h3 id="metals-official-links" className="text-[15px] font-semibold leading-[20px] text-ink">
        {words.official}
      </h3>
      <ul aria-labelledby="metals-official-links" className="mt-1 grid gap-x-8 text-[15px] leading-[20px] lg:grid-cols-2">
        {links.map((entry) => (
          <li key={entry.url} className="py-3 lg:py-1">
            <External href={entry.url} words={words} className="py-3 font-medium lg:py-1">
              {entry.name}
              <Icon name="external" size={14} className="ml-1 inline align-[-2px]" />
            </External>
            <span className="ml-2 text-[13px] text-ink-3">{entry.note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Sources stay in view with their latest period, status and licence links; the longer notes fold away. */
function SourcesSection({ prices, words }: View) {
  const [open, setOpen] = useState(false);
  const notes = (
    <>
      <ul className="mt-1 max-w-[760px] list-disc space-y-2 pl-5 text-[15px] leading-[24px] text-ink-3 marker:text-ink-4">
        <li>{words.kept}</li>
        {prices.notes.map((note, index) => (
          <li key={note.ref ?? `plain-${index}`} id={note.ref === null ? undefined : `n${note.ref}`}>
            <NoteText note={note} words={words} />
          </li>
        ))}
      </ul>
      <OfficialLinks links={prices.officialLinks} words={words} />
    </>
  );
  return (
    <section aria-labelledby="metals-sources" className="card mt-5 px-5 py-5 lg:px-7 lg:py-6" data-metal-sources="">
      <h2 id="metals-sources" className="text-[22px] font-bold leading-[28px] text-ink">
        {words.sources}
      </h2>
      <ul className="mt-3 text-[15px] leading-[20px] text-ink-3">
        {prices.sources.map((source) => (
          <li key={source.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-line py-3 first:border-t-0" data-source={source.key}>
            <span className="inline-flex items-center">
              <Tag value={source.tag} />
              {source.latest ? (
                <External href={source.latest.release.url} title={source.latest.release.label} words={words} className="-my-3 py-3 font-medium">
                  {source.name}
                </External>
              ) : (
                <span className="font-medium text-ink">{source.name}</span>
              )}
            </span>
            {source.latest && (
              <span className="text-[13px]">
                {words.latest} {shortLabel(prices, source.latest.label)}
              </span>
            )}
            {source.status === "stale" && <span className="text-[13px] text-amber-ink">{words.stale}</span>}
            {source.status === "empty" && <span className="text-[13px] text-ink-4">{words.missing}</span>}
            {sourceLinks(prices, source).map((link) => (
              <External key={link.url} href={link.url} words={words} className="-mb-3 pb-3 text-[13px]">
                {link.name}
              </External>
            ))}
          </li>
        ))}
      </ul>
      <div id="metals-notes" className="mt-2 border-t border-line pt-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-[44px] items-center gap-1 text-[15px] font-medium leading-[20px] text-accent noscript:hidden"
        >
          {words.notes}
          <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
        </button>
        <Collapse open={open}>{notes}</Collapse>
        <noscript>{notes}</noscript>
      </div>
    </section>
  );
}

/** The prices on the page, read again every five minutes while the page is in view (as the old page does). */
function useFreshPrices(initial: MetalPrices | null): MetalPrices | null {
  const [prices, setPrices] = useState(initial);
  useEffect(() => {
    if (initial) setPrices(initial);
    let timer: ReturnType<typeof setInterval> | undefined;
    let pending: AbortController | null = null;
    const refresh = async () => {
      if (document.visibilityState !== "visible" || pending) return;
      const request = new AbortController();
      pending = request;
      try {
        const result = await apiFetch(PRICES, {
          cache: "no-cache",
          headers: { accept: "application/json" },
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
          baseUrl: window.location.origin,
        });
        if (!result.ok) throw new Error("price refresh unavailable");
        const next = (await siteShapes()).MetalPrices.parse(await result.json());
        if (!request.signal.aborted) setPrices(next);
      } catch {
        // Nothing the reader has to know: every price says which day it is of, and the next round tries again.
      } finally {
        if (pending === request) pending = null;
      }
    };
    const pause = () => {
      clearInterval(timer);
      pending?.abort();
      pending = null;
    };
    const resume = () => {
      pause();
      if (document.visibilityState === "visible") {
        void refresh();
        timer = setInterval(refresh, 300_000);
      }
    };
    if (document.visibilityState === "visible") timer = setInterval(refresh, 300_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pagehide", pause);
    return () => {
      pause();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pagehide", pause);
    };
  }, [initial]);
  return prices;
}

const WIDE = "(min-width: 961px)";
const listenWidth = (changed: () => void) => {
  const media = matchMedia(WIDE);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};
/** The chosen metal stands beside the list on a wide screen and under its row on a phone; both (null) until the page knows. */
const useWide = (): boolean | null =>
  useSyncExternalStore(
    listenWidth,
    () => matchMedia(WIDE).matches,
    () => null,
  );

/** Leaves a pressed row at `top` of the screen. Where the page ends before that, all of it comes down to its place. */
function stay(row: HTMLElement, top: number) {
  const moved = () => row.getBoundingClientRect().top - top;
  window.scrollBy({ top: moved(), behavior: "instant" });
  const rest = moved();
  if (Math.abs(rest) >= 1 && !still())
    row.closest("article")!.animate([{ transform: `translateY(${-rest}px)` }, { transform: "none" }], { duration: TIME.move, easing: EASE });
}

/**
 * The panel under a metal's row on a phone. One is open at a time: another metal's takes its place at once where it is
 * above the row pressed, which stays under the finger (`stay`), and closes in sight below it. `turns` counts how often
 * each has gone at once, and begins it anew.
 */
function useOnePanel(order: string[], open: string | null) {
  const [list, setList] = useState({ open, turns: {} as Record<string, number> });
  if (list.open !== open) {
    const gone = open && list.open && order.indexOf(list.open) < order.indexOf(open) ? list.open : null;
    setList({ open, turns: gone ? { ...list.turns, [gone]: (list.turns[gone] ?? 0) + 1 } : list.turns });
  }
  return list.turns;
}

export default function Metals({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = metalWords(locale);
  const prices = useFreshPrices(loaderData.prices);
  const { busy, again } = useMending(!prices);
  const [waited] = useState(!prices);
  const hasData = prices?.metals.some((metal) => metal.quotes.some((quote) => quote.value !== null));
  const params = new URLSearchParams(location.search);
  const groups = prices ? groupMetals(prices.metals) : [];
  // The chosen metal; none named, the first of the list, closed on a phone so the list is seen whole first.
  const named = prices?.metals.find((metal) => metal.key === params.get("m"));
  const chosen = named ?? groups[0]?.metals[0];
  const open = !!named && params.get("fold") !== "1";
  const leadOf = (metal: Metal) => metal.quotes[headlineIndex(prices!, metal)]!;
  const quote = chosen ? (chosen.quotes.find((candidate) => candidate.key === params.get("q")) ?? leadOf(chosen)) : null;
  const view = prices ? { prices, words, locale } : null;
  const r = params.get("r");
  const wide = useWide();
  const turns = useOnePanel(
    groups.flatMap((group) => group.metals.map((metal) => metal.key)),
    open ? named.key : null,
  );
  const drawn = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const head = () => area.current!.querySelector<HTMLElement>(matchMedia(WIDE).matches ? "[data-detail-panel]" : "[data-metal-row][aria-current]")!;

  /**
   * What a press is about to change is measured before it does, and goes from there. On a phone the row pressed, or the
   * list a quote was pressed in, stays under the finger.
   */
  const after = useRef<(() => void) | null>(null);
  const pressed = (event: MouseEvent) => {
    const link = (event.target as Element).closest<HTMLElement>("[data-metal-row], [data-other] a");
    if (!link) return;
    const isRow = link.matches("[data-metal-row]");
    const was = quote!.key;
    const kept = isRow ? link : area.current!.querySelector<HTMLElement>("[data-glide=others]")!;
    const { top } = kept.getBoundingClientRect();
    const goOver = wide ? track(area.current!.querySelector("[data-metal-detail]")) : () => stay(kept, top);
    after.current = () => {
      goOver();
      if (isRow) return;
      // The quote pressed has left the list; the one that was shown stands there now, a press away.
      area.current!.querySelector<HTMLElement>(`[data-other="${was}"] a`)?.focus({ preventScroll: true });
      // The price and the chart that were asked for may be above the screen.
      if (head().getBoundingClientRect().top < 0) goTo(head());
    };
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each view.
  useLayoutEffect(() => {
    after.current?.();
    after.current = null;
  }, [chosen?.key, quote?.key, open]);
  // A link to one metal opens with it in view, unless the reader has already begun to move or is coming back.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page is met.
  useEffect(() => {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (named && open && !matchMedia(WIDE).matches && window.scrollY === 0 && entry?.type === "navigate") goTo(head());
  }, []);
  return (
    <article data-metals="" className="pb-12">
      <header className="pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px] text-ink">
          {words.title}
        </h1>
        {prices && <p className="mt-2 text-[17px] leading-[22px] text-ink-3">{prices.intro}</p>}
      </header>
      {!view ? (
        <div className="card mt-6">
          <EmptyState
            title={words.unavailable}
            action={
              <span data-waiting={busy} className="waiting inline-block">
                <button
                  type="button"
                  onClick={again}
                  className="press inline-grid min-h-[44px] place-items-center rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-contrast"
                >
                  {wordsFor(locale).retry}
                </button>
              </span>
            }
          />
        </div>
      ) : !hasData || !chosen || !quote ? (
        <div className="card mt-6 px-5 pb-6 lg:px-7">
          <EmptyState title={words.empty} />
          <OfficialLinks links={view.prices.officialLinks} words={words} />
        </div>
      ) : (
        <div className={waited ? "fade-in" : ""}>
          <div
            ref={area}
            onClickCapture={pressed}
            className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:items-start"
          >
            <section aria-label={words.listLabel} className="card p-2" data-metal-list="">
              {groups.map((group) => (
                <div key={group.key} data-metal-group={group.key}>
                  <h2 className="px-3 pb-1.5 pt-4 text-[13px] font-semibold leading-[18px] text-ink-3 lg:px-4">{words.groups[group.key]}</h2>
                  <ul>
                    {group.metals.map((metal) => {
                      const isChosen = metal.key === chosen.key;
                      const shown = isChosen && open;
                      // A phone's panel closes when its row is pressed again, and opens again as it was.
                      const to = viewSearch({ m: metal.key, q: isChosen ? params.get("q") : null, r, fold: shown && !wide });
                      return (
                        <li
                          key={metal.key}
                          data-metal={metal.key}
                          className={`rounded-[14px] transition-colors duration-[var(--move)] ${shown ? "max-lg:bg-bg" : ""}`}
                        >
                          <MetalRow {...view} metal={metal} quote={leadOf(metal)} chosen={isChosen} to={to} />
                          {!wide && (
                            <Collapse key={turns[metal.key]} open={shown} className="lg:hidden">
                              <div className="px-3 pb-5 pt-3" data-inline-detail="">
                                <Detail {...view} metal={metal} quote={isChosen ? quote : leadOf(metal)} range={r} inline drawn={drawn} />
                              </div>
                            </Collapse>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </section>
            {wide !== false && (
              <section
                aria-label={fill(words.detailLabel, { metal: chosen.name })}
                className="card sticky top-6 scroll-mt-6 p-7 max-lg:hidden"
                data-detail-panel=""
              >
                <Detail {...view} metal={chosen} quote={quote} range={r} inline={false} drawn={drawn} />
              </section>
            )}
          </div>
          <SourcesSection {...view} />
        </div>
      )}
      <Link
        to={localizedPath("/all?category=commodity_market", locale)}
        className="mt-8 inline-flex min-h-[44px] items-center gap-1 text-[15px] font-semibold text-accent hover:underline"
      >
        {words.marketNews}
        <Icon name="arrowRight" size={16} />
      </Link>
    </article>
  );
}
