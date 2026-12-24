// The addresses of the laws' three lists (TASK-1071), what each can be narrowed to, and where the old list's addresses
// lead now. Chinese site paths; a link puts them in the page's language.
import type { LawDay, LawListed, LawStatus } from "@amp/contracts/http/laws";
import { isoWeekRange } from "@amp/contracts/time";
import { hrefWith } from "../feed/address.ts";

/** A document's own page, and a set of rules'. */
export const lawPath = (id: string): string => `/policies/${encodeURIComponent(id)}`;
export const ruleSetPath = (id: string): string => `/policies/rules/${encodeURIComponent(id)}`;

/** Where a rule stands on its set's page; a link to it opens it. */
export const ruleAnchor = (id: string): string => `rule-${id}`;
export const rulePath = (set: string, rule: string): string => `${ruleSetPath(set)}#${ruleAnchor(rule)}`;
/** Where a document's page says how to comment on it. */
export const COMMENT_SECTION = "law-comment";
/** What a day ahead is about: the rule that sets it, how to comment, or else the document. */
export const dayPath = ({ rule, kind, document }: Pick<LawDay, "rule" | "kind" | "document">): string =>
  rule ? rulePath(rule.set, rule.id) : `${lawPath(document.id)}${kind === "comment" ? `#${COMMENT_SECTION}` : ""}`;

export const LAW_LISTS = { changes: "/policies", rules: "/policies/rules", documents: "/policies/all" } as const;
export type LawList = keyof typeof LAW_LISTS;
export type LawTheme = LawListed["themes"][number];
/** Every topic and every state, for telling a word of theirs from any other; the schemas stay out of the browser. */
const THEMES: Record<LawTheme, true> = {
  investment_company: true,
  mineral_rights: true,
  land_construction: true,
  safety_environment: true,
  labour_community: true,
  tax_finance: true,
  trade_transport: true,
};
const STATUSES: Record<LawStatus, true> = {
  consultation: true,
  consultation_closed: true,
  draft: true,
  final_published: true,
  not_in_force: true,
  in_force: true,
  one_project: true,
  expired: true,
  repealed: true,
  unknown: true,
};

export interface LawFilters {
  jurisdiction?: string;
  theme?: LawTheme;
  status?: LawStatus;
  q?: string;
  /** Published in this month, or before it. */
  month?: string;
  before?: string;
}
/** What each list can be narrowed to; a condition it does not know is left out when the reader turns to it. */
const KNOWN: Record<LawList, ReadonlyArray<keyof LawFilters>> = {
  changes: ["jurisdiction", "theme"],
  rules: ["jurisdiction", "q"],
  documents: ["jurisdiction", "theme", "status", "q", "month", "before"],
};

const PLACE = /^[A-Z]{2,3}(?:-[A-Z0-9]{1,3})?$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const oneOf = <T extends string>(known: Record<T, true>, value: string | null): T | undefined =>
  value !== null && Object.hasOwn(known, value) ? (value as T) : undefined;

/** The conditions of an address, as far as the list knows them; one that says nothing it can read is no condition. */
export function filtersOf(list: LawList, params: URLSearchParams): LawFilters {
  const text = params
      .get("q")
      ?.trim()
      .slice(0, list === "rules" ? 60 : 120),
    place = params.get("jurisdiction") ?? "",
    month = params.get("month") ?? "",
    before = params.get("before") ?? "";
  const read: LawFilters = {
    jurisdiction: PLACE.test(place) ? place : undefined,
    theme: oneOf(THEMES, params.get("theme")),
    status: oneOf(STATUSES, params.get("status")),
    q: text || undefined,
    month: MONTH.test(month) ? month : undefined,
    before: MONTH.test(before) && !MONTH.test(month) ? before : undefined,
  };
  return Object.fromEntries(KNOWN[list].flatMap((key) => (read[key] ? [[key, read[key]]] : [])));
}

/** The same list with some conditions changed, or another list under those of this one that it knows. */
export function lawsPath(list: LawList, filters: LawFilters, patch: { [K in keyof LawFilters]?: LawFilters[K] | null } = {}): string {
  const all = { ...filters, ...patch };
  return hrefWith(LAW_LISTS[list], new URLSearchParams(), Object.fromEntries(KNOWN[list].map((key) => [key, all[key] ?? null])));
}

const OLD_LIST = ["q", "nature", "stage", "from", "to", "week", "order", "page"] as const;
/**
 * The old page was a list as soon as it was narrowed by anything but a country or a topic, and `theme=all` was its whole
 * list: those addresses lead to the list of all documents, with the conditions that it still has.
 */
export function oldListPath(params: URLSearchParams): string | null {
  const theme = params.get("theme");
  if (theme !== "all" && theme !== "none" && !OLD_LIST.some((key) => params.has(key))) return null;
  const from = params.get("from")?.slice(0, 7),
    week = isoWeekRange(params.get("week") ?? "");
  const month = week ? week.end.slice(0, 7) : from === params.get("to")?.slice(0, 7) ? from : undefined;
  const next = new URLSearchParams(params);
  if (month) next.set("month", month);
  if (params.get("stage") === "consultation") next.set("status", "consultation");
  return lawsPath("documents", filtersOf("documents", next));
}
