// Rules-first grouping, the first step of the event engine's cut-over (DEC-79, TASK-0741). With the settings key
// events.engine holding "rules", events/engine.ts hands a report here before the live engine: when the rules alone
// tie it to an existing fact and the live engine would have needed a model call only to confirm that, it is attached
// here without the call. Every other report returns null and the live engine groups it as before.
//
// Taken here, and nothing else:
//   - a first grouping: no membership of any kind, no regroup request, no manual placement or "keep standalone";
//   - an editorial source, a passed analysis of one event with a fact frame, no archive history;
//   - the rules say same_fact by content hash, near-identical body or a certain vector duplicate (rules.ts 2–4);
//     a same-address twin is left to the live engine, which attaches it without a call already;
//   - no call at all is needed: no visible pick in the judged facts and no selected background (wouldCall 0).
// The write is the live engine's own attach (events/group.ts decide, the same-fact branch without consolidation),
// made with the same shared writes (events/grouping-store.ts) under the same membership lock, after the inputs and the
// target are checked again and the rules judge the report once more on what is stored then: a change of any input, or
// a different decision, hands the report back to the live engine and writes nothing.
import { readSourceDateContext } from "../../admin/sources.ts";
import { beginMaterialGrouping, confirmedGroupingMaterials, readMaterialGrouping } from "../../content/grouping.ts";
import { newsShadowMaterials, isHistorical } from "../../content/materials.ts";
import { sql, type Db, type Tx } from "../../db.ts";
import { groupingAnalysisHash } from "../../enrichment/records.ts";
import { type GroupRunInput, finishGroupingTx, manualDecision, recordDecision, recordSignal, regroupStamp } from "../../events/grouping-store.ts";
import { BATCH_PROMPT_VERSION, FACT_CONVERGENCE_VERSION, NO_SELECTED_COVERAGE } from "../../events/relate.ts";
import { requireRuntimeRunning } from "../../operations/lane-controls.ts";
import { readGroupingEvidencePublications, readGroupingSelectionSnapshot } from "../../publication/items.ts";
import { publishArticleTx } from "../../publication/publish.ts";
import { recallMode } from "./recall.ts";
import type { EventDecision, EventRule } from "./rules.ts";
import { judgeByRules, shadowRuleset } from "./shadow.ts";

/** The rules whose same_fact this step acts on. same_url is the live engine's own model-free path. */
export const RULES_FIRST: ReadonlySet<EventRule> = new Set(["content_hash", "fingerprint", "certain_duplicate"]);

/** The switch as stored now, uncached: the write reads it under the lock so a switch turned off holds back plans already made. */
async function switchOn(db: Db): Promise<boolean> {
  const [row] = await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key='events.engine'`;
  return row?.value === "rules";
}

let switchRead: { at: number; on: boolean } | null = null;
/** Whether grouping goes rules first: the settings key events.engine holds "rules". Absent or any other value is the live engine. Read at most once a minute. */
export async function rulesFirstEnabled(maxAgeMs = 60_000): Promise<boolean> {
  const now = Date.now();
  if (switchRead && now - switchRead.at < maxAgeMs) return switchRead.on;
  switchRead = { at: now, on: await switchOn(sql) };
  return switchRead.on;
}

export interface RulesFirstResult {
  verdict: "same-fact";
  factId: number;
  storyId: number;
  rule: EventRule;
}

/** Why a decision is not one this step acts on; null when it is. */
export function rulesFirstRefusal(decision: EventDecision): string | null {
  if (decision.verdict !== "same_fact") return "not_same_fact";
  if (!RULES_FIRST.has(decision.rule)) return "rule";
  if (decision.wouldCall !== 0) return "needs_call";
  if (decision.targetFactId === null || decision.targetStoryId === null) return "no_target";
  return null;
}

/** The decision made under the lock is the one the plan was made on: still acted on, by the same rule, to the same fact. */
function sameDecision(planned: EventDecision, now: EventDecision): boolean {
  return (
    rulesFirstRefusal(now) === null && now.rule === planned.rule && now.targetFactId === planned.targetFactId && now.targetStoryId === planned.targetStoryId
  );
}

/** The report's membership rows of any kind: a first grouping has none. */
async function anyMembership(articleId: string, db: Db): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM fact_articles WHERE article_id=${articleId} UNION ALL SELECT 1 FROM story_signals WHERE article_id=${articleId} LIMIT 1`;
  return !!row;
}

/** The target report is still a live, trusted, visible report of the target fact in the target story. */
async function targetHolds(decision: EventDecision, tx: Tx): Promise<boolean> {
  const target = decision.candidates.find((c) => c.factId === decision.targetFactId);
  if (!target) return false;
  const [member] = await tx<{ input_revision: number | null; manual: boolean }[]>`
    SELECT fa.input_revision,fa.manual FROM fact_articles fa JOIN facts f ON f.id=fa.fact_id JOIN stories st ON st.id=f.story_id
    WHERE fa.article_id=${target.articleId} AND fa.fact_id=${decision.targetFactId} AND f.story_id=${decision.targetStoryId}
      AND fa.role IN ('primary','report') AND st.merged_into IS NULL
      AND (fa.manual OR NOT EXISTS (SELECT 1 FROM regroup_pending rp WHERE rp.article_id=fa.article_id))`;
  if (!member) return false;
  // An automatic member counts only while its grouping is complete for the revision it was placed with.
  if (!member.manual) {
    const [confirmed] = await confirmedGroupingMaterials([target.articleId], tx);
    if (!confirmed || confirmed.revision !== member.input_revision) return false;
  }
  const [publication] = await readGroupingEvidencePublications([target.articleId], tx);
  return !!publication && !publication.withdrawn;
}

/** A visible pick has appeared in a judged fact since the rules read: the value question is the model's again. */
async function pickAppeared(articleId: string, decision: EventDecision, tx: Tx): Promise<boolean> {
  const facts = [...new Set(decision.candidates.map((c) => c.factId))];
  return (await readGroupingSelectionSnapshot(articleId, facts, tx)).some((p) => p.fact_id !== null && facts.includes(p.fact_id));
}

/** What the rules settled for one report, and the inputs they read; the write checks every input again under the lock. */
export interface RulesFirstPlan {
  articleId: string;
  decision: EventDecision;
  revision: number;
  /** The source-date version the judgement read: a date correction since then moves it without a new revision. */
  dateVersion: number;
  analysisHash: string;
  mode: ReturnType<typeof recallMode>;
  sourceId: string;
  firstParty: boolean;
  title: string;
  observedAt: Date;
}

/**
 * Judge one report by the rules alone. Null when the rules do not settle it without a model call, or the report is not
 * a first grouping of an editorial report: the live engine then groups it from the start. Writes nothing.
 */
export async function planByRules(articleId: string, db: Db = sql): Promise<RulesFirstPlan | null> {
  // Read the date version first: a correction after this point is caught by the write, one before it by the material.
  const before = await readMaterialGrouping(articleId, db);
  if (!before) return null;
  const [material] = await newsShadowMaterials([articleId], 0, db);
  if (!material || material.revision !== before.revision || isHistorical(material)) return null;
  const source = await readSourceDateContext(material.source_id, db);
  if (source?.participation_mode !== "editorial") return null;
  if ((await confirmedGroupingMaterials([articleId], db)).length) return null;
  if ((await regroupStamp(articleId, db)) !== null || (await manualDecision(db, articleId)) || (await anyMembership(articleId, db))) return null;

  const mode = recallMode();
  const { analysis, decision } = await judgeByRules(material, { liveAt: new Date(), mode }, db);
  if (!analysis || rulesFirstRefusal(decision)) return null;
  const output = analysis.output && typeof analysis.output === "object" ? (analysis.output as Record<string, unknown>) : {};
  const fact = output.fact && typeof output.fact === "object" ? (output.fact as Record<string, unknown>) : null;
  // The live engine waits for the full analysis, and judges only one event with a frame without asking the model.
  if ((analysis.origin === "model" && !("scores" in output)) || output.scope !== "single" || !fact) return null;
  return {
    articleId,
    decision,
    revision: material.revision,
    dateVersion: before.source_date_version,
    analysisHash: groupingAnalysisHash(analysis),
    mode,
    sourceId: material.source_id,
    firstParty: !!source.first_party,
    title: String(fact.title || analysis.title_zh || material.title).slice(0, 60),
    observedAt: material.published_at ?? material.discovered_at,
  };
}

/**
 * Write a plan as the live engine's same-fact attach, or return null and write nothing when any input it was judged on
 * has changed: the material revision, its source-date version, the analysis, a regroup request, a manual decision, a
 * membership, the target fact or a visible pick. A news pause throws as the live engine's start would.
 */
export async function writeRulesPlan(plan: RulesFirstPlan): Promise<RulesFirstResult | null> {
  const { articleId, decision, analysisHash, mode, observedAt } = plan;
  const factId = decision.targetFactId!,
    storyId = decision.targetStoryId!;
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('withdrawal-membership'))`;
    await requireRuntimeRunning("news", ["processing", "publication"], tx);
    if (!(await switchOn(tx))) return null;
    const current = await readMaterialGrouping(articleId, tx);
    if (!current || current.revision !== plan.revision || current.source_date_version !== plan.dateVersion) return null;
    if (current.grouping_status === "complete" && current.grouping_input_revision === current.revision) return null;
    if ((await regroupStamp(articleId, tx)) !== null || (await manualDecision(tx, articleId)) || (await anyMembership(articleId, tx))) return null;
    // Judge again under the lock, on what is stored now: a source moved off editorial or its first-party mark, the report
    // gone historical, a pick or selected background that now needs the value call, a same-address twin placed
    // elsewhere, a changed analysis: any of them changes the inputs or the decision, and the live engine takes over.
    const [material] = await newsShadowMaterials([articleId], 0, tx);
    if (!material || material.revision !== plan.revision || isHistorical(material)) return null;
    const source = await readSourceDateContext(material.source_id, tx);
    if (source?.participation_mode !== "editorial" || !!source.first_party !== plan.firstParty || material.source_id !== plan.sourceId) return null;
    const again = await judgeByRules(material, { liveAt: new Date(), mode }, tx);
    if (!again.analysis || groupingAnalysisHash(again.analysis) !== analysisHash || !sameDecision(decision, again.decision)) return null;
    if (!(await targetHolds(again.decision, tx)) || (await pickAppeared(articleId, again.decision, tx))) return null;

    const input: GroupRunInput = { revision: plan.revision, dateVersion: plan.dateVersion, requestStamp: null };
    await beginMaterialGrouping(articleId, input.revision, true, tx);
    // As the live engine: a first-party report becomes the fact's primary report when it has none, and names it.
    const [primary] = await tx`SELECT 1 FROM fact_articles WHERE fact_id=${factId} AND role='primary' LIMIT 1`;
    const role = plan.firstParty && !primary ? "primary" : "report";
    if (role === "primary") {
      await tx`UPDATE stories SET title=${plan.title},updated_at=now() WHERE id=${storyId} AND origin<>'manual'`;
      await tx`UPDATE facts SET title=${plan.title} WHERE id=${factId}`;
    }
    await tx`INSERT INTO fact_articles(fact_id,article_id,role,created_at,input_revision)
      VALUES(${factId},${articleId},${role},${observedAt},${input.revision}) ON CONFLICT(fact_id,article_id) DO NOTHING`;
    await recordSignal(tx, storyId, articleId, { id: plan.sourceId }, "editorial", observedAt);
    const target = again.decision.candidates.find((c) => c.factId === factId)!;
    const score = target.cosine ?? target.lexical;
    await recordDecision(
      tx,
      articleId,
      factId,
      storyId,
      "same-fact",
      [{ id: factId, score: Math.round(score * 1000) / 1000, relation: "SAME_OCCURRENCE", confidence: 1 }],
      null,
      {
        revision: input.revision,
        manifest: {
          version: 1,
          engine: "rules",
          rule: decision.rule,
          ruleset: shadowRuleset(mode),
          recipe: BATCH_PROMPT_VERSION,
          factConvergenceVersion: FACT_CONVERGENCE_VERSION,
          materialRevision: input.revision,
          analysisHash,
          requestStamp: null,
          target: { factId, storyId, articleId: target.articleId },
          selection: NO_SELECTED_COVERAGE,
        },
      },
    );
    await finishGroupingTx(tx, articleId, input, NO_SELECTED_COVERAGE, null);
    await publishArticleTx(tx, articleId);
    return { verdict: "same-fact" as const, factId, storyId, rule: decision.rule };
  });
}

/**
 * Group one report by the rules when they settle it without a model call; null hands it to the live engine, which then
 * groups it from the start. A news pause throws as the live engine's start would (events/engine.ts lets it through and
 * hands any other error to the live engine).
 */
export async function groupByRules(articleId: string, db: Db = sql): Promise<RulesFirstResult | null> {
  const plan = await planByRules(articleId, db);
  return plan ? writeRulesPlan(plan) : null;
}
