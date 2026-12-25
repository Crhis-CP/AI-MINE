// What every part of the home page needs to know (TASK-1043): the page's language and its words, and the Beijing day the
// server made it, which days are named against and counted from.
import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { ListItem } from "../feed/card.tsx";
import { type FeedWords, feedWords } from "../feed/words.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { type CardWords, cardWords } from "../item/card-words.ts";
import { dayLabel, daysBetween } from "../lib/dates.ts";
import { type HomeWords, homeWords } from "./words.ts";

export interface HomeView {
  locale: Locale;
  english: boolean;
  words: HomeWords;
  /** The words of the parts the page shares with the other lists and with an article. */
  feed: FeedWords;
  item: CardWords;
  today: string;
  /** What the events and most reports are written in, where it is not the page's language. */
  contentLang: "zh-CN" | undefined;
  to: (path: string) => string;
  /** "12月21日". */
  day: (date: string) => string;
  /** "今天", "昨天", or the day. */
  dayName: (date: string) => string;
}

const Context = createContext<HomeView | null>(null);

export function HomeViewProvider({ locale, today, children }: { locale: Locale; today: string; children: ReactNode }) {
  const view = useMemo<HomeView>(() => {
    const english = locale === "en",
      words = homeWords(locale);
    const day = (date: string) => dayLabel(date, today, english);
    return {
      locale,
      english,
      words,
      feed: feedWords(locale),
      item: cardWords(locale),
      today,
      contentLang: english ? "zh-CN" : undefined,
      to: (path) => localizedPath(path, locale),
      day,
      dayName: (date) => {
        const ago = daysBetween(date, today);
        return ago === 0 ? words.today : ago === 1 ? words.yesterday : day(date);
      },
    };
  }, [locale, today]);
  return <Context value={view}>{children}</Context>;
}

export function useHomeView(): HomeView {
  const view = useContext(Context);
  if (!view) throw new Error("the home page's parts need HomeViewProvider");
  return view;
}

/** A report's title and guide in the page's language where it has them, or else as they were written, and which it is. */
export function copyOf(
  item: Pick<ListItem, "title" | "guide" | "english">,
  english: boolean,
): { title: string; guide: string | null; lang: "zh-CN" | undefined } {
  if (english && item.english) return { title: item.english.title, guide: item.english.summary, lang: undefined };
  return { title: item.title, guide: item.guide, lang: english ? "zh-CN" : undefined };
}
