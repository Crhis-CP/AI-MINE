// The books of the policy exam and of the interpretations as an earlier program would have left them, or as they will be
// some days from now (TASK-1061). What the models answered and what was paid stays as it is.
import { sql, type Tx } from "@amp/backend/db";
import { sha256, stableJson } from "@amp/backend/lib/ids";

type Output = ReturnType<typeof JSON.parse>;
export const ANOTHER_PROGRAM = "0".repeat(64);

/** Rewrites releases as nobody but a test does: the table keeps them as they were given. */
export async function rewritten(statement: (tx: Tx) => Promise<unknown>): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`ALTER TABLE policy.exam_releases DISABLE TRIGGER policy_exam_release_guard`;
    await statement(tx);
    await tx`ALTER TABLE policy.exam_releases ENABLE TRIGGER policy_exam_release_guard`;
  });
}
/** Another program was examined, and `showing` one that shows stored pages in another way as well. */
export const examinedAnother = (showing = false) =>
  rewritten(async (tx) => {
    await tx`UPDATE policy.exam_sittings SET program=${ANOTHER_PROGRAM}`;
    await tx`UPDATE policy.exam_releases SET program=${ANOTHER_PROGRAM},showing=CASE WHEN ${showing} THEN ${ANOTHER_PROGRAM} ELSE showing END`;
  });
/** As if so many days had gone by: every day in these books moves back. */
export const later = (days: number) =>
  rewritten(async (tx) => {
    const by = `${days} days`;
    await tx`UPDATE policy.exam_papers SET loaded_at=loaded_at-${by}::interval,counts_from=counts_from-${by}::interval,held_at=held_at-${by}::interval`;
    await tx`UPDATE policy.exam_sittings SET started_at=started_at-${by}::interval,worked_at=worked_at-${by}::interval,finished_at=finished_at-${by}::interval,
      lease_until=lease_until-${by}::interval`;
    await tx`UPDATE policy.exam_releases SET issued_at=issued_at-${by}::interval,checked_at=checked_at-${by}::interval,valid_until=valid_until-${by}::interval,
      revoked_at=revoked_at-${by}::interval`;
    await tx`UPDATE publication.policy_quality_windows SET valid_until=valid_until-${by}::interval`;
    await tx`UPDATE publication.policy_editions SET released_at=released_at-${by}::interval`;
    await tx`UPDATE policy.material_workflows SET updated_at=updated_at-${by}::interval,next_check_at=next_check_at-${by}::interval,looked_at=looked_at-${by}::interval`;
  });

/** An interpretation told other facts, its replies read in another way, and named after that program. */
export async function asAnotherProgram(fulltextRunId: string, change: (output: Output) => Output = (output) => output): Promise<void> {
  const [row] = await sql<{ id: string; output: Output }[]>`SELECT id,output FROM policy.interpretation_runs WHERE fulltext_run_id=${fulltextRunId}`;
  const output = { ...change(row!.output), program: ANOTHER_PROGRAM };
  await sql`UPDATE policy.interpretation_runs SET output=${sql.json(output)},content_hash=${sha256(stableJson(output))} WHERE id=${row!.id}`;
  await sql`UPDATE policy.interpretation_stages SET status='rejected',result=NULL WHERE run_id=${row!.id}`;
}
/** As it was before everything is judged and written anew: under the recipes before, whose questions had other names. Its page is not asked for soon. */
export async function underTheRecipeBefore(material: string): Promise<void> {
  const [row] = await sql<{ run: string; revision: string; id: string }[]>`SELECT work.fulltext_run_id AS run,work.document_revision_id AS revision,made.id
    FROM policy.material_workflows work JOIN policy.interpretation_runs made ON made.fulltext_run_id=work.fulltext_run_id WHERE work.material_id=${material}`;
  await sql`UPDATE receipts SET logical_key='the recipe before '||logical_key,request=jsonb_set(request,'{manifest,upstream_artifacts,0,id}',to_jsonb('the recipe before '||id))
    WHERE id IN (SELECT receipt_id FROM policy.interpretation_stages WHERE run_id=${row!.id} UNION SELECT receipt_id FROM policy.triage_results WHERE revision_id=${row!.revision})`;
  const before = { id: sha256(stableJson([row!.run, "the recipe before"])), recipe_version: "the recipe before" };
  await sql`INSERT INTO policy.interpretation_runs SELECT (jsonb_populate_record(made,${sql.json(before)})).* FROM policy.interpretation_runs made WHERE made.id=${row!.id}`;
  await sql`UPDATE policy.interpretation_stages SET run_id=${before.id} WHERE run_id=${row!.id}`;
  await sql`DELETE FROM policy.interpretation_runs WHERE id=${row!.id}`;
  await sql`UPDATE policy.triage_results SET recipe='the recipe before' WHERE revision_id=${row!.revision}`;
  await sql`UPDATE policy.material_workflows SET processing_recipe_hash='the recipe before',next_check_at=now()+interval '30 days' WHERE material_id=${material}`;
}
/** An interpretation by an earlier recipe beside the one it has, as every document has that was interpreted before a prompt was changed. */
export async function anEarlierRunBeside(fulltextRunId: string): Promise<void> {
  const before = { id: sha256(stableJson([fulltextRunId, "an earlier recipe"])), recipe_version: "an earlier recipe" };
  await sql`INSERT INTO policy.interpretation_runs SELECT (jsonb_populate_record(made,${sql.json(before)})).* FROM policy.interpretation_runs made WHERE made.fulltext_run_id=${fulltextRunId}`;
}
/** As it was before something its text is prepared with was changed: `other` was in that place, and it is to be prepared again. */
async function textPreparedWith(other: { recipeVersion: string } | { reading: string }, material: string): Promise<void> {
  const [work] = await sql<
    { run: string; plan: Output; recipe: string }[]
  >`SELECT run.id AS run,run.plan,run.recipe_hash AS recipe FROM policy.material_workflows work
    JOIN policy.fulltext_runs run ON run.id=work.fulltext_run_id WHERE work.material_id=${material}`;
  const { run, plan, recipe } = work!,
    context = { ...plan.context, ...other };
  const before = {
    id: sha256(stableJson([other, run])),
    recipe_hash: "recipeVersion" in other ? sha256(other.recipeVersion) : recipe,
    plan: {
      ...plan,
      context,
      manifestHash: sha256(stableJson([plan.revisionId, context, plan.sourceBytes, plan.parts])),
      requests: plan.requests.map((request: { partIds: string[] }) => ({ ...request, id: sha256(stableJson([context, request.partIds])) })),
    },
  };
  await sql`INSERT INTO policy.fulltext_runs SELECT (jsonb_populate_record(run,${sql.json(before)})).* FROM policy.fulltext_runs run WHERE run.id=${run}`;
  const [made] = await sql<{ id: string; recipe_version: string }[]>`SELECT id,recipe_version FROM policy.interpretation_runs WHERE fulltext_run_id=${run}`,
    interpretation = { id: sha256(stableJson([before.id, made!.recipe_version])), fulltext_run_id: before.id };
  await sql`INSERT INTO policy.interpretation_runs SELECT (jsonb_populate_record(made,${sql.json(interpretation)})).* FROM policy.interpretation_runs made WHERE made.id=${made!.id}`;
  await sql`UPDATE policy.interpretation_stages SET run_id=${interpretation.id} WHERE run_id=${made!.id}`;
  await sql`DELETE FROM policy.interpretation_runs WHERE id=${made!.id}`;
  await sql`UPDATE policy.material_workflows SET fulltext_run_id=${before.id},processing_recipe_hash='the recipe before',next_check_at=now() WHERE material_id=${material}`;
  await sql`DELETE FROM policy.fulltext_runs WHERE id=${run}`;
}
/** As it was before the prompt of the translation was changed. */
export const textOfTheRecipeBefore = (material: string) => textPreparedWith({ recipeVersion: "the text recipe before" }, material);
/** As it was before originals were read in another way. */
export async function readBefore(material: string): Promise<void> {
  await textPreparedWith({ reading: "the reading before" }, material);
  await sql`UPDATE policy.document_extractions SET recipe='the reading before'
    WHERE revision_id=(SELECT document_revision_id FROM policy.material_workflows WHERE material_id=${material})`;
}
/** From now on until the answer is called, whatever day something is due by in an original is read as 5 March 2027. */
export async function misread(): Promise<() => Promise<unknown>> {
  await sql.unsafe(`CREATE FUNCTION policy.misread() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    NEW.result := regexp_replace(NEW.result::text,'hasta el \\d+ de \\w+ de 2027','hasta el 5 de marzo de 2027','g')::jsonb; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER misread BEFORE INSERT ON policy.document_extractions FOR EACH ROW EXECUTE FUNCTION policy.misread()");
  return () => sql.unsafe("DROP TRIGGER misread ON policy.document_extractions; DROP FUNCTION policy.misread()");
}
/** As it was before the prompt of the 初筛 was changed: judged in other words, and to be judged again. */
export async function judgedBefore(material: string): Promise<void> {
  await sql`WITH judged AS (UPDATE policy.triage_results SET recipe='the 初筛 before'
      WHERE revision_id=(SELECT document_revision_id FROM policy.material_workflows WHERE material_id=${material}) RETURNING receipt_id)
    UPDATE receipts SET logical_key='the 初筛 before '||logical_key,request=jsonb_set(request,'{manifest,upstream_artifacts,0,id}',to_jsonb('the 初筛 before '||id))
    WHERE id IN (SELECT receipt_id FROM judged)`;
  await sql`UPDATE policy.material_workflows SET processing_recipe_hash='the recipe before',next_check_at=now() WHERE material_id=${material}`;
}
/** That program had its statements read a second time in other words: today's program has not bought this answer yet. */
export async function askedOtherwise(fulltextRunId: string): Promise<void> {
  const [stage] = await sql<{ receipt_id: number }[]>`DELETE FROM policy.interpretation_stages WHERE receipt_id=(SELECT min(stage.receipt_id)
      FROM policy.interpretation_stages stage JOIN policy.interpretation_runs run ON run.id=stage.run_id
      WHERE run.fulltext_run_id=${fulltextRunId} AND stage.purpose='policy_verify') RETURNING receipt_id`;
  await sql`UPDATE receipts SET logical_key='another question '||logical_key,request=jsonb_set(request,'{manifest,upstream_artifacts,0,id}','"another question"')
    WHERE id=${stage!.receipt_id}`;
}
