// The newest items of each home-page country as the film recorded them, one country at a time. Both lists are drawn in
// the same cell and only the chosen one is seen, so choosing never moves the page. A recording: the headlines are shown,
// not linked; one taken down by hand since says so instead. Without scripts one list follows the other.
import { useState } from "react";
import { dateFormatFor } from "../../../shared/format.ts";
import type { Locale } from "../../i18n/locale.ts";
import { countryName } from "../../lib/countries.ts";
import { Choice } from "../../parts/choice.tsx";
import type { FilmWords } from "../player/words.ts";
import type { FilmCountry } from "./types.ts";

export function CountryLatest({ countries, locale, words }: { countries: FilmCountry[]; locale: Locale; words: FilmWords }) {
  const english = locale === "en";
  const { monthDayTime } = dateFormatFor(english);
  const [chosen, choose] = useState(countries[0]!.code);
  return (
    <>
      <Choice
        label={words.chooseCountry}
        value={chosen}
        options={countries.map(({ code }) => [code, countryName(code, locale)] as const)}
        onChange={choose}
        className="noscript:hidden"
      />
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)]">
        {countries.map(({ code, items }) => (
          <ol
            key={code}
            aria-hidden={code !== chosen}
            className={`col-start-1 row-start-1 divide-y divide-line-soft transition-opacity noscript:visible noscript:row-auto noscript:opacity-100 ${code === chosen ? "" : "invisible opacity-0"}`}
          >
            <li className="hidden py-2.5 text-[15px] font-semibold leading-[22px] noscript:block">{countryName(code, locale)}</li>
            {items.map((item) => (
              <li key={`${item.at}-${item.title}`} className="gap-3 py-2.5 sm:flex sm:items-baseline">
                {item.removed ? (
                  <span className="text-[15px] leading-[22px] text-ink-3">{words.withdrawn}</span>
                ) : (
                  <>
                    <span className="block min-w-0 flex-1 truncate text-[15px] leading-[22px]">{(english && item.titleEn) || item.title}</span>
                    <span className="mt-0.5 block shrink-0 text-[13px] leading-[18px] text-ink-3">
                      {item.source} · <span className="whitespace-nowrap">{monthDayTime(item.at)}</span>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ol>
        ))}
      </div>
    </>
  );
}
