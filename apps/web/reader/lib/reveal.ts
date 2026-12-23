// Where the keyboard goes when a list shows more of itself (TASK-1043): to the first new row. The button that showed
// them is often gone by then, and the browser would send the next Tab back to the top of the page.
import { useEffect, useRef } from "react";

/** Put `list` on the list; `revealFrom(n)` before the update that adds its row number n. The page itself does not move. */
export function useReveal<T extends HTMLElement>() {
  const list = useRef<T>(null);
  const first = useRef<number | null>(null);
  useEffect(() => {
    if (first.current === null) return;
    const row = list.current?.children[first.current];
    first.current = null;
    row?.querySelector<HTMLElement>("a[href], button")?.focus({ preventScroll: true });
  });
  return {
    list,
    revealFrom: (index: number) => {
      first.current = index;
    },
  };
}
