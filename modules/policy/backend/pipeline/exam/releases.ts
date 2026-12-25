/**
 * What a sitting gives and takes (TASK-1061; the Owner on 2026-12-22: “过线自动公开，不过线自动收回”). A whole paper that
 * passes gives its program and its models 30 days for the official sources of its country. A passed weekly check gives
 * another 30 days, a failed one leaves three, within which the whole paper is sat again; if that fails too, the full
 * interpretations made by this program are gone from the pages at the next look, and the basic facts stay. The Owner's
 * own releases (policy.quality_releases) are not written here, and all that is asked of them is what was taken back.
 */
import { audit } from "@amp/backend/identity/audit";
import { type Db, sql } from "@amp/backend/db";
import { newShortId } from "@amp/backend/lib/ids";
import { ALL_POLICY_SOURCES } from "@amp/industry/policy-sources";
import { PolicyAutomationProfile, policyProfile } from "../../core/automation-profile.ts";
import { pageStands } from "../../core/metadata.ts";
import { currentPolicyHeads } from "../../core/public-state.ts";
import { POLICY_MODEL_BINDING_VERSION } from "../../core/quality-binding.ts";
import { policyTriageEnforced } from "../../pilot.ts";
import { type NewestPage, newestPages, recordPolicyQualityWindow, stoppedByPerson } from "../../publication/quality-windows.ts";
import type { Paper } from "./paper.ts";
import { examinedProgram, interpretingProgram } from "./program.ts";
import type { Round, Sitting } from "./sitting.ts";

/** Thirty days after a sitting that passed, in hours, as the database checks it. */
const GOOD_FOR = "720 hours";
/** Three more days after a weekly check that did not pass, once a later program has, and where one that draws older pages too has not. */
const LEFT = "72 hours";
const ACTOR = "system:policy-exam";
/** Who stops an exam when the Owner takes a release of their own back. */
const OWNER = "owner";
/**
 * A document that is being worked on, or that its source, the gate or the 初筛 keeps back. Any other has its
 * interpretation, whatever became of the last look at its page: not had, no longer listed, its publication paused then.
 * Whether a person keeps it back is asked of what holds now: one they have let go on since is as good as any.
 */
const NOT_TO_BE_WOKEN = [
  ...["pending", "partial", "provider_unavailable", "waiting_receipt", "blocked_unknown"],
  ...["unavailable", "needs_configuration", "permission", "identity", "not_instrument", "excluded", "triaged"],
];

/** The official sources of a country the site has settings for, by their id in the database. */
const examinedSources = (country: string) =>
  ALL_POLICY_SOURCES.flatMap((entry) => {
    const profile = PolicyAutomationProfile.safeParse(entry.collect?.config.policyProfile).data;
    return entry.jurisdiction === country && profile ? [{ id: `policy-${entry.id.toLowerCase()}`, collect: entry.collect!, language: profile.language }] : [];
  });

export interface ExamRelease {
  id: string;
  fingerprint: string;
  program: string;
  routes: string;
  sources: string[];
  issuedAt: Date;
  checkedAt: Date;
  validUntil: Date;
}
type ReleaseRow = Pick<ExamRelease, "id" | "fingerprint" | "program" | "routes"> & {
  source_ids: string[];
  issued_at: Date;
  checked_at: Date;
  valid_until: Date;
};
/** The releases a country has now, of whatever program, the one confirmed last first. */
export async function standingReleases(country: string, db: Db = sql): Promise<ExamRelease[]> {
  const rows = await db<ReleaseRow[]>`SELECT id,fingerprint,program,routes,source_ids,issued_at,checked_at,valid_until FROM policy.exam_releases
    WHERE country=${country} AND revoked_at IS NULL AND valid_until>now() ORDER BY checked_at DESC,id`;
  return rows.map(({ source_ids, issued_at, checked_at, valid_until, ...row }) => ({
    ...row,
    sources: source_ids,
    issuedAt: issued_at,
    checkedAt: checked_at,
    validUntil: valid_until,
  }));
}
/**
 * The release under which an interpretation may be shown; null when no exam covers it. The exam sits today's program
 * with the settings of the registry and with the 初筛 deciding, so that is what has to be at work here as well, and
 * every model has to have the part it was examined in (`models`, as policyModelParts names them).
 */
export async function examQualification(
  input: { sourceId: string; language: string; fulltextRecipe: string; interpretationRecipe: string; models: readonly string[] },
  source: Parameters<typeof policyProfile>[0] | null,
  db: Db = sql,
): Promise<{ id: string; valid_until: Date; program: string } | null> {
  if (!input.models.length || !policyTriageEnforced()) return null;
  const registered = ALL_POLICY_SOURCES.find((entry) => `policy-${entry.id.toLowerCase()}` === input.sourceId)?.collect;
  if (!source || !registered || policyProfile(source)?.settingsHash !== policyProfile(registered)?.settingsHash) return null;
  await db`SELECT pg_advisory_xact_lock_shared(hashtext('policy-quality-control'))`;
  const [row] = await db<{ id: string; valid_until: Date; program: string }[]>`SELECT given.id,given.valid_until,given.program FROM policy.exam_releases given
    JOIN policy.exam_papers paper ON paper.fingerprint=given.fingerprint AND paper.replaced_at IS NULL AND paper.held_at IS NULL
    WHERE given.revoked_at IS NULL AND given.valid_until>now() AND given.program=${examinedProgram()}
      AND ${input.sourceId}=ANY(given.source_ids) AND ${input.language}=ANY(given.languages)
      AND given.fulltext_recipe=${input.fulltextRecipe} AND given.interpretation_recipe=${input.interpretationRecipe}
      AND given.models @> ${[...input.models]}::text[] ORDER BY given.valid_until DESC,given.id LIMIT 1`;
  return row ?? null;
}

/** What a full page is made with now, as exam-chain.ts names it; the site keeps its interpretations under `run`. */
export interface Recipes {
  reading: string;
  triage: string;
  fulltext: string;
  interpretation: string;
  run: string;
}
/** A document at rest that has been interpreted, as far as a release asks about it. */
interface Interpreted {
  material: string;
  expression: string;
  revision: string;
  source: string;
  /** When it was last worked on, and whether that is more than a day ago. */
  at: Date;
  rested: boolean;
  /** What its page waits for, if anything. */
  reason: string | null;
  /** How its last interpretation ended, that of today's recipe if there is one, whichever text of this original it read. */
  status: "semantic_verified" | "semantic_failed" | "uncertain";
  /** The models that wrote it, each with its step; null where an earlier recipe did, for then all of it is written anew. */
  parts: string[] | null;
  /** Whether today's program would only repeat it: it made it of the last text, that of today's reading, 初筛 and translation, under the control that holds. */
  current: boolean;
}
/** Every such document of these sources that no processing control keeps back. */
async function interpretedAtRest(sources: readonly string[], recipes: Recipes, db: Db): Promise<Interpreted[]> {
  return db<Interpreted[]>`SELECT DISTINCT ON (work.source_id,work.material_id) work.material_id AS material,work.expression_id AS expression,
      run.revision_id AS revision,work.source_id AS source,work.updated_at AS at,work.updated_at<now()-interval '1 day' AS rested,work.reason,made.status,
      CASE WHEN made.recipe_version=${recipes.run} THEN coalesce(made.output->'parts','[]') END AS parts,
      made.fulltext_run_id=run.id AND made.recipe_version=${recipes.run} AND made.output->>'program' IS NOT DISTINCT FROM ${interpretingProgram()}
        AND run.control_version=control.version AND run.plan->'context'->>'reading' IS NOT DISTINCT FROM ${recipes.reading}
        AND run.plan->'context'->>'recipeVersion' IS NOT DISTINCT FROM ${recipes.fulltext}
        AND EXISTS(SELECT 1 FROM policy.triage_results judged WHERE judged.revision_id=run.revision_id AND judged.recipe=${recipes.triage}) AS current
    FROM policy.material_workflows work JOIN policy.fulltext_runs run ON run.id=work.fulltext_run_id
    JOIN policy.processing_controls control ON control.expression_id=work.expression_id AND NOT control.paused
    JOIN policy.fulltext_runs told ON told.expression_id=run.expression_id AND told.revision_id=run.revision_id
    JOIN policy.interpretation_runs made ON made.fulltext_run_id=told.id AND made.status IN ('semantic_verified','semantic_failed','uncertain')
    WHERE work.stage='acquire' AND work.status<>ALL(${NOT_TO_BE_WOKEN}::text[]) AND work.source_id=ANY(${[...sources]}::text[])
    ORDER BY work.source_id,work.material_id,made.recipe_version=${recipes.run} DESC,told.id=run.id DESC,made.updated_at DESC`;
}

/** Those that no person keeps from the readers and of whose newest page, if they have one, `wanted` says so. */
async function pagesWanting<T extends Interpreted>(documents: readonly T[], wanted: (page: NewestPage | undefined, document: T) => boolean, db: Db) {
  const pages = await newestPages([...new Set(documents.map(({ expression }) => expression))], db),
    newest = new Map(pages.map((page) => [`${page.expression} ${page.revision}`, page])),
    stopped = await stoppedByPerson(
      documents.map(({ material }) => material),
      db,
    );
  return documents.filter((document) => !stopped.has(document.material) && wanted(newest.get(`${document.expression} ${document.revision}`), document));
}

/** What stands for today's program, the one that lasts longest first, and the models it was examined with. */
type Standing = Pick<ExamRelease, "id" | "sources" | "issuedAt"> & { models: string[] };
async function standingToday(db: Db): Promise<Standing[]> {
  return db<Standing[]>`SELECT id,source_ids AS sources,issued_at AS "issuedAt",models FROM policy.exam_releases
    WHERE program=${examinedProgram()} AND revoked_at IS NULL AND valid_until>now() ORDER BY valid_until DESC,id`;
}
/** Whether a document may be told under a release: by the models that wrote it, or by those of today where it is written anew. */
const covers = ({ sources, models }: Standing, { source, parts }: Interpreted) =>
  sources.includes(source) && (parts === null || (parts.length > 0 && parts.every((part) => models.includes(part))));
/** A document has its turn once for a release, and again after a day where that did not come through. */
const due = ({ issuedAt }: Standing, { at, rested }: Interpreted) => rested || at < issuedAt;

/**
 * Has these documents, which are at rest, worked on from the given stage; how many there were. One whose source has other
 * settings or another permission since it was last looked at is left alone, for nothing can be made of its archive. It
 * waits for its next look, and is counted for the operator meanwhile (leftWithout).
 */
async function wake(documents: readonly Interpreted[], stage: "triage" | "publish", reason: string | null, db: Db): Promise<number> {
  const materials: string[] = [];
  for (const { expression, material } of documents) if (await pageStands(expression)) materials.push(material);
  const rows = await db`UPDATE policy.material_workflows SET stage=${stage},status='pending',reason=${reason},next_check_at=now(),updated_at=now()
    WHERE stage='acquire' AND status<>ALL(${NOT_TO_BE_WOKEN}::text[]) AND material_id=ANY(${materials}::text[]) RETURNING material_id`;
  return rows.length;
}

/** Documents that were interpreted and checked and that readers see without it, although they had their turn: the release is not good for them. */
export async function leftWithout({ sources, issuedAt }: Pick<ExamRelease, "sources" | "issuedAt">, recipes: Recipes, db: Db = sql): Promise<number> {
  const aDayOld = Date.now() - issuedAt.getTime() > 86_400_000,
    had = (await interpretedAtRest(sources, recipes, db)).filter(
      ({ status, reason, at }) => status === "semantic_verified" && reason !== "interpretation" && (aDayOld || at > issuedAt),
    ),
    without = await pagesWanting(had, (page) => !page?.under && !page?.held, db),
    heads = await currentPolicyHeads(without.map(({ expression }) => expression)),
    left = new Set<string>();
  // On the first day one that has to be looked at first has not had its turn yet.
  for (const { expression, revision } of without) if (heads.get(expression) === revision && (aDayOld || (await pageStands(expression)))) left.add(expression);
  return left.size;
}

/**
 * Has the documents that another program interpreted interpreted again, from their archive, where today's has passed the
 * exam for their source with the models that answered then. Their replies are used again, and only a question this
 * program puts in other words is paid for (domain/interpretation-runtime.ts). What other models wrote stays as it is
 * unless the recipe has changed, which has every document written anew at the whole price and is the Owner's decision:
 * then this finds those whose page was not had since. One whose pause a person has changed needs a run of its own, which
 * is free. What does not come through is tried again after a day.
 */
export async function interpretAgain(recipes: Recipes, db: Db = sql): Promise<number> {
  if (!policyTriageEnforced()) return 0;
  const releases = await standingToday(db),
    sources = releases.flatMap((release) => release.sources),
    earlier = (await interpretedAtRest(sources, recipes, db)).filter(
      (document) => !document.current && releases.some((release) => covers(release, document) && due(release, document)),
    );
  return wake(await pagesWanting(earlier, () => true, db), "triage", null, db);
}
/**
 * Has the page made again of every document that today's program has interpreted and whose newest page does not rest on
 * the release that is good for it now, unless it rests on one of the Owner's, or that is kept back: a prompt of the 初筛
 * that has been taken back may have done that. No model is asked.
 */
export async function projectAgain(recipes: Recipes, db: Db = sql): Promise<number> {
  if (!policyTriageEnforced()) return 0;
  const releases = await standingToday(db),
    sources = releases.flatMap((release) => release.sources),
    verified = (await interpretedAtRest(sources, recipes, db)).flatMap((document) => {
      const release = document.current && document.status === "semantic_verified" && releases.find((one) => covers(one, document));
      return release && due(release, document) ? [{ ...document, release: release.id }] : [];
    });
  const behind = await pagesWanting(verified, (page, { release }) => page?.held || (page?.under !== release && page?.given_by !== "owner"), db);
  return wake(behind, "publish", "semantic_verified", db);
}

/** Ends releases at once, or earlier than they would have; their pages follow in the same transaction. */
async function end(rows: readonly { id: string; valid_until: Date; revoked: boolean }[], tx: Db): Promise<void> {
  for (const row of rows) await recordPolicyQualityWindow(row.id, row.valid_until.toISOString(), row.revoked, tx, POLICY_MODEL_BINDING_VERSION, "exam");
}

/**
 * Holds a country's exam for whoever has the lock on qualifications; null when it has no paper in use. Where somebody
 * holds it already, their reason stays beside the new one: whoever lets it go on has to know of both.
 */
async function hold(country: string, by: string, reason: string, tx: Db): Promise<{ withdrawn: number } | null> {
  const papers =
    await tx`UPDATE policy.exam_papers SET held_at=coalesce(held_at,now()),held_by=${by},held_reason=coalesce(held_by||'：'||held_reason||'；','')||${reason}
    WHERE country=${country} AND replaced_at IS NULL RETURNING fingerprint`;
  if (!papers.length) return null;
  const ended = await tx<{ id: string; valid_until: Date }[]>`UPDATE policy.exam_releases SET revoked_at=now(),revoked_reason=${reason}
    WHERE country=${country} AND revoked_at IS NULL RETURNING id,valid_until`;
  await end(
    ended.map((row) => ({ ...row, revoked: true })),
    tx,
  );
  await audit(by, "policy.exam.hold", `policy-exam:${country}`, reason, null, { withdrawn: ended.map((row) => row.id) }, undefined, tx);
  return { withdrawn: ended.length };
}
/** A person stops the exam of a country: what it gave is gone at once, and it gives nothing until a person lets it go on. The Owner may stop what somebody else has stopped. */
export async function holdExam(country: string, by: string, reason: string): Promise<{ withdrawn: number }> {
  if (!by.trim() || !reason.trim()) throw new Error("停用要写明是谁、为什么");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('policy-quality-control'))`;
    const [paper] = await tx<{ held_by: string | null }[]>`SELECT held_by FROM policy.exam_papers WHERE country=${country} AND replaced_at IS NULL`;
    if (!paper || (paper.held_by !== null && (by !== OWNER || paper.held_by === OWNER))) throw new Error(`${country} 没有在用的题卷，或者已经停用`);
    return (await hold(country, by, reason, tx))!;
  });
}
const takenBack = (release: string) => `Owner 撤回了自己签的资格 ${release}`;
/** What the Owner takes back, no exam gives again: that of every country these sources are of is held with it, in the same transaction. */
export async function holdExamsOf(sourceIds: readonly string[], release: string, tx: Db): Promise<void> {
  const countries = ALL_POLICY_SOURCES.flatMap((entry) => (sourceIds.includes(`policy-${entry.id.toLowerCase()}`) ? [entry.jurisdiction] : []));
  for (const country of new Set(countries)) await hold(country, OWNER, takenBack(release), tx);
}
/** What the exam of a country starts with where its first paper was approved at this instant: the hold of what the Owner has taken back since, for there was no exam to hold then. */
export async function heldBefore(country: string, approvedAt: string, tx: Db): Promise<{ held_at: Date; held_by: string; held_reason: string } | null> {
  const sources = ALL_POLICY_SOURCES.flatMap((entry) => (entry.jurisdiction === country ? [`policy-${entry.id.toLowerCase()}`] : [])),
    [last] = await tx<{ id: string; revoked_at: Date }[]>`SELECT id,revoked_at FROM policy.quality_releases
      WHERE revoked_at>${approvedAt} AND source_ids && ${sources}::text[] ORDER BY revoked_at DESC,id LIMIT 1`;
  return last ? { held_at: last.revoked_at, held_by: OWNER, held_reason: takenBack(last.id) } : null;
}
/**
 * Lets it go on, or orders the paper sat anew: whatever was sat before does not count any more. Answers who had stopped
 * it and why, null when nobody had. What the Owner has stopped goes on only in the Owner's name.
 */
export async function liftExam(country: string, by: string, reason: string): Promise<string | null> {
  if (!by.trim() || !reason.trim()) throw new Error("恢复要写明是谁、为什么");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('policy-quality-control'))`;
    const [held] = await tx<{ held_by: string | null; held_reason: string | null }[]>`SELECT held_by,held_reason FROM policy.exam_papers
      WHERE country=${country} AND replaced_at IS NULL`;
    if (!held) throw new Error(`${country} 没有在用的题卷`);
    const stopped = held.held_by && `${held.held_by}：${held.held_reason}`;
    if (held.held_by === OWNER && by !== OWNER) throw new Error(`是 Owner 停的（${held.held_reason}），Owner 同意后写 --by owner，原因里附原话或链接`);
    await tx`UPDATE policy.exam_papers SET held_at=NULL,held_by=NULL,held_reason=NULL,counts_from=now() WHERE country=${country} AND replaced_at IS NULL`;
    await audit(by, "policy.exam.lift", `policy-exam:${country}`, reason, stopped ? held : null, null, undefined, tx);
    return stopped;
  });
}

/** The figures of a sitting: of its worst round, for that one decides. */
function figures({ rounds }: Sitting) {
  const worst = (of: (round: Round) => number, pick: (...values: number[]) => number) => pick(...rounds.map(of));
  const { altered, swapped } = { altered: rounds.map((round) => round.controls.altered), swapped: rounds.map((round) => round.controls.swapped) };
  return {
    passed: rounds.filter((round) => round.verdict === "passed").length,
    critical: worst((round) => round.critical.wrong.length, Math.max),
    other: worst((round) => round.other.wrong.length, Math.max),
    told: worst((round) => round.told, Math.min),
    asked: [...altered, ...swapped].reduce((sum, one) => sum + one.asked, 0),
    missed: [...altered, ...swapped].reduce((sum, one) => sum + one.missed.length, 0),
  };
}

export interface Finished {
  id: string;
  lease: string;
  kind: "full" | "spot";
  paper: Paper;
  program: string;
  /** The part of the program that older pages are shown by as well. */
  showing: string;
  routes: string;
  recipes: Recipes;
  result: Sitting;
  /** The models that judged, translated, interpreted and checked, each with its part; `complete` when that is known of every answer. */
  answered: { models: string[]; complete: boolean };
  /** Whether what earlier programs interpreted can be interpreted again and shown now. */
  follows: boolean;
}
export type Settled = "issued" | "renewed" | "shortened" | "withdrawn" | "nothing" | "lost";

/**
 * Records how a sitting ended and does what follows from it, in one transaction: a sitting settles once, for whoever
 * holds it, and while a person holds the paper nothing is given.
 */
export async function settleSitting(finished: Finished): Promise<Settled> {
  const { id, lease, kind, paper, program, showing, routes, recipes, result, answered, follows } = finished,
    sum = figures(result);
  const nameless = result.verdict === "passed" && !(answered.complete && answered.models.length);
  const status = nameless ? "void" : result.verdict;
  const note = nameless
    ? "有的回答不知道是哪个模型给的，过线也不能放行"
    : result.rounds.flatMap((round) => (round.verdict === "passed" ? [] : round.reasons)).join("；") || null;
  return sql.begin(async (tx): Promise<Settled> => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('policy-quality-control'))`;
    const [done] = await tx<{ counts: boolean }[]>`UPDATE policy.exam_sittings sitting SET status=${status},note=${note},rounds_passed=${sum.passed},
        critical_wrong=${sum.critical},other_wrong=${sum.other},told=${sum.told},false_asked=${sum.asked},false_missed=${sum.missed},
        models=${answered.models},result=${tx.json(result as never)},lease=NULL,lease_until=NULL,worked_at=now(),finished_at=now()
      WHERE id=${id} AND status='running' AND lease=${lease}
      RETURNING EXISTS(SELECT 1 FROM policy.exam_papers paper WHERE paper.fingerprint=sitting.fingerprint AND paper.replaced_at IS NULL
        AND paper.held_at IS NULL AND paper.counts_from<=sitting.started_at) AS counts`;
    if (!done) return "lost";
    if (!done.counts || status === "void") return "nothing";
    const log = (action: string, after: unknown) => audit(ACTOR, `policy.exam.${action}`, `policy-exam:${paper.country}`, note, null, after, undefined, tx);
    if (status === "failed") {
      const rows =
        kind === "full"
          ? await tx<
              { id: string; valid_until: Date; revoked: boolean }[]
            >`UPDATE policy.exam_releases SET revoked_at=now(),revoked_reason=${note ?? "全卷重考没有过线"}
              WHERE country=${paper.country} AND program=${program} AND routes=${routes} AND revoked_at IS NULL RETURNING id,valid_until,true AS revoked`
          : await tx<
              { id: string; valid_until: Date; revoked: boolean }[]
            >`UPDATE policy.exam_releases SET valid_until=least(valid_until,now()+${LEFT}::interval)
              WHERE country=${paper.country} AND program=${program} AND routes=${routes} AND revoked_at IS NULL AND valid_until>now() RETURNING id,valid_until,false AS revoked`;
      // Older pages, which the same program shows now, may have the same mistake: theirs end as well unless it is put right.
      const shownByIt =
        kind === "full"
          ? await tx<{ id: string; valid_until: Date; revoked: boolean }[]>`UPDATE policy.exam_releases SET valid_until=now()+${LEFT}::interval
              WHERE country=${paper.country} AND showing<>${showing} AND revoked_at IS NULL AND valid_until>now()+${LEFT}::interval RETURNING id,valid_until,false AS revoked`
          : [];
      await end([...rows, ...shownByIt], tx);
      if (rows.length) await log(kind === "full" ? "withdraw" : "shorten", { sitting: id, releases: rows.map((row) => row.id) });
      if (shownByIt.length) await log("shorten", { sitting: id, releases: shownByIt.map((row) => row.id) });
      return kind === "full" && rows.length ? "withdrawn" : rows.length || shownByIt.length ? "shortened" : "nothing";
    }
    if (kind === "spot") {
      const [renewed] = await tx<
        { id: string; valid_until: Date }[]
      >`UPDATE policy.exam_releases SET checked_by=${id},checked_at=now(),valid_until=now()+${GOOD_FOR}::interval
        WHERE id=(SELECT id FROM policy.exam_releases WHERE fingerprint=${paper.fingerprint} AND program=${program} AND routes=${routes}
            AND revoked_at IS NULL AND valid_until>now() AND models @> ${answered.models}::text[] ORDER BY checked_at DESC LIMIT 1)
        RETURNING id,valid_until`;
      if (!renewed) return "nothing";
      await end([{ ...renewed, revoked: false }], tx);
      await log("renew", { sitting: id, release: renewed.id });
      return "renewed";
    }
    const sources = examinedSources(paper.country),
      release = `pqx_${newShortId()}`;
    const [given] = await tx<
      { valid_until: Date }[]
    >`INSERT INTO policy.exam_releases(id,sitting_id,checked_by,fingerprint,country,program,showing,routes,source_ids,languages,
        fulltext_recipe,interpretation_recipe,models,valid_until)
      VALUES(${release},${id},${id},${paper.fingerprint},${paper.country},${program},${showing},${routes},${sources.map((source) => source.id)},
        ${[...new Set(sources.map((source) => source.language))]},${recipes.fulltext},${recipes.interpretation},${answered.models},now()+${GOOD_FOR}::interval)
      RETURNING valid_until`;
    // What an earlier program told with the same models, this one tells by itself (interpretAgain), as long as nothing on
    // the line stands in its way. Where it does not, that is gone in three days.
    const earlier = follows
      ? await tx<{ id: string; valid_until: Date }[]>`UPDATE policy.exam_releases SET valid_until=now()+${LEFT}::interval WHERE country=${paper.country}
          AND program<>${program} AND models<@${answered.models}::text[] AND revoked_at IS NULL AND valid_until>now()+${LEFT}::interval RETURNING id,valid_until`
      : [];
    await end(
      [...earlier, { id: release, valid_until: given!.valid_until }].map((row) => ({ ...row, revoked: false })),
      tx,
    );
    await log("issue", { sitting: id, release, ends_early: earlier.map((row) => row.id) });
    return "issued";
  });
}
