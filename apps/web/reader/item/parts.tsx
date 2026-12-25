// The reading page's building blocks (TASK-0901): its columns, the marks of a report, what stands for the text until it is
// there, and the way from one language to the other.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { THUMB } from "../feed/ui.tsx";
import { fill } from "../i18n/locale.ts";
import { useAskedPath } from "../lib/asked.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { IntentLink } from "../parts/link.tsx";
import { Glide, Settle } from "../parts/motion.tsx";
import type { BodyState } from "./body.ts";
import { holdPlaceAgain } from "./place.ts";
import type { ItemWords } from "./words.ts";

/**
 * Long reads: the text in a column of at most 760px; from 2xl a rail on each side (the piece's facts left, notes
 * right), from lg only the right rail beside the column; phones read one column. What can be done with the piece stands
 * at the head of the right rail, outside what scrolls in it, so its menu is never cut off.
 */
export function ArticleLayout({ children, left, head, right }: { children: ReactNode; left?: ReactNode; head?: ReactNode; right?: ReactNode }) {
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
        <div className="sticky top-6 z-10 ml-auto max-w-[260px]">
          {head}
          <div ref={rightRail} className={`scrollbar-thin mt-6 max-h-[calc(100dvh-11rem)] space-y-8 overflow-y-auto ${rightScroll}`}>
            {right}
          </div>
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
      <h2 className="text-[13px] font-semibold leading-[18px] text-ink-3">{title}</h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

/** The "精选" mark on a report. */
export function SelectedBadge({ words }: { words: ItemWords }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-amber-soft px-2 text-[13px] font-medium leading-none text-amber-ink">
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
      className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[13px] leading-none ring-1 ring-inset ${tier.className}`}
    >
      {!compact && (
        <>
          <span className="font-medium opacity-80">{words.aiScore}</span>
          <span className="h-2.5 w-px bg-current opacity-25" aria-hidden="true" />
        </>
      )}
      <span className="mono font-bold tabular-nums">{text}</span>
    </span>
  );
}

export type Credit = {
  publishers: Array<{ name: string; url: string }>;
  license: { name: string; url: string | null } | null;
  notice: string | null;
  legalUrl: string | null;
};

const OUT = { target: "_blank", rel: "noopener noreferrer", className: "text-accent hover:underline" } as const;

/** The source credit line. */
export function Attribution({ value, publishers = true, words }: { value: Credit | null; publishers?: boolean; words: ItemWords }) {
  if (!publishers || !value?.publishers.length) return null;
  return (
    <p className="relative z-10 my-2 text-[13px] leading-[22px] text-ink-3">
      {words.credit}
      {value.publishers.map((publisher, i) => (
        <span key={`${publisher.url}:${publisher.name}`}>
          {i > 0 ? words.listComma : ""}
          <a href={publisher.url} {...OUT}>
            {publisher.name}
          </a>
        </span>
      ))}
    </p>
  );
}

/** What the source asks to be said with its text: the licence, its own notice, its legal page. */
export function Licence({ value: { license, notice, legalUrl }, words }: { value: Credit; words: ItemWords }) {
  return (
    <>
      {license && (
        <p>
          {words.license}
          {license.url ? (
            <a href={license.url} {...OUT}>
              {license.name}
            </a>
          ) : (
            license.name
          )}
        </p>
      )}
      {notice && <p>{notice}</p>}
      {legalUrl && (
        <p>
          <a href={legalUrl} {...OUT}>
            {words.legalInfo}
          </a>
        </p>
      )}
    </>
  );
}

const LINES = ["w-full", "w-[96%]", "w-full", "w-[58%]"];
/**
 * Holds the text's place until the browser has read it, a screen of it, so that what comes after is not seen first, but
 * a few lines where it is `brief`; without scripts it says how to read it.
 */
export function BodyPending({
  state,
  busy,
  brief,
  original,
  onRetry,
  words,
}: {
  state: BodyState;
  busy: boolean;
  brief: boolean;
  original: string;
  onRetry: () => void;
  words: ItemWords;
}) {
  const failed = state === "failed";
  const out = (
    <a href={original} target="_blank" rel="noopener noreferrer" className={TEXT_BUTTON}>
      {words.openOriginal}
    </a>
  );
  return (
    <Settle id={failed ? 1 : 0}>
      <div data-body-pending={state} role="status" className="text-[15px] leading-[22px] text-ink-3">
        <noscript>
          <p>{words.openInBrowser}</p>
          {out}
        </noscript>
        {failed ? (
          <>
            <p>{words.bodyFailed}</p>
            <div className="flex gap-x-5">
              <button type="button" onClick={onRetry} data-waiting={busy} className={`${TEXT_BUTTON} waiting`}>
                {words.retry}
              </button>
              {out}
            </div>
          </>
        ) : (
          <div ref={holdPlaceAgain} className={`noscript:hidden ${brief ? "" : "min-h-dvh"}`}>
            <span className="sr-only">{words.bodyLoading}</span>
            {/* Nothing to see where the text is there almost at once. */}
            <div aria-hidden="true" className="fade-in max-w-[684px] space-y-7 pt-1.5" style={{ animationDelay: "200ms" }}>
              {[0, 1, 2, 3].slice(brief ? 3 : 0).map((part) => (
                <div key={part} className="space-y-3.5">
                  {LINES.slice(brief ? 2 : 0).map((width, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: lines of nothing.
                    <div key={i} className={`skeleton h-4 ${width}`} />
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Settle>
  );
}

/** How far a long text has been read, as a thin line across the top. `of` names the text. */
export function ReadingProgress({ of }: { of: string }) {
  const line = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another text is measured anew.
  useEffect(() => {
    const text = document.querySelector("#article-body .prose");
    if (!text) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const { bottom, height } = text.getBoundingClientRect();
      const room = window.innerHeight;
      const read = height < 2 * room ? 0 : window.scrollY / (window.scrollY + bottom - room);
      if (line.current) line.current.style.transform = `scaleX(${bottom <= room && read ? 1 : read})`;
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(update);
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resized = new ResizeObserver(schedule);
    resized.observe(text);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [of]);
  return (
    <div
      ref={line}
      aria-hidden="true"
      style={{ transform: "scaleX(0)" }}
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 origin-left bg-accent"
    />
  );
}

/** From one language of the text to the other. Each is an address of its own, so it works without scripts; `onPress` reads ahead. */
export function LanguageSwitch({
  label,
  active,
  options,
}: {
  label: string;
  active: string;
  options: Array<{ key: string; label: string; to: string; onPress?: () => void }>;
}) {
  const path = useAskedPath();
  const chosen = options.find((option) => option.to === path)?.key ?? active;
  return (
    <nav data-glide-track="" aria-label={label} className="relative inline-flex shrink-0 rounded-full bg-bg-sunk p-[3px]">
      {options.map((option) => {
        const on = option.key === chosen;
        return (
          <IntentLink
            key={option.key}
            to={option.to}
            replace
            preventScrollReset
            onPointerDown={option.onPress}
            aria-current={on ? "page" : undefined}
            className={`press relative flex h-11 items-center whitespace-nowrap rounded-full px-4 text-[15px] lg:h-9 ${on ? "font-semibold text-ink" : "text-ink-3 hover:text-ink"}`}
          >
            {on && <Glide id="reading" className={`${THUMB} inset-0`} />}
            <span className="relative z-[1]">{option.label}</span>
          </IntentLink>
        );
      })}
    </nav>
  );
}
