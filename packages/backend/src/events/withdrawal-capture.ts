// A withdrawn event keeps hold of its members: what belonged to it is recorded before a regroup can take it elsewhere.
import type { Db, Tx } from "../db.ts";
import { articleWithdrawalHeld } from "../publication/withdrawals.ts";
import { publishArticleTx } from "../publication/publish.ts";

/** Called under the membership lock, before a regroup can erase an active target association. */
export async function captureEventWithdrawal(db: Db, articleId: string) {
  const memberships = await db<
    { fact_public_id: string | null; story_public_id: string | null }[]
  >`SELECT f.public_id AS fact_public_id,s.public_id::text AS story_public_id
    FROM fact_articles fa JOIN facts f ON f.id=fa.fact_id LEFT JOIN stories s ON s.id=f.story_id WHERE fa.article_id=${articleId}
    UNION SELECT NULL,s.public_id::text FROM story_signals ss JOIN stories s ON s.id=ss.story_id WHERE ss.article_id=${articleId}`;
  let held = false;
  for (const member of memberships) held = (await articleWithdrawalHeld(db, articleId, member.fact_public_id, member.story_public_id)) || held;
  if (held) await publishArticleTx(db as Tx, articleId);
}
