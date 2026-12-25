// Turning the pages of a list. A file of its own: a list of other things than news need not load the news' cards.
import { type RefObject, useLayoutEffect, useRef } from "react";
import { useNavigate, useNavigationType } from "react-router";
import type { FeedWords } from "../feed/words.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { useAsked } from "../lib/asked.ts";
import { Icon } from "../shell/icons.tsx";
import { Link } from "./link.tsx";

/** Few enough pages to turn to any of them by its number, or by a couple of turns. */
const FEW_PAGES = 7;

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends and, where there are many, a jump field.
 * `href` gives Chinese site paths. With `list` another page opens where that begins, not at the head of the page again;
 * the first page is the start of it all.
 */
export function Pagination({
  page,
  pageCount,
  href,
  list,
  words,
  locale,
}: {
  page: number;
  pageCount: number;
  href: (p: number) => string;
  list?: RefObject<HTMLElement | null>;
  words: FeedWords;
  locale: Locale;
}) {
  const navigate = useNavigate();
  const how = useNavigationType();
  const { params, pending } = useAsked();
  const last = useRef(page);
  useLayoutEffect(() => {
    if (last.current === page) return;
    last.current = page;
    if (page > 1 && how !== "POP") list?.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [page, how, list]);
  if (pageCount <= 1) return null;
  const inPlace = (p: number) => !!list && p > 1;
  /** The page that was pressed is the one that is marked. */
  const shown = pending ? Number(params.get("page") ?? 1) : page;
  const to = (p: number) => localizedPath(href(p), locale);
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex h-11 min-w-11 items-center justify-center rounded-full px-2.5 press lg:h-9 lg:min-w-9";
  return (
    <nav aria-label={words.pagination} className="mt-6 flex flex-wrap items-center justify-center gap-1 text-[15px]">
      {page > 1 && (
        <Link
          to={to(page - 1)}
          preventScrollReset={inPlace(page - 1)}
          className={`${btn} border border-line-strong bg-surface px-3 text-ink-3 hover:border-ink-4 hover:text-ink`}
        >
          {words.prevPage}
        </Link>
      )}
      {pages.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <Link
            to={to(p)}
            preventScrollReset={inPlace(p)}
            aria-current={p === shown ? "page" : undefined}
            className={`num ${btn} ${p === shown ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </Link>
        </span>
      ))}
      {page < pageCount && (
        <Link
          to={to(page + 1)}
          preventScrollReset={inPlace(page + 1)}
          className={`${btn} gap-0.5 border border-line-strong bg-surface px-3 text-ink-3 hover:border-ink-4 hover:text-ink`}
        >
          {words.nextPage} <Icon name="chevronRight" size={14} />
        </Link>
      )}
      {pageCount > FEW_PAGES && (
        <form
          className="ml-2 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("jump"));
            if (!Number.isFinite(value)) return;
            const p = Math.max(1, Math.min(pageCount, Math.floor(value)));
            void navigate(to(p), { preventScrollReset: inPlace(p) });
          }}
        >
          <label>
            {words.jumpTo}{" "}
            <input
              name="jump"
              type="number"
              min="1"
              required
              defaultValue={page}
              key={page}
              aria-label={words.jumpLabel}
              className="num h-11 w-16 rounded-control border border-line bg-surface px-2 text-[16px] lg:h-9 lg:text-[15px]"
            />{" "}
            {words.page}
          </label>
          <button type="submit" className={`${btn} border border-line`}>
            {words.go}
          </button>
        </form>
      )}
    </nav>
  );
}
