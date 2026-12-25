// The line being read stays where it is while the text round it becomes another: in other letters, in another language.
import { Component, type ReactNode } from "react";

/** Where on the screen reading is taken to go on: under the bar at its head. */
const LINE = 96;

/**
 * Notes how far the reader is into the article's text, by its parts (`parts`, a selector within it) and how much of the
 * one at the top of the screen has gone by. Called once the text has changed, what it returns brings the same place back.
 */
export function holdReading(parts: string): () => void {
  const tops = () => {
    const text = document.querySelector("#article-body .prose");
    if (!text) return null;
    const { top, bottom } = text.getBoundingClientRect();
    return [top, ...[...text.querySelectorAll(parts)].map((part) => part.getBoundingClientRect().top), bottom];
  };
  const before = tops();
  if (!before || before[0]! > LINE) return () => {};
  return () => {
    const after = tops();
    if (!after) return;
    // Texts that are not made of the same parts are compared as wholes.
    const alike = after.length === before.length;
    const [was, now] = alike ? [before, after] : [before, after].map((all) => [all[0]!, all.at(-1)!]);
    const at = was!.findLastIndex((top) => top <= LINE);
    const share = at + 1 < was!.length ? (LINE - was![at]!) / (was![at + 1]! - was![at]!) : 0;
    const to = now![at]! + share * ((now![at + 1] ?? now![at]!) - now![at]!);
    window.scrollBy({ top: to - (at + 1 < was!.length ? LINE : was![at]!), behavior: "instant" });
  };
}

/**
 * Loaded again half-way down, the page was put back as far as it goes without its text, at what follows the text. `room`,
 * which holds the text's place until it is there, reaches down to where the reader was.
 */
export function holdPlaceAgain(room: HTMLElement | null): void {
  if (!room) return;
  try {
    // Where the router's ScrollRestoration keeps it.
    const at = JSON.parse(sessionStorage.getItem("react-router-scroll-positions")!)[history.state.key];
    if (!(at > window.scrollY + room.getBoundingClientRect().top)) return;
    room.style.minHeight = `${at + window.innerHeight}px`;
    window.scrollTo({ top: at, behavior: "instant" });
  } catch {
    // Nothing kept: a page met for the first time.
  }
}

/** Around the article's text: when `of` says that another text takes over, the reader goes on at the same place in it. */
export class KeepReading extends Component<{ of: string | undefined; children: ReactNode }> {
  // The one moment when the old text is still there and nothing can be scrolled any more.
  override getSnapshotBeforeUpdate(before: { of: string | undefined }) {
    return before.of && this.props.of && before.of !== this.props.of ? holdReading("h2,h3,h4,h5") : null;
  }
  override componentDidUpdate(_before: unknown, _state: unknown, back: (() => void) | null) {
    back?.();
  }
  override render() {
    return this.props.children;
  }
}
