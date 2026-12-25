// The news lists' addresses (TASK-0906, TASK-1043): the same list with other conditions, and the same conditions in
// another reading of the news. Chinese site paths; a link puts them in the page's language.
import type { NewsScope } from "../shell/nav.ts";

/** Same page with some query parameters changed, from its first page on unless another is named. */
export function hrefWith(base: string, params: URLSearchParams, patch: Record<string, string | null>, page = 1) {
  const sp = new URLSearchParams(params);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") sp.delete(k);
    else sp.set(k, v);
  }
  sp.delete("page");
  sp.delete("cursor");
  if (page > 1) sp.set("page", String(page));
  const s = sp.toString();
  return s ? `${base}?${s}` : base;
}

/** Conditions only 全部动态 has. */
export const MORE_KEYS: readonly string[] = ["source", "mineral", "on", "from", "to"];
const none = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, null]));
/**
 * Another reading of the news under the conditions of this one, as far as it has them: the picks know no source,
 * commodity or date, the ranking none at all, and a search stays where it was made.
 */
export function scopePath(target: NewsScope, params: URLSearchParams): string {
  if (target === "/hot") return target;
  return hrefWith(target, params, { q: null, tab: null, search: null, ...(target === "/" ? none([...MORE_KEYS, "selected"]) : {}) });
}

/** What other words for a search leave as it is, where the list is the one being searched. */
export const keptBySearch = (params: URLSearchParams): Array<[string, string]> =>
  [...params].filter(([key, value]) => value && !["q", "page", "cursor", "search"].includes(key));

/** What narrows a list, by the names its address uses; what “清除筛选” drops. */
const FILTER_KEYS = ["category", "channel", "jurisdiction", "tag", ...MORE_KEYS];
export const withoutFilters = (base: string, params: URLSearchParams): string => hrefWith(base, params, none(FILTER_KEYS));

/** Another page of the same list. Links kept from before may name a place in it in ways it no longer has. */
export function pagePath(base: string, params: URLSearchParams, page: number): string {
  return hrefWith(base, params, { deep: null, anchorAt: null, search: null }, page);
}
