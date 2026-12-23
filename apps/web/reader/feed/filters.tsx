// The news lists' filters and search (TASK-0906), the old lists' markup and words (app/features/feed/Filters.tsx,
// jurisdictions.ts, app/components/shell/PhoneBar.tsx): the desktop head with the categories, the country and the
// advanced filters; the phone bar with the scope switch, the filter sheet and the chips of what is chosen; the search
// field. Addresses are Chinese site paths until a link puts them in the page's language. The phone's search button and
// the bar's search pill open the phone search layer (reader/search, TASK-0908).
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Form, Link, useLocation, useNavigate, useNavigation, useSearchParams } from "react-router";
import { CATEGORY_LABELS } from "@amp/industry/taxonomy";
import type { schemas as publicSchemas } from "@amp/contracts/http/public";
import { CATEGORY_KEYS, type CategoryFilterKey } from "@amp/contracts/taxonomy";
import type { z } from "zod";
import { apiFetch } from "../../app/lib/http.ts";
import { addRecentSearch } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath, scopeLabel, wordsFor } from "../i18n/locale.ts";
import { Sheet } from "../item/tools.tsx";
import { type ItemWords, type Place, placeNamer, tagLabel } from "../item/words.ts";
import { siteShapes } from "../lib/shapes.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ChoiceGrid, FilterCapsule, SheetField } from "../parts/filters.tsx";
import { Select } from "../parts/select.tsx";
import { useOpenSearch } from "../search/overlay.tsx";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { FILTER_KEYS, hrefWith, scopePath, withoutFilters } from "./address.ts";
import { categoryName } from "./card.tsx";
import { PillTabs } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

type Choice = z.infer<typeof publicSchemas.PolicyJurisdictionList>[number];
type Facets = { sources: Array<{ id: string; name: string; count: number }>; minerals: string[] };

export const categoryOf = (key: string, locale: Locale) => categoryName(key, (CATEGORY_LABELS as Record<string, string>)[key] ?? key, locale);

// ── The country list: read once per page view and shared by every control (after hydration only; not in the HTML).

let shared: Promise<Choice[]> | null = null;
function loadChoices(): Promise<Choice[]> {
  shared ??= Promise.all([apiFetch("/api/site/jurisdictions", { baseUrl: window.location.origin }), siteShapes()])
    .then(async ([response, shapes]) => {
      if (!response.ok) throw new Error("jurisdictions unavailable");
      return shapes.PolicyJurisdictionList.parse(await response.json());
    })
    .catch((error: unknown) => {
      shared = null; // a later mount may try again
      throw error;
    });
  return shared;
}

export function useJurisdictionChoices(): { choices: Choice[] | null; failed: boolean } {
  const [choices, setChoices] = useState<Choice[] | null>(null),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    // One quiet retry before the select and the chips give up (TASK-0568 Q2).
    const attempt = (retries: number) =>
      loadChoices().then(
        (list) => live && setChoices(list),
        () => {
          if (!live) return;
          if (retries > 0) timer = setTimeout(() => attempt(retries - 1), 2500);
          else setFailed(true);
        },
      );
    attempt(1);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return { choices, failed };
}

/** Names places in the page's language. */
export function useRegionName(locale: Locale): (place: Place) => string {
  return useMemo(() => placeNamer(locale), [locale]);
}

/** What the place a list is narrowed to is called: `given` is what the server read, for as long as the browser has no list. */
export function usePlaceName(code: string | null, given: string | null | undefined, words: FeedWords, locale: Locale): string | null {
  const { choices } = useJurisdictionChoices();
  const nameOf = useRegionName(locale);
  if (!code) return null;
  if (code === "unknown") return words.countryUnknown;
  if (code === "none") return words.countryNone;
  const place = choices?.find((choice) => choice.code === code);
  return place ? nameOf(place) : (given ?? words.chipRegion);
}

/**
 * The places a list can be narrowed to, with how many reports each has: those with the most first, a country's provinces
 * under its name. `value` stays among them whatever was read.
 */
export function CountryOptions({ value, words, locale }: { value: string | null; words: FeedWords; locale: Locale }) {
  const { choices } = useJurisdictionChoices();
  const nameOf = useRegionName(locale);
  const places = [...(choices ?? [])].sort((a, b) => b.news_count - a.news_count);
  const countries = places.filter((place) => place.kind === "country");
  const groups = [
    { key: "country", label: words.groupCountry, places: countries },
    ...countries.map((country) => ({
      key: country.code,
      label: `${nameOf(country)} · ${words.groupSubdivision}`,
      places: places.filter((place) => place.kind === "subdivision" && place.parent === country.code),
    })),
    { key: "organization", label: words.groupOrganization, places: places.filter((place) => place.kind === "organization") },
  ].filter((group) => group.places.length > 0);
  return (
    <>
      {value && !["unknown", "none"].includes(value) && !choices?.some((place) => place.code === value) && (
        <option value={value}>{words.currentCountry}</option>
      )}
      {groups.map(({ key, label, places: listed }) => (
        <optgroup key={key} label={label}>
          {listed.map((place) => (
            <option key={place.code} value={place.code}>
              {nameOf(place)}
              {fill(words.countValue, { value: place.news_count })}
            </option>
          ))}
        </optgroup>
      ))}
      <optgroup label={words.groupOther}>
        <option value="unknown">{words.countryUnknown}</option>
        <option value="none">{words.countryNone}</option>
      </optgroup>
    </>
  );
}

/** The desktop panel's country selector (event or impact geography; publication-source tags are not an input). */
function JurisdictionFilter({ base, value, words, locale }: { base: string; value: string | null; words: FeedWords; locale: Locale }) {
  const [params] = useSearchParams(),
    navigation = useNavigation();
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  const { failed } = useJurisdictionChoices();
  // A choice applies at once; the button stays for readers without scripts.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const keep = [...new Set(params.keys())]
    .filter((key) => !["jurisdiction", "page", "cursor", "deep", "anchorAt", "_routes"].includes(key))
    .map((key) => [key, params.get(key)!] as const);
  return (
    <Form method="get" action={localizedPath(base, locale)} className="flex flex-wrap items-center gap-2 text-[14px]">
      {keep.map(([key, v]) => (
        <input key={key} type="hidden" name={key} value={v} />
      ))}
      <select
        name="jurisdiction"
        data-country-select=""
        aria-label={words.country}
        value={draft}
        title={words.countryHint}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          if (mounted) event.currentTarget.form?.requestSubmit();
        }}
        className={`h-9 max-w-[220px] rounded-control border bg-surface px-3 text-[13.5px] ${draft ? "border-accent/60 text-accent" : "border-line text-ink"}`}
      >
        <option value="">{words.allCountries}</option>
        <CountryOptions value={draft || null} words={words} locale={locale} />
      </select>
      <button
        type="submit"
        disabled={navigation.state === "loading"}
        className={`rounded-md border border-line-strong px-3 py-2 text-ink disabled:opacity-50 ${mounted ? "hidden" : ""}`}
      >
        {words.apply}
      </button>
      {failed && <span className="text-ink-4">{words.countryFailed}</span>}
    </Form>
  );
}

/** The desktop feed head: the title with an optional search on one line, then one filter panel. Phones use FeedBar. */
export function FeedToolbar({
  title,
  base,
  category,
  jurisdiction,
  layoutId,
  search,
  advanced,
  words,
  locale,
}: {
  title: ReactNode;
  base: string;
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  layoutId: string;
  search?: ReactNode;
  /** The source, commodity and date controls, folded under the panel. */
  advanced?: ReactNode;
  words: FeedWords;
  locale: Locale;
}) {
  const [params] = useSearchParams();
  const items = [
    { key: "all", label: words.allCategories, resetScroll: true, to: hrefWith(base, params, { category: null }) },
    ...CATEGORY_KEYS.map((k) => ({ key: k, label: categoryOf(k, locale), resetScroll: true, to: hrefWith(base, params, { category: k }) })),
  ];
  const filtered = FILTER_KEYS.some((key) => key !== "channel" && params.get(key));
  return (
    <div className="hidden lg:block">
      <div className="flex min-h-10 items-center justify-between gap-4">
        <h1 className="text-[24px] font-semibold leading-[1.3] text-ink">{title}</h1>
        {search}
      </div>
      <div className="mb-5 mt-3 rounded-card border border-line bg-surface px-3 py-2.5">
        <PillTabs items={items} active={category ?? "all"} layoutId={layoutId} label={words.categoryTabs} locale={locale} words={words} />
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-soft pt-2.5">
          <JurisdictionFilter base={base} value={jurisdiction} words={words} locale={locale} />
          {filtered && (
            <Link
              to={localizedPath(withoutFilters(base, params), locale)}
              className="ml-auto inline-flex h-9 items-center gap-1 rounded-control px-2.5 text-[13.5px] text-ink-3 hover:bg-bg-sunk hover:text-ink"
            >
              <Icon name="close" size={13} />
              {words.clearAll}
            </Link>
          )}
        </div>
        {advanced}
      </div>
    </div>
  );
}

/**
 * The phone bar of the two news feeds: beside the mark, what the list is narrowed to, which opens the filter sheet
 * (TASK-1043); a search has its words there instead. Under it the switch inside 资讯 and the other conditions as chips.
 */
export function FeedBar({
  base,
  category,
  jurisdiction,
  place,
  facets,
  words,
  itemWords,
  locale,
}: {
  base: "/" | "/all";
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  /** The chosen place's name as the server read it. */
  place?: string | null;
  facets?: Facets | null;
  words: FeedWords;
  itemWords: ItemWords;
  locale: Locale;
}) {
  const [params] = useSearchParams();
  const location = useLocation();
  const [sheetKey, setSheetKey] = useState<string | null>(null);
  const placeName = usePlaceName(jurisdiction, place, words, locale);
  const sheet = sheetKey === location.key;
  const setSheet = (open: boolean) => setSheetKey(open ? location.key : null);
  const search = useOpenSearch();
  const legacyOpened = useRef(false);
  const query = params.get("q");
  const filtered = FILTER_KEYS.some((key) => key !== "channel" && params.get(key));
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
      if (media.matches) setSheetKey(null);
    };
    media.addEventListener("change", close);
    return () => media.removeEventListener("change", close);
  }, []);
  const chips = [
    // The bar says these two itself, unless a search has its words there.
    ...(query && category ? [{ key: "category", label: categoryOf(category, locale), patch: { category: null } }] : []),
    ...(query && placeName ? [{ key: "jurisdiction", label: placeName, patch: { jurisdiction: null } }] : []),
    ...["tag", "source", "mineral", "on", "from", "to"].flatMap((key) => {
      const value = params.get(key);
      if (!value) return [];
      const label =
        key === "source"
          ? words.chipSource
          : key === "tag"
            ? `#${tagLabel(value, locale)}`
            : key === "from"
              ? fill(words.chipFrom, { value })
              : key === "to"
                ? fill(words.chipTo, { value })
                : value;
      return [{ key, label, patch: { [key]: null } }];
    }),
  ];
  return (
    <>
      <ListBar
        locale={locale}
        words={wordsFor(locale)}
        leading={
          query && (
            <Link
              to={to(hrefWith("/all", params, { q: null, tab: null, search: null }))}
              onClick={(event) => {
                // Back to the list the search started from, when it is the page before this one in the tab.
                if (
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.altKey &&
                  !event.shiftKey &&
                  typeof history.state?.idx === "number" &&
                  history.state.idx > 0
                ) {
                  event.preventDefault();
                  history.back();
                }
              }}
              aria-label={words.backToFeed}
              className="flex min-h-11 items-center px-1 text-[16px] text-accent"
            >
              <Icon name="chevronLeft" size={23} />
              {words.back}
            </Link>
          )
        }
        center={
          query ? (
            <button
              type="button"
              aria-label={fill(words.editSearch, { query })}
              className="mx-auto flex h-9 min-w-0 items-center gap-2 rounded-full bg-bg-sunk px-3 text-left text-[15px]"
              onClick={(event) => search?.(query, event.currentTarget)}
            >
              <Icon name="search" size={16} className="shrink-0" />
              <span className="truncate">{query}</span>
            </button>
          ) : (
            <FilterCapsule shown={shown} chosen={filtered} label={fill(words.filteredBy, { shown })} open={sheet} onOpen={() => setSheet(true)} />
          )
        }
        actions={
          query ? (
            <button
              type="button"
              aria-label={filtered ? words.filterActive : words.filter}
              aria-expanded={sheet}
              onClick={() => setSheet(true)}
              className={`relative grid size-11 shrink-0 place-items-center rounded-full transition-colors active:bg-bg-sunk ${filtered ? "text-accent" : "text-ink-2"}`}
            >
              <Icon name="filter" size={21} />
              {filtered && <span aria-hidden="true" className="absolute right-2 top-2 size-1.5 rounded-full bg-accent" />}
            </button>
          ) : (
            <SearchButton to={hrefWith("/all", params, { search: "1" })} locale={locale} words={wordsFor(locale)} />
          )
        }
      />
      {/* The switch inside 资讯 (TASK-0946), in its own row under the bar: three readings do not fit beside the bar's buttons. */}
      {!query && (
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
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-2 py-2 lg:hidden">
          {chips.map((chip) => (
            <Link
              key={chip.key}
              aria-label={fill(words.clearFilter, { label: chip.label })}
              to={to(hrefWith(base, params, chip.patch))}
              className="inline-flex min-h-10 max-w-full items-center gap-1 rounded-full bg-accent-soft px-3 text-[14px] text-accent"
            >
              <span className="truncate">{chip.label}</span>
              <Icon name="close" size={14} />
            </Link>
          ))}
        </div>
      )}
      <Sheet open={sheet} onClose={() => setSheet(false)} title={words.filter} words={itemWords}>
        {sheet && (
          <FilterSheet
            base={base}
            category={category}
            jurisdiction={jurisdiction}
            placeName={placeName}
            facets={facets}
            onChosen={() => setSheet(false)}
            words={words}
            locale={locale}
          />
        )}
      </Sheet>
    </>
  );
}

/** The phone's conditions: the place over the categories. A choice applies as it is made, which puts the sheet away. */
function FilterSheet({
  base,
  category,
  jurisdiction,
  placeName,
  facets,
  onChosen,
  words,
  locale,
}: {
  base: "/" | "/all";
  category: CategoryFilterKey | null;
  jurisdiction: string | null;
  placeName: string | null;
  facets?: Facets | null;
  onChosen: () => void;
  words: FeedWords;
  locale: Locale;
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { failed } = useJurisdictionChoices();
  const to = (path: string) => localizedPath(path, locale);
  return (
    <>
      <SheetField name={words.country} note={failed ? words.countryFailed : words.countryHint}>
        <Select
          name="jurisdiction"
          data-country-select=""
          label={words.country}
          shown={placeName ?? words.anyPlace}
          look={jurisdiction ? "chosen" : "pill"}
          value={jurisdiction ?? ""}
          onChange={(event) => {
            navigate(to(hrefWith(base, params, { jurisdiction: event.currentTarget.value })));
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
      {base === "/all" && <SourceDateFilters base="/all" facets={facets} words={words} locale={locale} />}
      <div className="flex flex-wrap items-center justify-between gap-x-5">
        {FILTER_KEYS.some((key) => params.get(key)) && (
          <Link to={to(withoutFilters(base, params))} onClick={onChosen} className={TEXT_BUTTON}>
            <Icon name="close" size={16} />
            {words.clearAll}
          </Link>
        )}
        {base === "/" && (
          <Link to={to(scopePath("/all", params))} className={TEXT_BUTTON}>
            {words.moreFilters} <Icon name="chevronRight" size={16} />
          </Link>
        )}
      </div>
    </>
  );
}

function useSlashFocus(ref: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target as HTMLElement)?.isContentEditable)) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref]);
}

/**
 * The search field (GET /all?q=…). Desktop ("track"): the grey track at the end of the title row, with a "/" hint.
 * Phones ("bar"): full width with a separate 搜索 button.
 */
export function SearchField({
  defaultValue = "",
  keep = {},
  variant = "track",
  autoFocus = false,
  words,
  locale,
}: {
  defaultValue?: string;
  keep?: Record<string, string | null>;
  variant?: "track" | "bar";
  autoFocus?: boolean;
  words: FeedWords;
  locale: Locale;
}) {
  const [value, setValue] = useState(defaultValue);
  const navigation = useNavigation();
  const target = localizedPath("/all", locale);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(defaultValue), [defaultValue]);
  useSlashFocus(inputRef);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  const searching = navigation.state === "loading" && navigation.location?.pathname === target && !!new URLSearchParams(navigation.location.search).get("q");
  const hidden = Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null));
  const clear = (className: string, size: number) => (
    <button
      type="button"
      aria-label={words.clear}
      onClick={() => {
        setValue("");
        inputRef.current?.focus();
      }}
      className={className}
    >
      <Icon name="close" size={size} />
    </button>
  );

  if (variant === "bar") {
    return (
      <Form onSubmit={() => addRecentSearch(value)} method="get" action={target} role="search" className="flex gap-2">
        {hidden}
        <label className="relative flex-1">
          <span className="sr-only">{words.searchAll}</span>
          <Icon name="search" size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            ref={inputRef}
            name="q"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={words.searchPlaceholder}
            maxLength={200}
            autoComplete="off"
            enterKeyHint="search"
            className="h-11 w-full rounded-full border border-line-strong bg-surface pl-10 pr-9 text-[16px] lg:text-[16px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]"
          />
          {value && clear("absolute right-2.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-ink-4", 15)}
        </label>
        <button
          type="submit"
          className={`h-11 shrink-0 rounded-full bg-accent px-5 text-[15.5px] font-semibold text-accent-contrast transition-[background-color,transform] active:scale-[0.98] ${searching ? "opacity-60" : ""}`}
        >
          {words.search}
        </button>
      </Form>
    );
  }

  return (
    <Form onSubmit={() => addRecentSearch(value)} method="get" action={target} role="search" className="group relative w-full shrink-0 lg:w-60">
      {hidden}
      <label htmlFor="site-search" className="sr-only">
        {words.searchAll}
      </label>
      <Icon
        name="search"
        size={16}
        className={`pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 transition-colors ${searching ? "text-accent" : "text-ink-4 group-focus-within:text-ink-3"}`}
      />
      <input
        ref={inputRef}
        id="site-search"
        name="q"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={words.searchPlaceholder}
        maxLength={200}
        autoComplete="off"
        className="h-[42px] w-full rounded-full bg-bg-sunk pl-10 pr-10 text-[15px] text-ink outline-none ring-1 ring-inset ring-line-soft transition-[background-color,box-shadow] placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent dark:bg-bg-muted/60 dark:focus:bg-surface"
      />
      {value ? (
        clear(
          "absolute right-3 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink",
          13,
        )
      ) : (
        <kbd className="mono pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 rounded-mark border border-line-strong bg-surface px-1.5 text-[11.5px] leading-4 text-ink-4 lg:block">
          /
        </kbd>
      )}
    </Form>
  );
}

/** Shareable source, commodity and calendar-day conditions; submitting resets only pagination. */
export function SourceDateFilters({
  base,
  facets,
  flat = false,
  words,
  locale,
}: {
  base: string;
  facets?: Facets | null;
  /** Folded inside the desktop filter panel rather than as its own bordered box. */
  flat?: boolean;
  words: FeedWords;
  locale: Locale;
}) {
  const [params] = useSearchParams();
  const controls = ["source", "mineral", "on", "from", "to"];
  const field = "min-w-0 rounded-control border border-line-strong bg-surface px-2 py-2 text-[16px] text-ink sm:text-[14px]";
  const source = params.get("source");
  const mineral = params.get("mineral");
  return (
    <details
      className={flat ? "group mt-2.5 border-t border-line-soft pt-2" : "my-3 rounded-control border border-line px-3 py-2"}
      open={controls.some((name) => params.get(name)) || undefined}
    >
      <summary className={`cursor-pointer text-ink-3 hover:text-ink ${flat ? "w-fit rounded-control px-1 py-1 text-[13.5px]" : "text-[14px]"}`}>
        {words.advancedFilters}
      </summary>
      <Form
        key={params.toString()}
        method="get"
        action={localizedPath(base, locale)}
        className="mt-3 flex flex-wrap items-end gap-3"
        aria-label={words.comboLabel}
      >
        {[...params]
          .filter(([name]) => ![...controls, "page", "cursor", "_routes"].includes(name))
          .map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
        <label className="flex max-w-full flex-col gap-1 text-[13px] text-ink-3">
          {words.source}
          <select name="source" defaultValue={source ?? ""} className={field}>
            <option value="">{words.allSources}</option>
            {source && !facets?.sources.some((s) => s.id === source) && <option value={source}>{words.currentSourceNoMatch}</option>}
            {facets?.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {fill(words.countValue, { value: s.count })}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] text-ink-3">
          {words.commodity}
          <select name="mineral" defaultValue={mineral ?? ""} className={field}>
            <option value="">{words.allCommodities}</option>
            {mineral && !facets?.minerals.includes(mineral) && <option value={mineral}>{mineral}</option>}
            {facets?.minerals.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        {(
          [
            ["on", words.dateOn],
            ["from", words.dateFrom],
            ["to", words.dateTo],
          ] as const
        ).map(([name, label]) => (
          <label key={name} className="flex flex-col gap-1 text-[13px] text-ink-3">
            {label}
            <input type="date" name={name} defaultValue={params.get(name) ?? ""} className={field} />
          </label>
        ))}
        <button type="submit" className={`${field} text-accent`}>
          {words.applyFilters}
        </button>
        <Link
          to={localizedPath(hrefWith(base, params, { source: null, mineral: null, on: null, from: null, to: null }), locale)}
          className="py-2 text-[14px] text-ink-3"
        >
          {words.clearThese}
        </Link>
        <p className="w-full text-[13px] text-ink-4">{words.dateHelp}</p>
      </Form>
    </details>
  );
}
