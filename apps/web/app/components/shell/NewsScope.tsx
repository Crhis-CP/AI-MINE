// The switch inside 资讯 (TASK-0946): the picks, every update and the hot ranking are three readings of the news, so
// the header and the tab bar name the section once and this switch moves between them. The layout shows it above the
// page on desktops; on phones the two lists carry it in their own top bar and the hot ranking shows it under its own.
import { useLocation } from "react-router";
import { basePath, useT } from "../../i18n";
import { PillTabs } from "../ui/Tabs";
import { NEWS_SCOPES } from "./nav";

/** The reading an address belongs to, or null outside 资讯. */
export function newsScopeOf(path: string): (typeof NEWS_SCOPES)[number] | null {
  const pathname = basePath(path);
  return NEWS_SCOPES.find((scope) => pathname === scope || (scope !== "/" && pathname.startsWith(`${scope}/`))) ?? null;
}

export function NewsScope({ className = "" }: { className?: string }) {
  const t = useT();
  const scope = newsScopeOf(useLocation().pathname);
  if (!scope) return null;
  return (
    <div data-news-scope="" className={className}>
      <PillTabs
        layoutId="news-scope"
        label={t.shell.newsScope}
        active={scope}
        items={NEWS_SCOPES.map((to) => ({ key: to, label: t.shell.scopes[to] ?? to, to }))}
      />
    </div>
  );
}
