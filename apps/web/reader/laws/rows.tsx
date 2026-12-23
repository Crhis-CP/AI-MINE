// The list of what is new in the laws (TASK-1071): a row a document, most important first or by the month. A row says
// what it comes to, where, and what must be done soon; what the rules were and what they are now opens in place.
import { useState } from "react";
import { markRead } from "../../app/lib/local-state.ts";
import { IntentLink } from "../feed/ui.tsx";
import { useReveal } from "../lib/reveal.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { OpenRow, ROW_CARD, ROWS } from "../parts/list.tsx";
import { Icon } from "../shell/icons.tsx";
import { olderIdOf, TrackButton } from "./actions.tsx";
import { lawPath } from "./address.ts";
import type { useOpenRows } from "./blocks.tsx";
import { type LawRow, nextNote } from "./lists.ts";
import { Begins, Grow, LawDot, Wording } from "./parts.tsx";
import { useLawView } from "./view.tsx";

/** A few rules, each with what it was and what it is; `phone` of them on a phone, where every one is several lines. */
export function ChangeLines({ changes, phone = changes.length, className = "" }: { changes: LawRow["changes"]; phone?: number; className?: string }) {
  const { words, contentLang } = useLawView();
  return (
    <ul className={`law-lines ${className}`}>
      {changes.map(({ item, change, before, before_state, now, from }, i) => {
        const was = before_state === "earlier" ? before : null,
          fresh = before_state === "none" && change === "new";
        return (
          <li key={item} data-alone={was || fresh ? undefined : ""} className={i >= phone ? "max-lg:hidden" : undefined}>
            <span lang={contentLang} className="text-[15px] leading-6 text-ink-3">
              {item}
            </span>
            <span className="law-line-now text-[17px] font-semibold leading-[26px] text-ink">
              {now ? <Wording now={now} before={was} /> : words.change.removed}
              {from && <Begins on={from} />}
            </span>
            {was && (
              <span className="law-line-was text-[15px] leading-6 text-ink-3">
                <span className="lg:sr-only">{words.was} </span>
                <span lang={contentLang}>{was}</span>
              </span>
            )}
            {fresh && <span className="law-line-was text-[15px] leading-6 text-ink-4">{words.change.new}</span>}
            {(was || fresh) && <Grow />}
          </li>
        );
      })}
    </ul>
  );
}

/** When it happened: the day it was published, or the day it began to apply. */
export function EventDay({ event }: { event: LawRow["event"] }) {
  const { words, day } = useLawView();
  if (!event) return null;
  return <time dateTime={event.date}>{event.kind === "effective" ? words.effect(day(event.date)) : day(event.date)}</time>;
}

function Facts({ row, read }: { row: LawRow; read: boolean }) {
  const { words, place, contentLang } = useLawView();
  const { status, label, headline } = row;
  return (
    <ul className="ev-facts num mt-[3px] text-[13px] leading-[18px] text-ink-4">
      {status !== "in_force" && (
        <li>
          <LawDot status={status} className="mr-1.5 inline-block" />
          {words.status[status]}
        </li>
      )}
      <li>{place(row.place)}</li>
      {label !== headline && (
        <li lang={contentLang} className="hidden lg:block">
          {label}
        </li>
      )}
      <li>
        <EventDay event={row.event} />
      </li>
      {row.original_changed && <li>{words.rechecking}</li>}
      {read && <li>{words.read}</li>}
    </ul>
  );
}

const CHANGES_SHOWN = 4;
/** What opens under a row: enough to know whether it concerns the reader, without leaving the list. */
function Detail({ row }: { row: LawRow }) {
  const { words, to, contentLang } = useLawView();
  const [error, setError] = useState<string | null>(null);
  const shown = row.changes.slice(0, CHANGES_SHOWN),
    more = row.changes_total - shown.length;
  return (
    <>
      {row.summary && (
        <p lang={contentLang} className="max-w-[44em] text-[17px] leading-7 text-ink-2">
          {row.summary}
        </p>
      )}
      {!row.summary && shown.length === 0 && <p className="text-[15px] leading-6 text-ink-3">{words.notReadyTitle}</p>}
      {shown.length > 0 && <ChangeLines changes={shown} className={row.summary ? "mt-4" : ""} />}
      <div className="mt-2 flex flex-wrap items-center gap-x-[22px]">
        <IntentLink to={to(lawPath(row.id))} className={`${TEXT_BUTTON} !my-0`}>
          {more > 0 ? words.moreChanges(more) : words.readThis} <Icon name="arrowRight" size={16} />
        </IntentLink>
        <TrackButton id={row.id} olderId={olderIdOf(row)} track={words.track} look="text" onError={setError} />
        <a
          href={row.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 text-[15px] text-ink-3 transition-colors hover:text-ink"
        >
          {words.original} <Icon name="external" size={15} />
          <span className="sr-only">{words.opensNew}</span>
        </a>
      </div>
      {error && (
        <p role="alert" className="text-[15px] leading-[22px] text-hot">
          {error}
        </p>
      )}
    </>
  );
}

export interface PlacedRow {
  row: LawRow;
  /** Its place in the whole list, where the order says something. */
  place?: number;
}
/** Rows in one card; past `limit` the rest wait behind a button. */
export function LawRows({
  rows,
  limit,
  whole,
  onWhole,
  read,
  open,
}: {
  rows: readonly PlacedRow[];
  limit: number;
  whole: boolean;
  onWhole: () => void;
  read: ReadonlySet<string>;
  open: ReturnType<typeof useOpenRows>;
}) {
  const { words, contentLang, today, to } = useLawView();
  const { list, revealFrom } = useReveal<HTMLOListElement>();
  // One more than the limit is not worth a button.
  const shown = whole || rows.length <= limit + 1 ? rows : rows.slice(0, limit);
  return (
    <div className={ROW_CARD}>
      <ol ref={list} className={ROWS}>
        {shown.map(({ row, place }) => {
          const isOpen = open.isOpen(row.id),
            isRead = read.has(row.id) && !isOpen;
          return (
            <li key={row.id}>
              <OpenRow
                place={place}
                title={row.headline}
                lang={contentLang}
                to={to(lawPath(row.id))}
                onFollow={() => markRead(row.id)}
                read={isRead}
                facts={<Facts row={row} read={isRead} />}
                next={nextNote(row.next, today, words)}
                open={isOpen}
                onToggle={() => {
                  if (!isOpen) markRead(row.id);
                  open.toggle(row.id);
                }}
                toggleLabel={words.whatIsIn(row.headline)}
              >
                <Detail row={row} />
              </OpenRow>
            </li>
          );
        })}
      </ol>
      {shown.length < rows.length && (
        <div className="flex justify-center border-t border-line-soft p-1">
          <button
            type="button"
            onClick={() => {
              revealFrom(shown.length);
              onWhole();
            }}
            className={`${TEXT_BUTTON} !my-0 px-4`}
          >
            {words.moreDocuments(rows.length - shown.length)} <Icon name="chevronDown" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
