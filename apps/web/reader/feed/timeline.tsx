// The day-grouped 精选 feed of the home page (TASK-0907), the old feed's markup, words and behaviour
// (app/features/feed/Timeline.tsx): a time rail with cards on desktop, dated rows under grey day bars on phones; it
// keeps its place across back navigation and loads further pages. The first page comes from the page's loader; later
// ones the browser reads from the public v3 timeline (/api/v3/timeline, TASK-0905), and the few cards on them that
// quote a post read the quote's text from the site's reading answer, as the loader does.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { z } from "zod";
import { V3Timeline } from "@amp/contracts/http/v3";
import { beijingDate } from "../../app/lib/format.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { useReadSet } from "../../app/lib/local-state.ts";
import type { QuotedText } from "../item/body.ts";
import type { ItemWords } from "../item/words.ts";
import type { Locale } from "../i18n/locale.ts";
import { isHydrated, type ListSnapshot, markHydrated, readSnapshot, restoreAnchor, saveSnapshot } from "../lib/restore.ts";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import { type Card, FeedCard } from "./card.tsx";
import { DayHeader, TimelineSlot } from "./days.tsx";
import type { GroupFilters } from "./groups.tsx";
import { Collapse, EmptyState } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

const AUTO_BATCHES = 3;

/** The first page as the loader gives it: the v3 answer without its stamp. */
export type TimelinePage = { cards: Card[]; next_cursor: string | null; day_counts: Record<string, number> };
/** The list conditions the timeline reads under (by their v3 names). */
export type TimelineFilters = { category: string | null; tag: string | null; jurisdiction: string | null };

interface ListState {
  cards: Card[];
  nextCursor: string | null;
  dayCounts: Record<string, number>;
  collapsed: string[];
  batches: number;
  unreadOnly: boolean;
}

function filterQuery(f: TimelineFilters, extra: Record<string, string | null | undefined> = {}) {
  const sp = new URLSearchParams();
  if (f.category) sp.set("category", f.category);
  if (f.tag) sp.set("tag", f.tag);
  if (f.jurisdiction) sp.set("jurisdiction", f.jurisdiction);
  for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
  return sp.toString();
}

function fromPage(page: TimelinePage, unreadOnly = false): ListState {
  return { cards: page.cards, nextCursor: page.next_cursor, dayCounts: page.day_counts, collapsed: [], batches: 1, unreadOnly };
}

/** A quoted post's text and translation from the site's reading answer. */
const SiteQuote = z.object({
  x: z
    .object({ quoted: z.object({ text: z.string(), translation: z.string().nullable().optional() }).nullable().optional() })
    .nullable()
    .optional(),
});

/** The quotes of the cards that have one, read alongside; a failed read leaves that card without its quote's text. */
async function readQuotes(cards: Card[], signal: AbortSignal): Promise<Record<string, QuotedText>> {
  const found = await Promise.all(
    cards
      .filter((card) => card.item.social_post?.quoted)
      .map((card) =>
        apiFetch(`/api/site/items/${encodeURIComponent(card.item.id)}`, { signal, baseUrl: window.location.origin })
          .then(async (res) => (res.ok ? (SiteQuote.parse(await res.json()).x?.quoted ?? null) : null))
          .then(
            (quote) => [card.item.id, quote] as const,
            () => [card.item.id, null] as const,
          ),
      ),
  );
  const out: Record<string, QuotedText> = {};
  for (const [id, quote] of found) if (quote) out[id] = { text: quote.text, translation: quote.translation ?? null };
  return out;
}

export function Timeline({
  initial,
  quoted: initialQuotes,
  filters,
  groupFrom,
  words,
  itemWords,
  locale,
}: {
  initial: TimelinePage;
  quoted: Record<string, QuotedText>;
  filters: TimelineFilters;
  /** The first day a featured group lists reports from: three months before the list was read (Beijing date). */
  groupFrom: string;
  words: FeedWords;
  itemWords: ItemWords;
  locale: Locale;
}) {
  const held = useHeldItems();
  const readSet = useReadSet();
  const location = useLocation();
  const navigation = useNavigation();
  const historyKey = location.key;
  const filterKey = filterQuery(filters);
  const lastHistoryKey = useRef(historyKey);
  const lastFilterKey = useRef(filterKey);

  // Back navigation (client side): restore synchronously from the snapshot. A full reload restores after hydration so
  // the first client render matches the server HTML.
  const [state, setState] = useState<ListState>(() => {
    if (isHydrated()) {
      const snap = readSnapshot<ListState>(historyKey);
      if (snap) return { ...fromPage(initial, snap.data.unreadOnly ?? false), collapsed: snap.data.collapsed ?? [] };
    }
    return fromPage(initial);
  });
  const [quotes, setQuotes] = useState<Record<string, QuotedText>>(initialQuotes);
  const groupFilters: GroupFilters = {
    category: filters.category,
    tag: filters.tag,
    jurisdiction: filters.jurisdiction,
    scope: "selected",
    from: groupFrom,
  };
  const restoredRef = useRef(false);
  const restorePending = useRef<ListSnapshot<ListState> | null>(null);
  const lastInitial = useRef(initial);
  const [appliedInitial, setAppliedInitial] = useState(initial);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [freshKeys, setFreshKeys] = useState<Set<string>>(() => new Set());
  const stateRef = useRef(state);
  stateRef.current = state;
  const pageRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (lastInitial.current !== initial) {
      lastInitial.current = initial;
      setAppliedInitial(initial);
      setQuotes((old) => ({ ...old, ...initialQuotes }));
      pageRequest.current?.abort();
      pageRequest.current = null;
      setLoadingMore(false);
      if (lastHistoryKey.current === historyKey && lastFilterKey.current === filterKey && !restorePending.current && stateRef.current.batches > 1) {
        saveSnapshot(historyKey, { ...stateRef.current, cards: [] });
        restorePending.current = readSnapshot<ListState>(historyKey);
      }
      setState((old) => ({ ...fromPage(initial, old.unreadOnly), collapsed: old.collapsed }));
    }
  }, [initial, initialQuotes, historyKey, filterKey]);

  // Filters (the loader data) changed. A page still loading for the old filters is cancelled, and a response that
  // arrives anyway is dropped. Back or forward to a filter already visited restores what that history entry had loaded
  // and folded; a new one starts over.
  useEffect(() => () => pageRequest.current?.abort(), []);
  useLayoutEffect(() => {
    if (lastFilterKey.current !== filterKey || lastHistoryKey.current !== historyKey) {
      lastFilterKey.current = filterKey;
      lastHistoryKey.current = historyKey;
      pageRequest.current?.abort();
      pageRequest.current = null;
      setLoadingMore(false);
      const snap = readSnapshot<ListState>(historyKey);
      if (snap) {
        setState({ ...fromPage(initial, snap.data.unreadOnly ?? false), collapsed: snap.data.collapsed ?? [] });
        restorePending.current = snap;
      } else {
        restorePending.current = null;
        setState(fromPage(initial, stateRef.current.unreadOnly));
      }
    }
  }, [filterKey, initial, historyKey]);

  useLayoutEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const snap = readSnapshot<ListState>(historyKey);
    if (!isHydrated()) {
      markHydrated();
      // Reloads and returns fetch fresh pages to the saved depth; no cached article is resurrected.
      if (snap) {
        setState({ ...fromPage(initial, snap.data.unreadOnly ?? false), collapsed: snap.data.collapsed ?? [] });
        restorePending.current = snap;
      }
      return;
    }
    if (snap) restorePending.current = snap;
  }, [historyKey, initial]);

  // Save the snapshot whenever this history entry is left.
  useEffect(() => {
    if (navigation.state === "loading" && navigation.location && navigation.location.key !== historyKey) {
      saveSnapshot(historyKey, { ...stateRef.current, cards: [] });
    }
  }, [navigation.state, navigation.location, historyKey]);
  useEffect(() => {
    const save = () => saveSnapshot(historyKey, { ...stateRef.current, cards: [] });
    const onHide = () => saveSnapshot(historyKey, { ...stateRef.current, cards: [] }, "[data-card-key]", true);
    // A prefetched navigation can commit without a loading render: capture its anchor before the router replaces the
    // list; modifiers and new tabs leave this history entry in place.
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin === window.location.origin && to.pathname + to.search !== window.location.pathname + window.location.search) save();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", save);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", save);
      window.removeEventListener("pagehide", onHide);
    };
  }, [historyKey]);

  const loadMore = useCallback(async () => {
    const s = stateRef.current;
    if (!s.nextCursor || pageRequest.current) return;
    const key = filterQuery(filters);
    const initialVersion = lastInitial.current;
    const controller = new AbortController();
    pageRequest.current = controller;
    const current = () => lastFilterKey.current === key && lastInitial.current === initialVersion && !controller.signal.aborted;
    setLoadingMore(true);
    setLoadError(false);
    try {
      const read = (cursor?: string) =>
        apiFetch(`/api/v3/timeline?${filterQuery(filters, { cursor })}`, { signal: controller.signal, baseUrl: window.location.origin });
      const res = await read(s.nextCursor);
      if (res.status === 400) {
        // The cursor no longer fits: start over from the head.
        const head = await read();
        if (head.ok) {
          const page = V3Timeline.parse(await head.json());
          const found = await readQuotes(page.cards, controller.signal);
          if (current()) {
            setQuotes((old) => ({ ...old, ...found }));
            setState(fromPage(page, stateRef.current.unreadOnly));
          }
        }
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const page = V3Timeline.parse(await res.json());
      const seen = new Set(stateRef.current.cards.map((c) => c.key));
      const found = await readQuotes(
        page.cards.filter((c) => !seen.has(c.key)),
        controller.signal,
      );
      if (!current()) return;
      setQuotes((old) => ({ ...old, ...found }));
      setState((prev) => {
        const had = new Set(prev.cards.map((c) => c.key));
        const added = page.cards.filter((c) => !had.has(c.key));
        setFreshKeys(new Set(added.map((c) => c.key)));
        return {
          ...prev,
          cards: [...prev.cards, ...added],
          nextCursor: page.next_cursor,
          dayCounts: { ...prev.dayCounts, ...page.day_counts },
          batches: prev.batches + 1,
        };
      });
    } catch {
      if (current()) setLoadError(true);
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [filters]);

  useLayoutEffect(() => {
    const snap = restorePending.current;
    if (!snap || appliedInitial !== initial || loadingMore || pageRequest.current) return;
    const depth = Number.isSafeInteger(snap.data.batches) ? Math.min(50, Math.max(1, snap.data.batches)) : 1;
    if (state.batches < depth && state.nextCursor && !loadError) {
      void loadMore();
      return;
    }
    restorePending.current = null;
    restoreAnchor(snap.anchor, snap.scrollY, snap.keyboardFocus);
  }, [state.batches, state.nextCursor, loadingMore, loadError, loadMore, appliedInitial, initial]);

  // Auto-load a few batches when the sentinel nears the viewport, then hand over to a button.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !state.nextCursor || state.batches >= AUTO_BATCHES) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: "900px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [state.nextCursor, state.batches, loadMore]);

  const today = beijingDate(Date.now());
  const unreadVisible = useCallback(
    (card: Card) => {
      const members = card.report_group?.member_ids ?? (card.fact_group ? card.fact_group.member_ids : undefined);
      const grouped = !!(card.report_group ?? card.fact_group);
      return !readSet.has(card.item.id) || (grouped && (!members || members.some((id) => !readSet.has(id))));
    },
    [readSet],
  );
  const days = useMemo(() => {
    const out: Array<{ day: string; cards: Card[] }> = [];
    for (const c of state.cards) {
      if (held && !held.has(c.item.id)) continue;
      if (state.unreadOnly && !unreadVisible(c)) continue;
      const d = beijingDate(c.anchor_at);
      const last = out[out.length - 1];
      if (last && last.day === d) last.cards.push(c);
      else out.push({ day: d, cards: [c] });
    }
    return out;
  }, [state.cards, held, state.unreadOnly, unreadVisible]);

  const visibleCount = days.reduce((count, day) => count + day.cards.length, 0);
  useEffect(() => {
    if (state.unreadOnly && visibleCount === 0 && state.nextCursor && state.batches < AUTO_BATCHES && !loadingMore && !loadError) void loadMore();
  }, [state.unreadOnly, visibleCount, state.nextCursor, state.batches, loadingMore, loadError, loadMore]);

  const toggleDay = (day: string) =>
    setState((s) => ({ ...s, collapsed: s.collapsed.includes(day) ? s.collapsed.filter((d) => d !== day) : [...s.collapsed, day] }));

  let order = 0;
  const unreadToggle = (
    <button
      type="button"
      aria-pressed={state.unreadOnly}
      onClick={() => setState((s) => ({ ...s, unreadOnly: !s.unreadOnly }))}
      className={`inline-flex min-h-10 items-center gap-2 rounded-full border px-3 text-[13.5px] transition-colors ${state.unreadOnly ? "border-accent/40 bg-accent-soft text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"}`}
    >
      <span aria-hidden="true" className={`size-3.5 rounded-full border ${state.unreadOnly ? "border-accent bg-accent" : "border-line-strong"}`} />
      {words.unreadOnly}
    </button>
  );
  return (
    <div className="relative">
      <div className={`mb-2 flex justify-end ${days.length ? "lg:hidden" : ""}`}>{unreadToggle}</div>
      {days.length === 0 && !loadingMore && (
        <div className="lg:card">
          {state.unreadOnly ? (
            <EmptyState title={state.nextCursor ? words.allReadMore : words.noUnread}>{state.nextCursor ? words.olderUnread : words.turnOffUnread}</EmptyState>
          ) : (
            <EmptyState title={words.noPicksHere}>{words.tryOther}</EmptyState>
          )}
        </div>
      )}

      {days.map(({ day, cards }, dayIndex) => {
        const collapsed = state.collapsed.includes(day);
        const count = state.unreadOnly ? cards.length : (state.dayCounts[day] ?? cards.length);
        return (
          <section key={day} aria-label={day} className="lg:mb-1">
            <DayHeader
              day={day}
              today={today}
              count={count}
              collapsed={collapsed}
              onToggle={() => toggleDay(day)}
              aside={dayIndex === 0 ? unreadToggle : undefined}
              words={words}
              locale={locale}
            />
            <Collapse open={!collapsed}>
              <ol className="lg:pt-1">
                {cards.map((c) => {
                  const fresh = freshKeys.has(c.key);
                  const delay = fresh ? Math.min(order++, 10) * 40 : 0;
                  return (
                    <TimelineSlot key={c.key} dataKey={c.key} card={c} fresh={fresh} delay={delay} words={words}>
                      <FeedCard
                        card={c}
                        quoted={quotes[c.item.id] ?? null}
                        filters={groupFilters}
                        read={state.unreadOnly ? false : undefined}
                        words={words}
                        itemWords={itemWords}
                        locale={locale}
                      />
                    </TimelineSlot>
                  );
                })}
              </ol>
            </Collapse>
          </section>
        );
      })}

      <div ref={sentinel} aria-hidden="true" />
      <FeedEnd
        loading={loadingMore}
        error={loadError}
        hasMore={!!state.nextCursor}
        manual={state.batches >= AUTO_BATCHES}
        empty={state.cards.length === 0}
        onMore={loadMore}
        words={words}
      />
    </div>
  );
}

/** Three dots that pulse in turn, in the current colour (app/components/Logo.tsx LoadingDots). */
function LoadingDots({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-[0.22em] ${className}`} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="inline-block size-[0.32em] rounded-full bg-current"
          style={{ animation: "dot-pulse 1.05s ease-in-out infinite", animationDelay: `${i * 0.16}s` }}
        />
      ))}
    </span>
  );
}

/** The foot of a paged list: loading, retry, “load more” after a few automatic pages, or the end. */
function FeedEnd({
  loading,
  error,
  hasMore,
  manual,
  empty,
  onMore,
  words,
}: {
  loading: boolean;
  error: boolean;
  hasMore: boolean;
  manual: boolean;
  empty: boolean;
  onMore: () => void;
  words: FeedWords;
}) {
  return (
    <div className="flex justify-center py-6">
      {loading ? (
        <span className="inline-flex items-center gap-2 text-[13.5px] text-ink-4">
          <LoadingDots className="text-[15px] text-accent" /> {words.loading}
        </span>
      ) : error ? (
        <button type="button" onClick={onMore} className="h-9 rounded-full border border-hot/30 px-4 text-[14px] text-hot hover:bg-hot-soft">
          {words.loadFailed}
        </button>
      ) : hasMore ? (
        manual && (
          <button
            type="button"
            onClick={onMore}
            className="h-9 rounded-full border border-line-strong bg-surface px-5 text-[14px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink"
          >
            {words.loadMore}
          </button>
        )
      ) : (
        !empty && <span className="text-[13px] text-ink-4">{words.end}</span>
      )}
    </div>
  );
}
