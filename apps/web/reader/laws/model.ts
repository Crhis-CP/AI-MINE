// What the law pages work out from the answers (TASK-1071). Pure functions, so tests can hold them to real documents;
// what is in force, what came of a rule and which days are ahead is the API's to say (modules/policy/backend/laws).
import type { LawChange, LawDay, LawDuty, LawListed, LawPlace, LawRuleState, LawStatus, LawStep, V3LawBrief, V3LawRuleSet } from "@amp/contracts/http/laws";
import { addDays } from "@amp/contracts/time";
import { dayLabel, type StatedNext } from "../lib/dates.ts";
import { plain } from "../lib/held.ts";
import type { LawWords } from "./words.ts";

/** One document as its page gets it: the answer without its stamp, so the same document renders the same page. */
export type Brief = Omit<V3LawBrief, "content_version" | "generated_at">;
export type RuleSet = Omit<V3LawRuleSet, "content_version" | "generated_at">;

/** "阿根廷 萨尔塔省", "Salta, Argentina". */
export function placeName({ label, label_en, parent }: LawPlace, english: boolean): string {
  if (english) return parent ? `${label_en}, ${parent.label_en}` : label_en;
  return parent ? `${parent.label} ${label}` : label;
}

const DRAFTS: readonly LawStatus[] = ["consultation", "consultation_closed", "draft", "final_published"];
export const isDraft = (status: LawStatus): boolean => DRAFTS.includes(status);
/** Whether the page has a word on how to comment: while comments are taken, or a draft may still be taking them. */
export const takesComments = ({ status, comment_until, comment_how }: Pick<Brief, "status" | "comment_until" | "comment_how">): boolean =>
  (status === "consultation" || status === "draft") && !!(comment_until || comment_how);

/** How a state is drawn: what holds now is a gold bead, what is still to come a gold ring, what is over a grey one. */
export function standing(status: LawStatus): "now" | "coming" | "over" {
  if (status === "in_force" || status === "one_project") return "now";
  return status === "not_in_force" || (isDraft(status) && status !== "final_published") ? "coming" : "over";
}

/** What the first block tells: what a draft would change, what a document changed, or what it laid down. */
export type Block = "proposed" | "changed" | "laidDown";
export function blockOf({ status, changes }: Pick<Brief, "status" | "changes">): Block {
  if (isDraft(status)) return "proposed";
  return changes.some((change) => change.before_state === "earlier" || change.change === "removed") ? "changed" : "laidDown";
}

/** The rows of the first block: rules rewritten without a change are only counted beside others that did change. */
export function rowsOf(brief: Pick<Brief, "status" | "changes">): { block: Block; rows: LawChange[]; restated: LawChange[] } {
  const block = blockOf(brief);
  if (block === "laidDown") return { block, rows: brief.changes, restated: [] };
  const restated = brief.changes.filter((change) => change.change === "restated");
  const rows = brief.changes.filter((change) => change.change !== "restated");
  return rows.length ? { block, rows, restated } : { block, rows: brief.changes, restated: [] };
}

/** Whether some earlier text is missing from a table that shows the others. */
export const hasUnseen = (rows: readonly LawChange[]): boolean => rows.some((row) => row.before_state === "unknown");

const DEADLINES: readonly LawDay["kind"][] = ["comment", "apply", "comply", "file", "pay", "invest"];
/** Its own words already say that it is the last day: “……的最后一天”, “……截止”. */
const SAYS_LAST = /(?:截止日?|最后一天|期限)$/;
/** The official words name the day as “3月31日前”; other deadlines run through the day itself. */
const SAYS_BEFORE = /[日底]前/;

/** Whose day it is and what for; its own words may say so already. */
export const dayText = ({ who, what }: Pick<LawDay, "who" | "what">): string => (who && !what.includes(who) ? `${who}：${what}` : what);

/** The days a document sets, as the shared list of days ahead takes them (parts/dates.tsx). */
export function daysAhead(dates: readonly LawDay[], today: string, words: Pick<LawWords, "yearly">): StatedNext[] {
  return dates.map(({ date, kind, who, what, every, condition, derived, quote }) => {
    const label = dayLabel(date, today, false);
    const last = DEADLINES.includes(kind) && !SAYS_LAST.test(what);
    return {
      what: `${dayText({ who, what })}${every ? words.yearly : ""}${condition ? `（条件：${condition}）` : ""}`,
      when: !last ? label : SAYS_BEFORE.test(quote ?? "") ? `${label}前` : `最迟${label}`,
      day: { start: date, end: null, by: false },
      note: derived,
    };
  });
}

/** The comment deadline stands in a card of its own, and a project's last day to invest in the project's. */
export function otherDates({ dates, comment_until, project }: Pick<Brief, "dates" | "comment_until" | "project">): LawDay[] {
  return dates.filter(({ kind, date }) => !(kind === "comment" && date === comment_until) && !(kind === "invest" && date === project?.invest_by));
}

/** The one day all its rules begin to apply, where that is later than the day it took effect: next year's fees. */
export function rulesBegin({ changes, effective }: Pick<Brief, "changes" | "effective">): string | null {
  const [first, ...others] = new Set(changes.map(({ from }) => from));
  return first && !others.length && first !== effective ? first : null;
}

/** Whole numbers, words, and Chinese from one mark to the next: what the eye takes in at once. */
const PIECES = /\d+(?:[.,]\d+)*%?|\p{Script=Latin}+|\p{Script=Han}+|./gsu;
const isWord = (piece: string) => /[\d\p{Script=Latin}\p{Script=Han}]/u.test(piece);
/** A long number is one thing to read, not eight. */
const weight = (piece: string) => (/^\p{Script=Han}/u.test(piece) ? piece.length : 2);
/** With less than this share of its words kept, or new ones in more places than this, it is another wording. */
const KEPT_SHARE = 0.4,
  NEW_PLACES = 3;
export interface WordingPart {
  text: string;
  fresh: boolean;
}
/** A wording in parts, those that `before` did not have marked; in one part where the two have little in common. */
export function changedWords(before: string, now: string): WordingPart[] {
  const pieces = now.match(PIECES) ?? [],
    words = pieces.filter(isWord),
    old = (before.match(PIECES) ?? []).filter(isWord);
  // How much the two share, in order, from the old word i and the new word j on.
  const shared = Array.from({ length: old.length + 1 }, () => new Array<number>(words.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = words.length - 1; j >= 0; j--)
      shared[i]![j] = old[i] === words[j] ? shared[i + 1]![j + 1]! + weight(words[j]!) : Math.max(shared[i + 1]![j]!, shared[i]![j + 1]!);
  const kept = new Set<number>();
  for (let i = 0, j = 0; i < old.length && j < words.length; ) {
    if (old[i] === words[j]) {
      kept.add(j);
      i++;
      j++;
    } else if (shared[i + 1]![j]! >= shared[i]![j + 1]!) i++;
    else j++;
  }
  const parts: WordingPart[] = [];
  const put = (text: string, fresh: boolean) => {
    const last = parts.at(-1);
    if (last?.fresh === fresh) last.text += text;
    else if (text) parts.push({ text, fresh });
  };
  let between = "",
    word = 0;
  for (const piece of pieces) {
    if (!isWord(piece)) {
      between += piece;
      continue;
    }
    const fresh = !kept.has(word++);
    // What stands between two new words is new with them.
    put(between, fresh && parts.at(-1)?.fresh === true);
    put(piece, fresh);
    between = "";
  }
  put(between, false);
  const all = words.reduce((sum, piece) => sum + weight(piece), 0);
  const same = shared[0]![0]! >= all * KEPT_SHARE && parts.filter(({ fresh }) => fresh).length <= NEW_PLACES;
  return same ? parts : [{ text: now, fresh: false }];
}

const trimmed = (value: number, digits: number) => String(Number(value.toFixed(digits)));
/** "22.99 亿美元", "US$2.3 billion". */
export function dollars(amount: number, english: boolean): string {
  if (english) return amount >= 1e9 ? `US$${trimmed(amount / 1e9, 2)} billion` : `US$${trimmed(amount / 1e6, 0)} million`;
  return amount >= 1e8 ? `${trimmed(amount / 1e8, 2)} 亿美元` : `${trimmed(amount / 1e4, 0)} 万美元`;
}

export const isDate = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text);

/** What a number counts, as far as a short word says it: "60%", "2 亿美元", "6 个", "第 1 年". */
const COUNTED = "%|倍|分|年|个月|个工作日|工作日|个|月|日|天|次|期|条|处|份|家|种|类|部|页|项|平方公里|公里|公顷|立方米|米|吨|美元|比索|元";

/**
 * Which part of the page has a day or a figure we worked out, so that a reader can tell which one is meant: a rule, in
 * its own words, or a block by its name; and the figure as it stands there, with what it counts. Null where the page
 * does not show it.
 */
export function usedIn(brief: Omit<Brief, "derived">, value: string, words: LawWords): { text: string; content: boolean; figure: string } | null {
  const { effective, expires, comment_until, comment_how, changes, duties, dates, project, why, open, headline, summary } = brief;
  const number = plain(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const figure = new RegExp(`(?:第\\s?)?(?<![\\d.,])${number}(?!\\d|[.,]\\d)(?:\\s?(?:[万亿]+(?:${COUNTED})?|${COUNTED}))?`);
  const says = (...texts: ReadonlyArray<string | null | undefined>): string | undefined => {
    for (const text of texts) {
      const found = text && figure.exec(plain(text));
      if (found) return found[0];
    }
    return undefined;
  };
  for (const { from, item, now, before, note } of value === effective ? [] : changes) {
    const said = from === value ? value : says(item, now, before, note);
    if (said) return { text: item, content: true, figure: said };
  }
  const blocks: Array<[here: string | false | undefined, name: string]> = [
    [value === effective && value, words.effectiveOn],
    [value === expires && value, words.expiresOn],
    [value === project?.invest_by && value, words.investBy],
    [value === comment_until ? value : says(comment_how), words.comment],
    [
      duties.some(({ when }) => when === value) ? value : says(...duties.flatMap((duty) => [duty.action, duty.when, duty.otherwise, duty.condition])),
      words.duties,
    ],
    [dates.some(({ date }) => date === value) ? value : says(...dates.map(({ what }) => what)), words.next],
    [says(why?.text), words.why],
    [says(...open), words.open],
    [says(headline), words.usedIn.headline],
    [says(summary), words.usedIn.summary],
  ];
  const block = blocks.find(([here]) => here);
  return block ? { text: block[1], content: false, figure: String(block[0]) } : null;
}

/** "必须向主管部门报告", with a space where the two are in different languages. */
export function dutyText({ modality, action }: Pick<LawDuty, "modality" | "action">, words: LawWords, english: boolean): { lead: string; action: string } {
  return { lead: modality ? `${words.modality[modality]}${english ? " " : ""}` : "", action };
}

/** The last twelve months, oldest first, with whether each saw a change. */
export function lastTwelveMonths(changed: readonly string[], today: string): Array<{ month: string; changed: boolean }> {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, i) => {
    const at = new Date(Date.UTC(year, month - 1 - (11 - i), 1)).toISOString().slice(0, 7);
    return { month: at, changed: changed.includes(at) };
  });
}

/** The document in plain text, for a chat or a note. */
export function briefOutline(
  brief: Brief,
  words: LawWords,
  url: string,
  view: { day: (date: string) => string; place: (place: LawPlace) => string; english: boolean },
): string {
  const { rows } = rowsOf(brief);
  const facts = [
    words.status[brief.status],
    view.place(brief.place),
    brief.label,
    brief.published ? words.published(view.day(brief.published)) : null,
    brief.status === "consultation" && brief.comment_until ? words.commentBy(view.day(brief.comment_until)) : null,
  ].filter((fact) => fact !== null);
  const changed = rows.map(({ item, before, before_state, now, change, from }, i) => {
    const was = before_state === "earlier" && before ? `${before} ${words.brief.from} ` : "";
    return `${i + 1}. ${item}${words.colon}${was}${now ?? (change === "removed" ? words.change.removed : "")}${from ? words.aside(words.from(view.day(from))) : ""}`;
  });
  const duties = brief.duties.map((duty) => {
    const { lead, action } = dutyText(duty, words, view.english);
    return `· ${duty.who}${words.colon}${lead}${action}${duty.when ? `${words.comma}${duty.when}` : ""}`;
  });
  return [
    brief.headline,
    facts.join(" · "),
    brief.summary,
    changed.length ? `\n${words[blockOf(brief)]}\n${changed.join("\n")}` : null,
    duties.length ? `\n${words.duties}\n${duties.join("\n")}` : null,
    `\n${words.original}${words.colon}${brief.url}`,
    url,
    brief.basis === "automatic" ? words.brief.ai : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

// ---- A set of rules -------------------------------------------------------------------------------------------------

/** A place on a set's row of days: a day it changed, or today. `x` is its share of the row's width. */
export interface AxisPlace {
  date: string;
  /** How many rules changed that day; none did on a today of its own. */
  rules: number;
  today: boolean;
  x: number;
}
/** Days stand side by side however far apart they are, a new year a little further: most changes of thirty years can be of the last two. */
const YEAR_GAP = 1.7;
const AXIS_MARGIN = 0.035;
export function axisPlaces(changed: readonly { date: string; rules: number }[], today: string): AxisPlace[] {
  const days = changed.some(({ date }) => date === today) ? [...changed] : [...changed, { date: today, rules: 0 }].sort((a, b) => a.date.localeCompare(b.date));
  let at = 0;
  const steps = days.map(({ date }, i) => {
    if (i) at += date.slice(0, 4) === days[i - 1]!.date.slice(0, 4) ? 1 : YEAR_GAP;
    return at;
  });
  return days.map((day, i) => ({ ...day, today: day.date === today, x: AXIS_MARGIN + ((1 - 2 * AXIS_MARGIN) * steps[i]!) / (at || 1) }));
}

/** The place whose rules hold on a day: the last one not after it. */
export function placeOn(places: readonly AxisPlace[], day: string): number {
  return places.findLastIndex(({ date }) => date <= day);
}

export interface AxisLabel {
  /** The place it stands under. */
  place: number;
  text: string;
  /** Roughly how wide it is set, in pixels. */
  wide: number;
  /** Whether there is room for it on a phone, and on a wide screen. */
  phone: boolean;
  desk: boolean;
}
/** The row's width inside its card on a narrow phone and on a small desktop. */
const ROW = { phone: 290, desk: 600 };
const LABEL_GAP = 4;
/**
 * The words under the row: the day being read and today first, then the years from the last, as many as fit side by side.
 * Settled here for both widths, so that the server's page needs no second look at the screen. Each stands centred under
 * its place and never over the row's edge.
 */
export function axisLabels(places: readonly AxisPlace[], read: number, name: (place: AxisPlace) => string): AxisLabel[] {
  const today = places.findIndex((place) => place.today);
  const years = places.flatMap(({ date }, i) => (i === 0 || date.slice(0, 4) !== places[i - 1]!.date.slice(0, 4) ? [i] : [])).reverse();
  const labels = [...new Set([read, today, ...years])].map((place) => {
    const text = place === read || place === today ? name(places[place]!) : places[place]!.date.slice(0, 4);
    return { place, text, wide: Math.ceil([...plain(text)].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e80 ? 13 : 7.7), 0)) };
  });
  const fitting = (width: number) => {
    const taken: Array<[left: number, right: number]> = [];
    return labels.map(({ place, wide }) => {
      const middle = Math.max(wide / 2, Math.min(width - wide / 2, places[place]!.x * width));
      const [left, right] = [middle - wide / 2, middle + wide / 2];
      const fits = taken.every(([from, to]) => right + LABEL_GAP <= from || left >= to + LABEL_GAP);
      if (fits) taken.push([left, right]);
      return fits;
    });
  };
  const phone = fitting(ROW.phone),
    desk = fitting(ROW.desk);
  return labels.map((label, i) => ({ ...label, phone: phone[i]!, desk: desk[i]! })).filter((label) => label.phone || label.desk);
}

/** The step a rule was at on a day, -1 before its first. */
export const stepOn = (steps: readonly LawStep[], day: string): number => steps.findLastIndex(({ on }) => on <= day);

/** Since which step a rule has read as it does: rewritten word for word, it keeps the day it really changed. */
export function sinceStep(steps: readonly LawStep[], at: number): LawStep | null {
  let i = at;
  while (i > 0 && steps[i]!.change === "restated") i--;
  return steps[i] ?? null;
}

const yearBefore = (day: string) => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;

/** The day a wording ran out with its document's term, once it has; nothing newer has been found in its place. */
export const lapsedOn = (until: string | null, day: string): string | null => (until !== null && until < day ? until : null);

/** What the provinces have of their own for a rule on a day. */
export const localOn = (local: readonly LawStep[], day: string): LawStep[] => local.filter(({ on, until }) => on <= day && !lapsedOn(until, day));

/**
 * From when to when the rules read as they do on a day. Between two days of the row a province's own may begin, or a
 * document's term run out with nothing in its place. `to` is null where no change is known to follow: that a term ends
 * years from now says nothing of what the rules will be until then.
 */
export function standingOn(groups: RuleSet["groups"], day: string, today: string): { from: string; to: string | null } {
  const runs = groups.flatMap(({ rules }) => rules).flatMap(({ steps, local }) => [steps, ...local.map((own) => [own])]);
  const begun = runs.flat().map(({ on }) => on);
  const ended = runs.flatMap((run) => run.flatMap(({ until }, i) => (until === null || (run[i + 1] && run[i + 1]!.on <= until) ? [] : [addDays(until, 1)])));
  const turns = [...begun, ...ended].sort();
  const next = turns.find((turn) => turn > day);
  return {
    from: turns.findLast((turn) => turn <= day) ?? day,
    to: next && (next <= today || begun.includes(next)) ? addDays(next, -1) : null,
  };
}

/** What a rule was on a day. */
export interface RuleOn {
  /** The step in force, with its document and its official words; null where there was none, or none was found. */
  step: LawStep | null;
  now: string | null;
  /** Why there is nothing to read: it began later, it is not in the documents we have, or a draft says there is none. */
  missing: "not_yet" | "unseen" | "none" | "removed" | null;
  /** The day the wording ran out: it is the last one known, and not the rule any more. */
  lapsed: string | null;
  /** The last real change up to that day, and whether it is news: made on the day read, or in the year up to today. */
  since: LawStep | null;
  fresh: boolean;
  /** Announced and not begun yet; only from today on, for on an earlier day it is what the row of days shows. */
  next: LawStep | null;
}
export function ruleOn({ steps, proposed }: Pick<LawRuleState, "steps" | "proposed">, day: string, today: string): RuleOn {
  const at = stepOn(steps, day);
  const next = day >= today ? (steps[at + 1] ?? null) : null;
  if (at >= 0) {
    const step = steps[at]!,
      since = sinceStep(steps, at);
    const lapsed = lapsedOn(step.until, day);
    const fresh = !lapsed && since !== null && since.change !== "restated" && (day === today ? since.on > yearBefore(today) : since.on === day);
    return { step, now: step.now, missing: step.now === null ? "removed" : null, lapsed, since, fresh, next };
  }
  // Before the first step we have: its own earlier text, where the document gave one.
  const first = steps[0] ?? (day >= today ? proposed[0] : undefined);
  const now = first?.before_state === "earlier" ? first.before : null;
  const missing = now !== null ? null : first?.before_state === "none" ? (steps.length ? "not_yet" : "none") : first || day < today ? "unseen" : null;
  return { step: null, now, missing, lapsed: null, since: null, fresh: false, next };
}

type LawProject = NonNullable<LawListed["project"]>;
type SetDocuments = readonly LawListed[];
/** The documents about everyone, newest first; those about one project stand under the project. */
export const generalDocuments = (documents: SetDocuments): LawListed[] => documents.filter(({ project }) => project === null);

export interface ApprovedProject {
  name: string;
  /** The decision that let it in, or the earliest one there is. */
  document: LawListed;
  project: LawProject;
}
/** The projects a set's documents are about, the largest investment first; each once, however many decisions it has. */
export function projectsOf(documents: SetDocuments): ApprovedProject[] {
  const byName = new Map<string, Array<LawListed & { project: LawProject }>>();
  for (const document of documents) {
    if (document.project) byName.set(document.project.name, [...(byName.get(document.project.name) ?? []), { ...document, project: document.project }]);
  }
  return [...byName]
    .map(([name, all]) => {
      const first = all.findLast(({ project }) => project.joined !== null || project.amount_usd !== null) ?? all.at(-1)!;
      return { name, document: first, project: first.project };
    })
    .sort((a, b) => (b.project.amount_usd ?? 0) - (a.project.amount_usd ?? 0));
}

/** The rules as they stood on a day, in plain text, for a chat or a note. */
export function setOutline(
  { set, groups, as_of }: RuleSet,
  on: string,
  words: LawWords,
  url: string,
  view: { date: (date: string) => string; place: (place: LawPlace) => string; english: boolean },
): string {
  const source = ({ document, clause }: LawStep) => [document.label, clause].filter(Boolean).join(" ");
  const lines = groups.flatMap(({ title, title_en, rules }) => {
    const said = rules.flatMap((rule) => {
      const { now, step, lapsed, next } = ruleOn(rule, on, as_of);
      const aside = [step && source(step), lapsed && words.lapsed(view.date(lapsed))].filter(Boolean).join(" · ");
      const coming = next ? `${words.stop}${words.from(view.date(next.on))} ${next.now ?? words.missingRule.removed}` : "";
      const local = localOn(rule.local, on).map((own) => `  ${view.place({ ...own.place, parent: null })}${words.colon}${own.now}${words.aside(source(own))}`);
      if (now === null) return local.length ? [`· ${rule.item}`, ...local] : [];
      return [`· ${rule.item}${words.colon}${now}${aside && words.aside(aside)}${coming}`, ...local];
    });
    return said.length ? [`\n${view.english ? title_en : title}`, ...said] : [];
  });
  return [
    view.english ? set.name_en : set.name,
    [view.place(set.place), (on > as_of ? words.rulesFrom : words.rulesOn)(view.date(on))].join(" · "),
    set.summary,
    ...lines,
    `\n${url}`,
  ].join("\n");
}
