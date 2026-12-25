// What the reader keeps (TASK-0944, TASK-1043), after docs/DESIGN.md: the events, laws and sets
// of rules they track on a board that says what has moved since they were last here (tracking/board.tsx), the articles
// they saved (saved/articles.tsx), and the backup that carries both to another device (saved/backup.tsx). All of it lives
// in this browser. The address is the saved page's, and so are the old addresses of one kind: `?k=story` and `?k=policy`
// open the board, `?k=item` the articles. READER_IMPL=old:starred brings back the old page (app/routes/starred.tsx).
import { useEffect, useRef, useState } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation } from "react-router";
import { useEntrance } from "../../app/lib/hydration.ts";
import { useStarred } from "../../app/lib/local-state.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { localeOf } from "../i18n/locale.ts";
import { Settle } from "../parts/motion.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Articles, ArticlesWaiting } from "../saved/articles.tsx";
import { Backup } from "../saved/backup.tsx";
import { useTurned } from "../saved/fresh.ts";
import { savedArticles } from "../saved/list.ts";
import { savedWords } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import { Board, BoardHeadline, BoardWaiting, Count, FIND_FROM, useBoard } from "../tracking/board.tsx";
import { trackingWords } from "../tracking/words.ts";
import type { Route } from "./+types/starred";

/** The list is the reader's own and is read in the browser: the document is never kept by a cache. */
export function loader() {
  return data({ base: siteAddress() }, { headers: { "Cache-Control": "no-store" } });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** Choosing a tab changes only the address's query: nothing is read from the server again. */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search) return false;
  return defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = trackingWords(locale);
  return pageMeta({ base: loaderData?.base ?? siteAddress(), locale, title: words.title, description: words.description, path: "/starred", noindex: true });
}

export default function Starred() {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = trackingWords(locale);
  const saved = useStarred();
  // The saved list lives in the browser: until the page is alive there, nothing is known about it. Met on the way through
  // the site it is alive at once: coming back to it finds it as long as it was, and so the place on it.
  const [alive, setAlive] = useState(useEntrance());
  useEffect(() => setAlive(true), []);
  const asked = new URLSearchParams(location.search).get("k");
  const articles = savedArticles(saved).length;
  // Without a word in the address the page opens on the board, or on the articles for a reader who saved only those; and
  // there it stays, whatever they take away.
  const onlyArticles = articles > 0 && articles === saved.length;
  const [opened, setOpened] = useEntryState<boolean | null>("articles", null);
  useEffect(() => {
    if (opened === null && saved.length) setOpened(onlyArticles);
  });
  const onBoard = asked === "story" || asked === "policy";
  const onArticles = asked === "saved" || asked === "item" || (!onBoard && (opened ?? onlyArticles));
  const board = useBoard(alive && !onArticles);
  const [query, setQuery] = useEntryState("find", "");
  // Once there it stays as well: what is typed in it goes on leaving cards out.
  const finds = useRef(false);
  if (query || board.count >= FIND_FROM) finds.current = true;
  const waiting = !alive || (!onArticles && board.first);
  const shown = onArticles ? "articles" : "stories";
  const turned = useTurned(shown);
  const head = waiting ? "waiting" : shown;
  const told = useTurned(head);
  return (
    <article
      data-saved=""
      className="relative grid grid-cols-[minmax(0,1fr)] gap-y-5 pb-12 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center lg:gap-x-2.5"
    >
      <Settle id={`${head} ${Object.values(board.says)}`} className="lg:col-span-3">
        <h1 data-page-title="" className="pt-3 text-[34px] font-bold leading-[43px] text-ink lg:pb-1 lg:pt-1">
          <span key={head} className={`block ${told ? "fade-in" : ""}`}>
            {waiting ? (
              <>
                <span className="sr-only">{words.title}</span>
                <i aria-hidden="true" className="my-1 block h-[35px] w-[88%] rounded-[10px] bg-bg-sunk lg:w-[560px]" />
              </>
            ) : onArticles ? (
              savedWords(locale).headline
            ) : (
              <BoardHeadline board={board} locale={locale} />
            )}
          </span>
        </h1>
      </Settle>
      <PillTabs
        size="lg"
        stretch
        items={[
          {
            key: "stories",
            to: "/starred?k=story",
            label: (
              <>
                {words.tracked} {alive && <Count n={board.count} />}
              </>
            ),
          },
          {
            key: "articles",
            to: "/starred?k=saved",
            label: (
              <>
                {words.articles} {alive && <Count n={articles} />}
              </>
            ),
          },
        ]}
        active={!alive && asked === null ? "" : shown}
        layoutId="saved-tab"
        label={words.tabs}
        locale={locale}
        words={feedWords(locale)}
      />
      {alive && !onArticles && finds.current && (
        <label className="flex h-11 items-center gap-2 rounded-full bg-surface px-4 text-ink-4 shadow-[var(--shadow-card)] focus-within:text-ink-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent lg:w-[240px]">
          <Icon name="search" size={17} />
          <input
            type="search"
            value={query}
            maxLength={100}
            placeholder={words.find}
            aria-label={words.find}
            onChange={(event) => setQuery(event.currentTarget.value)}
            className="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-4 lg:text-[15px]"
          />
        </label>
      )}
      <div key={shown} className={`lg:col-span-3 ${turned ? "fade-in" : ""}`}>
        {!alive ? (
          onArticles ? (
            <ArticlesWaiting />
          ) : (
            <BoardWaiting locale={locale} />
          )
        ) : onArticles ? (
          <Articles locale={locale} />
        ) : (
          <Board board={board} query={query.trim()} locale={locale} />
        )}
      </div>
      <Backup count={alive ? saved.length : null} locale={locale} className="mt-4 lg:col-start-3 lg:row-start-2 lg:mt-0" />
    </article>
  );
}
