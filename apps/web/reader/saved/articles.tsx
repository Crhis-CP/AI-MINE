// The saved articles and regulations (TASK-0944), beside the tracked events on one page since TASK-1043: newest first
// under 今天 / 本周 / 更早, with a switch by kind when both kinds are saved. Only what the API confirms now is shown;
// references that are not public any more are counted and removed together; a failed read says so and can be tried again.
// Pressing a bookmark takes the save away and leaves the row where it is, hollow, until the page is left: a wrong press
// is put right by pressing again.
import { useRef, useState } from "react";
import { Link } from "react-router";
import { markRead, removeStar, toggleStar, useReadSet, useStarred } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { BANNER_BUTTON, Banner } from "../parts/banner.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { groupSaved, KINDS, type Kind, keyOf, kindCounts, type Saved, savedArticles } from "./list.ts";
import { type Entry, useSavedContent } from "./reads.ts";
import { type SavedWords, savedWords, storeMessage } from "./words.ts";

const TAG = "mr-1 inline-block rounded-[6px] bg-accent-soft px-1.5 font-semibold text-accent";

function Row({
  saved,
  entry,
  kept,
  unread,
  words,
  locale,
  onToggle,
}: {
  saved: Saved;
  entry: Extract<Entry, { state: "ready" }>;
  kept: boolean;
  unread: boolean;
  words: SavedWords;
  locale: Locale;
  onToggle: () => void;
}) {
  const title = entry.kind === "item" && locale === "en" ? (entry.englishTitle ?? entry.title) : entry.title;
  return (
    <li className="flex items-center gap-3 border-t border-line-soft first:border-t-0" data-saved-row={keyOf(saved)} data-kept={kept}>
      {unread && kept ? (
        <span role="img" aria-label={words.unread} className="size-2 flex-none rounded-full bg-[var(--gold)]" />
      ) : (
        <span aria-hidden="true" className="size-2 flex-none" />
      )}
      <Link
        to={localizedPath(entry.to, locale)}
        onClick={saved.type === "item" ? () => markRead(saved.id) : undefined}
        className={`group min-w-0 flex-1 py-3.5 transition-opacity ${kept ? "" : "opacity-50"}`}
      >
        <span className="line-clamp-2 text-[17px] font-semibold leading-[22px] text-ink group-hover:text-accent">{title}</span>
        <span className="mt-1 block truncate text-[13px] leading-[18px] text-ink-3">
          {/* A real space after the tag: read aloud or copied, the kind and the source are two words. */}
          {words.tags[saved.type] && (
            <>
              <span className={TAG}>{words.tags[saved.type]}</span>{" "}
            </>
          )}
          {entry.kind === "item" ? entry.source : entry.authority}
        </span>
      </Link>
      <button
        type="button"
        aria-pressed={kept}
        aria-label={kept ? words.remove : words.restore}
        title={kept ? words.remove : words.restore}
        onClick={onToggle}
        className="press grid size-11 flex-none place-items-center rounded-full text-accent hover:bg-accent-soft"
      >
        <Icon name="bookmark" size={22} filled={kept} />
      </button>
    </li>
  );
}

/** A row whose content is still being read. */
const Waiting = () => (
  <li aria-hidden="true" className="flex items-center gap-3 border-t border-line-soft py-[18px] first:border-t-0" data-saved-waiting="">
    <span className="size-2 flex-none" />
    <span className="flex-1">
      <i className="block h-[14px] w-4/5 rounded-[7px] bg-bg-sunk" />
      <i className="mt-2.5 block h-[10px] w-2/5 rounded-[5px] bg-bg-sunk" />
    </span>
    <span className="size-11 flex-none" />
  </li>
);

function Empty({ words, locale }: { words: SavedWords; locale: Locale }) {
  const ghost = "absolute inset-x-0 flex h-16 items-center gap-3 rounded-[14px] bg-surface px-4";
  return (
    <section className="mx-auto flex max-w-[520px] flex-col items-center pb-10 pt-8 text-center" data-saved-empty="">
      <div aria-hidden="true" className="relative mb-7 h-[150px] w-[280px] max-w-full">
        <div className={`${ghost} top-0 scale-[0.88] opacity-45`} />
        <div className={`${ghost} top-[34px] scale-[0.94] opacity-70`} />
        <div className={`${ghost} top-[76px] shadow-[0_8px_24px_rgba(0,0,0,0.1)]`}>
          <span className="flex-1">
            <i className="block h-[10px] w-4/5 rounded-[5px] bg-bg-sunk" />
            <i className="mt-2.5 block h-[10px] w-[46%] rounded-[5px] bg-bg-sunk" />
          </span>
        </div>
        <span className="bookmark-drop absolute right-3.5 top-[94px] text-[var(--gold)]">
          <Icon name="bookmark" size={28} filled />
        </span>
      </div>
      <h2 className="text-[22px] font-bold leading-7 text-ink">{words.emptyTitle}</h2>
      <p className="mt-2.5 text-balance text-[17px] leading-7 text-ink-3">{words.emptyBody}</p>
      <Link to={localizedPath("/", locale)} className={`${ACTION} mt-6 bg-accent text-accent-contrast`}>
        {words.toPicks}
        <Icon name="arrowRight" size={18} />
      </Link>
    </section>
  );
}

/** The list before the browser's own saves have been read. */
export function ArticlesWaiting() {
  return (
    <ul className="card px-4 py-1 lg:max-w-[960px] lg:pl-5 lg:pr-2">
      <Waiting />
      <Waiting />
      <Waiting />
    </ul>
  );
}

/** `asked`: the kind the address names, or null for both. */
export function Articles({ asked, locale }: { asked: Kind | null; locale: Locale }) {
  const words = savedWords(locale);
  const saved = savedArticles(useStarred());
  const read = useReadSet();
  const [error, setError] = useState<string | null>(null);
  // Every reference seen during this visit, as it was first seen: a save taken away stays in its place, and one
  // put back does not jump to the top.
  const seen = useRef(new Map<string, Saved>());
  for (const ref of saved) if (!seen.current.has(keyOf(ref))) seen.current.set(keyOf(ref), ref);
  const shown = [...seen.current.values()];
  const kept = new Set(saved.map(keyOf));
  const { entries, busy, stale, retry } = useSavedContent(shown);

  const counts = kindCounts(saved);
  const present = KINDS.filter((kind) => counts[kind] > 0);
  const kind = asked && counts[asked] > 0 ? asked : null;
  const inKind = (ref: Saved) => !kind || ref.type === kind;
  const stateOf = (state: Entry["state"]) => saved.filter((ref) => inKind(ref) && entries.get(keyOf(ref))?.state === state);
  const gone = stateOf("gone");
  const unknown = stateOf("unknown");
  // A row is drawn for what is readable now, and for what is still being read; what is not public or not readable
  // is counted above the list instead, since nothing can be said about it but that.
  const groups = groupSaved(shown.filter(inKind), new Date())
    .map((group) => ({
      ...group,
      refs: group.refs.filter((ref) => entries.get(keyOf(ref))?.state === "ready" || (!entries.has(keyOf(ref)) && kept.has(keyOf(ref)))),
    }))
    .filter((group) => group.refs.length > 0);
  const toggle = (ref: Saved) => {
    const result = kept.has(keyOf(ref)) ? removeStar(ref.id, ref.type) : toggleStar({ id: ref.id, type: ref.type });
    setError(result.ok ? null : storeMessage(result.message, locale));
  };
  const removeAll = (refs: Saved[]) => {
    let failure: string | null = null;
    for (const ref of refs) {
      const result = removeStar(ref.id, ref.type);
      if (!result.ok) failure = storeMessage(result.message, locale);
    }
    setError(failure);
  };
  const choice = (key: Kind | "all", label: string, count: number) => {
    const on = key === (kind ?? "all");
    return (
      <Link
        key={key}
        to={localizedPath(`/starred?k=${key === "all" ? "saved" : key}`, locale)}
        preventScrollReset
        aria-current={on ? "page" : undefined}
        className={`num inline-flex min-h-11 items-center rounded-full px-4 text-[15px] ${on ? "bg-accent-soft font-semibold text-accent-ink" : "text-ink-3 hover:text-ink"}`}
      >
        {fill(label, { count })}
      </Link>
    );
  };
  // Nothing to draw and nothing to report: also after the last unavailable save was removed.
  const empty = groups.length === 0 && gone.length === 0 && unknown.length === 0;
  return (
    <div className={empty ? "" : "lg:max-w-[960px]"} aria-busy={busy} data-saved-list="">
      <p role="status" className="sr-only">
        {busy && shown.some((ref) => !entries.has(keyOf(ref))) ? words.loading : ""}
      </p>
      {present.length > 1 && (
        <nav aria-label={words.kindLabel} data-saved-kinds="" className="-ml-1 mb-3 flex flex-wrap gap-1">
          {choice("all", words.all, saved.length)}
          {present.map((each) => choice(each, words.kinds[each], counts[each]))}
        </nav>
      )}
      {error && (
        <p role="alert" className="mb-3 text-[15px] leading-[22px] text-hot">
          {error}
        </p>
      )}
      {stale && (
        <Banner role="alert" data-saved-stale="">
          {words.stale}
          <button type="button" onClick={retry} className={BANNER_BUTTON}>
            {words.retry}
          </button>
        </Banner>
      )}
      {gone.length > 0 && (
        <Banner role="status" data-saved-gone={gone.length}>
          {fill(words.gone, { count: gone.length })}
          <button type="button" onClick={() => removeAll(gone)} className={BANNER_BUTTON}>
            {words.removeThem}
          </button>
        </Banner>
      )}
      {unknown.length > 0 && (
        <Banner role="alert" data-saved-unknown={unknown.length}>
          {fill(words.unknown, { count: unknown.length })}
          <button type="button" onClick={retry} className={BANNER_BUTTON}>
            {words.retry}
          </button>
          <button type="button" onClick={() => removeAll(unknown)} className={`${BANNER_BUTTON} !font-normal !text-ink-3`}>
            {words.removeThem}
          </button>
        </Banner>
      )}
      {empty ? (
        <Empty words={words} locale={locale} />
      ) : (
        groups.map((group, index) => (
          <section key={group.period} aria-labelledby={`saved-${group.period}`} data-saved-period={group.period}>
            <h2
              id={`saved-${group.period}`}
              className={`flex items-baseline gap-2 px-0.5 pb-2.5 text-[17px] font-bold leading-6 text-ink ${index ? "pt-7" : ""}`}
            >
              {words.periods[group.period]} <span className="num text-[15px] font-normal text-ink-3">{group.refs.length}</span>
            </h2>
            <ul className="card py-1 pl-4 pr-1 lg:pl-5 lg:pr-2">
              {group.refs.map((ref) => {
                const entry = entries.get(keyOf(ref));
                return entry?.state === "ready" ? (
                  <Row
                    key={keyOf(ref)}
                    saved={ref}
                    entry={entry}
                    kept={kept.has(keyOf(ref))}
                    unread={ref.type === "item" && !read.has(ref.id)}
                    words={words}
                    locale={locale}
                    onToggle={() => toggle(ref)}
                  />
                ) : (
                  <Waiting key={keyOf(ref)} />
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
