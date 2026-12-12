// The desktop header (direction C "survey map", DEC-78; five sections since TASK-0946): the lockup, the sections in
// one row, then a search field, the 收藏 bookmark and a "更多" menu with the remaining pages, the language and the
// light/dark switch, over slowly drifting contour lines. Phones (≤ 960px) have the top row of PhoneFallbackBar and
// the tab bar instead.
import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router";
import { SITE } from "@amp/industry/site";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { addRecentSearch, useChangelogUnread } from "../../app/lib/local-state.ts";
import { type Locale, localeOf, localizedPath, navLabel, otherLanguagePath, type Words, wordsFor } from "../i18n/locale.ts";
import { useShellData } from "./data.ts";
import { Icon } from "./icons.tsx";
import { CONTENT_NAV, MORE_NAV, type NavEntry, SAVED, tabIsActive } from "./nav.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";
import { Wordmark } from "./Wordmark.tsx";

/** Seven gentle survey contours, twice the header's width so the drift loops seamlessly. */
const CONTOURS = Array.from({ length: 7 }, (_, k) => {
  const y = 12 + k * 11;
  const a = 6 + k * 1.4;
  let d = `M0 ${y}`;
  for (let x = 0; x <= 2880; x += 120) d += ` Q ${x + 60} ${y + ((x / 120 + k) % 2 ? a : -a)} ${x + 120} ${y}`;
  return d;
});

const LIT = "font-semibold text-ink shadow-[inset_0_-2px_0_var(--accent)]";
const UNLIT = "rounded-control font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink";

/** The address an entry links to in this language; 反馈 carries the page it was opened from. */
function useTarget(entry: NavEntry, locale: Locale): string {
  const { pathname, search } = useLocation();
  return localizedPath(entry.to === "/feedback" ? feedbackPath(pathname, search) : entry.to, locale);
}

/** A dot when the product-update log has a version this device has not opened. */
export function UnreadMark({ words }: { words: Words }) {
  const unread = useChangelogUnread(useShellData().changelogVersion);
  return unread ? <span role="img" aria-label={words.unread} className="inline-block size-1.5 shrink-0 rounded-full bg-hot" /> : null;
}

function TopLink({ entry, locale }: { entry: NavEntry; locale: Locale }) {
  const active = tabIsActive(entry, useLocation().pathname);
  return (
    <Link
      to={useTarget(entry, locale)}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 shrink-0 items-center whitespace-nowrap px-2.5 text-[14.5px] transition-colors duration-150 xl:px-3 xl:text-[15px] ${active ? LIT : UNLIT}`}
    >
      {navLabel(entry.to, locale)}
    </Link>
  );
}

function MenuLink({ entry, locale, words }: { entry: NavEntry; locale: Locale; words: Words }) {
  const active = tabIsActive(entry, useLocation().pathname);
  return (
    <Link
      to={useTarget(entry, locale)}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 items-center gap-2.5 rounded-control px-2.5 text-[15px] ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <span className={`flex w-[20px] shrink-0 justify-center ${active ? "text-accent" : "text-ink-4"}`}>
        <Icon name={entry.icon} size={16} />
      </span>
      <span className="min-w-0 flex-1 truncate">{navLabel(entry.to, locale)}</span>
      {entry.to === "/changelog" && <UnreadMark words={words} />}
    </Link>
  );
}

/** The same page in the other interface language. */
function LanguageSwitch({ locale, words }: { locale: Locale; words: Words }) {
  const { pathname, search } = useLocation();
  return (
    <Link
      to={otherLanguagePath(pathname, search, locale)}
      hrefLang={words.otherLang}
      lang={words.otherLang}
      aria-label={words.switchToLabel}
      data-language-switch=""
      className="flex h-9 items-center rounded-full bg-bg-sunk px-3.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink"
    >
      {words.switchTo}
    </Link>
  );
}

/** "更多" as a native disclosure: usable without scripts; closes on navigation, outside presses and Escape. */
function MoreMenu({ locale, words }: { locale: Locale; words: Words }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { pathname, search } = useLocation();
  const shownAt = useRef(pathname + search);
  const active = MORE_NAV.some((entry) => tabIsActive(entry, pathname));
  useEffect(() => {
    if (shownAt.current === pathname + search) return;
    shownAt.current = pathname + search;
    if (ref.current) ref.current.open = false;
  }, [pathname, search]);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.contains(event.target as Node)) {
        menu.open = false;
        if (event instanceof KeyboardEvent) menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  const row = "flex h-11 items-center justify-between gap-3 pl-2.5 pr-1 text-[15px] text-ink-2";
  return (
    <details ref={ref} data-more-menu="" className="group relative shrink-0">
      <summary
        aria-label={words.more}
        title={words.more}
        className={`relative flex size-10 cursor-pointer list-none items-center justify-center rounded-full [&::-webkit-details-marker]:hidden ${
          active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink group-open:bg-bg-sunk group-open:text-ink"
        }`}
      >
        <Icon name="more" size={20} />
        <span className="absolute right-1.5 top-1.5 flex">
          <UnreadMark words={words} />
        </span>
      </summary>
      <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-60 rounded-card border border-line bg-raised p-1.5 shadow-[var(--shadow-pop)]">
        {MORE_NAV.map((entry) => (
          <MenuLink key={entry.to} entry={entry} locale={locale} words={words} />
        ))}
        <div className="mt-1.5 border-t border-line-soft pt-1.5">
          <div className={row}>
            <span>{words.language}</span>
            <LanguageSwitch locale={locale} words={words} />
          </div>
          <div className={row}>
            <span>{words.appearance}</span>
            <ThemeToggle words={words} />
          </div>
        </div>
      </div>
    </details>
  );
}

/** 收藏, as a bookmark: filled while its page is open. */
function SavedLink({ locale }: { locale: Locale }) {
  const active = tabIsActive(SAVED, useLocation().pathname);
  const name = navLabel(SAVED.to, locale);
  return (
    <Link
      to={useTarget(SAVED, locale)}
      aria-label={name}
      title={name}
      aria-current={active ? "page" : undefined}
      data-saved-link=""
      className={`flex size-10 shrink-0 items-center justify-center rounded-full ${active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <Icon name="bookmark" size={20} filled={active} />
    </Link>
  );
}

/**
 * Search in the header: a plain GET form to 全部动态, which searches the news and lists matching policies above them.
 * It keeps the /en prefix and works without scripts; an empty query stays on the page.
 */
function HeaderSearch({ locale, words }: { locale: Locale; words: Words }) {
  return (
    <search>
      <form
        action={localizedPath("/all", locale)}
        method="get"
        className="group relative"
        onSubmit={(event) => {
          const input = event.currentTarget.elements.namedItem("q") as HTMLInputElement | null;
          const query = input?.value.trim() ?? "";
          if (!query) {
            event.preventDefault();
            input?.focus();
            return;
          }
          if (input) input.value = query;
          addRecentSearch(query);
        }}
      >
        <label htmlFor="header-search" className="sr-only">
          {words.search}
        </label>
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4 group-focus-within:text-ink-3" />
        <input
          id="header-search"
          name="q"
          type="search"
          maxLength={200}
          autoComplete="off"
          enterKeyHint="search"
          placeholder={words.searchHint}
          className="h-10 w-[150px] rounded-control border border-line bg-surface pl-9 pr-3 text-[13.5px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] xl:w-[220px]"
        />
      </form>
    </search>
  );
}

export function SiteHeader() {
  const locale = localeOf(useLocation().pathname);
  const words = wordsFor(locale);
  return (
    <header className="site-header relative hidden border-b border-line bg-surface lg:block">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <svg className="site-contours" viewBox="0 0 2880 90" preserveAspectRatio="none" aria-hidden="true" focusable="false">
          {CONTOURS.map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </div>
      <div className="site-frame relative flex h-[68px] items-center gap-3 xl:gap-5">
        <Link to={localizedPath("/", locale)} data-shell-home="" className="flex shrink-0 items-center text-ink" aria-label={`${SITE.name} ${words.homeLabel}`}>
          <Wordmark size={22} />
        </Link>
        <nav data-site-nav="" className="-my-2 flex min-w-0 flex-1 items-center gap-0.5 py-2" aria-label={words.mainNav}>
          <div className="scrollbar-none flex min-w-0 items-center gap-0.5 overflow-x-auto">
            {CONTENT_NAV.map((entry) => (
              <TopLink key={entry.to} entry={entry} locale={locale} />
            ))}
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-1.5">
          <HeaderSearch locale={locale} words={words} />
          <SavedLink locale={locale} />
          <MoreMenu locale={locale} words={words} />
        </div>
      </div>
    </header>
  );
}
