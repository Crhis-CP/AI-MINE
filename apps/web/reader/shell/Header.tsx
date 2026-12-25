// The desktop header (direction C "survey map", DEC-78; five sections since TASK-0946): the lockup, the sections in
// one row, then a search field, 追踪 and a "更多" menu with the remaining pages, the language and the light/dark
// switch, over slowly drifting contour lines. Phones (≤ 960px) have the top row of PhoneFallbackBar and the tab bar.
import { useEffect, useRef } from "react";
import { Form, useLocation, useNavigate } from "react-router";
import { SITE } from "@amp/industry/site";
import { addRecentSearch } from "../lib/local-state.ts";
import { type Locale, localeOf, localizedPath, navLabel, type Words, wordsFor } from "../i18n/locale.ts";
import { hrefWith, keptBySearch } from "../feed/address.ts";
import { useAgain } from "../lib/again.ts";
import { useAskedPath } from "../lib/asked.ts";
import { Link } from "../parts/link.tsx";
import { Bookmark, Glide } from "../parts/motion.tsx";
import { ChangesMark } from "./Changes.tsx";
import { Icon } from "./icons.tsx";
import { MoreMenu } from "./MoreMenu.tsx";
import { CONTENT_NAV, type NavEntry, TRACKING, tabIsActive } from "./nav.ts";
import { Wordmark } from "./Wordmark.tsx";

/** Seven gentle survey contours, twice the header's width so the drift loops seamlessly. */
const CONTOURS = Array.from({ length: 7 }, (_, k) => {
  const y = 12 + k * 11;
  const a = 6 + k * 1.4;
  let d = `M0 ${y}`;
  for (let x = 0; x <= 2880; x += 120) d += ` Q ${x + 60} ${y + ((x / 120 + k) % 2 ? a : -a)} ${x + 120} ${y}`;
  return d;
});

const LIT = "font-semibold text-ink";
const UNLIT = "rounded-control font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink";

function TopLink({ entry, locale }: { entry: NavEntry; locale: Locale }) {
  const active = tabIsActive(entry, useAskedPath());
  return (
    <Link
      to={localizedPath(entry.to, locale)}
      onClick={useAgain()}
      aria-current={active ? "page" : undefined}
      className={`relative flex h-10 shrink-0 items-center whitespace-nowrap px-2.5 text-[15px] xl:px-3 ${active ? LIT : UNLIT}`}
    >
      {active && <Glide id="sections" className="inset-x-0 bottom-0 h-0.5 bg-accent" />}
      {navLabel(entry.to, locale)}
    </Link>
  );
}

/** 追踪: a bookmark with its name, filled while its page is open, and how many of the tracked events have moved. */
function TrackingLink({ locale, words }: { locale: Locale; words: Words }) {
  const active = tabIsActive(TRACKING, useAskedPath());
  return (
    <Link
      to={localizedPath(TRACKING.to, locale)}
      onClick={useAgain()}
      aria-current={active ? "page" : undefined}
      data-saved-link=""
      className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[15px] ${active ? "bg-accent-soft font-semibold text-accent" : "font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <Bookmark on={active} size={18} />
      {/* The English row is full on a narrow desktop: the bookmark stands alone there. */}
      <span className={locale === "en" ? "max-xl:sr-only" : ""}>{navLabel(TRACKING.to, locale)}</span>
      <ChangesMark words={words} className="min-w-5 px-1.5 text-[13px] leading-5" />
    </Link>
  );
}

/**
 * Search in the header of every page: a GET form to 全部动态, which searches the news and lists matching policies above
 * them. It keeps the /en prefix and works without scripts; an empty query stays on the page. “/” leads to it, and it
 * holds what was searched for while the results are shown.
 */
function HeaderSearch({ locale, words }: { locale: Locale; words: Words }) {
  const { pathname, search } = useLocation();
  const results = localizedPath("/all", locale);
  const params = new URLSearchParams(pathname === results ? search : "");
  const query = params.get("q") ?? "";
  const field = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const stood = useRef(query);
  // What is being typed, before the scripts are up or while an answer is on its way, stays.
  useEffect(() => {
    const typing = field.current === document.activeElement && field.current!.value !== stood.current;
    if (stood.current !== query && !typing) field.current!.value = query;
    stood.current = query;
  }, [query]);
  useEffect(() => {
    const slash = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || at.isContentEditable || at.closest("input, textarea, select, dialog")) return;
      if (!field.current?.getClientRects().length) return;
      event.preventDefault();
      field.current.focus();
      field.current.select();
    };
    document.addEventListener("keydown", slash);
    return () => document.removeEventListener("keydown", slash);
  }, []);
  return (
    <search>
      <Form
        action={results}
        method="get"
        className="group relative"
        onSubmit={(event) => {
          const input = field.current!;
          const asked = input.value.trim();
          if (!asked) {
            event.preventDefault();
            // Emptied over what was found, it gives the list back.
            if (query) void navigate(hrefWith(results, params, { q: null, tab: null, search: null }));
            else input.focus();
            return;
          }
          input.value = asked;
          input.blur();
          addRecentSearch(asked);
        }}
      >
        {/* On the list itself a search stays under the list's conditions. */}
        {keptBySearch(params).map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <label htmlFor="header-search" className="sr-only">
          {words.search}
        </label>
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4 group-focus-within:text-ink-3" />
        <input
          ref={field}
          id="header-search"
          name="q"
          type="search"
          defaultValue={query}
          maxLength={200}
          autoComplete="off"
          enterKeyHint="search"
          placeholder={words.searchHint}
          className="h-10 w-[176px] rounded-control border border-line bg-surface pl-9 pr-3 text-[15px] text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] xl:w-[220px]"
        />
      </Form>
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
          <div data-glide-track="" className="scrollbar-none relative flex min-w-0 items-center gap-0.5 overflow-x-auto">
            {CONTENT_NAV.map((entry) => (
              <TopLink key={entry.to} entry={entry} locale={locale} />
            ))}
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-1.5">
          <HeaderSearch locale={locale} words={words} />
          <TrackingLink locale={locale} words={words} />
          <MoreMenu locale={locale} words={words} />
        </div>
      </div>
    </header>
  );
}
