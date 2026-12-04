import { sql, type Db } from "../db.ts";
import type { TextMatchValues, SearchScoreValues } from "./mentions.ts";

/**
 * The text these predicates read (publications.search_text, pool_search.direct and pool_search.body) is stored
 * lower-cased by JavaScript (publish.ts), and every LIKE pattern is lower-cased the same way (mentions.ts). PostgreSQL's
 * ILIKE lowers the text and the pattern and then compares them. Where the database's lower() leaves alone everything
 * JavaScript has lower-cased, plain LIKE gives the same answer without lowering every stored text on every read: about
 * four times cheaper on titles and summaries, fourteen times on bodies. That depends on the database's character tables
 * (a macOS libc lower-cases code points Node leaves alone), so each process checks it once (storedCaseLike) and the
 * patterns go to LIKE only after the check passes; until then, or where it fails, they go to ILIKE as before.
 *
 * A guarded needle matches once its blockers are cut out of the text. Cutting only removes characters, so a text that
 * matches contains the needle's first character: once storedCaseLike() holds, that cheap LIKE skips the regexp_replace
 * on every other text. Cutting leaves the remaining characters as they were, so once storedCaseLike() holds the cut
 * text is compared with LIKE as well (caseLike).
 *
 * A Latin needle matches as a whole word under ~*. On lower-case text the matched letters are the needle's own lower-case
 * letters, so the text contains the needle: once storedCaseLike() holds, LIKE on it (latinLikes) skips the regular
 * expression on every other text.
 *
 * Custom plans fold the bound guard flag (false AND …), preserving direct trigram scans when no guarded character exists.
 */
export function publicationTextMatches(values: TextMatchValues) {
  return sql`(p.search_text LIKE ANY(${values.likes}::text[]) OR p.search_text ILIKE ANY(${values.ilikes}::text[]) OR (p.search_text LIKE ANY(${values.latinLikes}::text[]) AND p.search_text ~* ANY(${values.latin}::text[]))
    OR (${values.hasGuards} AND CASE WHEN p.search_text IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[],${values.guardFirsts}::text[]) AS guards(removal,pattern,initial)
      WHERE p.search_text LIKE guards.initial AND CASE WHEN ${values.caseLike} THEN regexp_replace(p.search_text,guards.removal,'','gi') LIKE guards.pattern
        ELSE regexp_replace(p.search_text,guards.removal,'','gi') ILIKE guards.pattern END) END))`;
}
export function bodyTextMatches(values: TextMatchValues) {
  return sql`(ps.body LIKE ANY(${values.likes}::text[]) OR ps.body ILIKE ANY(${values.ilikes}::text[]) OR (ps.body LIKE ANY(${values.latinLikes}::text[]) AND ps.body ~* ANY(${values.latin}::text[]))
    OR (${values.hasGuards} AND CASE WHEN ps.body IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[],${values.guardFirsts}::text[]) AS guards(removal,pattern,initial)
      WHERE ps.body LIKE guards.initial AND CASE WHEN ${values.caseLike} THEN regexp_replace(ps.body,guards.removal,'','gi') LIKE guards.pattern
        ELSE regexp_replace(ps.body,guards.removal,'','gi') ILIKE guards.pattern END) END))`;
}

/** Plain Latin body queries start at a word; named mining entities retain their alias rules. */
export function publicBodyTextMatches(values: TextMatchValues) {
  return sql`${bodyTextMatches(values)} AND (${values.bodyPrefix}::text IS NULL OR ps.body ~* ${values.bodyPrefix})`;
}

export function poolDirectTextMatches(values: TextMatchValues) {
  return sql`(ps.direct LIKE ANY(${values.likes}::text[]) OR ps.direct ILIKE ANY(${values.ilikes}::text[]) OR (ps.direct LIKE ANY(${values.latinLikes}::text[]) AND ps.direct ~* ANY(${values.latin}::text[]))
    OR (${values.hasGuards} AND CASE WHEN ps.direct IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[],${values.guardFirsts}::text[]) AS guards(removal,pattern,initial)
      WHERE ps.direct LIKE guards.initial AND CASE WHEN ${values.caseLike} THEN regexp_replace(ps.direct,guards.removal,'','gi') LIKE guards.pattern
        ELSE regexp_replace(ps.direct,guards.removal,'','gi') ILIKE guards.pattern END) END))`;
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

/**
 * Match the parent's search mode without multiplying SQL branches for each search term. The planner cannot see an index
 * through the EXISTS, so a necessary condition outside it (see TextMatchValues.contains) lets the trigram indexes pick
 * the candidate rows first; it never changes which rows match.
 */
export function reportSearchTextMatches(values: TextMatchValues, relevance: boolean) {
  return sql`((${values.contains}::text[] IS NULL OR CASE WHEN ${relevance} THEN ps.direct LIKE ANY(${values.contains}::text[]) OR ps.body LIKE ANY(${values.contains}::text[])
    ELSE p.search_text LIKE ANY(${values.contains}::text[]) END) AND EXISTS (SELECT 1 FROM unnest(CASE WHEN ${relevance} THEN ARRAY[ps.direct,ps.body] ELSE ARRAY[p.search_text] END) AS reading_text(value)
    WHERE value LIKE ANY(${values.likes}::text[]) OR value ILIKE ANY(${values.ilikes}::text[]) OR (value LIKE ANY(${values.latinLikes}::text[]) AND value ~* ANY(${values.latin}::text[]))
      OR (${values.hasGuards} AND CASE WHEN value IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM unnest(${values.guardRemovals}::text[],${values.guardLikes}::text[],${values.guardFirsts}::text[]) AS guards(removal,pattern,initial)
        WHERE value LIKE guards.initial AND CASE WHEN ${values.caseLike} THEN regexp_replace(value,guards.removal,'','gi') LIKE guards.pattern
        ELSE regexp_replace(value,guards.removal,'','gi') ILIKE guards.pattern END) END)))`;
}

let caseCheck: Promise<boolean> | null = null;
let caseLike = false;
/**
 * Whether the database's lower() leaves as it is every code point JavaScript's toLowerCase leaves as it is. Then lower()
 * is the identity on JavaScript-lower-cased text, and on the stored text ILIKE and LIKE agree for lower-cased patterns.
 * One text holds all those code points (about 4 MB, once per process); lower() maps them one by one.
 */
export async function lowerCaseAgrees(db: Db = sql): Promise<boolean> {
  const fixed: string[] = [];
  for (let cp = 1; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    if (ch.toLowerCase() === ch) fixed.push(ch);
  }
  const text = fixed.join("");
  const [row] = await db<{ agrees: boolean }[]>`SELECT lower(probe.text) = probe.text AS agrees FROM (SELECT ${text}::text AS text) AS probe`;
  return row?.agrees === true;
}
/** Runs the check once per process (again after a failed attempt); reports false until it has passed. */
export function storedCaseLike(): boolean {
  caseCheck ??= lowerCaseAgrees().then(
    (agrees) => (caseLike = agrees),
    () => {
      caseCheck = null;
      return false;
    },
  );
  return caseLike;
}
/** The check's settled result, for startup and tests. */
export function storedCaseChecked(): Promise<boolean> {
  storedCaseLike();
  return caseCheck!.then(() => caseLike);
}
