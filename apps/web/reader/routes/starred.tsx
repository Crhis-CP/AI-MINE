// The rewritten saved page (TASK-0944), after docs/design/reader-design-principles.md: one list of everything saved
// (news, events and regulations together), newest first under 今天 / 本周 / 更早, with a switch by kind when more
// than one kind is saved; beside it, how many are saved of the 500 this device keeps, and the backup that carries
// them to another device. Everything the old page does is here (app/routes/starred.tsx, StorySavedList and the
// policy module's saved list): only what the API confirms now is shown, references that are not public any more are
// counted and removed together, a failed read says so and can be tried again, export and import with the import's
// report, and the empty page with its way to the picks.
// Pressing a bookmark takes the save away and leaves the row where it is, hollow, until the page is left: a wrong
// press is put right by pressing again.
import { useEffect, useId, useRef, useState } from "react";
import { data, Link, type ShouldRevalidateFunctionArgs, useLocation } from "react-router";
import {
  exportBundle,
  IMPORT_MAX_CHARS,
  importBundle,
  markRead,
  removeStar,
  STARRED_LIMIT,
  toggleStar,
  useReadSet,
  useStarred,
} from "../../app/lib/local-state.ts";
import { Collapse, PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { fill, type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { backupName, groupSaved, KINDS, type Kind, keyOf, kindCounts, kindOf, ringOffset, type Saved } from "../saved/list.ts";
import { type Entry, useSavedContent } from "../saved/reads.ts";
import { type SavedWords, savedWords, storeMessage } from "../saved/words.ts";
import { Icon } from "../shell/icons.tsx";
import type { Route } from "./+types/starred";

/** The list is the reader's own and is read in the browser: the document is never kept by a cache. */
export function loader() {
  return data({ base: siteAddress() }, { headers: { "Cache-Control": "no-store" } });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** Choosing a kind changes only the address's query: nothing is read from the server again. */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if (currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search) return false;
  return defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = savedWords(locale);
  return pageMeta({ base: loaderData?.base ?? siteAddress(), locale, title: words.metaTitle, description: words.description, path: "/starred", noindex: true });
}

const R = 26;
const ROUND = 2 * Math.PI * R;

/** How much of this device's room for saves is used. It draws itself once the saved list has been read. */
function Ring({ count, drawn }: { count: number; drawn: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" fill="none" className="size-11 flex-none lg:size-16">
      <circle cx="32" cy="32" r={R} stroke="var(--bg-sunk)" strokeWidth="6" />
      <circle
        cx="32"
        cy="32"
        r={R}
        stroke="var(--gold)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={ROUND.toFixed(1)}
        strokeDashoffset={(drawn ? ringOffset(count, STARRED_LIMIT, ROUND) : ROUND).toFixed(1)}
        transform="rotate(-90 32 32)"
        className="transition-[stroke-dashoffset] duration-1000 ease-[var(--ease-ios)]"
        opacity={count > 0 && drawn ? 1 : 0}
        data-saved-ring=""
      />
    </svg>
  );
}

const ACTION = "press flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-bg px-5 text-[15px] font-semibold leading-[20px] text-ink";

/** Where the saves are kept, and the backup: one file out, one file in. */
function Device({ count, drawn, words, locale }: { count: number; drawn: boolean; words: SavedWords; locale: Locale }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const panel = useId();
  const say = (failure: unknown, fallback: string) => setError(failure instanceof Error && failure.message ? storeMessage(failure.message, locale) : fallback);
  const doExport = () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(exportBundle(), null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = backupName(new Date());
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(null);
    } catch (failure) {
      say(failure, words.exportFailed);
    }
  };
  const doImport = async (chosen?: File) => {
    if (!chosen) return;
    setNotice(null);
    try {
      if (chosen.size > IMPORT_MAX_CHARS * 4) throw new Error(words.tooLarge);
      const result = importBundle(await chosen.text());
      const skipped = result.starredSkipped + result.readSkipped;
      setNotice(
        fill(words.imported, { starredAdded: result.starredAdded, readAdded: result.readAdded }) +
          (skipped ? fill(words.importSkipped, { skipped }) : "") +
          (result.themeApplied || result.fontApplied ? words.importAppearance : "") +
          words.stop,
      );
      setError(result.readFailed ? words.readsNotSaved : null);
    } catch (failure) {
      say(failure, words.importFailed);
    } finally {
      if (file.current) file.current.value = "";
    }
  };
  return (
    <aside
      aria-label={words.where}
      className="card flex flex-wrap items-center gap-x-3 p-4 lg:sticky lg:top-6 lg:flex-col lg:items-stretch lg:gap-4 lg:p-6"
      data-saved-device=""
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 lg:flex-none lg:gap-4">
        <Ring count={count} drawn={drawn} />
        <div className="min-w-0">
          <p className="text-[22px] font-bold leading-[28px] text-ink tabular-nums" data-saved-count="">
            {drawn ? count : "–"}
            <span className="text-[15px] font-normal leading-[20px] text-ink-2"> / {STARRED_LIMIT}</span>
          </p>
          <p className="truncate text-[15px] leading-[20px] text-ink-2">{words.onDevice}</p>
        </div>
      </div>
      <p className="text-[15px] leading-[22px] text-ink-2 max-lg:hidden">{words.moveHint}</p>
      <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} className={`${ACTION} flex-none`}>
        {words.backup}
        <Icon name="chevronDown" size={16} className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      <div id={panel} className="basis-full empty:hidden lg:basis-auto">
        <Collapse open={open}>
          <div className="flex flex-col gap-2 pt-3 lg:pt-0">
            <p className="text-[15px] leading-[22px] text-ink-2 lg:hidden">{words.moveHint}</p>
            <button type="button" className={ACTION} onClick={doExport}>
              {words.exportFile}
            </button>
            <button type="button" className={ACTION} onClick={() => file.current?.click()}>
              {words.importFile}
            </button>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              aria-label={words.importLabel}
              className="sr-only"
              onChange={(event) => void doImport(event.target.files?.[0])}
            />
          </div>
        </Collapse>
        {notice && (
          <p role="status" className="pt-3 text-[15px] leading-[22px] text-ink-2">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="pt-3 text-[15px] leading-[22px] text-hot">
            {error}
          </p>
        )}
      </div>
    </aside>
  );
}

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
  const detail =
    entry.kind === "item" ? entry.source : entry.kind === "story" ? fill(words.storyMeta, { sources: entry.sources, reports: entry.reports }) : entry.authority;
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
          {detail}
          {entry.kind === "story" && entry.merged && ` · ${words.merged}`}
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
  const ghost = "absolute inset-x-0 flex h-16 items-center gap-3 rounded-[14px] bg-bg px-4";
  return (
    <section className="card flex flex-col items-center px-6 pb-16 pt-14 text-center" data-saved-empty="">
      <div aria-hidden="true" className="relative mb-7 h-[150px] w-[280px] max-w-full">
        <div className={`${ghost} top-0 scale-[0.88] opacity-45`} />
        <div className={`${ghost} top-[34px] scale-[0.94] opacity-70`} />
        <div className={`${ghost} top-[76px] !bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.1)]`}>
          <span className="flex-1">
            <i className="block h-[10px] w-4/5 rounded-[5px] bg-bg-sunk" />
            <i className="mt-2.5 block h-[10px] w-[46%] rounded-[5px] bg-bg-sunk" />
          </span>
        </div>
        <span className="bookmark-drop absolute right-3.5 top-[94px] text-[var(--gold)]">
          <Icon name="bookmark" size={28} filled />
        </span>
      </div>
      <h2 className="text-[22px] font-bold leading-[28px] text-ink">{words.emptyTitle}</h2>
      <p className="mt-2 text-[17px] leading-[22px] text-ink-2">{words.emptyBody}</p>
      <Link
        to={localizedPath("/", locale)}
        className="press mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-accent px-6 text-[17px] font-semibold leading-[22px] text-accent-contrast"
      >
        {words.toPicks}
        <Icon name="arrowRight" size={18} />
      </Link>
    </section>
  );
}

export default function Starred() {
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = savedWords(locale);
  const saved = useStarred();
  const read = useReadSet();
  // The saved list lives in the browser: until the page is alive there, nothing is known about it.
  const [alive, setAlive] = useState(false);
  useEffect(() => setAlive(true), []);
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
  const asked = kindOf(new URLSearchParams(location.search).get("k"));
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
  const tab = (key: Kind | "all", label: string, total: number) => ({
    key,
    label: fill(label, { count: total }),
    to: key === "all" ? "/starred" : `/starred?k=${key}`,
  });
  const banner = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] bg-bg-sunk px-4 py-2 text-[15px] leading-[22px] text-ink-2";
  const inline = "inline-grid min-h-[44px] place-items-center font-semibold text-accent hover:underline";
  return (
    <article data-saved="" className="pb-12">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px] text-ink">
          {words.title}
        </h1>
        {alive && present.length > 1 && (
          <PillTabs
            items={[tab("all", words.all, saved.length), ...present.map((each) => tab(each, words.kinds[each], counts[each]))]}
            active={kind ?? "all"}
            layoutId="saved-kind"
            label={words.kindLabel}
            locale={locale}
            words={feedWords(locale)}
          />
        )}
      </header>
      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:mt-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start lg:gap-5">
        <div className="max-lg:order-last" aria-busy={!alive || busy} data-saved-list="">
          <p role="status" className="sr-only">
            {!alive || (busy && shown.some((ref) => !entries.has(keyOf(ref)))) ? words.loading : ""}
          </p>
          {error && (
            <p role="alert" className="mb-3 text-[15px] leading-[22px] text-hot">
              {error}
            </p>
          )}
          {stale && (
            <p role="alert" className={`${banner} mb-3`} data-saved-stale="">
              {words.stale}
              <button type="button" onClick={retry} className={inline}>
                {words.retry}
              </button>
            </p>
          )}
          {gone.length > 0 && (
            <p role="status" className={`${banner} mb-3`} data-saved-gone={gone.length}>
              {fill(words.gone, { count: gone.length })}
              <button type="button" onClick={() => removeAll(gone)} className={inline}>
                {words.removeThem}
              </button>
            </p>
          )}
          {unknown.length > 0 && (
            <p role="alert" className={`${banner} mb-3`} data-saved-unknown={unknown.length}>
              {fill(words.unknown, { count: unknown.length })}
              <button type="button" onClick={retry} className={inline}>
                {words.retry}
              </button>
              <button type="button" onClick={() => removeAll(unknown)} className={`${inline} !font-normal !text-ink-3`}>
                {words.removeThem}
              </button>
            </p>
          )}
          {!alive ? (
            <ul className="card px-4 py-1 lg:pl-5 lg:pr-2">
              <Waiting />
              <Waiting />
              <Waiting />
            </ul>
          ) : groups.length === 0 && gone.length === 0 && unknown.length === 0 ? (
            // Nothing to draw and nothing to report: also after the last unavailable save was removed.
            <Empty words={words} locale={locale} />
          ) : (
            groups.map((group, index) => (
              <section key={group.period} aria-labelledby={`saved-${group.period}`} data-saved-period={group.period}>
                <h2 id={`saved-${group.period}`} className={`px-1 pb-2 text-[13px] font-semibold leading-[18px] text-ink-3 ${index ? "pt-5" : ""}`}>
                  {words.periods[group.period]}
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
        <Device count={saved.length} drawn={alive} words={words} locale={locale} />
      </div>
    </article>
  );
}
