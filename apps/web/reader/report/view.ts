// What every part of a report needs to know: the page's language and its words.
import type { MouseEvent } from "react";
import { useLocation } from "react-router";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { jumpTo } from "../lib/scroll.ts";
import { reportWords } from "./words.ts";

export function useReport() {
  const locale = localeOf(useLocation().pathname);
  const english = locale === "en";
  return {
    locale,
    english,
    words: reportWords(locale),
    /** Titles and summaries are written in Chinese, also on the English interface. */
    contentLang: english ? "zh-CN" : undefined,
    to: (path: string) => localizedPath(path, locale),
  };
}

/** Leads to a part of the page. */
export const leadBy = (id: string) => (event: MouseEvent) => {
  event.preventDefault();
  jumpTo(id);
};
