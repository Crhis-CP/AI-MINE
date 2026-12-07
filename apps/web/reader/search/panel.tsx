// The phone search layer itself (TASK-0908), the old one's markup and words (app/features/search/SearchPanel.tsx):
// loaded the first time a reader opens search; native modality keeps focus and pointer events inside it. Recent
// searches stay in this browser; the topics and the hot list come from the site's search navigation, read on each open.
import { useCallback, useEffect, useRef, useState } from "react";
import { Form, Link, useLocation, useNavigation } from "react-router";
import type { z } from "zod";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { apiFetch } from "../../app/lib/http.ts";
import { addRecentSearch, clearRecentSearches, useRecentSearches } from "../../app/lib/local-state.ts";
import { feedWords } from "../feed/words.ts";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import type { OpenSearch } from "./overlay.tsx";

type Suggestions = z.infer<typeof publicSchemas.SearchSuggestions>;

let shared: Promise<Suggestions> | null = null;
/** Share only an ongoing request; successful results are not kept in an application cache. */
function readNavigation(): Promise<Suggestions> {
  shared ??= apiFetch("/api/site/search/suggestions", { signal: AbortSignal.timeout(10_000), baseUrl: window.location.origin })
    .then(async (result) => {
      if (!result.ok) throw new Error("Search navigation is unavailable");
      return publicSchemas.SearchSuggestions.parse(await result.json());
    })
    .finally(() => {
      shared = null;
    });
  return shared;
}

export function SearchPanel({ register }: { register: (open: OpenSearch | null) => void }) {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = feedWords(locale);
  const to = (path: string) => localizedPath(path, locale);
  const panel = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recent = useRecentSearches();
  const [more, setMore] = useState<Suggestions | null>(null);
  const [navigationFailed, setNavigationFailed] = useState(false);
  const navigationGeneration = useRef(0);
  const navigation = useNavigation();
  const openedAt = useRef(location.key);
  const open = useCallback<OpenSearch>((query = "", trigger) => {
    if (!panel.current || !input.current) return;
    opener.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    openedAt.current = (window.history.state as { key?: string } | null)?.key ?? "default";
    input.current.value = query;
    panel.current.showModal();
    // Focus during the tap, so phone browsers can open the software keyboard.
    input.current.focus({ preventScroll: true });
    setNotice(null);
    setMore(null);
    setNavigationFailed(false);
    setShown(true);
  }, []);
  const close = () => panel.current?.close();
  useEffect(() => {
    register(open);
    return () => register(null);
  }, [register, open]);
  useEffect(() => {
    if (navigation.state === "loading" || (shown && openedAt.current !== location.key)) panel.current?.close();
  }, [navigation.state, location.key, shown]);
  useEffect(() => {
    if (!shown) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const desktop = window.matchMedia("(min-width: 961px)");
    const resize = () => {
      if (desktop.matches) panel.current?.close();
    };
    resize();
    desktop.addEventListener("change", resize);
    return () => {
      document.body.style.overflow = before;
      desktop.removeEventListener("change", resize);
    };
  }, [shown]);
  const refreshNavigation = useCallback(() => {
    const generation = ++navigationGeneration.current;
    setNavigationFailed(false);
    readNavigation().then(
      (value) => {
        if (generation === navigationGeneration.current && panel.current?.open) setMore(value);
      },
      () => {
        if (generation === navigationGeneration.current && panel.current?.open) setNavigationFailed(true);
      },
    );
  }, []);
  useEffect(() => {
    if (shown) refreshNavigation();
    return () => {
      navigationGeneration.current++;
    };
  }, [shown, refreshNavigation]);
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
      onClose={() => {
        if (panel.current?.open) return;
        setShown(false);
        if (navigation.state === "idle" && opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-bg p-0 text-ink backdrop:bg-bg open:flex open:flex-col lg:hidden"
    >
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
          if (input.current) input.current.value = query;
          addRecentSearch(query);
        }}
      >
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">{words.searchAll}</span>
          <Icon name="search" size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            ref={input}
            name="q"
            type="search"
            maxLength={200}
            autoComplete="off"
            enterKeyHint="search"
            placeholder={words.searchAll}
            className="h-11 w-full rounded-full border border-line-strong bg-surface pl-10 pr-3 text-[16px] text-ink outline-none focus:border-accent"
          />
        </label>
        <button type="button" onClick={close} className="h-11 shrink-0 px-2 text-[16px] text-accent">
          {words.searchCancel}
        </button>
      </Form>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(24px,env(safe-area-inset-bottom))]">
        {notice && (
          <p role="status" className="text-[13px] text-hot">
            {notice}
          </p>
        )}
        {recent.length > 0 && (
          <section aria-label={words.recentSearches}>
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-ink-3">{words.recentSearches}</h2>
              <button
                type="button"
                className="min-h-11 px-2 text-[13px] text-ink-3"
                onClick={() => setNotice(clearRecentSearches() ? null : words.clearRecentFailed)}
              >
                {words.clearRecent}
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {recent.map((query) => (
                <Link
                  key={query}
                  to={to(`/all?q=${encodeURIComponent(query)}`)}
                  onClick={() => addRecentSearch(query)}
                  className="inline-flex min-h-11 max-w-full items-center rounded-full bg-surface px-4 text-[14px] text-ink-2 ring-1 ring-inset ring-line"
                >
                  <span className="truncate">{query}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        {navigationFailed && (
          <p role="status" className="mt-5 text-[13px] text-ink-3">
            {words.searchNavFailed}
            <button type="button" className="ml-2 min-h-11 text-accent" onClick={refreshNavigation}>
              {words.searchNavRetry}
            </button>
          </p>
        )}
        {companies.length > 0 && (
          <section className="mt-5" aria-label={words.byTopic}>
            <h2 className="text-[14px] font-semibold text-ink-3">{words.byTopic}</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {companies.map((topic) => (
                <Link
                  key={topic.slug}
                  to={to(`/topics/${encodeURIComponent(topic.slug)}`)}
                  className="inline-flex min-h-11 max-w-full items-center rounded-full bg-bg-sunk px-4 text-[14px] text-ink-2"
                >
                  <span className="truncate">{topic.name}</span>
                </Link>
              ))}
            </div>
          </section>
        )}
        {!!more?.hot.length && (
          <section className="mt-5" aria-label={words.discussed}>
            <h2 className="text-[14px] font-semibold text-ink-3">{words.discussed}</h2>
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
        <nav aria-label={words.findBy} className="mt-6 flex gap-4 text-[14px] text-accent">
          <Link to={to("/topics")} className="py-3">
            {words.byMiningTopic}
          </Link>
          <Link to={to("/hot")} className="py-3">
            {words.seeHot}
          </Link>
        </nav>
      </div>
    </dialog>
  );
}
