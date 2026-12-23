// What every part of a law page needs to know (TASK-1071): the page's language and words, and the day the answer
// counts from (`as_of`), so a countdown says the same on the server, in the browser and in the API.
import type { LawPlace } from "@amp/contracts/http/laws";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { dateFormatFor } from "../../app/lib/format.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { dayLabel, daysBetween } from "../lib/dates.ts";
import { hold } from "../lib/held.ts";
import { placeName } from "./model.ts";
import { type LawWords, lawWords } from "./words.ts";

export interface LawView {
  locale: Locale;
  english: boolean;
  words: LawWords;
  today: string;
  /** What a rule says and what changed are written in Chinese, also on the English interface. */
  contentLang: "zh-CN" | undefined;
  to: (path: string) => string;
  /** "11月16日", with the year once it is in question. */
  day: (date: string) => string;
  /** "2026年11月16日", for the record. */
  date: (date: string) => string;
  /** The same beside another day, with its year only where that is another one. */
  dateBeside: (date: string, other: string) => string;
  place: (place: LawPlace) => string;
}

const Context = createContext<LawView | null>(null);

export function LawViewProvider({ locale, today, children }: { locale: Locale; today: string; children: ReactNode }) {
  const view = useMemo<LawView>(() => {
    const english = locale === "en";
    // A day stays on one line: "November 16" as well.
    const whole = (day: string) => (english ? day.replace(" ", "\u00a0") : hold(day));
    const monthDay = (date: string) => dateFormatFor(english).monthDay(date);
    const inFull = (date: string) => whole(english ? `${monthDay(date)}, ${date.slice(0, 4)}` : `${date.slice(0, 4)}年${monthDay(date)}`);
    return {
      locale,
      english,
      words: lawWords(locale),
      today,
      contentLang: english ? "zh-CN" : undefined,
      to: (path) => localizedPath(path, locale),
      // A day gone by for half a year says which year: "1月1日" read in December is the coming one.
      day: (date) => (daysBetween(date, today) > 180 ? inFull(date) : whole(dayLabel(date, today, english))),
      date: inFull,
      dateBeside: (date, other) => (date.slice(0, 4) === other.slice(0, 4) ? whole(monthDay(date)) : inFull(date)),
      place: (place) => placeName(place, english),
    };
  }, [locale, today]);
  return <Context value={view}>{children}</Context>;
}

export function useLawView(): LawView {
  const view = useContext(Context);
  if (!view) throw new Error("the law pages' parts need LawViewProvider");
  return view;
}
