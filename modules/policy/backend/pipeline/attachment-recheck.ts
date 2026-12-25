/**
 * 附件单独核对 (TASK-1047): an unchanged page says nothing about the files behind its links, since an office can replace
 * a file and keep its address. A recheck therefore reads every archived attachment again and compares it with the
 * archived copy. Pure apart from the injected transport: no SQL, no model.
 */
import { createHash } from "node:crypto";
import { CrawlDeferred, CrawlObsolete } from "@amp/backend/acquisition/pacing";
import type { GuardedFetchOptions, GuardedResponse } from "@amp/backend/lib/http-fetch";
import { decodeOriginal } from "../core/extraction-parse.ts";
import { loadPolicyDocument } from "../core/identity-fields.ts";

export type AttachmentCheck = {
  /** changed: at least one file differs. incomplete: none is known to differ, but some could not be read this time. */
  status: "unchanged" | "changed" | "incomplete";
  /**
   * Addresses not confirmed this time; their archived copies stay and the next recheck asks again, in this order after
   * the others. The one that stopped the pass comes last, so a file that never answers cannot keep the rest unread.
   */
  failed: string[];
};
type Archived = { url: string; attachment: boolean; mediaType: string | null; sha256: string | null; body: Uint8Array | null };

const hash = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");
const isHtml = (mediaType: string | null) => /html/i.test(mediaType ?? "");

/**
 * What of a file counts as its content: a page's text and links, as for the main page (identity-fields.ts); a PDF
 * without the creation stamps and identifiers a server writes anew when it generates the file on request; else the bytes.
 */
function content(body: Uint8Array, mediaType: string | null): string {
  if (/html|xml/i.test(mediaType ?? "")) {
    const $ = loadPolicyDocument(decodeOriginal(body, mediaType), mediaType);
    $("script, style, noscript").remove();
    const links = $("a[href], [src]")
      .toArray()
      .map((node) => $(node).attr("href") ?? $(node).attr("src"));
    return JSON.stringify([$.root().text().replace(/\s+/gu, " ").trim(), links]);
  }
  const bytes = Buffer.from(body);
  if (bytes.subarray(0, 1024).includes("%PDF-"))
    return hash(
      Buffer.from(
        bytes
          .toString("latin1")
          .replace(/\/(?:CreationDate|ModDate)\s*\([^)]*\)/g, "")
          .replace(/\/ID\s*\[[^\]]*\]/g, "")
          .replace(/<((?:xmp|xap):(?:CreateDate|ModifyDate|MetadataDate)|(?:xmpMM|xapMM):(?:DocumentID|InstanceID))>[^<]*<\/\1>/g, ""),
        "latin1",
      ),
    );
  return hash(body);
}
function sameFile(archived: Archived, body: Uint8Array, mediaType: string | null) {
  if (hash(body) === archived.sha256) return true;
  if (!archived.body) return false;
  try {
    return content(archived.body, archived.mediaType) === content(body, mediaType);
  } catch {
    return false;
  }
}

export async function recheckAttachments(
  resources: readonly Archived[],
  options: {
    maxBytes: number;
    documentType: string | null;
    /** The last check's `failed`: read after the others, in its order. */
    last?: readonly string[];
    get: (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;
    allowed: (url: string) => Promise<boolean>;
  },
): Promise<AttachmentCheck | null> {
  const last = options.last ?? [],
    attachments = resources.filter((resource) => resource.attachment).sort((a, b) => last.indexOf(a.url) - last.indexOf(b.url));
  if (!attachments.length) return null;
  const failed: string[] = [];
  let changed = false;
  for (const [index, archived] of attachments.entries()) {
    const { url } = archived;
    if (!(await options.allowed(url))) {
      failed.push(url);
      continue;
    }
    try {
      const response = await options.get(url, {
        maxBytes: options.maxBytes,
        maxRedirects: 0,
        timeoutMs: 20_000,
        sourceResource: { documentType: options.documentType, attachment: true },
      });
      const mediaType = response.headers.get("content-type");
      if (response.url !== url || response.status !== 200 || !response.body.length) failed.push(url);
      // A web page where a file was: a maintenance or error notice sent as 200, not a new edition of the file.
      else if (archived.body && isHtml(mediaType) && !isHtml(archived.mediaType)) failed.push(url);
      else if (!sameFile(archived, response.body, mediaType)) changed = true;
    } catch (error) {
      // Waiting for the host's turn: the job resumes with what it has read.
      if (error instanceof CrawlObsolete || (error instanceof CrawlDeferred && error.reason === "host_pacing")) throw error;
      if (error instanceof CrawlDeferred) {
        // The host is failing and now cooling down. Going on would wait for it, and the resumed job would ask for this
        // same file again, without end: leave the rest for the next recheck.
        failed.push(...attachments.slice(index + 1).map((resource) => resource.url), url);
        break;
      }
      // The archived copy was within the limit, so a file over it is another file; acquisition records it as such.
      // (The second form is the same answer, remembered by a resumed crawl session.)
      if (error instanceof Error && /^Response too large|^crawl_response_too_large$/.test(error.message)) changed = true;
      else failed.push(url);
    }
  }
  return { status: changed ? "changed" : failed.length ? "incomplete" : "unchanged", failed };
}
