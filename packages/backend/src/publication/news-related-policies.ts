import { canonicalLink, explicitLinks, looseUrlKeys } from "./news-link-index.ts";
import { readPublicNewsLinks } from "./items.ts";
import { policyPublicRecordsByOriginalUrl } from "./policies.ts";
import { RELATED_SHOWN } from "./news-policy-links.ts";

/** Explicit source links only; common countries, entities or words never establish a relationship. */
export async function relatedPoliciesForNews(articleId: string) {
  const row = await readPublicNewsLinks(articleId);
  if (!row) return [];
  const cited = new Set(row.urls ?? (row.body_html ? explicitLinks(row.body_html) : []));
  if (!cited.size) return [];
  // Only the documents whose official URL is cited are read, then compared exactly as before.
  return (await policyPublicRecordsByOriginalUrl([...cited].flatMap(looseUrlKeys)))
    .filter((p) => cited.has(canonicalLink(p.card.original_url)))
    .slice(0, RELATED_SHOWN)
    .map((p) => ({ id: p.card.id, title: p.card.title, jurisdiction: p.card.jurisdictions[0]?.label ?? null, documentNumber: p.card.instrument_number }));
}
