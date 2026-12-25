// Which full-text translations start now and which wait (TASK-0569, Owner 2026-11-07, DEC-78补充·新闻原文全文与中文译文).
// Pure: no database or network; only offPeakWait reads the clock.
import { offPeakWait } from "../providers/peak-hours.ts";

/**
 * An item found within this many days is fresh: its translation and English copy never wait, and the repair looks at
 * it even when it is not selected. A source being republished never queues its whole history for paid work at once.
 */
export const LIVE_TRANSLATION_DAYS = 2;
/** A reader who opens an item found within this many days gets it translated (TASK-0769). */
export const DEMAND_TRANSLATION_DAYS = 90;

const DAY = 86_400_000;
/** Queue priorities: higher runs first. Selected items keep the live analysis priority; the rest wait behind them. */
const PRIORITY = { selected: 0, later: -2 } as const;

/** True when a public item is fresh enough for the live pipeline to work on it on its own. */
export function liveTranslationWindow(discoveredAt: Date, now: Date): boolean {
  return now.getTime() - discoveredAt.getTime() <= LIVE_TRANSLATION_DAYS * DAY;
}

/** Queue options for the body translation of a selected item: at once. */
export function translationJobOptions(articleId: string) {
  return { singletonKey: articleId, priority: PRIORITY.selected };
}

/**
 * Translations readers asked for: one job per item per clock hour (pg-boss throttles by slot, so two jobs can be a
 * minute apart across the hour, never more than two in any 60 minutes). An item the worker refuses is not asked again
 * each minute.
 */
export const DEMAND_TRANSLATION_SLOT_SECONDS = 3600;

/**
 * Queue options for a translation a reader asked for by opening the item (TASK-0769): at the selected priority, at
 * once, under a key of its own, so a backlog job waiting for the off-peak start does not hold it back. A second job for
 * the same item finds the translation begun or done and pays for nothing twice (saved segments and receipts).
 */
export function demandTranslationJobOptions(articleId: string) {
  return { singletonKey: `demand:${articleId}`, singletonSeconds: DEMAND_TRANSLATION_SLOT_SECONDS, priority: PRIORITY.selected };
}

/**
 * The worker judges when it takes a job and before every paid segment (TASK-0579, Codex review #362): an item that does
 * not go ahead at that moment waits for the next off-peak start (half price; TASK-0676). `ahead` is freshItem
 * (jobs/content.ts): an item found within the live window, selected or not. An item that ages out of the live window
 * mid-body continues as backlog.
 */
export function translationPeakWait(ahead: boolean, at?: Date): Date | null {
  return ahead ? null : offPeakWait(at);
}

/**
 * Queue options for the job that takes over from one that waited (same payload, same queue). The key carries the
 * off-peak start, so it never equals the running job's key: that one was either queued under `<id>` or under an
 * earlier off-peak start, which has passed. Jobs waiting for the same start collapse into one; a repair duplicate is
 * harmless, as it finds the translation complete and makes no model call.
 */
export function translationDeferralOptions(articleId: string, until: Date) {
  return { singletonKey: `later:${articleId}:off-peak:${until.toISOString()}`, priority: PRIORITY.later, startAfter: until };
}

/**
 * Queue options for a fresh item's English title and summary (TASK-0595): the same queue and priorities as body
 * translation, under keys of their own so the two never collapse into one job.
 */
export function englishCopyJobOptions(articleId: string, selected: boolean) {
  return selected ? { singletonKey: `en:${articleId}`, priority: PRIORITY.selected } : { singletonKey: `en-later:${articleId}`, priority: PRIORITY.later };
}

/** The job that takes over from an English-copy job that waited (see translationDeferralOptions). */
export function englishCopyDeferralOptions(articleId: string, until: Date) {
  return { singletonKey: `en-later:${articleId}:off-peak:${until.toISOString()}`, priority: PRIORITY.later, startAfter: until };
}
