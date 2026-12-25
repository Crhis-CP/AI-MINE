// What was pressed stays under the finger (TASK-1043), whatever the press opens or folds away above it or under it.
import { flushSync } from "react-dom";

/** How far from the edges of the window what stands beside the page stops (parts/columns.tsx). */
export const MARGIN = 24;

/**
 * Called as a name that stays at the top of the screen, such as a day over its reports, is pressed to fold its rows
 * away. Pressed part-way down, it would leave the page wherever the days below moved up to; the page goes back to where
 * this one begins instead, so the name stays where it was and the next day follows it. `name` is the first thing in the
 * section it names. Answers how much of the section had gone by, for the rows to close from there (Collapse, `past`).
 */
export function holdPlace(name: HTMLElement): number {
  const past = name.getBoundingClientRect().top - name.parentElement!.getBoundingClientRect().top;
  if (past <= 0) return 0;
  window.scrollBy({ top: -past, behavior: "instant" });
  return past;
}

/**
 * Makes `change`, which may open or close things above `pressed` as well, and leaves `pressed` where it was on the
 * screen: the page goes along, or, for what stands beside it, that column alone, as far as there is room for it. Says
 * whether anything went.
 */
export function keepPlace(pressed: Element, change: () => void): boolean {
  const { top } = pressed.getBoundingClientRect();
  const was = window.scrollY;
  flushSync(change);
  const side = pressed.closest<HTMLElement>("[data-side]");
  // It no longer reaches further down than the page beside it.
  const long = side?.style.minHeight;
  if (side) side.style.minHeight = "";
  const by = top - pressed.getBoundingClientRect().top;
  if (!side?.offsetHeight) {
    if (by) window.scrollBy({ top: -by, behavior: "instant" });
    return window.scrollY !== was;
  }
  const [column, cards] = [side.getBoundingClientRect(), side.firstElementChild!.getBoundingClientRect()];
  const goes = Math.min(by, MARGIN - cards.top, column.bottom - cards.bottom);
  side.style.setProperty("--at", `${Math.max(0, cards.top - column.top + goes)}px`);
  if (goes || window.scrollY !== was) return true;
  // What was opened is still to close under the reader's eyes, and the column gives its length back as it does.
  side.style.minHeight = long!;
  return false;
}
