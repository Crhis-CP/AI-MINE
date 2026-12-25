// The number beside 追踪 (TASK-1043): how many of what the reader tracks have moved since they last looked at them.
import { useRef } from "react";
import { useTrackedChanges } from "../../app/lib/tracking.ts";
import { fill, type Words } from "../i18n/locale.ts";
import { Swap, usePresence } from "../parts/motion.tsx";

export function ChangesMark({ words, className = "" }: { words: Words; className?: string }) {
  const count = useTrackedChanges();
  const { ref, mounted, on } = usePresence<HTMLSpanElement>(count > 0);
  // The number it had stays in it while it goes.
  const last = useRef(count);
  if (count) last.current = count;
  if (!mounted) return null;
  return (
    <span ref={ref} data-on={on} data-changes={count} className={`mark num rounded-full bg-[var(--gold)] text-center font-bold text-[#1f1505] ${className}`}>
      <span aria-hidden="true">
        <Swap id={last.current} roll>
          {last.current > 99 ? "99+" : last.current}
        </Swap>
      </span>
      <span className="sr-only">{fill(words.changes, { count })}</span>
    </span>
  );
}
