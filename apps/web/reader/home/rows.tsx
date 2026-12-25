// The home page's list (TASK-1043): the picks as one row per event, by day, the highest score of a day first. A row says
// what happened, who says so and what is stated to come, and leads to that report; its guide, the reason it was picked,
// the event it belongs to and its other reports open in place. The rules are in model.ts, what is loaded and what the
// reader has opened in list.ts.
import { memo, type ReactNode, useLayoutEffect, useRef } from "react";
import { beijingDate, beijingTime } from "@amp/contracts/time";
import { useEntrance } from "../../app/lib/hydration.ts";
import { markRead } from "../../app/lib/local-state.ts";
import { type Card, categoryName, dayOnly, foldsReports, soleCredit } from "../feed/card.tsx";
import { type GroupFilters, GroupSources } from "../feed/groups.tsx";
import { PostMedia, QuotedPost } from "../feed/post.tsx";
import { fill } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { Attribution } from "../item/parts.tsx";
import { PostAuthor } from "../item/post.tsx";
import { spanLabel } from "../lib/dates.ts";
import { outletName } from "../lib/outlet.ts";
import { openTo } from "../lib/motion.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Fold, OpenRow, ROW_CARD, ROWS } from "../parts/list.tsx";
import { useMore } from "../parts/more.tsx";
import { Swap } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { SECTION } from "../story/sections.ts";
import { ROW_LINK } from "./coming.tsx";
import { KeepRow } from "./keep.tsx";
import type { Picks } from "./list.ts";
import { type Block, countsOf, type EventLine, eventName, progressOf, type Row, reportsUnder, rowKey } from "./model.ts";
import { copyOf, useHomeView } from "./view.tsx";

/** A day opens with this many rows; one more than that is not worth a button. */
const DAY_ROWS = 10;

/** Opening an event's own page reads every pick of it on the list. */
export const readRow = (row: Pick<Row, "cards">) => () => {
  for (const card of row.cards) markRead(card.item.id);
};

/** What the page's guards and its way back know a row by: withdrawals ask about every report under it. */
export const rowMarks = (row: Row) => ({
  "data-card-key": rowKey(row),
  "data-item-id": row.top.item.id,
  "data-member-ids": JSON.stringify(reportsUnder(row)),
});

/** `first`: the first score on the page says whose it is. */
export function Score({ score, first = false }: { score: number; first?: boolean }) {
  const { words, item } = useHomeView();
  const text = (Math.round(score * 10) / 10).toFixed(1);
  return (
    <li className="num" title={fill(item.scoreTitle, { text })}>
      {first ? words.aiScore(text) : words.score(text)}
    </li>
  );
}

/** When, who says so, what about, and how it scored. A long name gives way first, but keeps room for a word: past that the line breaks. */
function Facts({ row, line, read }: { row: Row; line: EventLine | undefined; read: boolean }) {
  const { words, feed, locale } = useHomeView();
  const { item, anchor_at } = row.top;
  const { outlets, reports } = countsOf(row, line);
  return (
    <ul className="ev-facts mt-[3px] text-[13px] leading-[18px] text-ink-4 max-lg:whitespace-nowrap">
      {!dayOnly(row.top) && (
        <li className="num" title={feed.siteTimeline}>
          <time dateTime={anchor_at}>{beijingTime(anchor_at)}</time>
        </li>
      )}
      <li className={`min-w-0 max-w-max grow ${outlets > 1 ? "basis-[10.5em]" : "basis-[6.5em]"}`}>
        <span className="flex">
          <span className="truncate">{outletName(item.publisher_name)}</span>
          {outlets > 1 && <span className="num whitespace-pre">{words.others(outlets - 1)}</span>}
        </span>
      </li>
      {reports > 1 && <li className="num hidden lg:block">{words.reports(reports)}</li>}
      {item.category && <li className="hidden lg:block">{categoryName(item.category.code, item.category.label, locale)}</li>}
      {item.score !== null && <Score score={item.score} />}
      {read && <li>{words.read}</li>}
    </ul>
  );
}

interface Line {
  key: string;
  to: string;
  onFollow: () => void;
  title: string;
  lang: "zh-CN" | undefined;
  note: string;
}
/** Something an open row lists under its own text: what it is, and lines that each lead on. */
function Lines({ name, lines }: { name: string; lines: Line[] }) {
  return (
    <div className="mt-3 border-t border-line-soft pt-3">
      <p className="num text-[13px] font-semibold leading-[18px] text-ink-3">{name}</p>
      <ul>
        {lines.map(({ key, to, onFollow, title, lang, note }) => (
          <li key={key}>
            <IntentLink to={to} onClick={onFollow} className={`${ROW_LINK} block text-pretty py-2 text-[15px] leading-[22px] text-ink hover:text-accent`}>
              <span lang={lang}>{title}</span>
              <span className="num mt-0.5 block text-[13px] leading-[18px] text-ink-4">{note}</span>
            </IntentLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The event the report belongs to: what it is called, which is what the tracking page calls it too; which step the report
 * is, the newest one when there is a later, and the one before; and the way to all of it.
 */
function Event({ row, line }: { row: Row; line: EventLine | undefined }) {
  const { words, contentLang, to, dayName } = useHomeView();
  if (!row.event) return null;
  const name = line?.title ?? eventName(row.top);
  const { title } = row.top.item;
  const progress = progressOf(row.top);
  const page = to(`/story/${row.event}`);
  const told = [
    progress?.latest && { ...progress.latest, what: words.latestStep },
    progress?.previous && { ...progress.previous, what: words.previousStep },
  ].filter((one) => one != null);
  return (
    <section className="mt-3 border-t border-line-soft pt-3">
      <p className="num text-[13px] font-semibold leading-[18px] text-ink-3">
        {words.ofEvent}
        {progress && progress.steps > 1 && ` · ${progress.step === null ? words.steps(progress.steps) : words.stepOf(progress.step, progress.steps)}`}
      </p>
      {name && name !== title && (
        <p lang={contentLang} className="mt-1 text-pretty text-[17px] font-semibold leading-[25px] text-ink">
          {name}
        </p>
      )}
      {told.length > 0 && (
        <dl className="mt-1.5 grid gap-y-1.5 lg:grid-cols-[max-content_minmax(0,1fr)] lg:gap-x-4 lg:gap-y-1">
          {told.map(({ what, title: step, at }) => (
            <div key={what} className="lg:contents">
              <dt className="num text-[13px] leading-[18px] text-ink-4 lg:leading-[22px]">
                {what} · {dayName(beijingDate(at))}
              </dt>
              <dd lang={contentLang} className="text-pretty text-[15px] leading-[22px] text-ink-2">
                {step}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <div className="mt-0.5 flex flex-wrap items-center gap-x-[22px]">
        <IntentLink to={page} onClick={readRow(row)} className={TEXT_BUTTON}>
          {words.unfold} <Icon name="arrowRight" size={16} />
        </IntentLink>
        <KeepRow event={row.event} report={row.top.item.id} place={line?.place} />
        {progress && progress.background > 0 && (
          <IntentLink to={`${page}#${SECTION.background}`} onClick={readRow(row)} className={TEXT_BUTTON}>
            {words.background(progress.background)} <Icon name="chevronRight" size={16} />
          </IntentLink>
        )}
      </div>
    </section>
  );
}

const ALSO_SHOWN = 5;
/** The event's other picks on the list, which its one row would otherwise hide. */
function AlsoPicked({ cards }: { cards: Card[] }) {
  const { words, english, to, dayName } = useHomeView();
  if (!cards.length) return null;
  return (
    <Lines
      name={words.alsoPicked}
      lines={cards.slice(0, ALSO_SHOWN).map((card) => ({
        ...copyOf(card.item, english),
        key: card.key,
        to: to(`/items/${card.item.id}`),
        onFollow: () => markRead(card.item.id),
        note: `${dayName(beijingDate(card.anchor_at))} · ${outletName(card.item.publisher_name)}`,
      }))}
    />
  );
}

/** What opens under a row: enough to know whether to read on, without leaving the list. */
function Detail({ row, line, quoted, filters }: { row: Row; line: EventLine | undefined; quoted: QuotedText | null; filters: GroupFilters }) {
  const { words, feed, item: iw, english, contentLang, locale, to } = useHomeView();
  const { item } = row.top,
    { guide, lang } = copyOf(item, english),
    post = item.social_post,
    href = to(`/items/${item.id}`),
    source = soleCredit(item);
  return (
    <>
      {post && <PostAuthor post={post} words={iw} />}
      {guide && (
        <p lang={lang} className="max-w-[44em] text-[17px] leading-7 text-ink-2">
          {guide}
        </p>
      )}
      {post && <PostMedia media={post.media} href={href} words={feed} itemWords={iw} />}
      {post?.quoted && <QuotedPost quoted={post.quoted} text={quoted} words={feed} />}
      {item.reason && (
        <p className="mt-2.5 max-w-[50em] text-[15px] leading-6 text-note">
          {words.reason}
          <span lang={contentLang}>{item.reason}</span>
        </p>
      )}
      {!source && item.attribution && (
        <Attribution
          value={{
            publishers: item.attribution.publishers,
            license: item.attribution.license,
            notice: item.attribution.notice,
            legalUrl: item.attribution.legal_url,
          }}
          words={iw}
        />
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-[22px]">
        <IntentLink to={href} onClick={() => markRead(item.id)} className={TEXT_BUTTON}>
          {words.readThis} <Icon name="arrowRight" size={16} />
        </IntentLink>
        {!row.event && <KeepRow event={null} report={item.id} />}
        {source && (
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 min-w-0 items-center gap-1 text-[15px] text-ink-3 hover:text-ink"
          >
            <span className="truncate">{outletName(item.publisher_name)}</span> <Icon name="external" size={15} className="shrink-0" />
          </a>
        )}
      </div>
      {foldsReports(row.top) && <GroupSources card={row.top} filters={filters} roomy said={words.alsoReported} words={feed} locale={locale} />}
      <Event row={row} line={line} />
      <AlsoPicked cards={row.cards.filter((card) => card !== row.top)} />
    </>
  );
}

const PickRow = memo(function PickRow({
  row,
  place,
  line,
  quoted,
  filters,
  read,
  open,
  onToggle,
}: {
  row: Row;
  place: number;
  line: EventLine | undefined;
  quoted: QuotedText | null;
  filters: GroupFilters;
  read: boolean;
  open: boolean;
  onToggle: (key: string) => void;
}) {
  const { words, english, to, today } = useHomeView();
  const { title, lang } = copyOf(row.top.item, english);
  return (
    // Its own ground, with the card's corners, goes with it when it leaves the card.
    <li {...rowMarks(row)} data-glide={rowKey(row)} className="bg-surface first:rounded-t-panel last:rounded-b-panel">
      <OpenRow
        place={place}
        title={title}
        lang={lang}
        to={to(`/items/${row.top.item.id}`)}
        onFollow={() => markRead(row.top.item.id)}
        read={read}
        facts={<Facts row={row} line={line} read={read} />}
        next={line?.next?.day && words.next(spanLabel(line.next.day, today, english))}
        open={open}
        onToggle={() => onToggle(rowKey(row))}
        toggleLabel={words.brief(title)}
      >
        <Detail row={row} line={line} quoted={quoted} filters={filters} />
      </OpenRow>
    </li>
  );
});

/**
 * The card closes round the rows that stay, and opens for those that come, as they go to their places (lib/motion.ts
 * `track`); what follows it on the page goes along.
 */
function useRoom(rows: string) {
  const card = useRef<HTMLDivElement>(null);
  const moving = useRef<Animation>(null);
  const drawn = useRef(rows);
  // Asked while the last rows still stand there.
  const before = (drawn.current !== rows && card.current?.offsetHeight) || 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `before` is only known in the render that brings other rows.
  useLayoutEffect(() => {
    drawn.current = rows;
    if (!before) return;
    moving.current?.cancel();
    moving.current = openTo(card.current!, before, card.current!.offsetHeight);
  }, [rows]);
  return card;
}

/** The rows of a day in one card. */
function Rows({ block: { day, rows }, picks, filters, isRead }: { block: Block; picks: Picks; filters: GroupFilters; isRead: (row: Row) => boolean }) {
  const { words } = useHomeView();
  const { choices, events, quotes } = picks;
  const card = useRoom(rows.map(({ row }) => rowKey(row)).join());
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: `day|${day}`,
    total: rows.length,
    first: DAY_ROWS,
    say: words.more,
    className: "!my-0 px-4",
  });
  return (
    <div ref={card} className={ROW_CARD}>
      <ol ref={list} className={ROWS}>
        {rows.slice(0, shown).map(({ row, place }) => {
          const key = rowKey(row);
          return (
            <PickRow
              key={key}
              row={row}
              place={place}
              line={row.event ? events.lines[row.event] : undefined}
              quoted={quotes[row.top.item.id] ?? null}
              filters={filters}
              read={isRead(row)}
              open={choices.open.includes(key)}
              onToggle={picks.toggleRow}
            />
          );
        })}
      </ol>
      {more && <div className="flex justify-center border-t border-line-soft p-1">{more}</div>}
    </div>
  );
}

/** A count in words, whose figure turns to its new value. */
export function Counted({ n, say }: { n: number; say: (n: number) => string }) {
  const [before, after] = say(n).split(String(n));
  return (
    <>
      {before}
      <Swap id={n} roll>
        {n}
      </Swap>
      {after}
    </>
  );
}

/** `room`: the switch that leaves out what was read stands beside this day's name. */
export function DayBlock({ title, note, room, ...rows }: { title: ReactNode; note: ReactNode; room: boolean } & Parameters<typeof Rows>[0]) {
  const { block, picks } = rows;
  // A page that was waited for comes in as a whole.
  const came = useEntrance();
  return (
    <div className={came ? "fade-in" : undefined}>
      <Fold title={title} note={note} room={room} open={!picks.choices.collapsed.includes(block.day)} onToggle={() => picks.toggleDay(block.day)}>
        <Rows {...rows} />
      </Fold>
    </div>
  );
}

/** Three dots that pulse in turn, in the current colour. */
function LoadingDots() {
  return (
    <span aria-hidden="true" className="inline-flex items-center gap-1 text-accent">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block size-[5px] rounded-full bg-current"
          style={{ animation: "dot-pulse 1.05s ease-in-out infinite", animationDelay: `${i * 0.16}s` }}
        />
      ))}
    </span>
  );
}

/** The foot of the list, always as tall: one button that loads what is older, says that it does, and tries again; or the end. */
export function ListEnd({ picks: { cards, more, loading, failed, loadMore } }: { picks: Picks }) {
  const { words } = useHomeView();
  if (!cards.length) return null;
  const state = loading ? "loading" : failed ? "failed" : "more";
  return (
    <div data-glide="end" className="relative flex h-[60px] items-center justify-center text-[15px] leading-5" aria-live="polite">
      {more ? (
        <>
          {/* Above the button, which stays where it was pressed. */}
          {state === "failed" && (
            <p className="fade-in absolute inset-x-0 bottom-full text-center text-[13px] leading-[18px] text-ink-3">{words.olderFailed}</p>
          )}
          <button
            type="button"
            aria-busy={loading}
            onClick={loadMore}
            className="press inline-flex min-h-11 shrink-0 items-center rounded-full bg-surface px-5 font-semibold text-ink shadow-[var(--shadow-card)] hover:text-accent noscript:hidden"
          >
            <Swap id={state}>
              {state === "loading" ? (
                <span className="inline-flex items-center gap-2.5 text-ink-3">
                  <LoadingDots /> {words.loading}
                </span>
              ) : state === "failed" ? (
                words.retry
              ) : (
                words.loadMore
              )}
            </Swap>
          </button>
        </>
      ) : (
        <p className="fade-in text-[13px] leading-[18px] text-ink-4">{words.end}</p>
      )}
    </div>
  );
}
