// What stands while something else is awaited in its place: it steps back, and what takes its place comes forward.
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { appear, TIME } from "../lib/motion.ts";

/** Something else has taken the place of what stood in `el`, which stepped back while it was awaited. `gone`: how much of the way forward is done already. */
export function arrive(el: Element | null, gone = 0): void {
  if (!el) return;
  // Read first, so that a step back that had not begun yet is called off: a browser keeps it under the animation, and it
  // would show after it.
  void getComputedStyle(el).opacity;
  appear(el, 0.5 + gone / 2, TIME.move * (1 - gone));
}

/** A list the reader narrows: the old one stands, a step back, until the next is here. `id` tells one from another. */
export function ListBody({ id, pending, className = "", children }: { id: string; pending: boolean; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef(id);
  useLayoutEffect(() => {
    if (last.current !== id) arrive(box.current);
    last.current = id;
  }, [id]);
  return (
    <div ref={box} data-waiting={pending} className={`waiting ${className}`}>
      {children}
    </div>
  );
}
