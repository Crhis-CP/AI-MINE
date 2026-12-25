// The newest reports of the country the reader follows, their province's first (TASK-0633, TASK-0636; Owner, 2026-11-13:
// “不同国家的人看到的是一开始不同的”): right under what leads the page on a phone, beside it on a wide screen. The device's
// time zone names the country until the reader chooses one, and neither leaves the browser. The reports are read there
// from the public v3 lists, so the server sends one page to every reader, cache and search engine: with an empty frame,
// which a short script shows before the first paint where there is a country, so that nothing moves when its news comes.
import { useEffect, useState } from "react";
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
import { outletName } from "../lib/outlet.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { useMore } from "../parts/more.tsx";
import { Brought } from "../parts/brought.tsx";
import { Collapse, Settle, Swap } from "../parts/motion.tsx";
import { Select } from "../parts/select.tsx";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { ASIDE, AsideFailed, ROW_LINK } from "./coming.tsx";
import { countryNewsPath, forget, LOCAL_ROWS, type LocalNews as News, readLocalNews, useRead } from "./reads.ts";
import { copyOf, useHomeView } from "./view.tsx";

function useLocal() {
  // A withdrawal puts this block up afresh (ContentGuard): what was read before may hold what just went, and while new
  // arrivals wait, only what was on screen comes back.
  const now = useHeldItems();
  const [held] = useState(() => {
    if (now) forget();
    return now;
  });
  const [choice, setChoice] = useState<HomeCountry>(homeCountry);
  const { code } = choice;
  const [province, setProvince] = useState<string | null>(() => code && readHomeProvince(code));
  const read = async () => {
    const found = await readLocalNews(code!, province);
    return held ? { ...found, items: found.items.filter((item) => held.has(item.id)) } : found;
  };
  return {
    ...choice,
    province,
    ...useRead<News>(code && `local|${code}|${province ?? ""}`, read),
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

/** The reports themselves, the first few on a phone, and the way to the rest. */
function Rows({ news, nameOf, guessed }: { news: News; nameOf: (code: string) => string; guessed: boolean }) {
  const { words, english, to } = useHomeView();
  const { relativeTime } = dateFormatFor(english);
  const { code, province, items, near, week } = news;
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: "local",
    total: items.length,
    first: PHONE_ROWS,
    say: words.moreReports,
    className: "lg:hidden",
  });
  return (
    <>
      <ol ref={list} className="divide-y divide-line-soft">
        {items.map((item, i) => {
          const { title, lang } = copyOf(item, english);
          return (
            <li key={item.id} data-item-id={item.id} className={i < shown ? undefined : "max-lg:hidden"}>
              <IntentLink to={to(`/items/${item.id}`)} className={`group block py-2.5 ${ROW_LINK}`}>
                <span className="block text-pretty text-[15px] leading-[22px] text-ink transition-colors group-hover:text-accent">
                  {near.has(item.id) && (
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
        {more}
        <IntentLink to={to(`/country/${code}`)} className={TEXT_BUTTON}>
          {words.allOf(nameOf(code))} <Icon name="chevronRight" size={16} />
        </IntentLink>
        {province && near.size > 0 && (
          <IntentLink to={to(countryNewsPath(province, week?.from ?? null))} className={TEXT_BUTTON}>
            {words.allOf(nameOf(province))} <Icon name="chevronRight" size={16} />
          </IntentLink>
        )}
      </div>
      {(week || guessed) && (
        <p className="num text-[13px] leading-[18px] text-ink-4">
          {[week && words.lastWeek(week.count), guessed && words.guessed].filter(Boolean).join(" · ")}
        </p>
      )}
    </>
  );
}

/** The country, its news, and the choice of another; without a country, the choice alone. */
function Local({ heading: Heading, className = "" }: { heading: "h2" | "h3"; className?: string }) {
  const { words, locale, english } = useHomeView();
  const placeName = useRegionName(locale);
  const { choices } = useJurisdictionChoices();
  const { code, chosen, province, value: news, waiting, failed, busy, again, choose, chooseProvince } = useLocal();
  const nameOf = (code: string) => placeName(choices?.find((place) => place.code === code) ?? { code, label: code });
  const covered = (choices ?? [])
    .filter((place) => place.news_scope && place.news_count > 0)
    .map(({ code, kind, parent }) => ({ code, kind, parent, name: nameOf(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, english ? "en" : "zh-Hans-CN"));
  const countries = covered.filter((place) => HOME_COUNTRIES.includes(place.code));
  // Only the provinces the country's news is already sorted into; a country without any offers no second choice.
  const provinces = covered.filter((place) => place.kind === "subdivision" && place.parent === code);
  if (!code && !countries.length) return null;
  const [before, after] = words.about("|").split("|");
  const state = failed ? "failed" : !news ? "pending" : news.items.length ? "listed" : "none";
  return (
    <section
      data-home-country={code && state === "listed" && !waiting ? code : "line"}
      aria-labelledby={code ? "home-country" : undefined}
      className={`${className} noscript:hidden`}
    >
      {/* These stay where they are whatever comes under them, and so does the keyboard. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        {/* The country in the heading is what the device's own list, which lies over it, changes. */}
        <div className="press relative rounded-control has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent">
          {code ? (
            <Heading id="home-country" className="py-2.5 text-[17px] font-bold leading-6 text-ink">
              {before}
              <Swap id={code}>{nameOf(code)}</Swap>
              <Icon name="chevronDown" size={16} className="mx-0.5 inline-block align-[-3px] text-ink-4" />
              {after}
            </Heading>
          ) : (
            <p className="flex items-center gap-1.5 py-2.5 text-[15px] leading-6 text-ink-3">
              {words.choose} <Icon name="chevronDown" size={16} className="opacity-70" />
            </p>
          )}
          <select
            aria-label={words.chooseHome}
            value={code ?? WORLD}
            onChange={(event) => choose(event.currentTarget.value)}
            className="absolute inset-0 w-full cursor-pointer appearance-none bg-surface text-[16px] text-ink opacity-0"
          >
            <option value={WORLD}>{words.world}</option>
            {code && !countries.some((country) => country.code === code) && <option value={code}>{nameOf(code)}</option>}
            {countries.map((country) => (
              <option key={country.code} value={country.code}>
                {country.name}
              </option>
            ))}
          </select>
        </div>
        {provinces.length > 0 && (
          <Select
            look="quiet"
            label={words.province}
            shown={<Swap id={province ?? ""}>{provinces.find((one) => one.code === province)?.name ?? words.anyProvince}</Swap>}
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
      </div>
      <Collapse open={code !== null}>
        <Settle id={[state, news?.code, news?.province].join()} className="-mx-2.5 px-2.5">
          {failed ? (
            <AsideFailed busy={busy} retry={again}>
              {words.localFailed(nameOf(code!))}
            </AsideFailed>
          ) : news ? (
            // Another place: the last one's reports stay until its own are there.
            <div data-waiting={waiting} className="waiting">
              <Brought key={[news.code, news.province].join()}>
                {news.items.length ? (
                  <Rows news={news} nameOf={nameOf} guessed={!chosen} />
                ) : (
                  <p className="pb-1 text-[15px] leading-[22px] text-ink-3">{words.nothingLocal(nameOf(news.code))}</p>
                )}
              </Brought>
            </div>
          ) : (
            <PendingRows />
          )}
        </Settle>
      </Collapse>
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
    <div
      data-local=""
      data-glide="local"
      suppressHydrationWarning
      className={`${ASIDE} !pt-2 max-lg:mb-7 lg:!pt-2.5 ${starts ? "" : "hidden data-[expected]:block"}`}
    >
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: checked-in code; the page's policy allows it by the hash of this exact text (entry.server.tsx). */}
      {!mounted && <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: HOME_COUNTRY_BOOT_SCRIPT }} />}
      {starts ? (
        <Local heading="h2" />
      ) : (
        <>
          <div className="flex h-11 items-center">
            <div className="skeleton h-4 w-28" />
          </div>
          <PendingRows />
        </>
      )}
    </div>
  );
}

/** Everyone else chooses a country with the map, and reads its news there until the page is opened again. */
export function ChooseLocal() {
  const starts = useStartsLocal(useEntrance());
  return starts === false ? <Local heading="h3" className="mt-3 border-t border-line-soft pt-3" /> : null;
}
