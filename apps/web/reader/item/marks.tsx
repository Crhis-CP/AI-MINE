// A report's marks, on its card in a list as on its own page: that it was picked, its score, whom it is owed to.
import { fill } from "../i18n/locale.ts";
import type { CardWords } from "./card-words.ts";

/** The "精选" mark on a report. */
export function SelectedBadge({ words }: { words: CardWords }) {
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
export function ScoreLabel({ score, words, compact = false }: { score: number | null; words: CardWords; compact?: boolean }) {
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

export const OUT = { target: "_blank", rel: "noopener noreferrer", className: "text-accent hover:underline" } as const;

/** The source credit line. */
export function Attribution({ value, publishers = true, words }: { value: Credit | null; publishers?: boolean; words: CardWords }) {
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
