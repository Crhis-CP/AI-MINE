// From page to page: the bars stay where they are and what is between them comes in anew. Deeper into the site, or back
// out of it, it comes a little from the side on a phone. It is on the page from its first moment, so a reader in a hurry
// is never held up by it: only its look arrives, not the page.
import { Component, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";
import { basePath } from "../i18n/locale.ts";
import { appear, EASE, still, TIME } from "./motion.ts";

/** `shown`: the browser has already moved the pages itself, under the finger. */
type Way = "deeper" | "back" | "across" | "shown";

/** One thing read by itself (an article, an event, a law, a topic, one day's report), rather than a section or a list. */
const ONE_THING = /^\/(?!(?:policies\/(?:rules|all|reports)|(?:daily|weekly|monthly)\/archive)\/?$)[^/]+\/[^/]+/;
/** The same thing in another reading: the original of an article. */
const same = (path: string) =>
  basePath(path)
    .replace(/\/original\/?$/, "")
    .replace(/(.)\/$/, "$1");

function wayTo(here: string, there: string, back: boolean): Way {
  const [from, to] = [same(here), same(there)];
  if (back) return ONE_THING.test(from) ? "back" : "across";
  return ONE_THING.test(to) ? "deeper" : "across";
}

/** What stays: the top row of a phone, and the capsule at its foot. Between one kind of page and another what stands in them changes too. */
const BAR = "[data-phone-bar],[data-foot-bar]";
export function blocks(el: Element, bars = false): Element[] {
  if (el.matches(BAR)) return bars ? [...el.children].flatMap((held) => (held.matches(".glass") ? [...held.children] : [held])) : [];
  if (el.matches("dialog")) return [];
  return el.querySelector(BAR) ? [...el.children].flatMap((child) => blocks(child, bars)) : [el];
}

let drawn = "";
/** Whether the page of this address is on the screen already, and not just being put there. */
export const isDrawn = (pathname: string): boolean => pathname === drawn;

/**
 * Around the pages; `page` tells one kind from another. A page that goes takes the focus of the link pressed in it along,
 * and the browser would lay out the half-changed page for that alone. While the old page is still whole it costs nothing.
 */
export class LeavesFocus extends Component<{ page: string | undefined; children: ReactNode }> {
  override getSnapshotBeforeUpdate(before: { page: string | undefined }) {
    const held = document.activeElement;
    if (before.page !== this.props.page && held instanceof HTMLElement && held.closest("main")) held.blur();
    return null;
  }
  override componentDidUpdate() {}
  override render() {
    return this.props.children;
  }
}

/**
 * Put on the element the pages stand in. Notes the way on the document as well (`data-way`), for what is drawn only the
 * first time a page is met (styles/motion.css).
 */
export function usePageChange<T extends HTMLElement>(): RefObject<T | null> {
  const page = useRef<T>(null);
  const { pathname } = useLocation();
  const popped = useNavigationType() === "POP";
  const last = useRef({ pathname, step: 0 });
  /** What stands beside the page on several pages in a row, and says so (`data-beside`): it comes in with the first of them alone. */
  const held = useRef<string | undefined>(undefined);
  const turned = useRef<{ back: boolean; shown: boolean } | null>(null);
  useEffect(() => {
    const note = (event: PopStateEvent & { hasUAVisualTransition?: boolean }) => {
      turned.current = { back: Number(event.state?.idx ?? 0) < last.current.step, shown: event.hasUAVisualTransition === true };
    };
    window.addEventListener("popstate", note);
    return () => window.removeEventListener("popstate", note);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: how the page was reached is asked when it is there.
  useLayoutEffect(() => {
    drawn = pathname;
    const from = last.current.pathname;
    // A Back that stayed on the page, or only put a layer away, says nothing about a link pressed after it.
    const pop = popped ? turned.current : null;
    last.current = { pathname, step: Number(window.history.state?.idx ?? 0) };
    turned.current = null;
    const beside = held.current;
    held.current = page.current?.querySelector<HTMLElement>("[data-beside]")?.dataset.beside;
    if (same(from) === same(pathname)) return;
    const way = pop?.shown ? "shown" : wayTo(from, pathname, pop?.back ?? false);
    document.documentElement.dataset.way = pop && way !== "shown" ? "back" : way;
    if (way === "shown" || still() || !page.current) return;
    const aside = matchMedia("(max-width: 960px)").matches ? { deeper: 24, back: -24, across: 0 }[way] : 0;
    for (const block of blocks(page.current, way !== "across")) {
      if (beside && block.getAttribute("data-beside") === beside) continue;
      appear(block);
      if (aside && !block.closest(BAR)) block.animate([{ transform: `translateX(${aside}px)` }, { transform: "none" }], { duration: TIME.move, easing: EASE });
    }
  }, [pathname]);
  return page;
}
