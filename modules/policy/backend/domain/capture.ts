import { requireRuntimeRunning, assertRuntimeControl } from "@amp/backend/operations/lane-controls";
import type * as cheerio from "cheerio";
import { evaluateSourcePolicy, lockCurrentSourcePolicies, readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { lockPolicySourceConfiguration, readSourceDateContext } from "@amp/backend/sources/store";
import { policyMaterialReference, lockPolicyMaterial, readPolicyMaterialDate } from "@amp/backend/content/materials";
import { sql } from "@amp/backend/db";
import { createHash } from "node:crypto";
import { guardedFetch, type GuardedResponse, type GuardedFetchOptions } from "@amp/backend/lib/http-fetch";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { throughForms } from "@amp/backend/sources/form-address";
import { acquirePolicyOriginal } from "./acquire.ts";
import { policyProfile, type PolicyAutomationProfile } from "../core/automation-profile.ts";
import { decodeOriginal } from "../core/extraction-parse.ts";
import { loadPolicyDocument, PolicyIdentityMismatch, readPolicyIdentityFields, type PolicyIdentityFields } from "../core/identity-fields.ts";
import { recheckAttachments } from "../pipeline/attachment-recheck.ts";
import { pageFiles } from "../pipeline/reading/document.ts";
import { type PolicyMetadataObservation, readPolicyMetadataObservation } from "../core/metadata.ts";
import { filesMissingSince, lookupPolicyOriginalExpression, readPolicyOriginal, recordPolicyOriginal } from "../core/originals.ts";

type Get = (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;
const FILE_PATIENCE_MS = 3 * 86_400_000;
/** Which files a document waits for: one its page lists and nobody can fetch, for three days from the first try on. After that it goes on without the file and says so. */
async function patience(expressionId: string): Promise<(url: string) => boolean> {
  const since = await filesMissingSince(expressionId);
  return (url) => Date.now() - (since.get(url)?.getTime() ?? Date.now()) < FILE_PATIENCE_MS;
}
/** Captures field locations from the configured official single-document page, never a news classifier. */
async function capturePolicyMaterial(sourceId: string, materialId: string, transport: Get = guardedFetch) {
  const source = await readSourceDateContext(sourceId),
    material = await policyMaterialReference(materialId, sourceId);
  if (source?.lane !== "policy" || !source.enabled || !material) return { status: "unavailable" as const };
  const runtime = await requireRuntimeRunning("policy", ["collection"]);
  const configured = policyProfile(source),
    permission = await readCurrentSourcePolicy(sourceId);
  if (!configured) return { status: "needs_configuration" as const };
  if (!permission) return { status: "permission" as const };
  const { profile, profileHash, sourceConfigHash } = configured;
  if (!new RegExp(profile.officialRole.singleObjectPattern, "u").test(material.url)) return { status: "identity" as const };
  const target = new URL(material.url);
  if (target.protocol !== "https:" || target.username || target.password) return { status: "identity" as const };
  const allowed = async (capability: "fetch" | "store_metadata" | "process_locally" | "store_fulltext", url: string, attachment = false) =>
    (
      await evaluateSourcePolicy({
        source_id: sourceId,
        expected_permission_version: permission.permission_version,
        lane: "policy",
        capability,
        resource: { url, document_type: profile.identity.documentType?.value ?? null, attachment },
      })
    ).decision === "allow";
  for (const capability of ["fetch", "store_metadata", "process_locally"] as const)
    if (!(await allowed(capability, material.url))) return { status: "permission" as const };
  const get = throughForms(source.config, transport);
  const received = await get(material.url, { maxBytes: profile.extraction.maxBytes, maxRedirects: 0, timeoutMs: 20_000 });
  const response = { ...received, body: Buffer.from(received.body), headers: new Headers(received.headers) };
  if (
    response.status !== 200 ||
    response.url !== material.url ||
    !response.body.length ||
    response.body.length > profile.extraction.maxBytes ||
    !/html|xml/i.test(response.headers.get("content-type") ?? "")
  )
    return { status: "metadata_unavailable" as const };
  const observedAt = response.fetchedAt ?? new Date().toISOString(),
    mediaType = response.headers.get("content-type");
  let $: cheerio.CheerioAPI, fields: PolicyIdentityFields;
  try {
    $ = loadPolicyDocument(decodeOriginal(response.body, mediaType), mediaType);
    fields = readPolicyIdentityFields($, profile);
  } catch (error) {
    if (!(error instanceof PolicyIdentityMismatch)) throw error;
    // A wrong document kind (news, notices) is an identity result; a missing or ambiguous field stays a failure.
    if (/Unsafe XML/.test(error.message)) return { status: "metadata_unavailable" as const };
    if (/marker|pattern/.test(error.message)) return { status: "identity" as const };
    throw error;
  }
  const { title, marker } = fields,
    number = fields.number ?? undefined;
  const originalLink = profile.originalLinkSelector ? $(profile.originalLinkSelector) : null;
  if (originalLink && (originalLink.length !== 1 || !originalLink.attr("href"))) return { status: "identity" as const };
  const link = originalLink ? { selector: profile.originalLinkSelector!, raw: originalLink.attr("href")! } : undefined;
  const officialUrl = link ? new URL(link.raw, material.url).toString() : material.url;
  const originalTarget = new URL(officialUrl);
  if (originalTarget.protocol !== "https:" || originalTarget.username || originalTarget.password) return { status: "identity" as const };
  if (!(await allowed("store_metadata", officialUrl))) return { status: "permission" as const };
  const equivalentUrls = new Set([officialUrl]);
  if (profile.officialLanguageLinksSelector)
    $(profile.officialLanguageLinksSelector).each((_, node) => {
      const href = $(node).attr("href"),
        language = $(node).attr("hreflang");
      if (!href || !language || language === profile.language) return;
      const url = new URL(href, material.url);
      if (
        url.origin !== originalTarget.origin ||
        url.username ||
        url.password ||
        !new RegExp(profile.officialRole.singleObjectPattern, "u").test(url.toString())
      )
        return;
      equivalentUrls.add(url.toString());
    });
  const input = {
    sourceId,
    permissionVersion: permission.permission_version,
    officialTitle: title.raw,
    identity: {
      jurisdiction: profile.identity.jurisdiction.value,
      authority: profile.identity.authority.value,
      documentType: profile.identity.documentType?.value ?? null,
      documentNumber: number?.raw ?? null,
      officialUrl,
      ...(equivalentUrls.size > 1
        ? { officialEquivalence: { urls: [...equivalentUrls].sort(), evidenceUrl: material.url, locator: profile.officialLanguageLinksSelector! } }
        : {}),
    },
    language: profile.language,
    kind: profile.kind,
    versionKey: fields.version?.raw ?? null,
  };
  const head = await lookupPolicyOriginalExpression(input),
    expectedHead = head.revisionId;
  const fulltextAllowed =
    (await allowed("store_fulltext", officialUrl)) && (await allowed("fetch", officialUrl)) && (await allowed("process_locally", officialUrl));
  // Unchanged content costs nothing downstream: when the identity fields, body text and links equal the archived
  // head's, and so do the bytes of its attachments, keep that revision instead of recording volatile page bytes
  // (generation stamps, nonces). Rechecks of unchanged documents create no revision, extraction, structure or version.
  const samePage = fulltextAllowed && expectedHead ? await unchangedPolicyHead(head, input, permission.permission_version, fields.fingerprint, profile) : null;
  const mayTake = async (url: string) => (await allowed("fetch", url, true)) && (await allowed("store_fulltext", url, true));
  // Files the page lists and the archive knows nothing of, because the source has only learned since to find them. They
  // are asked for in the check below, so that one file that never answers cannot keep the job at it without end.
  const found: NonNullable<typeof samePage>["resources"] = [];
  if (samePage) {
    const main = samePage.resources[0]!,
      { annexes, pictures } = pageFiles({ ...main, body: main.body! }, profile.extraction),
      had = new Set(samePage.resources.map(({ url }) => url));
    for (const url of [...annexes, ...pictures].slice(0, profile.extraction.maxResources - 1))
      if (!had.has(url) && (await mayTake(url)))
        found.push({ url, attachment: true, required: true, mediaType: null, state: "failed", reason: null, sha256: null, bytes: 0, body: null });
  }
  const known = [...(samePage?.resources ?? []), ...found];
  const complete = !!samePage && !found.length && !samePage.resources.some((resource) => resource.required && resource.state !== "acquired");
  // Files read by the check are handed to the acquisition below, not requested again.
  const files = new Map<string, GuardedResponse>();
  const attachmentCheck = samePage
    ? await recheckAttachments(known, {
        maxBytes: profile.extraction.maxBytes,
        documentType: input.identity.documentType,
        last: (await readPolicyMetadataObservation(samePage.original.expressionId))?.provenance.attachmentCheck?.failed,
        allowed: mayTake,
        get: async (url, options) => {
          const file = await get(url, options);
          files.set(url, file);
          return file;
        },
      })
    : null;
  const unchanged = complete && attachmentCheck?.status !== "changed" ? samePage.original : null;
  const archived = ({ url, body, mediaType }: { url: string; body: Buffer; mediaType: string | null }): GuardedResponse => ({
    status: 200,
    url,
    headers: new Headers(mediaType ? { "content-type": mediaType } : {}),
    body,
    text: () => body.toString(),
  });
  // One file replaced or found at last, another unreadable now: the new revision carries the archived copy of the
  // unreadable one, which the check names as unconfirmed, rather than losing it or holding the other file back.
  const unanswered = new Map<string, string | null>();
  for (const { url, body, mediaType, reason } of unchanged ? [] : known)
    if (attachmentCheck?.failed.includes(url)) {
      if (body) files.set(url, archived({ url, body, mediaType }));
      else unanswered.set(url, reason);
    }
  // The page itself is the same: its archived bytes are kept, and with them everything that was made of them.
  const samePageBytes = samePage?.resources[0]?.url === material.url ? archived({ ...samePage.resources[0], body: samePage.resources[0].body! }) : null;
  const original = unchanged
    ? unchanged
    : fulltextAllowed
      ? await acquirePolicyOriginal(
          { ...input, expectedHead },
          profile.extraction,
          async (url, options) => (url === material.url ? (samePageBytes ?? response) : (files.get(url) ?? get(url, options))),
          runtime,
          { waitsFor: await patience(head.expressionId), unanswered },
        )
      : await recordPolicyOriginal(
          {
            ...input,
            expectedHead,
            catalogueClosed: false,
            resources: [
              { url: officialUrl, attachment: false, required: true, mediaType: null, state: "missing", body: null, reason: "当前许可仅保存文书基本信息" },
            ],
          },
          runtime,
        );
  const metadata: PolicyMetadataObservation = {
    sourceId,
    expressionId: original.expressionId,
    documentRevisionId: original.revisionId,
    materialId,
    materialRevision: material.materialRevision,
    originalTitle: title.raw,
    ...(profile.language === "zh" || profile.language.startsWith("zh-") ? { titleZh: title.raw } : {}),
    documentNumber: number?.raw ?? null,
    authority: input.identity.authority,
    jurisdiction: input.identity.jurisdiction,
    documentType: input.identity.documentType,
    officialUrl,
    observedAt,
    discoveredAt: material.discoveredAt.toISOString(),
    publicationDate: await readPolicyMaterialDate(materialId, sourceId),
    provenance: {
      sourceUrl: material.url,
      responseStatus: 200,
      resourceHash: createHash("sha256").update(response.body).digest("hex"),
      sourceConfigHash,
      profileHash,
      officialRole: profile.officialRole,
      ...(attachmentCheck ? { attachmentCheck } : {}),
      fields: {
        originalTitle: title,
        ...(number ? { documentNumber: number } : {}),
        identityMarker: { ...marker, pattern: profile.identityMarker.pattern },
        ...(link ? { officialUrl: link } : {}),
        ...profile.identity,
      },
    },
  };
  await sql.begin(async (tx) => {
    await assertRuntimeControl(tx, runtime);
    await lockPolicyMaterial(tx, material);
    await lockCurrentSourcePolicies(tx, [{ sourceId, permissionVersion: permission.permission_version }]);
    await lockPolicySourceConfiguration(tx, source);
    const [head] = await tx`SELECT current_revision_id FROM policy.expressions WHERE id=${original.expressionId} FOR SHARE`;
    if (head?.current_revision_id !== original.revisionId) throw new Error("Policy original changed before metadata commit");
    await tx`INSERT INTO policy.material_discoveries(expression_id,material_id,source_id,material_revision,discovered_at)
      VALUES(${original.expressionId},${materialId},${sourceId},${material.materialRevision},${material.discoveredAt}) ON CONFLICT DO NOTHING`;
    await tx`UPDATE policy.material_discoveries SET is_current=(expression_id=${original.expressionId}) WHERE source_id=${sourceId} AND material_id=${materialId}`;
    await tx`INSERT INTO policy.metadata_observations(id,expression_id,document_revision_id,source_id,material_id,material_revision,permission_version,observed_at,metadata)
      VALUES(${sha256(stableJson(metadata))},${original.expressionId},${original.revisionId},${sourceId},${materialId},${material.materialRevision},${permission.permission_version},${observedAt},${tx.json(metadata as never)}) ON CONFLICT DO NOTHING`;
  });
  return { status: "captured" as const, ...original, fulltextAllowed, profileHash, unchanged: !!unchanged };
}

/** The archived head and its resources, when its identity, permission and content fingerprint equal the page just read. */
async function unchangedPolicyHead(
  head: { instrumentId: string; versionId: string; expressionId: string; revisionId: string | null },
  input: { sourceId: string; officialTitle: string; identity: Record<string, unknown> },
  permissionVersion: number,
  fingerprint: string | null,
  profile: PolicyAutomationProfile,
) {
  if (!fingerprint || !head.revisionId) return null;
  const snapshot = await readPolicyOriginal(head.expressionId).catch(() => null);
  const main = snapshot?.resources[0] as { body: Buffer | null; mediaType?: string | null } | undefined;
  if (
    !snapshot ||
    !main?.body ||
    snapshot.revisionId !== head.revisionId ||
    snapshot.sourceId !== input.sourceId ||
    snapshot.permissionVersion !== permissionVersion ||
    snapshot.manifest.officialTitle !== input.officialTitle ||
    stableJson(snapshot.manifest.identity) !== stableJson(input.identity)
  )
    return null;
  try {
    const mediaType = main.mediaType ?? null,
      previous = readPolicyIdentityFields(loadPolicyDocument(decodeOriginal(main.body, mediaType), mediaType), profile);
    if (previous.fingerprint !== fingerprint) return null;
  } catch {
    return null;
  }
  return {
    original: {
      instrumentId: head.instrumentId,
      versionId: head.versionId,
      expressionId: head.expressionId,
      revisionId: snapshot.revisionId,
      created: false,
      state: snapshot.manifest.state,
    },
    resources: snapshot.manifest.resources.map((resource, index) => ({ ...resource, body: snapshot.resources[index]!.body })),
  };
}

import { withSourceCrawl, crawlFetch } from "@amp/backend/acquisition/crawl";
async function pacedCapturePolicyMaterial(sourceId: string, materialId: string, get?: Get, expectedSessionId?: string) {
  if (get) return capturePolicyMaterial(sourceId, materialId, get);
  const source = await readSourceDateContext(sourceId);
  if (!source) return { status: "unavailable" as const };
  return withSourceCrawl(source, `policy:${sourceId}:${materialId}`, () => capturePolicyMaterial(sourceId, materialId, crawlFetch), { expectedSessionId });
}
export { pacedCapturePolicyMaterial as capturePolicyMaterial };
