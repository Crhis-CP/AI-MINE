// The heat rule's window and half-life, shared by the hot ranking (hot.ts) and its hourly charts (participation-read.ts),
// so a chart's last hour is the board's heat. A module of its own: the two import each other's neighbours (TASK-0930).
/**
 * 72 hours every day (Owner 2026-11-13, TASK-0642: “周一到周日全部同时的”; until then 48 hours, 72 only on Beijing Saturday
 * to Monday, TASK-0599). The half-life stays 24 hours, so older reports still count for less.
 */
export const HEAT_WINDOW_HOURS = 72;
export const HEAT_HALF_LIFE_HOURS = 24;

const DAY = 86_400_000;
/** How much earlier than the window evidence is read, so a date-only report retimed into the window is not missed. */
export const HEAT_RETIME_MARGIN_MS = DAY;

/**
 * When a report counts for heat (TASK-0932). A source that gives only a date is stored at that day's first moment
 * (00:00 Beijing), so a report published in the afternoon entered the ranking already half a day old and every such
 * report jumped the charts at midnight. For heat it counts from when collection first saw it, kept within that day.
 * Pages still show only the date (rule 12): this is the ranking's clock, never a displayed time.
 */
export function heatTime(observedAt: Date, dateOnly: boolean, discoveredAt: Date | null | undefined): Date {
  if (!dateOnly || !discoveredAt) return observedAt;
  return new Date(Math.min(Math.max(discoveredAt.getTime(), observedAt.getTime()), observedAt.getTime() + DAY - 1));
}
