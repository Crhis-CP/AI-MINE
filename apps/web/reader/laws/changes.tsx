// What is new in the laws (TASK-1071): the change that matters most, then the last thirty days by weight and the months
// before them; beside them the days ahead and the rules that changed last. Every block says so where it could not be read.
import { type ReactNode, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { addDays } from "@amp/contracts/time";
import { useReadSet } from "../../app/lib/local-state.ts";
import { daysBetween, upcoming } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { openTo, track } from "../lib/motion.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Columns } from "../parts/columns.tsx";
import { Countdown } from "../parts/dates.tsx";
import { Headline } from "../parts/headline.tsx";
import { IntentLink, Link } from "../parts/link.tsx";
import { Fold } from "../parts/list.tsx";
import { Retry } from "../parts/retry.tsx";
import { Said } from "../parts/said.tsx";
import { Switch } from "../parts/switch.tsx";
import { useMore } from "../parts/more.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Section } from "../parts/section.tsx";
import { Icon } from "../shell/icons.tsx";
import { olderIdOf } from "./actions.tsx";
import { KeepButton } from "../parts/keep.tsx";
import { dayPath, type LawFilters, lawPath, lawsPath, ruleSetPath } from "./address.ts";
import { useOpenRows } from "./blocks.tsx";
import { Coverage, type LawCoverage, NotRead, ToList } from "./common.tsx";
import { type DayLine, daysOf, type LawRow, nextStated, type Province, type SetLine } from "./lists.ts";
import { dayText, isDraft } from "./model.ts";
import { LawDot } from "./parts.tsx";
import { ChangeLines, EventDay, LawRows } from "./rows.tsx";
import { useLawView } from "./view.tsx";

/** What the page shows, as far as each part could be read. */
export interface ChangesPage {
  changes: {
    days: number;
    lead: LawRow | null;
    /** The headline in the pieces a line may end between (story/title.server.ts). */
    leadParts: string[];
    recent: LawRow[];
    earlier: Array<{ month: string; items: LawRow[] }>;
    /** Narrowed to a province: what changed for the whole country in the same time. It holds there too. */
    nationwide: LawRow[];
    coverage: LawCoverage;
  } | null;
  days: DayLine[] | null;
  /** Null where it could not be read; left out where the page is narrowed to a topic, which rules are not sorted by. */
  sets?: { lines: SetLine[]; total: number } | null;
}

const LEAD_CHANGES = 3,
  /** On a phone what to press stays in the first screen. */
  LEAD_CHANGES_PHONE = 1;
/** The change that matters most, told at once: what it comes to, what the rules were and are, how long is left. */
function Lead({ row, parts }: { row: LawRow; parts: string[] }) {
  const { words, locale, today, contentLang, place, to } = useLawView();
  const path = to(lawPath(row.id));
  const soon = row.next && upcoming([nextStated(row.next)], today).soon;
  const read = row.changes.length === 0 ? words.readThis : isDraft(row.status) ? words.readProposed : words.readChanged;
  return (
    <article aria-labelledby="law-lead" className="mb-10 lg:mb-12">
      <ul className="ev-facts num text-[13px] leading-[18px] text-ink-3">
        <li className="font-semibold text-accent-ink">
          <LawDot status={row.status} className="mr-2 inline-block" />
          {words.leads}
        </li>
        <li>{place(row.place)}</li>
        <li>{words.status[row.status]}</li>
        <li>
          <EventDay event={row.event} />
        </li>
        {row.original_changed && <li>{words.rechecking}</li>}
      </ul>
      <h2
        id="law-lead"
        lang={contentLang}
        className="ev-headline mt-2.5 max-w-[19em] text-[34px] font-bold leading-[43px] text-ink lg:text-[44px] lg:leading-[54px]"
      >
        <IntentLink to={path} className="hover:text-accent">
          <Headline parts={parts} />
        </IntentLink>
      </h2>
      {row.summary && (
        <p lang={contentLang} className="mt-3 max-w-[44em] text-[17px] leading-7 text-ink-2">
          {row.summary}
        </p>
      )}
      {row.changes.length > 0 && <ChangeLines changes={row.changes.slice(0, LEAD_CHANGES)} phone={LEAD_CHANGES_PHONE} lead className="mt-6 lg:mt-7" />}
      {soon && (
        <div className="mt-6 lg:mt-7">
          <Countdown {...soon} today={today} locale={locale} lang={contentLang} />
        </div>
      )}
      <div className="mt-6 grid grid-cols-2 gap-2.5 lg:mt-7 lg:flex lg:gap-3">
        <IntentLink to={path} className={`${ACTION} bg-accent text-accent-contrast`}>
          {read}
          <Icon name="arrowRight" size={18} />
        </IntentLink>
        <KeepButton type="policy" id={row.id} olderId={olderIdOf(row)} label={words.track} look="second" />
      </div>
    </article>
  );
}

function Unread({ children }: { children: string }) {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[15px] leading-[22px] text-ink-3">
      {children}
      <Retry />
    </p>
  );
}

const DAYS_SHOWN = 5;
/** The days ahead from today on, everything that falls on one together. */
function Coming({ lines }: { lines: DayLine[] | null }) {
  const { words, today, day, place, to, contentLang } = useLawView();
  const days = daysOf(lines ?? [], today);
  const now = days[0]?.left === 0 ? days[0] : null,
    ahead = now ? days.slice(1) : days;
  // Today stands first whether anything falls on it or not.
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: "days",
    total: ahead.length + 1,
    first: DAYS_SHOWN + 1,
    say: words.moreDates,
    className: "mt-1.5",
  });
  const told = (each: DayLine[]) =>
    each.map((line) => (
      <IntentLink
        key={`${line.document.id}|${line.who}|${line.what}`}
        to={to(dayPath(line))}
        className="press-row group -mx-2 block rounded-control px-2 py-1 hover:bg-accent-softer"
      >
        <span lang={contentLang} className="block text-[15px] leading-[22px] text-ink-2 group-hover:text-ink">
          {dayText(line)}
        </span>
        <span className="block text-[13px] leading-[18px] text-ink-4">
          {place(line.place)} · <span lang={contentLang}>{line.document.label}</span>
          {line.derived && ` · ${words.dayWorkedOut}`}
          {line.document.original_changed && ` · ${words.rechecking}`}
        </span>
      </IntentLink>
    ));
  return (
    <Section id="law-days" title={words.next}>
      {lines === null ? (
        <Unread>{words.daysFailed}</Unread>
      ) : days.length === 0 ? (
        <p className="mt-2 text-[15px] leading-[22px] text-ink-3">{words.noDays}</p>
      ) : (
        <>
          <ol ref={list} className="date-path mt-3.5">
            <li data-today="">
              <p className="num flex items-baseline gap-x-2 text-[15px] leading-[22px]">
                <b>{words.today}</b>
                <time dateTime={today} className="text-[13px] text-ink-4">
                  {day(today)}
                </time>
              </p>
              {now && told(now.lines)}
            </li>
            {ahead.slice(0, shown - 1).map(({ date, left, lines: each }) => (
              <li key={date}>
                <p className="num flex items-baseline gap-x-2 text-[15px] leading-[22px]">
                  <b>
                    <time dateTime={date}>{day(date)}</time>
                  </b>
                  <span className="text-[13px] text-ink-4">{words.inDays(left)}</span>
                </p>
                {told(each)}
              </li>
            ))}
          </ol>
          {more}
        </>
      )}
    </Section>
  );
}

/** The sets of rules that changed last: what one comes back to look up. */
function RulesNow({ sets, filters }: { sets: { lines: SetLine[]; total: number } | null; filters: LawFilters }) {
  const { words, english, place, day, to } = useLawView();
  if (sets?.total === 0) return null;
  return (
    <Section id="law-rules" title={words.rulesShort}>
      {sets === null ? (
        <Unread>{words.setsFailed}</Unread>
      ) : (
        <>
          <ul className="-mx-2 mt-2">
            {sets.lines.map((set) => (
              <li key={set.id}>
                <IntentLink to={to(ruleSetPath(set.id))} className="press-row group flex items-center gap-3 rounded-control px-2 py-2 hover:bg-accent-softer">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold leading-[22px] text-ink">{english ? set.name_en : set.name}</span>
                    <span className="num block text-[13px] leading-[18px] text-ink-4">
                      {place(set.place)}
                      {set.last_changed && ` · ${words.changedDay(day(set.last_changed))}`}
                    </span>
                  </span>
                  <Icon name="chevronRight" size={16} className="shrink-0 text-ink-4" />
                </IntentLink>
              </li>
            ))}
          </ul>
          <Link to={to(lawsPath("rules", filters))} className={`${TEXT_BUTTON} mt-1`}>
            {words.allSets(sets.total)} <Icon name="chevronRight" size={16} />
          </Link>
        </>
      )}
    </Section>
  );
}

/** Rows a block opens with: the last thirty days, and a month before them. */
const RECENT_ROWS = 10,
  MONTH_ROWS = 5;

/** What the numbers before the rows mean; a phone has no room for how many there are as well. */
function ByWeight({ count }: { count: string }) {
  const { words } = useLawView();
  return (
    <>
      <span className="max-lg:sr-only">
        {count}
        {words.comma}
      </span>
      {words.byWeight}
    </>
  );
}

interface NewsProps {
  changes: NonNullable<ChangesPage["changes"]>;
  filters: LawFilters;
  province: Province | null;
  /** Beside the list on a wide screen, after its first block on a phone. */
  beside: ReactNode;
}
function News({ changes, filters, province, beside }: NewsProps) {
  const { words, today, to } = useLawView();
  const { lead, leadParts, recent, earlier, nationwide, days } = changes;
  const [unreadOnly, setUnreadOnly] = useEntryState("unread", false);
  const [folded, setFolded] = useEntryState<readonly string[]>("folded", []);
  const open = useOpenRows("rows");
  // What was read when the switch was turned: a row opened since stays under the finger until the reader comes back.
  const read = useReadSet();
  const latestRead = useRef(read);
  latestRead.current = read;
  const skipped = useMemo(() => (unreadOnly ? latestRead.current : null), [unreadOnly]);
  const area = useRef<HTMLDivElement>(null);
  // The rows close up over those that go, or make room again, and each card follows.
  const leaveOut = (on: boolean) => {
    const cards = [...area.current!.querySelectorAll<HTMLElement>("[data-rows]")].map((card) => [card, card.offsetHeight] as const);
    const play = track(area.current);
    flushSync(() => setUnreadOnly(on));
    for (const [card, height] of cards) if (card.isConnected) openTo(card, height, card.offsetHeight);
    play();
  };

  // The last days of the list reach into a month: what is left of it is not the whole month.
  const since = addDays(today, 1 - days);
  const leadIsRecent = lead?.event ? daysBetween(lead.event.date, today) < days : false;
  const blockOf = (key: string, title: string, items: readonly LawRow[], note: (n: number) => ReactNode, ordered: boolean) => {
    const rows = items.map((row, i) => ({ row, place: ordered ? i + 1 : undefined })).filter(({ row }) => !skipped?.has(row.id));
    return { key, title, note: note(rows.length), rows, limit: ordered ? RECENT_ROWS : MONTH_ROWS };
  };
  const blocks = [
    blockOf("recent", words.recent(days), recent, (n) => <ByWeight count={(leadIsRecent ? words.andMore : words.documents)(n)} />, true),
    ...earlier.map(({ month, items }) => {
      const name = words.month(month, month.slice(0, 4) !== today.slice(0, 4));
      return blockOf(month, month === since.slice(0, 7) && since.slice(8) !== "01" ? words.earlierIn(name) : name, items, words.documents, false);
    }),
    ...(province ? [blockOf("nationwide", words.nationwideToo(province.name), nationwide, words.documents, false)] : []),
  ].filter(({ rows }) => rows.length > 0);
  const quiet = recent.length === 0 && !leadIsRecent;
  const switches = blocks.length > 0 || unreadOnly;
  const draw = ({ key, title, note, rows, limit }: (typeof blocks)[number]) => (
    <Fold
      key={key}
      title={title}
      note={note}
      room={switches && !quiet && key === blocks[0]?.key}
      open={!folded.includes(key)}
      onToggle={() => setFolded(folded.includes(key) ? folded.filter((other) => other !== key) : [...folded, key])}
    >
      <LawRows name={`rows|${key}`} rows={rows} limit={limit} read={read} open={open} />
    </Fold>
  );
  return (
    <div ref={area} className="relative">
      <Columns
        lead={lead && <Lead row={lead} parts={leadParts} />}
        beside={beside}
        first={
          <>
            {switches && (
              <div className="absolute right-0 top-0 z-30 noscript:hidden">
                <Switch label={words.unreadOnly} on={unreadOnly} onChange={leaveOut} />
              </div>
            )}
            {quiet && (
              <section aria-labelledby="law-quiet" className="mb-7 lg:mb-9">
                <h2 id="law-quiet" className="flex min-h-12 items-center pb-1 text-[22px] font-bold leading-7 text-ink">
                  {words.recent(days)}
                </h2>
                <Said title={words.noneRecent}>{words.noneRecentText}</Said>
              </section>
            )}
            {unreadOnly && blocks.length === 0 && (
              <div className={`fade-in mb-7 lg:mb-9 ${quiet ? "" : "pt-14"}`}>
                <Said title={words.allRead}>{words.allReadText}</Said>
              </div>
            )}
            {blocks.slice(0, 1).map(draw)}
          </>
        }
        older={
          <>
            {blocks.slice(1).map(draw)}
            <div className="flex flex-col items-start">
              <Link to={to(lawsPath("documents", filters, { before: earlier.at(-1)?.month ?? null }))} className={`${TEXT_BUTTON} !my-0`}>
                {words.olderInList} <Icon name="chevronRight" size={16} />
              </Link>
              <Coverage coverage={changes.coverage} />
            </div>
          </>
        }
      />
    </div>
  );
}

/** The list of what is new and what stands beside it. */
export function Changes({ page, filters, province }: { page: ChangesPage } & Pick<NewsProps, "filters" | "province">) {
  const { words, to } = useLawView();
  const { changes, days, sets } = page;
  const beside = (
    <>
      <Coming lines={days} />
      {sets !== undefined && <RulesNow sets={sets} filters={filters} />}
    </>
  );
  if (changes && (changes.lead || changes.recent.length || changes.earlier.length || changes.nationwide.length))
    return <News changes={changes} filters={filters} province={province} beside={beside} />;
  const narrowed = Object.keys(filters).length > 0;
  return (
    <Columns
      beside={beside}
      first={
        <div className="mb-7 lg:mb-9">
          {!changes ? (
            <NotRead title={words.changesFailed} list="documents" filters={filters} />
          ) : narrowed ? (
            <Said
              title={words.noneHere}
              action={
                <>
                  <ToList list="documents" filters={filters} />
                  <Link to={to(lawsPath("changes", {}))} className={TEXT_BUTTON}>
                    {words.clearFilters}
                  </Link>
                </>
              }
            >
              {words.noneHereText}
            </Said>
          ) : (
            <Said title={words.noneAtAll}>{words.noneAtAllText}</Said>
          )}
        </div>
      }
      older={changes && <Coverage coverage={changes.coverage} />}
    />
  );
}
