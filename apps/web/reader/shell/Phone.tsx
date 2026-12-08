// The phone parts of the shell (≤ 960px): the top row of a page without a top bar of its own (the site's mark home
// and the light/dark button; app.css hides it where a page draws `[data-phone-bar]`) and the bottom tab bar, which
// an article, an event, one report or one policy leave out so the reading column has the whole screen. The tab bar
// is a capsule of glass floating over the page, the selected tab lit in the brand gold (TASK-0910).
import { Link, useLocation } from "react-router";
import { SITE } from "@amp/industry/site";
import { localeOf, localizedPath, navLabel, wordsFor } from "../i18n/locale.ts";
import { UnreadMark } from "./Header.tsx";
import { Icon } from "./icons.tsx";
import { hidesTabBar, TABS, tabIsActive } from "./nav.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { Wordmark } from "./Wordmark.tsx";

export function PhoneFallbackBar() {
  const locale = localeOf(useLocation().pathname);
  const words = wordsFor(locale);
  return (
    <div data-phone-fallback-bar="" className="-mx-2.5 flex h-12 items-center justify-between lg:hidden">
      <Link
        to={localizedPath("/", locale)}
        data-shell-home=""
        aria-label={`${SITE.name} ${words.homeLabel}`}
        className="flex h-11 items-center px-2.5 text-ink"
      >
        <Wordmark size={17} />
      </Link>
      <ThemeToggle words={words} compact />
    </div>
  );
}

export function MobileTabBar() {
  const { pathname } = useLocation();
  if (hidesTabBar(pathname)) return null;
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  return (
    <nav
      aria-label={words.tabBar}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(10px,calc(env(safe-area-inset-bottom)-10px))] lg:hidden"
    >
      <div
        className="glass pointer-events-auto mx-auto grid h-[60px] max-w-[480px] rounded-full p-1"
        style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}
      >
        {TABS.map((tab) => {
          const active = tabIsActive(tab, pathname);
          return (
            <Link
              key={tab.to}
              to={localizedPath(tab.to, locale)}
              aria-current={active ? "page" : undefined}
              className={`press relative flex flex-col items-center justify-center gap-[2px] rounded-full text-[10.5px] ${active ? "bg-[var(--line-soft)] font-semibold text-accent" : "text-ink-3 active:text-ink"}`}
            >
              <Icon name={tab.icon} size={21} />
              <span className="flex items-center gap-1">
                {navLabel(tab.to, locale)}
                {tab.to === "/more" && <UnreadMark words={words} />}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
