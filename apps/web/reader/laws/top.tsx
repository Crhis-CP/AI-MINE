// What each of the laws' lists begins with (TASK-1071): which of the three it is, and what it is narrowed to. A choice
// applies as it is made. On a phone the conditions stand in the bar and are changed in the sheet that opens from there;
// without scripts the lists of choices show themselves, with a button that sends them.
import type { LawPlaceCount, LawStatus, LawThemeCount } from "@amp/contracts/http/laws";
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useNavigation } from "react-router";
import type { z } from "zod";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { basePath, wordsFor } from "../i18n/locale.ts";
import { Sheet } from "../item/tools.tsx";
import { itemWords } from "../item/words.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { ChoiceGrid, FilterCapsule, SheetField } from "../parts/filters.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { filtersOf, LAW_LISTS, type LawFilters, type LawList, lawsPath } from "./address.ts";
import { useLawView } from "./view.tsx";

const LISTS = Object.keys(LAW_LISTS) as LawList[];
/** What the reader last pressed for: `active` of the lists, narrowed to `filters`. `pending` until it is there. */
export function useAsked(list: LawList): { active: LawList; filters: LawFilters; pending: boolean } {
  const { search } = useLocation();
  const { state, location } = useNavigation();
  const going = state === "loading" ? LISTS.find((key) => LAW_LISTS[key] === basePath(location.pathname)) : undefined;
  const asked = going === list ? location!.search : search;
  return useMemo(() => ({ active: going ?? list, filters: filtersOf(list, new URLSearchParams(asked)), pending: going !== undefined }), [list, going, asked]);
}

/** What a list can be narrowed to, with how many there are of each. */
export interface Choices {
  places: ReadonlyArray<z.infer<typeof LawPlaceCount>>;
  themes?: ReadonlyArray<z.infer<typeof LawThemeCount>>;
  statuses?: ReadonlyArray<{ status: LawStatus; count: number }>;
}

interface Field {
  key: "jurisdiction" | "theme" | "status";
  label: string;
  any: string;
  value: string | undefined;
  options: Array<{ value: string; name: string; count: number; inside: boolean }>;
}

export function LawsTop({ list, places, themes, statuses }: { list: LawList } & Choices) {
  const { words, english, locale, to } = useLawView();
  const { active, filters } = useAsked(list);
  const navigate = useNavigate();
  const { key: visit } = useLocation();
  // Open on this visit of the page only: a choice, or the way back, closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === visit,
    close = () => setOpenOn(null);

  const fields: Field[] = [
    {
      key: "jurisdiction",
      label: words.placeLabel,
      any: words.anyPlace,
      value: filters.jurisdiction,
      options: places.map(({ place, count }) => ({ value: place.code, name: english ? place.label_en : place.label, count, inside: place.parent !== null })),
    },
  ];
  if (themes)
    fields.push({
      key: "theme",
      label: words.themeLabel,
      any: words.anyTheme,
      value: filters.theme,
      options: themes.map(({ theme, count }) => ({ value: theme, name: words.theme[theme], count, inside: false })),
    });
  if (statuses)
    fields.push({
      key: "status",
      label: words.statusLabel,
      any: words.anyStatus,
      value: filters.status,
      options: statuses.map(({ status, count }) => ({ value: status, name: words.status[status], count, inside: false })),
    });
  const nameOf = ({ value, options, any }: Field) => (value ? (options.find((option) => option.value === value)?.name ?? value) : any);
  const chosen = fields.filter(({ value }) => value);
  const shown = chosen.length ? chosen.map(nameOf).join(" · ") : words.anyPlace;
  // What was searched for is not a filter: it stays in its field.
  const cleared = to(lawsPath(list, { q: filters.q }));
  return (
    <>
      <ListBar
        center={<FilterCapsule shown={shown} chosen={chosen.length > 0} label={words.filteredBy(shown)} open={open} onOpen={() => setOpenOn(visit)} />}
        actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
        locale={locale}
        words={wordsFor(locale)}
      />
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-3 pt-1 lg:pt-0">
        <div className="mr-auto w-full max-w-full lg:w-auto">
          <PillTabs
            items={LISTS.map((key) => ({ key, label: words.lists[key], to: lawsPath(key, filters) }))}
            active={active}
            layoutId="law-lists"
            size="lg"
            stretch
            label={words.listsLabel}
            locale={locale}
            words={feedWords(locale)}
          />
        </div>
        <form method="get" action={to(LAW_LISTS[list])} className="hidden flex-wrap items-center gap-2.5 lg:flex noscript:flex">
          {chosen.length > 0 && (
            <Link to={cleared} className={`${TEXT_BUTTON} mr-2`}>
              <Icon name="close" size={16} />
              {words.clearFilters}
            </Link>
          )}
          {filters.q && <input type="hidden" name="q" value={filters.q} />}
          {fields.map((field) => (
            <Select
              key={field.key}
              name={field.key}
              label={field.label}
              shown={nameOf(field)}
              look={field.value ? "chosen" : "pill"}
              value={field.value ?? ""}
              onChange={(event) => navigate(to(lawsPath(list, filters, { [field.key]: event.currentTarget.value || null })))}
              className="max-w-[240px]"
            >
              <option value="">{field.any}</option>
              {field.options.map(({ value, name, count, inside }) => (
                <option key={value} value={value}>
                  {inside ? "\u2003" : ""}
                  {words.counted(name, count)}
                </option>
              ))}
            </Select>
          ))}
          <button type="submit" className="hidden min-h-11 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast noscript:block">
            {words.apply}
          </button>
        </form>
      </div>
      {words.contentNote && <p className="pt-3 text-[15px] leading-[22px] text-ink-3">{words.contentNote}</p>}
      <Sheet open={open} onClose={close} title={words.filter} words={itemWords(locale)}>
        {fields.map(({ key, label, any, value, options }) => (
          <SheetField key={key} name={label}>
            <ChoiceGrid
              choices={[
                { key: "", label: any, to: to(lawsPath(list, filters, { [key]: null })), on: !value },
                ...options.map((option) => ({
                  key: option.value,
                  label: words.counted(option.name, option.count),
                  to: to(lawsPath(list, filters, { [key]: option.value })),
                  on: option.value === value,
                })),
              ]}
              onChosen={close}
            />
          </SheetField>
        ))}
        {chosen.length > 0 && (
          <Link to={cleared} onClick={close} className={TEXT_BUTTON}>
            <Icon name="close" size={16} />
            {words.clearFilters}
          </Link>
        )}
      </Sheet>
    </>
  );
}
