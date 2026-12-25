import { sha256, stableJson } from "../lib/ids.ts";
import { sql, type Db } from "../db.ts";

/** Publication receives only the accepted text for this exact source, quote and recipe. */
export async function readQuotedPostTranslation(sourceId: string, quote: { url: string; text: string }, recipe: string, db: Db = sql): Promise<string | null> {
  const [row] = await db<{ text_zh: string }[]>`SELECT text_zh FROM enrichment.quote_translations
    WHERE source_id=${sourceId} AND quote_url=${quote.url} AND text_hash=${sha256(quote.text)} AND recipe=${recipe}`;
  return row?.text_zh ?? null;
}

/** The English title and summary written from this exact input (TASK-0595), or null when none is. */
export async function readEnglishCopy(articleId: string, inputHash: string, db: Db = sql): Promise<{ title: string; summary: string } | null> {
  const [row] = await db<{ title_en: string; summary_en: string }[]>`SELECT title_en, summary_en FROM enrichment.english_copies
    WHERE article_id=${articleId} AND input_hash=${inputHash}`;
  return row ? { title: row.title_en, summary: row.summary_en } : null;
}

/** Articles whose latest complete analysis found no material to judge, including the former paid-prefilter-only form. */
export async function recordedMaterialWaits(db: Db, articleId?: string) {
  // Two plain columns choose the articles first, so that only their own stored outputs are opened, not every one ever written.
  return db<{ article_id: string; input_revision: number }[]>`
    SELECT chosen.article_id,latest.input_revision
    FROM (SELECT DISTINCT article_id FROM analyses WHERE origin='model' AND relevance='unknown'
      AND (${articleId ?? null}::text IS NULL OR article_id=${articleId ?? null})) chosen
    CROSS JOIN LATERAL (
      SELECT input_revision,(origin='model' AND relevance='unknown' AND output->'scores'='null'::jsonb
        AND coalesce(output->>'writer','')='' AND coalesce(pg_catalog.cardinality(receipt_ids),0)<=1) AS waiting
      FROM analyses a WHERE a.article_id=chosen.article_id AND (output ? 'scores' OR relevance='block')
      ORDER BY input_revision DESC,id DESC LIMIT 1
    ) latest WHERE latest.waiting`;
}

/** The latest recorded prefilter judgment; an audit never re-runs analysis or publishes it. */
export async function latestPrefilterAuditJudgments(db: Db = sql) {
  return db<{ article_id: string; analysis_id: number; relevance: string | null }[]>`SELECT DISTINCT ON(article_id)
    article_id,id AS analysis_id,relevance FROM analyses ORDER BY article_id,input_revision DESC,id DESC`;
}
export async function prefilterAuditAnalysisCopies(ids: number[], db: Db = sql) {
  if (!ids.length) return [];
  return db<{ id: number; title_zh: string | null; summary_zh: string | null }[]>`SELECT id,title_zh,summary_zh FROM analyses WHERE id=ANY(${ids}::bigint[])`;
}

export interface SwipeJudgment {
  article_id: string;
  analysis_id: number;
  relevance: string | null;
  selected: boolean | null;
  score: string | null;
  threshold: string | null;
  scores: number[] | null;
  category: string | null;
  title_zh: string | null;
  summary_zh: string | null;
}
/** The latest judgment of each article analysed since `since`, for the swipe calibration desk (read-only). */
export async function swipeJudgments(since: Date, db: Db = sql) {
  return db<SwipeJudgment[]>`SELECT DISTINCT ON(article_id) article_id,id AS analysis_id,relevance,selected,score,
    output->>'threshold' AS threshold,output->'scores' AS scores,category,title_zh,summary_zh
    FROM analyses WHERE created_at>=${since} ORDER BY article_id,input_revision DESC,id DESC`;
}

interface GroupingAnalysis {
  id: number;
  input_revision: number;
  origin: string;
  relevance: string | null;
  selected: boolean;
  title_zh: string | null;
  summary_zh: string | null;
  output: unknown;
}
export async function readGroupingAnalysis(articleId: string, revision: number, db: Db = sql) {
  const [row] = await db<GroupingAnalysis[]>`SELECT id,input_revision,origin,relevance,selected,title_zh,summary_zh,output
    FROM analyses WHERE article_id=${articleId} AND input_revision=${revision} ORDER BY id DESC LIMIT 1`;
  return row ?? null;
}

/** Only the requested archive nominations; no analysis text leaves this recovery port. */
export async function selectedGroupingAnalysisInputs(ids: string[], db: Db) {
  if (!ids.length) return [];
  return db<{ article_id: string; input_revision: number }[]>`
    SELECT x.article_id,x.input_revision FROM analyses x WHERE x.article_id=ANY(${ids}::text[]) AND x.selected AND x.relevance='pass'
    AND NOT EXISTS(SELECT 1 FROM analyses newer WHERE newer.article_id=x.article_id AND newer.input_revision=x.input_revision AND newer.id>x.id)`;
}

/** Latest scope is enough to keep a composite out of event identity evidence; no model text is needed. */
export async function groupingScopeInputs(ids: string[], db: Db = sql) {
  if (!ids.length) return [];
  return db<{ article_id: string; scope: string | null }[]>`SELECT DISTINCT ON(article_id) article_id,output->>'scope' AS scope
    FROM analyses WHERE article_id=ANY(${ids}::text[]) ORDER BY article_id,input_revision DESC,id DESC`;
}

/** Score changes within the same nomination state do not buy another grouping judgement. */
export function groupingAnalysisHash(row: Pick<GroupingAnalysis, "selected" | "relevance" | "title_zh" | "summary_zh" | "output"> | null) {
  const value = row?.output && typeof row.output === "object" && !Array.isArray(row.output) ? (row.output as Record<string, unknown>) : {};
  return sha256(
    stableJson([
      row?.selected ?? false,
      row?.relevance ?? null,
      row?.title_zh ?? null,
      row?.summary_zh ?? null,
      value.scope ?? null,
      value.fact ?? null,
      value.geography ?? null,
    ]),
  );
}

/**
 * For the daily reconciliation, by each article's latest judgement made in the window: those found relevant and given a
 * score, and those whose copy still has an amount that looks misscaled (editorial/figure-copy.ts misscaledAmounts).
 */
export async function judgedBetween(start: Date, end: Date, db: Db = sql): Promise<{ scored: string[]; misscaled: string[] }> {
  const rows = await db<{ article_id: string; scored: boolean; misscaled: boolean }[]>`
    SELECT DISTINCT ON (article_id) article_id, coalesce(relevance = 'pass' AND score IS NOT NULL, false) AS scored,
      coalesce(output ? 'figuresToCheck', false) AS misscaled FROM analyses
    WHERE created_at >= ${start} AND created_at < ${end} ORDER BY article_id, id DESC`;
  const ids = (chosen: (typeof rows)[number][]) => chosen.map((r) => r.article_id);
  return { scored: ids(rows.filter((r) => r.scored)), misscaled: ids(rows.filter((r) => r.misscaled)) };
}
