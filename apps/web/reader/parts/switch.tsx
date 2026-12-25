// On or off. A file of its own: a page with one switch need not load the rows of a list (parts/list.tsx).

/** On or off, with its name before it. */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="inline-flex min-h-11 items-center gap-2.5 text-[15px] text-ink-3 hover:text-ink noscript:hidden"
    >
      {label}
      <Knob on={on} />
    </button>
  );
}

/** The knob of a switch, for a row that is one as a whole. */
export function Knob({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-knob={on}
      className={`relative h-6 w-[38px] shrink-0 rounded-full ring-1 ring-inset transition-colors duration-[var(--move)] ${on ? "bg-accent ring-accent" : "bg-line-strong ring-line-strong"}`}
    >
      <span
        className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-[0_1px_2px_rgba(34,30,25,0.25)] turn ${on ? "translate-x-[14px]" : ""}`}
      />
    </span>
  );
}
