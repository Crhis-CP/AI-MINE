// News articles whose material stays under 20 characters (Owner 2026-11-08, DEC-78补充·只抓到标题的资讯：重抓正文，抓不到不上,
// TASK-0598). The analysis buys no paid step for them (editorial/analyze.ts awaitsMaterial); here their body is read
// again up to three times with growing gaps, and an article still too short after the last read fails with a reason
// that names its source, so the runs page lists the failures per source and its diagnosis page can retry them.
// Readers never see these articles and never cause a read. The sweep that performs the reads is in jobs/content.ts
// (it needs the processing queue); this file holds the schedule and the settling of an analysis that waited.
import { sql, type Db, type Tx } from "../db.ts";
import { publishArticleTx } from "../publication/publish.ts";
import { audit, auditedCommandsSince } from "../admin/auth.ts";
import { manualProcessingExclusions } from "@amp/backend/admin/content";
import { readSourceDateContext } from "@amp/backend/admin/sources";
import { articleMaterialTooShort, LEGACY_SUMMARY_MIN_CHARS } from "../lib/original-post-admission.ts";

/**
 * Minutes after a read that left the article short before the next read: 30 minutes (a passing outage, host pacing, a
 * page whose text is posted shortly after its title), 3 hours (a longer outage or cooling host), 12 hours (overnight
 * maintenance, attachments added the next working morning). Four reads in about 16 hours in all, so a host sees at
 * most three extra requests per article and a news item that turns readable still arrives within its news day.
 */
export const BODY_REREAD_DELAYS_MINUTES: readonly number[] = Object.freeze([30, 180, 720]);
/** The processing note of an article waiting for its next read; the sweep selects on this prefix. */
export const BODY_REREAD_NOTE = "body_retry:";
/** The failure reason prefix; the runs page groups failures by their reason. */
export const BODY_UNREADABLE = "body_unreadable:";
export const BODY_REREAD_ACTION = "content.body-reread";
export const BODY_UNREADABLE_ACTION = "content.body-unreadable";
/** Re-reads queued per five-minute sweep: background work behind live extraction (host pacing still applies). */
export const BODY_REREAD_BATCH = 50;

const subject = (articleId: string) => `content:${articleId}`;

export const bodyRereadNote = (next: number) => `${BODY_REREAD_NOTE} 正文不足 ${LEGACY_SUMMARY_MIN_CHARS} 字，等待第 ${next} 次重读`;

export type UnreadableCause = "unfetchable" | "not_permitted";
/** The reason shown on the runs page: the reads made and the source, so failures group per source. */
export function bodyUnreadableReason(rereads: number, sourceName: string, cause?: UnreadableCause): string {
  const what = cause === "unfetchable" ? "来源页面不能重读" : cause === "not_permitted" ? "来源权限不允许重读" : `重读 ${rereads} 次`;
  return `${BODY_UNREADABLE} 正文读取失败（${what}）｜信源：${sourceName}`.slice(0, 500);
}

/** When the next read is due after `rereads` scheduled reads of this cycle, or null when none is left. */
export function nextBodyReread(rereads: number, now: Date): Date | null {
  const minutes = BODY_REREAD_DELAYS_MINUTES[rereads];
  return minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000);
}

/** Scheduled reads since the article last failed as unreadable: a retry from its diagnosis page starts a new cycle. */
export const bodyRereadsInCycle = (articleId: string, db: Db = sql) =>
  auditedCommandsSince("worker", BODY_REREAD_ACTION, subject(articleId), BODY_UNREADABLE_ACTION, db);

/** Records one scheduled read (the caller queues it in the same transaction). */
export async function recordBodyReread(db: Db, articleId: string, attempt: number, inputRevision: number) {
  await audit(
    "worker",
    BODY_REREAD_ACTION,
    subject(articleId),
    `正文不足 ${LEGACY_SUMMARY_MIN_CHARS} 字，按计划重读`,
    null,
    { attempt, inputRevision },
    undefined,
    db,
  );
}

/** Ends the waiting and refreshes the public projection in the caller's publication-fenced transaction. */
export async function failUnreadableBody(
  db: Tx,
  article: { id: string; revision: number; sourceName: string },
  rereads: number,
  cause?: UnreadableCause,
): Promise<boolean> {
  const reason = bodyUnreadableReason(rereads, article.sourceName, cause);
  const rows = await db`UPDATE articles SET processing_state='failed',processing_error=${reason},processing_attempts=0,
      processing_retry_at=NULL,processing_queued_at=NULL
    WHERE id=${article.id} AND revision=${article.revision} AND processing_state='analyzed' RETURNING id`;
  if (!rows.length) return false;
  await audit(
    "worker",
    BODY_UNREADABLE_ACTION,
    subject(article.id),
    reason,
    null,
    { inputRevision: article.revision, rereads, cause: cause ?? null },
    undefined,
    db,
  );
  await publishArticleTx(db, article.id);
  return true;
}

/**
 * After an analysis committed an article as waiting for material: the next read is scheduled, or after the last one the
 * article fails. Returns the content job state.
 */
export async function settleShortBody(articleId: string, revision: number, now = new Date()): Promise<"awaiting-body" | "body-unreadable" | "stale"> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('withdrawal-membership'))`;
    const [a] = await tx<{ source_id: string; body_text: string | null; excerpt: string | null }[]>`
      SELECT source_id,body_text,excerpt FROM articles
      WHERE id=${articleId} AND revision=${revision} AND processing_state='analyzed' AND x_post IS NULL FOR UPDATE`;
    if (!a || !articleMaterialTooShort(a.body_text, a.excerpt) || (await manualProcessingExclusions([articleId], tx)).length) return "stale";
    const rereads = await bodyRereadsInCycle(articleId, tx);
    const due = nextBodyReread(rereads, now);
    if (!due) {
      const source = await readSourceDateContext(a.source_id, tx);
      return (await failUnreadableBody(tx, { id: articleId, revision, sourceName: source?.name ?? a.source_id }, rereads)) ? "body-unreadable" : "stale";
    }
    await tx`UPDATE articles SET processing_error=${bodyRereadNote(rereads + 1)},processing_retry_at=${due} WHERE id=${articleId} AND revision=${revision}`;
    return "awaiting-body";
  });
}
