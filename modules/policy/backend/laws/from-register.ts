/** 底账里的一份文件，今天是什么样：列表的一行，和点开以后的要点。 */
import type { LawDocument, LawRule, LawSet } from "@amp/industry/laws";
import type { LawChange, LawDay, LawDocumentRef, LawStep } from "@amp/contracts/http/laws";
import { laterStep, stepOn, type RegisterIndex, type RuleHistory, type Step } from "./register.ts";
import { foldLaw } from "./search.ts";
import { type Around, byDate, lawLabel, lawPlace, pathOf, PLAIN_DAY, type BriefBody, type LawEntry } from "./shape.ts";
import { inSight, lawEvent, lawStatus, nextDay, nextYearly } from "./state.ts";

export const documentRef = (document: LawDocument, index: RegisterIndex): LawDocumentRef => ({
  id: document.id,
  label: document.short ?? lawLabel(document.instrument, document.number, document.title),
  headline: document.headline,
  published: document.dates.published,
  original_changed: index.changed.has(document.id),
});
export const setRef = (set: Pick<LawSet, "id" | "name" | "name_en">) => ({ id: set.id, name: set.name, name_en: set.name_en });

function sourceOf(document: LawDocument, attachmentId: string | undefined) {
  const attachment = attachmentId ? document.attachments?.find((a) => a.id === attachmentId) : undefined;
  return attachment ? { title: attachment.title, url: attachment.url } : null;
}
const quoted = (document: LawDocument, from: { clause?: string; quote?: string; in?: string } = {}) => ({
  clause: from.clause ?? null,
  quote: from.quote ?? null,
  quote_language: document.language,
  quote_from: sourceOf(document, from.in),
});
/** 一条规定离开自己那一组时的叫法。 */
export const fullName = (rule: LawRule) => rule.full ?? rule.item;
export const itemOf = (step: Step) => (step.history ? fullName(step.history.rule) : step.change.item!);
const beforeOf = (step: Step) => ({ before: step.before.text, before_state: step.before.state });

/**
 * 今天和以后的日子；征求意见截止、开始施行、有效期满没有单独写的，从它的日期补上。
 * 废止那天起的不列；每年都有的，过了有效期也不再有下一次。
 */
function daysOf(document: LawDocument, index: RegisterIndex, today: string): LawDay[] {
  const { comment_until, effective, expires } = document.dates;
  const shared = {
    place: lawPlace(document.place),
    document: documentRef(document, index),
    sets: index.setsOf.get(document.id)!.map(setRef),
    one_project: document.kind === "project",
  };
  const worked = (date: string | null | undefined) => (date && document.derived?.[date]) || null;
  const days = (document.ahead ?? []).map((day): LawDay => {
    const rule = day.rule ? index.rules.get(day.rule) : undefined;
    return {
      date: day.day ?? nextYearly(day.every!, today),
      every: day.every ?? null,
      kind: day.kind,
      what: day.what,
      who: day.who ?? null,
      condition: null,
      ...shared,
      rule: rule ? { id: rule.rule.id, set: rule.set.id } : null,
      derived: worked(day.day),
      ...quoted(document, day),
    };
  });
  const add = (date: string | null | undefined, kind: keyof typeof PLAIN_DAY) => {
    if (!date || days.some((day) => day.kind === kind && day.date === date)) return;
    const own = { date, every: null, kind, what: PLAIN_DAY[kind], who: null, condition: null, rule: null, derived: worked(date) };
    days.push({ ...own, ...shared, ...quoted(document) });
  };
  add(comment_until, "comment");
  add(effective, "effective");
  if (expires && inSight("expires", expires, today)) add(expires, "expires");
  const end = index.ended.get(document.id)?.on;
  return days.filter((day) => day.date >= today && !(end && end <= day.date) && !(day.every && expires && expires < day.date)).sort(byDate);
}

/** twin 是库里的同一份文件；库里没有就不给。 */
export function registerEntry(document: LawDocument, index: RegisterIndex, today: string, twin?: Pick<LawEntry, "listed" | "since" | "acts">): LawEntry {
  const { dates, project } = document;
  const times = {
    kind: document.kind,
    published: dates.published,
    effective: dates.effective ?? null,
    comment_until: dates.comment_until ?? null,
    expires: dates.expires ?? null,
    ended: index.ended.get(document.id)?.on ?? null,
  };
  const days = daysOf(document, index, today);
  const status = lawStatus(times, today);
  const steps = index.steps.get(document.id)!;
  // 条条都另写了更晚的起用日（“下一个年度起用”），开始施行说的就是最早的那一天，不是手续上的生效日。
  const begins = steps.length && steps.every((step) => step.change.from) ? steps.reduce((first, { on }) => (on < first ? on : first), steps[0]!.on) : null;
  const sets = index.setsOf.get(document.id)!;
  const ref = documentRef(document, index);
  const place = lawPlace(document.place);
  return {
    listed: {
      id: document.id,
      headline: document.headline,
      summary: document.summary ?? null,
      title: document.title,
      original_title: document.original_title,
      language: document.language,
      place,
      instrument: document.instrument,
      number: document.number,
      label: ref.label,
      authority: document.authority,
      status,
      basis: "register",
      importance: document.importance,
      themes: document.themes,
      published: times.published,
      effective: times.effective,
      comment_until: times.comment_until,
      event: lawEvent(begins ? { ...times, effective: begins } : times, today),
      next: status === "repealed" || status === "expired" ? null : nextDay(days),
      sets: sets.map(setRef),
      project: project
        ? {
            name: project.name,
            place: lawPlace(project.place),
            company: project.company ?? null,
            minerals: project.minerals ?? [],
            amount_usd: project.amount_usd ?? null,
            investment: null,
            joined: project.joined ?? null,
            invest_by: project.invest_by ?? null,
          }
        : null,
      url: document.url,
      original_changed: ref.original_changed,
      policy_id: twin?.listed.id ?? null,
    },
    changes: steps
      .filter((step) => step.change.change !== "restated")
      .map((step) => ({ item: itemOf(step), change: step.change.change, ...beforeOf(step), now: step.change.now, from: step.change.from ?? null })),
    days,
    times,
    since: document.added ?? null,
    ref,
    acts:
      document.kind === "draft"
        ? []
        : (document.repeals ?? []).map(({ title }) => ({ relation: "repeals" as const, citation: title, clause: null, quote: null, target: null })),
    twin: twin ? { id: twin.listed.id, since: twin.since, acts: document.kind === "draft" ? [] : twin.acts } : null,
    text: [
      [document.headline, document.title, ref.label, lawLabel(document.instrument, document.number, ""), project?.name],
      steps.map((step) => [itemOf(step), ...(step.history?.rule.words ?? []), step.change.now].filter(Boolean).join(" ")),
      [
        document.original_title,
        document.authority,
        document.summary,
        project?.company,
        place.label,
        place.parent?.label,
        project && lawPlace(project.place).label,
        ...sets.map((set) => set.name),
      ],
    ].map((parts) => foldLaw(parts.filter(Boolean).join(" "))),
  };
}

/** 写这一步的文件有效到哪天。 */
const untilOf = (step: Step) => step.document.dates.expires ?? null;

/** 一条规定的一步，给“现在的规定”用。 */
export const lawStep = (step: Step, index: RegisterIndex): LawStep => ({
  on: step.on,
  until: untilOf(step),
  change: step.change.change,
  now: step.change.now,
  ...beforeOf(step),
  note: step.change.note ?? null,
  document: documentRef(step.document, index),
  place: lawPlace(step.document.place),
  ...quoted(step.document, step.change),
});

/** 速查卡上的一条：这一天怎么规定，最近一次改动是哪天、原来怎样，已经公布的下一步哪天起、改成什么。 */
export function ruleFact(history: RuleHistory, day: string) {
  const at = stepOn(history, day);
  const current = at === null ? null : history.steps[at]!;
  const changed = at === null ? null : (history.steps.slice(0, at + 1).findLast((step) => step.change.change !== "restated") ?? null);
  const next = history.steps.find((step) => step.on > day && step.change.change !== "restated");
  return {
    rule: history.rule.id,
    item: history.rule.item,
    now: current?.change.now ?? null,
    until: current && untilOf(current),
    changed_on: changed?.on ?? null,
    before: changed?.before.text ?? null,
    before_state: changed?.before.state ?? ("unknown" as const),
    next: next ? { on: next.on, now: next.change.now } : null,
  };
}
export const setFacts = (set: LawSet, index: RegisterIndex, day: string) => set.facts.slice(0, 4).map((id) => ruleFact(index.rules.get(id)!, day));

/** 一套规定哪些天改过、改了几条；内容没变的不算，含已经公布、还没到的。 */
export function changedOn(set: LawSet, index: RegisterIndex) {
  const days = new Map<string, number>();
  for (const { id } of set.groups.flatMap((group) => group.rules))
    for (const step of index.rules.get(id)!.steps) if (step.change.change !== "restated") days.set(step.on, (days.get(step.on) ?? 0) + 1);
  return [...days].map(([date, rules]) => ({ date, rules })).sort(byDate);
}
/** 今天往前 12 个月里改过的月份。 */
export function changedMonths(set: LawSet, index: RegisterIndex, today: string): string[] {
  const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4, 7)}`;
  return [...new Set(changedOn(set, index).flatMap(({ date }) => (date <= today && date.slice(0, 7) > from ? [date.slice(0, 7)] : [])))];
}

function changeOf(step: Step, index: RegisterIndex): LawChange {
  const { change, document, before, history } = step;
  const later = laterStep(step);
  return {
    item: itemOf(step),
    rule: history?.rule.id ?? null,
    set: history ? setRef(history.set) : null,
    change: change.change,
    ...beforeOf(step),
    before_from:
      before.state !== "earlier"
        ? null
        : before.step
          ? {
              document: documentRef(before.step.document, index),
              title: before.step.document.title,
              url: before.step.document.url,
              clause: before.step.change.clause,
              quote: before.step.change.quote,
              quote_language: before.step.document.language,
            }
          : before.found
            ? { document: null, ...before.found, quote_language: document.language }
            : null,
    now: change.now,
    from: change.from ?? null,
    note: change.note ?? null,
    later: later ? { on: later.on, document: documentRef(later.document, index) } : null,
    ...quoted(document, change),
  };
}

/** 来龙去脉：同一条规定前面是谁写的、后来被谁改了，谁废止谁，正在征求意见的下一稿；只管一个项目的，看同一个项目前后几份。 */
export function neighbours(document: LawDocument, index: RegisterIndex): Set<LawDocument> {
  const near = new Set<LawDocument | null | undefined>();
  for (const step of index.steps.get(document.id)!) {
    near.add(step.before.step?.document).add(laterStep(step)?.document);
    for (const draft of step.history?.proposed ?? []) near.add(draft.document);
  }
  for (const repeal of document.repeals ?? []) near.add(repeal.document ? index.documents.get(repeal.document) : null);
  near.add(index.ended.get(document.id)?.by);
  if (document.project) for (const other of index.documents.values()) if (other.project?.name === document.project.name) near.add(other);
  return new Set([...near].filter((other): other is LawDocument => !!other && other !== document));
}

export function registerBrief(document: LawDocument, entry: LawEntry, index: RegisterIndex, today: string, around: Around): BriefBody {
  const { why } = document;
  const end = index.ended.get(document.id);
  return {
    ...entry.listed,
    signed: document.dates.signed ?? null,
    expires: document.dates.expires ?? null,
    checked_on: document.checked.on,
    why: why ? { text: why.text, quote: why.quote, quote_language: document.language, quote_from: sourceOf(document, why.in) } : null,
    comment_how: document.comment_how?.text ?? null,
    guide: null,
    changes: index.steps.get(document.id)!.map((step) => changeOf(step, index)),
    points: [],
    duties: (document.duties ?? []).map((duty) => ({
      who: duty.who,
      modality: duty.modality,
      action: duty.action,
      when: duty.when ?? null,
      otherwise: duty.otherwise ?? null,
      condition: null,
      exceptions: null,
      ...quoted(document, duty),
    })),
    dates: [...entry.days],
    set_facts: index.setsOf
      .get(document.id)!
      .map((set) => ({ ...setRef(set), facts: setFacts(set, index, today), changed_months: changedMonths(set, index, today) })),
    path: pathOf(entry, [...[...neighbours(document, index)].map(({ id }) => id), ...around.near], around.find),
    relations: (document.repeals ?? []).map(({ title, document: known }) => ({
      relation: "repeals",
      title,
      clause: null,
      document: (known ? around.find(known) : around.cited({ citation: title, clause: null, quote: null, target: null }))?.ref ?? null,
    })),
    ...around.since,
    // 库里有新文件说它更早就废止了的，写那一份。
    ...(end && end.on === entry.times.ended ? { repealed_by: documentRef(end.by, index), repealed_on: end.on } : {}),
    attachments: (document.attachments ?? []).map((attachment) => ({ title: attachment.title, url: attachment.url })),
    reports: [],
    open: document.open ?? [],
    derived: Object.entries(document.derived ?? {}).map(([value, how]) => ({ value, how })),
  };
}
