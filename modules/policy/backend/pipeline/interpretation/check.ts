/**
 * Holds every item of a reply against the original before anyone judges its meaning (TASK-1064). Pure. An item lives on
 * its quotes: they must be there, and every number, date and unit of ours must stand in them. From when until when the
 * document applies and what it does to others is told as the program has read it. One that does not stand up is left out
 * with the reason; nothing is corrected into being right.
 */
import { type Amount, amountsIn, unfounded } from "../../core/amounts.ts";
import { clauseNamed, names, sameDocument } from "../../core/citations.ts";
import { writtenDates } from "../../core/written-dates.ts";
import { countedInOriginal, countedOtherwise } from "./counted-from.ts";
import { saidOfOthers, type Target } from "./done-to-others.ts";
import { type EvidenceBook, type Item, MODALITY_ZH, saysOf, type Told } from "./items.ts";
import { asOne } from "./numbered-rows.ts";
import { type Itself, lentToOthers, ownDate, saidOfItself } from "./own-days.ts";
import type { Change, Modality, Relation, Reply, SaidRule } from "./reply.ts";
import type { Cited, Source, Span } from "./source.ts";
import { turnedRound } from "./turned-round.ts";
import { givenToAnother } from "./whose-number.ts";

export type { Target } from "./done-to-others.ts";
export type Dropped = { item: string; reason: string };
export type CheckContext = {
  source: Source;
  book: EvidenceBook;
  /** The title of the original. */
  title: string;
  /** How the document names itself, and its own days and terms, which the program has read. */
  itself: Itself;
  /** The documents that the program has read this one to change or to repeal, and which parts of them. */
  targets: readonly Target[];
  /** Whether the document names two others of this number, of different bodies. */
  shared: (citation: string) => boolean;
  /** Every number of the whole document, its title and its own number: an article or a document we name must be among them. */
  document: readonly Amount[];
  /** Whether the document changes others: only then is a rule new because it was added. */
  amends: boolean;
  /** Goes before the id of every item of this reply. */
  prefix: string;
  /** The words of what stands already, so that nothing is told twice; what was refused in one part may be right in the next. */
  told: ReadonlySet<string>;
};

const LIMIT = { item: 40, now: 120, text: 300, field: 200, who: 80 } as const;
const HAN = /\p{Script=Han}/u;
const ADDS = /incorp[oó]r|agr[eé]g[au]|a[nñ]ád|增加|新增|增设|增补|补充/iu,
  REMOVES = /der[oó]g|abr[oó]g|sin efecto|supr[ií]m|elim[ií]n|废止|取消|删去|删除|不再|停止执行|失效/iu,
  REPLACES = /sustit[uú]y|reempl[aá]z|modif[ií]c|rectif[ií][cq]|修改为|调整为|修订为|改为/iu;
/** How an action may say what the modal word of the page says already; “应急”, “可行性” and “不可抗力” begin like some of them. */
const MODAL: Record<Modality, string> = {
  must: "必须|应当|应该|应(?![急对用付收力税变答邀聘届征])|须(?!知)|需要|需(?!求)|有义务",
  may: "可以|可(?![行燃采利研能再靠视控溶降])|有权|能够|能(?![源耗力量效见])",
  must_not: "不得|不可以|不可(?!抗)|不能|禁止|严禁",
  exempt: "不用|不必|不需要|无需|无须|免于|免除",
};
const NOT = `${MODAL.must_not}|${MODAL.exempt}`;
/** What may stand before it: “在井下”, “未经批准”, “没有做勘查的，原则上”. */
const CIRCUMSTANCE = [
  "[^，。；]{2,60}(?:的|时|后|前|内|外|间|中|下)，",
  "(?:在|于|自|从|当)[^，。；]{1,40}(?:时|后|前|内|外|间|中|下|上)",
  "(?:未经|经)[^，。；]{0,30}(?:批准|同意|许可|核准|审批|审查|备案|登记|验收)，?",
].join("|");
const BEHIND = `(?:(?:${CIRCUMSTANCE})(?:原则上|一般|暂)?|原则上|一般|暂)`;
const begins = (words: string, before = "") => new RegExp(`^${before}(?:${words})`, "u");
/**
 * An action without the modal word that the page puts before it; one that forbids or lets off is never one to be done. An
 * action that says its own word behind the circumstances is told as it is: “不得在井下不得使用……” would say the opposite.
 */
function plainly(modality: Modality | null, action: string): { modality: Modality | null; action: string } {
  const own = (["must_not", "exempt"] as const).find((kind) => begins(MODAL[kind]).test(action)) ?? modality;
  if (!own) return { modality: null, action };
  const plain = action.replace(begins(MODAL[own]), "");
  const negative = own === "must_not" || own === "exempt";
  const complete = plain === action && (begins(negative ? NOT : `${NOT}|${MODAL[own]}`, BEHIND).test(action) || (own === "exempt" && action.startsWith("免")));
  return { modality: complete ? null : own, action: plain };
}
/** A statement's words alone, by which one told before is known again. */
export const wordsOf = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

export function checkReply(reply: Reply, context: CheckContext): { items: Item[]; dropped: Dropped[] } {
  const { source, book, prefix } = context,
    seen = new Set(context.told);
  const items: Item[] = [],
    dropped: Dropped[] = [];

  /** The words quoted, as far as they are found; the reason why none is. */
  const quoted = (quotes: readonly Cited[]): Span[] | string => {
    const found = quotes.map((quote) => source.find(quote));
    const spans = found.flatMap((one) => ("spans" in one ? one.spans : []));
    return spans.length ? spans : (found.flatMap((one) => ("refused" in one ? one.refused : []))[0] ?? "没有引原文");
  };
  /** `claim`: the part of a statement that says what is so, or must be done; `lastDay`: its date is one by which that has to be. */
  type Claim = { claim?: string | null; duty?: boolean; lastDay?: boolean };
  /** The words that a statement stands on; what is wrong with it; or nothing, where it only says of the document itself what its page has already. */
  const grounded = (text: string, spans: readonly Span[], { claim = null, duty = false, lastDay = false }: Claim = {}): Span[] | string | null => {
    const own = saidOfItself(text, context.itself);
    if (own.wrong) return `“${own.wrong}”：和程序从原文读出的施行日、有效期对不上`;
    if (!/[\p{L}\p{N}]/u.test(own.rest)) return null;
    const provision = source.around(spans),
      beyond = saidOfOthers(
        text,
        targets.filter(({ citation }) => names(provision, citation)),
        context.shared,
      );
    if (beyond) return `“${beyond}”：程序没有从所引的条文里读出这样的废止或修改`;
    const against = claim && turnedRound(claim, source.words(spans), source.words(source.sentences(spans)));
    if (against) return against;
    const ours = amountsIn(own.rest, { counted: true }),
      word = ({ from, to }: Amount) => `“${text.slice(from, to)}”`;
    const shares = source.shares(spans),
      out = [...spans];
    for (const amount of ours) {
      if (amount.unit === "ref") continue;
      const wrong = unfounded([amount], source.amountsIn(spans), shares);
      if (!wrong) continue;
      if (wrong.why === "unit") return `${word(amount)}和原文的单位对不上`;
      const there = source.leftOut(spans, amount, ours);
      if (!there) return source.doubtful(spans, amount) ? `${word(amount)}在两遍识别里对不上` : `${word(amount)}在所引的原文里没有`;
      out.push(there);
    }
    const quoted = out.map((span) => ({ sentence: source.words(source.sentences([span])), provision: source.around([span]) })),
      counted = countedOtherwise(asOne(own.rest, duty), context.itself, countedInOriginal(quoted, source));
    if (counted) return `“${counted}”：原文不是从那天算起的`;
    const lent = lentToOthers(
      text,
      ours,
      quoted.map(({ sentence }) => sentence),
      context.itself,
      lastDay,
    );
    if (lent) return `${word(lent)}说的是这份文件自己施行多久、从哪天起，原文没有拿它说别的`;
    const another = givenToAnother(asOne(own.rest, duty), source.rows());
    if (another) return `“${another}”：原文里，这个数说的是另一件事`;
    const unnamed = unfounded(
      ours.filter(({ unit }) => unit === "ref"),
      [...source.amountsIn(out), ...context.document],
    );
    return unnamed ? `${word(unnamed.amount)}这个编号原文里没有` : out;
  };
  const { title, targets } = context;
  const clauseOf = (clause: string | null, citation: string, around: string) => (clause && clauseNamed(clause, citation, around, title) ? clause : null);
  /** The document that a rule changes: one the program has read and its provision names; the only one, where that changes something and names none. */
  const targetOf = ({ target }: SaidRule, around: string): SaidRule["target"] => {
    if (!target) return null;
    const here = targets.filter(({ citation }) => names(around, citation)),
      changes = [ADDS, REMOVES, REPLACES].some((words) => words.test(around)) || names(title, target.citation);
    const meant = here.length ? here : targets.length === 1 && changes ? targets : [];
    if (!meant.some(({ citation }) => sameDocument(citation, target.citation))) return null;
    return { ...target, clause: clauseOf(target.clause, target.citation, around) };
  };
  /** What is done to another document: that it is changed or repealed only the program tells. */
  const doneTo = (citation: string, said: Relation): Relation => {
    if (said === "implements" || said === "related") return said;
    const does = said === "repeals" ? "repeals" : "updates";
    return targets.some((one) => one.relation === does && sameDocument(one.citation, citation)) ? does : "related";
  };
  /** Takes an item in, or notes why not. */
  const take = (told: Told, spans: Span[] | string, extra: { check?: string; claim?: string; lastDay?: boolean; before?: Span[] } = {}) => {
    const says = saysOf(told);
    const drop = (reason: string) => void dropped.push({ item: says.slice(0, 300), reason });
    if (!HAN.test(says.replace(/^[^：]*：/u, ""))) return drop("没有用中文写");
    if (typeof spans === "string") return drop(spans);
    const base = grounded(extra.check ?? says, spans, { ...extra, duty: told.kind === "duty" });
    if (base === null) return;
    if (typeof base === "string") return drop(base);
    const key = wordsOf(says);
    if (seen.has(key)) return;
    seen.add(key);
    if (told.kind === "rule" && extra.before) told = { ...told, before_evidence_ids: book.cite(extra.before) };
    items.push({ ...told, id: `${prefix}${items.length + 1}`, says, evidence_ids: book.cite(base) });
  };
  /** “2028-09-01”, or a day in words. */
  const dayOf = (written: string | null) => written && (/^\d{4}-\d{2}-\d{2}$/u.test(written) ? written : (writtenDates(written)[0]?.date ?? null));
  const missing = (what: string, row: object) => void dropped.push({ item: JSON.stringify(row).slice(0, 300), reason: `缺少${what}` });
  const tooLong = (...fields: (string | null)[]) => fields.some((field) => field !== null && field.length > LIMIT.field);

  for (const rule of reply.rules) {
    const { item, now, applies_to } = rule;
    if (!item || (!now && rule.change !== "removed")) {
      missing("规定的名目或内容", rule);
      continue;
    }
    const spans = quoted(rule.quotes),
      around = typeof spans === "string" ? "" : source.around(spans);
    const change = changeOf(rule, around, context.amends);
    if (change === "removed" && around && !REMOVES.test(around)) {
      dropped.push({ item: `${item}：取消`, reason: "原文里没有取消或废止的字样" });
      continue;
    }
    /** The rule as a sentence: whose it is stands before it. */
    const claim = `${item}：${change === "removed" ? "取消" : now}`,
      check = `${applies_to ? `${applies_to}的` : ""}${claim}`;
    // What a table cannot hold is told in full among the points.
    if (item.length > LIMIT.item || (now?.length ?? 0) > LIMIT.now) {
      const text = `${claim}${applies_to ? `（适用于${applies_to}）` : ""}`;
      if (text.length > LIMIT.text) dropped.push({ item: text.slice(0, 300), reason: "太长" });
      else take({ kind: "point", text }, spans, { check, claim });
      continue;
    }
    const before = rule.before && change !== "new" && rule.before.length <= LIMIT.now ? quoted(rule.before_quotes) : null;
    const held = before && typeof before !== "string" ? grounded(rule.before!, before) : null;
    const compared = held !== null && typeof held !== "string";
    const told: Told = {
      kind: "rule",
      item,
      change,
      now: change === "removed" ? null : now,
      before: compared ? rule.before : null,
      before_evidence_ids: [],
      applies_to,
      // A document we name wrongly is not named; the rule itself may still be right.
      target: targetOf(rule, around),
    };
    take(told, spans, { check, ...(told.now ? { claim } : {}), ...(compared ? { before: held } : {}) });
  }
  for (const duty of reply.duties) {
    const { who, action, when, otherwise, condition, exceptions } = duty;
    if (!who || !action) missing("谁或做什么", duty);
    else if (who.length > LIMIT.who || tooLong(action, when, otherwise, condition, exceptions))
      dropped.push({ item: `${who}：${action}`.slice(0, 300), reason: "太长" });
    else {
      const plain = plainly(duty.modality, action),
        does = `${plain.modality ? MODALITY_ZH[plain.modality] : ""}${plain.action}`,
        check = [`${who}${does}`, when, otherwise, condition, exceptions].filter(Boolean).join("；");
      take({ kind: "duty", theme: duty.theme, who, ...plain, when, otherwise, condition, exceptions }, quoted(duty.quotes), { check, claim: does });
    }
  }
  for (const date of reply.dates) {
    const { what, who, condition } = date;
    const day = dayOf(date.date),
      own = day && what && ownDate({ what, who, date: day }, context.itself);
    if (!day || !what) missing("日期或要做什么", date);
    else if (own === "same") continue;
    else if (own) dropped.push({ item: `${day}：${what}`.slice(0, 300), reason: "和程序从原文读出的施行日、有效期对不上" });
    else if (tooLong(what, who, condition)) dropped.push({ item: what.slice(0, 300), reason: "太长" });
    else
      take({ kind: "date", what_kind: date.kind, date: day, what, who, condition }, quoted(date.quotes), {
        check: [day, who, what, condition].filter(Boolean).join("；"),
        lastDay: date.kind !== "other",
      });
  }
  for (const point of reply.points) {
    if (!point.text) missing("内容", point);
    else if (point.text.length > LIMIT.text) dropped.push({ item: point.text.slice(0, 300), reason: "太长" });
    else take({ kind: "point", text: point.text }, quoted(point.quotes), { claim: point.text });
  }
  for (const relation of reply.relations) {
    const { citation, title_zh } = relation;
    if (!citation) {
      missing("文号", relation);
      continue;
    }
    const spans = quoted(relation.quotes);
    // The document must be named in the very words quoted.
    if (typeof spans !== "string" && !names(source.words(spans), citation)) {
      dropped.push({ item: citation, reason: "所引的原文里没有这份文件的文号或名称" });
      continue;
    }
    const around = typeof spans === "string" ? "" : source.around(spans),
      clause = clauseOf(relation.clause, citation, around);
    const name = context.shared(citation) ? null : HAN.test(citation) ? nameIn(around, citation, title_zh) : title_zh;
    take({ kind: "relation", relation: doneTo(citation, relation.relation), citation, title_zh: name, clause }, spans, {
      check: `第${citation}号 ${clause ?? ""}`,
    });
  }
  if (reply.project) {
    const { name, company, minerals, investment } = reply.project,
      invest_by = dayOf(reply.project.invest_by);
    const spans = quoted(reply.project.quotes);
    const words = typeof spans === "string" ? "" : wordsOf(source.around(spans));
    /** Names stay as the document writes them; a Chinese rendering may stand beside. */
    const written = (value: string) =>
      (value.match(/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N} .,&'’-]{2,}/gu) ?? [HAN.test(value) ? value : ""]).every((part) =>
        words.includes(wordsOf(part)),
      );
    if (words && !written(name!)) dropped.push({ item: name!, reason: "项目名称不在所引的条文里" });
    else
      take({ kind: "project", name: name!, company: company && written(company) ? company : null, minerals, investment, invest_by }, spans, {
        check: [investment, invest_by].filter(Boolean).join("；"),
      });
  }
  for (const point of reply.open) {
    if (!point.text) missing("内容", point);
    else if (point.text.length > LIMIT.field) dropped.push({ item: point.text.slice(0, 300), reason: "太长" });
    else take({ kind: "open", text: point.text }, quoted(point.quotes));
  }
  return { items, dropped };
}

/** A Chinese document has its name from the original and not from us: the one that stands there beside a bare number. */
function nameIn(original: string, citation: string, said: string | null): string | null {
  const name = said?.match(/《.+》/su)?.[0] ?? said;
  return name && !citation.includes("《") && wordsOf(original).includes(wordsOf(name)) ? name : null;
}
/** What a rule does to the law before it, as far as the words of its provision show. */
function changeOf({ change }: SaidRule, around: string, amends: boolean): Change {
  if (change !== "new") return change;
  if (ADDS.test(around)) return "new";
  return amends || REPLACES.test(around) ? "changed" : "new";
}
