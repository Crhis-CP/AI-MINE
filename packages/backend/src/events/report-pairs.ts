// Two reports side by side: what of them a comparison may rest on, and the comparison already paid for, if nothing of it has changed since.
import { ReportIdentityDecision, ReportMaterialBinding, type ReportGroupDecisionReader } from "@amp/contracts/site";
import { sql, type Db } from "../db.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { promptVersion, promptText } from "../editorial/prompts.ts";
import { newsRelationMaterials } from "../content/materials.ts";
import { newsMaterialBindings } from "../content/bodies.ts";
import { confirmedGroupingMaterials, manualProcessingExclusions } from "../content/grouping.ts";
import { evaluateSourcePolicy, readCurrentSourcePolicy } from "../sources/permission-store.ts";
import { readSourceDateContext } from "../sources/store.ts";
import { fetchItemsByIds, readGroupingEvidencePublications } from "../publication/items.ts";
import { GROUP_BODY_CHARS } from "./relate.ts";

export const reportGroupRecipe = () => promptVersion("report-group-identity");

export const bindingHash = (article: ReportMaterialBinding, anchor: ReportMaterialBinding) => sha256(stableJson([article, anchor]));

/** Only current public, confirmed materials with no current human grouping/content hold can supply a comparison. */
export async function currentMaterials(ids: string[], db: Db = sql) {
  const unique = [...new Set(ids)].sort();
  const [materials, originals, confirmations, publications, states, held, memberships, standalone] = await Promise.all([
    newsMaterialBindings(unique, db),
    newsRelationMaterials(unique, db),
    confirmedGroupingMaterials(unique, db),
    fetchItemsByIds(unique, db),
    readGroupingEvidencePublications(unique, db),
    manualProcessingExclusions(unique, db),
    db<{ article_id: string; manual: boolean; role: string }[]>`
      SELECT article_id,manual,role FROM fact_articles WHERE article_id=ANY(${unique}::text[])`,
    db<{ article_id: string }[]>`SELECT article_id FROM grouping_overrides WHERE article_id=ANY(${unique}::text[])
      UNION SELECT article_id FROM regroup_pending WHERE article_id=ANY(${unique}::text[])`,
  ]);
  const result = new Map<
    string,
    {
      binding: ReportMaterialBinding;
      original: (typeof originals)[number];
      item: NonNullable<ReturnType<typeof publications.get>>;
      url: string;
      hasFact: boolean;
    }
  >();
  for (const material of materials) {
    const item = publications.get(material.id),
      original = originals.find((row) => row.id === material.id);
    const own = memberships.filter((row) => row.article_id === material.id);
    if (
      !original ||
      !material.content_hash ||
      !item ||
      item.visibility !== "public" ||
      !item.eligible ||
      item.source_mode !== "editorial" ||
      (item.selected && (!item.visible_after || item.visible_after > new Date())) ||
      states.find((row) => row.article_id === material.id)?.withdrawn ||
      held.includes(material.id) ||
      standalone.some((row) => row.article_id === material.id) ||
      own.some((row) => row.manual) ||
      !confirmations.some((row) => row.id === material.id && row.revision === material.revision)
    )
      continue;
    const source = await readSourceDateContext(material.source_id, db),
      policy = await readCurrentSourcePolicy(material.source_id, db);
    if (source?.lane !== "news" || source.participation_mode !== "editorial" || source.archived_at || !policy) continue;
    let allowed = true;
    for (const capability of ["process_locally", "public_summary"] as const) {
      const permitted = await evaluateSourcePolicy(
        {
          source_id: source.id,
          lane: "news",
          capability,
          expected_permission_version: policy.permission_version,
          resource: { url: material.url, attachment: false, document_type: null },
        },
        undefined,
        db,
      );
      allowed &&= permitted.decision === "allow";
    }
    if (!allowed) continue;
    const binding = ReportMaterialBinding.parse({
      articleId: material.id,
      sourceId: material.source_id,
      materialRevision: material.revision,
      contentHash: material.content_hash,
      sourceDateVersion: Number(material.source_date_version),
      permissionVersion: policy.permission_version,
      manualStateHash: sha256(stableJson({ independent: false, manualMembership: false, contentHeld: false, withdrawn: false })),
    });
    result.set(material.id, {
      binding,
      original,
      item,
      url: material.url,
      hasFact: own.some((row) => ["primary", "report"].includes(row.role)),
    });
  }
  return result;
}

export type Material = NonNullable<Awaited<ReturnType<typeof currentMaterials>> extends Map<string, infer Value> ? Value : never>;

const pairMaterial = (material: Material) => ({
  id: material.binding.articleId,
  sourceId: material.binding.sourceId,
  url: material.url,
  sourceTime: material.original.source_time_label,
  text: material.original.original_text.slice(0, GROUP_BODY_CHARS),
  truncated: material.original.original_text.length > GROUP_BODY_CHARS,
});

export const pairInput = (article: Material, anchor: Material) => {
  const ordered = [article, anchor].sort((a, b) => a.binding.articleId.localeCompare(b.binding.articleId));
  return stableJson({ left: pairMaterial(ordered[0]!), right: pairMaterial(ordered[1]!) });
};

export const inputFingerprint = (article: Material, anchor: Material) =>
  sha256(stableJson([reportGroupRecipe(), promptText("report-group-identity"), pairInput(article, anchor)]));

export const readReportIdentityDecision: ReportGroupDecisionReader<Db> = async (input, db) => {
  if (input.recipe !== reportGroupRecipe() || input.lane !== "news") return null;
  const current = await currentMaterials([input.article.articleId, input.anchor.articleId], db);
  const article = current.get(input.article.articleId),
    anchor = current.get(input.anchor.articleId);
  if (
    !article ||
    article.hasFact ||
    !anchor ||
    anchor.hasFact ||
    stableJson(article.binding) !== stableJson(input.article) ||
    stableJson(anchor.binding) !== stableJson(input.anchor) ||
    inputFingerprint(article, anchor) !== input.inputFingerprint
  )
    return null;
  const [row] = await db<{ decision: unknown; receipt_id: number; attempt_id: string }[]>`
    SELECT decision,receipt_id,attempt_id::text FROM events.report_group_decisions
    WHERE input_fingerprint=${input.inputFingerprint} AND binding_hash=${bindingHash(input.article, input.anchor)} AND recipe=${input.recipe} AND state='complete'`;
  const parsed = ReportIdentityDecision.safeParse(row?.decision);
  if (
    !row ||
    !parsed.success ||
    parsed.data.inputFingerprint !== input.inputFingerprint ||
    parsed.data.recipe !== input.recipe ||
    parsed.data.receiptId !== Number(row.receipt_id) ||
    parsed.data.attemptId !== row.attempt_id ||
    stableJson(parsed.data.article) !== stableJson(input.article) ||
    stableJson(parsed.data.anchor) !== stableJson(input.anchor)
  )
    return null;
  return parsed.data;
};
