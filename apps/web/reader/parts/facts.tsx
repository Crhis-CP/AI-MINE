// Small facts in a row with a dot between two of them, for every page that says of a thing whose it is, when and on what
// basis.
import type { ReactNode } from "react";
import "../styles/beads.css";

/** Small facts in a row: whose it is, when, on what basis. Empty ones are left out. */
export function Facts({ facts, className = "" }: { facts: Array<ReactNode | null | false>; className?: string }) {
  const shown = facts.filter(Boolean);
  return (
    <ul className={`ev-facts text-[13px] leading-5 text-ink-4 ${className}`}>
      {shown.map((fact, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the facts of one document never move.
        <li key={i} className="num">
          {fact}
        </li>
      ))}
    </ul>
  );
}
