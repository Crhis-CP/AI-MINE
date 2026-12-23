// The switch inside 资讯 (TASK-0946): the picks, every update and the hot ranking are three readings of the news, so
// the header and the tab bar name the section once and this switch moves between them, under the same conditions as far
// as the other reading has them (TASK-1043). The layout shows it above the page on desktops, the home page beside its
// own controls; on phones the two lists carry it under their own top bar (feed/filters.tsx).
import { useLocation } from "react-router";
import { scopePath } from "../feed/address.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { localeOf, scopeLabel, wordsFor } from "../i18n/locale.ts";
import { NEWS_SCOPES, newsScopeOf } from "./nav.ts";

export function NewsScope({ className = "" }: { className?: string }) {
  const { pathname, search } = useLocation();
  const scope = newsScopeOf(pathname);
  if (!scope) return null;
  const locale = localeOf(pathname);
  // The ranking's own address says nothing about the two lists.
  const params = new URLSearchParams(scope === "/hot" ? "" : search);
  return (
    <div data-news-scope="" className={className}>
      <PillTabs
        size="lg"
        layoutId="news-scope"
        label={wordsFor(locale).newsScope}
        active={scope}
        locale={locale}
        words={feedWords(locale)}
        items={NEWS_SCOPES.map((to) => ({ key: to, label: scopeLabel(to, locale), to: scopePath(to, params), resetScroll: true }))}
      />
    </div>
  );
}
