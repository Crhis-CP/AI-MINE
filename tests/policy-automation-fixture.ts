import { sql } from "@amp/backend/db";
import { readSourceDateContext } from "@amp/backend/sources/store";
import { upsertMaterial } from "@amp/backend/content/materials";
import { updateMaterialSourceDate } from "../packages/backend/src/content/date-evidence.ts";
import { observeSourceDate } from "../packages/backend/src/sources/date-extraction.ts";
import type { GuardedFetchOptions } from "@amp/backend/lib/http-fetch";
import { sha256 } from "@amp/backend/lib/ids";
import { type PolicyAutomationProfile, policyProfile } from "../modules/policy/backend/core/automation-profile.ts";
import type { PolicyMetadataObservation } from "../modules/policy/backend/core/metadata.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
/** Recent, because what is older than a month is archived but not interpreted (domain/triage.ts), and in a week that is over, so that a report can cover it. */
export const discovered = new Date(Date.now() - 8 * 86_400_000);
const fact = (value: string) => ({ value, evidenceUrl: "https://source.invalid/official-catalogue", basis: "Synthetic official register fixture" });
/** What a made-up source says of its pages, each of them at https://source.invalid/laws/. */
function profileOf(authority: string): PolicyAutomationProfile {
  return {
    version: 1,
    officialRole: {
      kind: "official_original",
      evidenceUrl: "https://source.invalid/official-catalogue",
      basis: "Synthetic formal publication responsibility",
      singleObjectPattern: "^https://source\\.invalid/laws/[^/]+$",
    },
    identityMarker: { selector: ".formal", pattern: "^Official decree$" },
    titleSelector: "h1",
    numberSelector: ".number",
    originalLinkSelector: null,
    versionSelector: null,
    identity: { authority: fact(authority), jurisdiction: fact("AR"), documentType: fact("decree") },
    language: "en",
    kind: "original",
    recheckMinutes: 60,
    extraction: { bodySelector: "article", attachmentSelector: "a.attachment", maxBytes: 100000, maxResources: 10, maxPages: 10, maxTextBytes: 100000 },
  };
}
let serial = 0;
export async function fixture(query = "", fullText: "allow" | "deny" = "allow") {
  const sourceId = `automation-${++serial}`,
    url = `https://source.invalid/laws/${sourceId}${query}`,
    profile = profileOf(sourceId);
  await sql`INSERT INTO sources(id,name,kind,lane,enabled,config) VALUES(${sourceId},'Synthetic only','web_list','policy',true,${sql.json({ policyProfile: profile })})`;
  await grantDateFixture(sourceId, [url], fullText);
  const material = await upsertMaterial({ sourceId, url, title: "Untrusted listing title", via: "fetch", discoveredAt: discovered });
  const materialId = material.articleId;
  let text = "Permit applies at 10 kg.",
    hits = 0;
  const get = async (address: string) => {
    hits++;
    const body = Buffer.from(
      `<html><span class="formal">Official decree</span><span class="number">1/2026</span><h1>Official mining decree</h1><article><p>${text}</p></article></html>`,
    );
    return { status: 200, url: address, headers: new Headers({ "content-type": "text/html;charset=utf-8" }), body, text: () => body.toString() };
  };
  return {
    sourceId,
    url,
    materialId,
    profile,
    get,
    hits: () => hits,
    setText: (value: string) => {
      text = value;
    },
  };
}

/** Has an original that a test stores by itself known to its source as well, as if its page had just been looked at. */
export async function lookedAt(
  original: {
    sourceId: string;
    permissionVersion: number;
    language: string;
    officialTitle: string;
    identity: { authority: string; jurisdiction: string; documentType: string; documentNumber: string; officialUrl: string };
  },
  record: { expressionId: string; revisionId: string },
): Promise<void> {
  const { sourceId, identity, officialTitle: title } = original,
    { authority, jurisdiction, documentType, documentNumber: number, officialUrl: url } = identity;
  const profile = {
    ...profileOf(authority),
    language: original.language,
    identity: { authority: fact(authority), jurisdiction: fact(jurisdiction), documentType: fact(documentType) },
  };
  await sql`UPDATE sources SET config=${sql.json({ policyProfile: profile })} WHERE id=${sourceId}`;
  const { articleId: materialId } = await upsertMaterial({ sourceId, url, title, via: "fetch", discoveredAt: discovered }),
    { profileHash, sourceConfigHash } = policyProfile((await readSourceDateContext(sourceId))!)!,
    observedAt = new Date().toISOString();
  const metadata: PolicyMetadataObservation = {
    sourceId,
    expressionId: record.expressionId,
    documentRevisionId: record.revisionId,
    materialId,
    materialRevision: 1,
    originalTitle: title,
    publicationDate: null,
    documentNumber: number,
    authority,
    jurisdiction,
    documentType,
    officialUrl: url,
    observedAt,
    discoveredAt: discovered.toISOString(),
    provenance: {
      sourceUrl: url,
      responseStatus: 200,
      resourceHash: sha256(url),
      sourceConfigHash,
      profileHash,
      officialRole: profile.officialRole,
      fields: {
        originalTitle: { selector: profile.titleSelector, raw: title },
        documentNumber: { selector: ".number", raw: number },
        identityMarker: { ...profile.identityMarker, raw: "Official decree" },
        ...profile.identity,
      },
    },
  };
  await sql`INSERT INTO policy.metadata_observations(id,expression_id,document_revision_id,source_id,material_id,material_revision,permission_version,observed_at,metadata)
    VALUES(${`${record.revisionId} ${observedAt}`},${record.expressionId},${record.revisionId},${sourceId},${materialId},1,${original.permissionVersion},${observedAt},${sql.json(metadata as never)})`;
}

export interface FixtureDocument {
  title: string;
  number: string;
  /** One paragraph a line. */
  body: string;
  language: string;
  jurisdiction: string;
  type: string;
  /** The day the source's own list gives for it. */
  date?: string;
  /** Attachments, each linked at the end of the text by its file name. */
  files?: readonly { name: string; body: Buffer; mediaType: string }[];
  /** A gazette that hands the document out for a posted form: what its page has above the text, and where its source finds the facts there. */
  gazette?: { head: string; printed: NonNullable<PolicyAutomationProfile["printed"]> };
  /** Its source permits no full text here, nor a translation of it, as nearly all do. */
  restricted?: true;
}
/** A source of the given language and country whose page shows this title, number and body. */
export async function documentFixture(input: FixtureDocument) {
  const f = await fixture(input.gazette ? "?tipo=2&hasta=" : "", input.restricted ? "deny" : "allow"),
    form = input.gazette && f.url.split("?")[0]!;
  const profile: PolicyAutomationProfile = {
    ...f.profile,
    ...(input.gazette ? { printed: input.gazette.printed } : {}),
    language: input.language,
    identity: {
      ...f.profile.identity,
      jurisdiction: { ...f.profile.identity.jurisdiction, value: input.jurisdiction },
      documentType: { ...f.profile.identity.documentType!, value: input.type },
    },
  };
  const configure = async (policyProfile: PolicyAutomationProfile) => {
    const config = { policyProfile, ...(form ? { forms: [{ url: form }] } : {}) };
    await sql`UPDATE sources SET config=${sql.json(config)} WHERE id=${f.sourceId}`;
    return config;
  };
  const config = await configure(profile);
  if (input.date) {
    const observation = observeSourceDate((await readSourceDateContext(f.sourceId))!, f.url, input.date, "official.date", { format: "iso8601" });
    observation.meaning = "published";
    observation.publicationBasis = "source_published";
    await updateMaterialSourceDate(f.materialId, 1, { sourceDateObservation: observation, permissionVersion: 1, expectedSourceDateVersion: 0 });
  }
  const paragraphs = input.body
    .split("\n")
    .map((line) => `<p>${line}</p>`)
    .concat((input.files ?? []).map(({ name }) => `<p><a class="attachment" href="/laws/${name}">${name}</a></p>`))
    .join("");
  const mediaType = "text/html;charset=utf-8";
  const body = Buffer.from(
    `<html><span class="formal">Official decree</span><span class="number">${input.number}</span><h1>${input.title}</h1>${input.gazette?.head ?? ""}<article>${paragraphs}</article></html>`,
  );
  const get = async (address: string, options: GuardedFetchOptions = {}) => {
    const file = input.files?.find(({ name }) => address === new URL(name, f.url).toString()),
      bytes = file?.body ?? body,
      had = !form || file || (options.method === "POST" && `${address}?${options.body}` === f.url);
    return {
      status: had ? 200 : 405,
      url: address,
      headers: new Headers({ "content-type": file?.mediaType ?? mediaType }),
      body: bytes,
      text: () => bytes.toString(),
    };
  };
  return {
    ...f,
    profile,
    config,
    configure,
    get,
    body,
    mediaType,
    listedOn: input.date ?? null,
    files: (input.files ?? []).map(({ name, body: bytes }) => ({ name, body: bytes })),
  };
}
