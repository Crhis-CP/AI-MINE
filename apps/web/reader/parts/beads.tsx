// Pictures drawn with beads (TASK-1043; docs/design/reader-design-principles.md), for every page that counts something:
// one bead is one thing, and where one stands for several the words beside it say so. The number is always written as
// well, so the beads themselves are hidden from a screen reader. The styles are in styles/beads.css.
import type { CSSProperties } from "react";
import "../styles/beads.css";

/** How many beads a drawing has, for the elements whose stylesheet repeats them. */
export const beads = (n: number) => ({ "--n": n }) as CSSProperties;

/** A row of beads: one element however many there are. */
export function BeadRow({ n, className = "" }: { n: number; className?: string }) {
  return <span className={`bead-row ${className}`} style={beads(n)} aria-hidden="true" />;
}

/** The dot before a state: gold while it goes on, hollow once it is over or where there is none yet. */
export function StateDot({ hollow = false, className = "" }: { hollow?: boolean; className?: string }) {
  return <span className={`state-dot ${className}`} data-hollow={hollow ? "" : undefined} aria-hidden="true" />;
}
