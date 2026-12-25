// What the laws' three lists share (TASK-1071): how far each place has been looked through, and what stands where a list
// could not be read.
import type { V3LawChanges } from "@amp/contracts/http/laws";
import type { ReactNode } from "react";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Opens } from "../parts/opens.tsx";
import { Retry } from "../parts/retry.tsx";
import { Said } from "../parts/said.tsx";
import { Icon } from "../shell/icons.tsx";
import { type LawFilters, type LawList, lawsPath } from "./address.ts";
import { useLawView } from "./view.tsx";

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
