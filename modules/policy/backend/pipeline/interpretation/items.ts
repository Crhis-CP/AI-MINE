/**
 * What an interpretation tells, one statement at a time (TASK-1064). Pure. Every item stands by itself, with the words
 * of the original it rests on, so that one that turns out wrong is taken out and the rest stays.
 */
import type { Change, DateKind, Modality, Relation, Theme } from "./reply.ts";
import { type Span, wordsOf } from "./source.ts";

export type Evidence = { id: string; part_id: string; quote: string; place: string | null };
export type RuleItem = {
  kind: "rule";
  item: string;
  change: Change;
  now: string | null;
  before: string | null;
  before_evidence_ids: string[];
  applies_to: string | null;
  target: { citation: string; clause: string | null } | null;
};
export type DutyItem = {
  kind: "duty";
  theme: Theme | null;
  who: string;
  modality: Modality | null;
  action: string;
  when: string | null;
  otherwise: string | null;
  condition: string | null;
  exceptions: string | null;
};
export type DateItem = { kind: "date"; what_kind: DateKind; date: string; what: string; who: string | null; condition: string | null };
export type RelationItem = { kind: "relation"; relation: Relation; citation: string; title_zh: string | null; clause: string | null };
/** `invest_by`: the day (YYYY-MM-DD) by which the least investment must be made. */
export type ProjectItem = { kind: "project"; name: string; company: string | null; minerals: string[]; investment: string | null; invest_by: string | null };
/** `open`: something the document itself leaves to be settled. */
export type TextItem = { kind: "title" | "point" | "open"; text: string };
export type Told = RuleItem | DutyItem | DateItem | RelationItem | ProjectItem | TextItem;
/** `says` is the statement as readers will see it: what the verifier is asked about, and the headline is made of. */
export type Item = Told & { id: string; says: string; evidence_ids: string[] };

export type Interpretation = {
  relevance: "relevant" | "excluded" | "uncertain";
  headline_zh: string | null;
  summary_zh: string | null;
  /** The weightiest first. */
  items: Item[];
  evidence: Evidence[];
  /** Provisions no usable reply came for, by their places. */
  unread: string[];
  /** Statements that did not stand up to the original. */
  refused: number;
};

/** Everything an item rests on. */
export const evidenceOf = (item: Item): string[] => (item.kind === "rule" ? [...item.evidence_ids, ...item.before_evidence_ids] : item.evidence_ids);
/** Only the evidence that something still rests on. */
export const cited = (items: readonly Item[], evidence: readonly Evidence[]): Evidence[] => {
  const used = new Set(items.flatMap(evidenceOf));
  return evidence.filter(({ id }) => used.has(id));
};

/** Collects the words that items quote, the same words once. */
export function evidenceBook() {
  const evidence: Evidence[] = [];
  return {
    evidence,
    cite: (spans: readonly Span[]): string[] => [
      ...new Set(
        spans.map((span) => {
          const quote = wordsOf(span),
            known = evidence.find((one) => one.part_id === span.part.id && one.quote === quote);
          if (known) return known.id;
          const one = { id: `e${evidence.length + 1}`, part_id: span.part.id, quote, place: span.part.place(span.from) };
          evidence.push(one);
          return one.id;
        }),
      ),
    ],
  };
}
export type EvidenceBook = ReturnType<typeof evidenceBook>;

export const MODALITY_ZH: Record<Modality, string> = { must: "必须", may: "可以", must_not: "不得", exempt: "不用" };
const RELATION_ZH: Record<Relation, string> = { updates: "修改了", corrects: "更正了", repeals: "废止了", implements: "依据是", related: "提到了" };
const dayZh = (date: string) => date.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");
const joined = (parts: readonly (string | null | false)[], by = "；") => parts.filter(Boolean).join(by);
const aside = (text: string) => text && `（${text}）`;

/** The statement in one line, in the words the page will use. */
export function saysOf(told: Told): string {
  switch (told.kind) {
    case "title":
      return `中文标题：${told.text}`;
    case "point":
      return told.text;
    case "open":
      return `原文留着没定的：${told.text}`;
    case "rule": {
      const { item, change, now, before, applies_to, target } = told;
      return `${item}：${now ?? "取消"}${aside(
        joined([
          before && `原来是：${before}`,
          applies_to && `适用于：${applies_to}`,
          target && `改的是：${target.citation}${target.clause ? ` ${target.clause}` : ""}`,
          change === "changed" && "修改了原有的规定",
          change === "restated" && "重申原有的规定，没有改变",
        ]),
      )}`;
    }
    case "duty": {
      const { who, modality, action, when, otherwise, condition, exceptions } = told;
      return joined([
        `${who}${modality ? MODALITY_ZH[modality] : "："}${action}`,
        when && `期限：${when}`,
        otherwise && `没做到：${otherwise}`,
        condition && `什么情况下：${condition}`,
        exceptions && `例外：${exceptions}`,
      ]);
    }
    case "date":
      return `${dayZh(told.date)}：${told.who && !told.what.includes(told.who) ? `${told.who}：` : ""}${told.what}${aside(told.condition ? `条件：${told.condition}` : "")}`;
    case "relation": {
      const { relation, citation, title_zh, clause } = told,
        document = title_zh ? `${title_zh}（${citation}）` : citation;
      return `${RELATION_ZH[relation]}${/^[\p{Script=Latin}\d]/u.test(document) ? " " : ""}${document}${clause ? ` ${clause}` : ""}`;
    }
    case "project": {
      const { name, company, minerals, investment, invest_by } = told;
      return joined([
        `只管一个项目：${name}`,
        company && `公司：${company}`,
        minerals.length > 0 && `矿种：${minerals.join("、")}`,
        investment && `投资额：${investment}`,
        invest_by && `最低投资额最迟投够的日子：${dayZh(invest_by)}`,
      ]);
    }
  }
}
