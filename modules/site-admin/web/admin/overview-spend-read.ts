// 运维总览 · 模型花费 (TASK-1000): the sums the card shows, kept apart from the page so they are tested on their own.
import type { OpsOverview } from "@amp/contracts/http/private";

type Day = NonNullable<OpsOverview["model_spend"]>[number]["days"][number];
const cents = (n: number) => Math.round(n * 100) / 100;

/** Below this gap between what the provider charged and what we recorded, the two agree; above it the day is marked. */
export const AGREE_SHARE = 0.05;
/** Small days are compared in yuan, not share: ¥0.20 apart on a ¥1 day is rounding, not a missing call. */
export const AGREE_YUAN = 0.3;

/** Whether one day's two figures agree; null when the provider's figure is missing or the day is not over and complete. */
export function agrees(d: Day): boolean | null {
  if (!d.platform?.complete) return null;
  const gap = Math.abs(d.platform.spent - d.ledger.spent);
  return gap <= AGREE_YUAN || gap <= AGREE_SHARE * Math.max(d.platform.spent, d.ledger.spent);
}

/** Share of input tokens served from the provider's cache; null without any input reported. */
export function hitRate(days: Day[]): number | null {
  const hit = days.reduce((s, d) => s + d.ledger.cache_hit_tokens, 0);
  const all = hit + days.reduce((s, d) => s + d.ledger.cache_miss_tokens, 0);
  return all ? hit / all : null;
}

export interface SpendSummary {
  today: Day | null;
  /** The seven days before today: what the provider charged (null when any of them has no figure), and what we recorded. */
  week: { platform: number | null; complete: boolean; ledger: number; calls: number; hit_rate: number | null };
}
export function spendSummary(days: Day[], today: string): SpendSummary {
  const week = days.filter((d) => d.day < today).slice(-7);
  const platform = week.length === 7 && week.every((d) => d.platform) ? cents(week.reduce((s, d) => s + d.platform!.spent, 0)) : null;
  return {
    today: days.find((d) => d.day === today) ?? null,
    week: {
      platform,
      complete: platform !== null && week.every((d) => d.platform!.complete),
      ledger: cents(week.reduce((s, d) => s + d.ledger.spent, 0)),
      calls: week.reduce((s, d) => s + d.ledger.calls, 0),
      hit_rate: hitRate(week),
    },
  };
}
