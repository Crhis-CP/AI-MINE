import { fmt, useT } from "../../i18n";
import { useTrackedChanges } from "../../lib/tracking.ts";

/** The number beside 追踪 (TASK-1043): how many tracked events have moved since the reader last looked at them. */
export function ChangesMark({ className = "" }: { className?: string }) {
  const count = useTrackedChanges();
  const t = useT();
  if (!count) return null;
  return (
    <span data-changes={count} className={`num rounded-full bg-[var(--gold)] text-center font-bold text-[#1f1505] ${className}`}>
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{fmt(t.shell.changes, { count })}</span>
    </span>
  );
}
