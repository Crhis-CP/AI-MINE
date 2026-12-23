// A page of news cards grouped by Beijing day (TASK-0906), the old list's markup and words (app/features/feed/DayList.tsx,
// Timeline.tsx DayHeader and TimelineSlot): a time rail with cards on desktop, dated rows under grey day bars on
// phones; numbered pages below.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { monthDay } from "@amp/contracts/time";
import { beijingDate, beijingTime, beijingWeekday, NO_TIME } from "../../app/lib/format.ts";
import type { QuotedText } from "../item/body.ts";
import type { ItemWords } from "../item/words.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { holdPlace } from "../lib/hold-place.ts";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { type Card, dayOnly, FeedCard } from "./card.tsx";
import type { GroupFilters } from "./groups.tsx";
import type { FeedWords } from "./words.ts";

/** Sticky day header: a quiet row on desktop, a grey full-width bar on phones. */
export function DayHeader({
  day,
  today,
  count,
  collapsed,
  onToggle,
  aside,
  words,
  locale,
}: {
  day: string;
  today: string;
  count: number | null;
  collapsed?: boolean;
  onToggle?: () => void;
  aside?: ReactNode;
  words: FeedWords;
  locale: Locale;
}) {
  const english = locale === "en";
  const noon = new Date(`${day}T12:00:00+08:00`);
  const date = english ? new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "Asia/Shanghai" }).format(noon) : monthDay(day, today);
  const weekday = english ? new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "Asia/Shanghai" }).format(noon) : beijingWeekday(day);
  const short = words.weekdays.split(",")[noon.getUTCDay()] ?? "";
  const phoneRow = (
    <>
      <span className="text-[15px] font-bold text-ink">{day === today ? words.today : date}</span>
      {day === today && <span className="text-[13.5px] text-ink-4">{date}</span>}
      <span className="text-[13.5px] text-ink-4">{short}</span>
      <span className="ml-auto flex items-center gap-1 text-[13.5px] text-ink-4">
        {count !== null && (
          <span>
            <span className="num">{count}</span> {words.items}
          </span>
        )}
        {onToggle && <Icon name="chevronDown" size={14} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />}
      </span>
    </>
  );
  const bar = useRef<HTMLDivElement>(null);
  const press = () => {
    if (!collapsed) holdPlace(bar.current!);
    onToggle?.();
  };
  return (
    <div ref={bar} className="sticky top-[var(--phone-bar-offset,0px)] z-20 -mx-4 bg-daybar px-4 lg:mx-0 lg:bg-bg lg:px-0">
      {onToggle ? (
        <button
          type="button"
          onClick={press}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? words.expand : words.collapse}${date}`}
          className="flex h-11 w-full items-center gap-2 text-left lg:hidden"
        >
          {phoneRow}
        </button>
      ) : (
        <div className="flex h-9 items-center gap-2 lg:hidden">{phoneRow}</div>
      )}
      <div className="hidden h-11 items-center gap-3 lg:flex">
        {onToggle ? (
          <button type="button" onClick={press} aria-expanded={!collapsed} className="whitespace-nowrap text-left text-[18px] font-semibold leading-6 text-ink">
            {date}
          </button>
        ) : (
          <time dateTime={day} className="whitespace-nowrap text-[18px] font-semibold leading-6 text-ink">
            {date}
          </time>
        )}
        {onToggle && (
          <button
            type="button"
            onClick={press}
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? words.expand : words.collapse}${date}`}
            className="grid size-6 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
          >
            <Icon name="chevronDown" size={14} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />
          </button>
        )}
        <span className="text-[14px] text-ink-4">
          {weekday}
          {count !== null && (
            <>
              {" "}
              · <span className="num">{count}</span> {words.items}
            </>
          )}
        </span>
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
    </div>
  );
}

/** One dated slot: the time, the rail (desktop) and the card; the rail runs from this node's centre to the next one's. */
export function TimelineSlot({
  card,
  children,
  fresh = false,
  delay = 0,
  dataKey,
  words,
}: {
  card: Card;
  children: ReactNode;
  fresh?: boolean;
  delay?: number;
  /** The card's key on the timeline, where its place is saved by it. */
  dataKey?: string;
  words: FeedWords;
}) {
  const at = card.anchor_at;
  const dateOnly = dayOnly(card);
  return (
    <li
      data-card-key={dataKey}
      className={`group/slot grid grid-cols-[minmax(0,1fr)] border-b border-line-soft py-3.5 last:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:py-0 lg:pb-3 lg:last:pb-0 ${fresh ? "animate-fade-up" : ""}`}
      style={fresh ? { animationDelay: `${delay}ms` } : undefined}
    >
      <time
        dateTime={dateOnly ? beijingDate(at) : at}
        title={dateOnly ? words.dateArchive : words.siteTimeline}
        className="mono hidden text-ink-4 lg:block lg:pt-[17px] lg:text-[13.5px] lg:font-semibold lg:leading-6 lg:text-ink-3"
      >
        {dateOnly ? NO_TIME : beijingTime(at)}
      </time>
      <span aria-hidden="true" className="relative hidden lg:block">
        <span className="absolute -bottom-[41px] left-[10.5px] top-[29px] w-px bg-line-strong group-last/slot:hidden" />
        <span className="absolute left-[7.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] transition-transform duration-300 group-hover/slot:scale-[1.15]" />
      </span>
      {children}
    </li>
  );
}

/** A page of cards by Beijing day; a reader can fold a day, which this tab remembers for the address. */
export function DayList({
  cards,
  quoted,
  filters,
  todayCount = null,
  showTags = true,
  words,
  itemWords,
  locale,
}: {
  cards: Card[];
  quoted: Record<string, QuotedText>;
  filters?: GroupFilters;
  todayCount?: number | null;
  showTags?: boolean;
  words: FeedWords;
  itemWords: ItemWords;
  locale: Locale;
}) {
  const held = useHeldItems();
  const today = beijingDate(Date.now());
  const location = useLocation();
  const foldKey = `amp:day-fold:${location.pathname}${location.search}`;
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(foldKey) ?? "[]");
      setCollapsed(Array.isArray(saved) ? saved.filter((v) => typeof v === "string") : []);
    } catch {
      setCollapsed([]);
    }
  }, [foldKey]);
  const toggleDay = (day: string) =>
    setCollapsed((prev) => {
      const next = prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day];
      try {
        sessionStorage.setItem(foldKey, JSON.stringify(next));
      } catch {
        /* Folding still works for this view. */
      }
      return next;
    });
  const days = useMemo(() => {
    const out: Array<{ day: string; cards: Card[] }> = [];
    for (const card of cards) {
      if (held && !held.has(card.item.id)) continue;
      const d = beijingDate(card.anchor_at);
      const last = out[out.length - 1];
      if (last && last.day === d) last.cards.push(card);
      else out.push({ day: d, cards: [card] });
    }
    return out;
  }, [cards, held]);
  return (
    <div>
      {days.map(({ day, cards: list }) => (
        <section key={day} aria-label={day}>
          <DayHeader
            day={day}
            today={today}
            count={day === today ? todayCount : list.length}
            collapsed={collapsed.includes(day)}
            onToggle={() => toggleDay(day)}
            words={words}
            locale={locale}
          />
          <ol className="lg:pt-1" hidden={collapsed.includes(day)}>
            {list.map((card) => (
              <TimelineSlot key={card.item.id} card={card} words={words}>
                <FeedCard
                  card={card}
                  quoted={quoted[card.item.id] ?? null}
                  filters={filters}
                  showTags={showTags}
                  words={words}
                  itemWords={itemWords}
                  locale={locale}
                />
              </TimelineSlot>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** Few enough pages to turn to any of them by its number, or by a couple of turns. */
const FEW_PAGES = 7;

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends and, where there are many, a jump field.
 * `href` gives Chinese site paths.
 */
export function Pagination({
  page,
  pageCount,
  href,
  words,
  locale,
}: {
  page: number;
  pageCount: number;
  href: (p: number) => string;
  words: FeedWords;
  locale: Locale;
}) {
  const navigate = useNavigate();
  if (pageCount <= 1) return null;
  const to = (p: number) => localizedPath(href(p), locale);
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex h-11 min-w-11 items-center justify-center rounded-full px-2.5 text-[15px] transition-colors lg:h-9 lg:min-w-9";
  return (
    <nav aria-label={words.pagination} className="mt-6 flex flex-wrap items-center justify-center gap-1">
      {page > 1 && (
        <Link to={to(page - 1)} className={`${btn} border border-line-strong bg-surface px-3 text-ink-3 hover:border-ink-4 hover:text-ink`}>
          {words.prevPage}
        </Link>
      )}
      {pages.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <Link
            to={to(p)}
            aria-current={p === page ? "page" : undefined}
            className={`num ${btn} ${p === page ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </Link>
        </span>
      ))}
      {page < pageCount && (
        <Link to={to(page + 1)} className={`${btn} gap-0.5 border border-line-strong bg-surface px-3 text-ink-3 hover:border-ink-4 hover:text-ink`}>
          {words.nextPage} <Icon name="chevronRight" size={14} />
        </Link>
      )}
      {pageCount > FEW_PAGES && (
        <form
          className="ml-2 flex items-center gap-2 text-[15px]"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("jump"));
            if (Number.isFinite(value)) navigate(to(Math.max(1, Math.min(pageCount, Math.floor(value)))));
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
              className="h-11 w-16 rounded-control border border-line bg-surface px-2 lg:h-9"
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
