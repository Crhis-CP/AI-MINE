// One of a few ways to look at the same thing (TASK-1071), changed in place. Native radios, so the arrow keys move the
// choice and a screen reader says "1 of 3" with no script of our own.
import { useId } from "react";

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
      className={`inline-flex min-w-0 max-w-full overflow-x-auto rounded-full bg-bg-sunk p-[3px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map(([key, text]) => (
        <label
          key={key}
          className={`flex min-h-11 min-w-11 cursor-pointer items-center justify-center whitespace-nowrap rounded-full text-[15px] transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent ${tight} ${value === key ? "bg-surface font-semibold text-ink shadow-[var(--shadow-card)]" : "text-ink-3 hover:text-ink"}`}
        >
          <input type="radio" name={name} className="sr-only" checked={value === key} onChange={() => onChange(key)} />
          {text}
        </label>
      ))}
    </fieldset>
  );
}
