// The event engine as the rest of the system calls it: grouping a report into a fact and an event, the sweeps
// that repair and re-merge, and the manual operations of the admin (detach, regroup, merge) and of withdrawal.
// Every production caller comes through this file, so the rewrite of the engine (DEC-79) switches here and
// nowhere else. Grouping goes rules first when the settings key events.engine holds "rules" (TASK-0741,
// docs/runbooks/event-engine.md): a report the rules settle without a model call is attached by the new pipeline,
// every other report by the implementation in group.ts. The other operations are group.ts and merge.ts.
// Story convergence (TASK-1041, docs/runbooks/event-convergence.md) asks its questions through here as well.
import { RuntimeControlPaused, RuntimeControlStale } from "../operations/lane-controls.ts";
import { type ConvergeResult, convergeStories as convergeWith } from "../pipeline/events/converge.ts";
import { groupByRules, rulesFirstEnabled } from "../pipeline/events/rules-first.ts";
import { consolidate as consolidateLive, type GroupOptions, type GroupResult, groupArticle as groupArticleLive } from "./group.ts";

export {
  captureEventWithdrawal,
  type Consolidation,
  consolidate,
  deferHistoricalSelection,
  detachArticleFromFactTx,
  factArticleIds,
  type GroupOptions,
  type GroupResult,
  GroupingSupersededError,
  invalidateWithdrawalStories,
  linkRelatedStories,
  recoverPendingGroupings,
  type RemergeResult,
  remergeSingleReportFacts,
  removeAutomaticDateMembership,
  requestArticleRegroup,
  resumeSignalRematch,
  withdrawalEventMembers,
} from "./group.ts";
export { mergeStoryInto } from "./merge.ts";

/** Group one report: rules first when switched on (an editor's forced regroup and discussion posts never), else live. */
export async function groupArticle(articleId: string, opts: GroupOptions = {}): Promise<GroupResult> {
  if (!opts.force && !opts.signalOnly) {
    try {
      // Reading the switch is part of the new path: a failure to read it leaves the report to the live engine.
      const ruled = (await rulesFirstEnabled()) ? await groupByRules(articleId) : null;
      if (ruled) return { verdict: ruled.verdict, factId: ruled.factId, storyId: ruled.storyId };
    } catch (error) {
      // A pause stops grouping as the live engine's own check would; any other failure of the new path is logged and
      // the live engine groups the report, so a fault in the rules can cost a model call but never a grouping.
      if (error instanceof RuntimeControlPaused || error instanceof RuntimeControlStale) throw error;
      console.warn(`[event-engine] rules-first failed for ${articleId}; the live engine groups it: ${String(error).slice(0, 200)}`);
    }
  }
  return groupArticleLive(articleId, opts);
}

/**
 * Story convergence in shadow: the pairs of stories the story key ties are put to the live story judge as a dry run,
 * which answers and changes no story. Off unless the settings key events.converge holds "shadow".
 */
export function convergeStories(opts: { clock?: () => Date; maxQuestions?: number; signal?: AbortSignal } = {}): Promise<ConvergeResult> {
  return convergeWith((storyIds) => consolidateLive(storyIds, { dryRun: true }), opts);
}
