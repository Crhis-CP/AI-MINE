// The stored text of one article: read with its revision, and written back only while that revision still holds.
import { sql, type Db, type Tx } from "../db.ts";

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
export async function commitBodyResult<T>(
  body: Pick<CurrentBody, "id" | "source_id" | "revision" | "body_html">,
  write: (tx: Tx) => Promise<T>,
  beforeMaterialLock?: (tx: Tx) => Promise<void>,
): Promise<T | null> {
  const result = await sql.begin(async (tx) => {
    await beforeMaterialLock?.(tx);
    const [current] = await tx<Pick<CurrentBody, "source_id" | "revision" | "body_html">[]>`
      SELECT source_id,revision,body_html FROM articles WHERE id=${body.id} FOR UPDATE`;
    if (!current || current.source_id !== body.source_id || current.revision !== body.revision || current.body_html !== body.body_html) return { value: null };
    return { value: await write(tx) };
  });
  return result.value;
}

/** Current stored bytes used by a news model request; discoveries are not extra material sources. */
export async function newsMaterialBindings(articleIds: string[], db: Db = sql) {
  if (!articleIds.length) return [];
  return db<{ id: string; source_id: string; revision: number; content_hash: string | null; url: string; source_date_version: string }[]>`
    SELECT id,source_id,revision,content_hash,url,source_date_version FROM articles WHERE id=ANY(${articleIds}::text[]) ORDER BY id`;
}

export async function manualMaterialSnapshot(articleId: string, db: Db = sql) {
  const [row] = await db<
    { id: string; revision: number; title: string; body_text: string | null }[]
  >`SELECT id,revision,title,body_text FROM articles WHERE id=${articleId} FOR UPDATE`;
  return row ?? null;
}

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
