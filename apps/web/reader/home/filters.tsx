// The home page's controls on a wide screen (TASK-1043): which reading of the news this is, and what it is narrowed to.
// A choice applies as it is made; without scripts the button beside them sends it. Phones have both in the bar
// (feed/filters.tsx).
import type { ChangeEvent, ReactNode } from "react";
import { useNavigate } from "react-router";
import { CATEGORY_KEYS } from "@amp/contracts/taxonomy";
import { hrefWith, withoutFilters } from "../feed/address.ts";
import { CountryOptions, categoryOf, usePlaceName } from "../feed/filters.tsx";
import { fill } from "../i18n/locale.ts";
import { tagLabel } from "../item/card-words.ts";
import { useAsked } from "../lib/asked.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { toFilters } from "../parts/filters.tsx";
import { Link } from "../parts/link.tsx";
import { Swap, usePresence } from "../parts/motion.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { NewsScope } from "../shell/NewsScope.tsx";
import { useHomeView } from "./view.tsx";

/** `base`: where a choice leads; `place`: the chosen place's name as the server read it. */
export function HomeFilters({ base, place }: { base: "/" | "/all"; place: { code: string; name: string } | null }) {
  const { words, feed, locale, to } = useHomeView();
  const { params } = useAsked();
  const navigate = useNavigate();
  const category = params.get("category"),
    tag = params.get("tag"),
    jurisdiction = params.get("jurisdiction");
  const placeName = usePlaceName(jurisdiction, place?.code === jurisdiction ? place?.name : null, feed, locale);
  const clear = usePresence<HTMLSpanElement>(!!(category || tag || jurisdiction));
  const choose = (key: string) => (event: ChangeEvent<HTMLSelectElement>) => navigate(to(hrefWith(base, params, { [key]: event.currentTarget.value })));
  const option = (key: string, value: string | null, label: string, shown: string, children: ReactNode) => (
    <Select
      name={key}
      data-country-select={key === "jurisdiction" ? "" : undefined}
      data-filters={key === "jurisdiction" ? "" : undefined}
      label={label}
      shown={<Swap id={shown}>{shown}</Swap>}
      look={value ? "chosen" : "pill"}
      value={value ?? ""}
      onChange={choose(key)}
      className="max-w-[240px]"
    >
      {children}
    </Select>
  );
  return (
    <form method="get" action={to(base)} className="hidden flex-wrap items-center gap-2.5 lg:flex">
      <NewsScope className="mr-auto" />
      {/* What comes and goes stands to the left of the rest, which so stays where it is. */}
      {tag && (
        <>
          <input type="hidden" name="tag" value={tag} />
          <Link
            to={to(hrefWith("/", params, { tag: null }))}
            onClick={toFilters}
            aria-label={fill(feed.clearFilter, { label: `#${tagLabel(tag, locale)}` })}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-accent-soft pl-4 pr-3 text-[15px] font-semibold text-accent-ink ring-1 ring-inset ring-accent/25"
          >
            #{tagLabel(tag, locale)}
            <Icon name="close" size={16} className="opacity-70" />
          </Link>
        </>
      )}
      {clear.mounted && (
        <span ref={clear.ref} data-on={clear.on} className="mr-2 transition-opacity data-[on=false]:opacity-0">
          <Link to={to(withoutFilters("/", params))} onClick={toFilters} className={TEXT_BUTTON}>
            <Icon name="close" size={16} />
            {feed.clearAll}
          </Link>
        </span>
      )}
      {option(
        "jurisdiction",
        jurisdiction,
        feed.country,
        placeName ?? feed.anyPlace,
        <>
          <option value="">{feed.anyPlace}</option>
          <CountryOptions value={jurisdiction} words={feed} locale={locale} />
        </>,
      )}
      {option(
        "category",
        category,
        words.category,
        category ? categoryOf(category, locale) : feed.allCategories,
        <>
          <option value="">{feed.allCategories}</option>
          {CATEGORY_KEYS.map((key) => (
            <option key={key} value={key}>
              {categoryOf(key, locale)}
            </option>
          ))}
        </>,
      )}
      <button type="submit" className="hidden min-h-11 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast noscript:block">
        {feed.apply}
      </button>
    </form>
  );
}
