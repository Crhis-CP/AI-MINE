// A raised card that says one thing under one heading (TASK-1043, TASK-1071), for the pages of an event, a law and a set
// of rules.
import type { ReactNode } from "react";

/**
 * `lead` sections are what the page is for; the others stand beside them on a wide screen, with a smaller heading.
 * `kind` says over a heading that is a name what the named thing is here.
 */
export function Section({
  id,
  title,
  kind,
  note,
  end,
  lead = false,
  className = "",
  children,
}: {
  id: string;
  title: ReactNode;
  kind?: string;
  note?: ReactNode;
  end?: ReactNode;
  lead?: boolean;
  className?: string;
  children: ReactNode;
}) {
  // Focusable by the page alone: a jump to a section takes the keyboard with it.
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className={`relative scroll-mt-16 rounded-panel outline-none bg-surface px-[18px] shadow-[var(--shadow-card)] ${lead ? "py-5 lg:px-7 lg:py-6" : "py-[18px] lg:px-[22px] lg:py-5"} ${className}`}
    >
      {kind && <p className="mb-0.5 text-[13px] leading-[18px] text-ink-4">{kind}</p>}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-title`} className={`font-bold ${lead ? "text-[22px] leading-7" : "text-[17px] leading-6"}`}>
          {title}
        </h2>
        {note && <p className="text-[13px] leading-[18px] text-ink-4">{note}</p>}
        {end}
      </div>
      {children}
    </section>
  );
}
