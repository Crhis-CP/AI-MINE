/**
 * 法规底账的索引：一条规定先后怎么写、谁废止了谁、一份文件属于哪几套规定。
 * 只看底账本身，不看今天、不连数据库；同一份底账只算一次。
 */
import { LAW_COVERAGE, LAW_DOCUMENTS, LAW_SETS, type LawChange, type LawCoverage, type LawDocument, type LawRule, type LawSet } from "@amp/industry/laws";

export interface Register {
  sets: readonly LawSet[];
  documents: readonly LawDocument[];
  coverage: readonly LawCoverage[];
}
/** 整份底账；对读者公开了没有，看 LAW_REGISTER_PUBLIC。 */
export const LAW_REGISTER: Register = { sets: LAW_SETS, documents: LAW_DOCUMENTS, coverage: LAW_COVERAGE };

/** “原来”从哪来：前一份文件写的、单独找到的旧条文，或者没有。 */
export interface Before {
  state: "earlier" | "none" | "same" | "unknown";
  text: string | null;
  step: Step | null;
  found: LawChange["before_from"] | null;
}

/** 一份文件对一条规定做的一步：哪天起、写成什么、原来怎样。 */
export interface Step {
  on: string;
  document: LawDocument;
  change: LawChange;
  before: Before;
  history: RuleHistory | null;
}

export interface RuleHistory {
  set: LawSet;
  rule: LawRule;
  /** 从早到晚，含已经公布、还没到起用日的。 */
  steps: Step[];
  /** 征求意见稿里打算怎么写：不是现行规定。 */
  proposed: Step[];
  /** 下级地方自己的写法：不改全国的规定。 */
  local: Step[];
}

export interface RegisterIndex {
  documents: ReadonlyMap<string, LawDocument>;
  sets: ReadonlyMap<string, LawSet>;
  rules: ReadonlyMap<string, RuleHistory>;
  /** 每份文件写到的每一条，按它自己的顺序。 */
  steps: ReadonlyMap<string, Step[]>;
  setsOf: ReadonlyMap<string, LawSet[]>;
  /** 哪天被哪份废止；草案说的不算。 */
  ended: ReadonlyMap<string, { on: string; by: LawDocument }>;
  /** 核对以后官网换过内容的文件；只有拿数据库对过才知道，底账自己是空的（combine.ts 填）。 */
  changed: ReadonlySet<string>;
}

export const startOf = (document: LawDocument) => document.dates.effective ?? document.dates.published;

const indexes = new WeakMap<Register, RegisterIndex>();
export function indexRegister(register: Register): RegisterIndex {
  let index = indexes.get(register);
  if (!index) {
    index = build(register);
    indexes.set(register, index);
  }
  return index;
}

const byDay = (a: Step, b: Step) => (a.on === b.on ? (a.document.id < b.document.id ? -1 : 1) : a.on < b.on ? -1 : 1);

/** “原来”看上一次真正改动时怎么写：中间重写一遍的，往往只写了一半。前面全是重写的，用离得最近的那份。 */
const lastChange = (steps: readonly Step[]): Step | undefined => steps.findLast((step) => step.change.change !== "restated") ?? steps.at(-1);

function beforeOf(change: LawChange, earlier: Step | undefined): Before {
  if (change.change === "new") return { state: "none", text: null, step: null, found: null };
  if (change.change === "restated") return { state: "same", text: null, step: earlier ?? null, found: null };
  if (change.before) return { state: "earlier", text: change.before, step: null, found: change.before_from ?? null };
  if (earlier?.change.now) return { state: "earlier", text: earlier.change.now, step: earlier, found: null };
  return { state: earlier ? "none" : "unknown", text: null, step: null, found: null };
}

function build(register: Register): RegisterIndex {
  const rules = new Map<string, RuleHistory>();
  for (const set of register.sets)
    for (const rule of set.groups.flatMap((group) => group.rules)) rules.set(rule.id, { set, rule, steps: [], proposed: [], local: [] });
  const steps = new Map<string, Step[]>();
  const setsOf = new Map<string, LawSet[]>();
  const ended = new Map<string, { on: string; by: LawDocument }>();
  for (const document of register.documents) {
    const draft = document.kind === "draft";
    const own = (document.changes ?? []).map((change): Step => {
      const history = (change.rule && rules.get(change.rule)) || null;
      const step = {
        on: draft ? document.dates.published : (change.from ?? startOf(document)),
        document,
        change,
        before: beforeOf(change, undefined),
        history,
      };
      if (history) (draft ? history.proposed : document.place === history.set.place ? history.steps : history.local).push(step);
      return step;
    });
    steps.set(document.id, own);
    const named = new Set([...(document.sets ?? []), ...own.flatMap((step) => (step.history ? [step.history.set.id] : []))]);
    setsOf.set(
      document.id,
      register.sets.filter((set) => named.has(set.id)),
    );
    const on = startOf(document);
    for (const { document: target } of draft ? [] : (document.repeals ?? [])) {
      const known = target && ended.get(target);
      if (target && (!known || on < known.on)) ended.set(target, { on, by: document });
    }
  }
  for (const history of rules.values()) {
    for (const list of [history.steps, history.proposed, history.local]) list.sort(byDay);
    history.steps.forEach((step, i) => {
      step.before = beforeOf(step.change, lastChange(history.steps.slice(0, i)));
    });
    for (const step of history.proposed) step.before = beforeOf(step.change, lastChange(history.steps.filter((earlier) => earlier.on <= step.on)));
    history.local.forEach((step, i) => {
      step.before = beforeOf(step.change, lastChange(history.local.slice(0, i).filter((earlier) => earlier.document.place === step.document.place)));
    });
  }
  return {
    documents: new Map(register.documents.map((document) => [document.id, document])),
    sets: new Map(register.sets.map((set) => [set.id, set])),
    rules,
    steps,
    setsOf,
    ended,
    changed: new Set(),
  };
}

/** 这一天有效的是第几步；那天还没有这条规定是 null。 */
export function stepOn(history: RuleHistory, day: string): number | null {
  const at = history.steps.findLastIndex((step) => step.on <= day);
  return at < 0 ? null : at;
}

/** 这一步之后，同一条规定又被谁改了；内容没变的不算。草案看它公布以后的正式规定。 */
export function laterStep(step: Step): Step | null {
  const list = step.history?.steps ?? [];
  if (!step.history || step.history.local.includes(step)) return null;
  return list.slice(list.indexOf(step) + 1).find((later) => later.on > step.on && later.change.change !== "restated") ?? null;
}
