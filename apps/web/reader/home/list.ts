// The home page's list of picks (TASK-0907, TASK-1043): what is loaded, what the reader opened, folded or filtered, and
// where they were. It keeps its place across back navigation and loads further pages. The first page comes from the
// page's loader; later ones the browser reads from the public v3 timeline (/api/v3/timeline), with what the rows say of
// their events (/api/v3/stories) and, for the few cards that quote a post, the quote's text from the site's reading
// answer, as the loader does.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { beijingDate } from "@amp/contracts/time";
import { apiFetch } from "../../app/lib/http.ts";
import { readStories } from "../../app/lib/tracking-check.ts";
import type { Card } from "../feed/card.tsx";
import type { QuotedText } from "../item/body.ts";
import { isHydrated, type ListSnapshot, markHydrated, readSnapshot, restoreAnchor, saveSnapshot } from "../lib/restore.ts";
import { quoteShape, v3Shapes } from "../lib/shapes.ts";
import { type EventLines, eventLine, eventsOf, NO_EVENTS, unfinishedDay, withEvents } from "./model.ts";

/** How many pages load by themselves as the reader nears the end; after that a button does. */
const AUTO_BATCHES = 3;

/** The first page as the loader gives it: the v3 answer without its stamp. */
export type PicksPage = { cards: Card[]; next_cursor: string | null; day_counts: Record<string, number> };
/** The list conditions the timeline reads under (by their v3 names). */
export type PicksFilters = { category: string | null; tag: string | null; jurisdiction: string | null };

interface ListState {
  cards: Card[];
  nextCursor: string | null;
  dayCounts: Record<string, number>;
  batches: number;
  unreadOnly: boolean;
  /** The days folded away, those shown past their first rows, and the rows opened in place (by their report's key). */
  collapsed: string[];
  whole: string[];
  open: string[];
}
type Choices = Pick<ListState, "unreadOnly" | "collapsed" | "whole" | "open">;
const NO_CHOICES: Choices = { unreadOnly: false, collapsed: [], whole: [], open: [] };

function filterQuery(f: PicksFilters, extra: Record<string, string | null | undefined> = {}) {
  const sp = new URLSearchParams();
  if (f.category) sp.set("category", f.category);
  if (f.tag) sp.set("tag", f.tag);
  if (f.jurisdiction) sp.set("jurisdiction", f.jurisdiction);
  for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
  return sp.toString();
}

function fromPage(page: PicksPage, { unreadOnly, collapsed, whole, open }: Choices): ListState {
  return { cards: page.cards, nextCursor: page.next_cursor, dayCounts: page.day_counts, batches: 1, unreadOnly, collapsed, whole, open };
}
/** What the reader had chosen, from a snapshot another version of the page may have written. */
const chosen = (saved: Partial<ListState>): Choices => ({
  unreadOnly: saved.unreadOnly ?? false,
  collapsed: saved.collapsed ?? [],
  whole: saved.whole ?? [],
  open: saved.open ?? [],
});

/** The quotes of the cards that have one, read alongside; a failed read leaves that card without its quote's text. */
async function readQuotes(cards: Card[], signal: AbortSignal): Promise<Record<string, QuotedText>> {
  const found = await Promise.all(
    cards
      .filter((card) => card.item.social_post?.quoted)
      .map((card) =>
        apiFetch(`/api/site/items/${encodeURIComponent(card.item.id)}`, { signal, baseUrl: window.location.origin })
          .then(async (res) => (res.ok ? ((await quoteShape()).parse(await res.json()).x?.quoted ?? null) : null))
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

/** What the rows say of these reports' events. An event that could not be read is missing: its row says what its card does. */
async function readEvents(cards: Card[], known: EventLines, today: string, signal: AbortSignal): Promise<EventLines> {
  const ids = eventsOf(cards).filter((id) => !known.lines[known.moved[id] ?? id]);
  if (!ids.length) return NO_EVENTS;
  const { found: stories } = await readStories(ids, signal);
  const found: EventLines = { lines: {}, moved: {} };
  for (const [id, story] of stories) {
    found.lines[story.id] = eventLine(story, today);
    if (story.id !== id) found.moved[id] = story.id;
  }
  return found;
}

const toggled = (list: readonly string[], key: string) => (list.includes(key) ? list.filter((other) => other !== key) : [...list, key]);

export interface Picks {
  cards: Card[];
  dayCounts: Record<string, number>;
  /** Whether there are older picks to load. */
  more: boolean;
  quotes: Record<string, QuotedText>;
  events: EventLines;
  choices: Choices;
  setUnreadOnly: (on: boolean) => void;
  toggleDay: (day: string) => void;
  showWhole: (day: string) => void;
  toggleRow: (key: string) => void;
  loading: boolean;
  failed: boolean;
  /** Whether the next page waits for a press. */
  manual: boolean;
  loadMore: () => void;
  /** The cards that came with the last page: they fade in. */
  fresh: ReadonlySet<string>;
  /** Goes at the end of the list: nearing it loads the next page. */
  sentinel: React.RefObject<HTMLDivElement | null>;
}

export function usePicks({
  initial,
  quoted,
  events: firstEvents,
  filters,
  today,
}: {
  initial: PicksPage;
  quoted: Record<string, QuotedText>;
  /** Null when the server could not read them: the browser then asks once itself. */
  events: EventLines | null;
  filters: PicksFilters;
  today: string;
}): Picks {
  const location = useLocation();
  const navigation = useNavigation();
  const historyKey = location.key;
  const filterKey = filterQuery(filters);
  const lastHistoryKey = useRef(historyKey);
  const lastFilterKey = useRef(filterKey);

  // Back navigation (client side): restore synchronously from the snapshot. A full reload restores after hydration so
  // the first client render matches the server HTML.
  const [state, setState] = useState<ListState>(() => {
    const snap = isHydrated() ? readSnapshot<ListState>(historyKey) : null;
    return fromPage(initial, snap ? chosen(snap.data) : NO_CHOICES);
  });
  const [quotes, setQuotes] = useState(quoted);
  const [events, setEvents] = useState(firstEvents ?? NO_EVENTS);
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const restoredRef = useRef(false);
  const restorePending = useRef<ListSnapshot<ListState> | null>(null);
  const lastInitial = useRef(initial);
  const [appliedInitial, setAppliedInitial] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const stateRef = useRef(state);
  stateRef.current = state;
  const pageRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (lastInitial.current !== initial) {
      lastInitial.current = initial;
      setAppliedInitial(initial);
      setQuotes((old) => ({ ...old, ...quoted }));
      if (firstEvents) setEvents((old) => withEvents(old, firstEvents));
      pageRequest.current?.abort();
      pageRequest.current = null;
      setLoading(false);
      if (lastHistoryKey.current === historyKey && lastFilterKey.current === filterKey && !restorePending.current && stateRef.current.batches > 1) {
        saveSnapshot(historyKey, { ...stateRef.current, cards: [] });
        restorePending.current = readSnapshot<ListState>(historyKey);
      }
      setState((old) => fromPage(initial, old));
    }
  }, [initial, quoted, firstEvents, historyKey, filterKey]);

  // The events of a first page the server could not read them for.
  useEffect(() => {
    if (firstEvents) return;
    const controller = new AbortController();
    void readEvents(initial.cards, eventsRef.current, today, controller.signal).then((found) => {
      if (!controller.signal.aborted) setEvents((old) => withEvents(old, found));
    });
    return () => controller.abort();
  }, [firstEvents, initial, today]);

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
      setLoading(false);
      const snap = readSnapshot<ListState>(historyKey);
      restorePending.current = snap;
      setState(fromPage(initial, snap ? chosen(snap.data) : { ...NO_CHOICES, unreadOnly: stateRef.current.unreadOnly }));
    }
  }, [filterKey, initial, historyKey]);

  useLayoutEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const snap = readSnapshot<ListState>(historyKey);
    if (!isHydrated()) {
      markHydrated();
      // Reloads and returns fetch fresh pages to the saved depth; no cached article is resurrected.
      if (snap) setState(fromPage(initial, chosen(snap.data)));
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
    setLoading(true);
    setFailed(false);
    try {
      const read = (cursor?: string) =>
        apiFetch(`/api/v3/timeline?${filterQuery(filters, { cursor })}`, { signal: controller.signal, baseUrl: window.location.origin });
      const [first, { V3Timeline }] = await Promise.all([read(s.nextCursor), v3Shapes()]);
      let res = first;
      // The cursor no longer fits: start over from the head.
      const again = res.status === 400;
      if (again) res = await read();
      if (!res.ok) throw new Error(String(res.status));
      const page = V3Timeline.parse(await res.json());
      const seen = new Set(again ? [] : stateRef.current.cards.map((c) => c.key));
      const added = page.cards.filter((c) => !seen.has(c.key));
      // What stands beside the rows comes with them, so a row never changes under the reader's eyes.
      const [quotes, events] = await Promise.all([
        readQuotes(added, controller.signal),
        readEvents(added, eventsRef.current, today, controller.signal).catch(() => NO_EVENTS),
      ]);
      if (!current()) return;
      setQuotes((old) => ({ ...old, ...quotes }));
      setEvents((old) => withEvents(old, events));
      if (again) return setState((old) => fromPage(page, old));
      // The day that waited for the rest of its reports appears with them.
      const waited = unfinishedDay(s.cards, s.dayCounts, true);
      setFresh(new Set([...s.cards.filter((c) => waited !== null && beijingDate(c.anchor_at) === waited), ...added].map((c) => c.key)));
      setState((old) => {
        const had = new Set(old.cards.map((c) => c.key));
        return {
          ...old,
          cards: [...old.cards, ...added.filter((c) => !had.has(c.key))],
          nextCursor: page.next_cursor,
          dayCounts: { ...old.dayCounts, ...page.day_counts },
          batches: old.batches + 1,
        };
      });
    } catch {
      if (current()) setFailed(true);
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoading(false);
      }
    }
  }, [filters, today]);

  useLayoutEffect(() => {
    const snap = restorePending.current;
    if (!snap || appliedInitial !== initial || loading || pageRequest.current) return;
    const depth = Number.isSafeInteger(snap.data.batches) ? Math.min(50, Math.max(1, snap.data.batches)) : 1;
    if (state.batches < depth && state.nextCursor && !failed) {
      void loadMore();
      return;
    }
    restorePending.current = null;
    restoreAnchor(snap.anchor, snap.scrollY, snap.keyboardFocus);
  }, [state.batches, state.nextCursor, loading, failed, loadMore, appliedInitial, initial]);

  // Auto-load a few batches when the sentinel nears the viewport, then hand over to a button.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !state.nextCursor || state.batches >= AUTO_BATCHES) return;
    const io = new IntersectionObserver(
      (entries) => {
        // It may be told so once more after the last page that loads by itself, before this observer is gone.
        if (entries.some((e) => e.isIntersecting) && stateRef.current.batches < AUTO_BATCHES) void loadMore();
      },
      { rootMargin: "900px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [state.nextCursor, state.batches, loadMore]);

  const [actions] = useState(() => {
    const change = (next: (old: ListState) => Partial<ListState>) => setState((old) => ({ ...old, ...next(old) }));
    return {
      setUnreadOnly: (unreadOnly: boolean) => change(() => ({ unreadOnly })),
      toggleDay: (day: string) => change((old) => ({ collapsed: toggled(old.collapsed, day) })),
      showWhole: (day: string) => change((old) => ({ whole: [...old.whole, day] })),
      toggleRow: (key: string) => change((old) => ({ open: toggled(old.open, key) })),
    };
  });
  return {
    ...actions,
    cards: state.cards,
    dayCounts: state.dayCounts,
    more: state.nextCursor !== null,
    quotes,
    events,
    choices: state,
    loading,
    failed,
    manual: state.batches >= AUTO_BATCHES,
    loadMore: () => void loadMore(),
    fresh,
    sentinel,
  };
}
