// The news lists' addresses (TASK-0906, TASK-1043): the same list with other conditions, and the same conditions in
// another reading of the news. Chinese site paths; a link puts them in the page's language.
import type { NewsScope } from "../shell/nav.ts";

/** Same page with some query parameters changed (paging state dropped). */
export function hrefWith(base: string, params: URLSearchParams, patch: Record<string, string | null>) {
  const sp = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") sp.delete(k);
    else sp.set(k, v);
  }
  sp.delete("page");
  sp.delete("cursor");
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

/** Conditions only 全部动态 has. */
const ALL_ONLY = { source: null, mineral: null, on: null, from: null, to: null, selected: null } as const;
/**
 * Another reading of the news under the conditions of this one, as far as it has them: the picks know no source,
 * commodity or date, the ranking none at all, and a search stays where it was made.
 */
export function scopePath(target: NewsScope, params: URLSearchParams): string {
  if (target === "/hot") return target;
  return hrefWith(target, params, { q: null, tab: null, search: null, ...(target === "/" ? ALL_ONLY : {}) });
}

/** What narrows a list, by the names its address uses; what “清除筛选” drops. */
export const FILTER_KEYS = ["category", "channel", "jurisdiction", "tag", "source", "mineral", "on", "from", "to"] as const;
export const withoutFilters = (base: string, params: URLSearchParams): string =>
  hrefWith(base, params, Object.fromEntries(FILTER_KEYS.map((key) => [key, null])));
