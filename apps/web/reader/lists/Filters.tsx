import { useLocalize, useT, useTr } from "../i18n/index.ts";
import { useJurisdictionChoices, useRegionName } from "./jurisdictions.ts";
import { addRecentSearch } from "../lib/local-state.ts";
// Feed filters: the channel and category row, and search.
import { useEffect, useRef, useState } from "react";
import { useNavigation, useSearchParams } from "react-router";
import { Form, Link } from "../i18n/navigation.tsx";
import { IconClose, IconSearch } from "./icons.tsx";

/** The selector describes event/impact geography; publication-source tags are not an input. */
export function JurisdictionFilter({
  base,
  value,
  confirm = false,
  compact = false,
}: {
  base: string;
  value: string | null;
  confirm?: boolean;
  /** Inside the desktop filter panel: no visible label or hint line (both stay as the name and the title). */
  compact?: boolean;
}) {
  const tf = useT().feed;
  const [params] = useSearchParams(),
    navigation = useNavigation();
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  const { choices, failed } = useJurisdictionChoices();
  const tr = useTr();
  const nameOf = useRegionName();
  // On a page a choice applies at once; the button stays for readers without scripts, and in the phone
  // sheet (`confirm`), where filters are composed and then applied together.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const live = mounted && !confirm;
  const keep = [...new Set(params.keys())]
    .filter((key) => !["jurisdiction", "page", "cursor", "deep", "anchorAt", "_routes"].includes(key))
    .map((key) => [key, params.get(key)!] as const);
  return (
    <Form method="get" action={base} className={`flex flex-wrap items-center gap-2 text-[14px] ${compact ? "" : "my-3"}`}>
      {keep.map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <label className="flex items-center gap-2">
        <span className={compact ? "sr-only" : undefined}>{tf.country}</span>
        <select
          name="jurisdiction"
          data-country-select=""
          value={draft}
          title={compact ? tf.countryHint : undefined}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            if (live) event.currentTarget.form?.requestSubmit();
          }}
          className={`max-w-[220px] rounded-control border bg-surface px-3 text-ink ${compact ? "h-9 border-line text-[13.5px]" : "border-line-strong py-2"} ${draft ? "border-accent/60 text-accent" : ""}`}
        >
          <option value="">{tf.allCountries}</option>
          {draft && !["unknown", "none"].includes(draft) && !choices?.some((j) => j.code === draft) && <option value={draft}>{tf.currentCountry}</option>}
          {[
            { label: tf.groupCountry, kind: "country" },
            { label: tf.groupSubdivision, kind: "subdivision" },
            { label: tf.groupOrganization, kind: "organization" },
          ].map(({ label, kind }) => (
            <optgroup key={kind} label={label}>
              {(choices ?? [])
                .filter((j) => j.kind === kind)
                .map((j) => (
                  <option key={j.code} value={j.code}>
                    {nameOf(j)}
                    {tr("（{value}）", { value: j.news_count })}
                  </option>
                ))}
            </optgroup>
          ))}
          <optgroup label={tf.groupOther}>
            <option value="unknown">{tf.countryUnknown}</option>
            <option value="none">{tf.countryNone}</option>
          </optgroup>
        </select>
      </label>
      <button
        type="submit"
        disabled={navigation.state === "loading"}
        className={`rounded-md border border-line-strong px-3 py-2 text-ink disabled:opacity-50 ${live ? "hidden" : ""}`}
      >
        {tf.apply}
      </button>
      {(!compact || failed) && <span className="text-ink-4">{failed ? tf.countryFailed : choices ? tf.countryHint : tf.countryLoading}</span>}
    </Form>
  );
}

/** Same page with some query parameters changed (paging state dropped). */
export function hrefWith(base: string, params: URLSearchParams, patch: Record<string, string | null>) {
  const sp = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") sp.delete(k);
    else sp.set(k, v);
  }
  sp.delete("page");
  sp.delete("cursor");
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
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

/** A list's own search (GET ?q=…): full width with a separate 搜索 button; "/" moves the cursor into it. */
export function SearchField({
  action = "/all",
  defaultValue = "",
  keep = {},
  autoFocus = false,
}: {
  action?: string;
  defaultValue?: string;
  keep?: Record<string, string | null>;
  autoFocus?: boolean;
}) {
  const tf = useT().feed;
  const [value, setValue] = useState(defaultValue);
  const navigation = useNavigation();
  const target = useLocalize()(action);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setValue(defaultValue), [defaultValue]);
  useSlashFocus(inputRef);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  const searching = navigation.state === "loading" && navigation.location?.pathname === target && !!new URLSearchParams(navigation.location.search).get("q");
  const hidden = Object.entries(keep).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null));

  return (
    <Form
      onSubmit={() => {
        if (action === "/all") addRecentSearch(value);
      }}
      method="get"
      action={action}
      role="search"
      className="flex gap-2"
    >
      {hidden}
      <label className="relative flex-1">
        <span className="sr-only">{tf.searchAll}</span>
        <IconSearch size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-4" />
        <input
          ref={inputRef}
          name="q"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={tf.searchPlaceholder}
          maxLength={200}
          autoComplete="off"
          enterKeyHint="search"
          className="h-11 w-full rounded-full border border-line-strong bg-surface pl-10 pr-9 text-[16px] lg:text-[16px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)]"
        />
        {value && (
          <button
            type="button"
            aria-label={tf.clear}
            onClick={() => {
              setValue("");
              inputRef.current?.focus();
            }}
            className="absolute right-2.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-ink-4"
          >
            <IconClose size={15} />
          </button>
        )}
      </label>
      <button
        type="submit"
        className={`h-11 shrink-0 rounded-full bg-accent px-5 text-[15.5px] font-semibold text-accent-contrast transition-[background-color,transform] active:scale-[0.98] ${searching ? "opacity-60" : ""}`}
      >
        {tf.search}
      </button>
    </Form>
  );
}

/** Shareable source, mineral and calendar-day conditions; submitting resets only pagination. */
export function SourceDateFilters({
  base,
  facets,
  flat = false,
}: {
  base: string;
  facets?: { sources: Array<{ id: string; name: string; count: number }>; minerals: string[] };
  /** Folded inside the desktop filter panel rather than as its own bordered box. */
  flat?: boolean;
}) {
  const tf = useT().feed;
  const tr = useTr();
  const [params] = useSearchParams();
  const controls = ["source", "mineral", "on", "from", "to"];
  const field = "min-w-0 rounded-control border border-line-strong bg-surface px-2 py-2 text-[16px] text-ink sm:text-[14px]";
  return (
    <details
      className={flat ? "group mt-2.5 border-t border-line-soft pt-2" : "my-3 rounded-control border border-line px-3 py-2"}
      open={controls.some((name) => params.get(name)) || undefined}
    >
      <summary className={`cursor-pointer text-ink-3 hover:text-ink ${flat ? "w-fit rounded-control px-1 py-1 text-[13.5px]" : "text-[14px]"}`}>
        {tf.advancedFilters}
      </summary>
      <Form key={params.toString()} method="get" action={base} className="mt-3 flex flex-wrap items-end gap-3" aria-label={tf.comboLabel}>
        {[...params]
          .filter(([name]) => ![...controls, "page", "cursor", "_routes"].includes(name))
          .map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
        <label className="flex max-w-full flex-col gap-1 text-[13px] text-ink-3">
          {tf.source}
          <select name="source" defaultValue={params.get("source") ?? ""} className={field}>
            <option value="">{tf.allSources}</option>
            {params.get("source") && !facets?.sources.some((source) => source.id === params.get("source")) && (
              <option value={params.get("source")!}>{tf.currentSourceNoMatch}</option>
            )}
            {facets?.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
                {tr("（{value}）", { value: source.count })}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[13px] text-ink-3">
          {tf.commodity}
          <select name="mineral" defaultValue={params.get("mineral") ?? ""} className={field}>
            <option value="">{tf.allCommodities}</option>
            {params.get("mineral") && !facets?.minerals.includes(params.get("mineral")!) && (
              <option value={params.get("mineral")!}>{params.get("mineral")}</option>
            )}
            {facets?.minerals.map((mineral) => (
              <option key={mineral} value={mineral}>
                {mineral}
              </option>
            ))}
          </select>
        </label>
        {[
          ["on", tf.dateOn],
          ["from", tf.dateFrom],
          ["to", tf.dateTo],
        ].map(([name, label]) => (
          <label key={name} className="flex flex-col gap-1 text-[13px] text-ink-3">
            {label}
            <input type="date" name={name} defaultValue={params.get(name!) ?? ""} className={field} />
          </label>
        ))}
        <button type="submit" className={`${field} text-accent`}>
          {tf.applyFilters}
        </button>
        <Link to={hrefWith(base, params, { source: null, mineral: null, on: null, from: null, to: null })} className="py-2 text-[14px] text-ink-3">
          {tf.clearThese}
        </Link>
        <p className="w-full text-[13px] text-ink-4">{tf.dateHelp}</p>
      </Form>
    </details>
  );
}
