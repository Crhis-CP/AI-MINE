// The head of the home page (TASK-1043): the one event that matters most now, told as its own page tells it: where it
// stands, why it is worth reading, how long until the next stated day. Beside it on a wide screen, the way it came.
import { beijingDate, beijingTime } from "@amp/contracts/time";
import { isDateOnlyInstant } from "../../app/lib/format.ts";
import { markRead } from "../../app/lib/local-state.ts";
import { categoryName, dayOnly } from "../feed/card.tsx";
import { spanLabel } from "../lib/dates.ts";
import { outletName } from "../lib/outlet.ts";
import { BeadRow, StateDot } from "../parts/beads.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Countdown } from "../parts/dates.tsx";
import { Headline } from "../parts/headline.tsx";
import { IntentLink } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { SECTION } from "../story/sections.ts";
import { KeepRow } from "./keep.tsx";
import type { EventLine, LeadStep, LeadStory, Row } from "./model.ts";
import { readRow, rowMarks, Score } from "./rows.tsx";
import { copyOf, useHomeView } from "./view.tsx";

/** What the server told of the event it found to lead the page. */
export interface ToldLead {
  key: string;
  /** Its title in the pieces a line may end between. */
  title: string[];
  /** Null for a report that stands alone, and for an event that could not be read. */
  story: LeadStory | null;
}

/** `told` is null when the browser leaves out what the server led with: arrivals are held back while a withdrawal is read. */
export function Lead({ row, told, line, read }: { row: Row; told: ToldLead | null; line: EventLine | undefined; read: boolean }) {
  const { words, english, contentLang, locale, to, today, day, dayName } = useHomeView();
  const { item, anchor_at } = row.top;
  const copy = copyOf(item, english);
  const story = told?.story ?? null;
  const report = { to: to(`/items/${item.id}`), onClick: () => markRead(item.id) };
  const event = row.event ? { to: to(`/story/${row.event}`), onClick: readRow(row) } : null;
  const now = story?.latest ?? null;
  const moment = (iso: string, dateOnly = isDateOnlyInstant(iso)) => `${day(beijingDate(iso))}${dateOnly ? "" : ` ${beijingTime(iso)}`}`;
  return (
    <section aria-labelledby="lead" {...rowMarks(row)} className="pb-9 pt-3.5 lg:pb-12 lg:pt-2">
      <div className="flex gap-2">
        <span className="flex h-[18px] items-center">
          <StateDot />
        </span>
        <ul className="ev-facts text-[13px] font-semibold leading-[18px] text-ink-3">
          <li>{words.topOf(dayName(beijingDate(anchor_at)))}</li>
          {item.category && <li>{categoryName(item.category.code, item.category.label, locale)}</li>}
          {item.score !== null && <Score score={item.score} first />}
          {read && <li>{words.read}</li>}
        </ul>
      </div>
      <h1
        id="lead"
        lang={story ? contentLang : copy.lang}
        className="ev-headline mt-2.5 max-w-[19em] text-[34px] font-bold leading-[43px] text-ink lg:mt-3 xl:text-[44px] xl:leading-[54px]"
      >
        {/* The padding only widens what a finger can press: it takes no room between the lines. */}
        <IntentLink {...((story && event) || report)} className="feed-title py-1 hover:text-accent">
          {told ? <Headline parts={told.title} /> : copy.title}
        </IntentLink>
      </h1>
      {(now || copy.guide) && (
        <p className="mt-3.5 max-w-[42em] text-[17px] leading-7 text-ink-2">
          {now && <b className="mr-2 text-ink">{words.now}</b>} <span lang={now ? contentLang : copy.lang}>{now ?? copy.guide}</span>
        </p>
      )}
      <ul className="ev-facts mt-2 text-[13px] leading-[18px] text-ink-4">
        {story && story.reports > 1 ? (
          <>
            <li className="num">{words.outlets(story.outlets)}</li>
            <li className="num">{words.reports(story.reports)}</li>
            <li className="num">{words.updated(moment(story.latestAt))}</li>
          </>
        ) : (
          <>
            <li>{outletName(item.publisher_name)}</li>
            <li className="num">{moment(anchor_at, dayOnly(row.top))}</li>
          </>
        )}
      </ul>
      {(item.reason || story?.soon) && (
        <dl className="mt-5 grid max-w-[760px] gap-x-5 gap-y-4 border-t border-line pt-[18px] lg:mt-6 lg:grid-cols-[max-content_minmax(0,1fr)] lg:pt-[22px]">
          {item.reason && (
            <div className="grid gap-y-0.5 lg:col-span-2 lg:grid-cols-subgrid">
              <dt className="text-[13px] font-semibold leading-5 text-ink-3 lg:min-w-[5em] lg:leading-7">{words.why}</dt>
              <dd lang={contentLang} className="text-[17px] leading-7 text-ink-2">
                {item.reason}
              </dd>
            </div>
          )}
          {story?.soon && (
            <div className="grid gap-y-0.5 lg:col-span-2 lg:grid-cols-subgrid">
              <dt className="text-[13px] font-semibold leading-5 text-ink-3 lg:min-w-[5em] lg:leading-7">{words.left}</dt>
              <dd>
                <Countdown {...story.soon} today={today} locale={locale} lang={contentLang} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {/* On a phone the second button has room for its longer word from the first: pressing it moves nothing beside it. */}
      <div className="mt-6 grid grid-cols-[minmax(0,1fr)_minmax(max-content,39%)] gap-2.5 lg:mt-7 lg:flex lg:gap-3">
        <IntentLink {...(event ?? report)} className={`${ACTION} bg-accent text-accent-contrast max-lg:px-4`}>
          {event ? words.unfold : words.readReport}
          <Icon name="arrowRight" size={18} className="max-[359px]:hidden" />
        </IntentLink>
        <KeepRow event={row.event} report={item.id} place={line?.place} large />
      </div>
    </section>
  );
}

/** As many beads as a row has room for, in the narrower column beside the list and in the wider one. */
const BEADS = { narrow: 24, wide: 31 };
/** The way it came, newest first: what is stated to come, its newest steps, how many lie between, and the first. */
export function LeadPath({ story: { soon, steps, recent, first }, path }: { story: LeadStory; path: string }) {
  const { words, contentLang, english, today, day } = useHomeView();
  if (steps < 2) return null;
  const between = steps - recent.length - (first ? 1 : 0);
  const step = ({ id, title, day: on }: LeadStep, now: boolean, sameDay: boolean) => (
    <li key={id} data-now={now ? "" : undefined} data-same-day={sameDay ? "" : undefined}>
      {!sameDay && <p className={`num text-[13px] font-semibold leading-[18px] ${now ? "text-accent-ink" : "text-ink-3"}`}>{day(on)}</p>}
      <p lang={contentLang} className={`text-[15px] leading-[22px] ${now ? "font-semibold text-ink" : "text-ink-2"}`}>
        {title}
      </p>
    </li>
  );
  return (
    <section aria-labelledby="lead-path" className="hidden rounded-panel bg-surface px-[22px] py-5 shadow-[var(--shadow-card)] lg:block">
      <h2 id="lead-path" className="num text-[17px] font-bold leading-6 text-ink">
        {words.steps(steps)}
      </h2>
      <ol className="ev-path mt-3.5">
        {soon?.day && (
          <li data-next="">
            <p className="num text-[13px] font-semibold leading-[18px] text-ink-3 first-letter:uppercase">{spanLabel(soon.day, today, english)}</p>
            <p lang={contentLang} className="text-[15px] leading-[22px] text-ink-2">
              {soon.what}
            </p>
          </li>
        )}
        {recent.map((one, i) => step(one, i === 0, i > 0 && one.day === recent[i - 1]!.day))}
        {between > 0 && (
          <li data-skip="">
            <p className="num flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] leading-[18px] text-ink-4">
              {between <= BEADS.wide && <BeadRow n={between} className={between > BEADS.narrow ? "hidden xl:block" : undefined} />}
              {words.between(between)}
            </p>
          </li>
        )}
        {first && step(first, false, false)}
      </ol>
      <IntentLink to={`${path}#${SECTION.timeline}`} className={`${TEXT_BUTTON} mt-1.5`}>
        {words.allSteps} <Icon name="chevronRight" size={16} />
      </IntentLink>
    </section>
  );
}
