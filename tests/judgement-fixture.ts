import { sql, type Db } from "@amp/backend/db";
import { publishArticle } from "@amp/backend/publication/publish";

/**
 * A finished judgement for a synthetic article that has none, as analyze-article.ts writes it after the scores (here
 * none were given). Nothing goes public before one (TASK-0780); tests about publication rather than judging record
 * this first. An article that already has an analysis keeps it.
 */
export async function recordJudgement(articleId: string, db: Db = sql) {
  await db`INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, selected, output)
    SELECT id, revision, 'model', 'fixture', 'fixture', 'pass', false, '{"scores":null,"writer":"fixture"}'::jsonb FROM articles
    WHERE id=${articleId} AND NOT EXISTS (SELECT 1 FROM analyses WHERE article_id=${articleId})`;
}

/** publishArticle for a synthetic article judged as above. */
export async function publishJudged(...args: Parameters<typeof publishArticle>) {
  await recordJudgement(args[0]);
  return publishArticle(...args);
}
