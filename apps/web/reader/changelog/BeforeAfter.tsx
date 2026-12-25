// One change of the redesign shown as a picture (Owner 2026-11-06): the old and the new screen of the same page, same
// size. Page screens are stacked and a handle reveals one over the other; the handle is a native range input, so it drags
// with mouse or finger and moves with the arrow keys. Marks and phone screens, which say nothing when cut in half, stand
// side by side.
import { useState } from "react";
import { fill } from "../i18n/locale.ts";
import type { ChangelogWords } from "./words.ts";

export interface Comparison {
  before: string;
  after: string;
  width: number;
  height: number;
}

const FRAME = "relative overflow-hidden rounded-control border border-line bg-bg-sunk";

export function BeforeAfter({ value, label, side, words }: { value: Comparison; label: string; side: boolean; words: ChangelogWords }) {
  const [position, setPosition] = useState(50);
  const shot = (when: "before" | "after", className = "") => (
    <img
      src={value[when]}
      width={value.width}
      height={value.height}
      alt={fill(when === "before" ? words.beforeOf : words.afterOf, { label })}
      loading="lazy"
      decoding="async"
      draggable={false}
      className={`block h-auto w-full select-none ${className}`}
    />
  );
  const mark = (when: "before" | "after") => (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute bottom-2 rounded-full px-2.5 py-1 text-[13px] font-semibold leading-[18px] ${when === "before" ? "left-2 bg-ink/75 text-bg" : "right-2 bg-accent text-accent-contrast"}`}
    >
      {words[when]}
    </span>
  );
  if (side)
    return (
      <figure className="grid grid-cols-2 gap-2">
        {(["before", "after"] as const).map((when) => (
          <div key={when}>
            <div className={FRAME}>{shot(when)}</div>
            <p aria-hidden="true" className="mt-1.5 text-center text-[13px] font-semibold leading-[18px] text-ink-3">
              {words[when]}
            </p>
          </div>
        ))}
      </figure>
    );
  return (
    <figure
      className={`${FRAME} has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent`}
    >
      {shot("after")}
      <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}>
        {shot("before")}
      </div>
      <div className="pointer-events-none absolute inset-y-0 -ml-px w-0.5 bg-accent" style={{ left: `${position}%` }} aria-hidden="true">
        <span className="absolute left-1/2 top-1/2 flex size-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-accent bg-bg text-[17px] font-bold text-accent shadow-[var(--shadow-card)]">
          ⇆
        </span>
      </div>
      {mark("before")}
      {mark("after")}
      <input
        type="range"
        value={position}
        onChange={(event) => setPosition(Number(event.currentTarget.value))}
        aria-label={fill(words.drag, { label })}
        className="absolute inset-0 size-full cursor-ew-resize touch-pan-y opacity-0"
      />
    </figure>
  );
}
