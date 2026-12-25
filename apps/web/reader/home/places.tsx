// The news by country (TASK-1043, from the news map of TASK-0907): land as dots, no borders and no names (DEC-78), and a
// gold circle for each country, as large as its news of the period. A mouse chooses a circle; a finger covers several of
// the small ones at once, so it has the countries as buttons under the map. It is read in the browser from the public v3
// list.
import { useEffect, useState, useSyncExternalStore } from "react";
import dotsUrl from "@amp/industry/brand/world-dots.svg?url&no-inline";
import frame from "@amp/industry/brand/world-dots.json";
import { WORLD_POINTS as POINTS } from "../../app/lib/world-points.ts";
import { useRegionName } from "../feed/filters.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { Aside, AsideFailed } from "./coming.tsx";
import { ChooseLocal } from "./local.tsx";
import { countryNewsPath, type NewsMap, PERIODS, type Period, readMap } from "./reads.ts";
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

/** How long before a failed read of the map is tried once more: the service may only be restarting. */
const RETRY_MS = 2500;
function useMap(period: Period) {
  const [map, setMap] = useState<NewsMap | null>(null),
    [failed, setFailed] = useState(false),
    [asked, setAsked] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` is the reader asking again.
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    setFailed(false);
    const attempt = (retries: number) =>
      readMap(period).then(
        (found) => live && setMap(found),
        () => {
          if (!live) return;
          if (retries > 0) timer = setTimeout(() => attempt(retries - 1), RETRY_MS);
          else setFailed(true);
        },
      );
    attempt(1);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [period, asked]);
  return { map: map?.window === period ? map : null, failed, retry: () => setAsked((n) => n + 1) };
}

/**
 * The circles over the land. The busiest country is named, or the one pointed at, or the one the page is narrowed to.
 * `pathOf` is where a circle leads; without it the map is only a picture.
 */
function Picture({ countries, selected, pathOf }: { countries: readonly Country[]; selected: string | null; pathOf: ((code: string) => string) | null }) {
  const { words, locale } = useHomeView();
  const nameOf = useRegionName(locale);
  const [pointed, setPointed] = useState<string | null>(null);
  const max = Math.max(1, ...countries.map((country) => country.count));
  const radius = ({ count }: Country) => 2.4 + 6.2 * Math.sqrt(count / max);
  const busiest = countries.reduce<Country | null>((most, country) => (most && most.count >= country.count ? most : country), null);
  const named = countries.find(({ code }) => code === (pointed ?? selected)) ?? busiest;
  const [x, y] = named ? project(named.code) : [0, 0];
  const beside = named ? `${((radius(named) * 1.2) / frame.width) * 100}% + 6px` : "";
  const circle = (country: Country, i: number) => {
    const [cx, cy] = project(country.code),
      r = radius(country),
      up = rising(country);
    return (
      <>
        {/* Only a country with more than the period before sends out a ring. */}
        {up && (
          <circle
            cx={cx}
            cy={cy}
            r={r}
            className="map-pulse fill-none stroke-hot"
            strokeWidth={0.6}
            style={{ animationDelay: `${0.6 + ((i * 0.53) % 3.2)}s` }}
          />
        )}
        {country.code === selected && <circle cx={cx} cy={cy} r={r + 2.2} className="fill-none stroke-accent" strokeWidth={0.9} />}
        {/* A little more to point at than the smallest circles show. */}
        <circle cx={cx} cy={cy} r={Math.max(r + 1.2, 5)} className="fill-transparent" />
        <g className="map-dot">
          <circle
            cx={cx}
            cy={cy}
            r={r}
            className={`map-bubble ${up ? "fill-hot" : "fill-accent"}`}
            style={{ animationDelay: `${0.06 + i * 0.04}s` }}
            fillOpacity={country === named ? 0.95 : 0.7}
          />
        </g>
      </>
    );
  };
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${frame.width} ${frame.height}`} className="block h-auto w-full" aria-hidden={pathOf && countries.length ? undefined : true}>
        <title>{words.places}</title>
        <use href={`${dotsUrl}#dots`} className="stroke-ink-4 opacity-40" />
        {countries.map((country, i) =>
          pathOf ? (
            <IntentLink
              key={country.code}
              to={pathOf(country.code)}
              className="map-dot-link"
              aria-label={`${words.placeSaid(nameOf(country), country.count)}${rising(country) ? words.placeRose : ""}`}
              aria-current={country.code === selected ? "true" : undefined}
              onMouseEnter={() => setPointed(country.code)}
              onMouseLeave={() => setPointed((code) => (code === country.code ? null : code))}
              onFocus={() => setPointed(country.code)}
              onBlur={() => setPointed((code) => (code === country.code ? null : code))}
            >
              {circle(country, i)}
            </IntentLink>
          ) : (
            <g key={country.code}>{circle(country, i)}</g>
          ),
        )}
      </svg>
      {/* Ordinary text over the map, on the other side of its circle near the right edge. A screen reader has the link's label. */}
      {named && (
        <span
          key={named.code}
          aria-hidden="true"
          className="map-label num pointer-events-none absolute z-10 -translate-y-1/2 whitespace-nowrap rounded-full bg-surface px-2.5 py-0.5 text-[13px] font-semibold leading-[18px] text-ink shadow-[var(--shadow-card)]"
          style={{
            top: `${(y / frame.height) * 100}%`,
            ...(x > frame.width * 0.7
              ? { right: `calc(${100 - (x / frame.width) * 100}% + ${beside})` }
              : { left: `calc(${(x / frame.width) * 100}% + ${beside})` }),
          }}
        >
          {nameOf(named)}
          <span className="ml-1 font-normal text-ink-3">{named.count}</span>
          {rising(named) && <span className="ml-0.5 text-hot">↑</span>}
        </span>
      )}
    </div>
  );
}

/** The list under the map opens with this many countries; one more than that is not worth a button. */
const FIRST = 8;
const GRID = "mt-2 grid grid-cols-2 gap-x-5";
const CELL = "flex min-h-11 items-center border-t border-line-soft";
/** The countries a finger chooses from, the most news first. */
function Countries({ countries, pathOf }: { countries: readonly Country[]; pathOf: (code: string) => string }) {
  const { words, locale } = useHomeView();
  const nameOf = useRegionName(locale);
  const [all, setAll] = useEntryState("countries", false);
  const { list, revealFrom } = useReveal<HTMLUListElement>();
  const ranked = [...countries].sort((a, b) => b.count - a.count);
  const shown = all || ranked.length <= FIRST + 1 ? ranked : ranked.slice(0, FIRST);
  return (
    <nav aria-label={words.places}>
      <ul ref={list} className={GRID}>
        {shown.map((country) => (
          <li key={country.code}>
            <IntentLink
              to={pathOf(country.code)}
              aria-label={`${words.placeSaid(nameOf(country), country.count)}${rising(country) ? words.placeRose : ""}`}
              className={`${CELL} justify-between gap-x-2 text-[15px] leading-[22px] text-ink`}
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
      {shown.length < ranked.length && (
        <button
          type="button"
          onClick={() => {
            revealFrom(shown.length);
            setAll(true);
          }}
          className={TEXT_BUTTON}
        >
          {words.moreCountries(ranked.length - shown.length)} <Icon name="chevronDown" size={16} />
        </button>
      )}
    </nav>
  );
}
/** The same while they are read. */
const CountriesPending = () => (
  <ul aria-hidden="true" className={GRID}>
    {Array.from({ length: FIRST }, (_, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: the lines are all alike.
      <li key={i} className={CELL}>
        <span className="skeleton h-3.5 w-2/3" />
      </li>
    ))}
  </ul>
);

/** `selected`: the country the page is narrowed to; `local`: whether a country to follow can be chosen here. */
export function Places({ selected, local }: { selected: string | null; local: boolean }) {
  const { words, locale, to } = useHomeView();
  const nameOf = useRegionName(locale);
  const [period, setPeriod] = useEntryState<Period>("period", "7d");
  const { map, failed, retry } = useMap(period);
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
      end={
        <Select
          look="quiet"
          label={words.period}
          shown={words.periods[period]}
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
      <div className="mt-2">{mouse ? <nav aria-label={words.placesHint}>{picture}</nav> : picture}</div>
      {failed ? (
        <AsideFailed retry={retry}>{words.placesFailed}</AsideFailed>
      ) : (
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
      {own && (
        <IntentLink to={pathOf(own.code)} className={TEXT_BUTTON}>
          {words.placeAll(words.periods[period])} <Icon name="chevronRight" size={16} />
        </IntentLink>
      )}
      {!mouse && !map && !failed && <CountriesPending />}
      {!mouse && countries.length > 0 && <Countries countries={countries.filter((country) => country !== own)} pathOf={pathOf} />}
      {local && <ChooseLocal />}
    </Aside>
  );
}
