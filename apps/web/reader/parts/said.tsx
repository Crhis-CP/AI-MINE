// The card that speaks where there is nothing to list. A file of its own: a page that says so need not load the rows of
// the others (parts/list.tsx).
import type { ReactNode } from "react";

/** A quiet card that says one thing in the list's place: nothing yet, nothing here, or not read. */
export function Said({ title, children, action, alert = false }: { title: string; children: ReactNode; action?: ReactNode; alert?: boolean }) {
  return (
    <div
      role={alert ? "alert" : undefined}
      className="flex items-start gap-3.5 rounded-panel bg-surface px-[18px] py-[18px] shadow-[var(--shadow-card)] lg:px-[22px] lg:py-5"
    >
      <span aria-hidden="true" className="mt-[9px] size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--ink-4)]" />
      <div className="min-w-0 text-[15px] leading-[22px] text-ink-3">
        <p className="text-[17px] font-semibold leading-[25px] text-ink">{title}</p>
        <p>{children}</p>
        {action && <div className="mt-3 flex flex-wrap gap-x-5">{action}</div>}
      </div>
    </div>
  );
}
