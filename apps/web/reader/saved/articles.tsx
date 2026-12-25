// The saved articles (TASK-0944), beside what is tracked on one page since TASK-1043: newest first under 今天 / 本周 /
// 更早. Only what the API confirms now is shown; references that are not public any more are counted and removed together;
// a failed read says so and can be tried again. Pressing a bookmark takes the save away and leaves the row where it is,
// hollow, until the page is left: a wrong press is put right by pressing again.
import { useRef } from "react";
import { type LocalStarredItem, markRead, type SaveResult, useReadSet, useStarred } from "../../app/lib/local-state.ts";
import { fill, type Locale, localizedPath, wordsFor } from "../i18n/locale.ts";
import { glide } from "../lib/motion.ts";
import { BANNER_BUTTON, Banner } from "../parts/banner.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { keepWords } from "../parts/keep.tsx";
import { Link } from "../parts/link.tsx";
import { Said } from "../parts/list.tsx";
import { Bookmark } from "../parts/motion.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { useSay, useStanding } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { Count } from "../tracking/board.tsx";
import { savedPage } from "./fresh.ts";
import { groupSaved, savedArticles } from "./list.ts";
import { type Entry, useSavedContent } from "./reads.ts";
import { putBack, removeAll } from "./undo.ts";
import { type SavedWords, savedWords, storeMessage } from "./words.ts";

const CARD = "card divide-y divide-line-soft overflow-hidden lg:max-w-[960px]";

/** `came`: it was waited for. */
function Row({
  saved,
  entry,
  kept,
  unread,
  came,
  words,
  locale,
  onKeep,
}: {
  saved: LocalStarredItem;
  entry: Extract<Entry, { state: "ready" }>;
  kept: boolean;
  unread: boolean;
  came: boolean;
  words: SavedWords;
  locale: Locale;
  onKeep: () => void;
}) {
  const title = locale === "en" ? (entry.englishTitle ?? entry.title) : entry.title;
  const name = kept ? words.remove : words.restore;
  const marked = unread && kept;
  return (
    <li
      data-saved-row={saved.id}
      data-glide={saved.id}
      data-kept={kept}
      className={`press-row group relative flex items-center gap-3 py-3.5 pl-4 pr-1 lg:pl-5 lg:pr-2 ${came ? "fade-in" : ""}`}
    >
      <span
        {...(marked ? { role: "img", "aria-label": words.unread } : { "aria-hidden": true })}
        className={`size-2 flex-none rounded-full bg-[var(--gold)] transition-opacity duration-[var(--quick)] ${marked ? "" : "opacity-0"}`}
      />
      <Link
        to={localizedPath(entry.to, locale)}
        onClick={() => markRead(saved.id)}
        className="feed-title min-w-0 flex-1 outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
      >
        <span className={`block transition-opacity duration-[var(--quick)] ${kept ? "" : "opacity-50"}`}>
          <span className="line-clamp-2 text-[17px] font-semibold leading-[22px] text-ink group-hover:text-accent">{title}</span>
          <span className="mt-1 block truncate text-[13px] leading-[18px] text-ink-3">{entry.source}</span>
        </span>
      </Link>
      <button
        type="button"
        aria-pressed={kept}
        aria-label={name}
        title={name}
        onClick={onKeep}
        className="press relative grid size-11 flex-none place-items-center rounded-full text-accent hover:bg-accent-soft"
      >
        <Bookmark on={kept} size={22} />
      </button>
    </li>
  );
}

/** A row whose content is still being read. */
const Waiting = () => (
  <li aria-hidden="true" className="flex items-center gap-3 py-[18px] pl-4 pr-1 lg:pl-5 lg:pr-2" data-saved-waiting="">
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
    <section className="mx-auto flex max-w-[520px] flex-col items-center pb-10 pt-8 text-center" data-saved-empty="" data-glide="none">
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
    <ul className={CARD}>
      <Waiting />
      <Waiting />
      <Waiting />
    </ul>
  );
}

export function Articles({ locale }: { locale: Locale }) {
  const words = savedWords(locale),
    { undo, retry } = wordsFor(locale);
  const say = useSay();
  const saved = savedArticles(useStarred());
  const read = useReadSet();
  // Every reference seen during this visit, as it was first seen: a save taken away stays in its place, and one
  // put back does not jump to the top.
  const seen = useRef(new Map<string, LocalStarredItem>());
  for (const ref of saved) if (!seen.current.has(ref.id)) seen.current.set(ref.id, ref);
  const shown = [...seen.current.values()];
  const kept = new Set(saved.map((ref) => ref.id));
  const { entries, busy, retry: again } = useSavedContent(shown);
  /** What was known when the list opened is simply there. */
  const known = useRef(entries).current;

  const stateOf = (state: Entry["state"]) => saved.filter((ref) => entries.get(ref.id)?.state === state);
  const gone = stateOf("gone");
  const unknown = stateOf("unknown");
  // A row is drawn for what is readable now, and for what is still being read; what is not public or not readable
  // is counted instead, since nothing can be said about it but that.
  const groups = groupSaved(shown, new Date())
    .map((group) => ({ ...group, refs: group.refs.filter(({ id }) => entries.get(id)?.state === "ready" || (!entries.has(id) && kept.has(id))) }))
    .filter((group) => group.refs.length > 0);
  const none = groups.length === 0;
  const waiting = shown.some((ref) => !entries.has(ref.id));
  const missed = fill(words.unknown, { count: unknown.length });
  useStanding(!unknown.length || none ? null : busy ? { text: words.loading } : { text: missed, alert: true, action: { label: retry, act: again } });

  const refused = (result: SaveResult) => {
    if (!result.ok) say(storeMessage(result.message, locale), { alert: true });
    return !result.ok;
  };
  const onKeep = (ref: LocalStarredItem) => {
    const back = () => refused(putBack([ref]));
    if (!kept.has(ref.id)) return back() || say(keepWords(locale).saved);
    if (!refused(removeAll([ref]))) say(keepWords(locale).notSaved, { action: { label: undo, act: back } });
  };
  const onRemove = () =>
    glide(savedPage(), () => {
      if (!refused(removeAll(gone)))
        say(fill(words.removed, { count: gone.length }), { action: { label: undo, act: () => glide(savedPage(), () => refused(putBack(gone))) } });
    });
  // Nothing to draw and nothing to report: also after the last unavailable save was removed.
  const empty = none && gone.length === 0 && unknown.length === 0;
  return (
    <div className={empty ? "" : "lg:max-w-[960px]"} aria-busy={waiting || busy} data-saved-list="">
      <p role="status" className="sr-only">
        {waiting ? words.loading : ""}
      </p>
      {gone.length > 0 && (
        <Banner role="status" data-saved-gone={gone.length} data-glide="gone">
          {fill(words.gone, { count: gone.length })}
          <button type="button" onClick={onRemove} className={BANNER_BUTTON}>
            {words.removeThem}
          </button>
        </Banner>
      )}
      {none && unknown.length > 0 && (
        <div data-saved-unknown={unknown.length}>
          <Said
            alert
            title={words.failed}
            action={
              <button type="button" disabled={busy} data-waiting={busy} onClick={again} className={`${TEXT_BUTTON} waiting`}>
                {retry}
              </button>
            }
          >
            {fill(words.failedText, { count: unknown.length })}
          </Said>
        </div>
      )}
      {empty && <Empty words={words} locale={locale} />}
      {groups.map((group, index) => (
        <section key={group.period} aria-labelledby={`saved-${group.period}`} data-saved-period={group.period}>
          <h2
            id={`saved-${group.period}`}
            data-glide={`saved-${group.period}`}
            className={`flex items-baseline gap-2 px-0.5 pb-2.5 text-[17px] font-bold leading-6 text-ink ${index ? "pt-7" : ""}`}
          >
            {words.periods[group.period]}
            <Count n={group.refs.filter(({ id }) => kept.has(id)).length} />
          </h2>
          <ul className={CARD}>
            {group.refs.map((ref) => {
              const entry = entries.get(ref.id);
              return entry?.state === "ready" ? (
                <Row
                  key={ref.id}
                  saved={ref}
                  entry={entry}
                  kept={kept.has(ref.id)}
                  unread={!read.has(ref.id)}
                  came={!known.has(ref.id)}
                  words={words}
                  locale={locale}
                  onKeep={() => onKeep(ref)}
                />
              ) : (
                <Waiting key={ref.id} />
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
