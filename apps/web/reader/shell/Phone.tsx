// The phone parts of the shell (≤ 960px): the top row of a page without a top bar of its own (the site's mark home, the
// search, the light/dark button and the "更多" menu; base.css hides it where a page draws `[data-phone-bar]`) and the
// bottom tab bar, which an article, an event, one report or one policy leave out so the reading column has the whole
// screen. The tab bar is a capsule of glass floating over the page, the selected tab lit in the brand gold (TASK-0910).
import { type ReactNode, useEffect, useState } from "react";
import { useLocation, useMatches } from "react-router";
import { SITE } from "@amp/industry/site";
import { type Locale, localeOf, localizedPath, tabLabel, type Words, wordsFor } from "../i18n/locale.ts";
import { useAgain } from "../lib/again.ts";
import { useAskedPath } from "../lib/asked.ts";
import { Link } from "../parts/link.tsx";
import { Bookmark, Glide } from "../parts/motion.tsx";
import { useOpenSearch } from "../search/overlay.tsx";
import { ChangesMark } from "./Changes.tsx";
import { Icon } from "./icons.tsx";
import { MoreMenu } from "./MoreMenu.tsx";
import { hidesTabBar, TABS, TRACKING, tabIsActive } from "./nav.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { Wordmark } from "./Wordmark.tsx";

/** The phone's search button: opens the search layer; without scripts, 全部动态 at its search address (`to`). A page may give it words and a look of its own. */
export function SearchButton({
  to = "/all?search=1",
  locale,
  words,
  className = "flex size-11 shrink-0 items-center justify-center rounded-full press text-ink-3 hover:bg-bg-sunk hover:text-ink",
  children,
}: {
  to?: string;
  locale: Locale;
  words: Words;
  className?: string;
  children?: ReactNode;
}) {
  const openSearch = useOpenSearch();
  return (
    <Link
      to={localizedPath(to, locale)}
      onClick={(event) => {
        if (openSearch && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          openSearch("", event.currentTarget);
        }
      }}
      aria-label={children ? undefined : words.search}
      className={className}
    >
      <Icon name="search" size={19} />
      {children}
    </Link>
  );
}

/** How every phone top row ends: the light/dark button and the "更多" menu. */
export function PhoneBarEnd({ locale, words }: { locale: Locale; words: Words }) {
  return (
    <>
      <ThemeToggle words={words} />
      <MoreMenu phone locale={locale} words={words} />
    </>
  );
}

function HomeMark({ locale, words, ...link }: { locale: Locale; words: Words; className: string; "data-shell-home"?: string }) {
  return (
    <Link to={localizedPath("/", locale)} aria-label={`${SITE.name} ${words.homeLabel}`} {...link}>
      <Wordmark size={17} />
    </Link>
  );
}

/**
 * The top row of a list on a phone; it stays while the list goes by. `leading` takes the place of the site's mark,
 * `center` says what is listed, `actions` stands before the row's usual end. What sticks under it leaves it 48 pixels.
 */
export function ListBar({
  leading,
  center,
  actions,
  locale,
  words,
}: {
  leading?: ReactNode;
  center: ReactNode;
  actions: ReactNode;
  locale: Locale;
  words: Words;
}) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setScrolled(window.scrollY > 4);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <header
      data-phone-bar=""
      className={`sticky top-0 z-40 -mx-4 bg-bg/85 px-4 backdrop-blur-xl backdrop-saturate-150 transition-shadow lg:hidden ${scrolled ? "shadow-[0_1px_0_var(--line-soft)]" : ""}`}
    >
      <div className="-mx-2.5 flex h-12 items-center">
        <div className="flex shrink-0 items-center">
          {leading ? <span className="pl-2.5">{leading}</span> : <HomeMark locale={locale} words={words} className="flex h-11 items-center px-2.5" />}
        </div>
        <div className="flex min-w-0 flex-1 items-center">{center}</div>
        <div className="flex shrink-0 items-center">
          {actions}
          <PhoneBarEnd locale={locale} words={words} />
        </div>
      </div>
    </header>
  );
}

export function PhoneFallbackBar() {
  const locale = localeOf(useLocation().pathname);
  const words = wordsFor(locale);
  return (
    <div data-phone-fallback-bar="" className="-mx-2.5 flex h-12 items-center lg:hidden">
      <HomeMark data-shell-home="" locale={locale} words={words} className="mr-auto flex h-11 items-center px-2.5 text-ink" />
      <SearchButton locale={locale} words={words} />
      <PhoneBarEnd locale={locale} words={words} />
    </div>
  );
}

export function MobileTabBar() {
  const { pathname } = useLocation();
  const asked = useAskedPath();
  const again = useAgain();
  // A page that could not be opened has nothing to give the whole screen to, and leaves the reader without a way on.
  const opened = useMatches().at(-1)?.loaderData !== undefined;
  if (opened && hidesTabBar(pathname)) return null;
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  return (
    <nav
      aria-label={words.tabBar}
      data-foot-bar=""
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(10px,calc(env(safe-area-inset-bottom)-10px))] lg:hidden"
    >
      <div
        data-glide-track=""
        className="glass pointer-events-auto relative mx-auto grid h-[60px] max-w-[480px] rounded-full p-1"
        style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}
      >
        {TABS.map((tab) => {
          const active = tabIsActive(tab, asked);
          return (
            <Link
              key={tab.to}
              to={localizedPath(tab.to, locale)}
              onClick={again}
              aria-current={active ? "page" : undefined}
              className={`press relative flex flex-col items-center justify-center gap-[2px] rounded-full text-[11px] ${active ? "font-semibold text-accent" : "text-ink-3"}`}
            >
              {active && <Glide id="tabs" className="inset-0 rounded-full bg-[var(--line-soft)]" />}
              {tab === TRACKING ? <Bookmark size={21} on={active} /> : <Icon name={tab.icon} size={21} />}
              <span>{tabLabel(tab.to, locale)}</span>
              {tab === TRACKING && <ChangesMark words={words} className="absolute left-[calc(50%+5px)] top-[3px] min-w-[18px] px-[5px] leading-[18px]" />}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
