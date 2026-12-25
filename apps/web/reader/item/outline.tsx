// The parts of a long article: beside the text on a wide screen, in a sheet on a phone. Both show where the reader is.
import { type MouseEvent, useEffect, useId, useRef } from "react";
import { still } from "../lib/motion.ts";
import { Glide } from "../parts/motion.tsx";
import { SHEET_ROW } from "../parts/share.tsx";
import type { OutlineEntry } from "./body.ts";
import type { ItemWords } from "./words.ts";

type Props = { entries: OutlineEntry[]; at: string | null; onChoose: (id: string) => void };

/** Brings `entry` into sight in the box it scrolls in; the page itself does not move. */
function bringIn(entry: HTMLElement | null, behavior: ScrollBehavior): void {
  const box = entry?.closest(".overflow-y-auto");
  if (!entry || !box?.clientHeight) return;
  const [{ top, bottom, height }, room] = [entry.getBoundingClientRect(), box.getBoundingClientRect()];
  if (top < room.top || bottom > room.bottom) box.scrollBy({ top: top - room.top - (room.height - height) / 2, behavior });
}

const plain = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;

export function Outline({ entries, at, onChoose, label }: Props & { label: string }) {
  const mark = useId();
  const here = useRef<HTMLAnchorElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the reader has come to another part.
  useEffect(() => {
    // Under the reader's own hand it stays as they moved it.
    if (!here.current?.closest(".overflow-y-auto")?.matches(":hover")) bringIn(here.current, still() ? "instant" : "smooth");
  }, [at]);
  return (
    <nav aria-label={label}>
      <ol data-glide-track="" className="relative border-l border-line">
        {entries.map(({ id, text, level }) => {
          const on = at === id;
          return (
            <li key={id}>
              <a
                ref={on ? here : undefined}
                href={`#${id}`}
                aria-current={on ? "location" : undefined}
                onClick={(event) => {
                  if (!plain(event)) return;
                  event.preventDefault();
                  onChoose(id);
                }}
                className={`relative block py-1.5 text-[13px] leading-[18px] hover:text-ink ${on ? "text-accent" : "text-ink-3"} ${level > 2 ? "pl-6" : "pl-3"}`}
              >
                {on && <Glide id={mark} className="inset-y-0 -left-px w-0.5 bg-accent" />}
                {text}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** In a phone's sheet. */
export function OutlineRows({ entries, at, onChoose, words }: Props & { words: ItemWords }) {
  const here = useRef<HTMLAnchorElement>(null);
  // Once the sheet is up, and before it is seen.
  useEffect(() => bringIn(here.current, "instant"), []);
  return (
    <nav aria-label={words.phoneContents}>
      <ol>
        {entries.map(({ id, text, level }) => {
          const on = at === id;
          return (
            <li key={id}>
              <a
                ref={on ? here : undefined}
                href={`#${id}`}
                aria-current={on ? "location" : undefined}
                className={`${SHEET_ROW} ${on ? "bg-accent-soft !text-accent" : ""} ${level > 2 ? "pl-6" : ""}`}
                onClick={(event) => {
                  event.preventDefault();
                  onChoose(id);
                }}
              >
                <span className="flex-1 py-2">{text}</span>
                {on && <span className="shrink-0 text-[13px]">{words.readingHere}</span>}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
