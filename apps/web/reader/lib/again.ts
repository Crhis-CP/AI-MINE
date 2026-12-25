// The section that is open, pressed again: its top at once, and what has come since behind that.
import type { MouseEvent } from "react";
import { useLocation, useRevalidator } from "react-router";
import { toTop } from "./scroll.ts";

export function useAgain(): (event: MouseEvent<HTMLAnchorElement>) => void {
  const { pathname, search } = useLocation();
  const { revalidate } = useRevalidator();
  return (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const to = new URL(event.currentTarget.href);
    if (to.pathname !== pathname || to.search !== search) return;
    event.preventDefault();
    toTop();
    void revalidate();
  };
}
