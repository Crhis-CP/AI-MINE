import { POLICY_MODEL_BINDING_VERSION } from "../core/quality-binding.ts";
import { runtimeControlSnapshot, assertRuntimeControl } from "@amp/backend/operations/lane-controls";
import { sql, type Db } from "@amp/backend/db";
import { newShortId } from "@amp/backend/lib/ids";

export async function policyPublicId(kind: string, internalId: string, db: Db = sql) {
  const [r] = await db<
    { public_id: string }[]
  >`INSERT INTO publication.policy_ids(kind,internal_id,public_id) VALUES(${kind},${internalId},${`pol_${newShortId(12)}`})
  ON CONFLICT(kind,internal_id) DO UPDATE SET internal_id=EXCLUDED.internal_id RETURNING public_id`;
  return r!.public_id;
}

import { Policy } from "@amp/contracts/http/public";
import { policyProcessingNotice } from "../domain/processing-notice.ts";
import { readPolicyMetadataObservation } from "../core/metadata.ts";
import { readerLink } from "../core/printed-facts.ts";
import { readPolicyOriginal, assertOriginalPermissions, sourceAllows } from "../core/originals.ts";
import { loadPolicyInterpretation } from "../domain/interpretation-runtime.ts";
import { readPolicyFulltextRun, withCurrentPolicyRun } from "../domain/fulltext-store.ts";
import { validatePolicyFulltextCandidate, PolicyPartCandidateSchema } from "../domain/fulltext-candidate.ts";
import { provenFulltextCandidates } from "../domain/translation-memory.ts";
import { matchingPolicyQuality } from "../domain/quality.ts";
import { examQualification } from "../pipeline/exam/releases.ts";
import { lockPolicyPublicationHead, policyPublicationIdentity, type SourcePage, takePolicyPlace } from "../core/public-state.ts";
import { lockCurrentSourcePolicies, readSourceDateContext, readSourceProfile } from "@amp/backend/admin/sources";
import { audit } from "@amp/backend/admin/auth";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { policyInterpretationQualityRecipe } from "../domain/references.ts";
import { preparePolicyRelationships, savePolicyRelationships } from "../domain/relationship-links.ts";
import { basicPolicy, listedAttachment, policyCard, readingBlock, type PublicIds } from "./policies-project.ts";
import { editionOf } from "./edition.ts";
import { readFacts } from "./read-facts.ts";
import { gateDocument, INSTRUMENT_GATE_REASON_ZH, type InstrumentGateResult } from "../core/instrument-gate.ts";
import { readStoredReading } from "../core/provision-store.ts";
import { projectPolicyProvisions } from "./policy-provisions-project.ts";
import { policyTriageEnforced } from "../pilot.ts";
import { gateWithTriage, readLatestPolicyTriage } from "../core/triage-answer.ts";

export async function setPolicyPublicationState(id: string, input: { withdrawn?: boolean; paused?: boolean; reason: string; actor: string }) {
  if (!input.reason.trim() || !input.actor.trim()) throw new Error("Publication control needs reason and actor");
  await sql.begin(async (tx) => {
    const [before] = await tx`SELECT withdrawn,publishing_paused FROM publication.policy_documents WHERE id=${id} FOR UPDATE`;
    if (!before) throw new Error("Policy not found");
    await tx`UPDATE publication.policy_documents SET withdrawn=coalesce(${input.withdrawn ?? null},withdrawn),publishing_paused=coalesce(${input.paused ?? null},publishing_paused),updated_at=now() WHERE id=${id}`;
    await audit(input.actor, "policy.publication", `policy:${id}`, input.reason, before, input, undefined, tx);
  });
}
/**
 * Explicit worker projection. No request path invokes this, no caller-supplied candidate or qualification is trusted.
 * `page` is the one whose turn it is: the same original may stand on others too, and theirs is not touched.
 */
export async function publishPolicyPublication(input: { expressionId: string; fulltextRunId?: string; page?: SourcePage }) {
  const pending = (reason: "identity" | "permission" | "paused" | "withdrawn" | "stale" | "not_instrument", detail?: string) => ({
    status: "pending" as const,
    reason,
    ...(detail ? { detail } : {}),
  });
  const meta = await readPolicyMetadataObservation(input.expressionId),
    snapshot = await readPolicyOriginal(input.expressionId),
    native = await policyPublicationIdentity(input.expressionId);
  if (
    !meta ||
    !snapshot ||
    !native ||
    meta.documentRevisionId !== snapshot.revisionId ||
    !meta.authority ||
    !meta.jurisdiction ||
    !meta.provenance.fields.identityMarker
  )
    return pending("identity");
  const loaded = input.fulltextRunId ? await readPolicyFulltextRun(input.fulltextRunId) : null;
  if (loaded && (loaded.run.plan.context.expressionId !== input.expressionId || loaded.run.snapshot.revisionId !== snapshot.revisionId))
    return pending("stale");
  const interpretation = input.fulltextRunId ? await loadPolicyInterpretation(input.fulltextRunId) : null;
  const excluded = interpretation?.status === "excluded" && interpretation.semantic_verified && interpretation.candidate?.relevance === "excluded";
  // Proven checkpoints (direct or translation memory) or, for a Chinese original, the original itself.
  const fulltext = loaded
    ? validatePolicyFulltextCandidate(
        loaded.run.plan,
        (await provenFulltextCandidates(loaded.run)).candidates.map((c) => PolicyPartCandidateSchema.parse(c)),
      )
    : null;
  const candidate =
    interpretation?.semantic_verified && interpretation.modelEvidenceComplete && interpretation.candidate?.relevance === "relevant"
      ? interpretation.candidate
      : null;
  const relationLinks = candidate && loaded ? await preparePolicyRelationships(loaded.run, candidate) : [];
  const qualityInput = candidate
    ? {
        sourceId: snapshot.sourceId,
        language: snapshot.language,
        fulltextRecipe: loaded!.run.plan.context.recipeVersion,
        interpretationRecipe: policyInterpretationQualityRecipe(interpretation!.recipeVersion),
      }
    : null;
  /** A release the Owner signed, for the models whatever part they had, or one a passed exam gave, each in its own (TASK-1061). */
  const qualified = async (db: Db = sql) => {
    if (!qualityInput) return null;
    const signed = await matchingPolicyQuality({ ...qualityInput, models: interpretation!.models }, db);
    if (signed) return { ...signed, program: null };
    return examQualification({ ...qualityInput, models: interpretation!.parts }, await readSourceDateContext(snapshot.sourceId, db), db);
  };
  const quality = await qualified();
  const resources = [
    { url: meta.officialUrl, document_type: meta.documentType, attachment: false },
    ...snapshot.resources.filter((r) => r.url !== meta.officialUrl).map((r) => ({ url: r.url, document_type: meta.documentType, attachment: r.attachment })),
  ];
  const page = resources.slice(0, 1);
  const allowed = (capability: Parameters<typeof sourceAllows>[1], of = resources, db?: Db) => sourceAllows(snapshot, capability, of, db);
  if (!(await allowed("public_summary", page)) && !(await allowed("public_excerpt", page))) return pending("permission");
  // The full original and its full translation are shown as far as each is permitted. The interpretation is this site's
  // own words and the sentences it quotes; it does not depend on them (TASK-1064).
  const originalReadable = fulltext?.status === "program_validated" && (await allowed("public_original_fulltext"));
  const translationReadable =
    fulltext?.status === "program_validated" && loaded!.run.plan.context.translation !== "none" && (await allowed("public_translation"));
  const interpretationAllowed = async (db?: Db) => (await allowed("public_summary", resources, db)) && (await allowed("public_excerpt", resources, db));
  const complete = !!candidate && !!quality && (await interpretationAllowed());
  const originalHashes = snapshot.resources.map((r) => [r.url, r.sha256 ?? (r.url === meta.officialUrl ? meta.provenance.resourceHash : null)]);
  const originalContentKey = originalHashes.every(([, hash]) => hash)
    ? sha256(stableJson([native.version_id, snapshot.language, originalHashes]))
    : snapshot.revisionId;
  const processingNotice = await policyProcessingNotice(input.expressionId);
  // The instrument gate (TASK-0576): only final, mining-related legal instruments get any edition, basic or complete.
  const reading = await readStoredReading(snapshot.revisionId);
  // 法规初筛 (TASK-0921): once enforced, a stored model answer replaces the gate's keyword reading of mining relevance
  // (structural refusals stand). In the shadow (POLICY_TRIAGE_ENFORCE off) the answer is stored but publication ignores it.
  const triage = policyTriageEnforced() ? await readLatestPolicyTriage(snapshot.revisionId) : null;
  const gate = gateWithTriage(gateDocument(meta, reading.text, snapshot.language), triage);
  const facts = gate.publishable ? readFacts(meta, reading, gate) : null;
  const excerptAllowed = await allowed("public_excerpt", page);
  const factsKey = {
    title: meta.originalTitle,
    titleZh: meta.titleZh ?? null,
    number: meta.documentNumber,
    authority: meta.authority,
    ...(meta.publisher === meta.authority ? {} : { publisher: meta.publisher }),
    jurisdiction: meta.jurisdiction,
    documentType: meta.documentType,
    url: meta.officialUrl,
    ...(meta.link === meta.officialUrl ? {} : { link: meta.link }),
    publicationDate: meta.publicationDate ?? null,
    processingNotice,
  };
  const contentHash = sha256(
    stableJson([
      snapshot.revisionId,
      factsKey,
      fulltext?.status === "program_validated" ? fulltext.accepted : null,
      complete ? candidate : null,
      gate.recipe,
      facts?.lifecycle ?? null,
      "policy-public-4",
      // A triage answer is part of the projection (TASK-0922); untriaged editions keep their earlier hash.
      ...(triage ? [triage] : []),
      // The exam qualifies pages as the examined program makes them, so another program makes them anew.
      ...(complete && quality.program ? [{ examined: quality.program }] : []),
      // So is what the reading says of itself (TASK-1062), where it changes what the edition would say without it.
      ...(reading.notices && (reading.notices.length || !snapshot.manifest.catalogueClosed) ? [{ reading: reading.notices }] : []),
    ]),
  );
  const write = async (db: Db) => {
    if ((await policyPublicationControl(db)).paused && !excluded) return pending("paused");
    const currentQuality = complete ? await qualified(db) : null;
    if (complete && currentQuality?.program !== quality.program) return pending("stale");
    // Both aliases are serialised before resolving the random public identity.
    for (const key of [native.instrument_id, meta.materialId].sort()) await db`SELECT pg_advisory_xact_lock(hashtext(${`policy-public:${key}`} ))`;

    const [bound] = await db<
      { public_id: string }[]
    >`SELECT public_id FROM publication.policy_ids WHERE (kind='instrument' AND internal_id=${native.instrument_id}) OR (kind='material' AND internal_id=${meta.materialId}) ORDER BY kind LIMIT 1`;
    const policyId = bound?.public_id ?? `pol_${newShortId(12)}`;
    for (const [kind, key] of [
      ["instrument", native.instrument_id],
      ["material", meta.materialId],
    ])
      await db`INSERT INTO publication.policy_ids(kind,internal_id,public_id) VALUES(${kind!},${key!},${policyId}) ON CONFLICT(kind,internal_id) DO NOTHING`;
    await db`INSERT INTO publication.policy_documents(id) VALUES(${policyId}) ON CONFLICT DO NOTHING`;
    const [doc] = await db<
      { withdrawn: boolean; automatic_excluded: boolean; publishing_paused: boolean; first_public_at: Date | null; instrument_gate_hold: unknown }[]
    >`SELECT withdrawn,automatic_excluded,publishing_paused,first_public_at,instrument_gate_hold FROM publication.policy_documents WHERE id=${policyId} FOR UPDATE`;
    if (doc!.withdrawn) return pending("withdrawn");
    if (excluded) {
      // A verified model exclusion takes over from any gate hold, so passing the gate later cannot un-hide it.
      await db`UPDATE publication.policy_documents SET automatic_excluded=true,instrument_gate_hold=NULL,updated_at=now() WHERE id=${policyId}`;
      return pending("identity");
    }
    if (!(await applyInstrumentGate(db, policyId, doc!, gate))) return pending("not_instrument", `${INSTRUMENT_GATE_REASON_ZH[gate.reason]}：${gate.detail}`);
    doc!.automatic_excluded = (
      await db<{ automatic_excluded: boolean }[]>`SELECT automatic_excluded FROM publication.policy_documents WHERE id=${policyId}`
    )[0]!.automatic_excluded;
    if (doc!.publishing_paused) return pending("paused");
    if (candidate) await db`UPDATE publication.policy_documents SET automatic_excluded=false WHERE id=${policyId}`;
    else if (doc!.automatic_excluded) return pending("identity");
    // A metadata retry cannot supersede an existing complete edition of the same current original.
    if (!complete) {
      const [prior] = await db`SELECT e.id,
       (NOT q.revoked AND q.valid_until>now() AND q.binding_version=${POLICY_MODEL_BINDING_VERSION}) AS qualified
       FROM publication.policy_editions e LEFT JOIN publication.policy_quality_windows q ON q.id=e.quality_id
       WHERE e.policy_id=${policyId} AND e.native_revision_id=${snapshot.revisionId} AND e.complete_detail IS NOT NULL ORDER BY e.released_at DESC LIMIT 1`;
      if (prior) {
        if (prior.qualified && (await interpretationAllowed(db)))
          return { status: "published" as const, mode: "complete" as const, policyId, editionId: String(prior.id) };
        // Keep the independently evidenced basic projection. A newer placeholder must not hide this same content after a new qualification restores it.
        return { status: "published" as const, mode: "basic_facts" as const, policyId, editionId: String(prior.id), pending: "quality" as const };
      }
    }
    const editionId = await policyPublicId("edition", `${policyId}:${contentHash}`, db),
      ids: PublicIds = {
        policy: policyId,
        version: await policyPublicId("version", native.version_id, db),
        originalExpression: await policyPublicId("expression", `${input.expressionId}:original`, db),
        originalRevision: await policyPublicId("revision", `${editionId}:original`, db),
        translationExpression: await policyPublicId("expression", `${input.expressionId}:zh`, db),
        translationRevision: await policyPublicId("revision", `${editionId}:zh`, db),
        authority: await policyPublicId("authority", meta.authority!, db),
        publisher: await policyPublicId("publisher", snapshot.sourceId, db),
      };
    const at = doc!.first_public_at?.toISOString() ?? new Date().toISOString(),
      basic = basicPolicy(meta, ids, at, snapshot.sequence);
    if (!basic) return pending("identity");
    basic.expressions[0]!.language = snapshot.language;
    basic.expressions[0]!.kind = native.kind;
    for (const resource of snapshot.resources.filter((r) => r.attachment)) {
      const file = { url: resource.url, document_type: meta.documentType, attachment: true };
      if (await allowed("public_excerpt", [file], db)) basic.attachment_inventory.push(listedAttachment(resource, reading, readerLink(meta, resource.url)));
    }
    // The reading names every attachment that the document speaks of and that was not read; before there is one, the list may be open.
    const unread = reading.notices ?? [
      ...(snapshot.manifest.catalogueClosed ? [] : ["附件清单尚未完整。"]),
      ...basic.attachment_inventory.filter((a) => a.status !== "complete").map((a) => `附件尚未取得：${a.title}`),
    ];
    const gaps = [...unread, ...(processingNotice ? [processingNotice] : [])];
    if (gaps.length) basic.gaps = [...new Set(gaps)].slice(0, 5);
    const evidenceIds: Record<string, string> = {};
    const annotationIds: Record<string, string> = {};
    for (const part of loaded?.run.plan.parts ?? [])
      for (const annotation of part.annotations ?? [])
        annotationIds[annotation.annotation_id] ??= await policyPublicId("annotation", `${editionId}:${annotation.annotation_id}`, db);
    if (candidate) for (const e of candidate.evidence) evidenceIds[e.id] = await policyPublicId("evidence", `${editionId}:${e.id}`, db);
    const streams: Record<
      string,
      { revision: string; language: string; mode: "original" | "official_translation" | "ai_translation"; blocks: ReturnType<typeof readingBlock>[] }
    > = {};
    if (fulltext?.status === "program_validated" && loaded) {
      const entries = loaded.run.plan.parts;
      const blocks = async (translated: boolean) => {
        const result = [];
        for (const part of entries) {
          const checked = fulltext.accepted.find((p) => p.partId === part.partId)!;
          const refs = candidate?.evidence.filter((e) => e.part_id === part.partId).map((e) => evidenceIds[e.id]!) ?? [];
          const block = readingBlock(
            await policyPublicId("block", `${editionId}:${part.partId}`, db),
            translated ? checked.content : part.source,
            part.format,
            part.resourceUrl,
            refs,
          );
          if (part.annotations?.length) block.source_annotations = part.annotations.map((a) => ({ ...a, annotation_id: annotationIds[a.annotation_id]! }));
          result.push(block);
        }
        return result;
      };
      if (originalReadable)
        streams[ids.originalExpression] = { revision: ids.originalRevision, language: snapshot.language, mode: native.kind, blocks: await blocks(false) };
      if (translationReadable && !/^zh(?:-|$)/i.test(snapshot.language)) {
        streams[ids.translationExpression] = { revision: ids.translationRevision, language: "zh-CN", mode: "ai_translation", blocks: await blocks(true) };
        basic.expressions.push({
          ...basic.expressions[0]!,
          id: ids.translationExpression,
          document_revision_id: ids.translationRevision,
          language: "zh-CN",
          kind: "ai_translation",
          issuing_body: null,
        });
        basic.versions[0]!.expression_ids.push(ids.translationExpression);
        basic.selected_expression_id = ids.translationExpression;
      }
      const selected = streams[basic.selected_expression_id!];
      for (const e of basic.expressions) e.reading_state = streams[e.id] ? "complete" : "restricted";
      if (selected)
        basic.reading = {
          mode: selected.mode,
          state: selected.mode === "original" && /^zh/.test(selected.language) ? "not_needed" : "complete",
          completeness: "complete",
          completed_blocks: selected.blocks.length,
          total_blocks: selected.blocks.length,
          blocks: [],
          next_cursor: null,
          attribution: selected.mode === "ai_translation" ? "AI辅助译文" : "原文",
          limitation: "阅读材料不代表完整政策解读已获资格。",
          language: selected.language,
          document_revision_id: selected.revision,
          expression_id: basic.selected_expression_id!,
          redistribution: "restricted",
        };
    }
    const { basic: told, full } = await editionOf(Policy.parse(basic), {
      gate,
      facts,
      triage,
      chineseTitle: !!meta.titleZh,
      interpretation: complete ? candidate : null,
      sourceOf: (partId) => {
        const part = loaded!.run.plan.parts.find((one) => one.partId === partId)!;
        return { url: readerLink(meta, part.resourceUrl), locator: part.nodePath };
      },
      sourceId: snapshot.sourceId,
      excerptAllowed,
      today: new Date().toISOString().slice(0, 10),
      evidenceId: (name) => policyPublicId("evidence", `${editionId}:${name}`, db),
    });
    const preferred = (await readSourceProfile(snapshot.sourceId, db))?.language ?? null;
    await db`INSERT INTO publication.policy_editions(id,content_hash,policy_id,native_expression_id,native_revision_id,source_id,permission_version,policy_version_id,source_language,preferred_source_language,
   expression_ids,revision_ids,public_resources,basic_card,basic_detail,complete_card,complete_detail,reading,quality_id,discovered_at,original_content_key)
   VALUES(${editionId},${contentHash},${policyId},${input.expressionId},${snapshot.revisionId},${snapshot.sourceId},${snapshot.permissionVersion},${ids.version},${snapshot.language},${preferred},
   ${told.expressions.map((e) => e.id)},${told.expressions.map((e) => e.document_revision_id)},${db.json(resources)},${db.json(policyCard(told))},${db.json(told)},
   ${full ? db.json(policyCard(full)) : null},${full ? db.json(full) : null},${db.json(streams)},${full ? currentQuality!.id : null},${meta.discoveredAt},${originalContentKey}) ON CONFLICT(id) DO UPDATE SET quality_id=coalesce(EXCLUDED.quality_id,publication.policy_editions.quality_id),discovered_at=least(publication.policy_editions.discovered_at,EXCLUDED.discovered_at)`;
    // Told once more just as it had been before another program told it otherwise, a page is that edition again, and
    // readers are shown the newest.
    await db`UPDATE publication.policy_editions edition SET released_at=now() WHERE edition.id=${editionId}
      AND EXISTS(SELECT 1 FROM publication.policy_editions later WHERE later.policy_id=edition.policy_id
        AND later.native_expression_id=edition.native_expression_id AND later.released_at>edition.released_at)`;
    // Deterministic provisions of this revision, when stored and the original may be shown (逐条对照; no model).
    await projectPolicyProvisions(snapshot.revisionId, db);
    if (full) await savePolicyRelationships(db, policyId, editionId, relationLinks, evidenceIds);
    await db`UPDATE publication.policy_documents SET first_public_at=coalesce(first_public_at,${at}::timestamptz),updated_at=now() WHERE id=${policyId}`;
    return {
      status: "published" as const,
      mode: full ? ("complete" as const) : ("basic_facts" as const),
      policyId,
      editionId,
      ...(!full ? { pending: quality ? ("interpretation" as const) : ("quality" as const) } : {}),
    };
  };
  /** Shown or refused, this is what the page at the source holds from now on; where it only waits, the one before stays. */
  const settle = async (db: Db) => {
    const done = await write(db),
      settled = done.status === "published" || done.reason === "identity" || done.reason === "not_instrument";
    if (settled && input.page) await takePolicyPlace(input.expressionId, input.page, db);
    return done;
  };
  if (loaded) return withCurrentPolicyRun(loaded.run, settle);
  return sql.begin(async (tx) => {
    await lockCurrentSourcePolicies(tx, [{ sourceId: snapshot.sourceId, permissionVersion: snapshot.permissionVersion }]);
    await assertOriginalPermissions(tx, snapshot.sourceId, snapshot.permissionVersion, snapshot.manifest.resources, snapshot.manifest.identity);
    if (!(await lockPolicyPublicationHead(input.expressionId, snapshot.revisionId, tx))) return pending("stale");
    return settle(tx);
  });
}

/** Read/lock within the caller's write transaction; public readers never consult this control. */
export async function policyPublicationControl(db: Db = sql) {
  const runtime = await runtimeControlSnapshot("policy", ["publication"], db);
  await assertRuntimeControl(db, runtime, false);
  await db`SELECT pg_advisory_xact_lock_shared(hashtext('policy-publication-control'))`;
  const [row] = await db<{ paused: boolean; version: number }[]>`SELECT paused,version FROM publication.policy_publication_control WHERE lane='policy'`;
  if (!row) throw new Error("Policy publication control unavailable");
  return { ...row, paused: row.paused || runtime.paused };
}
export async function setPolicyPublicationPaused(input: { expectedVersion: number; paused: boolean; reason: string; actor: string }) {
  if (!input.reason.trim() || !input.actor.trim()) throw new Error("Publication control needs reason and actor");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('policy-publication-control'))`;
    const [row] = await tx`UPDATE publication.policy_publication_control SET paused=${input.paused},version=version+1,updated_at=now()
      WHERE lane='policy' AND version=${input.expectedVersion} RETURNING version`;
    if (!row) throw new Error("Policy publication control changed");
    await audit(input.actor, "policy.publication", "policy:lane", input.reason, null, input, undefined, tx);
    return Number(row.version);
  });
}

const GATE_ACTOR = "system:policy-instrument-gate";
/** What the gate stores on a hidden document: enough to explain and to undo exactly this hold. */
export function instrumentGateHold(gate: InstrumentGateResult) {
  return { kind: gate.kind, final: gate.final, mining: gate.mining, reason: gate.reason, detail: gate.detail, recipe: gate.recipe };
}
/**
 * Hold or release one document under the instrument gate inside the caller's transaction. A failing item is hidden
 * through automatic_excluded with the gate's reason in instrument_gate_hold (audited on every change); a passing item
 * releases only a hold the gate itself set. A verified model exclusion (automatic_excluded without a gate hold) is left alone.
 */
export async function applyInstrumentGate(
  db: Db,
  policyId: string,
  doc: { automatic_excluded: boolean; instrument_gate_hold: unknown },
  gate: InstrumentGateResult,
  actor = GATE_ACTOR,
) {
  if (gate.publishable) {
    if (doc.instrument_gate_hold) {
      await db`UPDATE publication.policy_documents SET automatic_excluded=false,instrument_gate_hold=NULL,updated_at=now() WHERE id=${policyId}`;
      await audit(
        actor,
        "policy.instrument_gate.release",
        `policy:${policyId}`,
        INSTRUMENT_GATE_REASON_ZH[gate.reason],
        doc.instrument_gate_hold,
        instrumentGateHold(gate),
        undefined,
        db,
      );
    }
    return true;
  }
  if (doc.automatic_excluded && !doc.instrument_gate_hold) return false;
  const hold = instrumentGateHold(gate);
  if (stableJson(doc.instrument_gate_hold ?? null) !== stableJson(hold)) {
    await db`UPDATE publication.policy_documents SET automatic_excluded=true,instrument_gate_hold=${db.json(hold)},updated_at=now() WHERE id=${policyId}`;
    await audit(
      actor,
      "policy.instrument_gate.hold",
      `policy:${policyId}`,
      `${INSTRUMENT_GATE_REASON_ZH[gate.reason]}：${gate.detail}`,
      doc.instrument_gate_hold ?? null,
      hold,
      undefined,
      db,
    );
  }
  return false;
}
