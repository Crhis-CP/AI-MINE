// The switch inside 资讯 (TASK-0946): the picks, every update and the hot ranking are three readings of the news, so
// the header and the tab bar name the section once and this switch moves between them. The layout shows it above the
// page on desktops; on phones the two lists carry it in their own top bar (feed/filters.tsx).
import { useLocation } from "react-router";
import { feedWords } from "../feed/words.ts";
import { PillTabs } from "../feed/ui.tsx";
import { localeOf, scopeLabel, wordsFor } from "../i18n/locale.ts";
import { NEWS_SCOPES, newsScopeOf } from "./nav.ts";

export function NewsScope({ className = "" }: { className?: string }) {
  const { pathname } = useLocation();
  const scope = newsScopeOf(pathname);
  if (!scope) return null;
  const locale = localeOf(pathname);
  return (
    <div data-news-scope="" className={className}>
      <PillTabs
        layoutId="news-scope"
        label={wordsFor(locale).newsScope}
        active={scope}
        locale={locale}
        words={feedWords(locale)}
        items={NEWS_SCOPES.map((to) => ({ key: to, label: scopeLabel(to, locale), to, resetScroll: true }))}
      />
    </div>
  );
}
