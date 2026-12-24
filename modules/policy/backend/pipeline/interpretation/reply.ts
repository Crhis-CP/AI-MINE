/**
 * What the interpreter and the verifier answer, taken as they come (TASK-1064). Pure. A reply is only refused as a whole
 * when nothing can be read from it, and then asked for once more; one item in the wrong shape spoils that item alone.
 */
import type { PolicyImpact, PolicyRule } from "@amp/contracts/http/public";
import type { z } from "zod";
import type { Cited } from "./source.ts";

/** A reply nobody can use: cut off, no JSON, or without any of what was asked for. */
export class UnusableReply extends Error {}

export type Theme = z.infer<typeof PolicyImpact>["theme"];
export type Modality = NonNullable<z.infer<typeof PolicyImpact>["modality"]>;
export type Change = z.infer<typeof PolicyRule>["change"];
export const THEMES: readonly Theme[] = [
  "investment_company",
  "mineral_rights",
  "land_construction",
  "safety_environment",
  "labour_community",
  "tax_finance",
  "trade_transport",
];
const MODALITIES: readonly Modality[] = ["must", "may", "must_not", "exempt"],
  CHANGES: readonly Change[] = ["new", "changed", "removed", "restated"],
  DATES = ["apply_until", "comply_until", "file_until", "other"] as const,
  RELATIONS = ["updates", "corrects", "repeals", "implements", "related"] as const,
  RELEVANCE = ["relevant", "excluded", "uncertain"] as const;
export type DateKind = (typeof DATES)[number];
export type Relation = (typeof RELATIONS)[number];

export type SaidRule = {
  item: string | null;
  change: Change;
  now: string | null;
  before: string | null;
  applies_to: string | null;
  target: { citation: string; clause: string | null } | null;
  quotes: Cited[];
  before_quotes: Cited[];
};
export type SaidDuty = {
  theme: Theme | null;
  who: string | null;
  modality: Modality | null;
  action: string | null;
  when: string | null;
  otherwise: string | null;
  condition: string | null;
  exceptions: string | null;
  quotes: Cited[];
};
export type SaidDate = { kind: DateKind; date: string | null; what: string | null; who: string | null; condition: string | null; quotes: Cited[] };
export type SaidPoint = { text: string | null; quotes: Cited[] };
export type SaidRelation = { relation: Relation; citation: string | null; title_zh: string | null; clause: string | null; quotes: Cited[] };
export type SaidProject = {
  name: string | null;
  company: string | null;
  minerals: string[];
  investment: string | null;
  invest_by: string | null;
  quotes: Cited[];
};
/** One call's answer, every field there and nothing undefined, so that it is stored and compared as it is. */
export type Reply = {
  relevance: (typeof RELEVANCE)[number];
  title_zh: string | null;
  project: SaidProject | null;
  dates: SaidDate[];
  rules: SaidRule[];
  duties: SaidDuty[];
  points: SaidPoint[];
  relations: SaidRelation[];
  open: SaidPoint[];
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => (value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === null || value === undefined || value === "" ? [] : [value]);
/** Words of a reply on one line; what only says that there is nothing is nothing. */
function said(value: unknown): string | null {
  const text = (typeof value === "string" ? value : typeof value === "number" ? String(value) : "").replace(/\s+/gu, " ").trim();
  if (text === "" || !text.isWellFormed() || /[\0\uFFFD]/u.test(text)) return null;
  return /^(?:无|没有|暂无|不适用|未提及|(?:原文)?(?:未|没有?)(?:写明|说明|规定|提及)|null|none|n\/a|[-—])[。.]?$/iu.test(text) ? null : text;
}
const one = <T extends string>(value: unknown, allowed: readonly T[]) => allowed.find((name) => name === value) ?? null;
const cited = (value: unknown): Cited[] =>
  list(value).flatMap((quote) => {
    const words = said(typeof quote === "string" ? quote : fields(quote).quote);
    return words ? [{ part: said(fields(quote).part), quote: words }] : [];
  });

/** Reads an interpret reply. Items beyond what a page could ever hold are left out from the end. */
export function readReply(value: unknown): Reply {
  const reply = fields(value);
  const rows = (name: string) => list(reply[name]).slice(0, 60).map(fields);
  const told = ["dates", "rules", "duties", "points", "relations", "open"];
  if (!one(reply.relevance, RELEVANCE) && !told.some((name) => Array.isArray(reply[name]))) throw new UnusableReply("回复里没有要的字段");
  const project = fields(reply.project);
  return {
    relevance: one(reply.relevance, RELEVANCE) ?? "uncertain",
    title_zh: said(reply.title_zh),
    project: said(project.name)
      ? {
          name: said(project.name),
          company: said(project.company),
          minerals: list(project.minerals).flatMap((mineral) => said(mineral) ?? []),
          investment: said(project.investment),
          invest_by: said(project.invest_by),
          quotes: cited(project.quotes),
        }
      : null,
    dates: rows("dates").map((row) => ({
      kind: one(row.kind, DATES) ?? "other",
      date: said(row.date),
      what: said(row.what),
      who: said(row.who),
      condition: said(row.condition),
      quotes: cited(row.quotes),
    })),
    rules: rows("rules").map((row) => {
      const citation = said(fields(row.target).citation);
      return {
        item: said(row.item),
        change: one(row.change, CHANGES) ?? "new",
        now: said(row.now),
        before: said(row.before),
        applies_to: said(row.applies_to),
        target: citation ? { citation, clause: said(fields(row.target).clause) } : null,
        quotes: cited(row.quotes),
        before_quotes: cited(row.before_quotes),
      };
    }),
    duties: rows("duties").map((row) => ({
      theme: one(row.theme, THEMES),
      who: said(row.who),
      modality: one(row.modality, MODALITIES),
      action: said(row.action),
      when: said(row.when),
      otherwise: said(row.otherwise),
      condition: said(row.condition),
      exceptions: said(row.exceptions),
      quotes: cited(row.quotes),
    })),
    points: rows("points").map((row) => ({ text: said(row.text), quotes: cited(row.quotes) })),
    relations: rows("relations").map((row) => ({
      relation: one(row.relation, RELATIONS) ?? "related",
      citation: said(row.citation),
      title_zh: said(row.title_zh),
      clause: said(row.clause),
      quotes: cited(row.quotes),
    })),
    open: rows("open").map((row) => ({ text: said(row.text), quotes: cited(row.quotes) })),
  };
}

/** What the headline is made of, and which facts weigh most. */
export type HeadlineReply = { headline_zh: string | null; summary_zh: string | null; first: string[] };
export function readHeadline(value: unknown): HeadlineReply {
  const reply = fields(value);
  const [headline_zh, summary_zh] = [said(reply.headline_zh), said(reply.summary_zh)];
  if (!headline_zh && !summary_zh) throw new UnusableReply("回复里没有标题和概要");
  return { headline_zh, summary_zh, first: list(reply.first).flatMap((id) => said(id) ?? []) };
}

const VERDICTS = ["supports", "limits", "contradicts", "not_found"] as const;
export type Verdict = { id: string; verdict: (typeof VERDICTS)[number]; text_says: string | null };
/** One judgment for each statement asked about; the first counts, and what was not asked is nobody's. */
export function readVerdicts(value: unknown, asked: readonly string[]): Verdict[] {
  const rows = list(fields(value).checks).map(fields);
  const verdicts = asked.flatMap((id) => {
    const row = rows.find((candidate) => said(candidate.id) === id),
      verdict = one(row?.verdict, VERDICTS);
    return verdict ? [{ id, verdict, text_says: said(row!.text_says) }] : [];
  });
  if (!verdicts.length) throw new UnusableReply("回复里没有核对结果");
  return verdicts;
}
