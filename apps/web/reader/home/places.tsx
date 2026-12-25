// The news by country (TASK-1043, from the news map of TASK-0907): land as dots, no borders and no names (DEC-78), and a
// gold circle for each country, as large as its news of the period. A mouse chooses a circle; a finger covers several of
// the small ones at once, so it has the countries as buttons under the map. It is read in the browser from the public v3
// list.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import dotsUrl from "@amp/industry/brand/world-dots.svg?url&no-inline";
import frame from "@amp/industry/brand/world-dots.json";
import { WORLD_POINTS as POINTS } from "../../app/lib/world-points.ts";
import { useRegionName } from "../feed/filters.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { useSeen } from "../lib/seen.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { useMore } from "../parts/more.tsx";
import { Settle, Swap } from "../parts/motion.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { Aside, AsideFailed, ROW_LINK } from "./coming.tsx";
import { ChooseLocal } from "./local.tsx";
import { countryNewsPath, type NewsMap, PERIODS, type Period, readMap, useRead } from "./reads.ts";
import { useHomeView } from "./view.tsx";

type Country = NewsMap["countries"][number];

const project = (code: string) => {
  const [lon, lat] = POINTS[code]!;
  return [lon - frame.west, frame.north - lat] as const;
};
/** A rise worth marking: at least two more than the period before, and half again as many. */
const rising = ({ count, previous }: Country) => count - previous >= 2 && count >= previous * 1.5;

const MOUSE = "(hover: hover) and (pointer: fine)";
const onPointerChange = (changed: () => void) => {
  const media = matchMedia(MOUSE);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};
/** Whether the page is read with a mouse. The server cannot tell, so a phone's buttons come once its scripts run. */
const useMouse = () =>
  useSyncExternalStore(
    onPointerChange,
    () => matchMedia(MOUSE).matches,
    () => true,
  );

/** A country's circle, about its own middle: it grows or shrinks to its news of the period, and one that has just come grows from nothing. */
function Dot({ r, grows }: { r: number; grows: boolean }) {
  const [came] = useState(grows);
  return <circle r={1} style={{ transform: `scale(${r})` }} className={`turn ${came ? "pop-in" : ""}`} />;
}

/**
 * The circles over the land. The busiest country is named, or the one pointed at, or the one the page is narrowed to.
 * `pathOf` is where a circle leads; without it the map is only a picture.
 */
function Picture({ countries, selected, pathOf }: { countries: readonly Country[]; selected: string | null; pathOf: ((code: string) => string) | null }) {
  const { words, locale } = useHomeView();
  const nameOf = useRegionName(locale);
  const seen = useSeen<HTMLDivElement>();
  const [pointed, setPointed] = useState<string | null>(null);
  // Every country the map has shown so far: one without news in another period shrinks to nothing where it is.
  const drawn = useRef(new Set<string>());
  for (const { code } of countries) drawn.current.add(code);
  const later = useRef(false);
  useEffect(() => {
    later.current = true;
  }, []);
  const max = Math.max(1, ...countries.map((country) => country.count));
  const radius = ({ count }: Country) => 2.4 + 6.2 * Math.sqrt(count / max);
  const busiest = countries.reduce<Country | null>((most, country) => (most && most.count >= country.count ? most : country), null);
  const named = countries.find(({ code }) => code === (pointed ?? selected)) ?? busiest;
  const at = (code: string) => {
    const [x, y] = project(code);
    return `translate(${x} ${y})`;
  };
  const chosen = countries.find(({ code }) => code === selected);
  return (
    <div ref={seen} className="group relative overflow-x-clip">
      <svg
        viewBox={`0 0 ${frame.width} ${frame.height}`}
        className="block h-auto w-full"
        aria-hidden={pathOf && countries.length ? undefined : true}
        onMouseLeave={() => setPointed(null)}
      >
        <title>{words.places}</title>
        <use href={`${dotsUrl}#dots`} className="stroke-ink-4 opacity-40" />
        {/* Only a country with more than the period before sends out a ring. */}
        {countries.filter(rising).map((country, i) => (
          <g key={country.code} transform={at(country.code)}>
            <circle
              r={radius(country)}
              className="map-pulse fill-none stroke-hot group-hover:[animation-play-state:paused]"
              strokeWidth={0.6}
              style={{ animationDelay: `${0.6 + ((i * 0.53) % 3.2)}s` }}
            />
          </g>
        ))}
        {[...drawn.current].map((code) => {
          const country = countries.find((one) => one.code === code);
          return (
            <g
              key={code}
              transform={at(code)}
              fillOpacity={country && country === named ? 0.95 : 0.7}
              className={`transition-[fill,fill-opacity] ${country && rising(country) ? "fill-hot" : "fill-accent"}`}
            >
              <Dot r={country ? radius(country) * (code === pointed ? 1.3 : 1) : 0} grows={later.current} />
            </g>
          );
        })}
        {chosen && (
          <g transform={at(chosen.code)} className="fill-none stroke-accent" strokeWidth={1.2}>
            <circle r={1} style={{ transform: `scale(${radius(chosen) + 2.2})` }} vectorEffect="non-scaling-stroke" className="turn" />
          </g>
        )}
        {pathOf &&
          countries.map((country) => (
            <IntentLink
              key={country.code}
              to={pathOf(country.code)}
              aria-label={`${words.placeSaid(nameOf(country), country.count)}${rising(country) ? words.placeRose : ""}`}
              aria-current={country.code === selected ? "true" : undefined}
              onMouseEnter={() => setPointed(country.code)}
              onFocus={() => setPointed(country.code)}
              onBlur={() => setPointed(null)}
            >
              {/* A little more to point at than the smallest circles show. */}
              <circle transform={at(country.code)} r={Math.max(radius(country) + 1.2, 5)} className="fill-transparent" />
            </IntentLink>
          ))}
      </svg>
      {named && <Name country={named} r={radius(named)} />}
    </div>
  );
}

/**
 * The country's name beside its circle, on the other side near the right edge; it goes over from one to the next. The
 * box it is carried by is as large as the map, so a share of the map's width is a share of its own. A screen reader has
 * the link's label.
 */
function Name({ country, r }: { country: Country; r: number }) {
  const { locale } = useHomeView();
  const nameOf = useRegionName(locale);
  const [x, y] = project(country.code);
  const side = x > frame.width * 0.7 ? -1 : 1;
  return (
    <div
      aria-hidden="true"
      className="turn pointer-events-none absolute inset-0 z-10"
      style={{ transform: `translate(calc(${((x + side * r * 1.2) / frame.width) * 100}% + ${side * 6}px), ${(y / frame.height) * 100}%)` }}
    >
      <span
        className="turn num absolute left-0 top-0 whitespace-nowrap rounded-full bg-surface px-2.5 py-0.5 text-[13px] font-semibold leading-[18px] text-ink shadow-[var(--shadow-card)]"
        style={{ transform: `translate(${side < 0 ? "-100%" : "0%"}, -50%)` }}
      >
        <Swap id={country.code}>{nameOf(country)}</Swap>
        <span className="ml-1 font-normal text-ink-3">
          <Swap id={country.count} roll>
            {country.count}
          </Swap>
        </span>
        {rising(country) && <span className="ml-0.5 text-hot">↑</span>}
      </span>
    </div>
  );
}

/** The list under the map opens with this many countries; one more than that is not worth a button. */
const FIRST = 8;
const GRID = "mt-2 grid grid-cols-2 gap-x-5";
/** The countries a finger chooses from, the most news first. */
function Countries({ countries, pathOf }: { countries: readonly Country[]; pathOf: (code: string) => string }) {
  const { words, locale } = useHomeView();
  const nameOf = useRegionName(locale);
  const ranked = [...countries].sort((a, b) => b.count - a.count);
  const { list, shown, more } = useMore<HTMLUListElement>({ name: "countries", total: ranked.length, first: FIRST, say: words.moreCountries });
  return (
    <nav aria-label={words.places}>
      <ul ref={list} className={GRID}>
        {ranked.slice(0, shown).map((country) => (
          <li key={country.code} className="border-t border-line-soft">
            <IntentLink
              to={pathOf(country.code)}
              aria-label={`${words.placeSaid(nameOf(country), country.count)}${rising(country) ? words.placeRose : ""}`}
              className={`${ROW_LINK} flex min-h-11 items-center justify-between gap-x-2 text-[15px] leading-[22px] text-ink`}
            >
              <span className="min-w-0 py-1">{nameOf(country)}</span>
              <span className="num shrink-0 text-[13px] text-ink-3">
                {rising(country) && <span className="mr-0.5 text-hot">↑</span>}
                {country.count}
              </span>
            </IntentLink>
          </li>
        ))}
      </ul>
      {more}
    </nav>
  );
}
/** The same while they are read, with the button under them; there from the first on a phone, whichever scripts run. */
const CountriesPending = () => (
  <div aria-hidden="true" className="pb-9 [@media(hover:hover)_and_(pointer:fine)]:hidden">
    <ul className={GRID}>
      {Array.from({ length: FIRST }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines are all alike.
        <li key={i} className="flex h-[45px] items-center border-t border-line-soft">
          <span className="skeleton h-3.5 w-2/3" />
        </li>
      ))}
    </ul>
  </div>
);

/** `selected`: the country the page is narrowed to; `local`: whether a country to follow can be chosen here. */
export function Places({ selected, local }: { selected: string | null; local: boolean }) {
  const { words, locale, to } = useHomeView();
  const nameOf = useRegionName(locale);
  const [period, setPeriod] = useEntryState<Period>("period", "7d");
  const { value: map, waiting, failed, busy, again } = useRead(`map|${period}`, () => readMap(period));
  const mouse = useMouse();
  const countries = (map?.countries ?? []).filter((country) => country.count > 0 && POINTS[country.code]);
  const riser = countries.filter(rising).sort((a, b) => b.count - b.previous - (a.count - a.previous))[0];
  const own = countries.find((country) => country.code === selected);
  const pathOf = (code: string) => to(countryNewsPath(code, map?.from ?? null));
  const picture = <Picture countries={countries} selected={selected} pathOf={mouse ? pathOf : null} />;
  return (
    <Aside
      id="places"
      title={words.places}
      className="noscript:hidden"
      end={
        <Select
          look="quiet"
          label={words.period}
          shown={<Swap id={period}>{words.periods[period]}</Swap>}
          value={period}
          onChange={(event) => setPeriod(event.currentTarget.value as Period)}
        >
          {PERIODS.map((one) => (
            <option key={one} value={one}>
              {words.periods[one]}
            </option>
          ))}
        </Select>
      }
    >
      {/* Another period: the last one's circles stay until its own are there, and go over to them. */}
      <div data-waiting={!!map && waiting} className="waiting">
        <div className="mt-2">{mouse ? <nav aria-label={words.placesHint}>{picture}</nav> : picture}</div>
        {(map || !failed) && (
          <p className="num mt-2 min-h-9 text-[13px] leading-[18px] text-ink-4" aria-live="polite">
            {!map
              ? words.loading
              : own
                ? words.placeSaid(nameOf(own), own.count)
                : countries.length
                  ? words.placesSaid(
                      countries.length,
                      countries.reduce((sum, { count }) => sum + count, 0),
                      riser ? nameOf(riser) : null,
                    )
                  : words.noPlaces}
            {map && !own && countries.length > 0 && `${mouse ? words.pickDot : ""}${words.noBorders}`}
          </p>
        )}
        {own && map && (
          <IntentLink to={pathOf(own.code)} className={TEXT_BUTTON}>
            {words.placeAll(words.periods[map.window])} <Icon name="chevronRight" size={16} />
          </IntentLink>
        )}
      </div>
      {failed && (
        <AsideFailed busy={busy} retry={again}>
          {words.placesFailed}
        </AsideFailed>
      )}
      <Settle id={map?.window ?? "none"} className="-mx-2.5 px-2.5">
        <div data-waiting={!!map && waiting} className="waiting">
          {!map && !failed && <CountriesPending />}
          {!mouse && countries.length > 0 && <Countries countries={countries.filter((country) => country !== own)} pathOf={pathOf} />}
        </div>
      </Settle>
      {local && <ChooseLocal />}
    </Aside>
  );
}
