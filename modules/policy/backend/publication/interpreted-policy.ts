/**
 * The complete edition of a document (TASK-1064): its basic edition, with what the program read from the text, and on top
 * of it every statement of the interpretation that stood up to the original, in the field the page has for it. What the
 * program read itself is never replaced by what a model says.
 */
import { AGENT_METALS } from "@amp/contracts/agent-brief";
import { Policy, type PolicyMineral } from "@amp/contracts/http/public";
import type { z } from "zod";
import { tidyCitation } from "../core/ar-instruments.ts";
import { citesItself, sameDocument } from "../core/citations.ts";
import { clip, spoken } from "../core/lifecycle.ts";
import { type DateItem, type DutyItem, type Interpretation, type Item, type RelationItem, type RuleItem, saysOf } from "../pipeline/interpretation/items.ts";
import { NO_INTERPRETATION_GAP, NOT_STATED, POLICY_THEME_LABELS } from "../reader-copy.ts";
import { ruleDate } from "./read-facts.ts";

export type InterpretedInput = {
  interpretation: Interpretation;
  /** The public id of each quote. */
  evidenceIds: Readonly<Record<string, string>>;
  /** Where a quote is from: the file as readers can open it, and the address inside. */
  sourceOf: (partId: string) => { url: string; locator: string };
  sourceId: string;
  /** Whether the words of the original may be shown beside ours. */
  excerptAllowed: boolean;
  /** What the text leaves unsaid of its dates, among the gaps of the basic edition. */
  dateNotes: readonly string[];
  /** That it changes more documents than the basic edition names, among the same gaps. */
  unlisted: string | null;
  /** The projection's own day (YYYY-MM-DD): what is over by then is no date to come. */
  today: string;
};
type Rests = Pick<Item, "evidence_ids">;
type Arrangement = Policy["legal_state"]["deadlines"][number];

const MOST = { rules: 12, duties: 30, points: 40, open: 12, relations: 40 } as const;
const is =
  <K extends Item["kind"]>(kind: K) =>
  (item: Item): item is Item & { kind: K } =>
    item.kind === kind;

/** Our codes for the minerals a document names; “other” for what has none. */
export function mineralCodes(names: readonly string[]): z.infer<typeof PolicyMineral>[] {
  const known = Object.entries({ ...AGENT_METALS, "iron-ore": "铁矿", bauxite: "铝土", pgm: "铂", coal: "煤", u: "铀" });
  const codes = names.map((name) => known.filter(([, zh]) => name.includes(zh)).sort(([, a], [, b]) => b.length - a.length)[0]?.[0] ?? "other");
  return [...new Set(codes)] as z.infer<typeof PolicyMineral>[];
}

const bare = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
type Relations = Policy["relationships"];
const both = (one: string | null, other: string | null) => [...new Set([one, other].flatMap((clause) => clause ?? []))].join("、") || null;
/**
 * The other documents, each once for every thing that is done to it: as the program read them, with the names the
 * interpretation gives them, and behind them what the interpretation names besides. The clauses the program read stay. A
 * document that is gone as a whole was not changed too, and what is changed or repealed is not told again as mentioned.
 */
function relationsOf(own: Relations, named: readonly (Item & RelationItem)[], ids: (own: readonly string[]) => string[]): Relations {
  const besides: (Item & RelationItem)[] = [];
  for (const one of named) {
    const at = besides.findIndex(({ relation, citation }) => relation === one.relation && sameDocument(citation, one.citation)),
      known = besides[at];
    if (!known) besides.push(one);
    else
      besides[at] = {
        ...known,
        title_zh: known.title_zh ?? one.title_zh,
        clause: both(known.clause, one.clause),
        evidence_ids: [...new Set([...known.evidence_ids, ...one.evidence_ids])],
      };
  }
  const told: Relations = own.map((relation) => {
    const about = besides.filter(({ citation }) => sameDocument(citation, relation.target_citation));
    // The program tells a repeal of the whole from one of some articles, and leaves open which articles are changed only where it could not read them.
    const same = relation.relation === "repeals" ? undefined : about.find((one) => one.relation === relation.relation);
    return about.length
      ? {
          ...relation,
          target_title_zh: about.find(({ title_zh }) => title_zh)?.title_zh ?? null,
          target_clause: relation.target_clause ?? same?.clause ?? null,
        }
      : relation;
  });
  const whole = ({ relation, clause }: { relation: string; clause?: string | null }) => relation === "repeals" && !clause;
  // What is done to a document comes before the mere mention of it.
  for (const one of [...besides].sort((a, b) => Number(a.relation === "related") - Number(b.relation === "related"))) {
    const { relation, citation, title_zh, clause, evidence_ids } = one;
    const about = told.filter(({ target_citation }) => sameDocument(citation, target_citation));
    if (about.length && relation === "related") continue;
    if (about.some((other) => other.relation === relation || whole(one) || whole({ relation: other.relation, clause: other.target_clause ?? null }))) continue;
    told.push({
      relation,
      target_policy_id: null,
      target_citation: tidyCitation(citation),
      target_title_zh: title_zh,
      target_clause: clause,
      evidence_ids: ids(evidence_ids),
    });
  }
  return told;
}

type Project = Item & { kind: "project" };
/** What two parts of one document say of its project, the first one first. */
const together = (one: Project, other: Project): Project => ({
  ...one,
  company: one.company ?? other.company,
  minerals: [...new Set([...one.minerals, ...other.minerals])],
  investment: one.investment ?? other.investment,
  invest_by: one.invest_by ?? other.invest_by,
  evidence_ids: [...new Set([...one.evidence_ids, ...other.evidence_ids])],
});

/** `told` is the basic edition with all that the program and the 初筛 say of the document. */
export function interpretedPolicy(told: Policy, input: InterpretedInput) {
  const { interpretation, evidenceIds, sourceOf, today } = input;
  const { items, evidence } = interpretation;
  const ids = (own: readonly string[]) => own.map((id) => evidenceIds[id]!);
  const quotesOf = ({ evidence_ids }: Rests) => evidence.filter(({ id }) => evidence_ids.includes(id));
  /** The clauses an item's quotes are from. */
  const clauseOf = (item: Rests) => [...new Set(quotesOf(item).flatMap(({ place }) => place ?? []))].slice(0, 3).join("、") || "正文";

  const draft = told.nature.code === "draft";
  // The page puts “以前没有” before a new rule as soon as it compares any, as it does in every draft: only a document that
  // changes others can tell.
  const ruleItems = items.filter(is("rule"));
  const compares = draft || ruleItems.some(({ before, change }) => before !== null || change === "removed"),
    amends = told.relationships.some(({ relation }) => relation === "updates");
  const rules = ruleItems.slice(0, MOST.rules).map((rule) => ({
    item: rule.item,
    change: rule.change === "new" && compares && !amends ? ("changed" as const) : rule.change,
    now: rule.now,
    before: rule.before,
    before_basis: rule.before === null ? ("not_stated" as const) : ("this_document" as const),
    applies_to: rule.applies_to,
    clause_ref: clauseOf(rule),
    target: rule.target,
    evidence_ids: ids(rule.evidence_ids),
    before_evidence_ids: rule.before === null ? [] : ids(rule.before_evidence_ids),
  }));
  const inFull = ({ item, now, applies_to }: RuleItem) => `${item}：${now ?? "取消"}${applies_to ? `（适用于${applies_to}）` : ""}`;

  const duties = items.filter(is("duty")),
    more = duties.slice(MOST.duties);
  const anyTheme = duties.find(({ theme }) => theme)?.theme ?? told.themes[0]?.code ?? "mineral_rights";
  const impacts = (duties.length ? duties.slice(0, MOST.duties) : standIn(items, inFull)).map((duty) => {
    const theme = duty.theme ?? anyTheme;
    return {
      id: duty.id,
      theme,
      region: told.jurisdictions.at(-1)!.label,
      legal_actor: told.authority.name,
      affected_actor: duty.who,
      activity: POLICY_THEME_LABELS[theme],
      condition: duty.condition ?? NOT_STATED,
      effect_mode: "direct" as const,
      impact: duty.action,
      deadline: null,
      exceptions: duty.exceptions,
      evidence_ids: ids(duty.evidence_ids),
      modality: duty.modality,
      deadline_text: duty.when,
      consequence: duty.otherwise,
      clause_ref: clauseOf(duty),
    };
  });

  const dates = items.filter(is("date")),
    /** Nobody has to keep a day that a draft proposes. */
    listed = draft ? [] : dates;
  const arrangement = (item: DateItem & Rests): Arrangement => ({
    text: item.what,
    time: ruleDate(item.what_kind === "other" ? "applicable" : "deadline", item.date, quotesOf(item)[0]?.quote ?? item.date, "原文写明的日期"),
    occurrence: item.condition ? "conditional" : item.date < today ? "occurred" : "planned",
    scope: null,
    condition: item.condition,
    evidence_ids: ids(item.evidence_ids),
    kind: item.what_kind,
    who: item.who,
  });
  // What the page has no room for in its own place is told among the points.
  const points = [
    ...items.filter(is("point")).map((item) => ({ text: item.text, item })),
    ...ruleItems.slice(MOST.rules).map((item) => ({ text: inFull(item), item })),
    ...more.map((item) => ({ text: saysOf(item), item })),
    ...(draft ? dates : []).map((item) => ({ text: `草案拟定的日子，${saysOf(item)}`, item })),
  ];

  const named = items.filter(is("relation")).filter(({ citation }) => !citesItself(citation, told.original_title, told.instrument_number));
  const others = relationsOf(told.relationships, named, ids),
    relationships = others.slice(0, Math.max(MOST.relations, told.relationships.length));

  const gaps = told.gaps.filter((gap) => gap !== NO_INTERPRETATION_GAP);
  const { unread, refused } = interpretation;
  // That this is not all comes first of what is open.
  const noted = [
    ...gaps.map((text) => ({ kind: input.dateNotes.includes(text) ? "not_stated" : text === input.unlisted ? "unclear" : "not_obtained", text })),
    ...(unread.length ? [{ kind: "unclear", text: `这几处没能解读，请看官方原文：${unread.join("、")}` }] : []),
    // Little that stands beside much that did not.
    ...(refused && refused * 2 >= items.length
      ? [{ kind: "unclear", text: `另有 ${refused} 条内容没有通过和原文的核对，这里没有写；完整规定请看官方原文。` }]
      : []),
    ...(points.length > MOST.points ? [{ kind: "unclear", text: `这份文件内容很多，还有 ${points.length - MOST.points} 条没有列在这里，请看官方原文。` }] : []),
    ...(others.length > relationships.length
      ? [{ kind: "unclear", text: `这份文件还提到另外 ${others.length - relationships.length} 份文件，没有列在这里，请看官方原文。` }]
      : []),
    ...items.filter(is("open")).map(({ text }) => ({ kind: "unclear", text })),
  ].map(({ kind, text }) => ({ kind, text: clip(text, 200) }));
  const left = noted.length - MOST.open + 1;
  const open =
    left < 2 ? noted : [...noted.slice(0, -left), { kind: "unclear", text: `还有 ${left} 条留待以后规定或没有写明的，没有列在这里，请看官方原文。` }];

  // Several parts may each tell something of the project: the recitals who applied and how much, the articles until when.
  const [first, ...further] = items.filter(is("project"));
  const project = first && further.filter(({ name }) => bare(name) === bare(first.name)).reduce(together, first);
  const summary = clip(
    interpretation.summary_zh ??
      told.summary ??
      items
        .filter(({ kind }) => kind !== "title")
        .slice(0, 2)
        .map(({ says }) => says)
        .join("；"),
    300,
  );
  return Policy.safeParse({
    ...told,
    interpretation_state: "complete",
    title: clip(items.find(is("title"))?.text ?? told.title, 250),
    headline_zh: interpretation.headline_zh,
    summary,
    guide: summary,
    themes: [...new Set(impacts.map(({ theme }) => theme))].map((code) => ({ code, label: POLICY_THEME_LABELS[code] })),
    scope: project
      ? {
          kind: "project",
          project: {
            name: project.name,
            company: project.company,
            minerals: mineralCodes(project.minerals),
            investment: project.investment,
            invest_by: project.invest_by && spoken(project.invest_by),
            evidence_ids: ids(project.evidence_ids),
          },
        }
      : { kind: "general", project: null },
    rules,
    impacts,
    main_points: points.slice(0, MOST.points).map(({ text, item }) => ({ text, clause_ref: clauseOf(item), evidence_ids: ids(item.evidence_ids) })),
    relationships,
    legal_state: {
      ...told.legal_state,
      deadlines: [...told.legal_state.deadlines, ...listed.filter(({ what_kind }) => what_kind !== "other").map(arrangement)],
      applicability: [...told.legal_state.applicability, ...listed.filter(({ what_kind }) => what_kind === "other").map(arrangement)],
    },
    gaps,
    open_points: open,
    evidence: [
      ...told.evidence,
      ...evidence.map(({ id, part_id, quote, place }) => {
        const { url, locator } = sourceOf(part_id);
        return {
          evidence_id: evidenceIds[id],
          source: {
            source_id: input.sourceId,
            publisher: told.authority,
            title_original: told.original_title,
            original_url: url,
            insecure_transport: url.startsWith("http:"),
            published_time: told.published_time,
          },
          locator,
          place_zh: place,
          excerpt: input.excerptAllowed ? quote : null,
          relation: "supports",
        };
      }),
    ],
    limitation: "AI辅助解读，每一条都附原文依据；完整规定以官方原文为准。",
  });
}

/** A page always says whom the document concerns; one without any duty says it with its weightiest statement. */
function standIn(items: readonly Item[], inFull: (rule: RuleItem) => string): (DutyItem & Pick<Item, "id" | "evidence_ids">)[] {
  const first = items.find(({ kind }) => kind === "rule") ?? items.find(({ kind }) => kind === "point") ?? items.find(({ kind }) => kind === "project");
  if (!first) return [];
  const who = first.kind === "rule" ? first.applies_to : first.kind === "project" ? (first.company ?? first.name) : null;
  return [
    {
      kind: "duty",
      id: first.id,
      evidence_ids: first.evidence_ids,
      theme: null,
      who: who ?? "这份文件管到的企业",
      modality: null,
      action: first.kind === "rule" ? inFull(first) : first.says,
      when: null,
      otherwise: null,
      condition: null,
      exceptions: null,
    },
  ];
}
