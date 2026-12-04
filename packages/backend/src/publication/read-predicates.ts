import { sql } from "../db.ts";
import type { TextMatchValues, SearchScoreValues } from "./mentions.ts";

/**
 * Every column these predicates read (publications.search_text, pool_search.direct and pool_search.body) is stored
 * lower-cased (publish.ts). PostgreSQL's ILIKE lowers both the text and the pattern and then compares, so on lower-case
 * text it equals LIKE against the lower-cased pattern, lowered here by PostgreSQL itself. LIKE skips lowering every
 * stored text on every read: about four times cheaper on titles and summaries, fourteen times on article bodies.
 */
function lowered(patterns: string[]) {
  return sql`ARRAY(SELECT lower(pattern) FROM unnest(${patterns}::text[]) AS lowered(pattern))`;
}

/** Custom plans fold the bound guard flag, preserving direct trigram scans when no guarded character exists. */
export function publicationTextMatches(values: TextMatchValues) {
  return sql`(CASE WHEN ${values.hasGuards} THEN (
    p.search_text LIKE ANY(${lowered(values.likes)}) OR p.search_text ~* ANY(${values.latin}::text[])
    OR CASE WHEN p.search_text IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[]) AS guards(removal,pattern)
      WHERE regexp_replace(p.search_text,guards.removal,'','gi') LIKE lower(guards.pattern)) END)
    ELSE p.search_text LIKE ANY(${lowered(values.likes)}) OR p.search_text ~* ANY(${values.latin}::text[]) END)`;
}
export function bodyTextMatches(values: TextMatchValues) {
  return sql`(CASE WHEN ${values.hasGuards} THEN (
    ps.body LIKE ANY(${lowered(values.likes)}) OR ps.body ~* ANY(${values.latin}::text[])
    OR CASE WHEN ps.body IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[]) AS guards(removal,pattern)
      WHERE regexp_replace(ps.body,guards.removal,'','gi') LIKE lower(guards.pattern)) END)
    ELSE ps.body LIKE ANY(${lowered(values.likes)}) OR ps.body ~* ANY(${values.latin}::text[]) END)`;
}

/** Plain Latin body queries start at a word; named mining entities retain their alias rules. */
export function publicBodyTextMatches(values: TextMatchValues) {
  return sql`${bodyTextMatches(values)} AND (${values.bodyPrefix}::text IS NULL OR ps.body ~* ${values.bodyPrefix})`;
}

export function poolDirectTextMatches(values: TextMatchValues) {
  return sql`(CASE WHEN ${values.hasGuards} THEN (
    ps.direct LIKE ANY(${lowered(values.likes)}) OR ps.direct ~* ANY(${values.latin}::text[])
    OR CASE WHEN ps.direct IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[]) AS guards(removal,pattern)
      WHERE regexp_replace(ps.direct,guards.removal,'','gi') LIKE lower(guards.pattern)) END)
    ELSE ps.direct LIKE ANY(${lowered(values.likes)}) OR ps.direct ~* ANY(${values.latin}::text[]) END)`;
}
export function searchPartScore(values: SearchScoreValues) {
  return sql`(CASE WHEN ps.direct LIKE ${values.term0} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term0} THEN 1 ELSE 0 END)
    + (CASE WHEN ps.direct LIKE ${values.term1} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term1} THEN 1 ELSE 0 END)
    + (CASE WHEN ps.direct LIKE ${values.term2} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term2} THEN 1 ELSE 0 END)
    + (CASE WHEN ps.direct LIKE ${values.term3} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term3} THEN 1 ELSE 0 END)
    + (CASE WHEN ps.direct LIKE ${values.term4} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term4} THEN 1 ELSE 0 END)
    + (CASE WHEN ps.direct LIKE ${values.term5} THEN 3 ELSE 0 END) + (CASE WHEN ps.body LIKE ${values.term5} THEN 1 ELSE 0 END)`;
}
export function searchTitleScore(values: SearchScoreValues) {
  return sql`(CASE WHEN lower(p.title) LIKE ${values.term0} THEN 6 ELSE 0 END)
    + (CASE WHEN lower(p.title) LIKE ${values.term1} THEN 6 ELSE 0 END)
    + (CASE WHEN lower(p.title) LIKE ${values.term2} THEN 6 ELSE 0 END)
    + (CASE WHEN lower(p.title) LIKE ${values.term3} THEN 6 ELSE 0 END)
    + (CASE WHEN lower(p.title) LIKE ${values.term4} THEN 6 ELSE 0 END)
    + (CASE WHEN lower(p.title) LIKE ${values.term5} THEN 6 ELSE 0 END)`;
}

/** Match the parent's search mode without multiplying SQL branches for each search term. */
export function reportSearchTextMatches(values: TextMatchValues, relevance: boolean) {
  return sql`EXISTS (SELECT 1 FROM unnest(CASE WHEN ${relevance} THEN ARRAY[ps.direct,ps.body] ELSE ARRAY[p.search_text] END) AS reading_text(value)
    WHERE CASE WHEN ${values.hasGuards} THEN (
      value LIKE ANY(${lowered(values.likes)}) OR value ~* ANY(${values.latin}::text[])
      OR CASE WHEN value IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[]) AS guards(removal,pattern)
        WHERE regexp_replace(value,guards.removal,'','gi') LIKE lower(guards.pattern)) END)
      ELSE value LIKE ANY(${lowered(values.likes)}) OR value ~* ANY(${values.latin}::text[]) END)`;
}

/**
 * A necessary condition of a search term, in the one shape the trigram indexes can answer: every text the term matches
 * contains one of `contains` (see mentions.ts). Added next to the exact match, it lets the planner read only the rows
 * that can match instead of every public row; it never changes which rows match.
 */
export function publicationTextCandidates(values: TextMatchValues) {
  return values.active && values.contains ? sql`AND p.search_text LIKE ANY(${lowered(values.contains)})` : sql``;
}
export function reportSearchTextCandidates(values: TextMatchValues, relevance: boolean) {
  if (!values.active || !values.contains) return sql``;
  return relevance
    ? sql`AND (ps.direct LIKE ANY(${lowered(values.contains)}) OR ps.body LIKE ANY(${lowered(values.contains)}))`
    : publicationTextCandidates(values);
}
