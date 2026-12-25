// Every document (TASK-1071): by when it was published, the last two years as a row of beads that is also the choice of a
// month; searched, by how well each answers.
import { useEffect, useRef } from "react";
import { feedWords } from "../feed/words.ts";
import { still } from "../lib/motion.ts";
import { Pagination } from "../parts/pagination.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink, Link } from "../parts/link.tsx";
import { ROW_CARD, ROWS } from "../parts/list.tsx";
import { Said } from "../parts/said.tsx";
import { Icon } from "../shell/icons.tsx";
import { type LawFilters, lawPath, lawsPath } from "./address.ts";
import { documentGroups, type LawEntry, monthBeads, periodName } from "./lists.ts";
import { LawDot } from "./parts.tsx";
import { useLawView } from "./view.tsx";

export interface DocumentsPage {
  entries: LawEntry[];
  total: number;
  page: number;
  pageSize: number;
  months: Array<{ month: string; count: number }>;
}

/** The same list on another page of it. */
export function pagePath(filters: LawFilters, page: number): string {
  const path = lawsPath("documents", filters);
  return page > 1 ? `${path}${path.includes("?") ? "&" : "?"}page=${page}` : path;
}

/** What a month brought into sight shows of its neighbour, in pixels. */
const BESIDE = 24;
/** How many a month, each a bead; pressed, the list keeps to that month, and pressed again it does not. */
export function MonthRow({ months, filters }: { months: DocumentsPage["months"]; filters: LawFilters }) {
  const { words, english, today, to } = useLawView();
  const { beads, older } = monthBeads(months, today);
  const row = useRef<HTMLUListElement>(null);
  const chosen = filters.month ?? filters.before;
  const met = useRef(false);
  // The newest month stands at the end a phone shows first. A chosen one that is not whole in sight is brought there; any
  // other stays under the finger that chose it, for the next press takes the choice back.
  useEffect(() => {
    const box = row.current?.getBoundingClientRect(),
      on = chosen && row.current?.querySelector("[aria-current]")?.getBoundingClientRect();
    const past = !box || !on ? 0 : on.left < box.left ? on.left - box.left - BESIDE : on.right > box.right ? on.right - box.right + BESIDE : 0;
    if (past) row.current!.scrollBy({ left: past, behavior: met.current && !still() ? "smooth" : "instant" });
    met.current = true;
  }, [chosen]);
  // Nothing in these two years: a row of specks would say no more than the list does.
  if (!chosen && beads.every(({ count }) => count === 0)) return null;
  const link = (patch: LawFilters) => to(lawsPath("documents", { ...filters, month: undefined, before: undefined }, patch));
  return (
    <nav aria-label={words.byMonth}>
      <ul ref={row} className="law-month-row scrollbar-none" data-chosen={chosen ? "" : undefined}>
        {beads.toReversed().map(({ month, count, size }, i) => {
          const january = month.endsWith("-01") || i === beads.length - 1,
            on = filters.month === month,
            bead = (
              <>
                <b className="num">{count}</b>
                <i style={{ width: size, height: size }} />
                <span>{words.month(month, false)}</span>
                {january && <span className="num font-semibold text-ink-3">{words.year(month.slice(0, 4))}</span>}
              </>
            );
          return (
            <li key={month}>
              {count ? (
                <Link
                  to={link(on ? {} : { month })}
                  preventScrollReset
                  aria-current={on ? "true" : undefined}
                  aria-label={words.monthOf(words.month(month, true), count)}
                  className="law-month"
                >
                  {bead}
                </Link>
              ) : (
                <span className="law-month" data-none="" aria-hidden="true">
                  {bead}
                </span>
              )}
            </li>
          );
        })}
        {older.count > 0 && (
          <li>
            <Link
              to={link(filters.before === older.before ? {} : { before: older.before })}
              preventScrollReset
              aria-current={filters.before === older.before ? "true" : undefined}
              aria-label={words.monthOf(words.beforeMonth(words.month(older.before, true)), older.count)}
              className="law-month"
            >
              <b className="num">{older.count}</b>
              <i style={{ width: 40, height: 40 }} />
              <span className="whitespace-nowrap">{english ? "Before" : "更早"}</span>
            </Link>
          </li>
        )}
      </ul>
    </nav>
  );
}

/**
 * In columns where they leave the headline its room, else with the rest in a line under it; `named` puts its number in
 * that line too, for one may have searched for it.
 */
function Entry({ entry, named }: { entry: LawEntry; named: boolean }) {
  const { words, place, day, to, contentLang } = useLawView();
  const { status, headline, title, original_title, published } = entry;
  // The official title in its own language; a Chinese document's own name where the headline is another.
  const official = original_title ?? (title !== headline ? title : null);
  const on = published && <time dateTime={published}>{day(published)}</time>;
  return (
    <li>
      <IntentLink
        to={to(lawPath(entry.id))}
        className="press-row grid grid-cols-[minmax(0,1fr)_20px] items-center gap-x-3 px-4 py-3.5 hover:bg-accent-softer lg:px-[22px] xl:grid-cols-[116px_minmax(0,1fr)_148px_190px_20px] xl:gap-x-5"
      >
        <span className="num hidden whitespace-nowrap text-[15px] leading-6 text-ink-3 xl:block">{on}</span>
        <div className="min-w-0">
          <span lang={contentLang} className="block text-[17px] font-semibold leading-6 text-ink">
            {headline}
          </span>
          <span className="mt-0.5 hidden truncate text-[13px] leading-[18px] text-ink-4 xl:block">
            <span lang={contentLang}>{entry.label}</span>
            {entry.original_changed && ` · ${words.rechecking}`}
            {official && official !== entry.label && (
              <>
                {" · "}
                <span lang={original_title ? entry.language : contentLang}>{official}</span>
              </>
            )}
          </span>
          <ul className="ev-facts num mt-[3px] text-[13px] leading-[18px] text-ink-4 xl:hidden">
            {status !== "in_force" && (
              <li>
                <LawDot status={status} className="mr-1.5 inline-block" />
                {words.status[status]}
              </li>
            )}
            <li>{place(entry.place)}</li>
            {named && entry.label !== headline && <li lang={contentLang}>{entry.label}</li>}
            {on && <li>{on}</li>}
            {entry.original_changed && <li>{words.rechecking}</li>}
          </ul>
        </div>
        <span className="hidden text-[15px] leading-[22px] text-ink-3 xl:block">{place(entry.place)}</span>
        <span className="hidden items-start gap-2 text-[15px] leading-[22px] text-ink-3 xl:flex">
          <LawDot status={status} className="mt-[7px]" />
          {words.status[status]}
        </span>
        <Icon name="chevronRight" size={18} className="text-ink-4" />
      </IntentLink>
    </li>
  );
}

const Entries = ({ entries, named = false }: { entries: LawEntry[]; named?: boolean }) => (
  <div className={ROW_CARD}>
    <ul className={ROWS}>
      {entries.map((entry) => (
        <Entry key={entry.id} entry={entry} named={named} />
      ))}
    </ul>
  </div>
);

/** The documents of this page of the list. */
export function Documents({ list, filters }: { list: DocumentsPage; filters: LawFilters }) {
  const { words, english, locale, today, to } = useLawView();
  const { entries, total, page, pageSize } = list;
  const { q, ...narrowing } = filters;
  if (total === 0) {
    const narrowed = Object.keys(narrowing).length > 0;
    return (
      <Said
        title={q ? words.noneFound(q) : narrowed ? words.noDocuments : words.noneAtAll}
        action={
          narrowed && (
            <Link to={to(lawsPath("documents", { q }))} className={TEXT_BUTTON}>
              {words.clearFilters}
            </Link>
          )
        }
      >
        {q ? words.noDocumentFoundText : narrowed ? words.noDocumentsText : words.noneAtAllText}
      </Said>
    );
  }
  const pageCount = Math.ceil(total / pageSize);
  const groups = q ? [] : documentGroups(entries, today, filters.month !== undefined);
  return (
    <>
      {q && (
        <section aria-labelledby="law-found">
          <h2 id="law-found" className="num pb-3 text-[22px] font-bold leading-7">
            {words.documentsFound(q, total)}
          </h2>
          <Entries entries={entries} named />
        </section>
      )}
      {groups.map(({ key, period, documents }, i) => {
        // A group that the page cuts in two is not counted: the rest of it is on the next one.
        const cut = (i === 0 && page > 1) || (i === groups.length - 1 && page < pageCount);
        return (
          <section key={key} aria-labelledby={`law-of-${key}`} className="mb-7 lg:mb-5 lg:grid lg:grid-cols-[184px_minmax(0,1fr)] lg:gap-x-6">
            <h2 id={`law-of-${key}`} className="num flex items-baseline gap-2.5 pb-2.5 text-[17px] font-bold leading-6 lg:flex-col lg:gap-0.5 lg:pt-[18px]">
              {periodName(period, today, words, english)}
              {!cut && <span className="text-[15px] font-normal text-ink-3">{words.documents(documents.length)}</span>}
            </h2>
            <Entries entries={documents} />
          </section>
        );
      })}
      <Pagination page={page} pageCount={pageCount} href={(p) => pagePath(filters, p)} words={feedWords(locale)} locale={locale} />
    </>
  );
}
