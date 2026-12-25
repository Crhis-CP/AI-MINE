// A choice out of several (TASK-1043): what is chosen and a small arrow, over the device's own list. A phone opens its
// wheel or sheet, a keyboard its menu, and nothing has to be drawn for either. Without scripts the list shows itself.
import type { ComponentProps, ReactNode } from "react";
import { Icon } from "../shell/icons.tsx";

const LOOK = {
  /** A control of its own, beside others. */
  pill: "rounded-full bg-surface pl-4 pr-3 font-semibold text-ink-2 ring-1 ring-inset ring-line",
  /** The same with something chosen that narrows the page. */
  chosen: "rounded-full bg-accent-soft pl-4 pr-3 font-semibold text-accent-ink ring-1 ring-inset ring-accent/25",
  /** In a card's heading. */
  quiet: "-my-2 rounded-control text-ink-3 hover:text-ink",
} as const;

/** `shown` stands for the chosen option; `children` are the options. */
export function Select({
  label,
  shown,
  look = "pill",
  className = "",
  children,
  ...select
}: { label: string; shown: ReactNode; look?: keyof typeof LOOK } & Omit<ComponentProps<"select">, "aria-label">) {
  return (
    <label
      className={`relative inline-flex min-h-11 min-w-0 items-center gap-1.5 text-[15px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${LOOK[look]} ${className}`}
    >
      <span className="num truncate" aria-hidden="true">
        {shown}
      </span>
      <Icon name="chevronDown" size={16} className="shrink-0 opacity-70" />
      <select
        {...select}
        aria-label={label}
        className="absolute inset-0 w-full cursor-pointer appearance-none rounded-full bg-surface text-[16px] text-ink opacity-0 noscript:px-4 noscript:opacity-100"
      >
        {children}
      </select>
    </label>
  );
}

/** A heading that is a choice itself: `children` is the heading, and the device's list of `options` lies over it. */
export function HeadingSelect({
  label,
  options,
  className = "",
  children,
  ...select
}: { label: string; options: ReactNode } & Omit<ComponentProps<"select">, "aria-label">) {
  return (
    <div
      className={`press relative rounded-control has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${className}`}
    >
      {children}
      <select
        {...select}
        aria-label={label}
        className="absolute left-0 top-1/2 h-full min-h-11 w-full -translate-y-1/2 cursor-pointer appearance-none bg-surface text-[16px] text-ink opacity-0 noscript:hidden"
      >
        {options}
      </select>
    </div>
  );
}
