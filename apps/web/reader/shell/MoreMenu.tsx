// "更多" (TASK-0946): the pages about the site, the settings and the language, at the end of the desktop header and, since
// TASK-1043, of a phone's top row, where 分类 is in it as well. A phone's light/dark button stands beside it, not in it.
import { useCallback, useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { useChangelogUnread } from "../../app/lib/local-state.ts";
import { type Locale, localizedPath, navLabel, otherLanguagePath, type Words } from "../i18n/locale.ts";
import { still, TIME } from "../lib/motion.ts";
import { Link } from "../parts/link.tsx";
import { PANEL, usePutAway } from "../parts/menu.tsx";
import { usePresence } from "../parts/motion.tsx";
import { useShellData } from "./data.ts";
import { Icon } from "./icons.tsx";
import { MORE_NAV, type NavEntry, PHONE_MORE_NAV, tabIsActive } from "./nav.ts";
import { ThemeToggle } from "./ThemeToggle.tsx";

/** A dot when the product-update log has a version this device has not opened. */
function UnreadMark({ words }: { words: Words }) {
  const { ref, mounted, on } = usePresence<HTMLSpanElement>(useChangelogUnread(useShellData().changelogVersion));
  return mounted ? (
    <span ref={ref} data-on={on} role="img" aria-label={words.unread} className="mark inline-block size-1.5 shrink-0 rounded-full bg-hot" />
  ) : null;
}

function MenuLink({ entry, locale, words, onChosen }: { entry: NavEntry; locale: Locale; words: Words; onChosen: () => void }) {
  const { pathname, search } = useLocation();
  const active = tabIsActive(entry, pathname);
  return (
    <Link
      // 反馈 carries the page it was opened from.
      to={localizedPath(entry.to === "/feedback" ? feedbackPath(pathname, search) : entry.to, locale)}
      aria-current={active ? "page" : undefined}
      onClick={onChosen}
      className={`press-row flex h-11 items-center gap-2.5 rounded-control px-2.5 text-[15px] lg:h-10 ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <span className={`flex w-[20px] shrink-0 justify-center ${active ? "text-accent" : "text-ink-4"}`}>
        <Icon name={entry.icon} size={17} />
      </span>
      <span className="min-w-0 flex-1 truncate">{navLabel(entry.to, locale)}</span>
      {entry.to === "/changelog" && <UnreadMark words={words} />}
    </Link>
  );
}

/** The same page in the other interface language: at the same place, and no step for Back. */
function LanguageSwitch({ locale, words, onChosen }: { locale: Locale; words: Words; onChosen: () => void }) {
  const { pathname, search } = useLocation();
  return (
    <Link
      to={otherLanguagePath(pathname, search, locale)}
      replace
      preventScrollReset
      onClick={onChosen}
      hrefLang={words.otherLang}
      lang={words.otherLang}
      aria-label={words.switchToLabel}
      data-language-switch=""
      className="press flex h-9 items-center rounded-full bg-bg-sunk px-3.5 text-[15px] font-semibold text-ink-2 hover:text-ink max-lg:h-11"
    >
      {words.switchTo}
    </Link>
  );
}

/**
 * A native disclosure: usable without scripts; closes on navigation, outside presses and Escape. With them its panel
 * grows out of the button and goes back there, and stays open until it has gone.
 */
export function MoreMenu({ phone = false, locale, words }: { phone?: boolean; locale: Locale; words: Words }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((on: boolean) => {
    const menu = ref.current,
      sheet = panel.current;
    if (!menu || !sheet || (!on && !menu.open)) return;
    if (leaving.current) clearTimeout(leaving.current);
    leaving.current = null;
    if (on) {
      if (!menu.open) {
        sheet.dataset.on = "false";
        menu.open = true;
        // The look it comes from has to have been in effect once before it changes.
        sheet.getBoundingClientRect();
      }
      sheet.dataset.on = "true";
      return;
    }
    sheet.dataset.on = "false";
    leaving.current = setTimeout(
      () => {
        menu.open = false;
      },
      still() ? 0 : TIME.leave,
    );
  }, []);
  const shown = useCallback(() => !!ref.current?.open && panel.current?.dataset.on !== "false", []);
  const put = useCallback(() => show(false), [show]);
  usePutAway(ref, shown, put);
  useEffect(() => {
    // The other width has a menu of its own.
    const wide = matchMedia("(min-width: 961px)");
    wide.addEventListener("change", put);
    return () => wide.removeEventListener("change", put);
  }, [put]);
  const { pathname, search } = useLocation();
  const shownAt = useRef(pathname + search);
  const entries = phone ? PHONE_MORE_NAV : MORE_NAV;
  const active = entries.some((entry) => tabIsActive(entry, pathname));
  useEffect(() => {
    if (shownAt.current === pathname + search) return;
    shownAt.current = pathname + search;
    show(false);
  }, [pathname, search, show]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !shown()) return;
      show(false);
      ref.current?.querySelector("summary")?.focus();
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [show, shown]);
  const row = "flex h-11 items-center justify-between gap-3 pl-2.5 pr-1 text-[15px] text-ink-2";
  return (
    <details
      ref={ref}
      data-more-menu={phone ? "phone" : ""}
      onBlur={(event) => event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && show(false)}
      className="group relative shrink-0"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a summary is a button of its own. */}
      <summary
        aria-label={words.more}
        title={words.more}
        onClick={(event) => {
          event.preventDefault();
          show(!shown());
        }}
        className={`press relative flex cursor-pointer list-none items-center justify-center rounded-full [&::-webkit-details-marker]:hidden ${phone ? "size-11" : "size-10"} ${
          active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink group-open:bg-bg-sunk group-open:text-ink"
        }`}
      >
        <Icon name="more" size={20} />
        <span className={`absolute flex ${phone ? "right-2.5 top-2.5" : "right-1.5 top-1.5"}`}>
          <UnreadMark words={words} />
        </span>
      </summary>
      <div ref={panel} className={`${PANEL} right-0 top-[calc(100%+6px)] w-60 origin-top-right p-1.5`}>
        {entries.map((entry) => (
          <MenuLink key={entry.to} entry={entry} locale={locale} words={words} onChosen={put} />
        ))}
        <div className="mt-1.5 border-t border-line-soft pt-1.5">
          <div className={row}>
            <span>{words.language}</span>
            <LanguageSwitch locale={locale} words={words} onChosen={put} />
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
