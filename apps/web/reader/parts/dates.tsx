// What comes next (TASK-1043): the soonest stated day counted down to, a bead a day, and the other dates under it. For
// any page whose subject names days ahead: an event, a law, the reader's tracked events.
import type { Locale } from "../i18n/locale.ts";
import { dayLabel, periodLabel, type Soon, type StatedNext, spanLabel, type Upcoming, upcoming } from "../lib/dates.ts";
import { beads } from "./beads.tsx";

const ZH = {
  days: (n: number) => `${n} 天`,
  today: "今天",
  until: (day: string) => `到 ${day}`,
  inDays: (n: number) => `${n} 天后`,
  passed: "已过",
  workedOut: "推算：",
};
const EN: typeof ZH = {
  days: (n) => (n === 1 ? "1 day" : `${n} days`),
  today: "Today",
  until: (day) => `until ${day}`,
  inDays: (n) => (n === 1 ? "in 1 day" : `in ${n} days`),
  passed: "passed",
  workedOut: "Worked out: ",
};
const wordsOf = (locale: Locale) => (locale === "en" ? EN : ZH);

interface View {
  /** The Beijing day the page was made, which days are counted from. */
  today: string;
  locale: Locale;
  /** The language of the reports' own words, where it is not the page's. */
  lang?: string;
}

/** Under a day that the source does not name: how it was worked out. */
export function WorkedOut({ note, locale, lang }: Pick<StatedNext, "note"> & Pick<View, "locale" | "lang">) {
  if (!note) return null;
  return (
    <p className="mt-0.5 text-[13px] leading-[18px] text-ink-4">
      {wordsOf(locale).workedOut}
      <span lang={lang}>{note}</span>
    </p>
  );
}

/** More beads than this and the row says nothing its number does not. */
const DAYS_DRAWN = 30;
/** The days left to a stated day: how many, until when, a bead for each, and what happens then (`soon` of upcoming()). */
export function Countdown({ left, until, day, what, note, today, locale, lang }: Soon & View) {
  const words = wordsOf(locale),
    english = locale === "en",
    date = dayLabel(until, today, english);
  // A span still ahead and a deadline are named in full; a span that has begun is counted to its last day.
  const named = day && until === day.start && (day.end || day.by) ? spanLabel(day, today, english) : left === 0 ? date : words.until(date);
  return (
    <div>
      <p className="flex flex-wrap items-baseline gap-x-2.5">
        <b className="num text-[22px] leading-7 text-ink">{left === 0 ? words.today : words.days(left)}</b>
        <span className="num text-[15px] leading-[22px] text-ink-3">{named}</span>
      </p>
      {left > 0 && left <= DAYS_DRAWN && (
        <div className="day-beads mb-1.5 mt-2" role="img" aria-label={words.inDays(left)}>
          <i />
          {left > 1 && <span className="bead-row" style={beads(left - 1)} />}
          <i />
        </div>
      )}
      <p lang={lang} className="mt-1 text-[15px] leading-6 text-ink-2">
        {what}
      </p>
      <WorkedOut note={note} locale={locale} lang={lang} />
    </div>
  );
}

function StatedDate({ entry, today, locale, lang }: { entry: Upcoming } & View) {
  const passed = entry.left !== null && entry.left < 0;
  // The reports' own wording of the date, put into English where it is a day or one of the usual periods.
  const english = locale !== "en" ? null : entry.day ? spanLabel(entry.day, today, true) : periodLabel(entry.when);
  return (
    <li data-open={entry.day ? undefined : ""} data-passed={passed ? "" : undefined}>
      <p className={`text-[15px] font-bold leading-[22px] first-letter:uppercase ${passed ? "text-ink-4" : "text-ink"}`}>
        {english ?? <span lang={lang}>{entry.when}</span>}
        {passed && <span className="ml-2 text-[13px] font-normal">{wordsOf(locale).passed}</span>}
      </p>
      <p lang={lang} className={`mt-0.5 text-[15px] leading-[22px] ${passed ? "text-ink-4" : "text-ink-2"}`}>
        {entry.what}
      </p>
      <WorkedOut note={entry.note} locale={locale} lang={lang} />
    </li>
  );
}

/** Everything stated to come: the soonest day counted down to, the rest in order, those gone by last. */
export function DatesAhead({ next, ...view }: { next: readonly StatedNext[] } & View) {
  const { soon, rest } = upcoming(next, view.today);
  return (
    <>
      {soon && <Countdown {...soon} {...view} />}
      {rest.length > 0 && (
        <ol className={`date-path ${soon ? "mt-4 border-t border-line-soft pt-4" : ""}`}>
          {rest.map((entry) => (
            <StatedDate key={`${entry.when}|${entry.what}`} entry={entry} {...view} />
          ))}
        </ol>
      )}
    </>
  );
}
