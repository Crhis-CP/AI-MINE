// What the news lists are narrowed to (TASK-0906, TASK-1043). On a wide screen 全部动态 and a topic's list have their
// conditions in a panel over the list (the home page's are its own, home/filters.tsx); on a phone every list has them in
// the bar: what is chosen, the sheet it is changed in, and the rest as chips. A choice applies as it is made. Addresses
// are Chinese site paths until a link puts them in the page's language; `base` is the list's own.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type NavigateOptions, useLocation, useNavigate, useNavigationType } from "react-router";
import { MINING_CATEGORY_LABELS } from "@amp/industry/mining-taxonomy";
import type { schemas as publicSchemas } from "@amp/contracts/http/public";
import { CATEGORY_KEYS, type CategoryFilterKey, canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { isValidDate } from "@amp/contracts/time";
import type { z } from "zod";
import { beijingDate } from "../../shared/format.ts";
import { apiFetch } from "../../shared/http.ts";
import { fill, type Locale, type Section, localizedPath, scopeLabel, wordsFor } from "../i18n/locale.ts";
import { Link } from "../parts/link.tsx";
import { Sheet } from "../parts/sheet.tsx";
import { tagLabel } from "../item/card-words.ts";
import { useAsked } from "../lib/asked.ts";
import { dayLabel } from "../lib/dates.ts";
import { track } from "../lib/motion.ts";
import { siteShapes } from "../lib/shapes.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ChoiceGrid, FilterCapsule, SheetField, toFilters } from "../parts/filters.tsx";
import { Collapse, Swap, usePresence } from "../parts/motion.tsx";
import { Select } from "../parts/select.tsx";
import { useOpenSearch } from "../search/overlay.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { hrefWith, MORE_KEYS, scopePath, withoutFilters } from "./address.ts";
import { categoryName } from "./card.tsx";
import { PillTabs } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

type Choice = z.infer<typeof publicSchemas.PolicyJurisdictionList>[number] & { name: Record<Locale, string> };
type Facets = { sources: Array<{ id: string; name: string; count: number }>; minerals: string[] };
type Patch = Record<string, string | null>;

export const categoryOf = (key: string, locale: Locale) => categoryName(key, (MINING_CATEGORY_LABELS as Record<string, string>)[key] ?? key, locale);

// ── The country list: read once per tab and shared by every control (after hydration only; not in the HTML).

type Countries = { choices: Choice[] | null; failed: boolean; busy: boolean };
const NOT_READ: Countries = { choices: null, failed: false, busy: false };
let countries = NOT_READ;
const listeners = new Set<() => void>();
const listen = (changed: () => void) => {
  listeners.add(changed);
  return () => void listeners.delete(changed);
};
function setCountries(next: Countries) {
  countries = next;
  for (const changed of listeners) changed();
}
async function fetchChoices(): Promise<Choice[]> {
  const [response, shapes, { placeNamer }] = await Promise.all([
    apiFetch("/api/site/jurisdictions", { baseUrl: window.location.origin }),
    siteShapes(),
    // Every country and province by name, some 20 KB: what a page needs of it before this is in what the server read.
    import("../lib/countries.ts"),
  ]);
  if (!response.ok) throw new Error("jurisdictions unavailable");
  const [zh, en] = [placeNamer("zh"), placeNamer("en")];
  return shapes.PolicyJurisdictionList.parse(await response.json()).map((place) => ({ ...place, name: { zh: zh(place), en: en(place) } }));
}
let reading = false;
function readCountries() {
  if (countries.choices || reading) return;
  reading = true;
  // The first read says nothing until it is over: a page that draws itself again as its scripts arrive would set a
  // control back that the reader has just used.
  if (countries.failed) setCountries({ ...countries, busy: true });
  fetchChoices()
    // One quiet second try before it is said that they could not be read (TASK-0568 Q2).
    .catch(() => new Promise((resolve) => setTimeout(resolve, 2500)).then(fetchChoices))
    .then(
      (choices) => ({ choices, failed: false, busy: false }),
      () => ({ choices: null, failed: true, busy: false }),
    )
    .then((read) => {
      reading = false;
      setCountries(read);
    });
}

export function useJurisdictionChoices(): Countries & { again: () => void } {
  const read = useSyncExternalStore(
    listen,
    () => countries,
    () => NOT_READ,
  );
  useEffect(readCountries, []);
  useRetrying(read.failed, readCountries);
  return { ...read, again: readCountries };
}

/** What is under no country's name: all of it, or, in addresses kept from before, one part of it. */
const OTHER = ["other", "unknown", "none"];

/** What the place a list is narrowed to is called: `given` is what the server read, for as long as the browser has no list. */
export function usePlaceName(code: string | null, given: string | null | undefined, words: FeedWords, locale: Locale): string | null {
  const { choices } = useJurisdictionChoices();
  if (!code) return null;
  if (OTHER.includes(code)) return words.otherPlace;
  const place = choices?.find((choice) => choice.code === code);
  return place ? place.name[locale] : (given ?? words.country);
}

/**
 * The places a list can be narrowed to, with how many reports each has: those with the most first, a country's provinces
 * under its name, and last what is under none of them. `value` stays among them whatever was read.
 */
export function CountryOptions({ value, words, locale }: { value: string | null; words: FeedWords; locale: Locale }) {
  const { choices } = useJurisdictionChoices();
  const places = [...(choices ?? [])].sort((a, b) => b.news_count - a.news_count);
  const nations = places.filter((place) => place.kind === "country");
  const groups = [
    { key: "country", label: words.groupCountry, places: nations },
    ...nations.map((country) => ({
      key: country.code,
      label: `${country.name[locale]} · ${words.groupSubdivision}`,
      places: places.filter((place) => place.kind === "subdivision" && place.parent === country.code),
    })),
    { key: "organization", label: words.groupOrganization, places: places.filter((place) => place.kind === "organization") },
  ].filter((group) => group.places.length > 0);
  return (
    <>
      {value && !OTHER.includes(value) && !choices?.some((place) => place.code === value) && <option value={value}>{words.currentCountry}</option>}
      {groups.map(({ key, label, places: listed }) => (
        <optgroup key={key} label={label}>
          {listed.map((place) => (
            <option key={place.code} value={place.code}>
              {place.name[locale]}
              {fill(words.countValue, { value: place.news_count })}
            </option>
          ))}
        </optgroup>
      ))}
      <option value={value && OTHER.includes(value) ? value : "other"}>{words.otherPlace}</option>
    </>
  );
}

/** Said beside the countries' control while there are none to choose from; they are read again by themselves. */
function CountriesFailed({ words, locale }: { words: FeedWords; locale: Locale }) {
  const { failed, busy, again } = useJurisdictionChoices();
  if (!failed) return null;
  return (
    <span className="fade-in inline-flex flex-wrap items-center gap-x-3 text-[15px] leading-[22px] text-ink-3">
      {words.countriesFailed}
      <button type="button" onClick={again} disabled={busy} data-waiting={busy} className={`${TEXT_BUTTON} waiting`}>
        {wordsFor(locale).retry}
      </button>
    </span>
  );
}

const hasMore = (params: URLSearchParams) => MORE_KEYS.some((key) => params.get(key));
/** Whether anything narrows the list; a category there is none of, or the retired channel, does not. */
export const isNarrowed = (params: URLSearchParams): boolean =>
  !!canonicalCategoryFilter(params.get("category")) || !!params.get("jurisdiction") || !!params.get("tag") || hasMore(params);

/** The conditions a page was asked for, those on their way first. A place's name stands only for the place it was read with. */
function useConditions(read: { category: CategoryFilterKey | null; jurisdiction: string | null; place?: string | null }, words: FeedWords, locale: Locale) {
  const { params, pending } = useAsked();
  const category = pending ? canonicalCategoryFilter(params.get("category")) : read.category;
  const jurisdiction = pending ? params.get("jurisdiction") : read.jurisdiction;
  const placeName = usePlaceName(jurisdiction, jurisdiction === read.jurisdiction ? read.place : null, words, locale);
  return { params, category, jurisdiction, placeName, narrowed: isNarrowed(params) };
}

// ── The source, commodity and days, which the picks do not have.

const dayIn = (params: URLSearchParams, name: string) => {
  const day = params.get(name);
  return day && isValidDate(day) ? day : "";
};
/** The days a list is narrowed to; one day by itself (`on`) is both ends of them. */
const daysOf = (params: URLSearchParams) => ({ from: dayIn(params, "on") || dayIn(params, "from"), to: dayIn(params, "on") || dayIn(params, "to") });

/** The source, commodity and days a list is narrowed to, each by its name. */
function moreChosen(params: URLSearchParams, facets: Facets | null | undefined, words: FeedWords, locale: Locale) {
  const source = params.get("source"),
    mineral = params.get("mineral"),
    { from, to } = daysOf(params),
    today = beijingDate(Date.now()),
    day = (date: string) => dayLabel(date, today, locale === "en");
  return [
    source && { key: "source", label: facets?.sources.find((one) => one.id === source)?.name ?? words.source },
    mineral && { key: "mineral", label: mineral },
    (from || to) && {
      key: "days",
      label:
        from === to ? day(from) : from && to ? `${day(from)}–${day(to)}` : from ? fill(words.dayFrom, { day: day(from) }) : fill(words.dayTo, { day: day(to) }),
    },
  ].filter((one) => !!one);
}

/** A day typed figure by figure is a date long before it is the one that is meant. */
const TYPED = 700;
function DayField({ name, label, value, onChoose }: { name: "from" | "to"; label: string; value: string; onChoose: (day: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const typed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // For as long as the reader is in it, it holds what they are putting there.
  useEffect(() => {
    if (field.current !== document.activeElement) field.current!.value = value;
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const settle = () => {
    clearTimeout(timer.current);
    const { value: day, validity } = field.current!;
    if (validity.valid && day !== value) onChoose(day);
  };
  return (
    <label className="flex min-h-11 min-w-0 items-center gap-2 rounded-full bg-surface px-4 text-[15px] text-ink-3 ring-1 ring-inset ring-line focus-within:ring-accent">
      <span className="shrink-0">{label}</span>
      <input
        ref={field}
        type="date"
        name={name}
        min="2000-01-01"
        defaultValue={value}
        onPointerDown={() => {
          typed.current = false;
        }}
        onKeyDown={() => {
          typed.current = true;
        }}
        onChange={() => {
          clearTimeout(timer.current);
          if (typed.current) timer.current = setTimeout(settle, TYPED);
          else settle();
        }}
        onBlur={() => {
          settle();
          if (!field.current!.validity.valid) field.current!.value = value;
        }}
        className="num h-11 min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none lg:text-[15px]"
      />
    </label>
  );
}

/** `onChosen`: what holds these goes away once something is chosen in it, but not for a day, which often takes two. */
export function SourceDateFields({
  base,
  facets,
  onChosen,
  words,
  locale,
}: {
  base: string;
  facets?: Facets | null;
  onChosen?: () => void;
  words: FeedWords;
  locale: Locale;
}) {
  const { params } = useAsked();
  const navigate = useNavigate();
  const choose = (patch: Patch, options?: NavigateOptions) =>
    void navigate(localizedPath(hrefWith(base, params, patch), locale), { preventScrollReset: !onChosen, ...options });
  const source = params.get("source"),
    mineral = params.get("mineral"),
    days = daysOf(params);
  const pick = (name: "source" | "mineral") => (event: { currentTarget: HTMLSelectElement }) => {
    choose({ [name]: event.currentTarget.value });
    onChosen?.();
  };
  // One end moved past the other takes it along. The days are one step back, however often they are changed.
  const pickDay = (name: "from" | "to", day: string) => {
    const next = { ...days, [name]: day };
    if (next.from && next.to && next.from > next.to) next[name === "from" ? "to" : "from"] = day;
    choose({ on: null, ...next }, { replace: !!(days.from || days.to) });
  };
  const known = facets?.sources.find((one) => one.id === source);
  return (
    <div className="grid gap-2.5 lg:flex lg:flex-wrap">
      <Select
        name="source"
        label={words.source}
        shown={source ? (known?.name ?? words.currentSourceNoMatch) : words.allSources}
        look={source ? "chosen" : "pill"}
        value={source ?? ""}
        onChange={pick("source")}
        className="justify-between lg:max-w-[260px]"
      >
        <option value="">{words.allSources}</option>
        {source && !known && <option value={source}>{words.currentSourceNoMatch}</option>}
        {facets?.sources.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
            {fill(words.countValue, { value: one.count })}
          </option>
        ))}
      </Select>
      <Select
        name="mineral"
        label={words.commodity}
        shown={mineral ?? words.allCommodities}
        look={mineral ? "chosen" : "pill"}
        value={mineral ?? ""}
        onChange={pick("mineral")}
        className="justify-between"
      >
        <option value="">{words.allCommodities}</option>
        {mineral && !facets?.minerals.includes(mineral) && <option value={mineral}>{mineral}</option>}
        {facets?.minerals.map((one) => (
          <option key={one} value={one}>
            {one}
          </option>
        ))}
      </Select>
      <DayField name="from" label={words.from} value={days.from} onChoose={(day) => pickDay("from", day)} />
      <DayField name="to" label={words.to} value={days.to} onChoose={(day) => pickDay("to", day)} />
    </div>
  );
}

/** Folded, it says what of these is in force. */
function MoreToggle({ open, onToggle, chosen, words }: { open: boolean; onToggle: () => void; chosen: Array<{ label: string }>; words: FeedWords }) {
  const shown = (!open && chosen.map(({ label }) => label).join(" · ")) || words.moreConditions;
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={`${TEXT_BUTTON} min-w-0 max-w-full noscript:hidden`}>
      <span className="truncate">
        <Swap id={shown}>{shown}</Swap>
      </span>
      <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/** Comes and goes where nothing else has to move for it. */
function Passing({ show, className = "", children }: { show: boolean; className?: string; children: ReactNode }) {
  const { ref, mounted, on } = usePresence<HTMLSpanElement>(show);
  const last = useRef(children);
  if (show) last.current = children;
  if (!mounted) return null;
  return (
    <span ref={ref} data-on={on} className={`float inline-flex min-w-0 ${className}`}>
      {last.current}
    </span>
  );
}

/** The conditions of a list on a wide screen, and wherever there are no scripts. Phones use FeedBar. */
export function FeedPanel({
  base,
  category: read,
  jurisdiction: readPlace,
  place,
  facets,
  words,
  locale,
}: {
  base: string;
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  place?: string | null;
  facets: Facets | null;
  words: FeedWords;
  locale: Locale;
}) {
  const { params, category, jurisdiction, placeName, narrowed } = useConditions({ category: read, jurisdiction: readPlace, place }, words, locale);
  const navigate = useNavigate();
  // Conditions that come into force, on the way back too, are seen; those there are may be folded away.
  const more = hasMore(params);
  const [open, setOpen] = useState(more);
  const [had, setHad] = useState(more);
  if (had !== more) {
    setHad(more);
    if (more) setOpen(true);
  }
  const tag = params.get("tag");
  const to = (patch: Patch) => hrefWith(base, params, patch);
  const here = [...params].filter(([key, value]) => value && !["jurisdiction", "page", "cursor", "deep", "anchorAt", ...MORE_KEYS].includes(key));
  return (
    <div className="mb-5 mt-3 rounded-card border border-line bg-surface px-3 py-2.5 max-lg:hidden max-lg:noscript:block">
      <PillTabs
        items={[
          { key: "all", label: words.allCategories, to: to({ category: null }) },
          ...CATEGORY_KEYS.map((key) => ({ key, label: categoryOf(key, locale), to: to({ category: key }) })),
        ]}
        active={category ?? "all"}
        layoutId="all-category"
        label={words.categoryTabs}
        locale={locale}
        words={words}
      />
      {/* Every choice applies by itself; the form is sent only where there are no scripts. */}
      <form method="get" action={localizedPath(base, locale)} onSubmit={(event) => event.preventDefault()}>
        {here.map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line-soft pt-2">
          <Select
            name="jurisdiction"
            data-country-select=""
            data-filters=""
            label={words.country}
            shown={placeName ?? words.anyPlace}
            look={jurisdiction ? "chosen" : "pill"}
            value={jurisdiction ?? ""}
            onChange={(event) =>
              void navigate(localizedPath(to({ jurisdiction: event.currentTarget.value }), locale), {
                preventScrollReset: true,
              })
            }
            className="max-w-[240px]"
          >
            <option value="">{words.anyPlace}</option>
            <CountryOptions value={jurisdiction} words={words} locale={locale} />
          </Select>
          <MoreToggle open={open} onToggle={() => setOpen(!open)} chosen={moreChosen(params, facets, words, locale)} words={words} />
          <Passing show={!!tag}>
            <Chip label={`#${tagLabel(tag ?? "", locale)}`} to={localizedPath(to({ tag: null }), locale)} words={words} />
          </Passing>
          <CountriesFailed words={words} locale={locale} />
          <Passing show={narrowed} className="ml-auto">
            <Link to={localizedPath(withoutFilters(base, params), locale)} preventScrollReset onClick={toFilters} className={TEXT_BUTTON}>
              <Icon name="close" size={16} />
              {words.clearAll}
            </Link>
          </Passing>
        </div>
        <Collapse open={open}>
          <div className="pb-1 pt-2">
            <SourceDateFields base={base} facets={facets} words={words} locale={locale} />
          </div>
        </Collapse>
        <noscript>
          {!open && <SourceDateFields base={base} facets={facets} words={words} locale={locale} />}
          <button type="submit" className="mt-2.5 min-h-11 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast">
            {words.apply}
          </button>
        </noscript>
      </form>
    </div>
  );
}

/** One condition a list is under, and the way out of it. */
function Chip({ label, to, onPress, words }: { label: string; to: string; onPress?: () => void; words: FeedWords }) {
  return (
    <Link
      to={to}
      preventScrollReset
      onClick={(event) => {
        onPress?.();
        toFilters(event);
      }}
      aria-label={fill(words.clearFilter, { label })}
      className="press inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full bg-accent-soft pl-4 pr-3 text-[15px] font-semibold text-accent-ink ring-1 ring-inset ring-accent/25"
    >
      <span className="truncate">{label}</span>
      <Icon name="close" size={16} className="shrink-0 opacity-70" />
    </Link>
  );
}

/** The conditions the bar itself does not say. One that is taken away goes, and the others close up. */
function Chips({ chips, words }: { chips: Array<{ key: string; label: string; to: string }>; words: FeedWords }) {
  const area = useRef<HTMLDivElement>(null);
  const play = useRef<(() => void) | null>(null);
  const keys = chips.map(({ key }) => key).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: what was pressed plays once there are other chips.
  useLayoutEffect(() => {
    play.current?.();
    play.current = null;
  }, [keys]);
  return (
    <Collapse open={chips.length > 0} className="lg:hidden">
      <div ref={area} className="relative flex flex-wrap gap-2 py-2">
        {chips.map(({ key, label, to }) => (
          <span key={key} data-glide={key} className="inline-flex max-w-full">
            <Chip
              label={label}
              to={to}
              onPress={() => {
                play.current = track(area.current);
              }}
              words={words}
            />
          </span>
        ))}
      </div>
    </Collapse>
  );
}

/**
 * The phone bar of a news list: beside the mark, what the list is narrowed to, which opens the filter sheet
 * (TASK-1043); a search has its words there instead. Under it the switch inside 资讯 and the other conditions as chips.
 * A list on a page `under` another has the way back there in place of the mark, its search on the page itself, and the
 * page's head (`children`) in place of the switch.
 */
export function FeedBar({
  base,
  under,
  category: read,
  jurisdiction: readPlace,
  place,
  facets,
  words,
  locale,
  children,
}: {
  base: string;
  under?: Section;
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  /** The chosen place's name as the server read it. */
  place?: string | null;
  facets?: Facets | null;
  words: FeedWords;
  locale: Locale;
  children?: ReactNode;
}) {
  const { params, category, jurisdiction, placeName, narrowed } = useConditions({ category: read, jurisdiction: readPlace, place }, words, locale);
  const location = useLocation();
  const how = useNavigationType();
  /** Sent here from the picks' sheet for the conditions only this list has. */
  const sent = how === "PUSH" && location.state === MORE;
  const [sheet, setSheet] = useState(sent);
  const search = useOpenSearch();
  const legacyOpened = useRef(false);
  const query = under ? null : params.get("q");
  const shown = [placeName ?? words.anyPlace, ...(category ? [categoryOf(category, locale)] : [])].join(" · ");
  const to = (path: string) => localizedPath(path, locale);
  // The search address (`search=1`, what the search button links to without scripts) opens the layer on phones.
  useEffect(() => {
    if (!legacyOpened.current && params.get("search") === "1" && matchMedia("(max-width: 960px)").matches && search) {
      legacyOpened.current = true;
      search(query ?? "");
    }
  }, [params, search, query]);
  useEffect(() => {
    const media = matchMedia("(min-width: 961px)");
    const close = () => {
      if (media.matches) setSheet(false);
    };
    close();
    media.addEventListener("change", close);
    return () => media.removeEventListener("change", close);
  }, []);
  const tag = params.get("tag");
  const chips = [
    // The bar says these two itself, unless a search has its words there.
    query && category && { key: "category", label: categoryOf(category, locale) },
    query && placeName && { key: "jurisdiction", label: placeName },
    tag && { key: "tag", label: `#${tagLabel(tag, locale)}` },
    ...moreChosen(params, facets, words, locale),
  ]
    .filter((chip) => !!chip)
    .map(({ key, label }) => ({ key, label, to: to(hrefWith(base, params, key === "days" ? { on: null, from: null, to: null } : { [key]: null })) }));
  return (
    <>
      <ListBar
        locale={locale}
        words={wordsFor(locale)}
        leading={
          under ? <BackButton to={under} /> : query && <BackButton to={hrefWith("/all", params, { q: null, tab: null, search: null })} name={words.back} />
        }
        center={
          query ? (
            <button
              type="button"
              aria-label={fill(words.editSearch, { query })}
              className="press hit mx-auto flex h-9 min-w-0 items-center gap-2 rounded-full bg-bg-sunk px-3 text-left text-[15px]"
              onClick={(event) => search?.(query, event.currentTarget)}
            >
              <Icon name="search" size={16} className="shrink-0" />
              <span className="truncate">{query}</span>
            </button>
          ) : (
            <FilterCapsule shown={shown} chosen={narrowed} label={fill(words.filteredBy, { shown })} open={sheet} onOpen={() => setSheet(true)} />
          )
        }
        actions={
          under ? null : query ? (
            <button
              type="button"
              data-filters=""
              aria-label={narrowed ? words.filterActive : words.filter}
              aria-expanded={sheet}
              onClick={() => setSheet(true)}
              className={`relative press grid size-11 shrink-0 place-items-center rounded-full ${narrowed ? "text-accent" : "text-ink-2"}`}
            >
              <Icon name="filter" size={21} />
              <span data-on={narrowed} aria-hidden="true" className="mark absolute right-2 top-2 size-1.5 rounded-full bg-accent" />
            </button>
          ) : (
            <SearchButton to={hrefWith("/all", params, { search: "1" })} locale={locale} words={wordsFor(locale)} />
          )
        }
      />
      {/* The switch inside 资讯 (TASK-0946), in its own row under the bar: three readings do not fit beside the bar's buttons. */}
      {under ? (
        children
      ) : query ? null : (
        <div data-feed-scope="" className="pb-2.5 pt-0.5 lg:hidden">
          <PillTabs
            size="lg"
            layoutId="feed-scope"
            label={words.scope}
            active={base === "/" ? "featured" : "all"}
            locale={locale}
            words={words}
            items={[
              { key: "featured", label: words.picks, to: scopePath("/", params) },
              { key: "all", label: words.all, to: scopePath("/all", params) },
              { key: "hot", label: scopeLabel("/hot", locale), to: "/hot" },
            ]}
          />
        </div>
      )}
      <Chips chips={chips} words={words} />
      <Sheet open={sheet} onClose={() => setSheet(false)} title={words.filter}>
        <FilterSheet
          base={base}
          params={params}
          category={category}
          jurisdiction={jurisdiction}
          placeName={placeName}
          narrowed={narrowed}
          facets={facets}
          sent={sent}
          onChosen={() => setSheet(false)}
          words={words}
          locale={locale}
        />
      </Sheet>
    </>
  );
}

/** What the way from the picks' sheet to this list's own conditions carries, for the sheet to open there on arrival. */
const MORE = "more-conditions";

/** The phone's conditions: the place over the categories. A choice applies as it is made, which puts the sheet away. */
function FilterSheet({
  base,
  params,
  category,
  jurisdiction,
  placeName,
  narrowed,
  facets,
  sent,
  onChosen,
  words,
  locale,
}: {
  base: string;
  params: URLSearchParams;
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  placeName: string | null;
  narrowed: boolean;
  facets?: Facets | null;
  sent: boolean;
  onChosen: () => void;
  words: FeedWords;
  locale: Locale;
}) {
  const navigate = useNavigate();
  const [more, setMore] = useState(() => sent || hasMore(params));
  const own = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the sheet comes up.
  useLayoutEffect(() => {
    if (sent) own.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const to = (path: string) => localizedPath(path, locale);
  return (
    <>
      <SheetField name={words.country} note={<CountriesFailed words={words} locale={locale} />}>
        <Select
          name="jurisdiction"
          data-country-select=""
          label={words.country}
          shown={placeName ?? words.anyPlace}
          look={jurisdiction ? "chosen" : "pill"}
          value={jurisdiction ?? ""}
          onChange={(event) => {
            void navigate(to(hrefWith(base, params, { jurisdiction: event.currentTarget.value })));
            onChosen();
          }}
          className="w-full justify-between"
        >
          <option value="">{words.anyPlace}</option>
          <CountryOptions value={jurisdiction} words={words} locale={locale} />
        </Select>
      </SheetField>
      <SheetField name={words.category}>
        <ChoiceGrid
          choices={[null, ...CATEGORY_KEYS].map((key) => ({
            key: key ?? "all",
            label: key ? categoryOf(key, locale) : words.allCategories,
            to: to(hrefWith(base, params, { category: key })),
            on: category === key,
          }))}
          onChosen={onChosen}
        />
      </SheetField>
      {base !== "/" && (
        <div ref={own}>
          <MoreToggle open={more} onToggle={() => setMore(!more)} chosen={moreChosen(params, facets, words, locale)} words={words} />
          <Collapse open={more}>
            <div className="pb-3 pt-2">
              <SourceDateFields base={base} facets={facets} onChosen={onChosen} words={words} locale={locale} />
            </div>
          </Collapse>
        </div>
      )}
      <Collapse open={narrowed || base === "/"}>
        <div className="flex flex-wrap items-center justify-between gap-x-5">
          {narrowed && (
            <Link to={to(withoutFilters(base, params))} onClick={onChosen} className={TEXT_BUTTON}>
              <Icon name="close" size={16} />
              {words.clearAll}
            </Link>
          )}
          {base === "/" && (
            <Link to={to(scopePath("/all", params))} state={MORE} className={TEXT_BUTTON}>
              {words.moreFilters} <Icon name="chevronRight" size={16} />
            </Link>
          )}
        </div>
      </Collapse>
    </>
  );
}
