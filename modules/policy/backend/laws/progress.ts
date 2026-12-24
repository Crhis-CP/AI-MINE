/**
 * 追踪用：一份文件、一套规定走过哪几步，接下来哪天要紧。和 /stories 同一个样子，追踪的看板不用分两套。
 * 每一步的编号固定不变：读者上次看到哪一步由浏览器自己记着，排在它前面的就是新的。
 * 补进来的旧文件排在它自己的日子上，浏览器看“什么时候能在这里看到”认出它是新来的。
 */
import type { LawDocument, LawSet } from "@amp/industry/laws";
import type { LawProgress } from "@amp/contracts/http/laws";
import { beijingMidnight } from "@amp/contracts/time";
import type { Laws } from "./combine.ts";
import { documentRef, itemOf, neighbours } from "./from-register.ts";
import { laterStep, type RegisterIndex } from "./register.ts";
import { lawPlace, type LawEntry } from "./shape.ts";
import { dayLine, daysBetween, forEveryone } from "./state.ts";

/** 发生的一步；since 是我们哪天才有它的，比发生的日子晚才算数；document 是带来它的那份文件。 */
interface Happening {
  id: string;
  title: string;
  day: string;
  since: string | null;
  document: string | null;
}
const LISTED = 12;
const dayText = (day: string) => `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`;
const names = (items: readonly string[]) => `${items.slice(0, 3).join("、")}${items.length > 3 ? `等 ${items.length} 条` : ""}`;
/** 以数字结尾的叫法，后面接字时空一格。 */
const spaced = (label: string) => (/[\w)]$/.test(label) ? `${label} ` : label);
/** 公布以后隔了一周以上才开始，才单算一步；第二天就施行的，公布那一步已经说到了。 */
const waited = (published: string | null, day: string | null) => !published || (day !== null && daysBetween(published, day) > 7);

/** 一份文件自己走过的：公布、开始施行、某几条单独开始执行、征求意见截止、有效期满。 */
function ownSteps(entry: LawEntry, index: RegisterIndex, today: string): Happening[] {
  const { kind, published, effective, comment_until, expires, ended } = entry.times;
  const { since } = entry;
  const steps: Happening[] = [];
  const add = (id: string, title: string, day: string | null, over = false) => {
    if (day && (over ? day < today : day <= today)) steps.push({ id, title, day, since, document: null });
  };
  add("published", kind === "draft" ? "公布征求意见稿" : "公布", published);
  if (waited(published, effective)) add("effective", "开始施行", effective);
  const apart = (index.steps.get(entry.listed.id) ?? []).filter((step) => kind !== "draft" && step.on !== effective && waited(published, step.on));
  for (const [day, own] of Map.groupBy(apart, (step) => step.on)) add(`from_${day}`, `${names(own.map(itemOf))}开始执行`, day);
  add("closed", "征求意见截止", comment_until, true);
  if (!ended || (expires && expires < ended)) add("expired", "有效期满", expires, true);
  return steps.length ? steps : [{ id: "listed", title: "收进本站", day: since ?? today, since, document: null }];
}

/** 别的文件对它做的：废止、改了几条、出了正式文件、又有新的征求意见稿、同一个项目又有一份。 */
function laterSteps(document: LawDocument, index: RegisterIndex, today: string): Happening[] {
  const end = index.ended.get(document.id);
  return [...neighbours(document, index)]
    .filter((other) => other.dates.published >= document.dates.published && other.dates.published <= today)
    .map((other) => {
      const { label, headline } = documentRef(other, index);
      const step = (id: string, title: string): Happening => ({
        id: `${id}_${other.id}`,
        title,
        day: other.dates.published,
        since: other.added ?? null,
        document: other.id,
      });
      if (end?.by === other) return step("repealed", `被${spaced(label)}废止${waited(other.dates.published, end.on) ? `，${dayText(end.on)}起` : ""}`);
      if (other.kind === "draft") return step("draft", `有了新的征求意见稿：${headline}`);
      if (document.kind === "draft") return step("final", `正式文件公布：${headline}`);
      const changed = index.steps.get(document.id)!.filter((own) => laterStep(own)?.document === other);
      return changed.length ? step("amended", `${spaced(label)}改了${names(changed.map(itemOf))}`) : step("followed", `${label}：${headline}`);
    });
}

/** 库里后来的文件对它做的：废止、改了几条、草案出了正式文件。 */
function newsSteps({ listed, times }: LawEntry, { byId, relations }: Laws): Happening[] {
  const { ended = null, amended = [], final = null } = relations.later.get(listed.id) ?? {};
  const step = (id: string, by: string, title: (label: string, other: LawEntry) => string): Happening[] => {
    const other = byId.get(by)!,
      { published } = other.times;
    return published ? [{ id: `${id}_${by}`, title: title(spaced(other.ref.label), other), day: published, since: other.since, document: by }] : [];
  };
  return [
    ...(ended
      ? step("repealed", ended.by, (label, other) =>
          times.ended ? `被${label}废止${waited(other.times.published, times.ended) ? `，${dayText(times.ended)}起` : ""}` : `可能被${label}废止，还没核实`,
        )
      : []),
    ...amended.flatMap(({ by, clause }) => step("amended", by, (label) => `${label}改了${clause ?? "它"}`)),
    ...(final ? step("final", final, (_, other) => `正式文件公布：${other.ref.headline}`) : []),
  ];
}

/** 一套规定走过的：属于它的每份文件的每一步。 */
const setSteps = (entries: readonly LawEntry[], index: RegisterIndex, today: string): Happening[] =>
  entries.flatMap((entry) =>
    ownSteps(entry, index, today).map((step) => ({
      ...step,
      id: `${step.id}_${entry.listed.id}`,
      title: `${entry.ref.label}：${step.id === "published" ? entry.ref.headline : step.title}`,
      document: entry.listed.id,
    })),
  );

type State = Pick<LawProgress, "latest" | "latest_at" | "next" | "development_count" | "developments" | "first_development">;
function stateOf(happenings: readonly Happening[], days: LawEntry["days"], summary: string | null): State {
  const seen = ({ day, since }: Happening) => (since && since > day ? since : day);
  const steps = happenings
    .toSorted((a, b) => (a.day === b.day ? (seen(a) === seen(b) ? (a.id < b.id ? -1 : 1) : seen(a) > seen(b) ? -1 : 1) : a.day > b.day ? -1 : 1))
    .map((step) => ({
      fact_id: step.id,
      title: step.title,
      day: step.day,
      first_public_at: beijingMidnight(seen(step)).toISOString(),
      document: step.document,
    }));
  return {
    latest: steps.length > 1 ? steps[0]!.title : summary,
    latest_at: steps[0]!.first_public_at,
    // 事由里已经写明是截止还是开始，日子前后不再加“前”；附条件的日子只在它自己那一页写。
    next: days
      .filter((day) => day.condition === null)
      .slice(0, LISTED)
      .map((day) => ({ what: dayLine(day), when: dayText(day.date), day: { start: day.date, end: null, by: false } })),
    development_count: steps.length,
    developments: steps.slice(0, LISTED),
    first_development: steps.length > LISTED ? steps.at(-1)! : null,
  };
}

function documentProgress(entry: LawEntry, laws: Laws): LawProgress {
  const { listed } = entry,
    { index, today } = laws.reading;
  const document = index.documents.get(listed.id);
  const steps = [...ownSteps(entry, index, today), ...(document ? laterSteps(document, index, today) : []), ...newsSteps(entry, laws)];
  return {
    id: listed.id,
    kind: "document",
    title: listed.headline,
    title_en: null,
    label: listed.label,
    place: listed.place,
    status: listed.status,
    original_changed: listed.original_changed,
    ...stateOf([...new Map(steps.map((step) => [step.id, step])).values()], entry.days, listed.summary),
  };
}

function setProgress(set: LawSet, { index, today, entries }: Laws["reading"]): LawProgress | null {
  const own = entries.filter((entry) => entry.listed.sets.some(({ id }) => id === set.id));
  if (!own.length) return null;
  const days = own.flatMap((entry) => entry.days.filter(forEveryone)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    id: set.id,
    kind: "rule_set",
    title: set.name,
    title_en: set.name_en,
    label: null,
    place: lawPlace(set.place),
    status: null,
    original_changed: own.some((entry) => entry.listed.original_changed),
    ...stateOf(setSteps(own, index, today), days, set.summary),
  };
}

/** 问哪些答哪些：文件和一套规定混着问；库里的编号并进底账的，答底账那一份并写进 moved。 */
export function progressView(laws: Laws, asked: readonly string[]) {
  const items = new Map<string, LawProgress>();
  const moved: { from: string; to: string }[] = [];
  const unavailable: string[] = [];
  for (const id of new Set(asked)) {
    const set = laws.reading.index.sets.get(id);
    const entry = laws.byId.get(id);
    const answer = set ? setProgress(set, laws.reading) : entry ? documentProgress(entry, laws) : null;
    if (!answer) unavailable.push(id);
    else {
      items.set(answer.id, answer);
      if (answer.id !== id) moved.push({ from: id, to: answer.id });
    }
  }
  return { items: [...items.values()], moved, unavailable_ids: unavailable };
}
