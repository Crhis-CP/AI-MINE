// The home page put together (TASK-1043): the event that leads and the way it came, the picks as one row per event, the
// days ahead, the news by country and the ranking. The list can be read in one go; what stands beside it on a wide
// screen comes after its first two days on a phone. What the server reads for it is in read.server.ts.
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { getReadIds } from "../../app/lib/local-state.ts";
import { hrefWith, scopePath, withoutFilters } from "../feed/address.ts";
import { DayList } from "../feed/days.tsx";
import { categoryOf, FeedBar } from "../feed/filters.tsx";
import type { GroupFilters } from "../feed/groups.tsx";
import type { Locale } from "../i18n/locale.ts";
import { tagLabel } from "../item/words.ts";
import { useAsked } from "../lib/asked.ts";
import { glide } from "../lib/motion.ts";
import { isHydrated } from "../lib/restore.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Columns, STACK } from "../parts/columns.tsx";
import { Link } from "../parts/link.tsx";
import { Said, Switch } from "../parts/list.tsx";
import { useAskedForNew, useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { useMending } from "../shell/Offline.tsx";
import { Coming } from "./coming.tsx";
import { HomeFilters } from "./filters.tsx";
import { Lead, LeadPath, type ToldLead } from "./lead.tsx";
import { usePicks } from "./list.ts";
import { LocalNews } from "./local.tsx";
import { type Block, blocksOf, isRead, leadOf, type Row, rowKey, rowsOf, stillLeads, unfinishedDay } from "./model.ts";
import { Places } from "./places.tsx";
import type { HomeData } from "./read.server.ts";
import { Counted, DayBlock, ListEnd } from "./rows.tsx";
import { Trending } from "./trending.tsx";
import { HomeViewProvider, useHomeView } from "./view.tsx";

/**
 * Half of what stands beside the list, one card under another; on a phone each is a card of the page's one column, and
 * the reader's own country goes before the list.
 */
const HALF = `contents ${STACK} max-lg:[&>:not([data-local])]:order-2 max-lg:[&>:not([data-local])]:mb-4`;
/** What stands beside the list, in two halves. A list narrowed to something has only what still concerns it. */
function Beside({ data, path }: { data: HomeData; path?: ReactNode }) {
  const { filters, unfiltered, milestones, hot } = data;
  const places = <Places selected={filters.jurisdiction} local={unfiltered} />;
  const trending = hot && <Trending entries={hot} />;
  if (!unfiltered)
    return (
      <>
        <div className={HALF}>{places}</div>
        <div className={HALF}>{trending}</div>
      </>
    );
  return (
    <>
      <div className={HALF}>
        {path}
        <LocalNews />
      </div>
      <div className={HALF}>
        <Coming given={milestones} />
        {places}
        {trending}
      </div>
    </>
  );
}

/** The days the list opens with; on a phone the rest of the page stands between them and the older ones. */
const OPENING_DAYS = 2;

type ListData = HomeData & { list: NonNullable<HomeData["list"]> };

/** How long what led the page when the reader came goes on leading it, whatever comes in: about as long as a visit. */
const VISIT_MS = 30 * 60_000;
/** What leads the page the reader is on, or comes back to. */
let led: { page: string; list: ListData["list"]; asked: number; row: Row; told: ToldLead | null; at: number } | null = null;
/**
 * The event that leads stays while it is being read: a better one that comes by itself stands in its day's list until the
 * next visit, or until the reader asks for what is new.
 */
function useLead(rows: readonly Row[], { list, unfiltered }: ListData, settled: boolean): { lead: Row | null; told: ToldLead | null } {
  const { key } = useLocation();
  const asked = useAskedForNew();
  const same = led?.list === list;
  const kept = led?.page === key && (same || (led.asked === asked && Date.now() - led.at < VISIT_MS)) ? led : null;
  const held = kept && stillLeads(rows, kept.row);
  const lead = unfiltered ? (held ?? leadOf(rows, list.since)) : null;
  const told = lead && (list.lead?.key === rowKey(lead) ? list.lead : held ? kept.told : null);
  useEffect(() => {
    if (lead && settled) led = { page: key, list, asked: same ? led!.asked : asked, row: lead, told, at: held ? kept.at : Date.now() };
  });
  return { lead, told };
}

/**
 * What had been read when the reader came to the page, or came back to it: a title pressed just now does not change under
 * the finger. `look` takes in what has been read since.
 */
function useReadBefore(area: RefObject<Element | null>): { read: ReadonlySet<string>; look: () => void } {
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set(isHydrated() ? getReadIds() : []));
  useEffect(() => {
    const look = () => setRead(new Set(getReadIds()));
    look();
    const back = () => document.visibilityState === "visible" && glide(area.current, look);
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [area]);
  return { read, look: () => setRead(new Set(getReadIds())) };
}

function PicksPage({ data }: { data: ListData }) {
  const { list, filters, unfiltered, today } = data;
  const { words, feed, day, dayName, to } = useHomeView();
  const { search } = useLocation();
  const picks = usePicks({ initial: list.timeline, quoted: list.quoted, events: list.events, filters, today });
  const held = useHeldItems();
  const { cards, dayCounts, more, events, choices } = picks;
  const area = useRef<HTMLDivElement>(null);
  const { read, look } = useReadBefore(area);
  const skipped = choices.unreadOnly ? read : null;

  // Another choice is another list: nothing of the last one goes over to it. Its rows are here once `picks` has settled.
  const choice = useRef("");
  if (picks.settled) choice.current = [filters.category, filters.tag, filters.jurisdiction].join();

  const { rows, waits } = useMemo(() => {
    const allowed = held ? cards.filter((card) => held.has(card.item.id)) : cards;
    return { rows: rowsOf(allowed, events), waits: unfinishedDay(allowed, dayCounts, more) };
  }, [cards, held, events, dayCounts, more]);
  const { lead, told } = useLead(rows, data, picks.settled);
  const leading = lead && rowKey(lead);
  const blocks = useMemo(
    () => blocksOf(rows, { leading, shows: (row) => row.day !== waits && !(skipped && isRead(row, skipped)) }),
    [rows, leading, waits, skipped],
  );

  const groupFilters = useMemo<GroupFilters>(() => ({ ...filters, scope: "selected", from: list.groupFrom }), [filters, list.groupFrom]);
  const headOf = ({ day: date, rows: shown }: Block): { title: ReactNode; note: ReactNode } => {
    if (date === today && lead?.day === today) return { title: <Counted n={shown.length} say={words.restOfToday} />, note: null };
    const name = dayName(date),
      label = day(date);
    // A day the reader knows by name needs no weekday, and one that has none no second date.
    const which = name === label ? feed.weekdays.split(",")[new Date(`${date}T12:00:00+08:00`).getUTCDay()] : label;
    return {
      title: name,
      note: (
        <>
          {which} · <Counted n={shown.length} say={words.events} />
        </>
      ),
    };
  };
  const quiet = unfiltered && rows.length > 0 && !rows.some((row) => row.day === today);
  const switches = rows.length > 1 || choices.unreadOnly;
  const draw = (block: Block) => (
    <DayBlock
      key={block.day}
      {...headOf(block)}
      room={switches && !quiet && block === blocks[0]}
      block={block}
      picks={picks}
      filters={groupFilters}
      isRead={(row) => isRead(row, read)}
    />
  );

  const opening = blocks.slice(0, quiet ? OPENING_DAYS - 1 : OPENING_DAYS);
  const params = new URLSearchParams(search);
  const seeAll = (
    <Link to={to(scopePath("/all", params))} className={TEXT_BUTTON}>
      {words.seeAll} <Icon name="chevronRight" size={16} />
    </Link>
  );
  // What the switch leaves out goes, what stays closes up, and back again.
  const setUnreadOnly = (on: boolean) =>
    glide(area.current, () => {
      look();
      picks.setUnreadOnly(on);
    });
  return (
    <div key={choice.current} ref={area} className="relative">
      <Columns
        lead={lead && <Lead row={lead} told={told} line={lead.event ? events.lines[lead.event] : undefined} read={isRead(lead, read)} />}
        beside={<Beside data={data} path={told?.story && lead?.event ? <LeadPath story={told.story} path={to(`/story/${lead.event}`)} /> : undefined} />}
        first={
          rows.length === 0 ? (
            <div className="mb-7 lg:mb-9">
              {unfiltered ? (
                <Said title={words.none} action={seeAll}>
                  {words.noneText}
                </Said>
              ) : (
                <Said
                  title={words.noneHere}
                  action={
                    <>
                      {seeAll}
                      <Link to={to(withoutFilters("/", params))} className={TEXT_BUTTON}>
                        {feed.clearAll}
                      </Link>
                    </>
                  }
                >
                  {words.noneHereText}
                </Said>
              )}
            </div>
          ) : (
            <>
              {switches && (
                <div data-glide="unread" className="absolute right-0 top-0 z-30 noscript:hidden">
                  <Switch label={words.unreadOnly} on={choices.unreadOnly} onChange={setUnreadOnly} />
                </div>
              )}
              {quiet && (
                <section aria-labelledby="today" data-glide="today" className="mb-7 lg:mb-9">
                  <h2 id="today" className="flex min-h-12 items-center gap-x-3 pb-1 text-[22px] font-bold leading-7 text-ink">
                    {words.today}
                    <span className="num text-[15px] font-normal leading-[22px] text-ink-3">{day(today)}</span>
                  </h2>
                  <Said title={words.noneToday}>{words.noneTodayText}</Said>
                </section>
              )}
              {choices.unreadOnly && blocks.length === 0 && (
                <div key={more ? "some" : "all"} data-glide="read" className={`fade-in mb-7 lg:mb-9 ${quiet ? "" : "pt-14"}`}>
                  <Said title={more ? words.allRead : words.noneUnread}>{more ? words.allReadText : words.noneUnreadText}</Said>
                </div>
              )}
              {opening.map(draw)}
            </>
          )
        }
        older={
          <>
            {blocks.slice(opening.length).map(draw)}
            <div ref={picks.sentinel} aria-hidden="true" />
            <ListEnd picks={picks} />
          </>
        }
      />
    </div>
  );
}

/** Before the site's first pick: the newest of 全部动态, as that list draws them (DEC-13). */
function Latest({ data, latest }: { data: HomeData; latest: NonNullable<HomeData["latest"]> }) {
  const { words, feed, item, locale, to } = useHomeView();
  return (
    <Columns
      beside={<Beside data={data} />}
      first={
        <>
          <p className="mb-2 text-[15px] leading-[22px] text-ink-3">{words.notStarted}</p>
          <DayList
            cards={latest.cards}
            quoted={latest.quoted}
            filters={{}}
            todayCount={latest.today_count}
            showTags
            words={feed}
            itemWords={item}
            locale={locale}
          />
          {latest.page_count > 1 && (
            <p className="py-2 text-center">
              <Link to={to("/all?page=2")} className={TEXT_BUTTON}>
                {words.moreNews} <Icon name="chevronRight" size={16} />
              </Link>
            </p>
          )}
        </>
      }
    />
  );
}

/** The list could not be read, or there is none yet: what is beside it stands as ever. */
function NoList({ data }: { data: HomeData }) {
  const { words, to } = useHomeView();
  const { pathname, search } = useLocation();
  const { busy, again } = useMending(data.failed);
  return (
    <Columns
      beside={<Beside data={data} />}
      first={
        <div className="mb-7 lg:mb-9">
          {data.failed ? (
            <Said
              alert
              title={words.listFailed}
              action={
                <>
                  {/* The same address, so that it works before the page's scripts do. */}
                  <a
                    href={pathname + search}
                    onClick={(event) => {
                      event.preventDefault();
                      again();
                    }}
                    data-waiting={busy}
                    className={`${TEXT_BUTTON} waiting`}
                  >
                    {words.retry}
                  </a>
                  <Link to={to(hrefWith("/all", new URLSearchParams(search), {}))} className={TEXT_BUTTON}>
                    {words.seeAll} <Icon name="chevronRight" size={16} />
                  </Link>
                </>
              }
            >
              {words.listFailedText}
            </Said>
          ) : (
            <Said
              title={words.none}
              action={
                <Link to={to("/all")} className={TEXT_BUTTON}>
                  {words.seeAll} <Icon name="chevronRight" size={16} />
                </Link>
              }
            >
              {words.noneText}
            </Said>
          )}
        </div>
      }
    />
  );
}

function Page({ data }: { data: HomeData }) {
  const { words, feed, locale } = useHomeView();
  const { filters, place, waiting, list, latest } = data;
  const { pending } = useAsked();
  // While there are no picks, a choice leads to 全部动态, where the reports are.
  const base = waiting ? "/all" : "/";
  const leads = data.unfiltered && !!list?.timeline.cards.length;
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar base="/" category={filters.category} jurisdiction={filters.jurisdiction} place={place?.name} words={feed} locale={locale} />
      <HomeFilters base={base} place={place} />
      {!leads && (
        <h1 className="sr-only">
          {words.heading(
            [place?.name, filters.category && categoryOf(filters.category, locale), filters.tag && `#${tagLabel(filters.tag, locale)}`].filter(
              (part): part is string => !!part,
            ),
          )}
        </h1>
      )}
      <div data-waiting={pending} className="waiting">
        {list ? <PicksPage data={{ ...data, list }} /> : latest ? <Latest data={data} latest={latest} /> : <NoList data={data} />}
      </div>
    </div>
  );
}

export function Home({ data, locale }: { data: HomeData; locale: Locale }) {
  return (
    <HomeViewProvider locale={locale} today={data.today}>
      <Page data={data} />
    </HomeViewProvider>
  );
}
