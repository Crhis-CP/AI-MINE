import type { RuntimeControlSnapshot } from "../operations/lane-controls.ts";
import type { MaterialInput } from "../content/materials.ts";

export interface SourceRow {
  collectionControl?: RuntimeControlSnapshot;
  collectionSignal?: AbortSignal;
  collectionReadKey?: string;
  id: string;
  name: string;
  kind: "rss" | "web_list" | "json_list" | "mp_account" | "external";
  config: Record<string, any>;
  tier: string;
  participation_mode: "editorial" | "hot_signal" | "isolated";
  /** Business line (ADR-0016): policy material is stored but never enters the news stages. */
  lane: "news" | "policy";
  first_party: boolean;
  interval_minutes: number;
  enabled: boolean;
  archived_at?: Date | null;
  cursor: Record<string, any> | null;
  fail_count: number;
}

/**
 * What a fetcher found on a listing, before identity and timeline rules are applied. Whether the
 * article page is then fetched for a body is decided per source (jobs/content.ts route).
 */
export type Candidate = Omit<MaterialInput, "sourceId" | "via"> & {
  categories?: string[];
};

/**
 * Conditional-request validators of one listing response. Saved in the source cursor only after a stored run, so a
 * 304 never hides a list that was not yet stored; a config change or a redirect to another address starts plain.
 */
export interface ListingValidator {
  configHash: string;
  responseUrl: string;
  etag: string | null;
  lastModified: string | null;
}
export type ConditionalListing = { candidates: Candidate[]; validator: ListingValidator; notModified: boolean };

/**
 * One reading of a listing: asks with the previous response's validators when the configuration is the same, and says
 * whether nothing changed. `read` makes the request with the given extra headers.
 */
export async function conditionalRead<R extends { status: number; url: string; headers: Headers }>(
  previous: ListingValidator | null,
  configHash: string,
  read: (validators: Record<string, string>) => Promise<R>,
): Promise<{ res: R; validator: ListingValidator; notModified: boolean }> {
  const usable = previous?.configHash === configHash ? previous : null;
  let res = await read({
    ...(usable?.etag ? { "if-none-match": usable.etag } : {}),
    ...(usable?.lastModified ? { "if-modified-since": usable.lastModified } : {}),
  });
  // A redirect may have changed destinations, whose validators are unrelated to the old ones.
  if (res.status === 304 && usable && res.url !== usable.responseUrl) res = await read({});
  const notModified = res.status === 304 && !!usable && !!(usable.etag || usable.lastModified) && res.url === usable.responseUrl;
  if (!notModified && res.status !== 200) throw new FetchError(`HTTP ${res.status}`, res.status);
  const kept = notModified ? usable : null;
  const etag = res.headers.get("etag") ?? kept?.etag ?? null,
    lastModified = res.headers.get("last-modified") ?? kept?.lastModified ?? null;
  return { res, validator: { configHash, responseUrl: res.url, etag, lastModified }, notModified };
}

export class FetchError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}
