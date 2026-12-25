// The tracking board (TASK-1043): the events, laws and sets of rules (TASK-1071) the reader tracks, in four columns by
// what they ask of them — what has moved since they last looked, what is due within thirty days, what is still open, and
// what they are done with. On a phone the columns stand one under another. What changed is worked out in this browser
// (app/lib/tracking.ts).
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { beijingDate } from "@amp/contracts/time";
import { useStarred } from "../../app/lib/local-state.ts";
import { setDone, type TrackedRef, tracksOf, useTracking } from "../../app/lib/tracking.ts";
import { isLaw, type TrackedLaw, type TrackedThing } from "../../app/lib/tracking-check.ts";
import { placeOf } from "../../app/lib/tracking-progress.ts";
import { type Locale, localizedPath, wordsFor } from "../i18n/locale.ts";
import { lawPath, ruleSetPath } from "../laws/address.ts";
import { hold } from "../lib/held.ts";
import { placeName } from "../laws/model.ts";
import { dayLabel, daysBetween, periodLabel, spanLabel, type Upcoming } from "../lib/dates.ts";
import { glide } from "../lib/motion.ts";
import { goTo, point } from "../lib/scroll.ts";
import { BANNER_BUTTON, Banner } from "../parts/banner.tsx";
import { StateDot } from "../parts/beads.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Countdown } from "../parts/dates.tsx";
import { keepWords, useTold } from "../parts/keep.tsx";
import { Link } from "../parts/link.tsx";
import { Said } from "../parts/said.tsx";
import { useMore } from "../parts/more.tsx";
import { Bookmark, Swap } from "../parts/motion.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { useSay, useStanding } from "../parts/toast.tsx";
import { goOn, savedPage, useTurned } from "../saved/fresh.ts";
import { placesNow, putBack, takeAway } from "../saved/undo.ts";
import { Icon } from "../shell/icons.tsx";
import { SECTION } from "../story/sections.ts";
import { DUE_DAYS, deviceMoment, dueAmong, headline, LANES, type Lane, lanes, matches, type Tracked, trackedThings } from "./model.ts";
import { useTrackedReading } from "./reads.ts";
import { type TrackingWords, trackingWords } from "./words.ts";

/** Cards a column shows before “再看 N 件”, and how many more a press brings. */
const SHOWN = 5;
const MORE = 20;
/** With this many a reader looks for one by name. */
export const FIND_FROM = 13;
/** With this many a phone says first what each column holds, and goes to it. */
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
  const gone = unread(reading.gone),
    failed = unread(reading.failed);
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
    /** Something is tracked, and nothing can be said of it yet. */
    first: !tracked.length && !failed.length && now.length > gone.length,
    gone,
    failed,
    busy: reading.busy,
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
  const kind = text.replace(/\d+/g, "");
  const turned = useTurned(kind);
  // What it says gives way to something else; where only the number of changes does, that rolls.
  return (
    <span key={kind} className={turned ? "fade-in" : undefined}>
      {/* Chinese breaks between its clauses rather than inside a word, and a day stays on one line. */}
      {text.split(/(?<=，)/).map((clause, at) => {
        const [before = "", after] = when && clause.includes(when) ? clause.split(when) : [clause];
        const count = (part: string) =>
          part.split(/(\d+)/).map((bit) =>
            /\d/.test(bit) ? (
              <Swap key="count" id={Number(bit)} roll>
                {bit}
              </Swap>
            ) : (
              bit
            ),
          );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the clauses of one sentence stay in their order.
          <span key={at} className="inline-block">
            {count(before)}
            {after !== undefined && <span className="whitespace-nowrap">{when}</span>}
            {after !== undefined && count(after)}
          </span>
        );
      })}
    </span>
  );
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
  onKeep: (entry: Tracked) => void;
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
function Card({ entry, kept, today, locale, onDone, onKeep }: { entry: Tracked; kept: boolean; today: string; locale: Locale } & CardActions) {
  const words = trackingWords(locale);
  const { thing, lane } = entry;
  const law = isLaw(thing) ? thing : null,
    inEnglish = locale === "en" ? law?.title_en : null;
  const lang = locale === "en" ? "zh-CN" : undefined;
  const name = kept ? words.stop : words.resume;
  const open = lane === "changed" ? words.seeChange : !law ? words.seeTimeline : law.kind === "rule_set" ? words.seeRules : words.seeDocument;
  const turned = useTurned(kept) ? "fade-in" : "";
  return (
    <li data-tracked={thing.id} data-glide={thing.id} data-kept={kept} className="card press-row group relative px-[18px] pb-2 pt-[18px]">
      <div className={`transition-opacity duration-[var(--quick)] ${kept ? "" : "opacity-50"}`}>
        {law && <LawKind law={law} locale={locale} lang={lang} />}
        <h3 className={`text-balance text-[17px] leading-[25px] ${lane === "done" ? "font-medium text-ink-3" : "font-semibold text-ink"}`}>
          <Link
            id={`tracked-${thing.id}`}
            to={localizedPath(pathOf(thing, lane === "changed"), locale)}
            lang={inEnglish ? undefined : lang}
            className="feed-title outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:outline-2 focus-visible:after:outline-accent group-hover:text-accent"
          >
            {inEnglish ?? hold(thing.title)}
          </Link>
        </h3>
        <CardBody entry={entry} today={today} locale={locale} lang={lang} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-[18px]">
        <span aria-hidden="true" className={`${TEXT_BUTTON} group-hover:text-accent-ink`}>
          {open}
        </span>
        {kept ? (
          <button type="button" aria-describedby={`tracked-${thing.id}`} onClick={() => onDone(entry)} className={`${TEXT_BUTTON} relative ${turned}`}>
            {lane === "done" ? words.putBack : words.markDone}
          </button>
        ) : (
          <span className={`text-[13px] leading-[18px] text-ink-3 ${turned}`}>{keepWords(locale).notTracked}</span>
        )}
        <button
          type="button"
          aria-pressed={kept}
          aria-describedby={`tracked-${thing.id}`}
          aria-label={name}
          title={name}
          onClick={() => onKeep(entry)}
          className="press relative -mr-2.5 ml-auto grid size-11 place-items-center rounded-full text-ink-4 hover:text-accent"
        >
          <Bookmark on={kept} size={18} />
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
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: `column:${lane}`,
    total: entries.length,
    first: SHOWN,
    step: MORE,
    say: words.more,
    className: "mt-2 px-0.5",
  });
  const any = entries.length > 0;
  return (
    <section aria-labelledby={`board-${lane}`} data-column={lane} data-count={count} className={any || also ? "" : "max-lg:hidden"}>
      <h2
        id={`board-${lane}`}
        tabIndex={-1}
        data-glide={`board-${lane}`}
        className="-mx-2 flex scroll-mt-14 items-baseline gap-2 rounded-control px-2.5 py-1.5 text-[22px] font-bold leading-7 text-ink outline-none lg:text-[17px] lg:leading-6"
      >
        {words.lanes[lane]}
        <Count n={count} />
      </h2>
      {any ? (
        <ol ref={list} className="mt-1.5 grid gap-3.5">
          {entries.slice(0, shown).map((entry) => (
            <Card key={entry.thing.id} entry={entry} kept={isKept(entry)} today={today} locale={locale} {...actions} />
          ))}
        </ol>
      ) : (
        <p data-glide={`none-${lane}`} className="mt-1.5 rounded-card px-5 py-[18px] text-[15px] leading-[22px] text-ink-3 ring-1 ring-inset ring-line">
          {also ?? words.none[lane]}
        </p>
      )}
      {any && also && (
        <p data-glide={`also-${lane}`} className="num mt-3.5 px-0.5 text-[13px] leading-[18px] text-ink-3">
          {also}
        </p>
      )}
      {more && <div data-glide={`more-${lane}`}>{more}</div>}
    </section>
  );
}

/** How many, where there are any; it rolls as they come and go. */
export const Count = ({ n }: { n: number }) =>
  n > 0 && (
    <Swap id={n} roll className="num text-[15px] font-normal text-ink-3">
      {n}
    </Swap>
  );

/** Where the columns begin, on a phone, where they stand one under another: a press goes to one. */
function Overview({ counts, words }: { counts: Record<Lane, number>; words: TrackingWords }) {
  const filled = LANES.filter((lane) => counts[lane] > 0);
  if (filled.length < 2) return null;
  const lead = (lane: Lane) => {
    const heading = document.getElementById(`board-${lane}`)!;
    goTo(heading);
    heading.focus({ preventScroll: true });
    point(heading);
  };
  return (
    <fieldset aria-label={words.byState} className="mb-5 grid min-w-0 grid-cols-2 gap-2 lg:hidden">
      {filled.map((lane) => (
        <button
          key={lane}
          type="button"
          data-glide={`to-${lane}`}
          onClick={() => lead(lane)}
          className="press flex min-h-[52px] items-center justify-between gap-2 rounded-[14px] bg-bg-sunk px-4 text-left text-[17px] font-semibold leading-[22px] text-ink"
        >
          {words.lanes[lane]}
          <Count n={counts[lane]} />
        </button>
      ))}
    </fieldset>
  );
}

const COLUMNS = "grid grid-cols-[minmax(0,1fr)] gap-y-7 lg:grid-cols-2 lg:items-start lg:gap-6 xl:grid-cols-4";
const Bar = ({ className }: { className: string }) => <i className={`block rounded-[7px] bg-bg-sunk ${className}`} />;

/** The board while nothing has been read yet. `count`: how many are tracked, once that is known. */
export function BoardWaiting({ count = LANES.length, locale }: { count?: number; locale: Locale }) {
  const words = trackingWords(locale);
  return (
    <div aria-busy="true" data-board-waiting="">
      <p role="status" className="sr-only">
        {words.reading}
      </p>
      <div aria-hidden="true" className={COLUMNS}>
        {LANES.map((lane, at) => (
          <div key={lane} className={lane === "changed" ? "" : "max-lg:hidden"}>
            <Bar className="mb-[17px] mt-3 h-[17px] w-24 lg:hidden" />
            <p className="px-0.5 pb-3 pt-1.5 text-[17px] font-bold leading-6 text-ink max-lg:hidden">{words.lanes[lane]}</p>
            <div className="grid gap-3.5">
              {[at, at + LANES.length]
                .filter((n) => n < count)
                .map((n) => (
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
function Nothing({ words, locale, className }: { words: TrackingWords; locale: Locale; className: string }) {
  const behind = [58, 46, 54, 40],
    ahead = [30, 24, 20];
  return (
    <section className={`mx-auto max-w-[520px] pb-10 pt-8 text-center ${className}`} data-board-empty="" data-glide="none">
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

export function Board({
  board,
  query,
  locale,
}: {
  board: BoardState;
  /** What the reader is looking for among them; empty for all of them. */
  query: string;
  locale: Locale;
}) {
  const words = trackingWords(locale),
    { undo } = wordsFor(locale);
  const say = useSay(),
    tell = useTold();
  const root = useRef<HTMLDivElement>(null);
  const today = beijingDate(new Date());
  const { tracked, isKept } = board;
  const read = tracked.length > 0;
  const waited = useTurned(board.first ? "" : read ? "read" : "unread") ? "fade-in" : "";
  const columns = lanes(query ? tracked.filter((entry) => matches(entry, query)) : tracked);
  const counts = Object.fromEntries(LANES.map((lane) => [lane, columns[lane].filter(isKept).length])) as Record<Lane, number>;
  const dueToo = dueAmong(columns.changed.filter(isKept));
  const alsoDue = dueToo && words.alsoDue(dueToo.count, spanLabel(dueToo.nearest.day!, today, locale === "en"));
  const partly = read && board.failed.length > 0;
  useStanding(
    partly
      ? board.busy
        ? { text: words.reading }
        : { text: words.partlyFailed(board.failed.length), alert: true, action: { label: words.retry, act: board.retry } }
      : null,
  );

  // The card that was pressed has left its column: the keyboard goes on to the one that took its place. In that very
  // update, so that a key pressed at once finds it there.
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

  /** How each stood before it was marked as done here: put back, it stands so again. */
  const before = useRef(new Map<string, () => void>()).current;
  const onDone = (entry: Tracked) => {
    const { id, developments } = entry.thing,
      ids = entry.refs.map((ref) => ref.id),
      back = placesNow(ids),
      done = entry.lane === "done";
    left.current = { lane: entry.lane, index: columns[entry.lane].indexOf(entry) };
    glide(savedPage(), (done && before.get(id)) || (() => setDone(ids, done ? null : placeOf(developments))), id);
    if (!done) before.set(id, back);
    say(done ? words.movedBack : words.movedToDone, { action: { label: undo, act: () => glide(savedPage(), back, id) } });
  };
  const onKeep = (entry: Tracked) => {
    if (!isKept(entry)) return tell(putBack(entry.refs), keepWords(locale).tracked);
    const { result, back } = takeAway(entry.refs);
    tell(result, keepWords(locale).notTracked, back);
  };
  const { gone } = board;
  const onRemove = () => {
    const { result, back } = glide(savedPage(), () => takeAway(gone));
    goOn();
    tell(result, words.removed(gone.length), () => glide(savedPage(), back));
  };

  if (!board.refs.length && !read) return <Nothing words={words} locale={locale} className={waited} />;
  if (board.first) return <BoardWaiting count={board.refs.length} locale={locale} />;
  const found = LANES.some((lane) => columns[lane].length);
  return (
    <div key={read ? "read" : "unread"} ref={root} data-board="" className={waited}>
      {gone.length > 0 && (
        <Banner role="status" data-board-gone={gone.length} data-glide="gone">
          {words.gone(gone.length)}
          <button type="button" onClick={onRemove} className={BANNER_BUTTON}>
            {words.remove}
          </button>
        </Banner>
      )}
      {!read ? (
        board.failed.length > 0 && (
          <div data-board-failed={board.failed.length} className="max-w-[760px]">
            <Said
              alert
              title={words.failed}
              action={
                <button type="button" disabled={board.busy} data-waiting={board.busy} onClick={board.retry} className={`${TEXT_BUTTON} waiting`}>
                  {words.retry}
                </button>
              }
            >
              {words.failedText(board.failed.length)}
            </Said>
          </div>
        )
      ) : query && !found ? (
        <p role="status" className="py-6 text-[17px] leading-7 text-ink-2">
          {words.notFound(query)}
        </p>
      ) : (
        <>
          {tracked.length >= OVERVIEW_FROM && <Overview counts={counts} words={words} />}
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
                onKeep={onKeep}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
