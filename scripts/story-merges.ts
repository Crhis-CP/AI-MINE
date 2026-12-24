// Story merges and their undo (TASK-1041 step 3, docs/runbooks/story-merge-undo.md): lists the merges on record and
// undoes one by its record (packages/backend/src/pipeline/events/story-merges.ts).
//   node scripts/story-merges.ts [--story <id>] [--limit 30]          list, newest first (read-only)
//   node scripts/story-merges.ts --undo <merge id>                     dry run: does the undo and rolls it back
//   node scripts/story-merges.ts --undo <merge id> --reason "<why>" --actor <who> --apply
// The undo puts back the facts the merge moved that are still in the surviving story, with their reports and heat
// evidence, puts a report the system moved across the two sides since back where the merge found it (`moved`; those it
// leaves are listed as `astray`), republishes every report of both stories and queues both digests; the two stories are
// then not merged again automatically. It refuses, changing nothing, when it cannot be exact, and prints why (exit
// code 1). It calls no model itself; the two queued digests are rewritten by the worker as after any correction.
// --actor is the person undoing (the system's own name, grouping, is not accepted: an undo is a person's decision).
// Runs with the back office's login (private_ops may mark a merge undone; the worker cannot), e.g.
// `docker compose exec -T api node scripts/story-merges.ts --undo 12 --reason "两件不同的事" --actor codex --apply`.
import { parseArgs } from "node:util";
import { closeDb, initializeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { StoryMergeRefused, SYSTEM_ACTOR, storyMergeLog, undoStoryMerge } from "../packages/backend/src/pipeline/events/story-merges.ts";

function usage(): never {
  console.error('usage: story-merges.ts [--story <id>] [--limit 1..200] | --undo <merge id> [--reason "<why>" --actor <who> --apply]; nothing written');
  process.exit(2);
}
function options() {
  try {
    return parseArgs({
      options: {
        story: { type: "string" },
        limit: { type: "string", default: "30" },
        undo: { type: "string" },
        reason: { type: "string", default: "" },
        actor: { type: "string", default: "" },
        apply: { type: "boolean", default: false },
      },
    }).values;
  } catch {
    return usage();
  }
}
const values = options();
const whole = (text: string | undefined) => (text !== undefined && /^\d{1,15}$/.test(text) ? Number(text) : null);
const limit = whole(values.limit);
const story = whole(values.story);
const mergeId = whole(values.undo);
if (limit === null || limit < 1 || limit > 200) usage();
if ((values.story !== undefined && story === null) || (values.undo !== undefined && mergeId === null)) usage();
if (values.undo !== undefined && values.story !== undefined) usage();
if (values.undo === undefined && (values.apply || values.reason || values.actor)) usage();
if (values.apply && (!values.reason.trim() || !values.actor.trim())) usage();
if (values.actor.trim() === SYSTEM_ACTOR) usage();
const beijing = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");

await initializeDb("api");
try {
  if (mergeId === null) {
    const rows = await storyMergeLog(story === null ? null : [story], sql, limit);
    console.log(`事件合并记录 ${rows.length} 条（北京时间，最新在上；撤销用 --undo <编号>）`);
    for (const row of rows)
      console.log(
        [
          `- #${row.id}`,
          `事件 ${row.from}《${row.fromTitle ?? ""}》并入事件 ${row.into}《${row.intoTitle ?? ""}》`,
          `${beijing(row.mergedAt)} ${row.actor}`,
          `挪了 ${row.facts} 个事实、${row.reports} 篇报道`,
          `原因：${row.reason}`,
          ...(row.undoneAt ? [`已撤销：${beijing(row.undoneAt)} ${row.undoneBy}（${row.undoReason}）`] : []),
          ...(row.undo
            ? [
                `撤销时：还原 ${row.undo.facts.length} 个事实，放回 ${row.undo.moved.length} 篇被系统挪过的报道，${row.undo.astray.length} 篇没放回，合并后新增的事实 ${row.undo.later.length} 个留在原事件`,
              ]
            : []),
        ].join("｜"),
      );
  } else {
    const mode = values.apply ? "apply" : "dry-run";
    try {
      const done = await undoStoryMerge({ mergeId, reason: values.reason, actor: values.actor.trim() || "story-merges:dry-run", dryRun: !values.apply });
      console.log(JSON.stringify({ mode, ...done }, null, 2));
    } catch (error) {
      if (!(error instanceof StoryMergeRefused)) throw error;
      console.log(JSON.stringify({ mode, refused: error.refusal }, null, 2));
      process.exitCode = 1;
    }
  }
} finally {
  await stopBoss();
  await closeDb();
}
