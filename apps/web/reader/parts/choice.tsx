// One of a few ways to look at the same thing (TASK-1071), changed in place. Native radios, so the arrow keys move the
// choice and a screen reader says "1 of 3" with no script of our own.
import { useId } from "react";
import { THUMB } from "../feed/ui.tsx";
import { Glide } from "./motion.tsx";

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [value: T, label: string]>;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  // Four choices are set closer on a phone; what still does not fit is swiped to.
  const tight = options.length > 3 ? "px-2.5 sm:px-4" : "px-4 max-[359px]:px-3";
  return (
    <fieldset
      data-glide-track=""
      className={`relative inline-flex min-w-0 max-w-full overflow-x-auto rounded-full bg-bg-sunk p-[3px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map(([key, text]) => (
        <label
          key={key}
          className={`press relative flex min-h-11 min-w-11 cursor-pointer items-center justify-center whitespace-nowrap rounded-full text-[15px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent ${tight} ${value === key ? "font-semibold text-ink" : "text-ink-3 hover:text-ink"}`}
        >
          {value === key && <Glide id={name} className={`${THUMB} inset-0`} />}
          <input type="radio" name={name} className="sr-only" checked={value === key} onChange={() => onChange(key)} />
          <span className="relative z-[1]">{text}</span>
        </label>
      ))}
    </fieldset>
  );
}
