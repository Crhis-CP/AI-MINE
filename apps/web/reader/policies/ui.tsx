// The policy home's pieces (TASK-0924), after docs/design/reader-ios-quality.md: grouped rows on raised cards (no drawn
// frame, hairline separators inset to the text), Headline titles, Subhead one-liners, Footnote facts, 44pt rows.
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { PolicyCard } from "@amp/contracts/http/public";
import { type Locale, fill, localizedPath } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import type { PolicyWords } from "./words.ts";

type Time = PolicyCard["published_time"];
/** Times this site records itself, read on the Beijing calendar; source times keep the source's own calendar date. */
const SYSTEM_TIMES = new Set(["site_public", "checked", "discovered"]);
/** A part marker at the end of an official title (“DECRETO 719/26 - P1/3”). */
const PART = /\s*(?:[-–—]\s*)?\(?\s*P(?:arte?)?\.?\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\)?\s*$/i;

/** The calendar date of a time as readers should see it, or null when the record has none. */
export function policyDate(time: Time | null | undefined): string | null {
  if (!time || time.precision === "unknown") return null;
  if (SYSTEM_TIMES.has(time.meaning)) return time.beijing_date ?? time.local_date;
  return time.local_date ?? time.beijing_date;
}

/** A title to read: the Chinese title when there is one, else the official title, with its part marker taken out. */
export function policyTitle(card: Pick<PolicyCard, "title" | "original_title" | "instrument_number">) {
  // The basic-facts projection names a document without a Chinese title “文书 <number>”: that is no title.
  const fallback = !card.title.trim() || (!!card.instrument_number && card.title === `文书 ${card.instrument_number}`);
  const main = fallback ? card.original_title : card.title;
  const marker = PART.exec(main);
  return { title: marker ? main.slice(0, marker.index).trim() || main : main, part: marker ? { n: Number(marker[1]), of: Number(marker[2]) } : null };
}

export const policyHref = (id: string, locale: Locale) => localizedPath(`/policies/${encodeURIComponent(id)}`, locale);

/** A section of the page: a Title 2 heading, an optional line beside it, then its content. */
export function Section({ id, title, aside, note, children }: { id: string; title: ReactNode; aside?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8 first:mt-6" data-policy-section={id}>
      <div className="flex items-baseline justify-between gap-3 px-1">
        <h2 id={id} className="text-[20px] font-semibold leading-[25px] text-ink lg:text-[22px] lg:leading-[28px]">
          {title}
        </h2>
        {aside && <div className="shrink-0 text-[13px] text-ink-3">{aside}</div>}
      </div>
      {note && <p className="mt-1 px-1 text-[13px] leading-[18px] text-ink-4">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Raised rows: a card with hairline separators inset to the text, as an iOS grouped list. */
export function Group({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul
      aria-label={label}
      className="card overflow-hidden p-0 [&>li+li]:before:absolute [&>li+li]:before:inset-x-4 [&>li+li]:before:top-0 [&>li+li]:before:h-px [&>li+li]:before:bg-line [&>li+li]:before:content-[''] lg:[&>li+li]:before:left-5"
    >
      {children}
    </ul>
  );
}

/** One document: where, the title, what it changes in a line, then who and when. */
export function PolicyRow({ card, words, locale, showImportance = true }: { card: PolicyCard; words: PolicyWords; locale: Locale; showImportance?: boolean }) {
  const read = policyTitle(card);
  const published = policyDate(card.sort_time ?? card.published_time);
  // Only the AI triage's judgement earns a mark; the program order for documents not judged yet is never shown.
  const important = showImportance && (card.importance ?? 0) >= 4;
  const places = card.jurisdictions.map((j) => words.place(j)).join("、");
  const facts = [card.authority.name, card.instrument_number, words.nature(card.nature.code)].filter(Boolean);
  return (
    <li className="relative" data-policy-card={card.id} data-importance={card.importance ?? ""}>
      <Link to={policyHref(card.id, locale)} className="press block min-h-11 px-4 py-3.5 hover:bg-bg-sunk/60 focus-visible:outline-accent lg:px-5 lg:py-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-[18px] text-ink-3">
          {important && (
            <span className="rounded-mark bg-accent px-1.5 py-px text-[11px] font-semibold leading-[15px] text-white dark:text-bg" data-important>
              {words.important}
            </span>
          )}
          <span className="font-medium text-ink-2">{places}</span>
          {card.interpretation_state === "complete" && <span className="text-accent">· {words.complete}</span>}
          {card.is_backfill && <span className="text-amber-ink">· {words.backfill}</span>}
        </div>
        <h3 className="mt-1 text-[17px] font-semibold leading-[24px] text-ink">
          {read.title}
          {read.part && <span className="ml-2 whitespace-nowrap align-middle text-[12px] font-normal text-ink-4">{fill(words.part, read.part)}</span>}
        </h3>
        {card.summary && <p className="mt-1 line-clamp-2 text-[15px] leading-[22px] text-ink-2">{card.summary}</p>}
        <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] leading-[18px] text-ink-4">
          {facts.length > 0 && <span className="min-w-0 break-words">{facts.join(" · ")}</span>}
          {published && <span className="whitespace-nowrap">{fill(words.published, { date: published })}</span>}
        </p>
      </Link>
    </li>
  );
}

/** A row that leads to a narrower list: a label, a count and a chevron. */
export function NavRow({ to, label, count, detail }: { to: string; label: ReactNode; count?: number | null; detail?: ReactNode }) {
  return (
    <li className="relative">
      <Link to={to} className="press flex min-h-11 items-center gap-3 px-4 py-3 hover:bg-bg-sunk/60 focus-visible:outline-accent lg:px-5">
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] leading-[21px] text-ink">{label}</span>
          {detail && <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-ink-4">{detail}</span>}
        </span>
        {count !== undefined && count !== null && <span className="shrink-0 text-[15px] tabular-nums text-ink-3">{count}</span>}
        <Icon name="chevronRight" size={16} className="shrink-0 text-ink-4" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** A quiet notice for an empty or failed block, inside the block's own card. */
export function Quiet({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card px-5 py-8 text-center">
      <p className="text-[15px] font-semibold text-ink-2">{title}</p>
      {children && <p className="mx-auto mt-1.5 max-w-md text-[13px] leading-[18px] text-ink-4">{children}</p>}
      {action && <div className="mt-3 text-[13px]">{action}</div>}
    </div>
  );
}
