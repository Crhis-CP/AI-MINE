// The number beside 追踪 (TASK-1043): how many of what the reader tracks have moved since they last looked at them.
import { useTrackedChanges } from "../../app/lib/tracking.ts";
import { fill, type Words } from "../i18n/locale.ts";

export function ChangesMark({ words, className = "" }: { words: Words; className?: string }) {
  const count = useTrackedChanges();
  if (!count) return null;
  return (
    <span data-changes={count} className={`num rounded-full bg-[var(--gold)] text-center font-bold text-[#1f1505] ${className}`}>
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">{fill(words.changes, { count })}</span>
    </span>
  );
}
