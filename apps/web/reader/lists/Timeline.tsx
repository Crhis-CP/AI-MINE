import { useLocale, useT } from "../i18n/index.ts";
import { monthDay } from "@amp/contracts/time";
import { IconChevronDown } from "./icons.tsx";
import { beijingDate, beijingTime, beijingWeekday, isDateOnlyInstant, NO_TIME } from "../../shared/format.ts";

/** Sticky day header: a quiet row on desktop, a grey full-width bar on phones. */
export function DayHeader({
  day,
  today,
  count,
  collapsed,
  onToggle,
  aside,
}: {
  day: string;
  today: string;
  count: number | null;
  collapsed?: boolean;
  onToggle?: () => void;
  aside?: React.ReactNode;
}) {
  const tl = useT().list;
  const english = useLocale() === "en";
  const noon = new Date(`${day}T12:00:00+08:00`);
  const date = english ? new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "Asia/Shanghai" }).format(noon) : monthDay(day, today);
  const weekday = english ? new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "Asia/Shanghai" }).format(noon) : beijingWeekday(day);
  const short = tl.weekdays.split(",")[new Date(`${day}T12:00:00+08:00`).getUTCDay()] ?? "";
  const phoneRow = (
    <>
      <span className="text-[15px] font-bold text-ink">{day === today ? tl.today : date}</span>
      {day === today && <span className="text-[13.5px] text-ink-4">{date}</span>}
      <span className="text-[13.5px] text-ink-4">{short}</span>
      <span className="ml-auto flex items-center gap-1 text-[13.5px] text-ink-4">
        {count !== null && (
          <span>
            <span className="num">{count}</span> {tl.items}
          </span>
        )}
        {onToggle && <IconChevronDown size={14} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />}
      </span>
    </>
  );
  return (
    <div className="sticky top-[var(--phone-bar-offset,0px)] z-20 -mx-4 bg-daybar px-4 lg:mx-0 lg:bg-bg lg:px-0">
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? tl.expand : tl.collapse}${date}`}
          className="flex h-11 w-full items-center gap-2 text-left lg:hidden"
        >
          {phoneRow}
        </button>
      ) : (
        <div className="flex h-9 items-center gap-2 lg:hidden">{phoneRow}</div>
      )}
      <div className="hidden h-11 items-center gap-3 lg:flex">
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            className="whitespace-nowrap text-left text-[18px] font-semibold leading-6 text-ink"
          >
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
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? tl.expand : tl.collapse}${date}`}
            className="grid size-6 place-items-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink"
          >
            <IconChevronDown size={14} className={`transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`} />
          </button>
        )}
        <span className="text-[14px] text-ink-4">
          {weekday}
          {count !== null && (
            <>
              {" "}
              · <span className="num">{count}</span> {tl.items}
            </>
          )}
        </span>
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
    </div>
  );
}

/**
 * One dated slot: the time, the rail (desktop) and the item. As on the original timeline, the rail is a
 * 1px line from this node's centre to the next one's, so the day reads as one continuous thread.
 */
export function TimelineSlot({
  at,
  sourceTime,
  children,
  fresh = false,
  delay = 0,
  dataKey,
}: {
  at: string;
  sourceTime?: import("@amp/contracts/time-assertion").TimeAssertion | null;
  children: React.ReactNode;
  fresh?: boolean;
  delay?: number;
  dataKey?: string;
}) {
  const tl = useT().list;
  // The anchor orders the site timeline. An explicit source instant can prove that midnight is a real clock time.
  const dateOnly = isDateOnlyInstant(at) && !(sourceTime?.utc && Date.parse(sourceTime.utc) === Date.parse(at) && sourceTime.precision !== "date");
  return (
    <li
      data-card-key={dataKey}
      className={`group/slot grid grid-cols-[minmax(0,1fr)] border-b border-line-soft py-3.5 last:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:py-0 lg:pb-3 lg:last:pb-0 ${fresh ? "animate-fade-up" : ""}`}
      style={fresh ? { animationDelay: `${delay}ms` } : undefined}
    >
      <time
        dateTime={dateOnly ? beijingDate(at) : at}
        title={dateOnly ? tl.dateArchive : tl.siteTimeline}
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
