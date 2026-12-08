// 本周重要法规 (TASK-0924): which documents belong to one ISO week and in what order the policy home lists them. Pure:
// the list read (read.ts) applies it to the current public snapshot, and the weekly report keeps the same membership.
import type { z } from "zod";
import type { PolicyCard } from "@amp/contracts/http/public";
import { beijingDate, isoWeekRange } from "@amp/contracts/time";

type Card = z.infer<typeof PolicyCard>;

/** The publication date lists and date filters use: the sorting date, else the publication date. */
export const policyListDate = (card: Card) => card.sort_time?.local_date ?? card.published_time.local_date ?? null;

/**
 * The calendar day a document's publication or change falls on for the weekly calendar, by the weekly report's rule
 * (publication/policy-report-plan.ts dayOf): a date-only source keeps its own date; a source time with a clock is read
 * on the Beijing calendar (AGENTS.md 12), so a Sunday-night change in Buenos Aires belongs to Monday's week; a
 * conditional, unknown or other kind of date places nothing.
 */
export function policyWeekDay(card: Card): string | null {
  const time = card.sort_time ?? card.published_time;
  if (time.condition_text || time.precision === "unknown" || !["published", "updated", "formally_published"].includes(time.meaning)) return null;
  return time.precision === "date" ? time.local_date : time.utc ? beijingDate(time.utc) : null;
}

/**
 * Published in the week (Beijing calendar), or first made public in the week with an earlier or unknown publication
 * date: what a reader had not seen before that week. The weekly report (publication/policy-report-plan.ts) labels the
 * same two cases period_change and backfill / source_date_unknown. An imported document's first public time is not
 * known (first_public_basis "unknown"), so only its publication date places it.
 */
export function inPolicyWeek(card: Card, week: string): boolean {
  const range = isoWeekRange(week);
  if (!range) return false;
  const day = policyWeekDay(card);
  if (day && day >= range.start && day <= range.end) return true;
  if (card.first_public_basis !== "live" || !card.first_public_at.utc) return false;
  const shown = beijingDate(card.first_public_at.utc);
  return shown >= range.start && shown <= range.end && (!day || day < range.start);
}

const NATURE_ORDER: Partial<Record<Card["nature"]["code"], number>> = { law: 3, regulation: 2, amendment: 2, treaty: 2 };

/**
 * Order of importance, higher first. The AI triage's importance (1–5, TASK-0921) counts ten per step. A document not
 * judged yet (triage off, not run, or uncertain) sits between importance 3 and 2, ordered by a program rule only:
 * national and international before provincial, then law before regulation before the rest. That rule only orders the
 * list; the page never labels a document important without the AI's judgement.
 */
export function importanceRank(card: Card): number {
  if (card.importance) return card.importance * 10;
  const national = card.jurisdictions.some((j) => j.kind !== "subdivision") ? 4 : 0;
  return 21 + national + (NATURE_ORDER[card.nature.code] ?? 1);
}
