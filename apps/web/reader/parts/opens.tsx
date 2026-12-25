// Something few readers look for, behind its name.
import type { ReactNode } from "react";
import { useEntryState } from "../lib/entry-state.ts";
import { Icon } from "../shell/icons.tsx";
import { TEXT_BUTTON } from "./buttons.ts";
import { Collapse } from "./motion.tsx";

/** Opens in place under its button, and is still open on the way back; without scripts it stands there. `before` shares the button's line. */
export function Opens({
  name,
  label,
  before,
  className,
  children,
}: {
  name: string;
  label: string;
  before?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useEntryState(name, false);
  const button = (
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${TEXT_BUTTON} noscript:hidden`}>
      {label} <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
    </button>
  );
  return (
    <div className={className}>
      {before ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 lg:justify-start">
          {before} {button}
        </div>
      ) : (
        button
      )}
      <Collapse open={open}>{children}</Collapse>
      <noscript>
        <p className="text-[15px] font-semibold leading-[22px] text-ink-2">{label}</p>
        {children}
      </noscript>
    </div>
  );
}
