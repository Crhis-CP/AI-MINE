// The newest reports of the country the reader follows, their province's first (TASK-0633, TASK-0636; Owner, 2026-11-13:
// “不同国家的人看到的是一开始不同的”): right under what leads the page on a phone, beside it on a wide screen. The device's
// time zone names the country until the reader chooses one, and neither leaves the browser. The reports are read there
// from the public v3 lists, so the server sends one page to every reader, cache and search engine: with an empty frame,
// which a short script shows before the first paint where there is a country, so that nothing moves when its news comes.
import { useEffect, useRef, useState } from "react";
import { dateFormatFor } from "../../app/lib/format.ts";
import {
  HOME_COUNTRIES,
  HOME_COUNTRY_BOOT_SCRIPT,
  type HomeCountry,
  homeCountry,
  readHomeProvince,
  WORLD,
  writeHomeCountry,
  writeHomeProvince,
} from "../../app/lib/home-country.ts";
import { useEntrance } from "../../app/lib/hydration.ts";
import { useJurisdictionChoices, useRegionName } from "../feed/filters.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { outletName } from "../lib/outlet.ts";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Select } from "../parts/select.tsx";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { ASIDE, AsideFailed } from "./coming.tsx";
import { countryNewsPath, LOCAL_ROWS, type LocalNews as News, readLocalNews } from "./reads.ts";
import { copyOf, useHomeView } from "./view.tsx";

/** What was last read for each place, so coming back to the page finds the block as tall as it was left. */
const lastRead = new Map<string, News>();
const placeKey = (code: string, province: string | null) => `${code}|${province ?? ""}`;

function useLocal() {
  // A withdrawal puts this block up afresh (ContentGuard): what was read before may hold what just went, and while new
  // arrivals wait, only what was on screen comes back.
  const held = useRef(useHeldItems());
  const [choice, setChoice] = useState<HomeCountry>(homeCountry);
  const { code } = choice;
  const [province, setProvince] = useState<string | null>(() => code && readHomeProvince(code));
  const [news, setNews] = useState<News | "none" | "failed" | null>(() => (code && !held.current ? (lastRead.get(placeKey(code, province)) ?? null) : null));
  const [asked, setAsked] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` is the reader asking again.
  useEffect(() => {
    if (!code) return setNews(null);
    let live = true;
    if (held.current) lastRead.clear();
    setNews(lastRead.get(placeKey(code, province)) ?? null);
    readLocalNews(code, province).then(
      (found) => {
        if (!live) return;
        const allowed = held.current;
        const items = allowed ? found.items.filter((item) => allowed.has(item.id)) : found.items;
        if (!allowed) lastRead.set(placeKey(code, province), found);
        setNews(items.length ? { ...found, items } : "none");
      },
      () => live && setNews((old) => old ?? "failed"),
    );
    return () => {
      live = false;
    };
  }, [code, province, asked]);
  return {
    ...choice,
    province,
    news,
    choose: (value: string) => {
      writeHomeCountry(value);
      const next = value === WORLD ? null : value;
      setProvince(next && readHomeProvince(next));
      setChoice({ code: next, chosen: true });
    },
    chooseProvince: (value: string) => {
      writeHomeProvince(value);
      setProvince(value || null);
    },
    retry: () => setAsked((n) => n + 1),
  };
}

/** On a phone the list is still to come: this many open it, and the rest at a press. */
const PHONE_ROWS = 2;

/** Grey lines as tall as the reports that will take their place. */
function PendingRows() {
  const { words } = useHomeView();
  return (
    <div role="status" aria-label={words.loading}>
      {Array.from({ length: LOCAL_ROWS }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows are all alike.
        <div key={i} className={`h-[85px] pt-3.5 ${i < PHONE_ROWS ? "" : "max-lg:hidden"}`}>
          <div className="skeleton h-3.5 w-11/12" />
          <div className="skeleton mt-2 h-3.5 w-1/2" />
          <div className="skeleton mt-3 h-3 w-1/3" />
        </div>
      ))}
      <div className="h-[58px]" />
    </div>
  );
}
const Pending = () => (
  <>
    <div className="flex h-11 items-center">
      <div className="skeleton h-4 w-28" />
    </div>
    <PendingRows />
  </>
);

/** The reports themselves, the first few on a phone, and the way to the rest. */
function Rows({ code, name, provinceName, news, guessed }: { code: string; name: string; provinceName?: string; news: News; guessed: boolean }) {
  const { words, english, to } = useHomeView();
  const { relativeTime } = dateFormatFor(english);
  const [open, setOpen] = useEntryState("local", false);
  const { list, revealFrom } = useReveal<HTMLOListElement>();
  const folded = !open && news.items.length > PHONE_ROWS + 1;
  return (
    <>
      <ol ref={list} className="divide-y divide-line-soft">
        {news.items.map((item, i) => {
          const { title, lang } = copyOf(item, english);
          return (
            <li key={item.id} data-item-id={item.id} className={folded && i >= PHONE_ROWS ? "max-lg:hidden" : undefined}>
              <IntentLink to={to(`/items/${item.id}`)} className="group block py-2.5">
                <span className="block text-pretty text-[15px] leading-[22px] text-ink transition-colors group-hover:text-accent">
                  {news.near.has(item.id) && (
                    <span data-near="" className="mr-1.5 rounded-mark bg-accent-soft px-1.5 py-0.5 text-[13px] font-semibold leading-[18px] text-accent-ink">
                      {words.near}
                    </span>
                  )}
                  <span lang={lang}>{title}</span>
                </span>
                <span className="num mt-0.5 block text-[13px] leading-[18px] text-ink-4">
                  {outletName(item.publisher_name)} · {relativeTime(item.timeline_at)}
                </span>
              </IntentLink>
            </li>
          );
        })}
      </ol>
      <div className="mt-1 flex flex-wrap items-center gap-x-5">
        {folded && (
          <button
            type="button"
            onClick={() => {
              revealFrom(PHONE_ROWS);
              setOpen(true);
            }}
            className={`${TEXT_BUTTON} lg:hidden`}
          >
            {words.moreReports(news.items.length - PHONE_ROWS)} <Icon name="chevronDown" size={16} />
          </button>
        )}
        <IntentLink to={to(`/country/${code}`)} className={TEXT_BUTTON}>
          {words.allOf(name)} <Icon name="chevronRight" size={16} />
        </IntentLink>
        {provinceName && news.near.size > 0 && (
          <IntentLink to={to(countryNewsPath(news.province!, news.week?.from ?? null))} className={TEXT_BUTTON}>
            {words.allOf(provinceName)} <Icon name="chevronRight" size={16} />
          </IntentLink>
        )}
      </div>
      {(news.week || guessed) && (
        <p className="num text-[13px] leading-[18px] text-ink-4">
          {[news.week && words.lastWeek(news.week.count), guessed && words.guessed].filter(Boolean).join(" · ")}
        </p>
      )}
    </>
  );
}

/** The country, its news, and the choice of another; without a country, the choice alone. */
function Local({ heading: Heading, className }: { heading: "h2" | "h3"; className?: string }) {
  const { words, locale, english } = useHomeView();
  const nameOf = useRegionName(locale);
  const { choices, failed: noChoices } = useJurisdictionChoices();
  const { code, chosen, province, news, choose, chooseProvince, retry } = useLocal();
  // Only the browser's list of places names them, and it comes in a moment.
  if (!choices && !noChoices) return code ? <Pending /> : null;

  const places = choices ?? [];
  const named = (them: typeof places) =>
    them.map((place) => ({ code: place.code, name: nameOf(place) })).sort((a, b) => a.name.localeCompare(b.name, english ? "en" : "zh-Hans-CN"));
  const covered = places.filter((place) => place.news_scope && place.news_count > 0);
  const countries = named(covered.filter((place) => HOME_COUNTRIES.includes(place.code)));
  // Only the provinces the country's news is already sorted into; a country without any offers no second choice.
  const provinces = named(covered.filter((place) => place.kind === "subdivision" && place.parent === code));
  const name = code && nameOf(places.find((place) => place.code === code) ?? { code, label: code, kind: "country" });
  const listed = news !== null && news !== "none" && news !== "failed";
  return (
    <section data-home-country={listed ? code : "line"} aria-labelledby={name ? "home-country" : undefined} className={className}>
      {/* These stay where they are whatever comes under them, and so does the keyboard. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        {name && (
          <Heading id="home-country" className="py-2.5 text-[17px] font-bold leading-6 text-ink">
            {words.about(name)}
          </Heading>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4">
          {provinces.length > 0 && (
            <Select
              look="quiet"
              label={words.province}
              shown={provinces.find((one) => one.code === province)?.name ?? words.anyProvince}
              value={provinces.some((one) => one.code === province) ? province! : ""}
              onChange={(event) => chooseProvince(event.currentTarget.value)}
            >
              <option value="">{words.anyProvince}</option>
              {provinces.map((one) => (
                <option key={one.code} value={one.code}>
                  {one.name}
                </option>
              ))}
            </Select>
          )}
          <Select
            key="country"
            look="quiet"
            label={words.chooseHome}
            shown={code ? words.change : words.choose}
            value={code ?? WORLD}
            onChange={(event) => choose(event.currentTarget.value)}
          >
            <option value={WORLD}>{words.world}</option>
            {code && name && !countries.some((country) => country.code === code) && <option value={code}>{name}</option>}
            {countries.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {!code || !name ? null : news === null ? (
        <PendingRows />
      ) : news === "none" ? (
        <p className="pb-1 text-[15px] leading-[22px] text-ink-3">{words.nothingLocal(name)}</p>
      ) : news === "failed" ? (
        <AsideFailed retry={retry}>{words.localFailed(name)}</AsideFailed>
      ) : (
        <Rows code={code} name={name} provinceName={provinces.find((one) => one.code === news.province)?.name} news={news} guessed={!chosen} />
      )}
    </section>
  );
}

/**
 * Whether the page opens with a country of the reader's own; only the browser can tell. Settled for as long as the page
 * stays open, so another choice changes the news where it was made.
 */
function useStartsLocal(mounted: boolean): boolean | null {
  const [starts, setStarts] = useState<boolean | null>(() => (mounted ? homeCountry().code !== null : null));
  useEffect(() => setStarts((known) => known ?? homeCountry().code !== null), []);
  return starts;
}

/** The reader's own country near the top of the page. */
export function LocalNews() {
  const mounted = useEntrance();
  const starts = useStartsLocal(mounted);
  if (starts === false) return null;
  return (
    <div data-local="" suppressHydrationWarning className={`${ASIDE} !pt-2 max-lg:mb-7 lg:!pt-2.5 ${starts ? "" : "hidden data-[expected]:block"}`}>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: checked-in code; the page's policy allows it by the hash of this exact text (entry.server.tsx). */}
      {!mounted && <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: HOME_COUNTRY_BOOT_SCRIPT }} />}
      {starts ? <Local heading="h2" /> : <Pending />}
    </div>
  );
}

/** Everyone else chooses a country with the map, and reads its news there until the page is opened again. */
export function ChooseLocal() {
  const starts = useStartsLocal(useEntrance());
  return starts === false ? <Local heading="h3" className="mt-3 border-t border-line-soft pt-3" /> : null;
}
