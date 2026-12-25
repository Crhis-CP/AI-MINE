// A list that shows its first rows and offers the others (TASK-1043): one button for the whole site, which stays where it
// was pressed and takes back what it did. Coming back to the page finds the list as it was left.
import { type ReactNode, type RefObject, useRef } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router";
import { localeOf } from "../i18n/locale.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { openTo, still, TIME } from "../lib/motion.ts";
import { Icon } from "../shell/icons.tsx";
import { TEXT_BUTTON } from "./buttons.ts";
import { Swap } from "./motion.tsx";

const FEWER = { zh: "收起", en: "Show less" } as const;

const appear = (el: Element) => still() || el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TIME.quick, easing: "ease" });

/**
 * Put `list` on the list and draw its first `shown` rows; `more` is the button, null where nothing is left out. `step`:
 * how many a press adds, all of them if not said. `say(n)`: what the button offers, such as 再看 n 条.
 */
export function useMore<T extends HTMLElement>({
  name,
  total,
  first,
  step = Number.POSITIVE_INFINITY,
  say,
  className = "",
}: {
  name: string;
  total: number;
  first: number;
  step?: number;
  say: (rest: number) => string;
  className?: string;
}): { list: RefObject<T | null>; shown: number; more: ReactNode } {
  const list = useRef<T>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useEntryState(name, first);
  const fewer = FEWER[localeOf(useLocation().pathname)];
  // For one row more the button would only take its place.
  const folds = total > first + 1;
  const shown = !folds || asked + 1 >= total ? total : Math.max(first, asked);
  const whole = shown === total;
  const show = () => {
    const el = list.current;
    const before = el?.offsetHeight ?? 0;
    flushSync(() => setAsked(Math.min(total, shown + step)));
    if (!el) return;
    openTo(el, before, el.offsetHeight);
    const added = [...el.children].slice(shown);
    for (const row of added) if (row.getBoundingClientRect().top < window.innerHeight) appear(row);
    // The keyboard goes on with the first of them; the page itself does not move.
    added[0]?.querySelector<HTMLElement>("a[href], button")?.focus({ preventScroll: true });
  };
  const fold = () => {
    const el = button.current!;
    const { top } = el.getBoundingClientRect();
    const [was, before] = [window.scrollY, list.current?.offsetHeight ?? 0];
    flushSync(() => setAsked(first));
    // The button stays under the finger, and what is above it is the beginning of the list again. At the top of the page
    // there is nowhere to go: the rows stay where they are and the room under them closes.
    window.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: "instant" });
    if (!list.current) return;
    if (window.scrollY !== was) appear(list.current);
    else openTo(list.current, before, list.current.offsetHeight, TIME.leave);
  };
  return {
    list,
    shown,
    more: folds && (
      <button ref={button} type="button" aria-expanded={whole} onClick={whole ? fold : show} className={`${TEXT_BUTTON} noscript:hidden ${className}`}>
        <Swap id={whole ? 1 : 0}>{whole ? fewer : say(Math.min(step, total - shown))}</Swap>
        <Icon name="chevronDown" size={16} className={`turn ${whole ? "rotate-180" : ""}`} />
      </button>
    ),
  };
}
