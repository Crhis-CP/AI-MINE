import { z } from "zod";
import { sql, type Tx } from "../db.ts";
import { readAnalyzedGeography, validateGeography, type NewsGeography } from "../editorial/geography.ts";
import { manualRevisionState } from "../editorial/manual-revisions.ts";
import { narrativeText } from "../editorial/narrative.ts";
import { failingItems } from "../lib/failing.ts";
import { withXArticle } from "../lib/text.ts";
import { newsGeographyArticle, type NewsGeographyArticle } from "./items.ts";

type GeographyArticle = Pick<NewsGeographyArticle, "id" | "revision" | "title" | "body_text" | "excerpt" | "body_status"> & Partial<NewsGeographyArticle>;

/** The article's geography, checked again against its current text: a person's own when set for this revision, else the stored analysis's. */
async function currentGeography(tx: Tx, article: GeographyArticle, analysisId: number | null, override: unknown): Promise<NewsGeography> {
  const post = withXArticle(article.x_post ?? null, article.x_article ?? null);
  const material = {
    title: article.title,
    bodyText: article.body_text,
    excerpt: article.excerpt,
    bodyStatus: article.body_status,
    ...(post ? { xPost: post } : {}),
  };
  const narrative = {
    ...material,
    bodyText: article.url ? narrativeText(article.body_text, article.body_html ?? null, article.url) : article.body_text,
  };
  const manual = override as { revision?: unknown; value?: unknown } | undefined;
  if (manual?.revision === article.revision) return validateGeography(manual.value, material);
  const result = await readAnalyzedGeography(article.id, article.revision, analysisId, narrative, tx);
  if (narrative.bodyText === material.bodyText || result.reason !== "geography_not_identified") return result;
  // Older proofs bind the unfiltered body. Verify that binding first, then require their
  // quotes to remain in the narrative; a country mentioned only by a related card cannot pass.
  const legacy = await readAnalyzedGeography(article.id, article.revision, analysisId, material, tx);
  return validateGeography(
    {
      status: legacy.state === "none" ? "none" : legacy.state === "identified" ? "identified" : "unknown",
      primary: legacy.primary,
      assignments: legacy.assignments,
      reason: legacy.reason,
    },
    narrative,
    legacy.bodyBudget,
  );
}

/** Each place once, with every role it was given, in the order the checked answer names them. */
export function placeRoles(assignments: NewsGeography["assignments"]) {
  const places = new Map<string, Set<string>>();
  for (const { code, role } of assignments) places.set(code, (places.get(code) ?? new Set()).add(role));
  return [...places].map(([code, roles]) => ({ code, roles: [...roles] }));
}

/** Stores the roles for the projection as it stands now; `updated_at` stays, so nothing else sees a change. */
async function writePlaces(tx: Tx, articleId: string, places: ReturnType<typeof placeRoles> | null): Promise<void> {
  await tx`UPDATE publication.news_geography SET places=${places ? tx.json(places) : null},places_at=updated_at
    WHERE article_id=${articleId} AND (places,places_at) IS DISTINCT FROM (${places ? tx.json(places) : null}::jsonb,updated_at)`;
}

/** Returns whether the countries changed; the roles alone never count as a change of the published article (TASK-1042). */
export async function projectNewsGeography(tx: Tx, article: GeographyArticle, analysisId: number | null, override?: unknown) {
  const result = await currentGeography(tx, article, analysisId, override);
  const projection = z.object({ recipe: z.string(), state: z.string(), codes: z.array(z.string()), primary: z.string().nullable() }).parse(result);
  const write = sql`INSERT INTO publication.news_geography(article_id,article_revision,analysis_id,recipe,state,jurisdictions,primary_jurisdiction)
    VALUES(${article.id},${article.revision},${analysisId},${projection.recipe},${projection.state},${projection.codes},${projection.primary}) ON CONFLICT(article_id) DO UPDATE SET
      article_revision=EXCLUDED.article_revision,analysis_id=EXCLUDED.analysis_id,recipe=EXCLUDED.recipe,state=EXCLUDED.state,jurisdictions=EXCLUDED.jurisdictions,primary_jurisdiction=EXCLUDED.primary_jurisdiction,updated_at=now()
      WHERE (news_geography.article_revision,news_geography.analysis_id,news_geography.recipe,news_geography.state,news_geography.jurisdictions,news_geography.primary_jurisdiction)
        IS DISTINCT FROM (EXCLUDED.article_revision,EXCLUDED.analysis_id,EXCLUDED.recipe,EXCLUDED.state,EXCLUDED.jurisdictions,EXCLUDED.primary_jurisdiction)`;
  const changed = (await tx`${write}`).count > 0;
  await writePlaces(tx, article.id, placeRoles(result.assignments));
  return changed;
}

const sameCodes = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((code) => b.includes(code));

const unreadable = failingItems();

/**
 * Bounded maintenance: gives roles to rows that have none for their current projection (rows from before TASK-1042, or
 * written by an older release after a rollback), from the stored analysis; no model call. It never touches the countries:
 * when the answer read again no longer gives the stored state and countries, the roles stay unknown until the article is
 * published again. Every row read is marked, so a run always ends; an article that fails is passed over, and the run
 * reports it once the rest is done, less and less often while it keeps failing.
 */
export async function repairNewsPlaces(batch = 50, budgetMs = 10_000) {
  if (!Number.isSafeInteger(batch) || batch < 1 || batch > 500) throw new Error("Invalid news place repair bound");
  const started = Date.now(),
    errors: Error[] = [];
  let read = 0,
    resting = 0,
    after = "";
  for (let more = true; more; ) {
    const rows = await sql<{ article_id: string }[]>`SELECT article_id FROM publication.news_geography
      WHERE places_at IS DISTINCT FROM updated_at AND article_id>${after} ORDER BY article_id LIMIT ${batch}`;
    more = rows.length === batch;
    for (const { article_id: id } of rows) {
      if (Date.now() - started >= budgetMs) {
        more = false;
        break;
      }
      after = id;
      if (unreadable.resting(id)) {
        resting++;
        continue;
      }
      try {
        await sql.begin((tx) => repairPlaces(tx, id));
        unreadable.done(id);
        read++;
      } catch (error) {
        unreadable.failed(id);
        errors.push(new Error(`${id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }));
      }
    }
  }
  if (errors.length) throw new AggregateError(errors, `News places: ${errors.length} articles failed, ${read} read; first ${errors[0]!.message}`);
  return { read, ...(resting ? { resting } : {}) };
}

async function repairPlaces(tx: Tx, id: string): Promise<void> {
  const article = await newsGeographyArticle(id, tx);
  const [row] = await tx<{ article_revision: number; analysis_id: number | null; state: string; jurisdictions: string[] }[]>`
    SELECT article_revision,analysis_id,state,jurisdictions FROM publication.news_geography WHERE article_id=${id}`;
  if (!article || !row) return;
  let places: ReturnType<typeof placeRoles> | null = null;
  if (row.article_revision === article.revision) {
    const manual = await manualRevisionState(id, article.revision, `${article.title}\n${article.body_text ?? ""}`, tx);
    const result = await currentGeography(tx, article, row.analysis_id, manual.fields.geography);
    if (result.state === row.state && sameCodes(result.codes, row.jurisdictions)) places = placeRoles(result.assignments);
  }
  await writePlaces(tx, id, places);
}
export { cachedNewsJurisdictionCounts, currentNewsJurisdictionCounts } from "./items.ts";
