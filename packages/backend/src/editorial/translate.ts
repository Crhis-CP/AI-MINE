// Per-item worker translation and an enqueue-only cron repair, using durable strict segment checkpoints.
import { sql } from "../db.ts";
import { z } from "zod";
import { latestSuccessfulRunResult } from "../admin/runs.ts";
import { modelFor } from "./models.ts";
import { QUEUES, shutdownSignal } from "../jobs/queue.ts";
import { enqueueJob as enqueue } from "../jobs/module-queues.ts";
import { promptText, promptVersion } from "./prompts.ts";
import { TRANSLATION_MANIFEST_FORMAT, isChineseOriginal } from "./translation-readiness.ts";
import { releasedTranslationScopes } from "../providers/receipts.ts";
import { runBodyTranslation, type TranslationRunOptions } from "./translation-runtime.ts";
import { retryableTranslationScopes } from "./translation-store.ts";
import { translatePostQuote, quoteTranslationRecipe } from "./post-translation.ts";
import { loadAnalyzeInput } from "./input.ts";
import { readCurrentBody } from "../content/materials.ts";
import { originalPostCopy } from "../lib/text.ts";
import { originalPostInputBlocked, originalPostAdmissionRequired } from "../lib/original-post-admission.ts";
import { currentEvaluationDerivedInput } from "./input.ts";
import { config } from "../config.ts";
import { DEMAND_TRANSLATION_DAYS, demandTranslationJobOptions, LIVE_TRANSLATION_DAYS, translationJobOptions } from "./translation-schedule.ts";
export { shield, unshield } from "./translation-readiness.ts";

export const TRANSLATE_PROMPT_VERSION = promptVersion("translate-body");
const SYSTEM_BODY = promptText("translate-body");
// Route changes apply to new segments; each receipt retains its exact model/request identity. A prompt change applies
// to new translations only (TASK-0711): a stored translation keeps the recipe it was started with, stays readable and
// is not queued again for it. Translating stored items again is a deliberate step: a manifest-format change.
const RECIPE = `${TRANSLATION_MANIFEST_FORMAT}:${TRANSLATE_PROMPT_VERSION}`;

export interface TranslateResult {
  articleId: string;
  status: "translated" | "partial" | "skipped";
  /** The article revision this result is about: the one read and translated, not a later one. */
  revision?: number;
  segments?: number;
  reason?: string;
  /** With reason "deferred_peak": the off-peak start the rest of the body waits for. */
  until?: Date;
}

type AttemptState = { attempts: number | null; outcome: string | null; reason: string | null };
type TranslationCandidate = AttemptState & { article_id: string; revision: number };
function stopReason(row: AttemptState | undefined, recovered: boolean): string | null {
  if (row?.outcome === "partial" && ["text_limit", "pending_capacity"].includes(row.reason ?? "")) return row.reason;
  // Older cooldown-only passes consumed this counter; resume checkpoints without clearing real attempts.
  if (row?.outcome === "partial" && row.reason === "retry_cooldown") return null;
  return row && (row.attempts ?? 0) >= 3 && row.outcome !== "translated" && !recovered ? "attempts_exhausted" : null;
}
async function translationRecoveryScopes(rows: TranslationCandidate[]): Promise<Set<string>> {
  const stopped = rows.filter((row) => stopReason(row, false) === "attempts_exhausted");
  const scope = (row: TranslationCandidate) => `article:${row.article_id}@${row.revision}`;
  const [released, retryable] = await Promise.all([
    releasedTranslationScopes(stopped.map(scope)),
    retryableTranslationScopes(stopped.filter((row) => row.outcome === "partial").map(scope)),
  ]);
  return new Set([...released, ...retryable]);
}
async function bodyTranslationStop(articleId: string, revision: number): Promise<string | null> {
  const [row] = await sql<AttemptState[]>`SELECT attempts,outcome,reason FROM translation_attempts WHERE article_id=${articleId} AND revision=${revision}`;
  if (!row || !stopReason(row, false)) return null;
  const scope = `article:${articleId}@${revision}`;
  return stopReason(row, (await translationRecoveryScopes([{ ...row, article_id: articleId, revision }])).has(scope));
}

/** Called only after the worker obtains a current revision from publication.prepareTranslation. */
export async function translateArticle(articleId: string, expectedRevision: number, options: TranslationRunOptions = {}): Promise<TranslateResult> {
  const input = await loadAnalyzeInput(articleId);
  if (!input || input.revision !== expectedRevision) return { articleId, status: "partial", revision: expectedRevision, reason: "input_changed" };
  const writing = input.xPost && !config.originalPostAdmissionEnabled ? await currentEvaluationDerivedInput(articleId, expectedRevision) : null;
  if (
    originalPostInputBlocked(input.xPost) ||
    (!config.originalPostAdmissionEnabled && originalPostAdmissionRequired(input.xPost, writing?.output?.writer as string | undefined, writing?.summary_zh))
  )
    return { articleId, status: "skipped", revision: expectedRevision, reason: "post_admission_disabled" };
  const body = input.xPost ? await readCurrentBody(articleId) : null;
  if (input.xPost && body?.revision !== expectedRevision) return { articleId, status: "partial", revision: expectedRevision, reason: "input_changed" };
  const quote = await translatePostQuote(articleId, expectedRevision);
  if (quote === "stale") return { articleId, status: "partial", revision: expectedRevision, reason: "input_changed" };
  const noMainText = originalPostCopy(input.xPost, input.url) !== null;
  if (input.xPost && (noMainText || isChineseOriginal(body?.language ?? null)))
    return {
      articleId,
      revision: expectedRevision,
      status: quote === "partial" ? "partial" : quote === "ready" ? "translated" : "skipped",
      reason:
        quote === "partial"
          ? "quoted_post_pending"
          : quote === "ready"
            ? "quoted_post"
            : quote === "denied"
              ? "quote_not_permitted"
              : noMainText
                ? "no_post_text"
                : "original_chinese",
    };
  const stopped = await bodyTranslationStop(articleId, expectedRevision);
  if (stopped) return { articleId, status: "skipped", reason: stopped };
  const translated = await runBodyTranslation(
    articleId,
    {
      id: RECIPE,
      model: await modelFor("translate"),
      promptVersion: TRANSLATE_PROMPT_VERSION,
      system: SYSTEM_BODY,
    },
    expectedRevision,
    options,
  );
  if (translated.status === "stale") return { articleId, status: "partial", revision: translated.revision, reason: "input_changed" };
  // Stopped between segments to wait for the off-peak price: not an attempt, so nothing is counted against the item.
  if (translated.status === "deferred")
    return { articleId, status: "partial", revision: translated.revision, reason: "deferred_peak", until: translated.until };
  if ((quote === "ready" || quote === "partial") && translated.status === "translated")
    return {
      articleId,
      revision: translated.revision,
      status: quote === "ready" ? "translated" : "partial",
      reason: quote === "ready" ? "quoted_post" : "quoted_post_pending",
    };
  const result: TranslateResult = { ...translated, articleId, status: translated.status };
  if (result.revision !== undefined && result.reason !== "retry_cooldown")
    await sql`INSERT INTO translation_attempts(article_id,revision,attempts,outcome,reason)
    VALUES(${articleId},${result.revision},1,${result.status},${result.reason ?? null})
    ON CONFLICT(article_id) DO UPDATE SET revision=EXCLUDED.revision,outcome=EXCLUDED.outcome,reason=EXCLUDED.reason,
      attempts=CASE WHEN translation_attempts.revision=EXCLUDED.revision THEN translation_attempts.attempts+1 ELSE 1 END,updated_at=now()`;
  return result;
}

const RepairCursor = z.object({ cursor: z.strictObject({ version: z.literal(1), afterId: z.string().min(1).max(128).nullable() }) });

export interface TranslationScanOptions {
  limit?: number;
  budgetMs?: number;
  /**
   * Reader demand (TASK-0769; modules/site-admin ops.translation-demand): only these items, which readers opened. A
   * non-selected item found within DEMAND_TRANSLATION_DAYS is queued at once under the reader's key, one job per item
   * per clock hour (demandTranslationJobOptions); selected items are left to the repair, which queued them at
   * publication. Any number of ids: they are scanned `limit` at a time in id order, within one time budget. The
   * repair's stored cursor is neither read nor moved.
   *
   * Without it this is the cron repair: selected items of any age plus non-selected ones inside the live window whose
   * translation a reader has asked for (begun; translation-schedule.ts), from where the last run stopped.
   */
  opened?: readonly string[];
  /** Reader demand: the cursor a run that ran out of time returned; it goes on after it. */
  afterId?: string | null;
  /** Milliseconds; `budgetMs` counts from the call. Tests pass a synthetic clock. */
  clock?: () => number;
  /** Internal: one demand chunk, sharing its caller's deadline. */
  chunk?: { deadline: number };
  now?: Date;
}

export interface TranslationScanResult {
  enqueued: number;
  scanned: number;
  done: boolean;
  cursor: { version: 1; afterId: string | null };
}

/** Bounded keyset repair, independent of age. recordRun persists progress; workers recheck eligibility. */
export async function translatePending(opts: TranslationScanOptions = {}): Promise<TranslationScanResult> {
  const clock = opts.clock ?? Date.now;
  const deadline = opts.chunk?.deadline ?? clock() + (opts.budgetMs ?? 4 * 60_000);
  const limit = opts.limit ?? 30;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new RangeError("translation repair limit must be from 1 to 1000");
  const demand = opts.opened !== undefined;
  // Opened items are scanned in sorted chunks of at most `limit` ids, so every chunk's rows fit in one page: items that
  // stay due without being queued (attempts used up, a job already there) never keep a later opening out. All chunks
  // share one deadline; a run that runs out of time or is stopped returns the last id it handled, and the next run
  // given that cursor goes on after it (Codex #648).
  if (demand && !opts.chunk) {
    const ids = [...new Set(opts.opened!)].sort().filter((id) => opts.afterId == null || id > opts.afterId);
    const total = { enqueued: 0, scanned: 0 };
    let reached: string | null = opts.afterId ?? null;
    for (let i = 0; i < ids.length; i += limit) {
      if (shutdownSignal.signal.aborted || clock() >= deadline) return { ...total, done: false, cursor: { version: 1 as const, afterId: reached } };
      const part_ids = ids.slice(i, i + limit);
      const part = await translatePending({ ...opts, opened: part_ids, afterId: null, chunk: { deadline } });
      total.enqueued += part.enqueued;
      total.scanned += part.scanned;
      // A chunk cut short returns the last id it handled, in this same order: the next run goes on after it.
      if (!part.done) return { ...total, done: false, cursor: { version: 1 as const, afterId: part.cursor.afterId ?? reached } };
      reached = part_ids[part_ids.length - 1]!;
    }
    return { ...total, done: true, cursor: { version: 1 as const, afterId: null } };
  }
  const days = demand ? DEMAND_TRANSLATION_DAYS : LIVE_TRANSLATION_DAYS;
  const since = new Date((opts.now ?? new Date()).getTime() - days * 86_400_000);
  const previous = demand ? null : RepairCursor.safeParse(await latestSuccessfulRunResult("content.translate"));
  let afterId = previous?.success ? previous.data.cursor.afterId : null;
  // A complete translation of the current revision is never queued again because the prompt changed (TASK-0711).
  const bodyPending = sql`(a.language IS NOT NULL AND split_part(a.language, '-', 1) <> 'zh' AND
    (tr.article_id IS NULL OR (tr.origin <> 'source' AND (tr.revision < a.revision OR NOT tr.complete))))`;
  const quotePending = sql`(p.x_post->>'quoteRecipe' IS NOT NULL AND (qt.quote_url IS NULL
    OR p.x_post_revision IS DISTINCT FROM a.revision OR p.x_post->>'quoteRecipe' IS DISTINCT FROM ${quoteTranslationRecipe()}
    OR p.x_post#>>'{view,quoted,translation}' IS DISTINCT FROM qt.text_zh))`;
  const rows = await sql<
    (TranslationCandidate & {
      selected: boolean;
      body_pending: boolean;
      quote_pending: boolean;
      post_text: string | null;
      article_text: string | null;
    })[]
  >`
    SELECT p.article_id,a.revision,ta.attempts,ta.outcome,ta.reason,p.selected,${bodyPending} AS body_pending,
      ${quotePending} AS quote_pending,a.x_post->>'text' AS post_text,a.x_article->>'text' AS article_text
    FROM publications p JOIN articles a ON a.id = p.article_id
    LEFT JOIN translations tr ON tr.article_id = p.article_id AND tr.lang = 'zh'
    LEFT JOIN translation_attempts ta ON ta.article_id=p.article_id AND ta.revision=a.revision
    LEFT JOIN enrichment.quote_translations qt ON qt.source_id=a.source_id AND qt.quote_url=a.x_post->'quoted'->>'url'
      AND qt.text_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(a.x_post->'quoted'->>'text','UTF8')),'hex') AND qt.recipe=${quoteTranslationRecipe()}
    WHERE p.visibility='public' AND p.body_mode = 'full'
      AND (p.selected OR (p.eligible AND a.discovered_at >= ${since}
        AND (NOT p.selection_candidate OR (a.grouping_status = 'complete' AND a.grouping_input_revision = a.revision))
        AND (${demand} OR tr.article_id IS NOT NULL)))
      AND (${!demand} OR (NOT p.selected AND p.article_id = ANY(${[...(opts.opened ?? [])]}::text[])))
      AND p.article_id > ${afterId ?? ""}
      AND (${bodyPending} OR ${quotePending})
    ORDER BY p.article_id LIMIT ${limit}`;
  // A demand chunk is handled in the caller's id order (JavaScript's), so its cursor means the same to both layers.
  if (demand) {
    const position = new Map(opts.opened!.map((id, i) => [id, i]));
    rows.sort((a, b) => position.get(a.article_id)! - position.get(b.article_id)!);
  }
  const recovered = await translationRecoveryScopes(rows);
  let enqueued = 0,
    scanned = 0;
  for (const row of rows) {
    if (shutdownSignal.signal.aborted || clock() >= deadline) break;
    const bodyNeeded = row.body_pending && !originalPostCopy(row.post_text === null ? null : { text: row.post_text }, "", { text: row.article_text ?? "" });
    if (row.quote_pending || (bodyNeeded && !stopReason(row, recovered.has(`article:${row.article_id}@${row.revision}`)))) {
      // A non-selected item is queued for a reader who opened it, and resumed by the repair only once begun (TASK-0769).
      const queued = await enqueue(
        QUEUES.translate,
        { articleId: row.article_id, lane: "news", ...(row.selected ? {} : { onDemand: true }) },
        row.selected ? translationJobOptions(row.article_id) : demandTranslationJobOptions(row.article_id),
      );
      if (queued === undefined) break; // An expired producer gives no durable acceptance evidence.
      if (queued) enqueued++;
    }
    scanned++;
    afterId = row.article_id; // null means an existing durable singleton, so it must not starve later ids.
  }
  const done = scanned === rows.length && (demand || rows.length < limit); // A demand chunk is never longer than its page.
  if (done) afterId = null;
  return { enqueued, scanned, done, cursor: { version: 1 as const, afterId } };
}
