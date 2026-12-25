// The address and identity a listed article is stored under, from what its listing says and its source's settings.
import { identityKeyForUrl } from "../lib/url.ts";
import type { Candidate, SourceRow } from "./types.ts";

/**
 * A source whose articles differ only by a parameter that looks like tracking (?source=, ?from=) names it in
 * `identityQueryParams`; its candidates then carry an identity that keeps it, so they are not stored as one article.
 * Without the setting nothing changes: existing identities, and so existing articles, stay as they are.
 */
export function identityWithParams(c: Candidate, source: Pick<SourceRow, "config">): Candidate {
  const keep = source.config.identityQueryParams;
  if (!Array.isArray(keep) || !keep.length) return c;
  const keepFragment = source.config.preserveUrlFragment === true;
  // An identity the adapter took from the address (RSS with preserveUrlFragment) is rebuilt with the parameters kept;
  // one of its own (a post or record ID) stays.
  if (c.identityKey && c.identityKey !== identityKeyForUrl(c.url, { keepFragment })) return c;
  const identityKey = identityKeyForUrl(c.url, { keepParams: keep.map(String), keepFragment });
  return identityKey ? { ...c, identityKey } : c;
}

function rewriteUrl(c: Candidate, source: SourceRow): Candidate {
  const rw = source.config.itemUrlPrefixRewrite;
  if (rw?.from && rw?.to && c.url.startsWith(rw.from)) {
    const url = rw.to + c.url.slice(rw.from.length);
    return {
      ...c,
      url,
      ...(c.sourceDateObservation
        ? { sourceDateObservation: { ...c.sourceDateObservation, url, locator: `${c.sourceDateObservation.locator}; original link:${c.url}` } }
        : {}),
    };
  }
  return c;
}

/**
 * The parameters to keep are applied to the address the source published, before any prefix rewrite: an adapter that
 * keyed the item by that address (RSS with preserveUrlFragment) is recognised against it, as identityWithParams needs.
 */
export function addressedCandidate(c: Candidate, source: SourceRow): Candidate {
  return rewriteUrl(identityWithParams(c, source), source);
}
