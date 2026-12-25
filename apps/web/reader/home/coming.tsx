// What the events of late say comes next (TASK-1043), by day, from today on. Every entry leads to its event.
import { type ReactNode, useMemo } from "react";
import { spanLabel } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Icon } from "../shell/icons.tsx";
import { type DayAhead, daysAhead } from "./model.ts";
import { type Milestones, readMilestones, useSecondTry } from "./reads.ts";
import { useHomeView } from "./view.tsx";

/** The card everything beside the list stands in. */
export const ASIDE = "rounded-panel bg-surface px-[18px] py-[18px] shadow-[var(--shadow-card)] lg:px-[22px] lg:py-5";
export function Aside({ id, title, end, className = "", children }: { id: string; title: string; end?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`${ASIDE} ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id={id} className="text-[17px] font-bold leading-6 text-ink">
          {title}
        </h2>
        {end}
      </div>
      {children}
    </section>
  );
}

/** What could not be read, and asking for it again. */
export function AsideFailed({ children, retry }: { children: ReactNode; retry: () => void }) {
  const { words } = useHomeView();
  return (
    <p role="alert" className="mt-2 flex flex-wrap items-center gap-x-4 text-[15px] leading-[22px] text-ink-3">
      {children}
      <button type="button" onClick={retry} className={TEXT_BUTTON}>
        {words.retry}
      </button>
    </p>
  );
}

/** Grey lines where text is about to stand. */
export function AsidePending({ lines, label }: { lines: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="mt-4 space-y-5">
      {Array.from({ length: lines }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines are all alike.
        <div key={i} aria-hidden="true">
          <div className="skeleton h-3.5 w-1/3" />
          <div className={`skeleton mt-2.5 h-3.5 ${["w-11/12", "w-2/3", "w-4/5"][i % 3]}`} />
        </div>
      ))}
    </div>
  );
}

const DAY_ITEMS = 2;
function Items({ entry: { key, items } }: { entry: DayAhead }) {
  const { words, contentLang, to } = useHomeView();
  const [open, setOpen] = useEntryState(`coming|${key}`, false);
  const { list, revealFrom } = useReveal<HTMLUListElement>();
  const shown = open || items.length <= DAY_ITEMS + 1 ? items : items.slice(0, DAY_ITEMS);
  return (
    <>
      <ul ref={list}>
        {shown.map(({ what, event }) => (
          <li key={`${event.id}|${what}`}>
            <IntentLink to={to(`/story/${event.id}`)} className="group block py-1.5">
              <span lang={contentLang} className="block text-pretty text-[15px] leading-[22px] text-ink transition-colors group-hover:text-accent">
                {event.title}
              </span>
              {what !== event.title && (
                <span lang={contentLang} className="mt-0.5 block text-pretty text-[13px] leading-[18px] text-ink-3">
                  {what}
                </span>
              )}
            </IntentLink>
          </li>
        ))}
      </ul>
      {shown.length < items.length && (
        <button
          type="button"
          onClick={() => {
            revealFrom(shown.length);
            setOpen(true);
          }}
          className={`${TEXT_BUTTON} !font-normal !text-ink-3 hover:!text-accent`}
        >
          {words.alsoThatDay(items.length - shown.length)} <Icon name="chevronDown" size={16} />
        </button>
      )}
    </>
  );
}

const DAYS_SHOWN = 5;
export function Coming({ given }: { given: Milestones | null }) {
  const { words, today, english, day } = useHomeView();
  const { value, failed, retry } = useSecondTry(given, readMilestones);
  const days = useMemo(() => value && daysAhead(value, today), [value, today]);
  const [all, setAll] = useEntryState("coming", false);
  const { list, revealFrom } = useReveal<HTMLOListElement>();
  // Today heads the way ahead, with what falls on it.
  const now = days?.find((entry) => entry.day.start === today && !entry.day.end) ?? null;
  const ahead = days?.filter((entry) => entry !== now) ?? [];
  const shown = all || ahead.length <= DAYS_SHOWN + 1 ? ahead : ahead.slice(0, DAYS_SHOWN);
  return (
    <Aside id="coming" title={words.coming}>
      {failed ? (
        <AsideFailed retry={retry}>{words.daysFailed}</AsideFailed>
      ) : !days ? (
        <AsidePending lines={4} label={words.loading} />
      ) : !days.length ? (
        <p className="mt-2 text-[15px] leading-[22px] text-ink-3">{words.noDays}</p>
      ) : (
        <>
          <ol ref={list} className="date-path mt-4">
            <li data-today="">
              <p className="num text-[15px] font-bold leading-[22px] text-ink">
                {words.today} <span className="ml-1 text-[13px] font-normal text-ink-3">{day(today)}</span>
              </p>
              {now && <Items entry={now} />}
            </li>
            {shown.map((entry) => (
              <li key={entry.key}>
                <p className="num text-[15px] font-bold leading-[22px] text-ink">
                  <span className="inline-block first-letter:uppercase">{spanLabel(entry.day, today, english)}</span>
                  <span className="ml-2 text-[13px] font-normal text-ink-3">
                    {entry.day.start < today || entry.left === 0 ? words.untilDay(entry.left) : words.inDays(entry.left)}
                  </span>
                </p>
                <Items entry={entry} />
              </li>
            ))}
          </ol>
          {shown.length < ahead.length && (
            <button
              type="button"
              onClick={() => {
                revealFrom(shown.length + 1);
                setAll(true);
              }}
              className={`${TEXT_BUTTON} mt-1`}
            >
              {words.moreDays(ahead.length - shown.length)} <Icon name="chevronDown" size={16} />
            </button>
          )}
        </>
      )}
    </Aside>
  );
}
