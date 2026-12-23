// What every part of the event page needs to know (TASK-1043): the page's language and words, and the Beijing day the
// server made it, which days are counted from and named against.
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { dayLabel } from "../lib/dates.ts";
import type { Moment } from "./model.ts";
import { type StoryWords, storyWords } from "./words.ts";

export interface StoryView {
  locale: Locale;
  english: boolean;
  words: StoryWords;
  today: string;
  /** Titles and summaries are written in Chinese, also on the English interface. */
  contentLang: "zh-CN" | undefined;
  to: (path: string) => string;
  day: (date: string) => string;
  /** "12月21日 14:20", or the day alone when no clock is known. */
  moment: (at: Moment) => string;
}

const Context = createContext<StoryView | null>(null);

export function StoryViewProvider({ locale, today, children }: { locale: Locale; today: string; children: ReactNode }) {
  const view = useMemo<StoryView>(() => {
    const english = locale === "en";
    const day = (date: string) => dayLabel(date, today, english);
    return {
      locale,
      english,
      words: storyWords(locale),
      today,
      contentLang: english ? "zh-CN" : undefined,
      to: (path) => localizedPath(path, locale),
      day,
      moment: (at) => (at.clock ? `${day(at.day)} ${at.clock}` : day(at.day)),
    };
  }, [locale, today]);
  return <Context value={view}>{children}</Context>;
}

export function useStoryView(): StoryView {
  const view = useContext(Context);
  if (!view) throw new Error("the event page's parts need StoryViewProvider");
  return view;
}
