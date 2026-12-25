// The site comes in two languages, and a browser says which of them its reader reads: whoever arrives on a page in the
// other one is offered theirs, once. Staying is an answer too. What the reader last read in is kept in this browser.
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { type Locale, localeOf, otherLanguagePath, wordsFor } from "../i18n/locale.ts";
import { useSay } from "../parts/toast.tsx";

const KEY = "amp-language";
const OFFER = { zh: "这一页也有中文版", en: "This page is also in English" } as const;

export function LanguageOffer(): null {
  const locale = localeOf(useLocation().pathname);
  const navigate = useNavigate();
  const say = useSay();
  const met = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked where the reader came in, not on every page after it.
  useEffect(() => {
    try {
      const reads = localStorage.getItem(KEY) ?? (navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en");
      localStorage.setItem(KEY, locale);
      if (met.current || reads === locale) return;
      const mine: Locale = locale === "zh" ? "en" : "zh";
      say(OFFER[mine], {
        action: {
          label: wordsFor(locale).switchTo,
          // The page they are on by then.
          act: () => {
            const { pathname, search } = window.location;
            if (localeOf(pathname) === locale) void navigate(otherLanguagePath(pathname, search, locale), { replace: true, preventScrollReset: true });
          },
        },
      });
    } catch {
      // Without storage it would ask on every visit; it does not ask.
    } finally {
      met.current = true;
    }
  }, [locale]);
  return null;
}
