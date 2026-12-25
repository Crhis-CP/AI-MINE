// What a document's page and a set's page both show (TASK-1071): a rule that opens to the words behind it, the days
// ahead, and the documents one after another.
import type { LawDay, LawDocumentRef, LawStatus } from "@amp/contracts/http/laws";
import { type ReactNode, useId } from "react";
import { Collapse } from "../feed/ui.tsx";
import { daysBetween } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { DatesAhead } from "../parts/dates.tsx";
import { Section } from "../parts/section.tsx";
import { Icon } from "../shell/icons.tsx";
import { daysAhead, standing } from "./model.ts";
import { DocumentLink } from "./parts.tsx";
import { useLawView } from "./view.tsx";

/** Which rows of a list are open; coming back to the page finds them as they were left. */
export function useOpenRows(name: string) {
  const [open, setOpen] = useEntryState<readonly string[]>(name, []);
  return {
    isOpen: (key: string) => open.includes(key),
    toggle: (key: string) => setOpen(open.includes(key) ? open.filter((other) => other !== key) : [...open, key]),
  };
}

/** A long list shows its first rows and a button for the others; coming back to the page finds it as it was left. */
export function useFold<T extends HTMLElement>(name: string, total: number, first: number) {
  const { words } = useLawView();
  const [all, setAll] = useEntryState(name, false);
  const { list, revealFrom } = useReveal<T>();
  // For one row more the button would only take its place.
  const folds = total > first + 1;
  return {
    list,
    shown: folds && !all ? first : total,
    more: (say: (rest: number) => string, className = "mt-1") =>
      folds && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => {
            if (!all) revealFrom(first);
            setAll(!all);
          }}
          className={`${TEXT_BUTTON} ${className}`}
        >
          {all ? words.fewer : say(total - first)}
        </button>
      ),
  };
}

/** How a row's columns stand on a wide screen: a name and its text, before beside after, or a rule and where it stands. */
export type RowForm = "compared" | "sourced";

/** A row that opens to the words behind it; one with nothing behind it is only a row. */
export function Row({
  open,
  onToggle,
  form,
  fresh = false,
  anchor,
  proof,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  form?: RowForm;
  /** Changed of late: a gold bead stands before it. */
  fresh?: boolean;
  /** Its own place in the page's address. */
  anchor?: string;
  proof: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const box = { className: "law-row", "data-form": form };
  const item = {
    id: anchor,
    tabIndex: anchor ? -1 : undefined,
    className: `law-item ${anchor ? "scroll-mt-32 outline-none" : ""}`,
    "data-fresh": fresh ? "" : undefined,
  };
  if (!proof)
    return (
      <li {...item}>
        <div {...box}>{children}</div>
      </li>
    );
  return (
    <li {...item} data-open={open ? "" : undefined}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} {...box}>
        {children}
        <Icon name="chevronDown" size={18} className="law-row-more" />
      </button>
      <div id={id}>
        <Collapse open={open}>
          <div className="law-proof" data-form={form}>
            <div className="flex flex-col gap-3.5">{proof}</div>
          </div>
        </Collapse>
      </div>
    </li>
  );
}

const DATES_SHOWN = 4;
/** The days ahead, the soonest counted down to. */
export function DatesCard({ id, dates, className }: { id: string; dates: readonly LawDay[]; className?: string }) {
  const { words, today, locale, contentLang } = useLawView();
  const [open, setOpen] = useEntryState("dates", false);
  if (!dates.length) return null;
  const next = daysAhead(dates, today, words);
  const rest = next.length - DATES_SHOWN;
  return (
    <Section id={id} title={words.next} className={className}>
      <div className="mt-3">
        <DatesAhead next={open ? next : next.slice(0, DATES_SHOWN)} today={today} locale={locale} lang={contentLang} />
      </div>
      {rest > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${TEXT_BUTTON} mt-2`}>
          {open ? words.fewer : words.moreDates(rest)}
        </button>
      )}
    </Section>
  );
}

export interface PathStep {
  document: LawDocumentRef;
  date: string | null;
  status: LawStatus;
  /** The page's own document. */
  self?: boolean;
  comment_until?: string | null;
}

const PATH_SHOWN = 6;
/** Documents one after another, newest first: gold beads hold now, rings are still to come, grey ones are over. */
export function PathCard({ id, title, note, steps, className }: { id: string; title: string; note?: string; steps: readonly PathStep[]; className?: string }) {
  const { words, today, contentLang, day } = useLawView();
  const { list, shown, more } = useFold<HTMLOListElement>("path", steps.length, PATH_SHOWN);
  /** What to know of one before opening it, when it is not simply in force. */
  const state = ({ status, comment_until }: PathStep) =>
    status === "repealed"
      ? words.nowRepealed
      : status === "consultation" && comment_until
        ? words.commentLeft(day(comment_until), daysBetween(today, comment_until))
        : status === "in_force" || status === "one_project" || status === "unknown"
          ? null
          : words.status[status];
  return (
    <Section id={id} title={title} note={note} className={className}>
      <ol ref={list} className="law-path mt-3">
        {steps.slice(0, shown).map((step) => {
          const { document, date, status, self } = step;
          const said = self ? null : state(step);
          return (
            <li key={document.id} data-standing={standing(status)} data-this={self ? "" : undefined} aria-current={self ? "true" : undefined}>
              <ul className="ev-facts num text-[13px] leading-[18px] text-ink-4">
                {date && (
                  <li>
                    <time dateTime={date}>{day(date)}</time>
                  </li>
                )}
                {self ? (
                  <li className="font-bold text-accent-ink">{words.thisOne}</li>
                ) : (
                  document.label !== document.headline && <li lang={contentLang}>{document.label}</li>
                )}
                {said && <li>{said}</li>}
              </ul>
              {self ? (
                <p lang={contentLang} className="mt-0.5 text-[15px] font-semibold leading-[22px] text-ink">
                  {document.headline}
                </p>
              ) : (
                <DocumentLink
                  document={document}
                  className="mt-0.5 block text-[15px] leading-[22px] text-ink-2 transition-colors after:absolute after:inset-x-0 after:-inset-y-1 hover:text-accent"
                >
                  {document.headline}
                </DocumentLink>
              )}
            </li>
          );
        })}
      </ol>
      {more(words.morePath, "mt-2")}
    </Section>
  );
}
