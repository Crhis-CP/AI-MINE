// What the list of saved articles (TASK-0944) works out before it draws: the saved references by kind and by when they
// were saved, and the line each kind of content shows. The references themselves stay in this browser
// (app/lib/local-state.ts); nothing here stores a title or any other content. Saved events are the tracking board's.
import type { LocalStarredItem } from "../../app/lib/local-state.ts";

export type Kind = Exclude<LocalStarredItem["type"], "story">;
export type Saved = LocalStarredItem & { type: Kind };
/** The saved references this list shows: all but the events. */
export const savedArticles = (refs: readonly LocalStarredItem[]) => refs.filter((ref): ref is Saved => ref.type !== "story");
/** The kinds in the order the page names them: news, regulations. */
export const KINDS = ["item", "policy"] as const satisfies readonly Kind[];
export const keyOf = (ref: Pick<Saved, "type" | "id">) => `${ref.type}:${ref.id}`;

export function kindCounts(refs: readonly Saved[]): Record<Kind, number> {
  const counts: Record<Kind, number> = { item: 0, policy: 0 };
  for (const ref of refs) counts[ref.type]++;
  return counts;
}

/** The kind an address names (?k=), or null for both of them and for anything else. */
export function kindOf(value: string | null): Kind | null {
  return (KINDS as readonly string[]).includes(value ?? "") ? (value as Kind) : null;
}

export type Period = "today" | "week" | "earlier";
export const PERIODS = ["today", "week", "earlier"] as const satisfies readonly Period[];

/**
 * When something was saved, by the reader's own calendar: today, the six days before it, or earlier. A time ahead of
 * this device's clock (saved on another device and imported) counts as today; a time that cannot be read, as earlier.
 */
export function periodOf(savedAt: string, now: Date): Period {
  const at = Date.parse(savedAt);
  if (!Number.isFinite(at)) return "earlier";
  if (at >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) return "today";
  return at >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime() ? "week" : "earlier";
}

/** The references newest first, in the periods that have any. References saved at the same moment keep their order. */
export function groupSaved(refs: readonly Saved[], now: Date): Array<{ period: Period; refs: Saved[] }> {
  const time = (ref: Saved) => Date.parse(ref.savedAt) || 0;
  const sorted = [...refs].sort((a, b) => time(b) - time(a));
  return PERIODS.map((period) => ({ period, refs: sorted.filter((ref) => periodOf(ref.savedAt, now) === period) })).filter((group) => group.refs.length > 0);
}

/** Identifiers in groups of at most `size`: the saved-items read takes a hundred at a time. */
export function batches<T>(values: readonly T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < values.length; at += size) out.push(values.slice(at, at + size));
  return out;
}

const PART = /\s*(?:[-–—]\s*)?\(?\s*P(?:arte?)?\.?\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\)?\s*$/i;
/**
 * A regulation's title to read: its Chinese title when it has one, else the official title, without the part marker
 * of a document published in parts. The same reading as the policy pages' (modules/policy/web/features/reader.ts
 * policyTitle), carried here because the reader may not import a module.
 */
export function policyName(policy: { title: string; original_title: string; instrument_number: string | null }): string {
  const untitled = !policy.title.trim() || (!!policy.instrument_number && policy.title === `文书 ${policy.instrument_number}`);
  const main = untitled ? policy.original_title : policy.title;
  const marker = PART.exec(main);
  return marker ? main.slice(0, marker.index).trim() || main : main;
}

/** A source's own name, without the section after it (“矿业报 · 要闻”, “Infobae—矿业专题”), as the About page names sources. */
export const sourceName = (name: string) => name.split(/ · |·|—|｜|\|/)[0]!.trim() || name;

/** The backup file's name, dated by the device's UTC day as the old page names it. */
export const backupName = (now: Date) => `aimine-local-data-${now.toISOString().slice(0, 10)}.json`;

/**
 * How much of the ring is drawn for `count` of `limit`: the stroke offset on a circle of the given circumference.
 * Nothing saved draws nothing; anything saved draws at least a visible sliver; over the limit draws the whole ring.
 */
export function ringOffset(count: number, limit: number, circumference: number): number {
  const share = count <= 0 ? 0 : Math.min(1, Math.max(count / limit, 0.03));
  return circumference * (1 - share);
}
