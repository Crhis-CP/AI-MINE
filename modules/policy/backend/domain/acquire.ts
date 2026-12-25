import { requireRuntimeRunning, type RuntimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { CrawlDeferred, CrawlBlocked } from "@amp/backend/acquisition/pacing";
import { evaluateSourcePolicy } from "@amp/backend/sources/permission-store";
import { guardedFetch, type GuardedFetchOptions, type GuardedResponse } from "@amp/backend/lib/http-fetch";
import { recordPolicyOriginal } from "../core/originals.ts";
import type { PolicyOriginalInput } from "../core/types.ts";
import { decodeOriginal, validateProfile, type ExtractionProfile } from "../core/extraction-parse.ts";
import { loadPolicyDocument } from "../core/identity-fields.ts";
import { pageFiles } from "../pipeline/reading/document.ts";

type Input = Omit<PolicyOriginalInput, "resources" | "catalogueClosed">;
type Get = (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;
/** Whether the page links every attachment its text refers to, where the source says how it refers to them. */
function linksItsReferences(page: string, mediaType: string | null, profile: ExtractionProfile): boolean {
  if (!profile.attachmentReferencePattern) return true;
  const $ = loadPolicyDocument(page, mediaType),
    body = $(profile.bodySelector!);
  const labelsIn = (text: string) => {
    const labels = new Set<string>();
    for (const match of text.matchAll(new RegExp(profile.attachmentReferencePattern!, "giu"))) {
      if (!match[1]?.trim() || labels.size >= profile.maxResources) throw new Error("Attachment references are not bounded labels");
      labels.add(match[1].trim().toLocaleLowerCase());
    }
    return labels;
  };
  if (body.length !== 1) return false;
  const linked = labelsIn(
    $(profile.attachmentSelector!)
      .map((_, el) => $(el).text())
      .get()
      .join("\n"),
  );
  return [...labelsIn(body.text())].every((label) => linked.has(label));
}
type Options = {
  /** Whether the document waits for this file, which could not be fetched; the reading names the file where it does not. */
  waitsFor?: (url: string) => boolean;
  /** Files already asked for in this run without success, with what the archive says of each: not asked again. */
  unanswered?: ReadonlyMap<string, string | null>;
};
const NOT_FETCHED = "原件取得失败";
/**
 * Fetches and archives an official original with its files: the annexes it lists and the pictures in its text. A file
 * outside the source's permission is not asked for; that one and any over the limit are named by the reading.
 */
export async function acquirePolicyOriginal(
  inputValue: Input,
  profileValue: ExtractionProfile,
  get: Get = guardedFetch,
  collectionControl?: RuntimeControlSnapshot,
  { waitsFor = () => true, unanswered = new Map() }: Options = {},
) {
  const runtime = collectionControl ?? (await requireRuntimeRunning("policy", ["collection"]));
  const input = structuredClone(inputValue),
    profile = { ...profileValue };
  validateProfile(profile);
  const resources: PolicyOriginalInput["resources"] = [];
  const permitted = async (url: string, attachment: boolean) => {
    for (const capability of ["fetch", "store_metadata", "store_fulltext", "process_locally"] as const) {
      const permission = await evaluateSourcePolicy({
        source_id: input.sourceId,
        expected_permission_version: input.permissionVersion,
        lane: "policy",
        capability,
        resource: { url, document_type: input.identity.documentType, attachment },
      });
      if (permission.decision !== "allow") return capability;
    }
    return null;
  };
  const missing = (url: string, attachment: boolean, reason: string): PolicyOriginalInput["resources"][number] => ({
    url,
    attachment,
    required: !attachment || waitsFor(url),
    mediaType: null,
    state: "failed",
    body: null,
    reason,
  });
  // No later try makes a file smaller, so nothing waits for one that is over the limit.
  const tooLarge = (resource: PolicyOriginalInput["resources"][number]) =>
    Object.assign(resource, { state: "blocked_capacity", reason: "原件容量超限", required: !resource.attachment });
  let hostRests = false;
  const fetch = async (url: string, attachment: boolean) => {
    const resource = missing(url, attachment, NOT_FETCHED);
    try {
      const response = await get(url, {
        maxBytes: profile.maxBytes,
        maxRedirects: 0,
        timeoutMs: 20_000,
        sourceResource: { documentType: input.identity.documentType, attachment },
      });
      if (response.url !== url || response.status !== 200 || !response.body.length) resource.reason = "原件为空、地址跳转或 HTTP 状态异常";
      else if (response.body.byteLength > profile.maxBytes) tooLarge(resource);
      else {
        // A file that arrives after its wait has ended belongs to the document like any other.
        const mediaType = response.headers.get("content-type");
        Object.assign(resource, { body: Uint8Array.from(response.body), mediaType, state: "acquired", reason: null, required: true });
      }
    } catch (error) {
      // Waiting for the host's turn: the job resumes with what it has read.
      if (error instanceof CrawlDeferred && (!attachment || error.reason === "host_pacing")) throw error;
      // The host is failing and now cooling down. The resumed job would ask for this same file again, without end, so
      // the rest is left for the next recheck (as in attachment-recheck.ts).
      if (error instanceof CrawlDeferred) hostRests = true;
      if (error instanceof CrawlBlocked) resource.reason = error.code;
      if (error instanceof Error && /^Response too large|^crawl_response_too_large$/.test(error.message)) tooLarge(resource);
    }
    resources.push(resource);
    return resource;
  };
  const { officialUrl } = input.identity,
    target = new URL(officialUrl);
  if (target.protocol !== "https:" || target.username || target.password) throw new Error("Policy original requires an uncredentialed HTTPS URL");
  const denied = await permitted(officialUrl, false);
  if (denied) throw new Error(`Policy acquisition permission denied: ${denied}`);
  const original = await fetch(officialUrl, false);
  let catalogueClosed = false;
  if (original.body && /html|xml/i.test(original.mediaType ?? "")) {
    let files = { annexes: [] as string[], pictures: [] as string[], closed: false };
    try {
      files = pageFiles({ ...original, body: original.body, sha256: null }, profile);
      if (!linksItsReferences(decodeOriginal(original.body, original.mediaType), original.mediaType, profile)) files.closed = false;
    } catch {
      // The reading says what is wrong with the page; without one there is no list of its files either.
      files.closed = false;
    }
    const wanted = [...files.annexes, ...files.pictures],
      taken = wanted.slice(0, profile.maxResources - 1);
    let left = wanted.length - taken.length;
    for (const url of taken)
      if (await permitted(url, true)) left++;
      else if (hostRests || unanswered.has(url)) resources.push(missing(url, true, unanswered.get(url) ?? NOT_FETCHED));
      else await fetch(url, true);
    catalogueClosed = !!profile.attachmentSelector && files.closed && !left;
  }
  // A direct PDF may embed attachments; their catalogue is not established by merely downloading the PDF.
  return recordPolicyOriginal({ ...input, catalogueClosed, resources }, runtime);
}
