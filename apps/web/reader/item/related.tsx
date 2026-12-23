// What the reading page shows beside the report (TASK-0902), the old page's parts with the same markup and words:
// the other sources of its reading group or fact (app/features/feed/ReadingGroup.tsx GroupSources), the event's
// representative and latest report (app/features/item/RelatedCoverage.tsx) and the event's other developments
// (app/features/item/StoryFollowups.tsx). The lists are read by the browser from the public v3 lists (TASK-0798),
// which are the same reads the old page makes on /api/site with the item page's filters.
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { z } from "zod";
import type { V3GroupReports, V3ItemDetail, V3StoryFollowups } from "@amp/contracts/http/v3";
import { fullDateTime, newsSourceDate, shortSourceName } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { markRead, useReadSet } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { type V3Shapes, v3Shapes } from "../lib/shapes.ts";
import { Icon } from "../shell/icons.tsx";
import type { ItemWords } from "./words.ts";

type Item = Omit<z.infer<typeof V3ItemDetail>, "content_version" | "generated_at">;
type Report = z.infer<typeof V3GroupReports>["reports"][number];
type Followup = z.infer<typeof V3StoryFollowups>["items"][number];

/** A public v3 read from the browser: same origin, never a cached copy older than the page. */
async function readV3<T>(
  path: string,
  shapeIn: (shapes: V3Shapes) => { parse(value: unknown): T },
  signal: AbortSignal,
): Promise<{ status: number; body: T | null }> {
  const [response, shapes] = await Promise.all([
    apiFetch(path, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), baseUrl: window.location.origin }),
    v3Shapes(),
  ]);
  return { status: response.status, body: response.ok ? shapeIn(shapes).parse(await response.json()) : null };
}

// Whether a group was left open, per history entry: back to the page finds it as it was left (in memory only; the old
// list pages also keep loaded pages in session storage, which an article page does not need).
const openGroups = new Map<string, boolean>();

type Paged = { loading: boolean; items: Report[]; error: boolean; next: string | null; loaded: boolean };
const EMPTY: Paged = { loading: false, items: [], error: false, next: null, loaded: false };

/** "另有 N 家信源报道": the other reports of the reading group, or of the fact, this report belongs to. */
export function GroupSources({ item, words, locale }: { item: Item; words: ItemWords; locale: Locale }) {
  const readSet = useReadSet();
  const entry = useLocation().key;
  const report = item.report_group;
  const fact = item.fact_group;
  const group = report
    ? {
        path: `/api/v3/report-groups/${encodeURIComponent(report.id)}/reports`,
        additional: report.additional_source_count,
        count: report.report_count,
        story: null,
      }
    : fact
      ? { path: `/api/v3/facts/${encodeURIComponent(fact.id)}/reports`, additional: fact.additional_source_count, count: fact.report_count, story: fact.story }
      : null;
  const key = `${entry}|${item.id}|${group?.path ?? ""}`;
  // Another article on the same page component starts from its own remembered state, not this one's.
  const [shown, setShown] = useState(() => ({ key, open: openGroups.get(key) ?? false }));
  const open = shown.key === key ? shown.open : (openGroups.get(key) ?? false);
  const setOpen = (value: boolean) => {
    openGroups.set(key, value);
    setShown({ key, open: value });
  };
  const [state, setState] = useState<Paged & { key: string }>({ ...EMPTY, key });
  const current = state.key === key ? state : EMPTY;
  const request = useRef<AbortController | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request for the last group is dropped when the group changes.
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [key],
  );
  const load = async (cursor: string | null): Promise<void> => {
    if (!group || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState((s) => ({ ...(s.key === key ? s : EMPTY), key, loading: true, error: false }));
    const url = (after: string | null) => (after ? `${group.path}?${new URLSearchParams({ cursor: after })}` : group.path);
    try {
      let read = await readV3(url(cursor), (shapes) => shapes.V3GroupReports, controller.signal);
      // A list that changed since its first page starts again from the top, once (the old page's rule).
      if ((read.status === 400 || read.status === 409) && cursor) {
        cursor = null;
        read = await readV3(url(null), (shapes) => shapes.V3GroupReports, controller.signal);
      }
      if (!read.body) throw new Error(String(read.status));
      const body = read.body;
      if (controller.signal.aborted) return;
      setState((s) => ({
        key,
        loading: false,
        error: false,
        loaded: true,
        next: body.next_cursor,
        items: cursor && s.key === key ? [...s.items, ...body.reports] : body.reports,
      }));
    } catch {
      if (!controller.signal.aborted) setState((s) => ({ ...s, loading: false, error: true }));
    } finally {
      if (request.current === controller) request.current = null;
    }
  };
  // Left open on this history entry: read the first page again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the group or the history entry changes.
  useEffect(() => {
    if (openGroups.get(key)) void load(null);
  }, [key]);
  if (!group || group.count <= 1) return null;
  const others = current.items.filter((r) => r.id !== item.id);
  const label = group.additional > 0 ? fill(words.moreSources, { count: group.additional }) : fill(words.reports, { count: group.count });
  return (
    <div className="mt-5">
      <div>
        <button
          type="button"
          aria-expanded={open}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOpen(!open);
            if (!open && !current.loaded && !current.loading) void load(null);
          }}
          className="relative z-10 inline-flex items-center gap-0.5 text-[13.5px] text-ink-4 transition-colors hover:text-accent"
        >
          {label}
          <Icon name="chevronDown" size={13} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
        </button>
        {open && (
          <div className="anim-collapse-in relative z-10 grid grid-cols-[minmax(0,1fr)]" style={{ "--anim-ms": "240ms" } as CSSProperties}>
            <div className="min-h-0 overflow-hidden">
              <div className="mt-2 rounded-control bg-bg-sunk px-3 py-2 dark:bg-bg-muted/60">
                <ul className="divide-y divide-line-soft">
                  {others.map((r) => (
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
                  ))}
                </ul>
                <LoadState
                  loading={current.loading}
                  error={current.error}
                  next={current.next}
                  empty={others.length === 0}
                  onMore={() => load(current.next)}
                  onRetry={() => load(null)}
                  words={words}
                />
                {group.story && (
                  <Link
                    to={localizedPath(`/story/${group.story.id}`, locale)}
                    className="mt-1 inline-flex items-center gap-0.5 py-1 text-[13.5px] font-medium text-accent hover:text-accent-ink"
                  >
                    {words.fullEvent} <Icon name="arrowUpRight" size={12} />
                  </Link>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LoadState({
  loading,
  error,
  next,
  onMore,
  onRetry,
  empty,
  words,
}: {
  loading: boolean;
  error: boolean;
  next: string | null;
  onMore: () => void;
  onRetry: () => void;
  empty: boolean;
  words: ItemWords;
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
      <button type="button" onClick={onRetry} className="py-1 text-[13.5px] text-hot">
        {words.groupRetry}
      </button>
    );
  if (next && !loading)
    return (
      <button type="button" onClick={onMore} className="py-1 text-[13.5px] text-accent hover:underline">
        {words.loadMore}
      </button>
    );
  return null;
}

/** The event's representative report and its newest development, when the event has at least two reports. */
export function RelatedCoverage({ item, words, locale }: { item: Item; words: ItemWords; locale: Locale }) {
  const value = item.coverage;
  if (!value || value.report_count < 2) return null;
  return (
    <section className="mt-8 border-t border-line pt-5" aria-label={words.coverage}>
      <h2 className="mb-3 text-[15px] font-semibold">{words.coverage}</h2>
      <div className="space-y-4">
        {[
          { label: words.representative, entry: value.representative },
          { label: words.latest, entry: value.latest },
        ].map(({ label, entry }) => (
          <div key={label}>
            <p className="mb-1 flex flex-wrap gap-2 text-[12px] text-ink-4">
              <span className="font-semibold text-accent">{label}</span>
              {entry.publisher.first_party && <span>{words.firstParty}</span>}
              {entry.id === item.id && <span className="text-accent">{words.readingNow}</span>}
            </p>
            <Link
              to={localizedPath(`/items/${entry.id}`, locale)}
              aria-current={entry.id === item.id ? "page" : undefined}
              className="text-[14px] text-ink-2 hover:text-accent"
            >
              {entry.title}
            </Link>
            <p className="mt-1 text-[12px] text-ink-4">
              {entry.publisher.name} ·{" "}
              {newsSourceDate(entry.published_time)?.text ?? fill(words.collectedAt, { discoveredAt: fullDateTime(entry.discovered_at) })}
            </p>
            {entry.guide && <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{entry.guide}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The event's other developments, read on approach; absence and a failed read stay distinct. */
export function StoryFollowups({ item, words, locale }: { item: Item; words: ItemWords; locale: Locale }) {
  const story = item.story;
  const storyId = story?.id ?? null;
  const currentFactId = item.fact_group?.id;
  const [state, setState] = useState<{ status: "waiting" | "loading" | "ready" | "error"; items: Followup[]; more: boolean }>({
    status: "waiting",
    items: [],
    more: false,
  });
  const anchor = useRef<HTMLElement>(null);
  const retry = useRef<() => void>(() => {});
  useEffect(() => {
    if (!storyId) return;
    const controller = new AbortController();
    let pending = false;
    setState({ status: "waiting", items: [], more: false });
    const load = async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      setState({ status: "loading", items: [], more: false });
      try {
        const read = await readV3(`/api/v3/stories/${encodeURIComponent(storyId)}/followups`, (shapes) => shapes.V3StoryFollowups, controller.signal);
        if (!read.body) throw new Error("followups unavailable");
        const body = read.body;
        if (!controller.signal.aborted)
          setState({ status: "ready", items: body.items.filter((d) => d.item.id !== item.id && d.fact_id !== currentFactId), more: body.more });
      } catch {
        if (!controller.signal.aborted) setState({ status: "error", items: [], more: false });
      } finally {
        pending = false;
      }
    };
    retry.current = () => {
      void load();
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              if (entries.some((entry) => entry.isIntersecting)) {
                observer?.disconnect();
                void load();
              }
            },
            { rootMargin: "500px" },
          );
    if (observer && anchor.current) observer.observe(anchor.current);
    else void load();
    return () => {
      observer?.disconnect();
      controller.abort();
    };
  }, [storyId, item.id, currentFactId]);
  if (!story) return null;
  const storyPath = localizedPath(`/story/${story.id}`, locale);
  return (
    <section id="article-developments" className="scroll-mt-16">
      <section ref={anchor} className="mt-10 border-t border-line pt-5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-ink">{words.followups}</h2>
          <MoreLink to={storyPath}>{words.fullEvent}</MoreLink>
        </div>
        <noscript>
          <a href={storyPath}>{words.allFollowups}</a>
        </noscript>
        {state.status === "waiting" && (
          <button type="button" onClick={() => retry.current()} className="text-[13px] text-accent">
            {words.loadFollowups}
          </button>
        )}
        {state.status === "loading" && (
          <p role="status" className="text-[13px] text-ink-3">
            {words.followupsLoading}
          </p>
        )}
        {state.status === "error" && (
          <p role="alert" className="text-[13px] text-ink-3">
            {words.followupsFailed}
            <button type="button" onClick={() => retry.current()} className="ml-2 text-accent">
              {words.followupsRetry}
            </button>
          </p>
        )}
        {state.status === "ready" && state.items.length === 0 && <p className="text-[13px] text-ink-3">{words.noFollowups}</p>}
        {state.status === "ready" && state.items.length > 0 && (
          <ul className="divide-y divide-line-soft">
            {state.items.map((d) => {
              const date = newsSourceDate(d.item.published_time);
              return (
                <li key={d.fact_id} className="py-2.5">
                  <Link to={localizedPath(`/items/${d.item.id}`, locale)} className="text-[13.5px] leading-snug text-ink-2 hover:text-accent">
                    {d.item.title}
                  </Link>
                  <p className="mt-1 text-[12px] text-ink-4">
                    {shortSourceName(d.item.publisher_name)} ·{" "}
                    {date ? (
                      <time dateTime={date.dateTime}>
                        {date.label} {date.text}
                      </time>
                    ) : (
                      words.sourceTimeUnconfirmed
                    )}
                  </p>
                  {d.item.guide && <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{d.item.guide}</p>}
                </li>
              );
            })}
          </ul>
        )}
        {state.status === "ready" && state.more && <p className="mt-2 text-[12px] text-ink-4">{words.moreFollowups}</p>}
      </section>
    </section>
  );
}

function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-0.5 whitespace-nowrap text-[12px] font-semibold text-accent hover:text-accent-ink">
      {children}
      <Icon name="chevronRight" size={13} />
    </Link>
  );
}
