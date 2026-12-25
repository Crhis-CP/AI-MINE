// What was pressed stays under the finger (TASK-1043), whatever the press opens or folds away above it or under it.
import { flushSync } from "react-dom";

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

/** Makes `change`, which may open or close things above `pressed` as well, and leaves `pressed` where it was on the screen. */
export function keepPlace(pressed: Element, change: () => void): void {
  const { top } = pressed.getBoundingClientRect();
  flushSync(change);
  const moved = pressed.getBoundingClientRect().top - top;
  if (moved) window.scrollBy({ top: moved, behavior: "instant" });
}
