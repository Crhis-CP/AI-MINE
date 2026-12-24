import { POLICY_MODEL_BINDING_VERSION } from "../core/quality-binding.ts";
import { runtimeControlSnapshot, assertRuntimeControl } from "@amp/backend/operations/lane-controls";
import { sql, type Db } from "@amp/backend/db";
import { newShortId } from "@amp/backend/lib/ids";

export async function recordPolicyQualityWindow(id: string, validUntil: string, revoked: boolean, db: Db = sql, bindingVersion: string | null = null) {
  await db`INSERT INTO publication.policy_quality_windows(id,valid_until,revoked,binding_version) VALUES(${id},${validUntil},${revoked},${bindingVersion})
 ON CONFLICT(id) DO UPDATE SET valid_until=EXCLUDED.valid_until,revoked=EXCLUDED.revoked`;
}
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
import { readPolicyOriginal, assertOriginalPermissions } from "../core/originals.ts";
import { loadPolicyInterpretation } from "../domain/interpretation-runtime.ts";
import { readPolicyFulltextRun, withCurrentPolicyRun } from "../domain/fulltext-store.ts";
import { validatePolicyFulltextCandidate, PolicyPartCandidateSchema } from "../domain/fulltext-candidate.ts";
import { provenFulltextCandidates } from "../domain/translation-memory.ts";
import { matchingPolicyQuality } from "../domain/quality.ts";
import { policyPublicationIdentity, lockPolicyPublicationHead } from "../core/public-state.ts";
import { evaluateSourcePolicy, lockCurrentSourcePolicies, readSourceProfile } from "@amp/backend/admin/sources";
import { audit } from "@amp/backend/admin/auth";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { policyInterpretationQualityRecipe } from "../domain/references.ts";
import { preparePolicyRelationships, savePolicyRelationships } from "../domain/relationship-links.ts";
import { basicPolicy, listedAttachment, policyCard, readingBlock, withInstrumentFacts, type PolicyDocumentFacts, type PublicIds } from "./policies-project.ts";
import { completePolicy } from "../domain/complete-projection.ts";
import { classifyInstrument, INSTRUMENT_GATE_REASON_ZH, type InstrumentGateResult } from "../core/instrument-gate.ts";
import { argentineLifecycle, type ArLifecycle } from "../core/ar-lifecycle.ts";
import { readStoredReading } from "../core/provision-store.ts";
import { projectPolicyProvisions } from "./policy-provisions-project.ts";
import { policyTriageEnforced } from "../pilot.ts";
import { gateWithTriage, readLatestPolicyTriage, withTriageFacts } from "../core/triage-answer.ts";

export async function setPolicyPublicationState(id: string, input: { withdrawn?: boolean; paused?: boolean; reason: string; actor: string }) {
  if (!input.reason.trim() || !input.actor.trim()) throw new Error("Publication control needs reason and actor");
  await sql.begin(async (tx) => {
    const [before] = await tx`SELECT withdrawn,publishing_paused FROM publication.policy_documents WHERE id=${id} FOR UPDATE`;
    if (!before) throw new Error("Policy not found");
    await tx`UPDATE publication.policy_documents SET withdrawn=coalesce(${input.withdrawn ?? null},withdrawn),publishing_paused=coalesce(${input.paused ?? null},publishing_paused),updated_at=now() WHERE id=${id}`;
    await audit(input.actor, "policy.publication", `policy:${id}`, input.reason, before, input, undefined, tx);
  });
}
/** Explicit worker projection. No request path invokes this, no caller-supplied candidate or qualification is trusted. */
export async function publishPolicyPublication(input: { expressionId: string; fulltextRunId?: string }) {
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
        models: interpretation!.models,
      }
    : null;
  const quality = qualityInput ? await matchingPolicyQuality(qualityInput) : null;
  const resources = [
    { url: meta.officialUrl, document_type: meta.documentType, attachment: false },
    ...snapshot.resources.filter((r) => r.url !== meta.officialUrl).map((r) => ({ url: r.url, document_type: meta.documentType, attachment: r.attachment })),
  ];
  const allowed = async (capability: "public_excerpt" | "public_summary" | "public_original_fulltext" | "public_translation", all: boolean, db?: Db) => {
    for (const resource of all ? resources : resources.slice(0, 1))
      if (
        (
          await evaluateSourcePolicy(
            { source_id: snapshot.sourceId, expected_permission_version: snapshot.permissionVersion, lane: "policy", capability, resource },
            undefined,
            db,
          )
        ).decision !== "allow"
      )
        return false;
    return true;
  };
  if (!(await allowed("public_summary", false)) && !(await allowed("public_excerpt", false))) return pending("permission");
  const originalReadable = fulltext?.status === "program_validated" && (await allowed("public_original_fulltext", true));
  const translationReadable = fulltext?.status === "program_validated" && (await allowed("public_translation", true));
  const complete = !!candidate && !!quality && originalReadable && translationReadable;
  const originalHashes = snapshot.resources.map((r) => [r.url, r.sha256 ?? (r.url === meta.officialUrl ? meta.provenance.resourceHash : null)]);
  const originalContentKey = originalHashes.every(([, hash]) => hash)
    ? sha256(stableJson([native.version_id, snapshot.language, originalHashes]))
    : snapshot.revisionId;
  const processingNotice = await policyProcessingNotice(input.expressionId);
  // The instrument gate (TASK-0576): only final, mining-related legal instruments get any edition, basic or complete.
  const reading = await readStoredReading(snapshot.revisionId),
    officialText = reading.text;
  // 法规初筛 (TASK-0921): once enforced, a stored model answer replaces the gate's keyword reading of mining relevance
  // (structural refusals stand). In the shadow (POLICY_TRIAGE_ENFORCE off) the answer is stored but publication ignores it.
  const triage = policyTriageEnforced() ? await readLatestPolicyTriage(snapshot.revisionId) : null;
  const gate = gateWithTriage(
    classifyInstrument({
      title: meta.originalTitle,
      number: meta.documentNumber,
      issuer: meta.issuer,
      excerpt: officialText.slice(0, 8000),
      documentType: meta.instrumentType,
      language: snapshot.language,
      sourceId: snapshot.sourceId,
    }),
    triage,
  );
  const lifecycle = gate.publishable ? argentineFacts(meta, reading) : null;
  const excerptAllowed = await allowed("public_excerpt", false);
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
      lifecycle,
      "policy-public-3",
      // A triage answer is part of the projection (TASK-0922); untriaged editions keep their earlier hash.
      ...(triage ? [triage] : []),
      // So is what the reading says of itself (TASK-1062), where it changes what the edition would say without it.
      ...(reading.notices && (reading.notices.length || !snapshot.manifest.catalogueClosed) ? [{ reading: reading.notices }] : []),
    ]),
  );
  const write = async (db: Db) => {
    if ((await policyPublicationControl(db)).paused && !excluded) return pending("paused");
    const currentQuality = qualityInput && complete ? await matchingPolicyQuality(qualityInput, db) : null;
    if (complete && !currentQuality) return pending("stale");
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
        if (prior.qualified && (await allowed("public_original_fulltext", true, db)) && (await allowed("public_translation", true, db)))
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
      const visible = await evaluateSourcePolicy(
        {
          source_id: snapshot.sourceId,
          expected_permission_version: snapshot.permissionVersion,
          lane: "policy",
          capability: "public_excerpt",
          resource: { url: resource.url, document_type: meta.documentType, attachment: true },
        },
        undefined,
        db,
      );
      if (visible.decision === "allow") basic.attachment_inventory.push(listedAttachment(resource, reading, readerLink(meta, resource.url)));
    }
    // The reading names every attachment the document speaks of and does not have; before there is one, the list may be open.
    const unread = reading.notices ?? (snapshot.manifest.catalogueClosed ? [] : ["附件清单尚未完整。"]);
    const gaps = [
      ...unread,
      ...basic.attachment_inventory.filter((a) => a.decisive && a.status !== "complete").map((a) => `决定性附件尚未取得：${a.title}`),
      ...(processingNotice ? [processingNotice] : []),
    ];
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
    let full: Policy | null = null;
    if (complete && candidate && loaded) {
      const projected = completePolicy(basic, candidate, loaded.run, evidenceIds, annotationIds, meta.discoveredAt, reading.notices ?? [], (url) =>
        readerLink(meta, url),
      );
      if (projected.success) full = projected.data;
    }
    // Never reuse a model guide as a basic-facts summary. Basic remains the independently captured metadata projection.
    basic.main_points = [];
    basic.guide = null;
    basic.impacts = [];
    basic.sections = [];
    basic.relationships = [];
    basic.evidence = [];
    // Program-read facts of the recognised instrument (no model): nature, stage, Argentine procedure and cited targets.
    const cited = citedTargets(gate, lifecycle, basic.original_title),
      citedIds: string[] = [];
    for (const i of cited.keys()) citedIds.push(await policyPublicId("evidence", `${editionId}:rule:${i}`, db));
    const rule = citedRelationships(cited, citedIds, Policy.parse(basic), snapshot.sourceId, excerptAllowed);
    Object.assign(basic, withInstrumentFacts(Policy.parse(basic), { gate, lifecycle, ...rule, today: new Date().toISOString().slice(0, 10) }));
    // 法规初筛 (TASK-0922): the Chinese title, one-line summary, themes and importance of a triaged mining instrument.
    // Field by field (not Object.assign): the facts touch only these four fields of the projection.
    const facts = withTriageFacts(Policy.parse(basic), triage, !!meta.titleZh);
    basic.title = facts.title;
    basic.summary = facts.summary;
    basic.themes = facts.themes;
    basic.importance = facts.importance;
    if (full && triage?.verdict === "mining_instrument") full.importance = triage.importance;
    const preferred = (await readSourceProfile(snapshot.sourceId, db))?.language ?? null;
    await db`INSERT INTO publication.policy_editions(id,content_hash,policy_id,native_expression_id,native_revision_id,source_id,permission_version,policy_version_id,source_language,preferred_source_language,
   expression_ids,revision_ids,public_resources,basic_card,basic_detail,complete_card,complete_detail,reading,quality_id,discovered_at,original_content_key)
   VALUES(${editionId},${contentHash},${policyId},${input.expressionId},${snapshot.revisionId},${snapshot.sourceId},${snapshot.permissionVersion},${ids.version},${snapshot.language},${preferred},
   ${basic.expressions.map((e) => e.id)},${basic.expressions.map((e) => e.document_revision_id)},${db.json(resources)},${db.json(policyCard(Policy.parse(basic)))},${db.json(basic)},
   ${full ? db.json(policyCard(full)) : null},${full ? db.json(full) : null},${db.json(streams)},${full ? currentQuality!.id : null},${meta.discoveredAt},${originalContentKey}) ON CONFLICT(id) DO UPDATE SET quality_id=coalesce(EXCLUDED.quality_id,publication.policy_editions.quality_id),discovered_at=least(publication.policy_editions.discovered_at,EXCLUDED.discovered_at)`;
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
  if (loaded) return withCurrentPolicyRun(loaded.run, write);
  return sql.begin(async (tx) => {
    await lockCurrentSourcePolicies(tx, [{ sourceId: snapshot.sourceId, permissionVersion: snapshot.permissionVersion }]);
    await assertOriginalPermissions(tx, snapshot.sourceId, snapshot.permissionVersion, snapshot.manifest.resources, snapshot.manifest.identity);
    if (!(await lockPolicyPublicationHead(input.expressionId, snapshot.revisionId, tx))) return pending("stale");
    return write(tx);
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
        INSTRUMENT_GATE_REASON_ZH.instrument,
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

/** The gazette edition's date of an Argentine item: the source's own parsed date, else the date in a national gazette item address. */
export function argentinePublicationDate(meta: Pick<PolicyDocumentFacts, "publicationDate" | "officialUrl">) {
  const source = meta.publicationDate;
  if (source?.origin === "source" && source.interpretation === "parsed" && source.time.local_date && !source.time.condition_text) return source.time.local_date;
  const fromUrl = meta.officialUrl.match(/^https:\/\/www\.boletinoficial\.gob\.ar\/detalleAviso\/[a-z]+\/\d+\/(\d{4})(\d{2})(\d{2})$/);
  return fromUrl ? `${fromUrl[1]}-${fromUrl[2]}-${fromUrl[3]}` : null;
}
/** Argentine procedure from the gazette text (rules only); other jurisdictions get none here. */
export function argentineFacts(
  meta: Pick<PolicyDocumentFacts, "jurisdiction" | "publicationDate" | "officialUrl">,
  reading: { text: string; confirmed: string },
): ArLifecycle | null {
  if (meta.jurisdiction !== "AR") return null;
  return argentineLifecycle({ text: reading.confirmed, whole: reading.text, publicationDate: argentinePublicationDate(meta) });
}

/** Amendment and repeal targets the text states (at most ten), each with the words that state it. */
export function citedTargets(gate: InstrumentGateResult, lifecycle: ArLifecycle | null, originalTitle: string) {
  const cited: { relation: "updates" | "repeals"; citation: string; quote: string; locator: string }[] = [];
  for (const target of lifecycle?.targets ?? [])
    cited.push({
      relation: target.relation,
      citation: target.citation,
      quote: target.quote,
      locator: target.partial ? "原文修改条款（部分条文）" : "原文修改条款",
    });
  if (gate.kind === "zh_amendment_decision" && gate.change)
    for (const name of new Set(originalTitle.match(/《[^》]{2,60}》/g) ?? []))
      cited.push({ relation: gate.change === "repeal" ? "repeals" : "updates", citation: name, quote: originalTitle, locator: "标题" });
  return cited.slice(0, 10);
}
/** The cited targets as relations with their own quoted evidence; the target is resolved when read. */
export function citedRelationships(
  cited: ReturnType<typeof citedTargets>,
  evidenceIds: readonly string[],
  basic: Policy,
  sourceId: string,
  excerptAllowed: boolean,
) {
  const evidence: Policy["evidence"] = cited.map((item, i) => ({
    evidence_id: evidenceIds[i]!,
    source: {
      source_id: sourceId,
      publisher: basic.authority,
      title_original: basic.original_title,
      original_url: basic.original_url,
      insecure_transport: basic.original_url.startsWith("http:"),
      published_time: basic.published_time,
    },
    locator: item.locator,
    excerpt: excerptAllowed ? item.quote.slice(0, 200) : null,
    relation: "supports",
  }));
  const relationships: Policy["relationships"] = cited.map((item, i) => ({
    relation: item.relation,
    target_policy_id: null,
    target_citation: item.citation,
    evidence_ids: [evidenceIds[i]!],
  }));
  return { relationships, evidence };
}
