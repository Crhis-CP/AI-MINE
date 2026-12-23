// The expansions under a news card (TASK-0906), the old card's (app/features/feed/ReadingGroup.tsx) with the same markup
// and words: the other sources of the card's reading group or fact ("另有 N 家信源报道") and the event's developments
// ("展开 N 条进展"). The browser reads them from the public v3 lists (TASK-0798, TASK-0905) with the list's filters,
// each list only the filters it applies (v3 refuses the others). Each loads on first open and pages on demand; what
// was open and loaded is kept per history entry, so back from an article finds the list as it was left.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { z } from "zod";
import type { V3GroupReports, V3StoryDevelopments } from "@amp/contracts/http/v3";
import { newsSourceDate, shortSourceName } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { markRead, useReadSet } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { isReload } from "../lib/restore.ts";
import { sessionCache } from "../lib/session-cache.ts";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Icon } from "../shell/icons.tsx";
import type { Card } from "./card.tsx";
import { Collapse } from "./ui.tsx";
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

// What each group had open and loaded, per history entry: in memory for back within the app; in session storage for a
// page the browser reloaded on back/forward.
interface Saved {
  open: boolean;
  paged: Paged<unknown> & { scope: string };
}
const groupsCache = sessionCache<{ savedAt: number; groups: Record<string, Saved> }>("amp:groups:", 30 * 60 * 1000);

function stored(entry: string): Record<string, Saved> {
  return groupsCache.read(entry)?.groups ?? {};
}

function remember(entry: string, key: string, saved: Saved) {
  const keep = saved.open || saved.paged.loaded;
  const groups = groupsCache.peek(entry)?.groups;
  // Most groups are never opened: nothing to read or write for them.
  if (!keep && !groups?.[key]) return;
  const next = { ...(groups ?? stored(entry)) };
  if (keep) next[key] = { ...saved, paged: { ...saved.paged, items: [], loaded: false, next: null, loading: false } };
  else delete next[key];
  groupsCache.set(entry, { savedAt: Date.now(), groups: next });
}

/** One list at a time: when the filters change, earlier pages and late responses of the old list are dropped. */
function usePaged<T>(url: (cursor: string | null) => string, read: ReadPage<T>) {
  const scope = url(null);
  const latest = useRef(scope);
  latest.current = scope;
  const [state, setState] = useState<Paged<T> & { scope: string }>(() => ({ ...EMPTY, scope }));
  const current: Paged<T> = state.scope === scope ? state : EMPTY;
  const request = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request for the last list is dropped when the list changes.
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [scope],
  );
  const load = async (cursor: string | null): Promise<void> => {
    if (request.current) return;
    const at = scope;
    const controller = new AbortController();
    request.current = controller;
    const active = () => latest.current === at && !controller.signal.aborted;
    setState((s) => ({ ...(s.scope === at ? s : EMPTY), scope: at, loading: true, error: false }));
    const get = (after: string | null) =>
      apiFetch(url(after), { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), baseUrl: window.location.origin });
    try {
      const [first, shapes] = await Promise.all([get(cursor), v3Shapes()]);
      let res = first;
      // An expired cursor gets one fresh first page, never an unbounded retry loop.
      if ((res.status === 400 || res.status === 409) && cursor) {
        cursor = null;
        res = await get(null);
      }
      if (!res.ok) throw new Error(String(res.status));
      const page = read(await res.json(), shapes);
      if (!active()) return;
      setState((s) => ({
        scope: at,
        loading: false,
        error: false,
        loaded: true,
        next: page.next,
        items: cursor && s.scope === at ? [...s.items, ...page.items] : page.items,
      }));
    } catch {
      if (active()) setState((s) => ({ ...s, loading: false, error: true }));
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  const restore = (saved: Paged<T> & { scope: string }) => {
    if (saved.scope === latest.current) setState({ ...saved, loading: false });
  };
  return { state: current, load, restore, raw: state };
}

/** Open state and pages of one group, restored for the history entry it was left in. */
function useGroupState<T>(key: string, url: (cursor: string | null) => string, read: ReadPage<T>) {
  const entry = useLocation().key;
  const initial = groupsCache.peek(entry)?.groups[key];
  const [open, setOpen] = useState(initial?.open ?? false);
  const paged = usePaged<T>(url, read);
  // A document the browser reloaded on back/forward (never a reader's reload, which asks for a fresh list) gets its
  // groups back after hydration, as the list itself does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restored once per history entry and group.
  useEffect(() => {
    const inMemory = groupsCache.peek(entry)?.groups[key];
    const saved = (inMemory ?? (isReload() ? undefined : stored(entry)[key])) as (Saved & { paged: Paged<T> & { scope: string } }) | undefined;
    if (!saved) return;
    if (!inMemory) {
      setOpen(saved.open);
      paged.restore({ ...saved.paged, items: [], loaded: false, next: null });
    }
    // Left open while its first page was still loading: load it again.
    if (saved.open) void paged.load(null);
  }, [entry, key]);
  useEffect(() => {
    remember(entry, key, { open, paged: paged.raw as Saved["paged"] });
  }, [entry, key, open, paged.raw]);
  return { open, setOpen, ...paged };
}

/** `roomy`: as tall as a finger needs, for a list that opens its rows in place (the home page, TASK-1043). */
type Size = { roomy?: boolean };

function Toggle({ open, onToggle, roomy, children }: Size & { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      className={roomy ? TEXT_BUTTON : "relative z-10 inline-flex items-center gap-0.5 text-[13.5px] text-ink-4 transition-colors hover:text-accent"}
    >
      {children}
      <Icon name="chevronDown" size={roomy ? 16 : 13} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

function Panel({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <Collapse open={open} className="relative z-10">
      <div className="mt-2 rounded-control bg-bg-sunk px-3 py-2 dark:bg-bg-muted/60">{children}</div>
    </Collapse>
  );
}

function LoadState({
  loading,
  error,
  next,
  onMore,
  onRetry,
  empty,
  roomy,
  words,
}: Size & {
  loading: boolean;
  error: boolean;
  next: string | null;
  onMore: () => void;
  onRetry: () => void;
  empty: boolean;
  words: FeedWords;
}) {
  if (loading && empty)
    return (
      <div className="space-y-2 py-1">
        {[0, 1].map((i) => (
          <div key={i} className="skeleton h-4" />
        ))}
      </div>
    );
  if (error)
    return (
      <button type="button" onClick={onRetry} className={roomy ? `${TEXT_BUTTON} !text-hot` : "py-1 text-[13.5px] text-hot"}>
        {words.groupRetry}
      </button>
    );
  if (next && !loading)
    return (
      <button type="button" onClick={onMore} className={roomy ? TEXT_BUTTON : "py-1 text-[13.5px] text-accent hover:underline"}>
        {words.loadMore}
      </button>
    );
  return null;
}

function FullEvent({ id, words, locale }: { id: string; words: FeedWords; locale: Locale }) {
  return (
    <Link
      to={localizedPath(`/story/${id}`, locale)}
      className="mt-1 inline-flex items-center gap-0.5 py-1 text-[13.5px] font-medium text-accent hover:text-accent-ink"
    >
      {words.fullEvent} <Icon name="arrowUpRight" size={12} />
    </Link>
  );
}

/** One other report with room around it: its title over who it is from, and the original beside them. */
function RoomyReport({ report, read, words, locale }: { report: Report; read: boolean; words: FeedWords; locale: Locale }) {
  return (
    <li className="flex items-center gap-1">
      <Link
        to={localizedPath(`/items/${report.id}`, locale)}
        onClick={() => markRead(report.id)}
        className={`min-w-0 flex-1 py-2.5 text-[15px] leading-[22px] transition-colors hover:text-accent ${read ? "text-ink-3" : "text-ink"}`}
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
        className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 transition-colors hover:text-accent"
      >
        <Icon name="external" size={16} />
      </a>
    </li>
  );
}

/**
 * "另有 N 家信源报道": other reports of the reading group, or of the fact, the card stands for. `said`: how a page that
 * counts the outlets of the whole event too puts it.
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
  const { open, setOpen, state, load } = useGroupState<Report>(
    `sources|${kind}|${id}|${parentId}|${query(filters, keys, !!report, null)}`,
    (cursor) => `/api/v3/${kind}/${encodeURIComponent(id)}/reports?${query(filters, keys, !!report, cursor)}`,
    (body, shapes) => {
      const parsed = shapes.V3GroupReports.parse(body);
      if (parsed.group_id !== id) throw new Error("Unexpected reading group");
      return { items: parsed.reports, next: parsed.next_cursor };
    },
  );
  const others = state.items.filter((r) => r.id !== parentId);
  const additional = report?.additional_source_count ?? fact!.additional_source_count;
  const count = report?.report_count ?? fact!.report_count;
  const label = additional > 0 ? (said?.(additional) ?? fill(words.moreSources, { count: additional })) : fill(words.reports, { count });
  return (
    <div>
      <Toggle
        open={open}
        roomy={roomy}
        onToggle={() => {
          setOpen(!open);
          if (!open && !state.loaded && !state.loading) void load(null);
        }}
      >
        {label}
      </Toggle>
      <Panel open={open}>
        <ul className="divide-y divide-line-soft">
          {others.map((r) =>
            roomy ? (
              <RoomyReport key={r.id} report={r} read={readSet.has(r.id)} words={words} locale={locale} />
            ) : (
              <li key={r.id} className="flex items-baseline gap-2 py-1.5 text-[14px]">
                <span className="w-[108px] shrink-0 truncate text-ink-4">{shortSourceName(r.publisher.name)}</span>
                <Link
                  to={localizedPath(`/items/${r.id}`, locale)}
                  onClick={() => markRead(r.id)}
                  className="min-w-0 flex-1 truncate text-ink-2 hover:text-accent"
                >
                  {r.title}
                </Link>
                <span className={`shrink-0 text-[12px] ${readSet.has(r.id) ? "text-ink-4" : "text-accent"}`}>
                  {readSet.has(r.id) ? words.read : words.unread}
                </span>
                <a
                  href={r.original_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={words.openOriginal}
                  className="shrink-0 text-ink-4 hover:text-accent"
                >
                  <Icon name="arrowUpRight" size={13} />
                </a>
              </li>
            ),
          )}
        </ul>
        <LoadState
          roomy={roomy}
          loading={state.loading}
          error={state.error}
          next={state.next}
          empty={others.length === 0}
          onMore={() => load(state.next)}
          onRetry={() => load(null)}
          words={words}
        />
        {!roomy && !report && fact?.story && <FullEvent id={fact.story.id} words={words} locale={locale} />}
      </Panel>
    </div>
  );
}

/** "展开 N 条进展": the other facts of the card's event. */
export function GroupDevelopments({ card, filters, words, locale }: { card: Card; filters?: GroupFilters; words: FeedWords; locale: Locale }) {
  const group = card.fact_group!;
  const story = group.story!;
  const parentId = card.item.id;
  const { open, setOpen, state, load } = useGroupState<Development>(
    `developments|${story.id}|${parentId}`,
    (cursor) => `/api/v3/stories/${encodeURIComponent(story.id)}/developments?${query(filters, FACT_KEYS, true, cursor)}`,
    (body, shapes) => {
      const parsed = shapes.V3StoryDevelopments.parse(body);
      return { items: parsed.developments, next: parsed.next_cursor };
    },
  );
  return (
    <div>
      <Toggle
        open={open}
        onToggle={() => {
          setOpen(!open);
          if (!open && !state.loaded && !state.loading) void load(null);
        }}
      >
        {fill(words.showDevelopments, { count: group.development_count })}
      </Toggle>
      <Panel open={open}>
        <ol className="relative space-y-2 py-1 pl-3.5 before:absolute before:bottom-2 before:left-[3px] before:top-2 before:w-px before:bg-line">
          {state.items.map((d) => (
            <li key={d.fact_id} className="relative">
              <span
                className={`absolute -left-[13.5px] top-[7px] size-[7px] rounded-full ring-2 ring-bg-sunk dark:ring-bg-muted ${d.representative.id === parentId ? "bg-accent" : "bg-line-strong"}`}
              />
              <Link to={localizedPath(`/items/${d.representative.id}`, locale)} className="block text-[14px] leading-snug text-ink-2 hover:text-accent">
                {d.title}
              </Link>
              <div className="mt-0.5 text-[12.5px] text-ink-4">
                {shortSourceName(d.representative.publisher_name)} ·{" "}
                <span className="num">{newsSourceDate(d.representative.published_time)?.text ?? words.sourceTimeUnknown}</span>
                {d.report_count > 1 ? ` · ${fill(words.reports, { count: d.report_count })}` : ""}
              </div>
            </li>
          ))}
        </ol>
        <LoadState
          loading={state.loading}
          error={state.error}
          next={state.next}
          empty={state.items.length === 0}
          onMore={() => load(state.next)}
          onRetry={() => load(null)}
          words={words}
        />
        <FullEvent id={story.id} words={words} locale={locale} />
      </Panel>
    </div>
  );
}
