/**
 * 附件单独核对 (TASK-1047): an unchanged page says nothing about the files behind its links, since an office can replace
 * a file and keep its address. A recheck therefore reads every archived attachment again and compares its bytes with the
 * archived copy. Pure apart from the injected transport: no SQL, no model.
 */
import { createHash } from "node:crypto";
import { CrawlDeferred, CrawlObsolete } from "@amp/backend/acquisition/crawl";
import type { GuardedFetchOptions, GuardedResponse } from "@amp/backend/lib/http-fetch";

export type AttachmentCheck = {
  /** changed: at least one file differs. incomplete: none is known to differ, but some could not be read this time. */
  status: "unchanged" | "changed" | "incomplete";
  /** Addresses that could not be read this time; the archived copy stays, unconfirmed, and the next recheck asks again. */
  failed: string[];
};
type Archived = { url: string; attachment: boolean; sha256: string | null };

export async function recheckAttachments(
  resources: readonly Archived[],
  options: {
    maxBytes: number;
    documentType: string | null;
    get: (url: string, options: GuardedFetchOptions) => Promise<GuardedResponse>;
    allowed: (url: string) => Promise<boolean>;
  },
): Promise<AttachmentCheck | null> {
  const attachments = resources.filter((resource) => resource.attachment);
  if (!attachments.length) return null;
  const failed: string[] = [];
  let changed = false;
  for (const { url, sha256 } of attachments) {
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
      if (response.url !== url || response.status !== 200 || !response.body.length) failed.push(url);
      else if (createHash("sha256").update(response.body).digest("hex") !== sha256) changed = true;
    } catch (error) {
      // Waiting for the host's turn: the job resumes with what it has read. Any other wait would hold back the whole
      // document for one broken file, so it counts as unread this time.
      if (error instanceof CrawlObsolete || (error instanceof CrawlDeferred && error.reason === "host_pacing")) throw error;
      // The archived copy was within the limit, so a file over it is another file; acquisition records it as such.
      // (The second form is the same answer, remembered by a resumed crawl session.)
      if (error instanceof Error && /^Response too large|^crawl_response_too_large$/.test(error.message)) changed = true;
      else failed.push(url);
    }
  }
  return { status: changed ? "changed" : failed.length ? "incomplete" : "unchanged", failed };
}
