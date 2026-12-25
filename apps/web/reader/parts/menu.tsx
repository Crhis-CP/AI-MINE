// A small menu hanging from its button (TASK-0903): it grows out of the corner it hangs by and goes back there.
import { type KeyboardEvent as KeyPress, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePresence } from "./motion.tsx";

/**
 * While `open`, a press anywhere else closes it and does nothing more: the reader meant to put it away, not to press
 * what lies there. `box` holds the button and what hangs from it.
 */
export function usePutAway(box: RefObject<HTMLElement | null>, open: () => boolean, close: () => void): void {
  const now = useRef({ open, close });
  now.current = { open, close };
  useEffect(() => {
    let spent = false;
    const down = (event: PointerEvent) => {
      spent = false;
      // While the page turns from light to dark it is a picture, which this same press takes away (shell/ThemeToggle.tsx).
      const at = event.target === document.documentElement ? document.elementFromPoint(event.clientX, event.clientY) : event.target;
      if (!now.current.open() || box.current?.contains(at as Node)) return;
      now.current.close();
      spent = true;
    };
    // A press that turns into a scroll is one.
    const cancel = () => {
      spent = false;
    };
    const click = (event: MouseEvent) => {
      if (!spent) return;
      spent = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    // After the window has heard of the press, and before React hears of the click.
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("click", click, true);
    };
  }, [box]);
}

/** The panel of a menu, wherever one hangs. */
export const PANEL = "float absolute z-50 max-h-[calc(100dvh-72px)] overflow-y-auto overscroll-contain rounded-card bg-raised shadow-[var(--shadow-pop)]";

/**
 * Closes on an outside press, Escape, choosing an entry or moving on with Tab. Opened by a key it is entered at once,
 * and the arrows go through it. A round icon button with the panel under its right end, unless the page gives the
 * button (`className`) and the panel's place (`panel`).
 */
export function Menu({
  trigger,
  label,
  className,
  panel = "right-0 top-[calc(100%+6px)] origin-top-right",
  children,
}: {
  trigger: ReactNode;
  label: string;
  className?: string;
  panel?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { ref: sheet, mounted, on } = usePresence<HTMLDivElement>(open);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  const entries = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  /** What had the focus goes with the panel: the button takes it back. */
  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  }, []);
  const onArrow = (event: KeyPress) => {
    const all = entries(),
      at = all.indexOf(document.activeElement as HTMLElement);
    const step = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    if (open) return all.at(step % all.length)?.focus();
    byKey.current = true;
    setOpen(true);
  };
  // In the update that opens it, so the keys pressed next go to it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only its opening moves the focus.
  useLayoutEffect(() => {
    if (open && byKey.current) entries()[0]?.focus();
    byKey.current = false;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, close]);
  usePutAway(
    ref,
    () => open,
    () => setOpen(false),
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the menu's button and entries inside it.
    <div
      ref={ref}
      className="relative"
      onKeyDown={onArrow}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          // A key's press has no point on the screen.
          byKey.current = event.detail === 0;
          setOpen(!open);
        }}
        className={
          className ??
          `press inline-flex size-10 items-center justify-center rounded-full ${open ? "bg-bg-sunk text-ink" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`
        }
      >
        {trigger}
      </button>
      {mounted && (
        <div ref={sheet} data-on={on} inert={!open} role="menu" className={`${PANEL} min-w-[184px] p-1.5 ${panel}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon, children, onSelect }: { icon?: ReactNode; children: ReactNode; onSelect: () => void }) {
  return (
    <button
      role="menuitem"
      type="button"
      onClick={onSelect}
      className="press-row flex min-h-11 w-full items-center gap-2.5 whitespace-nowrap rounded-control px-2.5 text-left text-[15px] text-ink-2 hover:bg-bg-sunk hover:text-ink"
    >
      {icon && <span className="text-ink-4">{icon}</span>}
      {children}
    </button>
  );
}
