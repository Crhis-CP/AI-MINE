// What a list is narrowed to, on a phone (TASK-1043): said beside the mark in the bar, and changed in the sheet that
// opens from there. A choice applies as it is made. Addresses are the caller's, in the page's language.
import type { ReactNode } from "react";
import { Icon } from "../shell/icons.tsx";
import { Link } from "./link.tsx";

/**
 * For what takes itself away as it is pressed, such as the way out of a condition: a keyboard goes on from the
 * conditions (`data-filters`), those of this width.
 */
export const toFilters = ({ detail }: { detail: number }): void => {
  if (!detail) for (const control of document.querySelectorAll<HTMLElement>("[data-filters]")) control.focus();
};

/** What is chosen now, in the bar; pressing it opens the sheet. `chosen`: whether anything narrows the list. */
export function FilterCapsule({ shown, chosen, label, open, onOpen }: { shown: string; chosen: boolean; label: string; open: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-filters=""
      aria-label={label}
      aria-expanded={open}
      onClick={onOpen}
      className="press flex h-11 min-w-0 items-center text-[15px] font-semibold noscript:hidden"
    >
      <span
        className={`flex h-[38px] min-w-0 items-center gap-1 rounded-full pl-[13px] pr-2.5 max-[359px]:gap-0.5 max-[359px]:pl-2.5 max-[359px]:pr-1.5 ${chosen ? "bg-accent-soft text-accent-ink" : "bg-surface text-ink-2 shadow-[var(--shadow-card)]"}`}
      >
        <span className="truncate">{shown}</span>
        <Icon name="chevronDown" size={16} className="shrink-0 opacity-70" />
      </span>
    </button>
  );
}

/** One condition in the sheet: its name, what sets it, and a word on what it goes by. */
export function SheetField({ name, note, children }: { name: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={name} className="mb-5">
      <h3 className="mb-2 text-[13px] font-semibold leading-[18px] text-ink-3">{name}</h3>
      {children}
      {note && <p className="mt-2 text-[13px] leading-[18px] text-ink-4">{note}</p>}
    </section>
  );
}

/** One of a few, all of them in view. */
export function ChoiceGrid({ choices, onChosen }: { choices: Array<{ key: string; label: string; to: string; on: boolean }>; onChosen: () => void }) {
  return (
    <ul className="grid grid-cols-2 gap-2">
      {choices.map(({ key, label, to, on }) => (
        <li key={key}>
          <Link
            to={to}
            onClick={onChosen}
            aria-current={on ? "true" : undefined}
            className={`press flex h-full min-h-11 items-center justify-between gap-1.5 rounded-control px-3.5 py-2 text-[15px] leading-[22px] ring-1 ring-inset ${on ? "bg-accent-soft font-semibold text-accent-ink ring-accent/25" : "text-ink-2 ring-line"}`}
          >
            {label}
            {on && <Icon name="check" size={16} className="shrink-0" />}
          </Link>
        </li>
      ))}
    </ul>
  );
}
