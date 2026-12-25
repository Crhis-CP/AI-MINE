// A page of news cards by Beijing day (TASK-0906): a time rail with cards on a wide screen, dated rows under grey day bars
// on a phone. Its numbered pages are in parts/pagination.tsx.
import { type ReactNode, useMemo, useRef } from "react";
import { monthDay } from "@amp/contracts/time";
import { beijingDate, beijingTime, dateFormatFor, NO_TIME } from "../../shared/format.ts";
import type { QuotedText } from "../item/body.ts";
import type { CardWords } from "../item/card-words.ts";
import type { Locale } from "../i18n/locale.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { holdPlace } from "../lib/hold-place.ts";
import { Collapse } from "../parts/motion.tsx";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { type Card, dayOnly, FeedCard } from "./card.tsx";
import type { GroupFilters } from "./groups.tsx";
import type { FeedWords } from "./words.ts";

export { Pagination } from "../parts/pagination.tsx";

/** A day over its cards. Its name stays at the top of the screen while they go by, and folds them away when pressed. */
function Day({
  id,
  day,
  today,
  count,
  children,
  words,
  locale,
}: {
  id: string;
  day: string;
  today: string;
  count: number | null;
  children: ReactNode;
  words: FeedWords;
  locale: Locale;
}) {
  const [folded, setFolded] = useEntryState(`day ${id}`, false);
  const past = useRef(0);
  const date = locale === "en" ? dateFormatFor(true).monthDay(day) : monthDay(day, today);
  const weekday = words.weekdays.split(",")[new Date(`${day}T12:00:00Z`).getUTCDay()];
  return (
    <section aria-label={day}>
      <div data-glide={`day ${id}`} className="sticky top-[var(--phone-bar-offset,0px)] z-20 -mx-4 bg-daybar px-4 lg:mx-0 lg:bg-bg lg:px-0">
        <button
          type="button"
          onClick={(event) => {
            if (!folded) past.current = holdPlace(event.currentTarget.parentElement!);
            setFolded(!folded);
          }}
          aria-expanded={!folded}
          aria-label={`${folded ? words.expand : words.collapse}${date}`}
          className="flex h-11 w-full items-center gap-2 text-left text-[15px] text-ink-4 lg:w-auto lg:gap-2.5"
        >
          <span className="num text-[17px] font-bold text-ink">{day === today ? words.today : date}</span>
          {day === today && <span className="num">{date}</span>}
          <span>{weekday}</span>
          {count !== null && (
            <span className="ml-auto lg:ml-0">
              <span className="num">{count}</span> {count === 1 ? words.item : words.items}
            </span>
          )}
          <Icon name="chevronDown" size={16} className={`turn noscript:hidden ${count === null ? "ml-auto lg:ml-0" : ""} ${folded ? "-rotate-90" : ""}`} />
        </button>
      </div>
      <Collapse open={!folded} past={past}>
        {children}
      </Collapse>
    </section>
  );
}

/** One dated slot: the time, the rail (desktop) and the card; the rail runs from this node's centre to the next one's. */
function TimelineSlot({ card, children, words }: { card: Card; children: ReactNode; words: FeedWords }) {
  const at = card.anchor_at;
  const dateOnly = dayOnly(card);
  return (
    <li
      data-glide={card.item.id}
      className="group/slot grid grid-cols-[minmax(0,1fr)] border-b border-line-soft last:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:pb-3 lg:last:pb-0"
    >
      <time
        dateTime={dateOnly ? beijingDate(at) : at}
        title={dateOnly ? words.dateArchive : words.siteTimeline}
        className="mono hidden pt-[17px] text-[13px] font-semibold leading-6 text-ink-3 lg:block"
      >
        {dateOnly ? NO_TIME : beijingTime(at)}
      </time>
      <span aria-hidden="true" className="relative hidden lg:block">
        <span className="absolute -bottom-[41px] left-[10.5px] top-[29px] w-px bg-line-strong group-last/slot:hidden" />
        <span className="absolute left-[7.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] turn group-hover/slot:scale-[1.15]" />
      </span>
      {children}
    </li>
  );
}

/** A page of cards by Beijing day; a day the reader folded is still folded on the way back to the page. */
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
  itemWords: CardWords;
  locale: Locale;
}) {
  const held = useHeldItems();
  const today = beijingDate(Date.now());
  const days = useMemo(() => {
    const out: Array<{ id: string; day: string; cards: Card[] }> = [];
    for (const card of cards) {
      if (held && !held.has(card.item.id)) continue;
      const day = beijingDate(card.anchor_at);
      const last = out.at(-1);
      if (last?.day === day) last.cards.push(card);
      // By how well they match, the cards of a day need not stand together.
      else out.push({ id: `${day} ${out.filter((one) => one.day === day).length}`, day, cards: [card] });
    }
    return out;
  }, [cards, held]);
  return (
    <div>
      {days.map(({ id, day, cards: list }) => (
        <Day key={id} id={id} day={day} today={today} count={day === today ? todayCount : list.length} words={words} locale={locale}>
          <ol className="lg:pt-1">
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
        </Day>
      ))}
    </div>
  );
}
