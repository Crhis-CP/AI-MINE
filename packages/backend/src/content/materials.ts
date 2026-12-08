export {
  correctedSourceTime,
  saveCorrectedSourceTime,
  dateCorrectionMaterial,
  applyCorrectedMaterialDate,
  resetMaterialProcessing,
  type CorrectionMaterial,
} from "./date-correction.ts";
import { audit } from "../admin/auth.ts";
import { emit } from "../modules.ts";
import { refreshTranslationPresentation } from "../editorial/translation-store.ts";
export { PresentationMismatch } from "../editorial/presentation.ts";
import { decideTimeline } from "./timeline.ts";
export { AUTOMATIC_BACKFILL_REASONS, decideTimeline, isHistorical, STALE_ON_DISCOVERY_MS, FUTURE_TOLERANCE_MS, type TimelineDecision } from "./timeline.ts";
import { runtimeControlSnapshot, assertRuntimeControl, type RuntimeControlSnapshot } from "../operations/lane-controls.ts";
import {
  readSourceDateContext,
  sourceDateConfiguration,
  lockSourceNotArchived,
  lockSourceCollectionActive,
  readCurrentSourcePolicy,
  lockCurrentSourcePolicies,
  evaluateSourcePolicy,
} from "@amp/backend/admin/sources";
import { validatedPost, postContentIdentity, postBodyHtml, withStoredPostArticle, type PostArticle } from "./post-material.ts";
// The single entrance for new material from every channel (collectors, external reports, imports).
// It owns identity, revisions and the timeline rule, so no entrance can bypass them.
import { sql, type Db, type Tx } from "../db.ts";
import { newArticleId, sha256, stableJson } from "../lib/ids.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { collapseWhitespace } from "../lib/text.ts";
import { MaterialSourceDateInput, MaterialUpdateResult, SourceDateEvidence } from "@amp/contracts/time-assertion";
import { prepareDateMutation, commitDateObservation, materialSourceTime } from "./date-evidence.ts";
export { updateMaterialSourceDate, materialDateHeads, compactDateObservations } from "./date-evidence.ts";
export { markSourceEditorialResume } from "./grouping.ts";

export interface MediaItem {
  kind: "image" | "video";
  url: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  poster?: string | null;
}

/** Explicit original-post material; ordinary article text must not be inferred to be a post. */
export interface XPostData {
  tweetId: string;
  authorName: string;
  handle: string;
  avatarUrl?: string | null;
  text: string;
  quoted?: { authorName: string; handle: string; text: string; url: string; media?: MediaItem[] } | null;
  media?: MediaItem[];
  lang?: string | null;
  replyTo?: string | null;
}

export interface MaterialInput extends MaterialSourceDateInput {
  sourceId: string;
  url: string;
  title: string;
  identityKey?: string;
  author?: string | null;
  language?: string | null;
  publishedAt?: Date | null;
  sourceUpdatedAt?: Date | null;
  excerpt?: string | null;
  bodyHtml?: string | null;
  bodyText?: string | null;
  bodyStatus?: "pending" | "ok" | "unconfirmed" | "none";
  media?: MediaItem[];
  xPost?: XPostData | null;
  raw?: unknown;
  collectionDetail?: { rules: string; checkedAt: string };
  /** news_link: an official original a public news report links, matched to a policy source (TASK-0923). */
  via: "fetch" | "ingest" | "import" | "news_link";
  discoveredAt?: Date;
  /** Explicit backfill: first import of a new source, or a report flagged as backfill. */
  backfill?: string | null;
  /** Keep an existing id when importing history. */
  id?: string;
}

interface BaseMaterialResult {
  presentationChanged?: boolean;
  articleId: string;
  created: boolean;
  revised: boolean;
  backfill: boolean;
}
export type MaterialResult = MaterialUpdateResult;

/** Called in the actual news hot_signal → editorial update transaction; records intent, never queues work. */
export type SourceEditorialResumeMarker = (sourceId: string, db: Db) => Promise<number>;

/** Identity of stored content: the revision changes exactly when this does. */
export function contentHash(c: Pick<MaterialInput, "title" | "bodyText" | "excerpt" | "xPost">): string {
  const parts = [collapseWhitespace(c.title), collapseWhitespace(c.bodyText ?? ""), collapseWhitespace(c.excerpt ?? "")];
  return sha256(c.xPost ? stableJson({ parts, post: postContentIdentity(c.xPost) }) : parts.join("\u0001"));
}

const LOST = "\uFFFD";

/**
 * Whether two renderings of a text differ only where a character was lost in transit: a U+FFFD (a run
 * of them, from an older decode) on either side stands for any one character. Some feeds garble a
 * few characters at random on every load, so no two loads of its articles are the same text.
 */
function sameBarringLoss(a: string | null | undefined, b: string | null | undefined): boolean {
  const chars = (s: string | null | undefined) => Array.from(collapseWhitespace(s ?? "").replace(/\uFFFD+/g, LOST));
  const x = chars(a);
  const y = chars(b);
  return x.length === y.length && x.every((c, i) => c === y[i] || c === LOST || y[i] === LOST);
}

export function identityKeyFor(m: MaterialInput): string {
  if (m.identityKey) return /^(url:|x:)/.test(m.identityKey) ? `source:${m.sourceId}:${m.identityKey}` : m.identityKey;
  const fromUrl = identityKeyForUrl(m.url);
  if (fromUrl) return `source:${m.sourceId}:${fromUrl}`;
  return `src:${m.sourceId}:${sha256(m.url + "\u0001" + m.title).slice(0, 32)}`;
}

/**
 * Stores material. Existing identities get a discovery record, and a new revision only when the
 * stored content really changes. Concurrent reports of the same material are serialised on the row,
 * so every change gets its own revision number. Returns whether processing is needed.
 */
export async function upsertMaterial(m: MaterialInput, db: Db = sql, collectionControl?: RuntimeControlSnapshot): Promise<MaterialResult> {
  const source = await readSourceDateContext(m.sourceId, db);
  if (!source) throw new Error("Material source missing");
  if (m.xPost) {
    if (source.lane !== "news") throw new Error("Original-post material requires the news lane");
    const post = validatedPost(m.xPost);
    m = {
      ...m,
      xPost: post,
      bodyText: post.text,
      bodyHtml: postBodyHtml(post),
    };
  }
  const postPolicy = m.xPost ? await readCurrentSourcePolicy(m.sourceId, db) : null;
  if (m.xPost && !postPolicy) throw new Error("Original-post source permission missing");
  const control = collectionControl ?? (await runtimeControlSnapshot(source.lane, ["collection"], db));
  if (control.lane !== source.lane || control.switches.length !== 1 || control.switches[0] !== "collection") throw new Error("Material control scope mismatch");
  const date = MaterialSourceDateInput.parse({
    sourceDateObservation: m.sourceDateObservation,
    expectedSourceDateVersion: m.expectedSourceDateVersion,
    permissionVersion: m.permissionVersion,
  });
  const run = async (tx: Tx) => {
    await assertRuntimeControl(tx, control);
    if (postPolicy) await lockCurrentSourcePolicies(tx, [{ sourceId: m.sourceId, permissionVersion: postPolicy.permission_version }]);
    if (collectionControl) await lockSourceCollectionActive(tx, m.sourceId);
    await prepareDateMutation(tx, m.sourceId, date);
    if (!collectionControl) await lockSourceNotArchived(tx, m.sourceId);
    if (postPolicy) {
      if ((await readSourceDateContext(m.sourceId, tx))?.lane !== "news") throw new Error("Original-post source lane changed");
      for (const url of new Set([m.url, ...(m.xPost?.quoted ? [m.xPost.quoted.url] : [])]))
        for (const capability of ["store_fulltext", "process_locally"] as const) {
          const decision = await evaluateSourcePolicy(
            {
              source_id: m.sourceId,
              lane: "news",
              capability,
              expected_permission_version: postPolicy.permission_version,
              resource: { url, attachment: false, document_type: null },
            },
            undefined,
            tx,
          );
          if (decision.decision !== "allow") throw new Error("Original-post storage permission denied");
        }
    }
    const result = await upsertIn(tx, m, source.lane === "news");
    if (m.collectionDetail)
      await tx`UPDATE articles SET raw=jsonb_set(
      CASE WHEN raw IS NULL THEN '{}'::jsonb WHEN jsonb_typeof(raw)='object' THEN raw ELSE jsonb_build_object('original',raw) END,
      '{collectionDetail}',${tx.json(m.collectionDetail)}) WHERE id=${result.articleId} AND source_id=${m.sourceId}`;
    const metadata = await commitDateObservation(tx, result.articleId, date, Date.now());
    const [head] = metadata.metadataChanged ? await tx<{ backfill: boolean }[]>`SELECT backfill FROM articles WHERE id=${result.articleId}` : [];
    const { presentationChanged, ...material } = result;
    if (source.lane === "news" && result.revised) await emit("articleChanged", { id: result.articleId, kind: "content", reason: "material revision" }, tx);
    return MaterialUpdateResult.parse({
      ...material,
      ...metadata,
      metadataChanged: metadata.metadataChanged || !!presentationChanged,
      backfill: head?.backfill ?? result.backfill,
    });
  };
  return typeof (db as typeof sql).begin === "function" ? (db as typeof sql).begin(run) : run(db as Tx);
}

async function upsertIn(db: Db, m: MaterialInput, presentation = false): Promise<BaseMaterialResult> {
  let identityKey = identityKeyFor(m);
  // Retain this source's existing material IDs while new sources receive independent identities.
  // Serialise first insertion with compatibility lookup; a foreign source can never claim the row.
  await db`SELECT pg_advisory_xact_lock(hashtext(${identityKey}))`;
  if (!m.identityKey || /^(url:|x:)/.test(m.identityKey)) {
    const legacy = m.identityKey ?? identityKeyForUrl(m.url);
    if (legacy) {
      const [own] = await db`SELECT identity_key FROM articles WHERE source_id=${m.sourceId} AND identity_key=${legacy}`;
      if (own) identityKey = legacy;
    }
  }
  const discoveredAt = m.discoveredAt ?? new Date();
  const title = collapseWhitespace(m.title).slice(0, 1000) || m.url;

  const t = decideTimeline(m.publishedAt, discoveredAt, m.backfill);
  const newId = m.id ?? newArticleId();
  const hash = contentHash({ title, bodyText: m.bodyText, excerpt: m.excerpt, xPost: m.xPost });
  const [inserted] = await db<{ id: string }[]>`
    INSERT INTO articles (id, source_id, identity_key, url, title, author, language, published_at, published_at_claim,
      discovered_at, source_updated_at, timeline_at, backfill, backfill_reason, revision, content_hash, excerpt,
      body_text, body_html, body_status, media, raw, x_post)
    VALUES (${newId}, ${m.sourceId}, ${identityKey}, ${m.url}, ${title}, ${m.author ?? null}, ${m.language ?? null},
      ${t.publishedAt}, ${m.publishedAt ?? null}, ${discoveredAt}, ${m.sourceUpdatedAt ?? null}, ${t.timelineAt},
      ${t.backfill}, ${t.backfillReason}, 1, ${hash}, ${m.excerpt ?? null}, ${m.bodyText ?? null}, ${m.bodyHtml ?? null},
      ${m.bodyStatus ?? (m.bodyText ? "ok" : m.xPost ? "none" : "pending")}, ${db.json((m.media ?? []) as never)},
      ${m.raw === undefined ? null : db.json(m.raw as never)}, ${m.xPost ? db.json(m.xPost as never) : null})
    ON CONFLICT (identity_key) DO NOTHING RETURNING id`;
  if (inserted) {
    await db`INSERT INTO article_revisions (article_id, revision, content_hash, title, body_text, x_post)
             VALUES (${newId}, 1, ${hash}, ${title}, ${m.bodyText ?? null}, ${m.xPost ? db.json(m.xPost as never) : null})`;
    await db`INSERT INTO article_discoveries (article_id, source_id, via, discovered_at)
             VALUES (${newId}, ${m.sourceId}, ${m.via}, ${discoveredAt}) ON CONFLICT DO NOTHING`;
    return { articleId: newId, created: true, revised: false, backfill: t.backfill };
  }

  const [existing] = await db<
    {
      id: string;
      source_id: string;
      revision: number;
      content_hash: string | null;
      backfill: boolean;
      title: string;
      body_text: string | null;
      excerpt: string | null;
      x_post: XPostData | null;
      x_article: PostArticle;
    }[]
  >`
    SELECT id, source_id, revision, content_hash, backfill, title, body_text, excerpt, x_post, x_article FROM articles WHERE identity_key = ${identityKey} FOR UPDATE`;
  await db`INSERT INTO article_discoveries (article_id, source_id, via, discovered_at)
           VALUES (${existing!.id}, ${m.sourceId}, ${m.via}, ${discoveredAt}) ON CONFLICT DO NOTHING`;
  const unchanged: BaseMaterialResult = { articleId: existing!.id, created: false, revised: false, backfill: existing!.backfill };
  // Another source listing the same material (an aggregator, a translated mirror, a hot signal) is a
  // discovery only: its title and summary are its own rendering, and taking them made the article flip
  // between the two sources' versions on every fetch. Only the article's own source revises it.
  if (existing!.source_id !== m.sourceId) return unchanged;
  // A news report's link to an official original (TASK-0923) carries no title or body of its own: the URL stands in
  // for the title until the original is archived, so it must never revise a material the source already lists.
  if (m.via === "news_link") return unchanged;
  // What the row will hold after this report: a listing without body keeps the stored (extracted) body.
  const nextPost = m.xPost === undefined ? existing!.x_post : m.xPost;
  const article = nextPost && nextPost.tweetId === existing!.x_post?.tweetId ? existing!.x_article : null;
  const bodyText = nextPost ? withStoredPostArticle(nextPost.text, article) : (m.bodyText ?? existing!.body_text);
  // The typed post is canonical; a generic listing refresh cannot replace it or drop its acquired article.
  if (nextPost) m = { ...m, bodyText, bodyHtml: postBodyHtml(nextPost, article), bodyStatus: m.bodyStatus ?? (bodyText ? "ok" : "none") };
  const excerpt = m.excerpt ?? existing!.excerpt;
  const next = contentHash({ title, bodyText, excerpt, xPost: nextPost });
  const postChanged = m.xPost !== undefined && stableJson(nextPost) !== stableJson(existing!.x_post);
  if (existing!.content_hash === next) {
    if (postChanged) await db`UPDATE articles SET x_post=${nextPost ? db.json(nextPost as never) : null},updated_at=now() WHERE id=${existing!.id}`;
    const presentationChanged =
      presentation &&
      !!(m.bodyHtml?.trim() || m.media?.length) &&
      (await updateMaterialPresentation(
        existing!.id,
        {
          html: m.bodyHtml?.trim() ? m.bodyHtml : undefined,
          media: m.bodyHtml?.trim() ? m.media : m.media?.length ? m.media : undefined,
          bodyStatus: m.bodyHtml?.trim() ? m.bodyStatus : undefined,
        },
        db,
      ));
    if (postChanged && presentation) await emit("articleChanged", { id: existing!.id, kind: "body", reason: "post presentation" }, db);
    return { ...unchanged, presentationChanged: presentationChanged || postChanged };
  }
  if (existing!.content_hash === null) {
    // Imported history carries no hash of this form (its collectors normalised differently): the
    // first report here records the baseline instead of a revision, so an import does not send
    // every article a source still lists back to paid analysis. The baseline joins the history, so
    // a later return to it is recognised as a version seen before.
    await db`UPDATE articles SET content_hash = ${next}, excerpt = coalesce(excerpt, ${m.excerpt ?? null}),x_post=${nextPost ? db.json(nextPost as never) : null} WHERE id = ${existing!.id}`;
    await db`INSERT INTO article_revisions (article_id, revision, content_hash, title, body_text, x_post, x_article)
             VALUES (${existing!.id}, ${existing!.revision}, ${next}, ${title}, ${bodyText}, ${nextPost ? db.json(nextPost as never) : null}, ${article ? db.json(article as never) : null}) ON CONFLICT DO NOTHING`;
    return unchanged;
  }
  // Only the current revision is idempotent. A source reverting A → B → A is a new observation.
  // Nor is the stored version with other characters lost in transit, or with them restored.
  if (
    stableJson(postContentIdentity(nextPost)) === stableJson(postContentIdentity(existing!.x_post)) &&
    sameBarringLoss(existing!.title, title) &&
    sameBarringLoss(existing!.body_text, bodyText) &&
    sameBarringLoss(existing!.excerpt, excerpt)
  )
    return unchanged;

  const [row] = await db<{ revision: number }[]>`
    UPDATE articles SET
      title = ${title}, author = coalesce(${m.author ?? null}, author), language = CASE WHEN ${m.language !== undefined} THEN ${m.language ?? null} ELSE language END,
      source_updated_at = ${m.sourceUpdatedAt ?? null}, excerpt = coalesce(${m.excerpt ?? null}, excerpt),
      body_text = coalesce(${m.bodyText ?? null}, body_text),
      body_html = CASE WHEN ${!!nextPost} THEN ${m.bodyHtml ?? null} ELSE coalesce(${m.bodyHtml ?? null}, body_html) END,
      body_status = CASE WHEN ${m.bodyText ?? null}::text IS NULL THEN body_status ELSE ${m.bodyStatus ?? "ok"} END,
      media = CASE WHEN ${m.media ? db.json(m.media as never) : null}::jsonb IS NULL THEN media ELSE ${m.media ? db.json(m.media as never) : null}::jsonb END,
      x_post=${nextPost ? db.json(nextPost as never) : null},x_article=${article ? db.json(article as never) : null},
      grouping_status='pending',grouping_input_revision=NULL,grouping_receipt_id=NULL,grouping_error=NULL,
      selection_adds_value=NULL,selection_value_reason=NULL,grouped_at=NULL,
      revision = revision + 1, content_hash = ${next}, processing_state = 'new', processing_attempts=0, processing_error=NULL, processing_retry_at=NULL, processing_queued_at=NULL, updated_at = now()
    WHERE id = ${existing!.id}
    RETURNING revision`;
  await db`INSERT INTO article_revisions (article_id, revision, content_hash, title, body_text, x_post, x_article)
           VALUES (${existing!.id}, ${row!.revision}, ${next}, ${title}, ${bodyText}, ${nextPost ? db.json(nextPost as never) : null}, ${article ? db.json(article as never) : null})`;
  return { articleId: existing!.id, created: false, revised: true, backfill: existing!.backfill };
}

/** Only representation changes here; language, semantic revision and human decisions remain intact. */
export async function updateMaterialPresentation(
  articleId: string,
  next: { html?: string; media?: MediaItem[]; bodyStatus?: MaterialInput["bodyStatus"] },
  db: Db,
): Promise<boolean> {
  const [body] = await db<
    (CurrentBody & { media: MediaItem[] })[]
  >`SELECT id,source_id,revision,title,language,body_status,body_html,body_text,media FROM articles WHERE id=${articleId} FOR UPDATE`;
  if (!body) return false;
  const html = next.html ?? body.body_html,
    media = next.media ?? body.media,
    status = next.bodyStatus ?? body.body_status;
  if (html === body.body_html && stableJson(media) === stableJson(body.media) && status === body.body_status) return false;
  if (html && html !== body.body_html) await refreshTranslationPresentation(body, html, db);
  await db`UPDATE articles SET body_html=${html},media=${db.json(media as never)},body_status=${status},updated_at=now() WHERE id=${articleId}`;
  if (html && html !== body.body_html) await audit("worker", "content.presentation.updated", `content:${articleId}`, null, null, null, undefined, db);
  if ((await readSourceDateContext(body.source_id, db))?.lane === "news")
    await emit("articleChanged", { id: articleId, kind: "body", reason: "body presentation" }, db);
  return true;
}

/** Hold the material revision while another module commits its result and receipts on this transaction. */
export async function commitProcessingResult<T>(
  articleId: string,
  inputRevision: number,
  state: "blocked" | "analyzed",
  writeResult: (tx: Tx) => Promise<T>,
  beforeMaterialLock?: (tx: Tx) => Promise<void>,
): Promise<{ value: T; stale: boolean }> {
  return sql.begin(async (tx) => {
    await beforeMaterialLock?.(tx);
    const [current] = await tx<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${articleId} FOR UPDATE`;
    const stale = !current || current.revision !== inputRevision;
    const value = await writeResult(tx);
    if (!stale) {
      await tx`UPDATE articles SET processing_state = ${state}, processing_error = NULL WHERE id = ${articleId}`;
    }
    return { value, stale };
  });
}

export interface CurrentBody {
  x_post?: XPostData | null;
  id: string;
  source_id: string;
  revision: number;
  title: string;
  language: string | null;
  body_status: string;
  body_html: string | null;
  body_text: string | null;
}

/** Snapshot for derived body work; the network operation must happen after this read returns. */
export async function readCurrentBody(articleId: string, db: Db = sql): Promise<CurrentBody | null> {
  const [row] = await db<CurrentBody[]>`SELECT id,source_id,revision,title,language,body_status,body_html,body_text,x_post FROM articles WHERE id=${articleId}`;
  if (row?.x_post === null) delete row.x_post;
  return row ?? null;
}

/** Own the content transaction without changing analysis state, errors, attempts or retry timing. */
export async function commitBodyResult<T>(body: Pick<CurrentBody, "id" | "revision" | "body_html">, write: (tx: Tx) => Promise<T>): Promise<T | null> {
  const result = await sql.begin(async (tx) => {
    const [current] = await tx<{ revision: number; body_html: string | null }[]>`
      SELECT revision,body_html FROM articles WHERE id=${body.id} FOR UPDATE`;
    if (!current || current.revision !== body.revision || current.body_html !== body.body_html) return { value: null };
    return { value: await write(tx) };
  });
  return result.value;
}

/** Stored material references only; policy owns its processing and never changes the news state. */
export interface PolicyMaterialReference {
  materialId: string;
  sourceId: string;
  materialRevision: number;
  url: string;
  originalTitle: string;
  discoveredAt: Date;
  sourceDiscoveredAt: Date;
}
export async function policyMaterialReferences(sourceIds: string[], after = { materialId: "", sourceId: "" }, limit = 50): Promise<PolicyMaterialReference[]> {
  if (!sourceIds.length) return [];
  return sql<PolicyMaterialReference[]>`SELECT a.id AS "materialId", d.source_id AS "sourceId", a.revision AS "materialRevision",
    a.url, a.title AS "originalTitle", a.discovered_at AS "discoveredAt", min(d.discovered_at) AS "sourceDiscoveredAt"
    FROM articles a JOIN article_discoveries d ON d.article_id=a.id
    WHERE d.source_id=ANY(${sourceIds}::text[]) AND (a.id,d.source_id)>(${after.materialId},${after.sourceId})
    GROUP BY a.id,d.source_id ORDER BY a.id,d.source_id LIMIT ${Math.min(Math.max(limit, 1), 100)}`;
}
export async function policyMaterialReference(materialId: string, sourceId: string): Promise<PolicyMaterialReference | null> {
  const [row] = await sql<PolicyMaterialReference[]>`SELECT a.id AS "materialId", d.source_id AS "sourceId", a.revision AS "materialRevision",
    a.url,a.title AS "originalTitle",a.discovered_at AS "discoveredAt",min(d.discovered_at) AS "sourceDiscoveredAt"
    FROM articles a JOIN article_discoveries d ON d.article_id=a.id
    WHERE a.id=${materialId} AND d.source_id=${sourceId} GROUP BY a.id,d.source_id`;
  return row ?? null;
}

/** Whether a source discovered this material through the given route (TASK-0923: a news link outside its directory). */
export async function materialDiscoveredVia(materialId: string, sourceId: string, via: MaterialInput["via"], db: Db = sql): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM article_discoveries WHERE article_id=${materialId} AND source_id=${sourceId} AND via=${via} LIMIT 1`;
  return !!row;
}

/** Keep the real stored discovery/revision stable while policy records its provenance. */
export async function lockPolicyMaterial(tx: Tx, reference: PolicyMaterialReference): Promise<void> {
  const [row] = await tx`SELECT a.revision,a.url,a.discovered_at FROM articles a
    WHERE a.id=${reference.materialId} AND EXISTS(SELECT 1 FROM article_discoveries d WHERE d.article_id=a.id AND d.source_id=${reference.sourceId}) FOR SHARE`;
  if (
    !row ||
    row.revision !== reference.materialRevision ||
    row.url !== reference.url ||
    row.discovered_at.toISOString() !== reference.discoveredAt.toISOString()
  )
    throw new Error("Policy material changed");
}

/** Directory-native identities stay separate from a legacy URL-only discovery of another record. */
export async function materialDateIdentityHeads(sourceId: string, identities: string[], db: Db = sql) {
  if (!identities.length) return [];
  return db<{ id: string; identity_key: string; revision: number; source_date_version: string }[]>`
    SELECT id,identity_key,revision,source_date_version FROM articles WHERE source_id=${sourceId} AND identity_key=ANY(${identities}::text[])`;
}

/** Freeze only the source material used by the score input; same transaction fences concurrent source revisions/date changes. */
export async function selectionMaterialSnapshot(articleId: string, db: Db = sql) {
  const [row] = await db<
    {
      id: string;
      revision: number;
      source_date_version: number;
      source_id: string;
      title: string;
      body_text: string | null;
      excerpt: string | null;
      language: string | null;
      published_at: Date | null;
      discovered_at: Date;
    }[]
  >`
  SELECT id,revision,source_date_version,source_id,title,body_text,excerpt,language,published_at,discovered_at FROM articles WHERE id=${articleId} FOR SHARE`;
  return row ?? null;
}

/** Current stored bytes used by a news model request; discoveries are not extra material sources. */
export async function newsMaterialBindings(articleIds: string[], db: Db = sql) {
  if (!articleIds.length) return [];
  return db<{ id: string; source_id: string; revision: number; content_hash: string | null; url: string; source_date_version: string }[]>`
    SELECT id,source_id,revision,content_hash,url,source_date_version FROM articles WHERE id=ANY(${articleIds}::text[]) ORDER BY id`;
}

/** What the event rules in shadow (pipeline/events) compare of a material: identity, times, grouping state, text head. */
export interface ShadowMaterial {
  id: string;
  source_id: string;
  revision: number;
  url: string;
  content_hash: string | null;
  backfill: boolean;
  title: string;
  /** The first `bodyChars` characters of the body (the excerpt when there is no body). */
  body: string;
  published_at: Date | null;
  discovered_at: Date;
  /** Grouping is complete for the current revision (content/grouping.ts confirmedGroupingMaterials). */
  confirmed: boolean;
  grouped_at: Date | null;
}
export async function newsShadowMaterials(ids: string[], bodyChars: number, db: Db = sql): Promise<ShadowMaterial[]> {
  if (!ids.length) return [];
  return db<ShadowMaterial[]>`SELECT id,source_id,revision,url,content_hash,backfill,title,
    left(CASE WHEN body_text<>'' THEN body_text ELSE coalesce(excerpt,'') END,${bodyChars}) AS body,published_at,discovered_at,
    (grouping_status='complete' AND grouping_input_revision=revision) AS confirmed,grouped_at
    FROM articles WHERE id=ANY(${ids}::text[])`;
}

/** Materials discovered since `since`, in any state, newest first, at most `limit` (the event-order sweep's window, pipeline/events/order-repair.ts). */
export async function newsDiscoveredSince(since: Date, limit: number, db: Db = sql): Promise<string[]> {
  const rows = await db<{ id: string }[]>`SELECT id FROM articles WHERE discovered_at>=${since} ORDER BY discovered_at DESC LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

/**
 * The event shadow's recall window (live: the 14 days before a decision): materials discovered in (since, until] whose
 * grouping was confirmed for their current revision by `until` (content/grouping.ts confirmedGroupingMaterials), the only
 * ones whose automatic memberships live recall counts (members bound by hand count whatever their grouping state:
 * pipeline/events/recall.ts adds them). Newest first, archive history (stale on discovery) after everything else, so a
 * large archive import cannot push current reports out of the `limit`.
 */
export async function newsDiscoveredWindow(since: Date, until: Date, limit: number, db: Db = sql) {
  return db<{ id: string; revision: number; grouped_at: Date | null; discovered_at: Date }[]>`
    SELECT id,revision,grouped_at,discovered_at FROM articles
    WHERE discovered_at>${since} AND discovered_at<=${until}
      AND grouping_status='complete' AND grouping_input_revision=revision AND (grouped_at IS NULL OR grouped_at<=${until})
    ORDER BY (backfill AND (published_at IS NULL OR discovered_at-published_at>interval '48 hours')),discovered_at DESC,id LIMIT ${limit}`;
}

/** Other materials with this one's address or stored content hash, any source and age, earliest first, at most `limit`. */
export async function newsDuplicateProbes(articleId: string, limit: number, db: Db = sql) {
  return db<{ id: string; source_id: string; same: "url" | "hash"; published_at: Date | null; discovered_at: Date }[]>`
    SELECT b.id,b.source_id,CASE WHEN b.url=a.url THEN 'url' ELSE 'hash' END AS same,b.published_at,b.discovered_at
    FROM articles a JOIN articles b ON b.id<>a.id AND (b.url=a.url OR b.content_hash=a.content_hash)
    WHERE a.id=${articleId} ORDER BY b.discovered_at,b.id LIMIT ${limit}`;
}

/** The selected, current observation only; policy applies its own legal date semantics. */
export async function readPolicyMaterialDate(materialId: string, sourceId: string): Promise<SourceDateEvidence | null> {
  const source = await sourceDateConfiguration(sourceId);
  if (source?.lane !== "policy" || !source.configHash) return null;
  const [row] = await sql<{ result: unknown }[]>`SELECT o.result FROM articles a
    JOIN content.source_date_observations o ON o.id=a.source_date_observation_id
    WHERE a.id=${materialId} AND a.source_id=${sourceId}
      AND a.source_date_version>0 AND o.article_id=a.id AND o.source_id=a.source_id
      AND o.revision=a.revision AND o.config_hash=${source.configHash}`;
  const evidence = SourceDateEvidence.safeParse((row?.result as { evidence?: unknown } | undefined)?.evidence);
  return evidence.success && evidence.data.interpretation !== "conflict" ? evidence.data : null;
}

export async function manualMaterialSnapshot(articleId: string, db: Db = sql) {
  const [row] = await db<
    { id: string; revision: number; title: string; body_text: string | null }[]
  >`SELECT id,revision,title,body_text FROM articles WHERE id=${articleId} FOR UPDATE`;
  return row ?? null;
}
export async function newsRelationMaterials(ids: string[], db: Db = sql) {
  const rows = await db<
    { id: string; source_id: string; revision: number; source_date_version: number; original_text: string; published_at: Date | null }[]
  >`SELECT id,source_id,revision,source_date_version,published_at,title || E'\n' || coalesce(CASE WHEN body_text<>'' THEN body_text ELSE excerpt END,'') AS original_text FROM articles WHERE id=ANY(${ids}::text[]) ORDER BY id`;
  return Promise.all(
    rows.map(async (row) => {
      const context = await sourceDateConfiguration(row.source_id, db);
      const time =
        context?.lane === "news"
          ? await materialSourceTime(
              { articleId: row.id, sourceId: row.source_id, revision: row.revision, configHash: context.configHash ?? "" },
              Number(row.source_date_version),
              Date.now(),
              db,
            )
          : null;
      return {
        ...row,
        source_date_version: Number(row.source_date_version),
        source_time_label: time ? `${time.label}${time.utc ? "（北京时间）" : ""}` : "日期待核实",
      };
    }),
  );
}
export async function lockNewsModelMaterials(ids: string[], db: Db) {
  return db<{ id: string; revision: number }[]>`SELECT id,revision FROM articles WHERE id=ANY(${ids}::text[]) ORDER BY id FOR SHARE`;
}

/** Grouping and human detachment serialize on the material row without exposing its body. */
export async function lockMaterialForGrouping(db: Db, articleId: string) {
  await db`SELECT 1 FROM articles WHERE id=${articleId} FOR UPDATE`;
}
/** Acquisition owns the retry decision; content owns persistence of its material metadata. */
export async function updateMaterialBodyRetry(db: Db, articleId: string, retry: { attempts: number; error: string } | null) {
  await db`UPDATE articles SET raw=CASE WHEN ${retry !== null}
    THEN jsonb_set(raw,'{dajiala,bodyRetry}',${db.json(retry as never)}) ELSE raw #- '{dajiala,bodyRetry}' END WHERE id=${articleId}`;
}
export async function resetFailedMaterialForRetry(db: Db, articleId: string): Promise<boolean> {
  const [row] = await db`UPDATE articles SET processing_state='new',processing_attempts=0,processing_retry_at=NULL,processing_error=NULL
    WHERE id=${articleId} AND processing_state='failed' RETURNING id`;
  return !!row;
}

export async function prefilterAuditMaterialSources(articleIds: string[], db: Db) {
  if (!articleIds.length) return [];
  return db<{ id: string; source_id: string }[]>`SELECT id,source_id FROM articles WHERE id=ANY(${articleIds}::text[])`;
}
export async function prefilterAuditMaterialCopies(articleIds: string[], db: Db) {
  if (!articleIds.length) return [];
  return db<{ id: string; title: string; excerpt: string | null; body_text: string | null; discovered_at: Date | null }[]>`
    SELECT id,title,excerpt,body_text,discovered_at FROM articles WHERE id=ANY(${articleIds}::text[])`;
}

export interface CollectionDetail {
  identity_key: string;
  title: string;
  published_at: Date | null;
  excerpt: string | null;
  body_status: string;
  rules: string | null;
  checked_at: string | null;
}

/** The owning source's stored fields and successful detail checkpoint, never another source's rendering. */
export async function collectionDetails(sourceId: string, identities: string[]): Promise<Map<string, CollectionDetail>> {
  if (!identities.length) return new Map();
  const rows = await sql<CollectionDetail[]>`SELECT identity_key,title,published_at,excerpt,body_status,
    raw->'collectionDetail'->>'rules' AS rules,raw->'collectionDetail'->>'checkedAt' AS checked_at
    FROM articles WHERE source_id=${sourceId} AND identity_key=ANY(${identities}::text[])`;
  return new Map(rows.map((row) => [row.identity_key, row]));
}

/** Current semantic material for a presentation-only administrative repair. */
export async function presentationMaterialSnapshot(articleId: string, db: Db = sql, lock = false) {
  if (lock) await db`SELECT id FROM articles WHERE id=${articleId} FOR UPDATE`;
  const [row] = await db<(CurrentBody & { excerpt: string | null; media: MediaItem[]; identity_key: string; url: string })[]>`
    SELECT id,source_id,revision,title,language,body_status,body_html,body_text,excerpt,media,identity_key,url
    FROM articles WHERE id=${articleId}`;
  return row ?? null;
}

/** How many reports these sources brought in the window, history imports aside (the daily reconciliation). */
export async function countDiscovered(sourceIds: readonly string[], start: Date, end: Date, db: Db = sql): Promise<number> {
  if (!sourceIds.length) return 0;
  const [row] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM articles
    WHERE source_id = ANY(${sourceIds as string[]}::text[]) AND NOT backfill AND discovered_at >= ${start} AND discovered_at < ${end}`;
  return row!.n;
}
