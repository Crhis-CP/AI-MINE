// What the reading page shows beside the report (TASK-0902): the other sources of its reading group or fact, the event's
// representative and latest report, and the event's other developments. The lists are read by the browser from the
// public v3 lists (TASK-0798).
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { V3GroupReports, V3ItemDetail, V3StoryFollowups } from "@amp/contracts/http/v3";
import { newsSourceDate, shortSourceName } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { markRead, useReadSet } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { grow, still, TIME } from "../lib/motion.ts";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink, Link } from "../parts/link.tsx";
import { Collapse, Settle } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import { dayOf, momentOf } from "./when.ts";
import type { ItemWords } from "./words.ts";

type Item = Omit<z.infer<typeof V3ItemDetail>, "content_version" | "generated_at">;
type Report = z.infer<typeof V3GroupReports>["reports"][number];
type Followup = z.infer<typeof V3StoryFollowups>["items"][number];
type Shown = { item: Item; words: ItemWords; locale: Locale };

/** A public v3 read from the browser: same origin, never a cached copy older than the page. */
async function readV3<T>(path: string, shapeIn: (shapes: V3Shapes) => { parse(value: unknown): T }): Promise<{ status: number; body: T | null }> {
  const [response, shapes] = await Promise.all([
    apiFetch(path, { cache: "no-store", signal: AbortSignal.timeout(15_000), baseUrl: window.location.origin }),
    v3Shapes(),
  ]);
  return { status: response.status, body: response.ok ? shapeIn(shapes).parse(await response.json()) : null };
}

const FRESH = 5 * 60_000;
const kept = new Map<string, { value: unknown; since: number }>();
/** State that is still there for a while on the way back to the article, and in its other language: the page is as long as it was. */
function useKept<T>(name: string, initial: T): [T, (value: T) => void] {
  const [state, setState] = useState(() => {
    const was = kept.get(name);
    return was && Date.now() - was.since < FRESH ? (was as { value: T; since: number }) : { value: initial, since: Date.now() };
  });
  return [
    state.value,
    (value) => {
      const next = { value, since: Date.now() };
      kept.set(name, next);
      setState(next);
    },
  ];
}

/** One read at a time, from the page or by itself after one that failed (`missing`). */
function useReading(act: () => Promise<void>, missing: boolean) {
  const [now, setNow] = useState({ busy: false, failed: false });
  const busy = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const read = async () => {
    if (busy.current) return;
    busy.current = true;
    setNow(({ failed }) => ({ busy: true, failed }));
    // That it could not be read is not said before what says it has opened.
    const opened = new Promise((done) => setTimeout(done, TIME.sheet));
    const failed = await act().then(
      () => false,
      () => opened.then(() => true),
    );
    busy.current = false;
    if (!gone.current) setNow({ busy: false, failed });
  };
  useRetrying(missing && now.failed, () => void read());
  return { ...now, read: () => void read() };
}

/** Grey rows where a list will stand, as tall as its rows: on a phone a title takes two lines. */
function Coming({ rows }: { rows: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows of nothing.
        <div key={i} className="flex h-[82px] flex-col justify-center gap-2 sm:h-[60px]">
          <div className="skeleton h-3.5 w-4/5" />
          <div className="skeleton h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

function Failed({ text, busy, onRetry, words }: { text: string; busy: boolean; onRetry: () => void; words: ItemWords }) {
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-4 text-[15px] leading-[22px] text-ink-3">
      {text}
      <button type="button" onClick={onRetry} data-waiting={busy} className={`${TEXT_BUTTON} waiting`}>
        {words.retry}
      </button>
    </p>
  );
}

/** The most a first page of the list holds (V3GroupReportsQuery). */
const PAGE = 20;

/** "另有 N 家信源报道": the other reports of the reading group, or of the fact, this report belongs to. */
export function GroupSources({ item, words, locale }: Shown) {
  const { report_group: report, fact_group: fact } = item;
  const group = report ?? fact;
  if (!group || group.report_count <= 1) return null;
  const path = `/api/v3/${report ? "report-groups" : "facts"}/${encodeURIComponent(group.id)}/reports`;
  const { additional_source_count: outlets, report_count: count } = group;
  const label = outlets > 0 ? fill(words.moreSources, { count: outlets }) : fill(words.reports, { count });
  return (
    <OtherReports
      key={path}
      own={item.id}
      path={path}
      label={label}
      rows={Math.min(count - 1, PAGE)}
      story={(!report && fact?.story?.id) || null}
      words={words}
      locale={locale}
    />
  );
}

function OtherReports({
  own,
  path,
  label,
  rows,
  story,
  words,
  locale,
}: Omit<Shown, "item"> & { own: string; path: string; label: string; rows: number; story: string | null }) {
  const readSet = useReadSet();
  const [open, setOpen] = useKept(`${path} open`, false);
  const [list, setList] = useKept<{ reports: Report[] | null; next: string | null }>(path, { reports: null, next: null });
  const { reports, next } = list;
  const box = useRef<HTMLUListElement>(null);
  const { busy, failed, read } = useReading(async () => {
    const page = (cursor: string | null) => readV3(cursor ? `${path}?${new URLSearchParams({ cursor })}` : path, (shapes) => shapes.V3GroupReports);
    let from = next;
    let answer = await page(from);
    // A list that has changed since its first page starts again from the top.
    if (from && (answer.status === 400 || answer.status === 409)) {
      from = null;
      answer = await page(null);
    }
    const { body } = answer;
    if (!body) throw new Error(String(answer.status));
    const added = body.reports.filter((other) => other.id !== own);
    const before = from ? (reports ?? []) : [];
    if (!before.length) return setList({ reports: added, next: body.next_cursor });
    grow(box.current, () => setList({ reports: [...before, ...added], next: body.next_cursor }));
    const rowsNow = [...(box.current?.children ?? [])].slice(before.length);
    if (!still()) for (const row of rowsNow) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TIME.quick, easing: "ease" });
    // The keyboard goes on with the first of them; the page itself does not move.
    rowsNow[0]?.querySelector("a")?.focus({ preventScroll: true });
  }, open);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, as it opens.
  useEffect(() => {
    if (open && !reports) read();
  }, [open]);
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="inline-flex min-h-11 items-center gap-1 text-[15px] text-ink-3 hover:text-ink"
      >
        {label}
        <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
      </button>
      <Collapse open={open}>
        <div className="rounded-control bg-bg-sunk px-3 py-1 dark:bg-bg-muted/60">
          <Settle id={reports ? "list" : failed ? "failed" : "coming"}>
            {reports ? (
              <ul ref={box} className="fade-in divide-y divide-line-soft">
                {reports.map((other) => (
                  <li key={other.id} className="flex items-center gap-1">
                    <Link
                      to={localizedPath(`/items/${other.id}`, locale)}
                      onClick={() => markRead(other.id)}
                      className={`min-w-0 flex-1 py-2.5 text-[15px] leading-[22px] hover:text-accent ${readSet.has(other.id) ? "text-ink-3" : "text-ink"}`}
                    >
                      <span lang={locale === "en" ? "zh-CN" : undefined}>{other.title}</span>
                      <span className="block text-[13px] leading-[18px] text-ink-4">
                        {shortSourceName(other.publisher.name)}
                        {readSet.has(other.id) && ` · ${words.read}`}
                      </span>
                    </Link>
                    <a
                      href={other.original_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={words.openOriginal}
                      className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 hover:text-accent"
                    >
                      <Icon name="external" size={16} />
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              !failed && <Coming rows={rows} />
            )}
            {failed && <Failed text={words.reportsFailed} busy={busy} onRetry={read} words={words} />}
          </Settle>
          {next && !failed && (
            <button type="button" onClick={read} aria-busy={busy} data-waiting={busy} className={`${TEXT_BUTTON} waiting`}>
              {words.loadMore}
            </button>
          )}
          {story && (
            <p>
              <Link to={localizedPath(`/story/${story}`, locale)} className={TEXT_BUTTON}>
                {words.fullEvent} <Icon name="chevronRight" size={16} />
              </Link>
            </p>
          )}
        </div>
      </Collapse>
    </div>
  );
}

const TITLE = "text-[15px] font-medium leading-[22px]";
/** A report in a line of its own: all of it leads there. */
const ROW = "press-row relative -mx-3 rounded-control px-3 py-2.5";
const COVER = "feed-title after:absolute after:inset-0 after:content-[''] hover:text-accent";

/** The event's representative report and its newest development, when the event has at least two reports. */
export function RelatedCoverage({ item, words, locale }: Shown) {
  const value = item.coverage;
  if (!value || value.report_count < 2) return null;
  return (
    <section className="mt-8 border-t border-line pt-5" aria-label={words.coverage}>
      <h2 className="mb-1 text-[17px] font-semibold leading-6">{words.coverage}</h2>
      {[
        { label: words.representative, entry: value.representative },
        { label: words.latest, entry: value.latest },
      ].map(({ label, entry }) => {
        const date = newsSourceDate(entry.published_time);
        return (
          <div key={label} className={entry.id === item.id ? "py-2.5" : ROW}>
            <p className="flex flex-wrap gap-x-2 text-[13px] leading-[18px] text-ink-4">
              <span className="font-semibold text-accent">{label}</span>
              {entry.publisher.first_party && <span>{words.firstParty}</span>}
              {entry.id === item.id && <span>{words.readingNow}</span>}
            </p>
            <h3 className={`${TITLE} mt-1 text-ink`}>
              {entry.id === item.id ? (
                entry.title
              ) : (
                <IntentLink to={localizedPath(`/items/${entry.id}`, locale)} className={COVER}>
                  {entry.title}
                </IntentLink>
              )}
            </h3>
            <p className="mt-0.5 text-[13px] leading-[18px] text-ink-4">
              {entry.publisher.name} · <When date={date} collected={entry.discovered_at} words={words} locale={locale} />
            </p>
            {entry.guide && <p className="mt-1 text-[15px] leading-6 text-ink-3">{entry.guide}</p>}
          </div>
        );
      })}
    </section>
  );
}

/** When it was published as the source says, or else when it was collected. */
export function When({ date, collected, words, locale }: Omit<Shown, "item"> & { date: ReturnType<typeof newsSourceDate>; collected?: string }) {
  const iso = date?.dateTime ?? collected;
  if (!iso) return null;
  return (
    <time dateTime={iso} className="num" suppressHydrationWarning>
      {date ? (date.dateOnly ? dayOf(iso, locale) : momentOf(iso, locale)) : fill(words.collectedAt, { time: momentOf(iso, locale) })}
    </time>
  );
}

/** How far ahead of the reader the event's other developments are read. */
const AHEAD = "800px";

/** The event's other developments, read as the reader comes near; absence and a failed read stay distinct. */
export function StoryFollowups({ item, words, locale }: Shown) {
  if (!item.story) return null;
  return <Followups key={`${item.story.id} ${item.id}`} item={item} story={item.story.id} words={words} locale={locale} />;
}

function Followups({ item, story, words, locale }: Shown & { story: string }) {
  const [items, setItems] = useKept<Followup[] | null>(`followups ${story} ${item.id}`, null);
  const { busy, failed, read } = useReading(async () => {
    const { body, status } = await readV3(`/api/v3/stories/${encodeURIComponent(story)}/followups`, (shapes) => shapes.V3StoryFollowups);
    if (!body) throw new Error(String(status));
    setItems(body.items.filter((d) => d.item.id !== item.id && d.fact_id !== item.fact_group?.id));
  }, true);
  const anchor = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the reader comes near.
  useEffect(() => {
    if (items) return;
    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        near.disconnect();
        read();
      },
      { rootMargin: AHEAD },
    );
    near.observe(anchor.current!);
    return () => near.disconnect();
  }, []);
  return (
    <section ref={anchor} id="article-developments" className="mt-8 scroll-mt-16 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold leading-6 text-ink">{words.followups}</h2>
        <Link to={localizedPath(`/story/${story}`, locale)} className={TEXT_BUTTON}>
          {words.fullEvent}
          <Icon name="chevronRight" size={16} />
        </Link>
      </div>
      <Settle id={items ? "list" : failed ? "failed" : "coming"}>
        {items ? (
          items.length ? (
            <ul className="fade-in">
              {items.map((d) => {
                const date = newsSourceDate(d.item.published_time);
                return (
                  <li key={d.fact_id} className={ROW}>
                    <h3 className={`${TITLE} text-ink`}>
                      <IntentLink to={localizedPath(`/items/${d.item.id}`, locale)} className={COVER}>
                        {d.item.title}
                      </IntentLink>
                    </h3>
                    <p className="mt-0.5 text-[13px] leading-[18px] text-ink-4">
                      {shortSourceName(d.item.publisher_name)}
                      {date && " · "}
                      <When date={date} words={words} locale={locale} />
                    </p>
                    {d.item.guide && <p className="mt-1 text-[15px] leading-6 text-ink-3">{d.item.guide}</p>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="fade-in text-[15px] leading-[22px] text-ink-3">{words.noFollowups}</p>
          )
        ) : failed ? (
          <Failed text={words.followupsFailed} busy={busy} onRetry={read} words={words} />
        ) : (
          <div role="status" className="noscript:hidden">
            <span className="sr-only">{words.followupsLoading}</span>
            <Coming rows={3} />
          </div>
        )}
      </Settle>
    </section>
  );
}
