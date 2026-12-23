// The tracking board (TASK-1043): the events, laws and sets of rules (TASK-1071) the reader tracks, in four columns by
// what they ask of them — what has moved since they last looked, what is due within thirty days, what is still open, and
// what they are done with. On a phone the columns stand one under another. What changed is worked out in this browser
// (app/lib/tracking.ts).
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";
import { beijingDate } from "@amp/contracts/time";
import { removeStar, type SaveResult, toggleStar, useStarred } from "../../app/lib/local-state.ts";
import { setDone, type TrackedRef, tracksOf, useTracking } from "../../app/lib/tracking.ts";
import { isLaw, type TrackedLaw, type TrackedThing } from "../../app/lib/tracking-check.ts";
import { placeOf } from "../../app/lib/tracking-progress.ts";
import { type Locale, localizedPath } from "../i18n/locale.ts";
import { lawPath, ruleSetPath } from "../laws/address.ts";
import { hold } from "../lib/held.ts";
import { placeName } from "../laws/model.ts";
import { dayLabel, daysBetween, periodLabel, spanLabel, type Upcoming } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { BANNER_BUTTON, Banner } from "../parts/banner.tsx";
import { StateDot } from "../parts/beads.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Countdown } from "../parts/dates.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { SECTION } from "../story/sections.ts";
import { DUE_DAYS, deviceMoment, dueAmong, headline, LANES, type Lane, lanes, matches, type Tracked, trackedThings } from "./model.ts";
import { useTrackedReading } from "./reads.ts";
import { type TrackingWords, trackingWords } from "./words.ts";
import "../styles/board.css";

/** Cards a column shows before “再看 N 件”, and how many more a press brings. */
const SHOWN = 5;
const MORE = 20;
/** With this many a reader looks for one by name. */
export const FIND_FROM = 13;
/** With this many a phone says first how many each column holds, and goes to it. */
const OVERVIEW_FROM = 3;

/** "今天 09:12", "昨天", "12月21日": a moment on this device, by its own calendar. */
function whenHere(iso: string, words: TrackingWords, english: boolean): string {
  const at = deviceMoment(iso),
    today = deviceMoment(new Date().toISOString()).day;
  const ago = daysBetween(at.day, today);
  return ago === 0 ? words.today(at.clock) : ago === 1 ? words.yesterday : words.onDay(dayLabel(at.day, today, english));
}

/** Everything the page and its board show, from what is saved here and what the API says of it. `on`: the board is open. */
export function useBoard(on: boolean) {
  const saved = useStarred();
  // Everything tracked during this visit, as it was first seen: what the reader stops tracking stays in its place, to be
  // taken up again, until the page is left.
  const seen = useRef(new Map<string, TrackedRef>());
  const now = tracksOf(saved);
  for (const ref of now) if (!seen.current.has(ref.id)) seen.current.set(ref.id, ref);
  const refs = [...seen.current.values()];
  const kept = new Set(now.map((ref) => ref.id));
  const reading = useTrackedReading(refs, on);
  const { marks, visit } = useTracking();
  const isKept = (entry: Tracked) => entry.refs.some((ref) => kept.has(ref.id));
  const tracked = trackedThings(refs, reading.found, marks, beijingDate(new Date()));
  const unread = (ids: ReadonlySet<string>) => now.filter((ref) => ids.has(ref.id));
  const says = headline(
    tracked.filter((entry) => entry.lane === "changed" && isKept(entry)),
    visit,
  );
  return {
    /** How many are tracked: each once, also when several saved ones have become one. */
    count: tracked.filter(isKept).length + now.filter((ref) => !reading.found.has(ref.id)).length,
    refs: now,
    tracked,
    isKept,
    says,
    first: reading.first,
    gone: unread(reading.gone),
    failed: unread(reading.failed),
    retry: reading.retry,
  };
}
export type BoardState = ReturnType<typeof useBoard>;

/** The page's headline: what has happened since the reader was last here. */
export function BoardHeadline({ board, locale }: { board: BoardState; locale: Locale }) {
  const words = trackingWords(locale);
  const { says } = board;
  let text = words.title,
    when: string | null = null;
  if (!board.refs.length && !board.tracked.length) text = words.first(0);
  // Nothing could be read: nothing is known about what changed.
  else if (!board.tracked.length && board.failed.length) text = words.title;
  else if (says.kind === "seen") text = words.seen;
  else if (says.kind === "since") {
    when = whenHere(says.before, words, locale === "en");
    text = words.since(when, says.changed);
  } else text = says.kind === "first" ? words.first(says.changed) : words.unseen(says.changed);
  // Chinese breaks between its clauses rather than inside a word, and a day stays on one line.
  return text.split(/(?<=，)/).map((clause) => {
    const [before, after] = when && clause.includes(when) ? clause.split(when) : [clause];
    return (
      <span key={clause} className="inline-block">
        {before}
        {after !== undefined && <span className="whitespace-nowrap">{when}</span>}
        {after}
      </span>
    );
  });
}

/** A small line under a card's text, behind the dot that says whether it goes on. */
function Note({ hollow = false, children }: { hollow?: boolean; children: ReactNode }) {
  return (
    <p className="num mt-2.5 flex gap-2 text-[13px] leading-[18px] text-ink-3 [&+&]:mt-1.5">
      <StateDot hollow={hollow} className="mt-[5px]" />
      <span>{children}</span>
    </p>
  );
}

/** What is stated to come next, and when: a day, or the reports' own words where they name none. */
function NextStep({ next, today, locale, lang }: { next: Upcoming; today: string; locale: Locale; lang: "zh-CN" | undefined }) {
  const words = trackingWords(locale),
    english = locale === "en";
  const when = next.day ? spanLabel(next.day, today, english) : english ? periodLabel(next.when) : next.when;
  return (
    <Note hollow>
      {words.next} {when ?? <span lang={lang}>{next.when}</span>}
      {next.left !== null && next.left <= DUE_DAYS && words.left(next.left)} · <span lang={lang}>{next.what}</span>
    </Note>
  );
}

function CardBody({ entry, today, locale, lang }: { entry: Tracked; today: string; locale: Locale; lang: "zh-CN" | undefined }) {
  const words = trackingWords(locale),
    english = locale === "en";
  const { thing, progress, due, next } = entry;
  if (entry.lane === "done") return <p className="num mt-2 text-[13px] leading-[18px] text-ink-3">{words.doneOn(whenHere(entry.doneAt!, words, english))}</p>;
  if (entry.lane === "soon")
    return (
      <div className="mt-2.5">
        <Countdown {...due!} today={today} locale={locale} lang={lang} />
      </div>
    );
  if (entry.lane === "waiting")
    return (
      <>
        {thing.latest && thing.latest !== thing.title && (
          <p lang={lang} className="mt-2 text-[15px] leading-[22px] text-ink-2">
            {hold(thing.latest)}
          </p>
        )}
        {/* A law with no day ahead waits for nothing. */}
        {next ? <NextStep next={next} today={today} locale={locale} lang={lang} /> : !isLaw(thing) && <Note hollow>{words.noNext}</Note>}
      </>
    );
  const [latest] = progress.steps;
  // It stands where it stood: what is new came late, of a day before that.
  const late = latest !== thing.developments[0];
  return (
    <>
      <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2.5 gap-y-2 rounded-tile bg-accent-softer px-3.5 py-3 text-[15px] leading-[22px]">
        {!late && progress.before && (
          <div className="contents text-ink-3">
            <dt className="font-semibold">{words.before}</dt>
            <dd lang={lang}>{hold(progress.before.title)}</dd>
          </div>
        )}
        <div className="contents font-semibold text-ink">
          <dt className="text-accent-ink">{late ? words.added : words.now}</dt>
          <dd lang={lang}>{hold(latest!.title)}</dd>
        </div>
      </dl>
      <Note>
        {words.steps(progress.steps.length, progress.more)} · {dayLabel(latest!.day, today, english)}
      </Note>
      {next && <NextStep next={next} today={today} locale={locale} lang={lang} />}
    </>
  );
}

interface CardActions {
  onDone: (entry: Tracked) => void;
  onTrack: (entry: Tracked) => void;
}

/** Where it has its page; with a change, where on the page that is. A law's page says it at the top. */
function pathOf(thing: TrackedThing, changed: boolean): string {
  if (isLaw(thing)) return thing.kind === "rule_set" ? ruleSetPath(thing.id) : lawPath(thing.id);
  return `/story/${encodeURIComponent(thing.id)}${changed ? `#${SECTION.timeline}` : ""}`;
}

/** Whose law it is, and what it is called: "阿根廷 · 总统令 749/2024". An event stands without. */
function LawKind({ law, locale, lang }: { law: TrackedLaw; locale: Locale; lang: "zh-CN" | undefined }) {
  // A document without a name readers know it by is called by its title.
  const called = law.kind === "rule_set" ? trackingWords(locale).ruleSet : law.label !== law.title && law.label && <span lang={lang}>{law.label}</span>;
  return (
    <p className="num mb-1 text-[13px] leading-[18px] text-ink-3">
      {placeName(law.place, locale === "en")}
      {called && <> · {called}</>}
    </p>
  );
}

/** One of them: its title leads to it wherever the card is pressed, but for its two buttons; with a change, to what it is. */
function Card({ entry, kept, today, locale, onDone, onTrack }: { entry: Tracked; kept: boolean; today: string; locale: Locale } & CardActions) {
  const words = trackingWords(locale);
  const { thing, lane } = entry;
  const law = isLaw(thing) ? thing : null,
    inEnglish = locale === "en" ? law?.title_en : null;
  const lang = locale === "en" ? "zh-CN" : undefined;
  const track = kept ? words.stop : words.resume;
  const open = lane === "changed" ? words.seeChange : !law ? words.seeTimeline : law.kind === "rule_set" ? words.seeRules : words.seeDocument;
  return (
    <li
      data-tracked={thing.id}
      data-kept={kept}
      style={{ "--card": `card-${thing.id}` } as CSSProperties}
      className={`board-card card group relative px-[18px] pb-2 pt-[18px] transition-shadow hover:shadow-[var(--shadow-card-hover)] ${kept ? "" : "opacity-60"}`}
    >
      {law && <LawKind law={law} locale={locale} lang={lang} />}
      <h3 className={`text-balance text-[17px] leading-[25px] ${lane === "done" ? "font-medium text-ink-3" : "font-semibold text-ink"}`}>
        <Link
          id={`tracked-${thing.id}`}
          to={localizedPath(pathOf(thing, lane === "changed"), locale)}
          lang={inEnglish ? undefined : lang}
          className="outline-none transition-colors after:absolute after:inset-0 after:rounded-card focus-visible:after:outline-2 focus-visible:after:outline-accent group-hover:text-accent"
        >
          {inEnglish ?? hold(thing.title)}
        </Link>
      </h3>
      <CardBody entry={entry} today={today} locale={locale} lang={lang} />
      <div className="mt-2 flex flex-wrap items-center gap-x-[18px]">
        <span aria-hidden="true" className={`${TEXT_BUTTON} group-hover:text-accent-ink`}>
          {open}
        </span>
        {kept ? (
          <button type="button" aria-describedby={`tracked-${thing.id}`} onClick={() => onDone(entry)} className={`${TEXT_BUTTON} relative`}>
            {lane === "done" ? words.putBack : words.markDone}
          </button>
        ) : (
          <span className="text-[13px] leading-[18px] text-ink-3">{words.stopped}</span>
        )}
        <button
          type="button"
          aria-pressed={kept}
          aria-describedby={`tracked-${thing.id}`}
          aria-label={track}
          title={track}
          onClick={() => onTrack(entry)}
          className="press relative -mr-2.5 ml-auto grid size-11 place-items-center rounded-full text-ink-4 transition-colors hover:text-accent"
        >
          <Icon name="bookmark" size={18} filled={kept} />
        </button>
      </div>
    </li>
  );
}

function Column({
  lane,
  entries,
  count,
  also,
  isKept,
  today,
  locale,
  ...actions
}: {
  lane: Lane;
  entries: Tracked[];
  count: number;
  /** What the column says of those that stand in another. */
  also: string | null;
  isKept: (entry: Tracked) => boolean;
  today: string;
  locale: Locale;
} & CardActions) {
  const words = trackingWords(locale);
  const [limit, setLimit] = useEntryState(`column:${lane}`, SHOWN);
  const { list, revealFrom } = useReveal<HTMLOListElement>();
  const rows = entries.slice(0, limit),
    more = Math.min(MORE, entries.length - rows.length);
  return (
    <section aria-labelledby={`board-${lane}`} data-column={lane} data-count={count} className={rows.length > 0 || also ? "" : "max-lg:hidden"}>
      <h2
        id={`board-${lane}`}
        tabIndex={-1}
        className="flex scroll-mt-16 items-baseline gap-2 px-0.5 pb-3 text-[22px] font-bold leading-7 text-ink outline-none lg:text-[17px] lg:leading-6"
      >
        {words.lanes[lane]} <span className="num text-[15px] font-normal text-ink-3">{count}</span>
      </h2>
      {rows.length > 0 ? (
        <ol ref={list} className="grid gap-3.5">
          {rows.map((entry) => (
            <Card key={entry.thing.id} entry={entry} kept={isKept(entry)} today={today} locale={locale} {...actions} />
          ))}
        </ol>
      ) : (
        <p className="rounded-card px-5 py-[18px] text-[15px] leading-[22px] text-ink-3 ring-1 ring-inset ring-line">{also ?? words.none[lane]}</p>
      )}
      {rows.length > 0 && also && <p className="num mt-3.5 px-0.5 text-[13px] leading-[18px] text-ink-3">{also}</p>}
      {more > 0 && (
        <button
          type="button"
          onClick={() => {
            revealFrom(rows.length);
            setLimit(limit + MORE);
          }}
          className={`${TEXT_BUTTON} mt-2 px-0.5`}
        >
          {words.more(more)} <Icon name="chevronDown" size={16} />
        </button>
      )}
    </section>
  );
}

/** What the columns hold, on a phone, where they stand one under another: a press goes to one. */
function Overview({ counts, words }: { counts: Record<Lane, number> | null; words: TrackingWords }) {
  const goTo = (lane: Lane) => {
    const heading = document.getElementById(`board-${lane}`);
    heading?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    heading?.focus({ preventScroll: true });
  };
  return (
    <fieldset aria-label={words.byState} className="mb-7 grid min-w-0 grid-cols-2 gap-2 lg:hidden">
      {LANES.map((lane) => (
        <button
          key={lane}
          type="button"
          disabled={!counts?.[lane]}
          onClick={() => goTo(lane)}
          className={`press flex min-h-[52px] items-center justify-between gap-2 rounded-[14px] bg-bg-sunk px-4 text-left text-[17px] leading-[22px] ${counts?.[lane] ? "font-semibold text-ink" : "text-ink-3"}`}
        >
          {words.lanes[lane]} {counts && <span className="num">{counts[lane]}</span>}
        </button>
      ))}
    </fieldset>
  );
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)] gap-y-8 lg:grid-cols-2 lg:items-start lg:gap-6 xl:grid-cols-4";
const Bar = ({ className }: { className: string }) => <i className={`block rounded-[7px] bg-bg-sunk ${className}`} />;

/** The board while nothing has been read yet. `count`: how many are tracked, once that is known. */
export function BoardWaiting({ count = 0, locale }: { count?: number; locale: Locale }) {
  const words = trackingWords(locale);
  return (
    <div aria-busy="true" data-board-waiting="">
      <p role="status" className="sr-only">
        {words.reading}
      </p>
      {count >= OVERVIEW_FROM && <Overview counts={null} words={words} />}
      <div aria-hidden="true" className={COLUMNS}>
        {LANES.map((lane) => (
          <div key={lane} className={lane === "changed" ? "" : "max-lg:hidden"}>
            <Bar className="mb-[17px] mt-1.5 h-[17px] w-24 lg:hidden" />
            <p className="px-0.5 pb-3 text-[17px] font-bold leading-6 text-ink max-lg:hidden">{words.lanes[lane]}</p>
            <div className="grid gap-3.5">
              {[0, 1].map((n) => (
                <div key={n} className="card grid gap-3 px-[18px] pb-[22px] pt-[22px]">
                  <Bar className="h-[14px] w-[86%]" />
                  <Bar className="h-[14px] w-3/5" />
                  <Bar className="mt-1 h-16 !rounded-tile" />
                  <Bar className="h-[10px] w-1/2" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Nothing tracked: a way that has not begun, and where to begin one. */
function Nothing({ words, locale }: { words: TrackingWords; locale: Locale }) {
  const behind = [58, 46, 54, 40],
    ahead = [30, 24, 20];
  return (
    <section className="mx-auto max-w-[520px] pb-10 pt-8 text-center" data-board-empty="">
      <svg aria-hidden="true" width="168" height="84" viewBox="0 0 168 84" className="mx-auto mb-5">
        <g fill="var(--bead)">
          {behind.map((y, i) => (
            <circle key={y} cx={14 + i * 20} cy={y} r="4" />
          ))}
        </g>
        <circle cx="98" cy="34" r="15" fill="var(--gold-halo)" />
        <circle cx="98" cy="34" r="8" fill="var(--gold)" />
        <g fill="none" stroke="var(--ink-4)" strokeWidth="1.5">
          {ahead.map((y, i) => (
            <circle key={y} cx={122 + i * 16} cy={y} r="4" />
          ))}
        </g>
      </svg>
      <h2 className="text-[22px] font-bold leading-7 text-ink">{words.emptyTitle}</h2>
      <p className="mt-2.5 text-balance text-[17px] leading-7 text-ink-3">{words.emptyBody}</p>
      <Link to={localizedPath("/", locale)} className={`${ACTION} mt-6 bg-accent text-accent-contrast`}>
        {words.emptyAction}
        <Icon name="arrowRight" size={18} />
      </Link>
    </section>
  );
}

/** A card moves to another column in front of the reader, where the browser can show it moving. */
function moving(board: HTMLElement | null, change: () => void) {
  const doc = document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<unknown> } };
  if (!board || !doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  board.dataset.moving = "";
  doc
    .startViewTransition(() => flushSync(change))
    .finished.catch(() => {})
    .finally(() => delete board.dataset.moving);
}

export function Board({
  board,
  query,
  locale,
  say,
  onError,
}: {
  board: BoardState;
  /** What the reader is looking for among them; empty for all of them. */
  query: string;
  locale: Locale;
  say: (text: string) => void;
  onError: (message: string | null) => void;
}) {
  const words = trackingWords(locale);
  const root = useRef<HTMLDivElement>(null);
  const today = beijingDate(new Date());
  const { tracked, isKept } = board;
  const columns = lanes(query ? tracked.filter((entry) => matches(entry, query)) : tracked);
  const counts = Object.fromEntries(LANES.map((lane) => [lane, columns[lane].filter(isKept).length])) as Record<Lane, number>;
  const dueToo = dueAmong(columns.changed.filter(isKept));
  const alsoDue = dueToo && words.alsoDue(dueToo.count, spanLabel(dueToo.nearest.day!, today, locale === "en"));

  // The card that was pressed has left its column: the keyboard goes on to the one that took its place. In that very
  // update, for the reason given in lib/reveal.ts.
  const left = useRef<{ lane: Lane; index: number } | null>(null);
  useLayoutEffect(() => {
    if (!left.current) return;
    const { lane, index } = left.current;
    left.current = null;
    const column = root.current?.querySelector(`[data-column="${lane}"]`);
    const cards = column?.querySelectorAll<HTMLElement>("[data-tracked] a[href]");
    const next = cards?.[Math.min(index, cards.length - 1)] ?? column?.querySelector("h2");
    next?.focus({ preventScroll: true });
    // A phone has no column that holds nothing.
    if (document.activeElement !== next) root.current?.querySelector<HTMLElement>("[data-tracked] a[href]")?.focus({ preventScroll: true });
  });

  const onDone = (entry: Tracked) => {
    const undo = entry.lane === "done",
      index = columns[entry.lane].indexOf(entry);
    moving(root.current, () => {
      // Noted as the card goes: the browser first takes a picture of the board, and the page may be drawn again meanwhile.
      left.current = { lane: entry.lane, index };
      setDone(
        entry.refs.map((ref) => ref.id),
        undo ? null : placeOf(entry.thing.developments),
      );
    });
    say(undo ? words.movedBack : words.movedToDone);
  };
  const report = (results: SaveResult[]) => {
    const failed = results.find((result) => !result.ok);
    onError(failed && !failed.ok ? failed.message : null);
  };
  const onTrack = (entry: Tracked) => report(entry.refs.map(({ id, type }) => (isKept(entry) ? removeStar(id, type) : toggleStar({ id, type }))));

  if (!board.refs.length && !tracked.length) return <Nothing words={words} locale={locale} />;
  if (board.first) return <BoardWaiting count={board.refs.length} locale={locale} />;
  return (
    <div ref={root} data-board="">
      {board.gone.length > 0 && (
        <Banner role="status" data-board-gone={board.gone.length}>
          {words.gone(board.gone.length)}
          <button type="button" onClick={() => report(board.gone.map(({ id, type }) => removeStar(id, type)))} className={BANNER_BUTTON}>
            {words.remove}
          </button>
        </Banner>
      )}
      {!tracked.length ? (
        board.failed.length > 0 && (
          <div role="alert" data-board-failed={board.failed.length} className="card max-w-[760px] px-5 py-4 lg:px-6 lg:py-5">
            <p className="text-[17px] font-semibold leading-6 text-ink">{words.failed}</p>
            <p className="mt-1 text-[15px] leading-[22px] text-ink-3">{words.failedText(board.failed.length)}</p>
            <button type="button" onClick={board.retry} className={`${TEXT_BUTTON} mt-1`}>
              {words.retry}
            </button>
          </div>
        )
      ) : (
        <>
          {board.failed.length > 0 && (
            <Banner role="alert" data-board-failed={board.failed.length}>
              {words.partlyFailed(board.failed.length)}
              <button type="button" onClick={board.retry} className={BANNER_BUTTON}>
                {words.retry}
              </button>
            </Banner>
          )}
          {query && !LANES.some((lane) => columns[lane].length) ? (
            <p role="status" className="py-6 text-[17px] leading-7 text-ink-2">
              {words.notFound(query)}
            </p>
          ) : (
            <>
              {Math.max(tracked.length, board.refs.length) >= OVERVIEW_FROM && <Overview counts={counts} words={words} />}
              <div className={COLUMNS}>
                {LANES.map((lane) => (
                  <Column
                    key={lane}
                    lane={lane}
                    entries={columns[lane]}
                    count={counts[lane]}
                    also={lane === "soon" ? alsoDue : null}
                    isKept={isKept}
                    today={today}
                    locale={locale}
                    onDone={onDone}
                    onTrack={onTrack}
                  />
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
