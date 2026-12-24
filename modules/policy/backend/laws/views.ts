/**
 * 新变化、接下来的日子、现在的规定、全部文件：拼好的文件和底账索引进来，页面要的样子出去。
 * 纯函数：“今天”是参数，不连数据库；同样的输入每次输出一样。
 */
import type { LawCoverage } from "@amp/industry/laws";
import type {
  LawCard,
  LawChangesQuery,
  LawDatesQuery,
  LawDocumentsQuery,
  LawPlace,
  LawRuleSetsQuery,
  LawSetCard,
  V3LawChanges,
  V3LawDates,
  V3LawDocuments,
  V3LawRuleSet,
  V3LawRuleSets,
} from "@amp/contracts/http/laws";
import { addCalendarMonths } from "@amp/contracts/time";
import type { z } from "zod";
import { changedMonths, changedOn, documentRef, fullName, lawStep, ruleFact, setFacts, setRef } from "./from-register.ts";
import { stepOn, type RegisterIndex, type RuleHistory, type Step } from "./register.ts";
import { foldLaw, lawScore } from "./search.ts";
import { byDate, inPlace, lawPlace, type LawEntry, nationwideFor } from "./shape.ts";
import { daysBetween, forEveryone } from "./state.ts";

export interface LawReading {
  today: string;
  index: RegisterIndex;
  coverage: readonly LawCoverage[];
  entries: readonly LawEntry[];
}
type Body<T> = Omit<T, "content_version" | "generated_at" | "as_of">;
type Filter = { jurisdiction?: string | undefined; theme?: LawCard["themes"][number] | undefined };

const onTheme = (entry: LawEntry, theme: Filter["theme"]) => !theme || entry.listed.themes.includes(theme);
/** 说的是哪里：只管一个项目的看项目在哪，哪怕是全国的部门批的。 */
const placeOf = ({ listed }: LawEntry) => listed.project?.place ?? listed.place;
const matching = (entry: LawEntry, q: Filter) => inPlace(placeOf(entry), q.jurisdiction) && onTheme(entry, q.theme);
/** 管着选中那个省的全国规定。只管一个项目的不算：圣胡安的铜矿获批，不是胡胡伊的规定。 */
const nationwide = (entry: LawEntry, q: Filter) => !entry.listed.project && nationwideFor(entry.listed.place, q.jurisdiction) && onTheme(entry, q.theme);
const cardOf = (entry: LawEntry): LawCard => ({ ...entry.listed, changes: entry.changes.slice(0, 6), changes_total: entry.changes.length });
const importance = (entry: LawEntry) => entry.listed.importance ?? 0;
const byId = (a: LawEntry, b: LawEntry) => (a.listed.id < b.listed.id ? -1 : 1);
const newest = (a: string | null | undefined, b: string | null | undefined) => ((a ?? "") > (b ?? "") ? -1 : (a ?? "") < (b ?? "") ? 1 : 0);
/** 先看重要度，再看新旧。 */
const byImportance = (a: LawEntry, b: LawEntry) => importance(b) - importance(a) || newest(a.listed.event?.date, b.listed.event?.date) || byId(a, b);

/** 选中的一份没有也列出来，读者才看得到自己选了什么。 */
function counted<T extends string>(values: readonly T[], chosen: T | undefined): Map<T, number> {
  const counts = new Map<T, number>(chosen ? [[chosen, 0]] : []);
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}
const most = <T>([a, x]: [T, number], [b, y]: [T, number]) => y - x || (a < b ? -1 : 1);
/** 国家的数带上它的省；份数多的国家在前，省跟在自己的国家后面。 */
function placesOf(places: readonly LawPlace[], chosen: string | undefined): V3LawDocuments["places"] {
  const counts = counted(
    places.flatMap(({ code, parent }) => (parent ? [code, parent.code] : [code])),
    chosen,
  );
  const country = (code: string) => lawPlace(code).parent?.code;
  for (const code of [...counts.keys()]) if (country(code) && !counts.has(country(code)!)) counts.set(country(code)!, 0);
  const rows = [...counts].sort(most);
  return rows
    .filter(([code]) => !country(code))
    .flatMap((row) => [row, ...rows.filter(([code]) => country(code) === row[0])])
    .map(([code, count]) => ({ place: lawPlace(code), count }));
}
const themesOf = (entries: readonly LawEntry[], chosen: Filter["theme"]): V3LawDocuments["themes"] =>
  [
    ...counted(
      entries.flatMap(({ listed }) => listed.themes),
      chosen,
    ),
  ]
    .sort(most)
    .map(([theme, count]) => ({ theme, count }));

/** 查到哪天：选了一个省，也给它所在国家的。 */
function coverageOf(reading: LawReading, code: string | undefined): V3LawChanges["coverage"] {
  const chosen = code ? lawPlace(code) : null;
  return reading.coverage
    .map((row) => ({ place: lawPlace(row.place), until: row.until, how: row.how }))
    .filter(({ place }) => !chosen || inPlace(place, chosen.code) || place.code === chosen.parent?.code);
}

/** 离今天最近的一个日子差几天：公布、开始施行，或者还没截止的征求意见。 */
function distance({ listed }: LawEntry, today: string): number {
  const days = [listed.published, listed.effective].flatMap((day) => (day ? [Math.abs(daysBetween(today, day))] : []));
  if (listed.comment_until && listed.comment_until >= today) days.push(daysBetween(today, listed.comment_until));
  return Math.min(...days, Number.POSITIVE_INFINITY);
}
const OVER: readonly LawCard["status"][] = ["repealed", "expired", "final_published"];
/** 最近最要紧的一件：先看最近这些天，没有再放宽到 90 天、一年；一样重要的，说得清“原来怎样”的在前，再看离今天多近。 */
function leadOf(entries: readonly LawEntry[], today: string, days: number): LawEntry | null {
  const contrast = (entry: LawEntry) => Number(entry.changes.some((change) => change.before_state === "earlier"));
  for (const reach of [days, 90, 365]) {
    const near = entries.filter((entry) => entry.changes.length && !OVER.includes(entry.listed.status) && distance(entry, today) <= reach);
    if (near.length)
      return near.sort((a, b) => importance(b) - importance(a) || contrast(b) - contrast(a) || distance(a, today) - distance(b, today) || byId(a, b))[0]!;
  }
  return null;
}

export function changesView(reading: LawReading, q: z.infer<typeof LawChangesQuery>): Body<V3LawChanges> {
  const { today } = reading;
  const entries = reading.entries.filter((entry) => matching(entry, q));
  const lead = leadOf(entries, today, q.days);
  const from = addCalendarMonths(today, -q.months).slice(0, 7);
  /** 列在最近那张单子里，还是再往前的哪个月；都不列是 null。 */
  const placed = ({ listed: { event } }: LawEntry) => {
    if (!event || event.date > today) return null;
    if (daysBetween(event.date, today) < q.days) return "recent";
    const month = event.date.slice(0, 7);
    return q.months && month >= from ? month : null;
  };
  const shown = Map.groupBy(
    entries.filter((entry) => entry !== lead),
    placed,
  );
  const recent = shown.get("recent") ?? [];
  const inPeriod = reading.entries.filter((entry) => placed(entry) !== null);
  const above = Map.groupBy(
    inPeriod.filter((entry) => nationwide(entry, q)),
    (entry) => placed(entry) === "recent",
  );
  return {
    days: q.days,
    lead: lead && cardOf(lead),
    recent: recent.sort(byImportance).map(cardOf),
    earlier: [...shown]
      .flatMap(([month, items]) => (month && month !== "recent" ? [{ month, items: items.sort(byImportance).map(cardOf) }] : []))
      .sort((a, b) => newest(a.month, b.month)),
    nationwide: [
      ...(above.get(true) ?? []).sort(byImportance),
      ...(above.get(false) ?? []).sort((a, b) => newest(a.listed.event?.date, b.listed.event?.date) || byImportance(a, b)),
    ].map(cardOf),
    places: placesOf(inPeriod.filter((entry) => matching(entry, { theme: q.theme })).map(placeOf), q.jurisdiction),
    themes: themesOf(
      inPeriod.filter((entry) => matching(entry, { jurisdiction: q.jurisdiction })),
      q.theme,
    ),
    coverage: coverageOf(reading, q.jurisdiction),
  };
}

export function datesView(reading: LawReading, q: z.infer<typeof LawDatesQuery>): Body<V3LawDates> {
  const days = reading.entries
    .filter((entry) => matching(entry, q) || nationwide(entry, q))
    .sort(byImportance)
    .flatMap((entry) => entry.days)
    // 附条件的日子只在它自己那一页写，条件写在旁边。
    .filter((day) => day.condition === null && (q.projects === "true" || forEveryone(day)))
    .sort(byDate);
  return { items: days.slice(0, q.limit), total: days.length };
}

function setCard(reading: LawReading, id: string): LawSetCard {
  const { index, today, entries } = reading;
  const set = index.sets.get(id)!;
  const documents = entries.filter((entry) => entry.listed.sets.some((s) => s.id === id));
  return {
    ...setRef(set),
    place: lawPlace(set.place),
    summary: set.summary,
    facts: setFacts(set, index, today),
    last_changed: changedOn(set, index).findLast(({ date }) => date <= today)?.date ?? null,
    changed_months: changedMonths(set, index, today),
    documents: documents.length,
    rules: set.groups.reduce((sum, group) => sum + group.rules.length, 0),
    consultations: documents.filter((entry) => entry.listed.status === "consultation").length,
  };
}

/** 搜到的规定最多给这么多条；一共几条另外写明。 */
const MATCHES_GIVEN = 60;
export function ruleSetsView(reading: LawReading, q: z.infer<typeof LawRuleSetsQuery>): Body<V3LawRuleSets> {
  const { index, today } = reading;
  const all = [...index.sets.values()];
  const sets = all.filter((set) => inPlace(lawPlace(set.place), q.jurisdiction));
  const above = all.filter((set) => nationwideFor(lawPlace(set.place), q.jurisdiction));
  const quick = ({ set, rule }: RuleHistory) => set.facts.includes(rule.id);
  const found = q.q
    ? [...index.rules.values()]
        .filter((history) => (sets.includes(history.set) || above.includes(history.set)) && history.steps.length)
        .map((history) => {
          const at = stepOn(history, today);
          const step = history.steps[at ?? 0]!,
            coming = at === null ? undefined : history.steps[at + 1];
          const { set, rule } = history;
          const group = set.groups.find((g) => g.rules.includes(rule))!;
          const text = [
            [fullName(rule), rule.item, ...(rule.words ?? [])],
            [group.title, set.name, set.name_en, step.change.now, coming?.change.now],
            [rule.about, step.change.note, step.change.quote, ...[step, coming].map((one) => one && documentRef(one.document, index).label)],
          ].map((parts) => foldLaw(parts.filter(Boolean).join(" ")));
          return { history, step, score: lawScore(text, q.q!) };
        })
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score || Number(quick(b.history)) - Number(quick(a.history)))
    : null;
  const matches =
    found?.slice(0, MATCHES_GIVEN).map(({ history, step }) => ({
      set: setRef(history.set),
      place: lawPlace(history.set.place),
      ...ruleFact(history, today),
      item: fullName(history.rule),
      document: documentRef(step.document, index),
    })) ?? null;
  const places = placesOf(
    all.map((set) => lawPlace(set.place)),
    q.jurisdiction,
  );
  return {
    items: sets.map((set) => setCard(reading, set.id)),
    nationwide: above.map((set) => setCard(reading, set.id)),
    matches,
    matches_total: found?.length ?? null,
    places,
    coverage: coverageOf(reading, q.jurisdiction),
  };
}

/** 一套规定在 on 这一天的样子；没有这套规定是 null。 */
export function ruleSetView(reading: LawReading, id: string, on: string = reading.today): Body<V3LawRuleSet> | null {
  const { index, entries } = reading;
  const set = index.sets.get(id);
  if (!set) return null;
  const documents = entries.filter((entry) => entry.listed.sets.some((s) => s.id === id));
  const done = new Set(documents.filter((entry) => entry.listed.status === "final_published").map((entry) => entry.listed.id));
  const step = (one: Step) => lawStep(one, index);
  return {
    on,
    set: { ...setRef(set), place: lawPlace(set.place), summary: set.summary },
    groups: set.groups.map((group) => ({
      title: group.title,
      title_en: group.title_en,
      rules: group.rules.map((rule) => {
        const history = index.rules.get(rule.id)!;
        return {
          id: rule.id,
          item: rule.item,
          about: rule.about ?? null,
          steps: history.steps.map(step),
          at: stepOn(history, on),
          // 正式规定出来以后，前面的征求意见稿就不再算“打算怎么写”。
          proposed: history.proposed
            .filter((draft) => !done.has(draft.document.id) && !history.steps.some((later) => later.document.dates.published > draft.on))
            .map(step),
          local: history.local
            .filter(({ document }) => !((index.ended.get(document.id)?.on ?? "9999") <= on || (document.dates.expires ?? "9999") < on))
            .map(step),
        };
      }),
    })),
    changed_on: changedOn(set, index),
    documents: documents.sort((a, b) => newest(a.listed.published, b.listed.published) || byId(a, b)).map((entry) => entry.listed),
    dates: documents
      // 底账的日子写明了是什么事；库里新来的只写“开始施行”，前面加上是哪份文件。
      .flatMap(({ listed, days }) =>
        listed.basis === "register" ? days : days.map((day) => (day.who ? day : { ...day, what: `${day.document.label}：${day.what}` })),
      )
      .filter(forEveryone)
      .sort(byDate),
  };
}

export function documentsView(reading: LawReading, q: z.infer<typeof LawDocumentsQuery>): Body<V3LawDocuments> {
  const score = new Map<LawEntry, number>();
  const texts = q.q
    ? reading.entries.filter((entry) => {
        score.set(entry, lawScore(entry.text, q.q!));
        return score.get(entry)! > 0;
      })
    : reading.entries;
  const inMonths = ({ listed: { published } }: LawEntry) =>
    (!q.month || !!published?.startsWith(q.month)) && (!q.before || (!!published && published < q.before));
  /** 除了 except 这一项，其余的条件都算。 */
  const under = (except?: "place" | "theme" | "status" | "months") =>
    texts.filter(
      (entry) =>
        matching(entry, { jurisdiction: except === "place" ? undefined : q.jurisdiction, theme: except === "theme" ? undefined : q.theme }) &&
        (except === "status" || !q.status || entry.listed.status === q.status) &&
        (except === "months" || inMonths(entry)),
    );
  const items = under().sort((a, b) => (score.get(b) ?? 0) - (score.get(a) ?? 0) || newest(a.listed.published, b.listed.published) || byImportance(a, b));
  const months = counted(
    under("months").flatMap(({ listed }) => listed.published?.slice(0, 7) ?? []),
    undefined,
  );
  const start = (q.page - 1) * q.page_size;
  return {
    items: items.slice(start, start + q.page_size).map((entry) => entry.listed),
    total: items.length,
    page: q.page,
    page_size: q.page_size,
    has_more: start + q.page_size < items.length,
    months: [...months].map(([month, count]) => ({ month, count })).sort((a, b) => newest(b.month, a.month)),
    places: placesOf(under("place").map(placeOf), q.jurisdiction),
    themes: themesOf(under("theme"), q.theme),
    statuses: [
      ...counted(
        under("status").map((entry) => entry.listed.status),
        q.status,
      ),
    ]
      .sort(most)
      .map(([status, count]) => ({ status, count })),
    coverage: coverageOf(reading, q.jurisdiction),
  };
}
