import { invalidateHistoricalBackgrounds } from "./historical-background-store.ts";
// Merging stories: facts and heat evidence move into the surviving story, and the old
// public id keeps answering as an alias. Editors merge from the admin; grouping merges when two
// stories turn out to be one (consolidate in group.ts). Every merge leaves a row of what it moved
// (pipeline/events/story-merges.ts), which is what its undo goes by.
import { sql, type Db } from "../db.ts";
import { audit } from "../admin/auth.ts";
import { QUEUES } from "../jobs/queue.ts";
import { enqueueJob as enqueue } from "../jobs/module-queues.ts";
import { keptApart, recordStoryMerge } from "../pipeline/events/story-merges.ts";
import { publishArticle } from "../publication/publish.ts";
import { captureEventWithdrawal } from "./group.ts";

/**
 * Merges `fromId` into `intoId`; null when either story is missing or already merged (nothing changes then).
 * `automaticGuard` marks a merge the system makes by itself: such a merge is also refused (null) for two stories a
 * person took apart by undoing a merge of them, unless `fromId` holds no report any more (then it is no merge of
 * two events: an emptied story's address is redirected to where its reports went).
 */
export async function mergeStoryInto(
  fromId: number,
  intoId: number,
  reason: string,
  actor: string,
  automaticGuard?: (tx: Db) => Promise<void>,
): Promise<{ moved: number; mergeId: number } | null> {
  if (fromId === intoId) throw new Error("cannot merge a story into itself");
  const done = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('withdrawal-membership'))`;
    if (automaticGuard) await automaticGuard(tx);
    const [from] = await tx<{ public_id: string; merged_into: number | null }[]>`SELECT public_id, merged_into FROM stories WHERE id = ${fromId} FOR UPDATE`;
    const [into] = await tx<{ public_id: string; merged_into: number | null }[]>`SELECT public_id, merged_into FROM stories WHERE id = ${intoId} FOR UPDATE`;
    if (!from || !into || from.merged_into || into.merged_into) return null;
    if (automaticGuard && (await keptApart(tx, fromId, intoId))) {
      const [report] = await tx`SELECT 1 FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id
        WHERE f.story_id = ${fromId} AND fa.role IN ('primary', 'report') LIMIT 1`;
      if (report) return null;
    }
    const facts = (await tx<{ id: number }[]>`UPDATE facts SET story_id = ${intoId}, updated_at = now() WHERE story_id = ${fromId} RETURNING id`).map((row) =>
      Number(row.id),
    );
    // A report with evidence in both stories keeps one row: (story, article) is unique.
    const kept = await tx<{ article_id: string }[]>`INSERT INTO story_signals (story_id, article_id, participant_key, source_id, kind, observed_at)
             SELECT ${intoId}, article_id, participant_key, source_id, kind, observed_at FROM story_signals WHERE story_id = ${fromId}
             ON CONFLICT (story_id, article_id) DO NOTHING RETURNING article_id`;
    // Before the merged story's evidence goes and the surviving story's times widen: the row keeps both as they were.
    const mergeId = await recordStoryMerge(tx, {
      from: fromId,
      into: intoId,
      actor,
      reason,
      facts: facts.sort((x, y) => x - y),
      kept: kept.map((row) => row.article_id),
    });
    await tx`DELETE FROM story_signals WHERE story_id = ${fromId}`;
    await tx`UPDATE stories SET merged_into = ${intoId}, version = version + 1, updated_at = now() WHERE id = ${fromId}`;
    await tx`UPDATE stories SET version = version + 1, updated_at = now(),
               latest_at = greatest(latest_at, (SELECT latest_at FROM stories WHERE id = ${fromId})),
               first_report_at = least(first_report_at, (SELECT first_report_at FROM stories WHERE id = ${fromId}))
             WHERE id = ${intoId}`;
    await tx`INSERT INTO story_aliases (public_id, story_id) VALUES (${from.public_id}, ${intoId}) ON CONFLICT DO NOTHING`;
    const members = await tx<
      { article_id: string }[]
    >`SELECT DISTINCT fa.article_id FROM fact_articles fa JOIN facts f ON f.id = fa.fact_id WHERE f.story_id = ${intoId}`;
    for (const member of members) await captureEventWithdrawal(tx, member.article_id);
    await invalidateHistoricalBackgrounds(
      members.map((m) => m.article_id),
      tx,
      [from.public_id, into.public_id],
    );
    return { members, mergeId };
  });
  if (!done) return null;
  for (const a of done.members) await publishArticle(a.article_id);
  await enqueue(QUEUES.digest, { lane: "news", storyId: intoId }, { singletonKey: `story:${intoId}` });
  await audit(actor, "story.merge", `story:${fromId}`, reason, null, { into: intoId, mergeId: done.mergeId });
  return { moved: done.members.length, mergeId: done.mergeId };
}
