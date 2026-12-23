// A name that stays at the top of the screen while its rows go by (TASK-1043), such as a day over its reports.

/**
 * Called as such a name is pressed to fold its rows away. Pressed part-way down, it would leave the page wherever the
 * days below moved up to; the page goes back to where this one begins instead, so the name stays under the finger and
 * the next day follows it. `name` is the first thing in the section it names.
 */
export function holdPlace(name: HTMLElement) {
  const past = name.getBoundingClientRect().top - name.parentElement!.getBoundingClientRect().top;
  if (past > 0) window.scrollBy({ top: -past, behavior: "instant" });
}
