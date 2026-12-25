import {
  runtimeControlSnapshot,
  assertRuntimeControl,
  RuntimeControlPaused,
  RuntimeControlStale,
  type RuntimeControlSnapshot,
} from "../operations/lane-controls.ts";
// WeChat official accounts. Dajiala (极致了, a paid service) supplies each account's latest posts and
// article bodies; every enabled account is checked once per source interval.
import { sql } from "../db.ts";
import { identityKeyFor, upsertMaterial, updateMaterialBodyRetry } from "@amp/backend/content/materials";
import { updateMaterialSourceDate } from "../content/date-evidence.ts";
import { SourceCollectionPaused, lockSourceCollectionActive, recordSourceCollectionSuccess, readSourceDateContext } from "./store.ts";
import { readCurrentSourcePolicy } from "./permission-store.ts";
import { requireDateCollection } from "./collect.ts";
import { observeSourceDate, previewSourceDate } from "./date-extraction.ts";
import { QUEUES } from "../jobs/queue.ts";
import { enqueueJob as enqueue } from "../jobs/typed-queue.ts";
import { queueProcessing } from "../jobs/content.ts";
import { stripTags } from "../lib/text.ts";
import { sanitizeBody } from "../content/sanitize.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { mpArticle, mpHistory, type MpArticle } from "../providers/dajiala.ts";
import { BudgetExceededError, ProviderRejectedError } from "../providers/receipts.ts";

const MAX_NEW_PER_CHECK = 8;
/** Posts older than this on the first check of an account are history, not news. */
const FIRST_CHECK_WINDOW_MS = 7 * 86400_000;
/** A body missing for a passing reason is fetched again on later checks: this often, while the post is this recent. */
const BODY_RETRIES = 3;
const BODY_RETRY_WINDOW_MS = 3 * 86400_000;

/** The article body, and when it is missing for a reason that may pass (rate limit, server error, lost answer), that reason. */
async function fetchBody(
  url: string,
  sourceId: string,
  identity: string,
  control: RuntimeControlSnapshot,
): Promise<{ body: MpArticle | null; passing: string | null }> {
  try {
    return { body: await mpArticle(url, { subject: sourceId, identity, lane: control.lane, runtimeControl: control }), passing: null };
  } catch (error) {
    if (error instanceof BudgetExceededError || error instanceof RuntimeControlPaused || error instanceof RuntimeControlStale) throw error;
    const final = error instanceof ProviderRejectedError && !error.retryable;
    return { body: null, passing: final ? null : String(error instanceof Error ? error.message : error).slice(0, 200) };
  }
}

export async function checkMpAccount(sourceId: string, reason: "schedule" | "manual") {
  const source = await readSourceDateContext(sourceId);
  if (source?.kind !== "mp_account") return { sourceId, status: "missing" as const };
  if (!source.enabled || source.archived_at) return { sourceId, status: "paused" as const };
  const control = await runtimeControlSnapshot(source.lane, ["collection"]);
  if (control.paused) return { sourceId, status: "paused" as const };
  const ghid = source.config.ghid ?? source.config.wxid;
  if (!ghid) return { sourceId, status: "unconfigured" as const };
  const [run] = await sql<{ id: number }[]>`INSERT INTO fetch_runs (source_id, detail) VALUES (${sourceId}, ${sql.json({ reason })}) RETURNING id`;
  const firstCheck = !source.cursor?.lastCheckedAt;
  let created = 0;
  try {
    const permission = await readCurrentSourcePolicy(sourceId);
    if (!permission) throw new Error("Source date permission missing");
    // One paid list call per account per 10-minute window, whoever asks.
    const window = `${reason === "schedule" ? "s" : "m"}:${Math.floor(Date.now() / 600_000)}`;
    const history = await mpHistory(ghid, { subject: sourceId, window, lane: source.lane, runtimeControl: control });
    const posts = [...history.posts].sort((a, b) => b.post_time - a.post_time);
    let fetched = 0;
    for (const p of posts) {
      if (!p.url || !p.title || fetched >= MAX_NEW_PER_CHECK) continue;
      const epochValue: unknown = p.post_time;
      const epochRaw = typeof epochValue === "string" ? epochValue : String(epochValue ?? "");
      const exactEpoch = typeof epochValue === "string" || Number.isSafeInteger(epochValue);
      const sourceDateObservation = observeSourceDate(source, p.url, epochRaw, `receipt:${history.receiptId}.post[${p.position}].post_time`, {
        format: exactEpoch ? "epoch_seconds" : "unknown",
      });
      sourceDateObservation.observationId = `receipt:${history.receiptId}:post:${p.url}`;
      const time = previewSourceDate(sourceDateObservation);
      const publishedAt = time?.utc ? new Date(time.utc) : null;
      if (firstCheck && publishedAt && Date.now() - publishedAt.getTime() > FIRST_CHECK_WINDOW_MS) continue;
      // Same identity rule as every entrance: the long link without tracking parameters. A known post is
      // skipped, unless its body failed for a passing reason: then it is tried again a few times.
      const key = identityKeyFor({ sourceId, url: p.url, title: p.title, via: "fetch" });
      const legacyKey = identityKeyForUrl(p.url);
      const [known] = key
        ? await sql<
            { id: string; revision: number; source_date_version: string; body_status: string; discovered_at: Date; retry: { attempts: number } | null }[]
          >`
            SELECT id, revision, source_date_version, body_status, discovered_at, raw->'dajiala'->'bodyRetry' AS retry FROM articles WHERE source_id=${sourceId} AND identity_key IN (${key},${legacyKey}) LIMIT 1`
        : [];
      await requireDateCollection(source, permission.permission_version, p.url);
      const date = {
        sourceDateObservation,
        permissionVersion: permission.permission_version,
        expectedSourceDateVersion: Number(known?.source_date_version ?? 0),
      };
      const retryBody =
        !!known?.retry &&
        known.body_status === "none" &&
        known.retry.attempts < BODY_RETRIES &&
        Date.now() - known.discovered_at.getTime() < BODY_RETRY_WINDOW_MS;
      if (known && !retryBody) {
        const result = await updateMaterialSourceDate(known.id, known.revision, date);
        if (result.sourceTimeChanged) await queueProcessing(known.id);
        if (result.metadataChanged && source.lane === "news") await enqueue(QUEUES.republishSource, { lane: "news", sourceId }, { singletonKey: sourceId });
        continue;
      }
      fetched += 1;
      // Without a body the post is listed anyway; analysis works from title and digest.
      const { body, passing } = await fetchBody(p.url, sourceId, p.sn ?? p.url, control);
      if (known && !body?.content) {
        await sql.begin(async (tx) => {
          await assertRuntimeControl(tx, control);
          await lockSourceCollectionActive(tx, sourceId);
          await updateMaterialBodyRetry(tx, known.id, passing ? { attempts: known.retry!.attempts + 1, error: passing } : null);
        });
        continue;
      }
      // Mode 1 bodies are light HTML (paragraphs and image tags).
      const html = body?.content ? sanitizeBody(body.content, p.url) : null;
      const text = body?.content
        ? stripTags(body.content.replace(/<\/p>|<br\s*\/?>/gi, "\n"))
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        : null;
      const res = await upsertMaterial(
        {
          sourceId,
          url: p.url,
          title: p.title,
          author: body?.author ?? null,
          language: "zh",
          publishedAt,
          ...date,
          excerpt: p.digest ?? body?.desc ?? null,
          bodyHtml: html,
          bodyText: text || null,
          bodyStatus: text ? "ok" : "none",
          via: "fetch",
          backfill: firstCheck ? "first-import" : null,
          raw: {
            dajiala: {
              position: p.position,
              sn: p.sn ?? null,
              original: p.original ?? null,
              itemShowType: p.item_show_type ?? null,
              cover: p.cover_url ?? null,
              ...(passing ? { bodyRetry: { attempts: 1, error: passing } } : {}),
            },
          },
        },
        undefined,
        control,
      );
      // A body fetched again arrives as a new revision (analysed again); stop retrying it.
      if (known) await sql`UPDATE articles SET raw = raw #- '{dajiala,bodyRetry}' WHERE id = ${known.id}`;
      if (res.created || res.revised || res.sourceTimeChanged) {
        created += res.created ? 1 : 0;
        await queueProcessing(res.articleId);
      }
      if (res.metadataChanged && source.lane === "news") await enqueue(QUEUES.republishSource, { lane: "news", sourceId }, { singletonKey: sourceId });
    }
    const cursor = {
      ...(source.cursor ?? {}),
      lastCheckedAt: new Date().toISOString(),
      lastPostTime: posts[0]?.post_time ?? source.cursor?.lastPostTime ?? null,
      remainMoney: history.remainMoney,
    };
    await sql.begin(async (tx) => {
      await assertRuntimeControl(tx, control);
      await recordSourceCollectionSuccess(sourceId, cursor, tx);
      await tx`UPDATE fetch_runs SET status = 'ok', finished_at = now(), found_count = ${posts.length}, new_count = ${created} WHERE id = ${run!.id}`;
    });
    return { sourceId, status: "ok" as const, found: posts.length, created, reused: history.reused };
  } catch (error) {
    if (error instanceof SourceCollectionPaused || error instanceof RuntimeControlPaused || error instanceof RuntimeControlStale) {
      await sql`UPDATE fetch_runs SET status='skipped',finished_at=now(),new_count=${created},error='运行控制暂停或变化' WHERE id=${run!.id}`;
      return { sourceId, status: "paused" as const };
    }
    const message = String(error instanceof Error ? error.message : error).slice(0, 500);
    const soft = error instanceof BudgetExceededError || (error instanceof ProviderRejectedError && error.retryable);
    await sql`
      UPDATE sources SET last_fetch_at = now(), last_error = ${message},
        fail_count = CASE WHEN ${soft} THEN fail_count ELSE fail_count + 1 END,
        health = CASE WHEN ${soft} THEN health WHEN fail_count + 1 >= 3 THEN 'failing' ELSE 'degraded' END, updated_at = now()
      WHERE id = ${sourceId} AND enabled AND archived_at IS NULL`;
    await sql`UPDATE fetch_runs SET status = 'failed', finished_at = now(), new_count = ${created}, error = ${message} WHERE id = ${run!.id}`;
    if (soft) throw error; // retried by the queue
    return { sourceId, status: "failed" as const, error: message };
  }
}

/** Every enabled account is checked once per its interval (the paid list call is the cost). */
export async function scheduleMpReconcile(now = new Date()) {
  const rows = await sql<{ id: string; lane: "news" | "policy"; last: string | null; interval_minutes: number }[]>`
    SELECT id, lane, cursor->>'lastCheckedAt' AS last, interval_minutes FROM sources WHERE kind = 'mp_account' AND enabled`;
  let enqueued = 0;
  for (const s of rows) {
    const since = s.last ? now.getTime() - Date.parse(s.last) : Infinity;
    if (since <= s.interval_minutes * 60_000) continue;
    await enqueue(QUEUES.mpCheck, { sourceId: s.id, reason: "schedule", lane: s.lane }, { singletonKey: `mp:${s.id}` });
    enqueued += 1;
  }
  return { enqueued };
}
