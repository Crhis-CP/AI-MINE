// How the reports of one story are told apart and put in line: which are copies of each other, which one speaks for a development.
import { originalPostAdmissionCondition } from "./items.ts";
import { sql, type Db } from "../db.ts";
import { TITLE_KEY_MIN_CHARS, titleKey } from "../events/relate.ts";
import { beijingDate } from "@amp/contracts/time";

/** The fact a report is listed under when it is linked to several: its primary fact, then a report link, then the oldest fact. */
export const listedFact = () => sql`(fa.role = 'primary') DESC, (fa.role = 'report') DESC, f.id`;

/** What the copy rule needs of a report: when it appeared, its headlines and whether it is the official copy. */
export interface CopyCandidate {
  id: string;
  at: Date;
  title: string;
  original_title: string | null;
  first_party: boolean;
}

/**
 * Copies of one report: a wire copy, a reprint, the same article stored twice under another address. They carry
 * the same headline (the source's own, else ours) on the same Beijing day, the exact-duplicate rule grouping uses
 * (events/relate.ts certainDuplicate); headlines too short to tell reports apart never tie. Each group lists the
 * copy to keep first: an official one, then the earliest. Every reader list that shows reports uses this.
 */
export function copyGroups<R extends CopyCandidate>(rows: R[]): R[][] {
  const itemOf = (r: R) => {
    const key = titleKey(r.original_title || r.title);
    return [...key].length >= TITLE_KEY_MIN_CHARS ? `${beijingDate(r.at)}|${key}` : `report:${r.id}`;
  };
  const items = new Map<string, R[]>();
  for (const r of rows) items.set(itemOf(r), [...(items.get(itemOf(r)) ?? []), r]);
  return [...items.values()].map((copies) =>
    [...copies].sort((a, b) => Number(b.first_party) - Number(a.first_party) || a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id)),
  );
}

/** One row per report, copies folded (copyGroups), in the order given. */
export function foldCopies<R extends CopyCandidate>(rows: R[]): R[] {
  const kept = new Set(copyGroups(rows).map((copies) => copies[0]!));
  return rows.filter((r) => kept.has(r));
}

/** What a story's line needs of each report: its fact as well, and when the site first had it public (null before that was kept). */
export interface LineReport extends CopyCandidate {
  fact_id: number;
  first_public_at: Date | null;
}

/**
 * A story's line of developments, the same on the story page and on feed cards. Copies of one report
 * (copyGroups) are one item, kept once. Facts that carry copies of one item are one development, named by the
 * fact of its earliest report. Developments run oldest first by first report; on the same instant the fact
 * founded later is the later step.
 */
export function storyLine<R extends LineReport>(rows: R[]) {
  const items = copyGroups(rows);
  const joined = new Map<number, number>();
  const root = (fact: number): number => {
    const up = joined.get(fact);
    if (up === undefined || up === fact) return fact;
    const top = root(up);
    joined.set(fact, top);
    return top;
  };
  for (const copies of items)
    for (const copy of copies.slice(1)) {
      const a = root(copies[0]!.fact_id),
        b = root(copy.fact_id);
      if (a !== b) joined.set(Math.max(a, b), Math.min(a, b));
    }
  const kept = items.map((copies) => copies[0]!);
  const earliest = new Map<number, R>();
  for (const r of kept) {
    const set = root(r.fact_id),
      seen = earliest.get(set);
    if (!seen || r.at < seen.at || (r.at.getTime() === seen.at.getTime() && r.fact_id < seen.fact_id)) earliest.set(set, r);
  }
  const developmentFact = (fact: number) => earliest.get(root(fact))!.fact_id;
  const members = new Map<number, R[]>();
  for (const r of kept) members.set(developmentFact(r.fact_id), [...(members.get(developmentFact(r.fact_id)) ?? []), r]);
  // A copy folded away counts here: it may be the one the site had first.
  const carried = Map.groupBy(rows, (r) => developmentFact(r.fact_id));
  const firstPublic = (reports: R[]) =>
    reports.some((r) => r.first_public_at === null) ? null : new Date(Math.min(...reports.map((r) => r.first_public_at!.getTime())));
  const developments = [...members]
    .map(([factId, reports]) => ({
      factId,
      members: reports,
      first: new Date(Math.min(...reports.map((r) => r.at.getTime()))),
      firstPublic: firstPublic(carried.get(factId)!),
    }))
    .sort((a, b) => a.first.getTime() - b.first.getTime() || a.factId - b.factId);
  const index = new Map(developments.map((d, i) => [d.factId, i]));
  return {
    /** Oldest first; members are the kept copies. `firstPublic`: when the site first had any report of it, null where it had one before it kept that time. */
    developments,
    /** Every listed report, kept or folded, to the index of its development. */
    developmentOf: new Map(rows.map((r) => [r.id, index.get(developmentFact(r.fact_id))!])),
    /** Every fact with a listed report to the index of its development. */
    developmentOfFact: new Map(rows.map((r) => [r.fact_id, index.get(developmentFact(r.fact_id))!])),
  };
}

/**
 * What readers see as a development's title. A fact's title was written from one of its reports and is not rewritten when
 * that report is withdrawn or loses its original-post grant, so a story touched by either (`guarded`) names each
 * development after its earliest report that is still public. Story page, hot list and feed cards all read titles here.
 */
export function developmentTitle(factTitle: string, members: { title: string; at: Date }[], guarded: boolean) {
  if (!guarded) return factTitle;
  return [...members].sort((a, b) => a.at.getTime() - b.at.getTime())[0]?.title ?? "";
}

/** Each story's listed reports for the feed's progress line, chosen as on the story page (storyReports). */
export async function readStoryReportLines(storyIds: number[], now: Date, db: Db = sql) {
  if (!storyIds.length) return [];
  return db<
    (LineReport & {
      story_id: number;
      fact_public_id: string;
      fact_title: string;
      occurred_at: Date | null;
      is_original_post: boolean;
      url: string;
      source_id: string;
      source_name: string;
    })[]
  >`
    SELECT DISTINCT ON (f.story_id, p.article_id) f.story_id, p.article_id AS id, f.id AS fact_id, f.public_id AS fact_public_id, f.title AS fact_title, f.occurred_at, p.title, p.original_title,
      p.first_party, coalesce(p.published_at, p.discovered_at) AS at, p.first_public_at, p.is_original_post, p.url, s.id AS source_id, s.name AS source_name
    FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE f.story_id = ANY(${storyIds}::bigint[]) AND p.visibility = 'public' AND ${originalPostAdmissionCondition()}
      AND s.participation_mode = 'editorial' AND (NOT p.selected OR p.visible_after <= ${now})
    ORDER BY f.story_id, p.article_id, ${listedFact()}`;
}
