// The expansions under a news card (TASK-0906), the old card's (app/features/feed/ReadingGroup.tsx) with the same markup
// and words: the other sources of the card's reading group or fact ("另有 N 家信源报道") and the event's developments
// ("N 条进展"). The browser reads them from the public v3 lists (TASK-0798, TASK-0905) with the list's filters,
// each list only the filters it applies (v3 refuses the others). Each loads on first open and pages on demand; on the way
// back from an article it stands as it was left, and is read again behind that.
import { type ReactNode, useEffect, useRef } from "react";
import type { z } from "zod";
import type { V3GroupReports, V3StoryDevelopments } from "@amp/contracts/http/v3";
import { newsSourceDate, shortSourceName } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { useReadSet } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath, wordsFor } from "../i18n/locale.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Collapse, Settle, Swap } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import type { Card } from "./card.tsx";
import type { FeedWords } from "./words.ts";

type Report = z.infer<typeof V3GroupReports>["reports"][number];
type Development = z.infer<typeof V3StoryDevelopments>["developments"][number];

/** The list's filters by their v3 names. */
export type GroupFilters = Partial<
  Record<"category" | "tag" | "topic" | "jurisdiction" | "q" | "tab" | "source" | "mineral" | "on" | "from" | "to" | "featured", string | null>
> & {
  /** Which reports a group lists: every public one (全部动态) or the featured ones (精选, from three months back). */
  scope?: "all" | "selected";
};
/** What each v3 list applies: a fact's reports and an event's developments the category, tag and topic; a reading group every list filter. */
const FACT_KEYS = ["category", "tag", "topic"] as const;
const GROUP_KEYS = ["category", "tag", "topic", "jurisdiction", "q", "tab", "source", "mineral", "on", "from", "to", "featured"] as const;

function query(filters: GroupFilters | undefined, keys: readonly (keyof GroupFilters)[], scope: boolean, cursor: string | null) {
  const sp = new URLSearchParams();
  for (const key of keys) {
    const value = filters?.[key];
    if (value) sp.set(key, value);
  }
  // The old lists read each group in the list's own scope: 全部动态 every report, 精选 the featured ones.
  if (scope && filters) sp.set("scope", filters.scope ?? "all");
  if (cursor) sp.set("cursor", cursor);
  return sp;
}

/** What a page of a group's list says, checked against its shape. */
type ReadPage<T> = (body: unknown, shapes: V3Shapes) => { items: T[]; next: string | null };
type Paged<T> = { loading: boolean; items: T[]; error: boolean; next: string | null; loaded: boolean };
const EMPTY = { loading: false, items: [], error: false, next: null, loaded: false };

/**
 * Whether one group is open, and what it holds. One list at a time: when the filters change, earlier pages and late
 * responses of the old list are dropped.
 */
function useGroup<T>(name: string, url: (cursor: string | null) => string, read: ReadPage<T>) {
  const scope = url(null);
  const [open, setOpen] = useEntryState(`${name} open`, false);
  const [kept, keep] = useEntryState<Paged<T> & { scope: string }>(name, { ...EMPTY, scope });
  const state = kept.scope === scope ? kept : { ...EMPTY, scope };
  const now = useRef(state);
  now.current = state;
  const request = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request for the last list is dropped when the list changes.
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [scope],
  );
  /** The next page, or with `again` the first one once more, unseen unless it is another. */
  const load = async (again = false): Promise<void> => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const change = (to: Partial<Paged<T>>) => {
      if (now.current.scope !== scope || controller.signal.aborted) return;
      now.current = { ...now.current, ...to };
      keep(now.current);
    };
    if (!again) change({ loading: true });
    const get = (after: string | null) =>
      apiFetch(url(after), { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), baseUrl: window.location.origin });
    try {
      let cursor = again ? null : state.next;
      const [first, shapes] = await Promise.all([get(cursor), v3Shapes()]);
      let res = first;
      // An expired cursor gets one fresh first page, never an unbounded retry loop.
      if ((res.status === 400 || res.status === 409) && cursor) {
        cursor = null;
        res = await get(null);
      }
      if (!res.ok) throw new Error(String(res.status));
      const { items, next } = read(await res.json(), shapes);
      const had = now.current.items;
      const same = again && items.length > 0 && JSON.stringify(items) === JSON.stringify(had.slice(0, items.length));
      change({ loading: false, error: false, loaded: true, ...(same ? {} : { items: cursor ? [...had, ...items] : items, next }) });
    } catch {
      // That it could not be read is so until it has been.
      if (!again) change({ loading: false, error: true });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  const missing = open && !state.loaded;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a list is read when it opens, or when another takes its place.
  useEffect(() => {
    if (missing) void load();
  }, [missing, scope]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on the way back.
  useEffect(() => {
    if (open && state.loaded) void load(true);
  }, []);
  useRetrying(open && state.error, () => void load());
  return { open, toggle: () => setOpen(!open), state, more: () => void load() };
}

/** `roomy`: in a row that itself opens in place and leads on to the whole event (the home page, TASK-1043). */
type Size = { roomy?: boolean };

function Toggle({ open, onToggle, roomy, children }: Size & { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={roomy ? TEXT_BUTTON : "relative z-10 inline-flex min-h-11 items-center gap-1 text-[15px] text-ink-3 hover:text-ink"}
    >
      {children}
      <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/** What a page of a group holds at first (V3GroupReportsQuery, V3StoryDevelopmentsQuery). */
const FIRST = { reports: 20, developments: 10 } as const;

/**
 * Opens over the card's whole width, under whichever buttons stand in its last row. While it is read it is as tall as
 * the `rows` that come; what could not be read says so in `failed`.
 */
function Panel<T>({
  open,
  state,
  rows,
  failed,
  onMore,
  foot,
  words,
  locale,
  children,
}: {
  open: boolean;
  state: Paged<T>;
  rows: number;
  failed: string;
  onMore: () => void;
  foot?: ReactNode;
  words: FeedWords;
  locale: Locale;
  children: ReactNode;
}) {
  const { loading, error, next, loaded, items } = state;
  return (
    <Collapse open={open} className="relative z-10 order-1 min-w-0 basis-full">
      <Settle id={`${error} ${loaded} ${items.length} ${next === null}`} className="mb-2.5 mt-1 rounded-control bg-bg-sunk dark:bg-bg-muted/60">
        <div className="px-3 py-1">
          {loaded ? (
            <div className="fade-in">{children}</div>
          ) : error ? null : (
            <div aria-hidden="true">
              {Array.from({ length: rows }, (_, row) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: they are all alike.
                <div key={row} className="flex h-[60px] flex-col justify-center gap-2">
                  <div className="skeleton h-3.5 w-4/5" />
                  <div className="skeleton h-3 w-24" />
                </div>
              ))}
            </div>
          )}
          {error && (
            <p role="status" className="flex flex-wrap items-center gap-x-3 text-[15px] leading-[22px] text-ink-3">
              {failed}
              <button type="button" onClick={onMore} disabled={loading} className={`${TEXT_BUTTON} disabled:opacity-50`}>
                {wordsFor(locale).retry}
              </button>
            </p>
          )}
          <div className="flex flex-wrap gap-x-5">
            {loaded && next && !error && (
              <button type="button" onClick={onMore} aria-busy={loading} className={TEXT_BUTTON}>
                <Swap id={loading ? 1 : 0}>{loading ? words.loading : words.loadMore}</Swap>
              </button>
            )}
            {foot}
          </div>
        </div>
      </Settle>
    </Collapse>
  );
}

function FullEvent({ id, words, locale }: { id: string; words: FeedWords; locale: Locale }) {
  return (
    <Link to={localizedPath(`/story/${id}`, locale)} className={TEXT_BUTTON}>
      {words.fullEvent} <Icon name="chevronRight" size={16} />
    </Link>
  );
}

/** One other report: its title over who it is from, and the original beside them. */
function OtherReport({ report, read, words, locale }: { report: Report; read: boolean; words: FeedWords; locale: Locale }) {
  return (
    <li className="flex items-center gap-1">
      <Link
        to={localizedPath(`/items/${report.id}`, locale)}
        className={`min-w-0 flex-1 py-2.5 text-[15px] leading-[22px] hover:text-accent ${read ? "text-ink-3" : "text-ink"}`}
      >
        <span lang={locale === "en" ? "zh-CN" : undefined}>{report.title}</span>
        <span className="block text-[13px] leading-[18px] text-ink-4">
          {shortSourceName(report.publisher.name)}
          {read && ` · ${words.read}`}
        </span>
      </Link>
      <a
        href={report.original_url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={words.openOriginal}
        className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 hover:text-accent"
      >
        <Icon name="external" size={16} />
      </a>
    </li>
  );
}

/**
 * "另有 N 家信源报道": other reports of the reading group, or of the fact, the card stands for. `said`: how a page that
 * counts the outlets of the whole event too puts it. The button and what it opens stand in the row they are put in.
 */
export function GroupSources({
  card,
  filters,
  roomy,
  said,
  words,
  locale,
}: Size & { card: Card; filters?: GroupFilters; said?: (outlets: number) => string; words: FeedWords; locale: Locale }) {
  const readSet = useReadSet();
  const parentId = card.item.id;
  const report = card.report_group;
  const fact = card.fact_group;
  const kind = report ? "report-groups" : "facts";
  const id = report?.id ?? fact!.id;
  const keys = report ? GROUP_KEYS : FACT_KEYS;
  const { open, toggle, state, more } = useGroup<Report>(
    `sources ${parentId}`,
    (cursor) => `/api/v3/${kind}/${encodeURIComponent(id)}/reports?${query(filters, keys, !!report, cursor)}`,
    (body, shapes) => {
      const parsed = shapes.V3GroupReports.parse(body);
      if (parsed.group_id !== id) throw new Error("Unexpected reading group");
      return { items: parsed.reports, next: parsed.next_cursor };
    },
  );
  const additional = report?.additional_source_count ?? fact!.additional_source_count;
  const count = report?.report_count ?? fact!.report_count;
  const others = additional === 1 ? words.oneMoreSource : fill(words.moreSources, { count: additional });
  const label = additional > 0 ? (said?.(additional) ?? others) : fill(words.reports, { count });
  return (
    <>
      <Toggle open={open} roomy={roomy} onToggle={toggle}>
        {label}
      </Toggle>
      <Panel
        open={open}
        state={state}
        rows={Math.max(1, Math.min(count - 1, FIRST.reports))}
        failed={words.reportsFailed}
        onMore={more}
        foot={!roomy && !report && fact?.story && fact.development_count <= 1 && <FullEvent id={fact.story.id} words={words} locale={locale} />}
        words={words}
        locale={locale}
      >
        <ul className="divide-y divide-line-soft">
          {state.items
            .filter((other) => other.id !== parentId)
            .map((other) => (
              <OtherReport key={other.id} report={other} read={readSet.has(other.id)} words={words} locale={locale} />
            ))}
        </ul>
      </Panel>
    </>
  );
}

/** "N 条进展": the facts of the card's event. */
export function GroupDevelopments({ card, filters, words, locale }: { card: Card; filters?: GroupFilters; words: FeedWords; locale: Locale }) {
  const group = card.fact_group!;
  const story = group.story!;
  const parentId = card.item.id;
  const { open, toggle, state, more } = useGroup<Development>(
    `developments ${parentId}`,
    (cursor) => `/api/v3/stories/${encodeURIComponent(story.id)}/developments?${query(filters, FACT_KEYS, true, cursor)}`,
    (body, shapes) => {
      const parsed = shapes.V3StoryDevelopments.parse(body);
      return { items: parsed.developments, next: parsed.next_cursor };
    },
  );
  return (
    <>
      <Toggle open={open} onToggle={toggle}>
        {fill(words.developments, { count: group.development_count })}
      </Toggle>
      <Panel
        open={open}
        state={state}
        rows={Math.min(group.development_count, FIRST.developments)}
        failed={words.developmentsFailed}
        onMore={more}
        foot={<FullEvent id={story.id} words={words} locale={locale} />}
        words={words}
        locale={locale}
      >
        <ol className="relative pl-3.5 before:absolute before:bottom-5 before:left-[3px] before:top-5 before:w-px before:bg-line">
          {state.items.map((d) => (
            <li key={d.fact_id} className="relative">
              <span
                className={`absolute -left-[13.5px] top-[17px] size-[7px] rounded-full ring-2 ring-bg-sunk dark:ring-bg-muted ${d.representative.id === parentId ? "bg-accent" : "bg-line-strong"}`}
              />
              <Link to={localizedPath(`/items/${d.representative.id}`, locale)} className="block py-2.5 text-[15px] leading-[22px] text-ink hover:text-accent">
                <span lang={locale === "en" ? "zh-CN" : undefined}>{d.title}</span>
                <span className="block text-[13px] leading-[18px] text-ink-4">
                  {shortSourceName(d.representative.publisher_name)} ·{" "}
                  <span className="num">{newsSourceDate(d.representative.published_time)?.text ?? words.sourceTimeUnknown}</span>
                  {d.report_count > 1 ? ` · ${fill(words.reports, { count: d.report_count })}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </Panel>
    </>
  );
}
