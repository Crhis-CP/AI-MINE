import { decodePolicyOriginal } from "./encoding.ts";
import type { SourceAnnotation } from "./annotations.ts";

export interface ExtractionProfile {
  bodySelector: string | null;
  /** Parts inside the body that are not the document: links to related news, a share bar. */
  omitSelector?: string;
  attachmentSelector: string | null;
  /** Where a page does not link its attachments but has a script fetch them: the attribute with the call, a pattern for its parts, the address they make ($1 $2). */
  attachmentLink?: { attribute: string; pattern: string; url: string };
  /** Attachments and pictures are fetched only for a text in which this is found: a national gazette has annexes to acts about anything. */
  filesOnlyIf?: string;
  /** A reviewed source-specific expression whose first group names a referenced attachment. */
  attachmentReferencePattern?: string;
  maxBytes: number;
  maxResources: number;
  maxPages: number;
  maxTextBytes: number;
}
export type OriginalNode = {
  id: string;
  ordinal: number;
  text: string;
  html?: string;
  page?: number;
  /** Where a run of a PDF stood; only in readings stored before TASK-1062, whose nodes are runs and not paragraphs. */
  transform?: number[];
  selector?: string;
  annotations?: SourceAnnotation[];
  /** Read from a picture of the text, not from the text itself. */
  recognised?: true;
  /** Its numbers on which the two readings of the picture do not agree: no date, amount or other number may rest on them. */
  unsure?: string[];
  /** Its sentences that the two readings have in other words, and both of which stand here: nothing may rest on either. */
  disputed?: string[];
};
export type ResourceExtraction = {
  url: string;
  sha256: string | null;
  /** `left_out`: an attachment that is not read and will not be; the document goes on without it and says so. */
  state: "extracted" | "incomplete" | "blocked_capacity" | "left_out";
  nodes: OriginalNode[];
  /** What keeps the whole document from being read on. */
  gaps: string[];
  /** The words the document's page links it by. */
  title?: string;
  /** What of it was not read and will not be, as a reader is told. */
  unread?: string[];
  /** That its words were recognised from pictures, as a reader is told. */
  caution?: string;
  /** Nothing of it is used before it has been recognised (pipeline/reading/recognition.ts). */
  waits?: true;
  /** An attachment in which the rules of the document stand (pipeline/reading/annexed-rules.ts). */
  decisive?: true;
};
export type PolicyExtraction = {
  revisionId: string;
  state: Exclude<ResourceExtraction["state"], "left_out">;
  /** What keeps the document from being interpreted although each file was dealt with: its rules stand in one that was not read. */
  gaps: string[];
  resources: ResourceExtraction[];
  /** Annexes and pictures the document has but the archive does not, as a reader is told. */
  unread?: string[];
};
/** A policy has room for five gaps, and one is left for what the document itself leaves open. */
const NOTICES = 4;
/** What a reader is told about the reading itself: first everything that was not read, then what a machine read from pictures. */
export function readingNotices(extraction: PolicyExtraction): string[] {
  const { resources, unread = [] } = extraction;
  const lines = [...unread, ...resources.flatMap((resource) => resource.unread ?? []), ...resources.flatMap((resource) => resource.caution ?? [])];
  if (lines.length <= NOTICES) return lines;
  return [...lines.slice(0, NOTICES - 1), `另有 ${lines.length - NOTICES + 1} 处没有读或由机器识别，请以官方原文为准。`];
}
/** What the list of attachments takes from the reading: the words each file is linked by, and those in which the rules of the document stand. */
export type ReadAttachments = { titles: ReadonlyMap<string, string>; decisive: ReadonlySet<string> };
export const readAttachments = (resources: PolicyExtraction["resources"]): ReadAttachments => ({
  titles: new Map(resources.flatMap(({ url, title }) => (title ? [[url, title] as const] : []))),
  decisive: new Set(resources.flatMap(({ url, decisive }) => (decisive ? [url] : []))),
});
/** The name a file goes by when nothing links it by words. */
export function fileName(url: string): string {
  const name = new URL(url).pathname.split("/").at(-1) || "附件";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}
export function validateProfile(profile: ExtractionProfile) {
  for (const key of ["maxBytes", "maxResources", "maxPages", "maxTextBytes"] as const)
    if (!Number.isSafeInteger(profile[key]) || profile[key] <= 0) throw new Error(`Invalid policy extraction ${key}`);
  if (profile.attachmentLink && !profile.attachmentSelector) throw new Error("An attachment address needs the attachments it is for");
  for (const pattern of [profile.attachmentLink?.pattern, profile.filesOnlyIf]) if (pattern) new RegExp(pattern, "u");
  if (profile.attachmentReferencePattern) {
    if (!profile.bodySelector || !profile.attachmentSelector || profile.attachmentReferencePattern.length > 300)
      throw new Error("Attachment reference checks require bounded declared body and catalogue selectors");
    new RegExp(profile.attachmentReferencePattern, "giu");
  }
}
export function decodeOriginal(bytes: Uint8Array, mediaType: string | null) {
  return decodePolicyOriginal(bytes, mediaType).text;
}
