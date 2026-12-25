// What stands round every report: which of the three it is, and the issues there are, in a column beside the paper on a
// wide screen and over it on a phone. A choice is lit at once; the paper before it steps back until the next one is there.
import type { ReportKind, ReportNavigationEntry } from "@amp/contracts/site";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { apiFetch } from "../../shared/http.ts";
import { PillTabs } from "../feed/ui.tsx";
import { feedWords } from "../feed/words.ts";
import { basePath, wordsFor } from "../i18n/locale.ts";
import { useAskedPath } from "../lib/asked.ts";
import { TIME } from "../lib/motion.ts";
import { jumpTo } from "../lib/scroll.ts";
import { arrive } from "../parts/awaited.tsx";
import { BackButton } from "../parts/back.tsx";
import { PhoneBar } from "../parts/back-bar.tsx";
import { IntentLink } from "../parts/link.tsx";
import { Collapse, Glide } from "../parts/motion.tsx";
import { MoreSheet, type Shared, shareWords } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { type ArchiveGroup, archiveGroups, archiveMark, chipLabel, KINDS, reportPath } from "./dates.ts";
import { leadBy, useReport } from "./view.ts";

const REPORT = /^\/(daily|weekly|monthly)(?:\/([^/]+))?/;

/** `shared` is given where the page is one issue, read by itself; `sections` are what a phone's sheet offers to go to. */
export function ReportShell({
  kind,
  index,
  current,
  today,
  shared,
  sections,
  children,
}: {
  kind: ReportKind;
  index: ReportNavigationEntry[];
  current: string | null;
  today: string;
  shared?: Shared;
  sections?: Array<{ id: string; label: string }>;
  children: ReactNode;
}) {
  const { locale, words, to } = useReport();
  const { pathname } = useLocation();
  const asked = useAskedPath();
  const [more, setMore] = useState(false);
  const [, askedKind, key] = (asked !== pathname && REPORT.exec(basePath(asked))) || [];
  const lit = askedKind === kind ? (key ?? index[0]?.key ?? null) : current;
  const archive = basePath(pathname) === "/daily/archive";
  const kinds = (id: string, size: "lg" | "md") => (
    <PillTabs
      size={size}
      stretch
      layoutId={id}
      label={words.kinds}
      active={kind}
      items={KINDS.map((each) => ({ key: each, label: words.label[each], to: `/${each}` }))}
      locale={locale}
      words={feedWords(locale)}
    />
  );
  return (
    <div className="report-shell [--phone-bar-offset:48px] lg:-mx-7 lg:-mt-7 lg:flex lg:min-h-dvh lg:[--phone-bar-offset:0px]">
      <Column kind={kind} index={index} lit={lit}>
        {kinds("report-kind", "md")}
      </Column>
      <div className="min-w-0 flex-1 pb-6 lg:flex lg:flex-col lg:items-center lg:px-10 lg:pt-7">
        {shared ? (
          <PhoneBar
            back={<BackButton to={`/${kind}`} name={words.label[kind]} />}
            moreLabel={shareWords(locale).more}
            onMore={() => setMore(true)}
            locale={locale}
          />
        ) : (
          <ListBar
            leading={archive && <BackButton to="/daily" />}
            center={null}
            actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
            locale={locale}
            words={wordsFor(locale)}
          />
        )}
        <div className="pt-1 lg:hidden">
          {kinds("report-kind-phone", "lg")}
          {!archive && index.length > 0 && (
            <nav aria-label={words.recent} className="scrollbar-none -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
              {index.slice(0, 3).map((issue) => (
                <IntentLink
                  key={issue.key}
                  to={to(reportPath(kind, issue.key))}
                  aria-current={issue.key === lit ? "page" : undefined}
                  className={`${CHIP} ${issue.key === lit ? "bg-accent-soft font-semibold text-accent-ink ring-accent/25" : "text-ink-2 ring-line"}`}
                >
                  {chipLabel(kind, issue.key, today, locale === "en")}
                </IntentLink>
              ))}
              {index.length > 3 &&
                (kind === "daily" ? (
                  <IntentLink to={to("/daily/archive")} className={`${CHIP} text-ink-2 ring-line`}>
                    {words.earlier}
                  </IntentLink>
                ) : (
                  <a href={`#${PAST}`} onClick={leadBy(PAST)} className={`${CHIP} text-ink-2 ring-line`}>
                    {words.earlier}
                  </a>
                ))}
            </nav>
          )}
        </div>
        <div data-waiting={!!askedKind} className="waiting w-full lg:max-w-[1160px]">
          {children}
        </div>
      </div>
      {shared && <MoreSheet {...shared} open={more} onClose={() => setMore(false)} sections={sections} onSection={jumpTo} />}
    </div>
  );
}
/** Where the earlier issues stand on a phone, under a paper that has no archive of its own. */
export const PAST = "report-history";
const CHIP = "press hit inline-flex h-[38px] shrink-0 items-center rounded-full px-4 text-[15px] ring-1 ring-inset";

/** Where the reader had the column, the row of the issue in it, and when it last went elsewhere: with some issues it is made anew, and goes on as it was. */
const column = { kind: "", at: 0, lit: null as string | null, row: 0, since: Number.NEGATIVE_INFINITY };
/** The row of the issue being read; the month it was chosen from may still show another as it folds. */
const rowIn = (list: Element) => [...list.querySelectorAll<HTMLElement>("[aria-current]")].find((row) => !row.closest("[inert]"));

function Column({ kind, index, lit, children }: { kind: ReportKind; index: ReportNavigationEntry[]; lit: string | null; children: ReactNode }) {
  const { words, to } = useReport();
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const before = column.kind;
    column.kind = kind;
    if (!before || before === kind) return;
    column.at = 0;
    arrive(list.current);
  }, [kind]);
  // The issue being read is in view in the column; the page itself does not move for it.
  useLayoutEffect(() => {
    const el = list.current!;
    if (!el.scrollTop) el.scrollTop = column.at;
    const top = () => (rowIn(el)?.getBoundingClientRect().top ?? 0) - el.getBoundingClientRect().top;
    const height = rowIn(el)?.offsetHeight;
    if (!height) return;
    const anew = column.lit === lit;
    let at = anew ? column.row : top();
    if (!anew && (at <= -height || at >= el.clientHeight)) {
      // Too far for the eye to follow: the column is there at once.
      for (const running of el.getAnimations({ subtree: true })) running.finish();
      at = (el.clientHeight - height) / 2;
      column.since = performance.now();
    }
    const gone = (performance.now() - column.since) / TIME.move;
    if (gone < 1) arrive(el, gone);
    // The month before folds above it and its own opens: the column goes along, and the row stays where it is, until the
    // reader moves the column themselves.
    const until = performance.now() + 2 * TIME.move;
    let frame = 0;
    const hold = () => {
      if (rowIn(el)) el.scrollTop += top() - at;
      if (performance.now() < until) frame = requestAnimationFrame(hold);
    };
    hold();
    const letGo = () => cancelAnimationFrame(frame);
    const own = ["wheel", "pointerdown", "keydown"] as const;
    for (const kind of own) el.addEventListener(kind, letGo, { passive: true });
    return () => {
      letGo();
      for (const kind of own) el.removeEventListener(kind, letGo);
      column.lit = lit;
      column.row = top();
    };
  }, [lit]);
  return (
    <aside
      data-beside="reports"
      className="sticky top-0 hidden h-dvh w-[280px] shrink-0 flex-col border-r border-line bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--surface))] pl-5 pr-3 lg:flex dark:bg-[color-mix(in_srgb,var(--sidebar)_50%,var(--bg))]"
    >
      <div className="-ml-1 pb-3 pt-7">{children}</div>
      <p className="border-b border-line pb-2 pl-1 pt-1 text-[13px] font-semibold leading-[18px] text-ink-3">{words.past}</p>
      <nav
        ref={list}
        aria-label={words.issues(kind)}
        onScroll={(event) => {
          column.at = event.currentTarget.scrollTop;
        }}
        className="scrollbar-thin -mr-3 flex-1 overflow-y-auto pb-6 pr-3"
      >
        <Archive id="report-issue" kind={kind} index={index} lit={lit} />
      </nav>
      {kind === "daily" && (
        <IntentLink
          to={to("/daily/archive")}
          className="flex h-12 shrink-0 items-center justify-between border-t border-line pl-1 pr-1.5 text-[15px] font-semibold text-ink-2 hover:text-accent"
        >
          {words.bound} <Icon name="chevronRight" size={16} />
        </IntentLink>
      )}
    </aside>
  );
}

/** Every issue there is, by month or year; the group of the one being read is open. */
export function Archive({ id, kind, index, lit }: { id: string; kind: ReportKind; index: ReportNavigationEntry[]; lit: string | null }) {
  const { english } = useReport();
  const groups = archiveGroups(kind, index, english);
  const near = groups.find(({ entries }) => entries.some(({ key }) => key === lit)) ?? groups[0];
  return (
    <div data-glide-track="" className="relative">
      {groups.map((group) => (
        <Group key={`${kind} ${group.id}`} id={id} group={group} kind={kind} lit={lit} near={group === near} />
      ))}
    </div>
  );
}

/** What the reader opened or folded while the tab lives, by kind and group. */
const turned = new Map<string, boolean>();
/** The titles of the days of a closed month, which come when it is first opened, by day. */
const titled = new Map<string, string | null>();
/** After a read that failed the next one is made by itself. */
const AGAIN = 6000;

function Group({ id, group, kind, lit, near }: { id: string; group: ArchiveGroup; kind: ReportKind; lit: string | null; near: boolean }) {
  const { words, to } = useReport();
  const name = `${kind} ${group.id}`;
  const [said, say] = useState(() => turned.get(name));
  const open = said ?? near;
  const [attempt, again] = useState(0);
  const [, tell] = useState(0);
  const entries = group.entries.map((issue) => (issue.title === undefined ? { ...issue, title: titled.get(issue.key) } : issue));
  /** Days without a title so far: what is still without one after an answer is not asked for again. */
  const untold = kind === "daily" ? entries.flatMap(({ key, title }) => (title === undefined ? [key] : [])).join() : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt reads again.
  useEffect(() => {
    if (!open || !untold) return;
    const leaving = new AbortController();
    let later: ReturnType<typeof setTimeout> | undefined;
    apiFetch(`/api/site/reports/daily/months/${group.id}`, { signal: leaving.signal, baseUrl: window.location.origin })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        for (const { key, title } of ((await response.json()) as { items: ReportNavigationEntry[] }).items) titled.set(key, title ?? null);
        if (!leaving.signal.aborted) tell((n) => n + 1);
      })
      .catch(() => {
        if (!leaving.signal.aborted) later = setTimeout(() => again((n) => n + 1), AGAIN);
      });
    return () => {
      leaving.abort();
      clearTimeout(later);
    };
  }, [open, untold, group.id, attempt]);
  const rows = (
    <ul className="space-y-0.5 pb-3">
      {entries.map((issue) => (
        <li key={issue.key}>
          <Row id={id} issue={issue} kind={kind} on={issue.key === lit} />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="border-b border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          turned.set(name, !open);
          say(!open);
        }}
        className="flex h-11 w-full items-center gap-1.5 pl-1 pr-1.5 text-left text-[15px] font-semibold text-ink hover:text-accent"
      >
        <Icon name="chevronRight" size={16} className={`turn text-ink-4 noscript:hidden ${open ? "rotate-90" : ""}`} />
        <span className="flex-1">{group.label}</span>
        <span className="num text-[13px] font-normal text-ink-4">{group.entries.length}</span>
      </button>
      <Collapse open={open}>{rows}</Collapse>
      {!open && <noscript>{kind === "daily" ? <a href={to("/daily/archive")}>{words.wholeArchive}</a> : rows}</noscript>}
    </div>
  );
}

function Row({ id, issue: { key, title }, kind, on }: { id: string; issue: ReportNavigationEntry; kind: ReportKind; on: boolean }) {
  const { words, english, contentLang, to } = useReport();
  const { big, small } = archiveMark(kind, key, english);
  return (
    <IntentLink
      to={to(reportPath(kind, key))}
      aria-current={on ? "page" : undefined}
      title={title ?? undefined}
      className="press-row relative flex min-h-14 gap-2.5 rounded-tile py-2 pl-2 pr-2 hover:bg-bg-sunk"
    >
      {on && <Glide id={id} className="inset-0 rounded-tile bg-accent-soft" />}
      <span className={`relative z-[1] flex shrink-0 flex-col items-center ${kind === "weekly" ? "w-12" : "w-8"}`}>
        <span className={`num text-[17px] font-bold leading-[22px] ${on ? "text-accent" : "text-ink"}`}>{big}</span>
        {small && <span className="num whitespace-nowrap text-[13px] leading-[18px] text-ink-3">{small}</span>}
      </span>
      <span
        lang={title ? contentLang : undefined}
        className={`relative z-[1] line-clamp-2 min-w-0 self-center text-[13px] leading-5 ${on ? "font-semibold text-ink" : "text-ink-2"}`}
      >
        {title ?? words.untitled(kind, key)}
      </span>
    </IntentLink>
  );
}
