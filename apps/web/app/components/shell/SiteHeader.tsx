// The desktop header (direction C "survey map", DEC-78, Owner 2026-11-05): the lockup, the five content sections in
// one row, then a search field, 追踪 and a "更多" menu for the rest (the pages about the site, the language and the
// appearance; TASK-0946), over slowly drifting gold contour lines. Phones keep their own header and the tab bar (≤ 960px).
import { useLocation } from "react-router";
import { useLocale, useT } from "../../i18n";
import { SITE } from "@amp/industry/site";
import { Form } from "../../i18n/navigation";
import { addRecentSearch } from "../../lib/local-state";
import { IconBookmark, IconSearch } from "../icons";
import { Wordmark } from "../Logo";
import { IntentLink as Link } from "../ui/IntentLink";
import { ChangesMark } from "./ChangesMark";
import { MoreMenu } from "./MoreMenu";
import { CONTENT_NAV, type NavItem, TRACKING, tabIsActive } from "./nav";

/** Seven gentle survey contours, twice the header's width so the drift can loop seamlessly. */
const CONTOURS = Array.from({ length: 7 }, (_, k) => {
  const y = 12 + k * 11,
    a = 6 + k * 1.4;
  let d = `M0 ${y}`;
  for (let x = 0; x <= 2880; x += 120) d += ` Q ${x + 60} ${y + ((x / 120 + k) % 2 ? a : -a)} ${x + 120} ${y}`;
  return d;
});

function TopLink({ item }: { item: NavItem }) {
  const active = tabIsActive(item, useLocation().pathname);
  const t = useT();
  return (
    <Link
      to={item.to}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 shrink-0 items-center whitespace-nowrap px-2.5 text-[14.5px] xl:px-3 xl:text-[15px] transition-colors duration-150 ${
        active ? "font-semibold text-ink shadow-[inset_0_-2px_0_var(--accent)]" : "rounded-control font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"
      }`}
    >
      {t.nav[item.to] ?? item.label}
    </Link>
  );
}

/** 追踪: a bookmark with its name, filled while its page is open, and how many of the tracked events have moved. */
function TrackingLink() {
  const active = tabIsActive(TRACKING, useLocation().pathname);
  const locale = useLocale(),
    t = useT();
  return (
    <Link
      to={TRACKING.to}
      aria-current={active ? "page" : undefined}
      data-saved-link=""
      className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[14.5px] xl:text-[15px] ${active ? "bg-accent-soft font-semibold text-accent" : "font-medium text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
    >
      <IconBookmark size={18} filled={active} />
      {/* The English row is full on a narrow desktop: the bookmark stands alone there. */}
      <span className={locale === "en" ? "max-xl:sr-only" : ""}>{t.nav[TRACKING.to] ?? TRACKING.label}</span>
      <ChangesMark className="min-w-5 px-1.5 text-[13px] leading-5" />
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
            {CONTENT_NAV.map((item) => (
              <TopLink key={item.to} item={item} />
            ))}
          </div>
        </nav>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="mr-1 flex">
            <HeaderSearch />
          </span>
          <TrackingLink />
          <MoreMenu />
        </div>
      </div>
    </header>
  );
}
