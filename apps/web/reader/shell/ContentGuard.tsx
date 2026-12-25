// Withdrawals and new arrivals on an open page (reader pages, rule 10; TASK-0679 R1), rewritten for the new reader
// (TASK-0793). The rules are the old shell's (app/features/feed/ContentVersionGuard.tsx):
// - The document carries the content and withdrawal versions read before its data. If they have not moved by the
//   first check, the page is not read again; if they have (or were not read), it is re-read once in place.
// - Every minute, and when the tab is shown again, the versions are read. A moved withdrawal version first asks which
//   of the items on screen (`[data-item-id]`, and `data-member-ids` of grouped cards) and the article this page shows
//   are still public: only if one went, or the article's full text was cut to a summary, is the page re-read. What
//   went is counted in a few words at the foot of the screen, where the site says such things (parts/toast.tsx), so
//   nothing on the page moves for it; an article taken down shows "正在更新当前页面…" while it is re-read. A check that
//   fails is tried again by itself; the reader hears of it only when it goes on failing.
// - A moved arrival version is accepted silently on a page just opened by a link, and on a page that lists no news. On
//   a list it waits behind "↑ 有新资讯", and a withdrawal re-read keeps showing only the cards that were on screen
//   (`useHeldItems`, which list pages apply), so nothing new slips in unasked.
// - A paged list (全部动态, a topic's, a country's) keeps the reader's place: leaving it by a link, back or forward, or
//   closing the tab saves the card at the top of the screen, and coming back puts that card where it was once the
//   visit's check is done (TASK-0906), unless the reader has scrolled or pressed something by then.
// - On a live list (精选, the first page of 全部动态, 热点; TASK-0587) new arrivals simply appear: at once near the top of
//   the page, the rest making room for them; further down behind the button, which scrolls up to them (TASK-0907).
// Policy pages and module pages are left alone, as before.
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigation, useNavigationType, useRevalidator } from "react-router";
import { apiFetch } from "../../shared/http.ts";
import { basePath, fill, localeOf, wordsFor } from "../i18n/locale.ts";
import { forget } from "../lib/last-read.ts";
import { arrivalKeys, LIVE_TOP, liveList, markArrivals } from "../lib/live.ts";
import { type ListSnapshot, readSnapshot, restoreAnchor, saveSnapshot } from "../lib/restore.ts";
import { track } from "../lib/motion.ts";
import { toTop } from "../lib/scroll.ts";
import { Swap, usePresence } from "../parts/motion.tsx";
import { useStanding } from "../parts/toast.tsx";
import { useShellData } from "./data.ts";

type Availability = "public" | "summary-only" | "unavailable";
type Versions = { withdrawals: string; arrivals: string };
/** The answer's two versions (ContentVersion in the contract). Read by hand: this is the one check every page makes at once. */
function versionsIn(answer: { version?: unknown; withdrawalVersion?: unknown } | null): Versions {
  if (typeof answer?.version !== "string" || typeof answer.withdrawalVersion !== "string") throw new Error("version unreadable");
  return { withdrawals: answer.withdrawalVersion, arrivals: answer.version };
}

const READER_ID = /^[a-zA-Z0-9_-]{1,80}$/;
/** The news sections this applies to; policy and module pages keep their own rules. */
const NEWS_SECTION =
  /^\/(?:$|all(?:\/|$)|country(?:\/|$)|hot(?:\/|$)|items\/|story\/|topics(?:\/|$)|starred(?:\/|$)|daily(?:\/|$)|weekly(?:\/|$)|monthly(?:\/|$))/;

/** Pages that list the news as it comes, where new arrivals are something to go and see. */
const LISTS_NEWS = /^\/(?:$|all(?:\/|$)|country(?:\/|$)|hot(?:\/|$)|topics\/)/;
/** Those of them whose place is kept by the card it was at. */
const PAGED_LISTS = /^\/(?:all$|country\/|topics\/)/;
/** How many checks may fail in a row before the reader is told: a minute apart, they mostly mend themselves. */
const FAILS_SAID = 3;

const HeldItems = createContext<ReadonlySet<string> | null>(null);
/** The only items a list may show while new arrivals wait for "加载最新" after a withdrawal re-read; null: no limit. */
export function useHeldItems(): ReadonlySet<string> | null {
  return useContext(HeldItems);
}
const Asked = createContext(0);
/** How many times the reader has pressed "↑ 有新资讯": what comes then was asked for, and may take the place of what was there. */
export function useAskedForNew(): number {
  return useContext(Asked);
}

/** The items on screen: each card's ID and the IDs of the reports grouped under it. */
function itemsOnScreen(): Set<string> {
  const ids = new Set<string>();
  for (const node of document.querySelectorAll<HTMLElement>("[data-item-id]")) {
    if (node.dataset.itemId) ids.add(node.dataset.itemId);
    try {
      const members: unknown = JSON.parse(node.dataset.memberIds ?? "[]");
      if (Array.isArray(members)) for (const member of members) if (typeof member === "string") ids.add(member);
    } catch {
      // A malformed member list adds nothing; the card's own ID is still asked about.
    }
  }
  return ids;
}

/** What readers may see of each ID now, 100 per request; an ID the server does not answer for is unavailable. */
async function availability(ids: string[], signal: AbortSignal): Promise<Map<string, Availability>> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const answers = await Promise.all(
    chunks.map(async (chunk) => {
      const result = await apiFetch(`/api/site/items/availability?ids=${chunk.join(",")}`, { cache: "no-store", signal, baseUrl: window.location.origin });
      if (!result.ok) throw new Error("availability unavailable");
      const value = (await result.json()) as Record<string, unknown>;
      return chunk.map((id) => [id, value[id] === "public" || value[id] === "summary-only" ? value[id] : "unavailable"] as const);
    }),
  );
  return new Map<string, Availability>(answers.flat());
}

/** The small button under the top of the screen that leads up to what has arrived; it clears the day's name that stays there. */
function Above({ show, busy, onPress, words }: { show: boolean; busy: boolean; onPress: () => void; words: ReturnType<typeof wordsFor> }) {
  const { ref, mounted, on } = usePresence<HTMLDivElement>(show);
  if (!mounted) return null;
  return (
    <div
      ref={ref}
      data-on={on}
      className="notice from-above pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+100px)] z-40 flex justify-center lg:top-14"
    >
      <button
        type="button"
        onClick={onPress}
        className="press pointer-events-auto min-h-11 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-contrast shadow-[var(--shadow-pop)]"
      >
        <Swap id={busy ? 1 : 0}>{busy ? words.updatingList : words.newAbove}</Swap>
      </button>
    </div>
  );
}

/** Whether the reader has let the page be for a while: nothing on it changes under a hand that is about to press. */
const AT_REST = 5000;

export function ContentGuard({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const revalidator = useRevalidator();
  const reval = useRef(revalidator);
  reval.current = revalidator;
  const words = wordsFor(localeOf(location.pathname));
  const section = basePath(location.pathname);
  const guarded = NEWS_SECTION.test(section);
  const routeKey = location.pathname + location.search;
  const savedPage = /^\/starred(?:\/|$)/.test(section);
  const served = useShellData().contentVersion;
  const seed = useRef<Versions | null>(served ? { withdrawals: served.withdrawalVersion, arrivals: served.version } : null);
  const seen = useRef<Versions | null>(null);
  const pendingArrivals = useRef<string | null>(null);
  const removed = useRef(0);
  const visit = useMemo(() => ({ key: location.key }), [location.key]);
  const checkedFor = useRef<typeof visit | null>(null);
  const article = useRef<{ visit: typeof visit; state: Availability } | null>(null);
  const retry = useRef<() => void>(() => {});
  const [status, setStatus] = useState<"idle" | "checking" | "notice" | "failed" | "withdrawn">("idle");
  const [removedCount, setRemovedCount] = useState(0);
  const fails = useRef(0);
  const [held, setHeld] = useState<{ routeKey: string; ids: Set<string> } | null>(null);
  const [generation, setGeneration] = useState(0);
  const [checkedVisit, setCheckedVisit] = useState<typeof visit | null>(null);
  const navigation = useNavigation();
  const navigate = useNavigate();
  const pagedList = PAGED_LISTS.test(section);
  const live = liveList(section, location.search);
  const listsNews = LISTS_NEWS.test(section);
  const page = useRef<HTMLElement>(null);
  // Arrivals held behind "↑ 有新资讯" while the reader is further down a live list, or on another list.
  const [arrivalsAbove, setArrivalsAbove] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [asked, setAsked] = useState(0);
  const interaction = useRef(0);
  const touched = useRef(0);
  const position = useRef<{ key: string; snapshot: ListSnapshot<null>; interaction: number } | null>(null);

  // Any press, wheel or key after arriving means the reader has moved on: the saved place is not forced on them.
  useEffect(() => {
    const interrupt = () => {
      interaction.current++;
      touched.current = Date.now();
    };
    const events = ["pointerdown", "wheel", "touchstart", "keydown"] as const;
    for (const event of events) window.addEventListener(event, interrupt, { capture: true, passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, interrupt, true);
    };
  }, []);
  useLayoutEffect(() => {
    const snapshot = pagedList ? readSnapshot<null>(location.key) : null;
    position.current = snapshot ? { key: location.key, snapshot, interaction: interaction.current } : null;
  }, [location.key, pagedList]);
  useEffect(() => {
    if (pagedList && navigation.state === "loading" && navigation.location?.key !== location.key && status !== "withdrawn")
      saveSnapshot(location.key, null, "[data-item-id]");
  }, [pagedList, navigation.state, navigation.location, location.key, status]);
  useEffect(() => {
    if (!pagedList) return;
    const save = (flush = false) => {
      if (status !== "withdrawn") saveSnapshot(location.key, null, "[data-item-id]", flush);
    };
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin === window.location.origin && to.pathname + to.search !== routeKey) save();
    };
    const pop = () => save();
    const hide = () => save(true);
    document.addEventListener("click", click, true);
    window.addEventListener("popstate", pop);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("click", click, true);
      window.removeEventListener("popstate", pop);
      window.removeEventListener("pagehide", hide);
    };
  }, [pagedList, location.key, routeKey, status]);
  useLayoutEffect(() => {
    const pending = position.current;
    if (!pending || pending.key !== location.key || checkedVisit !== visit || revalidator.state !== "idle" || status === "checking" || status === "withdrawn")
      return;
    position.current = null;
    if (pending.interaction !== interaction.current) return;
    return restoreAnchor(pending.snapshot.anchor, pending.snapshot.scrollY, pending.snapshot.keyboardFocus);
  }, [location.key, visit, checkedVisit, revalidator.state, status]);

  useEffect(() => {
    // A new page starts without the last page's notices; what still applies is found again by its first check.
    setHeld(null);
    pendingArrivals.current = null;
    removed.current = 0;
    fails.current = 0;
    setRemovedCount(0);
    setArrivalsAbove(false);
    setStatus("idle");
    if (!guarded) return;
    const controller = new AbortController();
    const ownId = section.match(/^\/items\/([^/]+)/)?.[1] ?? null;
    const own = ownId && READER_ID.test(ownId) ? ownId : null;
    let pending = false;
    const check = async () => {
      if (pending || document.visibilityState !== "visible") return;
      pending = true;
      const freshPage = checkedFor.current !== visit && navigationType !== "POP";
      setStatus((old) => (old === "idle" ? "checking" : old));
      try {
        const result = await apiFetch("/api/site/content-version", {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          baseUrl: window.location.origin,
        });
        if (!result.ok) throw new Error("version unavailable");
        const now = versionsIn(await result.json());
        if (controller.signal.aborted) return;
        const previous = seen.current;
        if (!previous) {
          const first = seed.current;
          if (first?.withdrawals !== now.withdrawals) forget(false);
          if (!first || first.withdrawals !== now.withdrawals || first.arrivals !== now.arrivals) {
            setStatus("checking");
            await reval.current.revalidate();
            if (controller.signal.aborted) return;
          }
          seen.current = now;
          fails.current = 0;
          setStatus("idle");
          return;
        }
        let reread = false;
        let next = previous;
        if (now.withdrawals !== previous.withdrawals) {
          const screen = itemsOnScreen();
          const ids = [...new Set([...screen, ...(own ? [own] : [])])].filter((id) => READER_ID.test(id));
          const answer = ids.length ? await availability(ids, controller.signal) : null;
          if (controller.signal.aborted) return;
          // Cards stay only while public (saved items also as a summary). A page with nothing to ask about (no item IDs on
          // screen and no article) cannot tell what went, so it is re-read, as before.
          const gone = answer
            ? [...screen].filter((id) => answer.has(id) && answer.get(id) !== "public" && !(savedPage && answer.get(id) === "summary-only"))
            : null;
          const ownState = own ? answer?.get(own) : undefined;
          const confirmed = article.current?.visit === visit ? article.current.state : null;
          const ownChanged = ownState !== undefined && (ownState === "unavailable" || (confirmed === null ? ownState !== "public" : ownState !== confirmed));
          if (own && ownState) article.current = { visit, state: ownState };
          const reads = gone === null || gone.length > 0 || ownChanged;
          forget(reads);
          if (reads) {
            if (screen.size) setHeld({ routeKey, ids: screen });
            setStatus(gone?.length || ownState === "unavailable" ? "withdrawn" : "checking");
            await reval.current.revalidate();
            if (controller.signal.aborted) return;
            reread = true;
            setGeneration((n) => n + 1);
            removed.current += gone?.length ?? 0;
            setRemovedCount(removed.current);
          }
          next = { ...next, withdrawals: now.withdrawals };
        }
        if (now.arrivals !== next.arrivals) {
          if ((freshPage && !reread) || !listsNews) next = { ...next, arrivals: now.arrivals };
          else pendingArrivals.current = now.arrivals;
        }
        seen.current = next;
        if (reread && pendingArrivals.current === null) setHeld(null);
        if (pendingArrivals.current !== null) {
          // A live list shows them: at once near the top, behind "↑ 有新资讯" further down.
          if (live && window.scrollY < LIVE_TOP && Date.now() - touched.current > AT_REST) await revealRef.current();
          else setArrivalsAbove(true);
          if (controller.signal.aborted) return;
        }
        // Not before all of it is answered: what stands on the page may be the very thing that could not be asked about.
        fails.current = 0;
        setStatus(removed.current > 0 ? "notice" : "idle");
      } catch {
        // Without a network the line that says so is there already (shell/Offline.tsx).
        if (!controller.signal.aborted) setStatus(!navigator.onLine || ++fails.current < FAILS_SAID ? "idle" : "failed");
      } finally {
        if (!controller.signal.aborted) {
          checkedFor.current = visit;
          setCheckedVisit(visit);
        }
        pending = false;
      }
    };
    retry.current = () => void check();
    void check();
    const timer = setInterval(check, 60_000);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [guarded, section, routeKey, savedPage, live, listsNews, visit, navigationType]);

  // Shows the arrivals the server has in place: what is on the screen makes room for them, and they fade in.
  const reveal = async () => {
    if (revealing) return;
    setRevealing(true);
    const before = arrivalKeys();
    let makeRoom = track(page.current);
    // The page may still be on its way to the top while they are read: what counts is where it stands as they come.
    const again = () => {
      makeRoom = track(page.current);
    };
    const over = () => {
      came.disconnect();
      window.removeEventListener("scroll", again);
    };
    // The moment they stand on the page, before it is painted.
    const came = new MutationObserver(() => {
      if (![...arrivalKeys()].some((key) => !before.has(key))) return;
      over();
      makeRoom();
      markArrivals(before);
    });
    if (page.current) came.observe(page.current, { childList: true, subtree: true });
    window.addEventListener("scroll", again, { passive: true });
    try {
      setHeld(null);
      await reval.current.revalidate();
      if (pendingArrivals.current && seen.current) seen.current = { ...seen.current, arrivals: pendingArrivals.current };
      pendingArrivals.current = null;
      setArrivalsAbove(false);
    } finally {
      setRevealing(false);
      setTimeout(over, 1000);
    }
  };
  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  // Scrolling back near the top shows what arrived meanwhile.
  useEffect(() => {
    if (!arrivalsAbove || !live) return;
    const near = () => {
      if (window.scrollY < LIVE_TOP) void revealRef.current();
    };
    window.addEventListener("scroll", near, { passive: true });
    return () => window.removeEventListener("scroll", near);
  }, [arrivalsAbove, live]);
  const goUp = () => {
    // On a later page of a list what is new stands on its first.
    const first = new URLSearchParams(location.search),
      pathname = location.pathname.replace(/\/page\/\d+$/, "");
    if (pathname !== location.pathname || first.has("page") || first.has("cursor")) {
      first.delete("page");
      first.delete("cursor");
      return void navigate({ pathname, search: first.toString() });
    }
    setAsked(asked + 1);
    const near = window.scrollY < LIVE_TOP;
    toTop();
    if (!live || near) void revealRef.current();
  };
  // What went is said, and then leaves by itself.
  useEffect(() => {
    if (status !== "notice") return;
    const timer = setTimeout(() => {
      removed.current = 0;
      setStatus((now) => (now === "notice" ? "idle" : now));
    }, 6000);
    return () => clearTimeout(timer);
  }, [status]);
  const said = !guarded
    ? null
    : status === "withdrawn"
      ? words.updating
      : status === "failed"
        ? words.checkFailed
        : status === "notice" && removedCount > 0
          ? fill(words.removed, { count: removedCount })
          : null;
  useStanding(said === null ? null : { text: said, action: status === "failed" ? { label: words.retry, act: () => retry.current() } : undefined });

  return (
    <>
      <Above show={guarded && arrivalsAbove} busy={revealing} onPress={goUp} words={words} />
      <HeldItems.Provider value={held?.routeKey === routeKey ? held.ids : null}>
        <Asked.Provider value={asked}>
          <section
            ref={page}
            key={generation}
            className="relative"
            aria-label={words.reading}
            aria-busy={guarded && (status === "checking" || status === "withdrawn")}
          >
            {children}
          </section>
        </Asked.Provider>
      </HeldItems.Provider>
    </>
  );
}
