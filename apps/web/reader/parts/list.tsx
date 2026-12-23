// What a list read in one go is made of (TASK-1043): a day's name over its rows, a row that opens in place, the switch
// that leaves some out, and the card that speaks where there is nothing to list. The home page's events and the laws'
// pages share them.
import { type ReactNode, useId } from "react";
import { Collapse, IntentLink } from "../feed/ui.tsx";
import { holdPlace } from "../lib/hold-place.ts";
import { Icon } from "../shell/icons.tsx";
import { StateDot } from "./beads.tsx";

/** The card rows stand in, and the rule between them. */
export const ROW_CARD = "overflow-hidden rounded-panel bg-surface shadow-[var(--shadow-card)]";
export const ROWS = "divide-y divide-line-soft";

/**
 * A name over what it holds, such as a day over its rows. It stays at the top of the screen while they go by, and folds
 * them away when pressed. `room` leaves its end free for a switch that stands there.
 */
export function Fold({
  title,
  note,
  open,
  onToggle,
  room = false,
  children,
}: {
  title: string;
  note?: ReactNode;
  open: boolean;
  onToggle: () => void;
  room?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="mb-7 lg:mb-9">
      <h2 id={id} className={`sticky top-[var(--phone-bar-offset,0px)] z-20 -mx-4 bg-bg pl-4 lg:-mx-1 lg:pl-1 ${room ? "pr-[132px]" : "pr-4 lg:pr-1"}`}>
        <button
          type="button"
          aria-expanded={open}
          onClick={(event) => {
            if (open) holdPlace(event.currentTarget.parentElement!);
            onToggle();
          }}
          className="flex min-h-12 flex-wrap items-center gap-x-2.5 pb-1 text-left"
        >
          <span className="num text-[22px] font-bold leading-7 text-ink">{title}</span>
          <span className="flex items-center gap-x-2.5">
            {note && <span className="num text-[15px] font-normal leading-[22px] text-ink-3">{note}</span>}
            <Icon name="chevronDown" size={16} className={`text-ink-4 transition-transform duration-200 noscript:hidden ${open ? "" : "-rotate-90"}`} />
          </span>
        </button>
      </h2>
      {/* A card's edge is a shadow, which the fold would cut off without the margin around it. */}
      <Collapse open={open} className="-mx-1">
        <div className="mx-1 mb-1">{children}</div>
      </Collapse>
    </section>
  );
}

/**
 * What a row's `li` holds: what it is, a line of facts under it and what comes next, all of it one link, and beside it
 * the arrow that opens `children` under the row. `place` is its number in the list; `next` stands at the row's end where
 * there is room, or else under the facts.
 */
export function OpenRow({
  place,
  title,
  lang,
  to,
  onFollow,
  read = false,
  facts,
  next,
  open,
  onToggle,
  toggleLabel,
  children,
}: {
  place?: number;
  title: string;
  lang?: string;
  to: string;
  onFollow?: () => void;
  read?: boolean;
  facts: ReactNode;
  next?: ReactNode;
  open: boolean;
  onToggle: () => void;
  toggleLabel: string;
  children: ReactNode;
}) {
  const detail = useId();
  const numbered = place !== undefined;
  return (
    <>
      <div
        className={`relative grid items-center gap-x-2.5 py-3.5 pl-4 pr-1 transition-colors has-[.feed-title:active]:bg-surface-2 lg:gap-x-3.5 lg:py-[15px] lg:pl-[22px] lg:pr-2 ${
          numbered
            ? "grid-cols-[22px_minmax(0,1fr)_44px] lg:grid-cols-[26px_minmax(0,1fr)_44px] xl:grid-cols-[26px_minmax(0,1fr)_auto_44px]"
            : "grid-cols-[minmax(0,1fr)_44px] xl:grid-cols-[minmax(0,1fr)_auto_44px]"
        }`}
      >
        {numbered && (
          <span aria-hidden="true" className="num self-start text-[17px] font-bold leading-[25px] text-ink-4">
            {place}
          </span>
        )}
        <div className="min-w-0">
          <h3 lang={lang} className={`text-pretty text-[17px] leading-[25px] ${read ? "text-ink-3" : "font-semibold text-ink"}`}>
            <IntentLink to={to} onClick={onFollow} className="feed-title transition-colors after:absolute after:inset-0 after:content-[''] hover:text-accent">
              {title}
            </IntentLink>
          </h3>
          {/* The facts stand over the link that covers the row; a press on them is a press on it. */}
          <div className="pointer-events-none">{facts}</div>
        </div>
        {next && (
          <p
            className={`num row-start-2 mt-1.5 flex items-center gap-2 text-[15px] leading-[22px] text-ink-2 xl:row-start-1 xl:mt-0 xl:whitespace-nowrap ${numbered ? "col-start-2 xl:col-start-3" : "col-start-1 xl:col-start-2"}`}
          >
            <StateDot />
            {next}
          </p>
        )}
        <button
          type="button"
          aria-label={toggleLabel}
          aria-expanded={open}
          aria-controls={open ? detail : undefined}
          onClick={onToggle}
          className="relative z-10 -col-end-1 row-span-2 row-start-1 grid size-11 place-items-center self-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink xl:row-span-1 noscript:hidden"
        >
          <Icon name="chevronDown" size={20} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      <Collapse open={open}>
        <div id={detail} className={`pb-3 pr-4 lg:pb-4 lg:pr-[22px] ${numbered ? "pl-12 lg:pl-[62px]" : "pl-4 lg:pl-[22px]"}`}>
          {children}
        </div>
      </Collapse>
    </>
  );
}

/** On or off, with its name before it. */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="inline-flex min-h-11 items-center gap-2.5 text-[15px] text-ink-3 transition-colors hover:text-ink noscript:hidden"
    >
      {label}
      <span
        aria-hidden="true"
        className={`relative h-6 w-[38px] shrink-0 rounded-full ring-1 ring-inset transition-colors ${on ? "bg-accent ring-accent" : "bg-line-strong ring-line-strong"}`}
      >
        <span
          className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-[0_1px_2px_rgba(34,30,25,0.25)] transition-transform duration-200 ease-[var(--ease-ios)] ${on ? "translate-x-[14px]" : ""}`}
        />
      </span>
    </button>
  );
}

/** A quiet card that says one thing in the list's place: nothing yet, nothing here, or not read. */
export function Said({ title, children, action, alert = false }: { title: string; children: ReactNode; action?: ReactNode; alert?: boolean }) {
  return (
    <div
      role={alert ? "alert" : undefined}
      className="flex items-start gap-3.5 rounded-panel bg-surface px-[18px] py-[18px] shadow-[var(--shadow-card)] lg:px-[22px] lg:py-5"
    >
      <StateDot hollow className="mt-[9px]" />
      <div className="min-w-0 text-[15px] leading-[22px] text-ink-3">
        <p className="text-[17px] font-semibold leading-[25px] text-ink">{title}</p>
        <p>{children}</p>
        {action && <div className="mt-3 flex flex-wrap gap-x-5">{action}</div>}
      </div>
    </div>
  );
}
