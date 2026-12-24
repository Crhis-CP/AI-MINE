import { presentationPlan, PresentationMismatch } from "./presentation.ts";
import { emit } from "../modules.ts";
import { assertRuntimeControl, requireRuntimeRunning, type RuntimeControlSnapshot } from "../operations/lane-controls.ts";
import * as cheerio from "cheerio";
import { sql, type Db, type Tx } from "../db.ts";
import { commitBodyResult, manualMaterialSnapshot, readCurrentBody, type CurrentBody } from "../content/materials.ts";
import { lockNewsProcessingPermissions } from "../providers/news-fallback.ts";
import { sanitizeBody } from "../content/sanitize.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { canReplaceTranslationResponse, retryableTranslationSubjects, settleTranslationResponse, type TranslationObservation } from "../providers/receipts.ts";
import type { ChatJsonResult } from "../providers/llm.ts";
import {
  assembleTranslation,
  assemblePartialTranslation,
  restoreTranslationText,
  translationHtml,
  translationSourceManifest,
  translationLeaves,
  translationReplacement,
  TRANSLATION_MANIFEST_FORMAT,
  type SourceSegment,
  type StoredTranslation,
  type TranslationCheckpoint,
} from "./translation-readiness.ts";

export interface TranslationSession {
  runtimeControl?: RuntimeControlSnapshot;
  body: CurrentBody & { body_html: string };
  recipe: string;
  source: ReturnType<typeof translationSourceManifest>;
}

/** Preserve prior provenance and output-repair evidence; each receipt/attempt pair remains independently verifiable. */
export async function translationObservations(body: CurrentBody): Promise<TranslationObservation[]> {
  return sql<TranslationObservation[]>`SELECT DISTINCT receipt_id::text AS "receiptId",attempt_id AS "attemptId"
    FROM enrichment.translation_segments WHERE article_id=${body.id} AND revision=${body.revision} AND receipt_id IS NOT NULL`;
}

/**
 * A saved partial keeps presentation changes behind the existing input/manifest fence. Any stored recipe counts: a
 * translation keeps the recipe it was started with when the prompt changes later (TASK-0711).
 */
export async function retryableTranslationScopes(scopes: string[]): Promise<Set<string>> {
  if (!scopes.length) return new Set();
  const segments = await sql<(TranslationObservation & { subject: string; maxRejectedOutputs: 1 | 3 })[]>`
    SELECT s.receipt_id::text AS "receiptId",s.attempt_id AS "attemptId",
      'article:'||t.article_id||'@'||t.revision||'#'||s.segment_index AS subject,
      CASE WHEN s.parent_index IS NULL THEN 3 ELSE 1 END AS "maxRejectedOutputs"
    FROM translations t JOIN enrichment.translation_segments s ON s.article_id=t.article_id AND s.revision=t.revision
      AND s.recipe=t.recipe AND s.source_hash=t.source_hash
    WHERE t.lang='zh' AND t.origin='model' AND NOT t.complete AND t.body_html<>''
      AND ('article:'||t.article_id||'@'||t.revision)=ANY(${scopes}::text[])
      AND s.state='failed' AND s.replacement_plan IS NULL AND s.receipt_id IS NOT NULL AND s.attempt_id IS NOT NULL`;
  const subjects = await retryableTranslationSubjects(segments);
  return new Set([...subjects].map((subject) => subject.slice(0, subject.lastIndexOf("#"))));
}

interface StoredSegment {
  segment_index: number;
  segment_hash: string;
  state: "complete" | "failed" | "unknown";
  failed_attempts: number;
  attempt_id: string | null;
  receipt_id: string | null;
  response_text: string | null;
  response_hash: string | null;
  restored_html: string | null;
  restored_hash: string | null;
  parent_index: number | null;
  replacement_plan: unknown;
}

function segmentAt(run: TranslationSession, index: number): SourceSegment | undefined {
  const count = run.source.segments.length;
  if (index < count) return run.source.segments[index];
  const parent = run.source.segments[Math.floor((index - count) / 2)];
  return parent && translationReplacement(parent, count)?.find((part) => part.index === index);
}

function replacementPlan(run: TranslationSession, index: number) {
  const parent = run.source.segments[index],
    children = parent && translationReplacement(parent, run.source.segments.length);
  return children
    ? { format: "half-v1", children: children.map((part) => ({ index: part.index, sourceHash: part.sourceHash, referenceHash: sha256(part.reference) })) }
    : null;
}

async function activeSegment(run: TranslationSession, segment: SourceSegment, tx: Tx) {
  const parent = segment.parentIndex ?? segment.index;
  const [row] = await tx`SELECT replacement_plan FROM enrichment.translation_segments
    WHERE article_id=${run.body.id} AND revision=${run.body.revision} AND recipe=${run.recipe}
      AND source_hash=${run.source.sourceHash} AND segment_index=${parent}`;
  return segment.parentIndex === undefined
    ? !row?.replacement_plan
    : !!row?.replacement_plan && stableJson(row.replacement_plan) === stableJson(replacementPlan(run, parent));
}

/** A post body's translation consumes only the main URL; source permission locks precede the content lock. */
async function commitTranslationBody<T>(body: CurrentBody, write: (tx: Tx) => Promise<T>): Promise<T | null> {
  if (!body.x_post) return commitBodyResult(body, write);
  const result = await sql.begin(async (tx) => {
    await lockNewsProcessingPermissions([body.id], tx, "body");
    const locked = await manualMaterialSnapshot(body.id, tx);
    const current = locked?.revision === body.revision ? await readCurrentBody(body.id, tx) : null;
    if (!current || current.source_id !== body.source_id || current.body_html !== body.body_html) return { value: null };
    return { value: await write(tx) };
  });
  return result.value;
}

/**
 * Claim a target identity before paid work; source-provided translations are never replaced. A stored translation of
 * this exact revision and source text, in the current manifest format, keeps the recipe it was started with
 * (TASK-0711): a prompt change applies to new translations, so it neither hides that text nor buys it again, and an
 * unfinished one carries on where it stopped. Each request's receipt records the prompt it was actually sent with.
 */
export async function beginTranslation(body: CurrentBody, recipe: string): Promise<TranslationSession | null> {
  if (!body.body_html || !recipe) return null;
  const runtimeControl = await requireRuntimeRunning("news", ["processing"]);
  const session: TranslationSession = {
    runtimeControl,
    body: { ...body, body_html: body.body_html },
    recipe,
    source: translationSourceManifest(body.body_html),
  };
  if (!session.source.segments.length) return null;
  const claimed = await commitTranslationBody(body, async (tx) => {
    await assertRuntimeControl(tx, runtimeControl);
    const [current] = await tx`SELECT revision,recipe,source_hash,origin FROM translations WHERE article_id=${body.id} AND lang='zh' FOR UPDATE`;
    if (current?.origin === "source" || current?.revision > body.revision) return false;
    if (current?.revision === body.revision && current.recipe === recipe && current.source_hash === session.source.sourceHash) return true;
    if (
      current?.origin === "model" &&
      current.revision === body.revision &&
      current.source_hash === session.source.sourceHash &&
      typeof current.recipe === "string" &&
      current.recipe.startsWith(`${TRANSLATION_MANIFEST_FORMAT}:`) &&
      recipe.startsWith(`${TRANSLATION_MANIFEST_FORMAT}:`)
    ) {
      session.recipe = current.recipe;
      return true;
    }
    await tx`INSERT INTO translations(article_id,lang,revision,complete,origin,recipe,source_hash)
      VALUES(${body.id},'zh',${body.revision},false,'model',${recipe},${session.source.sourceHash})
      ON CONFLICT(article_id,lang) DO UPDATE SET revision=EXCLUDED.revision,complete=false,origin='model',recipe=EXCLUDED.recipe,
        source_hash=EXCLUDED.source_hash,manifest=NULL,body_html=NULL,body_text=NULL,receipt_id=NULL`;
    if (current) await emit("articleChanged", { id: body.id, kind: "body", reason: "translation identity changed" }, tx);
    return true;
  });
  return claimed ? session : null;
}

async function withCurrentTranslation<T>(run: TranslationSession, write: (tx: Tx) => Promise<T>): Promise<T | null> {
  return commitTranslationBody(run.body, async (tx) => {
    if (run.runtimeControl) await assertRuntimeControl(tx, run.runtimeControl);
    const rows = await tx`SELECT article_id FROM translations WHERE article_id=${run.body.id} AND lang='zh' AND revision=${run.body.revision}
      AND recipe=${run.recipe} AND source_hash=${run.source.sourceHash} AND origin='model' FOR UPDATE`;
    return rows.length ? write(tx) : null;
  });
}

/**
 * `fits`: the stored block is of the block the body has at that position now. A block's fingerprint follows from the
 * body and the recipe alone, so a row that does not fit means the code that cuts or writes blocks changed under stored
 * rows (what TASK-1092 repaired). Such rows are a fault to repair, never something to buy over (TASK-1093).
 */
export async function translationCheckpoints(run: TranslationSession, tx: Db = sql) {
  const rows = await tx<
    StoredSegment[]
  >`SELECT segment_index,segment_hash,state,failed_attempts,attempt_id,receipt_id::text AS receipt_id,response_text,response_hash,restored_html,restored_hash,parent_index,replacement_plan
    FROM enrichment.translation_segments WHERE article_id=${run.body.id} AND revision=${run.body.revision}
      AND recipe=${run.recipe} AND source_hash=${run.source.sourceHash} ORDER BY segment_index`;
  return rows.map((row): TranslationCheckpoint & { failedAttempts: number; replacement: boolean; receiptId: string | null; fits: boolean } => {
    const segment = segmentAt(run, row.segment_index);
    if (row.replacement_plan && (row.parent_index !== null || stableJson(row.replacement_plan) !== stableJson(replacementPlan(run, row.segment_index))))
      throw new Error("Invalid translation replacement identity");
    const restored = segment && row.response_text !== null ? restoreTranslationText(segment.html, { text: row.response_text }) : null;
    const verified =
      row.attempt_id !== null &&
      (segment?.parentIndex ?? null) === row.parent_index &&
      restored !== null &&
      restored === row.restored_html &&
      sha256(restored) === row.restored_hash &&
      sha256(row.response_text!) === row.response_hash;
    return {
      index: row.segment_index,
      sourceHash: row.segment_hash,
      revision: run.body.revision,
      recipe: run.recipe,
      state: row.state === "complete" && !verified ? "pending" : row.state,
      text: row.response_text ?? "",
      failedAttempts: row.failed_attempts,
      replacement: !!row.replacement_plan,
      receiptId: row.receipt_id,
      fits: row.segment_hash === segment?.sourceHash,
    };
  });
}

/** Only a checked response supplied by the actual gateway caller becomes a reusable checkpoint. */
export async function saveTranslationSegment(run: TranslationSession, index: number, reply: ChatJsonResult<{ text: string }>): Promise<boolean> {
  const segment = segmentAt(run, index);
  const restored = segment && restoreTranslationText(segment.html, reply.data);
  if (!segment || restored == null) return false;
  return (
    (await withCurrentTranslation(run, async (tx) => {
      if (!(await activeSegment(run, segment, tx))) return false;
      const settled = await settleTranslationResponse(tx, reply, { accepted: true });
      if (!settled) return false;
      await tx`INSERT INTO enrichment.translation_segments(article_id,revision,recipe,source_hash,segment_index,segment_hash,state,
      receipt_id,attempt_id,failed_attempts,response_text,response_hash,restored_html,restored_hash,parent_index)
      VALUES(${run.body.id},${run.body.revision},${run.recipe},${run.source.sourceHash},${index},${segment.sourceHash},'complete',
        ${reply.receiptId},${reply.attemptId},${settled.rejected},${reply.data.text},${sha256(reply.data.text)},${restored},${sha256(restored)},${segment.parentIndex ?? null})
      ON CONFLICT(article_id,revision,recipe,source_hash,segment_index) DO UPDATE SET state='complete',receipt_id=EXCLUDED.receipt_id,attempt_id=EXCLUDED.attempt_id,failed_attempts=EXCLUDED.failed_attempts,
        response_text=EXCLUDED.response_text,response_hash=EXCLUDED.response_hash,restored_html=EXCLUDED.restored_html,
        restored_hash=EXCLUDED.restored_hash,last_error=NULL,updated_at=now()`;
      return true;
    })) ?? false
  );
}

export async function recordTranslationFailure(
  run: TranslationSession,
  index: number,
  state: "failed" | "unknown",
  receiptId: number | null,
  error: string,
  attemptId: string | null = null,
) {
  const segment = segmentAt(run, index);
  if (!segment) throw new Error("Translation segment does not exist");
  return withCurrentTranslation(run, async (tx) => {
    if (!(await activeSegment(run, segment, tx))) return null;
    const settled =
      state === "failed" && receiptId !== null ? await settleTranslationResponse(tx, { receiptId, attemptId }, { accepted: false, reason: error }) : null;
    if (state === "failed" && !settled) return null;
    await tx`INSERT INTO enrichment.translation_segments(article_id,revision,recipe,source_hash,segment_index,segment_hash,state,receipt_id,attempt_id,failed_attempts,last_error,parent_index)
      VALUES(${run.body.id},${run.body.revision},${run.recipe},${run.source.sourceHash},${index},${segment.sourceHash},${state},${receiptId},${attemptId},
        ${settled?.rejected ?? 0},${error.slice(0, 300)},${segment.parentIndex ?? null})
      ON CONFLICT(article_id,revision,recipe,source_hash,segment_index) DO UPDATE SET state=EXCLUDED.state,receipt_id=EXCLUDED.receipt_id,attempt_id=EXCLUDED.attempt_id,
        failed_attempts=CASE WHEN EXCLUDED.state='failed' THEN EXCLUDED.failed_attempts ELSE translation_segments.failed_attempts END,
        last_error=EXCLUDED.last_error,updated_at=now()
      WHERE translation_segments.state<>'complete'`;
  });
}

/**
 * Paid answers of an earlier revision of this article that still fit a block of the current one (TASK-0711): the same
 * recipe, the same block text and the same block before it (so the same reference line). A batch would otherwise buy
 * such a block again only because a neighbour in its batch changed; per-block reuse on revision stays (BR-ENR-18).
 */
export async function earlierRevisionAnswers(run: TranslationSession, leaves: readonly SourceSegment[]) {
  const rows = await sql<
    { revision: number; source_hash: string; segment_index: number; segment_hash: string; receipt_id: string; attempt_id: string; response_text: string }[]
  >`SELECT revision,source_hash,segment_index,segment_hash,receipt_id::text AS receipt_id,attempt_id,response_text
    FROM enrichment.translation_segments WHERE article_id=${run.body.id} AND revision<${run.body.revision} AND recipe=${run.recipe}
      AND state='complete' AND parent_index IS NULL AND replacement_plan IS NULL
      AND receipt_id IS NOT NULL AND attempt_id IS NOT NULL AND response_text IS NOT NULL
    ORDER BY revision DESC,segment_index`;
  const at = new Map(rows.map((row) => [`${row.revision}:${row.source_hash}:${row.segment_index}`, row] as const));
  const answers = new Map<number, { text: string; receiptId: number; attemptId: string }>();
  for (const leaf of leaves) {
    if (leaf.parentIndex !== undefined) continue;
    const before = leaf.index > 0 ? run.source.segments[leaf.index - 1]!.sourceHash : null;
    const found = rows.find(
      (row) =>
        row.segment_hash === leaf.sourceHash &&
        (before === null ? row.segment_index === 0 : at.get(`${row.revision}:${row.source_hash}:${row.segment_index - 1}`)?.segment_hash === before),
    );
    if (found) answers.set(leaf.index, { text: found.response_text, receiptId: Number(found.receipt_id), attemptId: found.attempt_id });
  }
  return answers;
}

/**
 * A batched answer none of whose blocks could be used (TASK-0711): the whole returned output is rejected, which with
 * the batch's one-output limit means the same batch is never bought again; the caller splits it in two.
 */
export async function rejectTranslationBatch(run: TranslationSession, reply: Pick<ChatJsonResult<unknown>, "receiptId" | "attemptId">, reason: string) {
  return withCurrentTranslation(run, async (tx) => !!(await settleTranslationResponse(tx, reply, { accepted: false, reason })));
}

/**
 * One block of an otherwise usable batched answer failed its check (TASK-0711). The answer stays accepted for the
 * blocks that passed; this block records the failure without a rejected output of its own, so from now on it goes out
 * alone, under the one-block request and its own retry limit, and is never packed into a batch again.
 */
export async function recordTranslationBatchBlockFailure(
  run: TranslationSession,
  index: number,
  reply: Pick<ChatJsonResult<unknown>, "receiptId" | "attemptId">,
  error: string,
) {
  const segment = segmentAt(run, index);
  if (!segment) throw new Error("Translation segment does not exist");
  return withCurrentTranslation(run, async (tx) => {
    if (!(await activeSegment(run, segment, tx))) return null;
    await tx`INSERT INTO enrichment.translation_segments(article_id,revision,recipe,source_hash,segment_index,segment_hash,state,receipt_id,attempt_id,failed_attempts,last_error,parent_index)
      VALUES(${run.body.id},${run.body.revision},${run.recipe},${run.source.sourceHash},${index},${segment.sourceHash},'failed',${reply.receiptId},${reply.attemptId},
        0,${error.slice(0, 300)},${segment.parentIndex ?? null})
      ON CONFLICT(article_id,revision,recipe,source_hash,segment_index) DO UPDATE SET state='failed',receipt_id=EXCLUDED.receipt_id,attempt_id=EXCLUDED.attempt_id,
        last_error=EXCLUDED.last_error,updated_at=now()
      WHERE translation_segments.state<>'complete'`;
    return true;
  });
}

/** Keep the parent received; only the current known truncation can choose its two deterministic children. */
export async function replaceTranslationSegment(run: TranslationSession, index: number, reply: ChatJsonResult<unknown>) {
  const segment = run.source.segments[index],
    plan = replacementPlan(run, index);
  if (!segment || !plan) return false;
  return withCurrentTranslation(run, async (tx) => {
    if (!(await canReplaceTranslationResponse(tx, reply))) return false;
    const [existing] = await tx`SELECT replacement_plan,receipt_id,attempt_id FROM enrichment.translation_segments
      WHERE article_id=${run.body.id} AND revision=${run.body.revision} AND recipe=${run.recipe}
        AND source_hash=${run.source.sourceHash} AND segment_index=${index}`;
    if (existing?.replacement_plan)
      return stableJson(existing.replacement_plan) === stableJson(plan) && existing.receipt_id === reply.receiptId && existing.attempt_id === reply.attemptId;
    await tx`INSERT INTO enrichment.translation_segments(article_id,revision,recipe,source_hash,segment_index,segment_hash,state,receipt_id,attempt_id,replacement_plan,last_error)
      VALUES(${run.body.id},${run.body.revision},${run.recipe},${run.source.sourceHash},${index},${segment.sourceHash},'failed',
        ${reply.receiptId},${reply.attemptId},${tx.json(plan)},'truncated; one replacement')
      ON CONFLICT(article_id,revision,recipe,source_hash,segment_index) DO UPDATE SET replacement_plan=EXCLUDED.replacement_plan,
        state='failed',receipt_id=EXCLUDED.receipt_id,attempt_id=EXCLUDED.attempt_id,last_error=EXCLUDED.last_error,updated_at=now()`;
    return true;
  });
}

export async function finishTranslation(run: TranslationSession): Promise<boolean> {
  return (
    (await withCurrentTranslation(run, async (tx) => {
      const checkpoints = await translationCheckpoints(run, tx),
        replacements = checkpoints.filter((part) => part.replacement).map((part) => part.index);
      const leaves = translationLeaves(run.source, replacements);
      if (!leaves) return false;
      const ordered = leaves.map((part) => checkpoints.find((checkpoint) => checkpoint.index === part.index));
      const complete =
        ordered.every((part) => !!part) &&
        assembleTranslation(run.body.body_html, { revision: run.body.revision, recipe: run.recipe }, ordered as TranslationCheckpoint[], replacements);
      const assembled =
        complete || assemblePartialTranslation(run.body.body_html, { revision: run.body.revision, recipe: run.recipe }, checkpoints, replacements);
      if (!assembled) return false;
      // What is stored is what was proved: the sanitised body in the translation's own written form (translationHtml).
      const tree = cheerio.load(sanitizeBody(assembled.html), null, false),
        html = translationHtml(tree);
      if (html !== assembled.html) return false; // Sanitisation must not silently remove source structure.
      // A whole translation of this revision, recipe and source gives way only to another whole one, as a finished block
      // gives way to no failure (recordTranslationFailure): what is unfinished never takes its place (TASK-1093).
      const changed = await tx`UPDATE translations SET body_html=${html},body_text=${tree.root().text().trim()},complete=${!!complete},
      manifest=${tx.json(assembled.manifest)},created_at=now() WHERE article_id=${run.body.id} AND lang='zh'
        AND (${!!complete} OR complete IS NOT TRUE)
        AND (body_html,body_text,complete,manifest) IS DISTINCT FROM (${html},${tree.root().text().trim()},${!!complete},${tx.json(assembled.manifest)})`;
      if (changed.count) await emit("articleChanged", { id: run.body.id, kind: "body", reason: "body translation" }, tx);
      return !!complete;
    })) ?? false
  );
}

/** Only the promoted/read-safe fields cross the enrichment port; never checkpoint or receipt rows. */
export async function readStoredTranslation(articleId: string, db: Db = sql): Promise<StoredTranslation | null> {
  const [row] = await db<StoredTranslation[]>`SELECT revision,body_html,complete,origin,recipe,source_hash,manifest
    FROM translations WHERE article_id=${articleId} AND lang='zh'`;
  return row ?? null;
}

/** Read-only validation shared by the administrative preview and the locked update. */
export async function previewTranslationPresentation(body: CurrentBody, nextHtml: string, db: Db, lock = false) {
  if (!body.body_html || body.body_html === nextHtml) return;
  if (lock) await db`SELECT article_id FROM translations WHERE article_id=${body.id} AND lang='zh' FOR UPDATE`;
  const stored = await readStoredTranslation(body.id, db);
  if (stored?.origin !== "model" || stored.revision !== body.revision) return;
  if (!stored.recipe || stored.source_hash !== translationSourceManifest(body.body_html).sourceHash) throw new PresentationMismatch();
  const old: TranslationSession = { body: { ...body, body_html: body.body_html }, recipe: stored.recipe, source: translationSourceManifest(body.body_html) };
  const saved = await translationCheckpoints(old, db),
    replacements = saved.filter((row) => row.replacement).map((row) => row.index);
  const oldLeaves = translationLeaves(old.source, replacements);
  if (!oldLeaves) throw new PresentationMismatch();
  const ordered = oldLeaves.map((leaf) => saved.find((row) => row.index === leaf.index)).filter((row): row is (typeof saved)[number] => !!row);
  const original = stored.complete
    ? assembleTranslation(body.body_html, { revision: body.revision, recipe: stored.recipe }, ordered, replacements)
    : assemblePartialTranslation(body.body_html, { revision: body.revision, recipe: stored.recipe }, saved, replacements);
  if (!original && !stored.body_html) return;
  if (!original || (stored.body_html && (original.html !== stored.body_html || stableJson(original.manifest) !== stableJson(stored.manifest))))
    throw new PresentationMismatch();
  const plan = presentationPlan(body.body_html, nextHtml, { revision: body.revision, recipe: stored.recipe }, saved);
  return { stored, old, plan, saved };
}

/** The caller holds the material row; a mismatch aborts that update, never buys another translation. */
export async function refreshTranslationPresentation(body: CurrentBody, nextHtml: string, db: Db): Promise<void> {
  const preview = await previewTranslationPresentation(body, nextHtml, db, true);
  if (!preview) return;
  const { stored, old, plan } = preview;
  const rows = await db<
    (StoredSegment & { receipt_id: string | null })[]
  >`SELECT segment_index,segment_hash,state,failed_attempts,attempt_id,receipt_id::text AS receipt_id,response_text,response_hash,restored_html,restored_hash,parent_index,replacement_plan
    FROM enrichment.translation_segments WHERE article_id=${body.id} AND revision=${body.revision} AND recipe=${stored.recipe} AND source_hash=${old.source.sourceHash} ORDER BY segment_index`;
  const nextRun: TranslationSession = { ...old, body: { ...old.body, body_html: nextHtml }, source: plan.source };
  const retained = rows.filter((row) => plan.checkpoints.some((part) => part.index === row.segment_index && part.state === "complete"));
  // Identical model inputs can share receipts across articles; lock those receipts in one order.
  for (const row of [...new Map(retained.map((row) => [`${row.receipt_id}:${row.attempt_id}`, row])).values()].sort(
    (a, b) => Number(a.receipt_id) - Number(b.receipt_id),
  )) {
    if (row.receipt_id === null || !(await settleTranslationResponse(db, { receiptId: Number(row.receipt_id), attemptId: row.attempt_id }, { accepted: true })))
      throw new PresentationMismatch();
  }
  for (const row of rows) {
    const checkpoint = plan.checkpoints.find((part) => part.index === row.segment_index);
    const segment = segmentAt(nextRun, row.segment_index);
    const replaced = plan.replacements.includes(row.segment_index);
    if (!segment || (!replaced && checkpoint?.state !== "complete")) continue;
    const restored = checkpoint?.state === "complete" ? restoreTranslationText(segment.html, { text: checkpoint.text }) : null;
    if (checkpoint?.state === "complete" && restored === null) throw new PresentationMismatch();
    const replacement = replaced ? replacementPlan(nextRun, row.segment_index) : null;
    await db`INSERT INTO enrichment.translation_segments(article_id,revision,recipe,source_hash,segment_index,segment_hash,state,receipt_id,attempt_id,failed_attempts,response_text,response_hash,restored_html,restored_hash,parent_index,replacement_plan)
      VALUES(${body.id},${body.revision},${stored.recipe},${plan.source.sourceHash},${row.segment_index},${segment.sourceHash},${replaced ? row.state : "complete"},${row.receipt_id},${row.attempt_id},${row.failed_attempts},${row.response_text},${row.response_hash},${restored},${restored === null ? null : sha256(restored)},${row.parent_index},${replacement ? db.json(replacement) : null})
      ON CONFLICT(article_id,revision,recipe,source_hash,segment_index) DO UPDATE SET segment_hash=EXCLUDED.segment_hash,state=EXCLUDED.state,
        receipt_id=EXCLUDED.receipt_id,attempt_id=EXCLUDED.attempt_id,failed_attempts=EXCLUDED.failed_attempts,response_text=EXCLUDED.response_text,response_hash=EXCLUDED.response_hash,
        restored_html=EXCLUDED.restored_html,restored_hash=EXCLUDED.restored_hash,parent_index=EXCLUDED.parent_index,replacement_plan=EXCLUDED.replacement_plan,last_error=NULL,updated_at=now()`;
  }
  const tree = cheerio.load(sanitizeBody(plan.assembled.html), null, false),
    html = translationHtml(tree);
  if (html !== plan.assembled.html) throw new PresentationMismatch();
  await db`UPDATE translations SET source_hash=${plan.source.sourceHash},body_html=${stored.body_html ? html : null},body_text=${stored.body_html ? tree.root().text().trim() : null},complete=${!!stored.body_html && plan.complete},manifest=${stored.body_html ? db.json(plan.assembled.manifest) : null}
    WHERE article_id=${body.id} AND lang='zh' AND revision=${body.revision} AND origin='model'`;
}
