// The desktop header (direction C "survey map", DEC-78, Owner 2026-11-05): the lockup, the five content sections in
// one row, then a search field, the bookmark that is 收藏 and a "更多" menu for the rest (the pages about the site,
// the language and the appearance; TASK-0946), over slowly drifting gold contour lines. Phones keep their own
// header and the tab bar (≤ 960px).
import { useEffect, useRef } from "react";
import { Link as PlainLink, useLocation } from "react-router";
import { otherLanguagePath, useLocale, useT, useTr } from "../../i18n";
import { SITE } from "@amp/industry/site";
import { UnreadMark } from "../../features/changelog/UnreadMark";
import { Form } from "../../i18n/navigation";
import { addRecentSearch } from "../../lib/local-state";
import { feedbackPath } from "../../lib/feedback-origin";
import { IconBookmark, IconMore, IconSearch } from "../icons";
import { Wordmark } from "../Logo";
import { IntentLink as Link } from "../ui/IntentLink";
import { SAVED, SIDEBAR, tabIsActive, type NavItem } from "./nav";
import { ThemeToggle } from "./ThemeSwitch";

const [CONTENT, ...REST] = SIDEBAR;

/** Seven gentle survey contours, twice the header's width so the drift can loop seamlessly. */
const CONTOURS = Array.from({ length: 7 }, (_, k) => {
  const y = 12 + k * 11,
    a = 6 + k * 1.4;
  let d = `M0 ${y}`;
  for (let x = 0; x <= 2880; x += 120) d += ` Q ${x + 60} ${y + ((x / 120 + k) % 2 ? a : -a)} ${x + 120} ${y}`;
  return d;
});

function useHref(item: NavItem) {
  const { pathname, search } = useLocation();
  const active = tabIsActive(item, pathname);
  return { to: item.to === "/feedback" ? feedbackPath(pathname, search) : item.to, active };
}

function TopLink({ item }: { item: NavItem }) {
  const { to, active } = useHref(item);
  const t = useT();
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 shrink-0 items-center whitespace-nowrap px-2.5 text-[14.5px] xl:px-3 xl:text-[15px] transition-colors duration-150 ${
        active ? "font-semibold text-ink shadow-[inset_0_-2px_0_var(--accent)]" : "rounded-control font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"
      }`}
    >
      {t.nav[item.to] ?? item.label}
    </Link>
  );
}

function MenuLink({ item }: { item: NavItem }) {
  const { to, active } = useHref(item);
  const t = useT();
  const Icon = item.icon;
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 items-center gap-2.5 rounded-control px-2.5 text-[15px] ${active ? "bg-accent-soft font-semibold text-ink" : "text-ink-2 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <span className={`flex w-[20px] shrink-0 justify-center ${active ? "text-accent" : "text-ink-4"}`}>
        <Icon size={16} />
      </span>
      <span className="min-w-0 flex-1 truncate">{t.nav[item.to] ?? item.label}</span>
      {item.to === "/changelog" && <UnreadMark />}
    </Link>
  );
}

/** "更多" as a native disclosure: usable without scripts; closes on navigation, outside clicks and Escape. */
function MoreMenu() {
  const ref = useRef<HTMLDetailsElement>(null);
  const t = useT();
  const tr = useTr();
  const { pathname, search } = useLocation();
  const previousLocation = useRef({ pathname, search });
  const active = REST.some((section) => section.items.some((item) => tabIsActive(item, pathname)));
  // Preserve a native open state across hydration; close it on later location changes.
  useEffect(() => {
    if (previousLocation.current.pathname !== pathname || previousLocation.current.search !== search) {
      if (ref.current) ref.current.open = false;
      previousLocation.current = { pathname, search };
    }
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
  return (
    <details ref={ref} data-more-menu="" className="group relative shrink-0">
      <summary
        aria-label={t.shell.more}
        title={t.shell.more}
        className={`relative flex size-10 cursor-pointer list-none items-center justify-center rounded-full [&::-webkit-details-marker]:hidden ${
          active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink group-open:bg-bg-sunk group-open:text-ink"
        }`}
      >
        <IconMore size={20} />
        <span className="absolute right-1.5 top-1.5 flex">
          <UnreadMark />
        </span>
      </summary>
      <div className="absolute right-0 top-[calc(100%+6px)] z-40 w-60 rounded-card border border-line bg-raised p-1.5 shadow-[var(--shadow-pop)]">
        {REST.map((section) => (
          <div key={section.title} className="[&+&]:mt-1.5 [&+&]:border-t [&+&]:border-line-soft [&+&]:pt-1.5">
            {REST.length > 1 && <div className="px-2.5 pb-1 pt-1 text-[12px] text-ink-4">{tr.maybe(section.title)}</div>}
            {section.items.map((item) => (
              <MenuLink key={item.to} item={item} />
            ))}
          </div>
        ))}
        <div className="mt-1.5 border-t border-line-soft pt-1.5">
          <div className="flex h-11 items-center justify-between gap-3 pl-2.5 pr-1 text-[15px] text-ink-2">
            <span>{t.shell.language}</span>
            <LanguageSwitch />
          </div>
          <div className="flex h-11 items-center justify-between gap-3 pl-2.5 pr-1 text-[15px] text-ink-2">
            <span>{t.shell.appearance}</span>
            <ThemeToggle />
          </div>
        </div>
      </div>
    </details>
  );
}

/** 收藏, as a bookmark: filled while its page is open. */
function SavedLink() {
  const { to, active } = useHref(SAVED);
  const t = useT();
  const name = t.nav[SAVED.to] ?? SAVED.label;
  return (
    <Link
      to={to}
      aria-label={name}
      title={name}
      aria-current={active ? "page" : undefined}
      data-saved-link=""
      className={`flex size-10 shrink-0 items-center justify-center rounded-full ${active ? "bg-accent-soft text-accent" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <IconBookmark size={20} filled={active} />
    </Link>
  );
}

/**
 * Search right in the header (TASK-0568: the button here opened the phone search layer, which does not show on
 * a desktop, so it did nothing). A plain GET form to 全部动态, which searches the news and lists matching
 * policies above them; it keeps the /en prefix and works without scripts.
 */
function HeaderSearch() {
  const t = useT();
  return (
    <Form
      action="/all"
      method="get"
      role="search"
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
        {t.shell.search}
      </label>
      <IconSearch size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4 group-focus-within:text-ink-3" />
      <input
        id="header-search"
        name="q"
        type="search"
        maxLength={200}
        autoComplete="off"
        enterKeyHint="search"
        placeholder={t.shell.searchHint}
        className="h-10 w-[150px] rounded-control border border-line bg-surface pl-9 pr-3 text-[13.5px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] xl:w-[220px]"
      />
    </Form>
  );
}

/** The same page in the other interface language; a plain link, so the address is not re-localised. */
function LanguageSwitch() {
  const { pathname, search } = useLocation();
  const locale = useLocale(),
    t = useT();
  return (
    <PlainLink
      to={otherLanguagePath(pathname, search, locale)}
      hrefLang={locale === "en" ? "zh-CN" : "en"}
      lang={locale === "en" ? "zh-CN" : "en"}
      aria-label={t.shell.switchToLabel}
      data-language-switch=""
      className="flex h-9 items-center rounded-full bg-bg-sunk px-3.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink"
    >
      {t.shell.switchTo}
    </PlainLink>
  );
}

export function SiteHeader() {
  const t = useT();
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
        <Link to="/" className="flex shrink-0 items-center text-ink" aria-label={`${SITE.name} ${t.shell.home}`}>
          <Wordmark size={22} />
        </Link>
        <nav data-site-nav className="-my-2 flex min-w-0 flex-1 items-center gap-0.5 py-2" aria-label={t.shell.mainNav}>
          <div className="scrollbar-none flex min-w-0 items-center gap-0.5 overflow-x-auto">
            {CONTENT?.items.map((item) => (
              <TopLink key={item.to} item={item} />
            ))}
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="mr-1 flex">
            <HeaderSearch />
          </span>
          <SavedLink />
          <MoreMenu />
        </div>
      </div>
    </header>
  );
}
