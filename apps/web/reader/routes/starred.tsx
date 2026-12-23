// What the reader keeps (TASK-0944, TASK-1043), after docs/design/reader-design-principles.md: the events they track on a
// board that says what has moved since they were last here (tracking/board.tsx), the articles and regulations they saved
// (saved/articles.tsx), and the backup that carries both to another device (saved/backup.tsx). All of it lives in this
// browser. The address is the saved page's, and so are the old addresses of one kind: `?k=story` opens the board, `?k=item`
// and `?k=policy` the saved articles of that kind. READER_IMPL=old:starred brings back the old page (app/routes/starred.tsx).
import { useEffect, useState } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation } from "react-router";
import { useStarred } from "../../app/lib/local-state.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { localeOf } from "../i18n/locale.ts";
import { useToast } from "../item/tools.tsx";
import { useEntryState } from "../lib/entry-state.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Articles, ArticlesWaiting } from "../saved/articles.tsx";
import { Backup } from "../saved/backup.tsx";
import { kindOf, savedArticles } from "../saved/list.ts";
import { savedWords, storeMessage } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import { Board, BoardHeadline, BoardWaiting, FIND_FROM, useBoard } from "../tracking/board.tsx";
import { trackingWords } from "../tracking/words.ts";
import type { Route } from "./+types/starred";

/** The list is the reader's own and is read in the browser: the document is never kept by a cache. */
export function loader() {
  return data({ base: siteAddress() }, { headers: { "Cache-Control": "no-store" } });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** Choosing a tab or a kind changes only the address's query: nothing is read from the server again. */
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
  // The saved list lives in the browser: until the page is alive there, nothing is known about it.
  const [alive, setAlive] = useState(false);
  useEffect(() => setAlive(true), []);
  const asked = new URLSearchParams(location.search).get("k");
  const articles = savedArticles(saved).length;
  // Without a word in the address the page opens on the events, or on the articles for a reader who saved only those.
  const onArticles = asked === "saved" || kindOf(asked) !== null || (asked !== "story" && articles > 0 && articles === saved.length);
  const board = useBoard(alive && !onArticles);
  const [query, setQuery] = useEntryState("find", "");
  const [error, setError] = useState<string | null>(null);
  const [toast, say] = useToast();
  const count = (n: number) => alive && <span className="num font-normal text-ink-3">{n}</span>;
  const waiting = !alive || (!onArticles && board.first && board.refs.length > 0);
  return (
    <article data-saved="" className="grid grid-cols-[minmax(0,1fr)] gap-y-5 pb-12 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center lg:gap-x-2.5">
      <h1 data-page-title="" className="pt-3 text-[34px] font-bold leading-[43px] text-ink lg:col-span-3 lg:pb-1 lg:pt-1">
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
      </h1>
      <PillTabs
        size="lg"
        stretch
        items={[
          {
            key: "stories",
            to: "/starred?k=story",
            label: (
              <>
                {words.stories} {count(board.count)}
              </>
            ),
          },
          {
            key: "articles",
            to: "/starred?k=saved",
            label: (
              <>
                {words.articles} {count(articles)}
              </>
            ),
          },
        ]}
        active={!alive && asked === null ? "" : onArticles ? "articles" : "stories"}
        layoutId="saved-tab"
        label={words.tabs}
        locale={locale}
        words={feedWords(locale)}
      />
      {alive && !onArticles && board.count >= FIND_FROM && (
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
      <div className="lg:col-span-3">
        {error && (
          <p role="alert" className="mb-4 text-[15px] leading-[22px] text-hot">
            {storeMessage(error, locale)}
          </p>
        )}
        {!alive ? (
          onArticles ? (
            <ArticlesWaiting />
          ) : (
            <BoardWaiting locale={locale} />
          )
        ) : onArticles ? (
          <Articles asked={kindOf(asked)} locale={locale} />
        ) : (
          <Board board={board} query={query.trim()} locale={locale} say={say} onError={setError} />
        )}
      </div>
      <Backup count={alive ? saved.length : null} locale={locale} className="mt-4 lg:col-start-3 lg:row-start-2 lg:mt-0" />
      {toast}
    </article>
  );
}
