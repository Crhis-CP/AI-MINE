// A day out of many (TASK-1071): a button over the device's own calendar, as Select is over its list. A phone opens its
// wheel or sheet; on a wide screen the field shows itself while it is in use, so that a day can be typed as well.
import { useEffect, useRef } from "react";
import { Icon } from "../shell/icons.tsx";

/** `value` is the day being shown; one outside `min` and `max`, or typed only in part, is not taken. */
export function DayPicker({ label, value, min, max, onPick }: { label: string; value: string; min: string; max: string; onPick: (day: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  // Written into only when the day came from elsewhere: a day half typed is left alone.
  useEffect(() => {
    if (field.current && field.current.value !== value) field.current.value = value;
  }, [value]);
  return (
    <label className="relative -my-2 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-end gap-1.5 text-[15px] leading-[22px] text-ink-3 transition-colors hover:text-ink lg:min-w-[148px] noscript:hidden">
      <Icon name="calendar" size={19} />
      <span className="max-lg:hidden" aria-hidden="true">
        {label}
      </span>
      <input
        ref={field}
        type="date"
        aria-label={label}
        defaultValue={value}
        min={min}
        max={max}
        onClick={(event) => {
          // A browser that will not open it by script opens it by its own button.
          try {
            event.currentTarget.showPicker();
          } catch {}
        }}
        onChange={({ target }) => {
          if (target.value >= min && target.value <= max) onPick(target.value);
        }}
        className="num absolute inset-0 w-full cursor-pointer rounded-control bg-surface px-2 text-[16px] text-ink opacity-0 outline-2 outline-offset-[-2px] outline-accent lg:text-[15px] lg:focus-visible:opacity-100"
      />
    </label>
  );
}
