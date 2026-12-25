// The phone search layer itself (TASK-0908), loaded the first time a reader opens search; native modality keeps focus
// and pointer events inside it. Recent searches stay in this browser; the topics and the hot list come from the site's
// search navigation, read on each open. It stays, and shows that it is working, until what was found is there.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Form, useLocation, useNavigation } from "react-router";
import type { z } from "zod";
import type { schemas as publicSchemas } from "@amp/contracts/http/public";
import { apiFetch } from "../../shared/http.ts";
import { siteShapes } from "../lib/shapes.ts";
import { addRecentSearch, clearRecentSearches, useRecentSearches } from "../lib/local-state.ts";
import { keptBySearch } from "../feed/address.ts";
import { feedWords } from "../feed/words.ts";
import { localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { remembers } from "../lib/last-read.ts";
import { EASE, still, TIME } from "../lib/motion.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { useModal } from "../parts/sheet.tsx";
import { useToast } from "../parts/toast.tsx";
import { LoadingLine } from "../shell/Chrome.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import type { OpenSearch } from "./overlay.tsx";

const HEADING = "text-[15px] font-semibold leading-[22px] text-ink-3";

type Suggestions = z.infer<typeof publicSchemas.SearchSuggestions>;

let shared: Promise<Suggestions> | null = null;
/** Share only an ongoing request; successful results are not kept in an application cache. */
function readNavigation(): Promise<Suggestions> {
  shared ??= apiFetch("/api/site/search/suggestions", { signal: AbortSignal.timeout(10_000), baseUrl: window.location.origin })
    .then(async (result) => {
      if (!result.ok) throw new Error("Search navigation is unavailable");
      return (await siteShapes()).SearchSuggestions.parse(await result.json());
    })
    .finally(() => {
      shared = null;
    });
  return shared;
}

export function SearchPanel({ register }: { register: (open: OpenSearch | null) => void }) {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = feedWords(locale),
    general = wordsFor(locale);
  const to = (path: string) => localizedPath(path, locale);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** The page it was opened over; it stays until another one has come. */
  const [over, setOver] = useState<string | null>(null);
  const shown = over === location.key;
  const { state, location: next } = useNavigation();
  /** A page already on its way when it was opened: that one comes in under it. */
  const awaited = useRef<string | undefined>(undefined);
  if (over !== null && !shown) setOver(awaited.current === location.key ? location.key : null);
  const searched = useRecentSearches();
  /** What stood there when a search was sent: the new one joins the list out of sight, and nothing moves for it. */
  const before = useRef<typeof searched | null>(null);
  const recent = before.current ?? searched;
  const remember = (query: string) => {
    before.current = recent;
    addRecentSearch(query);
  };
  // What was read the last time stands until it has been read again.
  const [more, setMore] = useState<Suggestions | null>(null);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [said, say] = useToast();
  const loading = state === "loading" && next.key !== awaited.current;
  const content = useRef<HTMLDivElement>(null);
  const panel = useModal(
    shown,
    (coming) => {
      const el = panel.current!;
      const { opacity } = getComputedStyle(el);
      for (const running of el.getAnimations()) running.cancel();
      if (coming) content.current?.animate([{ transform: "translateY(12px)" }, { transform: "none" }], { duration: still() ? 0 : TIME.move, easing: EASE });
      return el.animate([{ opacity: coming ? 0 : opacity }, { opacity: coming ? 1 : 0 }], {
        duration: still() ? 0 : coming ? TIME.quick : TIME.leave,
        easing: "ease",
        fill: coming ? "backwards" : "forwards",
      });
    },
    () => setOver(null),
  );
  const pending = useRef(next);
  pending.current = next;
  const open = useCallback<OpenSearch>((query = "", trigger) => {
    awaited.current = pending.current?.key;
    opener.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (input.current) input.current.value = query;
    before.current = null;
    // During the tap, so phone browsers can open the software keyboard.
    flushSync(() => setOver((window.history.state as { key?: string } | null)?.key ?? "default"));
  }, []);
  const close = () => setOver(null);
  // Before the page is painted, so that the field this one stands in for can hand the keyboard on (overlay.tsx).
  useLayoutEffect(() => {
    register(open);
    return () => register(null);
  }, [register, open]);
  useLayoutEffect(() => {
    if (!shown) return;
    input.current?.focus({ preventScroll: true });
    return () => {
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    // A wide screen has its search in the header.
    const desktop = window.matchMedia("(min-width: 961px)");
    const resize = () => {
      if (desktop.matches) setOver(null);
    };
    resize();
    desktop.addEventListener("change", resize);
    return () => desktop.removeEventListener("change", resize);
  }, [shown]);
  const read = useCallback(() => {
    setReading(true);
    readNavigation()
      .then(
        (value) => {
          setMore(value);
          setFailed(false);
        },
        () => setFailed(true),
      )
      .finally(() => setReading(false));
  }, []);
  useEffect(() => {
    if (shown) read();
  }, [shown, read]);
  useRetrying(shown && failed, read);
  // Other words for a search keep what it was narrowed to; the page says it, and how to be rid of it.
  const now = new URLSearchParams(location.pathname === to("/all") ? location.search : "");
  const kept = now.get("q") ? keptBySearch(now) : [];
  /** With no network nothing is found, and the page's own line that says so lies under this layer. */
  const offline = (event: { preventDefault: () => void }, link?: HTMLAnchorElement): boolean => {
    if (navigator.onLine || (link && remembers(link))) return false;
    event.preventDefault();
    say(general.offlinePressed, { alert: true });
    return true;
  };
  const clear = () => {
    const cleared = [...recent].reverse();
    if (clearRecentSearches()) say(words.clearedRecent, { action: { label: general.undo, act: () => cleared.forEach(addRecentSearch) } });
    else say(words.clearRecentFailed, { alert: true });
  };
  const companies = (more?.topics ?? []).filter((topic) => topic.group === "company").slice(0, 6);
  return (
    <dialog
      ref={panel}
      aria-label={words.search}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")).filter(
          (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
        );
        const first = controls[0],
          last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first && last) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last && first) {
          event.preventDefault();
          first.focus();
        }
      }}
      onClickCapture={(event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (link) offline(event, link);
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      // A browser may close it whatever the page says, on a second Escape.
      onClose={() => shown && !panel.current?.open && close()}
      className="fixed inset-0 z-[70] m-0 h-dvh max-h-none w-full max-w-none border-0 bg-bg p-0 text-ink backdrop:bg-transparent open:flex open:flex-col lg:hidden"
    >
      <LoadingLine active={shown && loading} />
      <Form
        method="get"
        action={to("/all")}
        role="search"
        className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-[max(16px,env(safe-area-inset-top))]"
        onSubmit={(event) => {
          const query = input.current?.value.trim() ?? "";
          if (!query) {
            event.preventDefault();
            input.current?.focus();
            return;
          }
          if (offline(event)) return;
          if (input.current) {
            input.current.value = query;
            // The keyboard makes way for what is found.
            input.current.blur();
          }
          remember(query);
        }}
      >
        {kept.map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">{general.searchHint}</span>
          <Icon name="search" size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            ref={input}
            name="q"
            type="search"
            maxLength={200}
            autoComplete="off"
            enterKeyHint="search"
            placeholder={general.searchHint}
            className="h-11 w-full rounded-full border border-line-strong bg-surface pl-10 pr-3 text-[16px] text-ink outline-none focus:border-accent"
          />
        </label>
        <button type="button" onClick={close} className="h-11 shrink-0 px-2 text-[15px] font-semibold text-accent">
          {words.searchCancel}
        </button>
      </Form>
      <div ref={content} data-waiting={shown && loading} className="waiting min-h-0 flex-1 overflow-y-auto px-4 pb-[max(24px,env(safe-area-inset-bottom))]">
        {recent.length > 0 && (
          <section aria-label={words.recentSearches} className="mb-5">
            <div className="flex items-center justify-between">
              <h2 className={HEADING}>{words.recentSearches}</h2>
              <button type="button" className={TEXT_BUTTON} onClick={clear}>
                {words.clearRecent}
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {recent.map((query) => (
                <Link
                  key={query}
                  to={to(`/all?q=${encodeURIComponent(query)}`)}
                  onClick={() => remember(query)}
                  className="press inline-flex min-h-11 max-w-full items-center rounded-full bg-surface px-4 text-[15px] text-ink-2 ring-1 ring-inset ring-line"
                >
                  <span className="truncate">{query}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        <nav aria-label={words.findBy} className="flex flex-wrap gap-x-6">
          <Link to={to("/topics")} className={TEXT_BUTTON}>
            {words.byMiningTopic}
          </Link>
          <Link to={to("/hot")} className={TEXT_BUTTON}>
            {words.seeHot}
          </Link>
        </nav>
        {failed && !more && (
          <p role="status" className="rise-in mt-5 flex flex-wrap items-center gap-x-3 text-[15px] leading-[22px] text-ink-3">
            {words.suggestionsFailed}
            <button type="button" className={`${TEXT_BUTTON} waiting`} data-waiting={reading} disabled={reading} onClick={read}>
              {general.retry}
            </button>
          </p>
        )}
        {companies.length > 0 && (
          <section className="rise-in mt-6" aria-label={words.byTopic}>
            <h2 className={HEADING}>{words.byTopic}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {companies.map((topic) => (
                <Link
                  key={topic.slug}
                  to={to(`/topics/${encodeURIComponent(topic.slug)}`)}
                  className="press inline-flex min-h-11 max-w-full items-center rounded-full bg-bg-sunk px-4 text-[15px] text-ink-2"
                >
                  <span className="truncate">{topic.name}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        {!!more?.hot.length && (
          <section className="rise-in mt-6" aria-label={words.discussed}>
            <h2 className={HEADING}>{words.discussed}</h2>
            <ol className="mt-2 divide-y divide-line-soft">
              {more.hot.map((entry) => (
                <li key={entry.to}>
                  <Link to={to(entry.to)} className="grid min-h-12 grid-cols-[24px_minmax(0,1fr)] items-center gap-3 py-2 text-[15px]">
                    <span className="num text-accent">{entry.rank}</span>
                    <span className="truncate">{entry.title}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>
      {said}
    </dialog>
  );
}
