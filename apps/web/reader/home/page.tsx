// The home page put together (TASK-1043): the event that leads and the way it came, the picks as one row per event, the
// days ahead, the news by country and the ranking. The list can be read in one go; what stands beside it on a wide
// screen comes after its first two days on a phone. What the server reads for it is in read.server.ts.
import { type ReactNode, useMemo, useRef } from "react";
import { Link, useLocation } from "react-router";
import { useReadSet } from "../../app/lib/local-state.ts";
import { hrefWith, scopePath, withoutFilters } from "../feed/address.ts";
import { DayList } from "../feed/days.tsx";
import { categoryOf, FeedBar } from "../feed/filters.tsx";
import type { GroupFilters } from "../feed/groups.tsx";
import type { Locale } from "../i18n/locale.ts";
import { tagLabel } from "../item/words.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Columns, STACK } from "../parts/columns.tsx";
import { Said, Switch } from "../parts/list.tsx";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { Icon } from "../shell/icons.tsx";
import { Coming } from "./coming.tsx";
import { HomeFilters, useAsked } from "./filters.tsx";
import { Lead, LeadPath } from "./lead.tsx";
import { usePicks } from "./list.ts";
import { LocalNews } from "./local.tsx";
import { type Block, blocksOf, isRead, leadOf, type Row, rowKey, rowsOf, unfinishedDay } from "./model.ts";
import { Places } from "./places.tsx";
import type { HomeData } from "./read.server.ts";
import { DayBlock, ListEnd } from "./rows.tsx";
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
function PicksPage({ data }: { data: ListData }) {
  const { list, filters, unfiltered, today } = data;
  const { words, feed, day, dayName, to } = useHomeView();
  const { search } = useLocation();
  const picks = usePicks({ initial: list.timeline, quoted: list.quoted, events: list.events, filters, today });
  const held = useHeldItems();
  const { cards, dayCounts, more, events, choices, fresh } = picks;

  // What was read when the switch was turned: a row opened since stays under the finger until the reader comes back.
  const read = useReadSet();
  const latestRead = useRef(read);
  latestRead.current = read;
  const skipped = useMemo(() => (choices.unreadOnly ? latestRead.current : null), [choices.unreadOnly]);

  const { lead, blocks, rows } = useMemo(() => {
    const allowed = held ? cards.filter((card) => held.has(card.item.id)) : cards;
    const rows = rowsOf(allowed, events);
    const lead = unfiltered ? leadOf(rows, list.since) : null;
    const waits = unfinishedDay(allowed, dayCounts, more);
    const blocks = blocksOf(rows, { lead, shows: (row) => row.day !== waits && !(skipped && isRead(row, skipped)) });
    return { lead, blocks, rows };
  }, [cards, held, events, unfiltered, list.since, dayCounts, more, skipped]);

  const groupFilters = useMemo<GroupFilters>(() => ({ ...filters, scope: "selected", from: list.groupFrom }), [filters, list.groupFrom]);
  let order = 0;
  /** A row that came with the last page fades in after the one above it. */
  const delayOf = (row: Row) => (row.cards.every((card) => fresh.has(card.key)) ? Math.min(order++, 10) * 40 : null);
  const headOf = ({ day: date, rows: shown }: Block): { title: string; note: ReactNode } => {
    if (date === today && lead?.day === today) return { title: words.restOfToday(shown.length), note: null };
    const name = dayName(date),
      label = day(date);
    // A day the reader knows by name needs no weekday, and one that has none no second date.
    const which = name === label ? feed.weekdays.split(",")[new Date(`${date}T12:00:00+08:00`).getUTCDay()] : label;
    return { title: name, note: `${which} · ${words.events(shown.length)}` };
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
      delayOf={delayOf}
    />
  );

  const opening = blocks.slice(0, quiet ? OPENING_DAYS - 1 : OPENING_DAYS);
  const told = lead && list.lead?.key === rowKey(lead) ? list.lead : null;
  const params = new URLSearchParams(search);
  const seeAll = (
    <Link to={to(scopePath("/all", params))} className={TEXT_BUTTON}>
      {words.seeAll} <Icon name="chevronRight" size={16} />
    </Link>
  );
  return (
    <Columns
      lead={lead && <Lead row={lead} told={told} line={lead.event ? events.lines[lead.event] : undefined} />}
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
              <div className="absolute right-0 top-0 z-30 noscript:hidden">
                <Switch label={words.unreadOnly} on={choices.unreadOnly} onChange={picks.setUnreadOnly} />
              </div>
            )}
            {quiet && (
              <section aria-labelledby="today" className="mb-7 lg:mb-9">
                <h2 id="today" className="flex min-h-12 items-center gap-x-3 pb-1 text-[22px] font-bold leading-7 text-ink">
                  {words.today}
                  <span className="num text-[15px] font-normal leading-[22px] text-ink-3">{day(today)}</span>
                </h2>
                <Said title={words.noneToday}>{words.noneTodayText}</Said>
              </section>
            )}
            {choices.unreadOnly && blocks.length === 0 && !picks.loading && (
              <div className={`mb-7 lg:mb-9 ${quiet ? "" : "pt-14"}`}>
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
                  {/* The same address read afresh: it works before the page's scripts do. */}
                  <a href={pathname + search} className={TEXT_BUTTON}>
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
  const { words, feed, item, locale } = useHomeView();
  const { filters, place, waiting, list, latest } = data;
  const { pending } = useAsked();
  // While there are no picks, a choice leads to 全部动态, where the reports are.
  const base = waiting ? "/all" : "/";
  const leads = data.unfiltered && !!list?.timeline.cards.length;
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <FeedBar base="/" category={filters.category} jurisdiction={filters.jurisdiction} place={place?.name} words={feed} itemWords={item} locale={locale} />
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
      <div className={`transition-opacity duration-200 ${pending ? "opacity-50" : ""}`}>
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
