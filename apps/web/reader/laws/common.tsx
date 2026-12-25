// What the laws' three lists share (TASK-1071): how far each place has been looked through, and what stands where a list
// could not be read.
import type { V3LawChanges } from "@amp/contracts/http/laws";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useEntryState } from "../lib/entry-state.ts";
import { still, TIME } from "../lib/motion.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Said } from "../parts/list.tsx";
import { Collapse } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useMending } from "../shell/Offline.tsx";
import { type LawFilters, type LawList, lawsPath } from "./address.ts";
import { useLawView } from "./view.tsx";

/** Something else has taken the place of what stood in `el`, which stepped back while it was awaited. */
export function arrive(el: Element | null): void {
  if (!el || still()) return;
  // Read first, so that a step back that had not begun yet is called off: a browser keeps it under the animation, and it
  // would show after it.
  void getComputedStyle(el).opacity;
  el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: TIME.move, easing: "ease" });
}

/** Something few readers look for, under its name; without scripts it stands there. */
export function Opens({ name, label, className, children }: { name: string; label: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useEntryState(name, false);
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${TEXT_BUTTON} noscript:hidden`}>
        {label} <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
      </button>
      <Collapse open={open}>{children}</Collapse>
      <noscript>
        <p className="text-[15px] font-semibold leading-[22px] text-ink-2">{label}</p>
        {children}
      </noscript>
    </div>
  );
}

/** The button for the rest of a card's rows, and the foot of the card it stands in. */
export const MORE_IN_CARD = "!my-0 px-4";
export const MORE_FOOT = "flex justify-center border-t border-line-soft p-1 noscript:hidden";

/** To another of the lists, under the conditions of this one that it knows. */
export function ToList({ list, filters, children }: { list: LawList; filters: LawFilters; children?: ReactNode }) {
  const { words, to } = useLawView();
  return (
    <Link to={to(lawsPath(list, filters))} className={TEXT_BUTTON}>
      {children ?? words.lists[list]} <Icon name="chevronRight" size={16} />
    </Link>
  );
}

/** The weekly and monthly digests, which stay where they are. */
export function ReportsLink({ className }: { className: string }) {
  const { words, to } = useLawView();
  return (
    <Link to={to("/policies/reports")} className={`${TEXT_BUTTON} shrink-0 ${className}`}>
      {words.reportsLink} <Icon name="chevronRight" size={16} />
    </Link>
  );
}

/** Reads the page again; without scripts by its address. */
export function Retry() {
  const { words } = useLawView();
  const { pathname, search } = useLocation();
  const { busy, again } = useMending(false);
  return (
    <a
      href={pathname + search}
      onClick={(event) => {
        event.preventDefault();
        again();
      }}
      data-waiting={busy}
      className={`waiting ${TEXT_BUTTON}`}
    >
      {words.retry}
    </a>
  );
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

/** The page's own list could not be read; `list` is where to look meanwhile. */
export function NotRead({ title, list, filters }: { title: string; list: LawList; filters: LawFilters }) {
  const { words } = useLawView();
  return (
    <Said
      alert
      title={title}
      action={
        <>
          <Retry />
          <ToList list={list} filters={filters} />
        </>
      }
    >
      {words.failedText}
    </Said>
  );
}

export type LawCoverage = V3LawChanges["coverage"];
/** How far each place has been looked through: what is missing here may still exist. */
export function Coverage({ coverage }: { coverage: LawCoverage }) {
  const { words, place, day, contentLang } = useLawView();
  if (!coverage.length) return null;
  return (
    <Opens name="coverage" label={words.coverage}>
      <dl className="mt-1 grid gap-x-8 gap-y-3 pb-2 text-[15px] leading-[22px] lg:grid-cols-[max-content_minmax(0,1fr)]">
        {coverage.map((each) => (
          <div key={each.place.code} className="contents">
            <dt className="num text-ink">
              {place(each.place)}
              <span className="ml-2 text-ink-4">{each.until ? words.coveredUntil(day(each.until)) : words.coveredPart}</span>
            </dt>
            <dd lang={contentLang} className="-mt-2 text-ink-3 lg:mt-0">
              {each.how}
            </dd>
          </div>
        ))}
      </dl>
    </Opens>
  );
}
