import { useLocation } from "react-router";
import { IntentLink as Link } from "../ui/IntentLink";
import { ChangesMark } from "./ChangesMark";
import { TABBAR, TRACKING, tabIsActive } from "./nav";
import { basePath, useT } from "../../i18n";

/** Bottom tab bar of the mobile shell (up to 960px), as on the original site. */
export function MobileTabBar() {
  const pathname = basePath(useLocation().pathname);
  const t = useT();
  if (/^\/(?:items|story)\/|^\/(?:daily|weekly|monthly)\/(?!archive(?:\/|$))[^/]+$|^\/policies\/(?!reports(?:\?|$))/.test(pathname)) return null;
  return (
    <nav
      aria-label={t.shell.tabBar}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      <div className="mx-auto grid h-[54px] max-w-[640px]" style={{ gridTemplateColumns: `repeat(${TABBAR.length}, minmax(0, 1fr))` }}>
        {TABBAR.map((tab) => {
          const active = tabIsActive(tab, pathname);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.to}
              to={tab.to}
              aria-current={active ? "page" : undefined}
              className={`relative flex flex-col items-center justify-center gap-[3px] text-[11px] transition-colors ${active ? "font-semibold text-accent" : "text-ink-3 active:text-ink"}`}
            >
              <Icon size={21} />
              <span>{t.tabs[tab.to] ?? t.nav[tab.to] ?? tab.label}</span>
              {tab === TRACKING && <ChangesMark className="absolute left-[calc(50%+5px)] top-[3px] min-w-[18px] px-[5px] leading-[18px]" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
