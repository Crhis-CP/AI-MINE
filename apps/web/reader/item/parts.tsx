// The reading page's building blocks (TASK-0901), the old page's (app/components/ui/Page.tsx ArticleLayout and
// RailSection, ui/Badge SelectedBadge, ui/Score ScoreLabel, features/feed/parts StarButton and Attribution, and the
// page's own BodyNotice, BodyPending and ReadingProgress) with the same markup and classes.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { toggleStar, useIsStarred } from "../../app/lib/local-state.ts";
import { fill } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import type { BodyState } from "./body.ts";
import type { ItemWords } from "./words.ts";

/**
 * Long reads: the text in a column of at most 760px; from 2xl a rail on each side (the piece's facts left, notes
 * right), from lg only the right rail beside the column; phones read one column.
 */
export function ArticleLayout({ children, left, right }: { children: ReactNode; left?: ReactNode; right?: ReactNode }) {
  const [leftRail, leftScroll] = useContainedScroll();
  const [rightRail, rightScroll] = useContainedScroll();
  return (
    <div className="mx-auto grid max-w-[var(--page-max-reading)] grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-x-12 2xl:grid-cols-[minmax(200px,1fr)_minmax(0,760px)_minmax(200px,1fr)] 2xl:gap-x-12">
      <aside className="hidden 2xl:block">
        <div ref={leftRail} className={`scrollbar-thin sticky top-6 max-h-[calc(100dvh-6rem)] max-w-[260px] space-y-8 overflow-y-auto ${leftScroll}`}>
          {left}
        </div>
      </aside>
      <div className="min-w-0">
        <div className="mx-auto max-w-[760px]">{children}</div>
      </div>
      <aside className="hidden lg:block">
        <div ref={rightRail} className={`scrollbar-thin sticky top-6 ml-auto max-h-[calc(100dvh-6rem)] max-w-[260px] space-y-8 overflow-y-auto ${rightScroll}`}>
          {right}
        </div>
      </aside>
    </div>
  );
}

/** Keep a long rail reachable without trapping page scrolling when it fits. */
function useContainedScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const update = () => setScrolls(box.scrollHeight > box.clientHeight);
    const resize = new ResizeObserver(update);
    resize.observe(box);
    for (const child of box.children) resize.observe(child);
    update();
    return () => resize.disconnect();
  }, []);
  return [ref, scrolls ? "overscroll-y-contain" : ""] as const;
}

/** A titled block in an article rail: a hairline, a small grey title, then the content; no card. */
export function RailSection({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-3.5">
      <h2 className="text-[12px] font-semibold text-ink-3">{title}</h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

/** The "精选" mark on a report. */
export function SelectedBadge({ words }: { words: ItemWords }) {
  return (
    <span className="inline-flex h-[18px] shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium leading-none bg-amber-soft text-amber-ink">
      <span className="size-[5px] rounded-full bg-current" aria-hidden="true" />
      {words.picks}
    </span>
  );
}

const TIERS = [
  { min: 85, className: "bg-hot/10 text-hot ring-hot/25" },
  { min: 70, className: "bg-accent-soft text-accent ring-accent/20" },
  { min: 0, className: "text-ink-4 ring-line-soft" },
];

/** "AI 评分 · 63.4": one decimal, tinted by tier (85+ warm red, 70+ accent, the rest quiet); `compact` keeps only the number (phone lists). */
export function ScoreLabel({ score, words, compact = false }: { score: number | null; words: ItemWords; compact?: boolean }) {
  if (score === null) return null;
  const value = Math.round(score * 10) / 10;
  const text = value.toFixed(1);
  const tier = TIERS.find((t) => value >= t.min)!;
  return (
    <span
      role="img"
      title={fill(words.scoreTitle, { text })}
      aria-label={fill(words.scoreLabel, { text })}
      className={`inline-flex h-[20px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 ring-1 ring-inset ${tier.className}`}
    >
      {!compact && (
        <>
          <span className="text-[11px] font-medium leading-none opacity-80">{words.aiScore}</span>
          <span className="h-2.5 w-px bg-current opacity-25" aria-hidden="true" />
        </>
      )}
      <span className="mono text-[12.5px] font-bold leading-none tabular-nums">{text}</span>
    </span>
  );
}

/** Bookmark toggle kept in this browser (收藏). */
export function StarButton({ id, size = 26, words }: { id: string; size?: number; words: ItemWords }) {
  const on = useIsStarred(id);
  const [pulse, setPulse] = useState(0);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        aria-label={on ? words.unsave : words.save}
        title={on ? words.unsave : words.save}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const result = toggleStar({ id });
          setError(result.ok ? null : result.message);
          if (result.ok && result.added) setPulse((p) => p + 1);
        }}
        style={{ width: size, height: size }}
        className={`relative z-10 inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-150 ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
      >
        <span key={pulse} className={`flex ${pulse ? "anim-bump" : ""}`}>
          <Icon name="bookmark" size={Math.round(size * 0.6)} filled={on} />
        </span>
      </button>
      {error && (
        <span role="alert" className="relative z-20 text-[13px] text-hot">
          {error}
        </span>
      )}
    </>
  );
}

export type Credit = {
  publishers: Array<{ name: string; url: string }>;
  license: { name: string; url: string | null } | null;
  notice: string | null;
  legalUrl: string | null;
};

/** The source credit line; `full` adds the licence, notice and legal page under the text. */
export function Attribution({
  value,
  full = false,
  publishers = true,
  words,
}: {
  value: Credit | null;
  full?: boolean;
  publishers?: boolean;
  words: ItemWords;
}) {
  if (!value) return null;
  const extra = full && (value.license || value.notice || value.legalUrl);
  if (!publishers && !extra) return null;
  return (
    <div className="relative z-10 my-2 text-[13px] leading-relaxed text-ink-3">
      {publishers && value.publishers.length > 0 && (
        <p>
          {words.credit}
          {value.publishers.map((publisher, i) => (
            <span key={`${publisher.url}:${publisher.name}`}>
              {i > 0 ? words.listComma : ""}
              <a href={publisher.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                {publisher.name}
              </a>
            </span>
          ))}
        </p>
      )}
      {full && (
        <>
          {value.license && (
            <p>
              {words.license}
              {value.license.url ? (
                <a href={value.license.url} target="_blank" rel="noopener noreferrer" className="text-accent">
                  {value.license.name}
                </a>
              ) : (
                value.license.name
              )}
            </p>
          )}
          {value.notice && <p>{value.notice}</p>}
          {value.legalUrl && (
            <a href={value.legalUrl} target="_blank" rel="noopener noreferrer" className="text-accent">
              {words.legalInfo}
            </a>
          )}
        </>
      )}
    </div>
  );
}

/** Under every body: whose text it is, where the original is, how to read the AI translation (TASK-0569). */
export function BodyNotice({
  source,
  author,
  original,
  chineseOriginal,
  words,
}: {
  source: string;
  author: string | null;
  original: string;
  chineseOriginal: boolean;
  words: ItemWords;
}) {
  return (
    <aside
      data-body-notice=""
      aria-label={words.bodyNoticeLabel}
      className="mt-8 rounded-control border border-line px-4 py-3 text-[13.5px] leading-relaxed text-ink-3"
    >
      <p className="break-words">
        {words.sourceColon}
        <span className="text-ink-2">{source}</span>
        {author ? (
          <>
            {" · "}
            {words.authorColon}
            <span className="text-ink-2">{author}</span>
          </>
        ) : null}
        {" · "}
        <a href={original} target="_blank" rel="noopener noreferrer" className="text-accent">
          {words.viewOriginal}
        </a>
      </p>
      <p className="mt-1">{chineseOriginal ? words.copyrightOriginal : words.copyrightTranslated}</p>
    </aside>
  );
}

/** Where the text appears once the browser has read it; without scripts the reader is told how to read it. */
export function BodyPending({ state, original, onRetry, words }: { state: BodyState; original: string; onRetry: () => void; words: ItemWords }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div data-body-pending={state} className="rounded-control bg-bg-sunk px-4 py-3 text-[14.5px] leading-relaxed text-ink-3">
      <noscript>
        <p>
          {words.openInBrowser}{" "}
          <a href={original} target="_blank" rel="noopener noreferrer" className="text-accent">
            {words.openSourceOriginal}
          </a>
        </p>
      </noscript>
      {state === "failed" ? (
        <p role="status">
          {words.bodyFailed}{" "}
          <button type="button" onClick={onRetry} className="text-accent">
            {words.retry}
          </button>
          {" · "}
          <a href={original} target="_blank" rel="noopener noreferrer" className="text-accent">
            {words.openSourceOriginal}
          </a>
        </p>
      ) : (
        mounted && (
          <p data-body-loading="" aria-live="polite">
            {words.bodyLoading}
          </p>
        )
      )}
    </div>
  );
}

/** A 2px accent line across the top that follows long bodies. */
export function ReadingProgress() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (ref.current) ref.current.style.transform = `scaleX(${max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0})`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="fixed inset-x-0 top-0 z-50 h-[2px] origin-left scale-x-0 bg-accent transition-transform duration-150 ease-out"
    />
  );
}

/**
 * The 中文/原文 switch over the body: the site's pill track (app/components/ui/Tabs.tsx PillTabs, size xs) with the
 * chosen option's thumb in place. Each option is an address of its own, so it works without scripts.
 */
export function LanguageSwitch({ label, active, options }: { label: string; active: string; options: Array<{ key: string; label: string; to: string }> }) {
  return (
    <div className="flex max-w-full items-center gap-1">
      <div className="scrollbar-none min-w-0 max-w-full overflow-x-auto">
        <nav
          data-pill-track=""
          aria-label={label}
          className="inline-flex w-max gap-0.5 rounded-full bg-bg-sunk p-[3px] ring-1 ring-inset ring-line-soft dark:bg-bg-muted/60"
        >
          {options.map((option) => {
            const on = option.key === active;
            return (
              <Link
                key={option.key}
                to={option.to}
                replace
                preventScrollReset
                prefetch="intent"
                aria-current={on ? "page" : undefined}
                className={`relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-offset-1 transition-colors duration-150 active:scale-[0.98] h-7 px-3 text-[12.5px] ${on ? "text-ink" : "text-ink-3 hover:text-ink"}`}
              >
                {on && <span className="absolute inset-0 rounded-full bg-surface shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised" />}
                <span className="relative inline-flex items-center gap-1">{option.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
