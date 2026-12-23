// "更多" (TASK-0946): the pages about the site, the settings and the language, at the end of the desktop header and, since
// TASK-1043, of a phone's top row, where 分类 is in it as well. A phone's light/dark button stands beside it, not in it.
import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { useChangelogUnread } from "../../app/lib/local-state.ts";
import { type Locale, localizedPath, navLabel, otherLanguagePath, type Words } from "../i18n/locale.ts";
import { useShellData } from "./data.ts";
import { Icon } from "./icons.tsx";
import { MORE_NAV, type NavEntry, PHONE_MORE_NAV, tabIsActive } from "./nav.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";

/** A dot when the product-update log has a version this device has not opened. */
function UnreadMark({ words }: { words: Words }) {
  const unread = useChangelogUnread(useShellData().changelogVersion);
  return unread ? <span role="img" aria-label={words.unread} className="inline-block size-1.5 shrink-0 rounded-full bg-hot" /> : null;
}

function MenuLink({ entry, locale, words }: { entry: NavEntry; locale: Locale; words: Words }) {
  const { pathname, search } = useLocation();
  const active = tabIsActive(entry, pathname);
  return (
    <Link
      // 反馈 carries the page it was opened from.
      to={localizedPath(entry.to === "/feedback" ? feedbackPath(pathname, search) : entry.to, locale)}
      aria-current={active ? "page" : undefined}
      className={`flex h-11 items-center gap-2.5 rounded-control px-2.5 text-[15px] lg:h-10 ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink-2 hover:bg-bg-sunk hover:text-ink active:bg-bg-sunk"}`}
    >
      <span className={`flex w-[20px] shrink-0 justify-center ${active ? "text-accent" : "text-ink-4"}`}>
        <Icon name={entry.icon} size={17} />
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
      className="flex h-9 items-center rounded-full bg-bg-sunk px-3.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink max-lg:h-11"
    >
      {words.switchTo}
    </Link>
  );
}

/** A native disclosure: usable without scripts; closes on navigation, outside presses and Escape. */
export function MoreMenu({ phone = false, locale, words }: { phone?: boolean; locale: Locale; words: Words }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const { pathname, search } = useLocation();
  const shownAt = useRef(pathname + search);
  const entries = phone ? PHONE_MORE_NAV : MORE_NAV;
  const active = entries.some((entry) => tabIsActive(entry, pathname));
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
    <details ref={ref} data-more-menu={phone ? "phone" : ""} className="group relative shrink-0">
      <summary
        aria-label={words.more}
        title={words.more}
        className={`relative flex cursor-pointer list-none items-center justify-center rounded-full [&::-webkit-details-marker]:hidden ${phone ? "size-11" : "size-10"} ${
          active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink group-open:bg-bg-sunk group-open:text-ink"
        }`}
      >
        <Icon name="more" size={20} />
        <span className={`absolute flex ${phone ? "right-2.5 top-2.5" : "right-1.5 top-1.5"}`}>
          <UnreadMark words={words} />
        </span>
      </summary>
      <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-60 rounded-card border border-line bg-raised p-1.5 shadow-[var(--shadow-pop)]">
        {entries.map((entry) => (
          <MenuLink key={entry.to} entry={entry} locale={locale} words={words} />
        ))}
        <div className="mt-1.5 border-t border-line-soft pt-1.5">
          <div className={row}>
            <span>{words.language}</span>
            <LanguageSwitch locale={locale} words={words} />
          </div>
          {!phone && (
            <div className={row}>
              <span>{words.appearance}</span>
              <ThemeToggle words={words} />
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
