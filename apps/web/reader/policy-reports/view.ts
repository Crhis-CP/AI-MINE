// What a law report, a document's copies and a chain of documents come to for a reader, in the page's language: the
// names of places and kinds, days, and the set sentences the service writes in Chinese. It is made on the server, and by
// the browser for the parts it reads on by itself, so a page is not kept waiting for the tables this takes.
import type { schemas } from "@amp/contracts/http/public";
import { beijingDate, beijingTime } from "@amp/contracts/time";
import type { z } from "zod";
import { dateFormatFor } from "../../shared/format.ts";
import type { Locale } from "../i18n/locale.ts";
import { countryName } from "../lib/countries.ts";
import { lawReportWords } from "./words.ts";

type Report = z.infer<typeof schemas.PolicyReport>;
type History = z.infer<typeof schemas.PolicyHistoryPage>;
type Thread = z.infer<typeof schemas.PolicyThread>;
type Card = Thread["policies"][number];
type Time = Card["published_time"];
type Version = Report["groups"][number]["documents"][number]["versions"][number];
type Impact = NonNullable<Version["impacts"]>[number];
type Copy = History["items"][number];

/** The service's own sentences and labels, which come in Chinese. */
const ENGLISH: Record<string, string> = {
  "本报告引用当前可公开的文书版本；资料覆盖可能不完整，未收录不代表没有新法规。":
    "This report cites the document versions that are public now; coverage may be incomplete, and a missing document does not mean there is no new regulation.",
  "部分来源的所属国家或地区尚未确认。": "The country or region of some sources is not yet confirmed.",
  "按当前公开资格展示本期固定版本；来源撤回或许可变化会移除相应内容。":
    "Shows this issue's fixed versions as they may be shown now; a source withdrawal or permission change removes them.",
  政策脉络: "Policy thread",
  "仅按仍可核对的原文明示关系提供阅读导航；各文书的法律状态分别查看。":
    "Reading navigation from relations the originals state and can still be checked; see each document for its legal status.",
  修订: "Amends",
  勘误: "Corrects",
  废止: "Repeals",
  实施: "Implements",
  引用: "Cites",
  被原文明确引用: "Cited by an original",
};
const COUNTED = /^另有(\d+)份文书暂无法确定所属刊期。$/;
const TITLE = /^法规政策(周|月)报 · (.+)$/;

/** Codes in the reader's words; one that says nothing yet is left out. */
const KINDS: Record<string, readonly [zh: string, en: string]> = {
  law: ["法律", "Law"],
  regulation: ["法规", "Regulation"],
  amendment: ["修正", "Amendment"],
  draft: ["草案", "Draft"],
  notice: ["通知", "Notice"],
  guidance: ["指引", "Guidance"],
  treaty: ["条约", "Treaty"],
  judgment: ["裁决", "Ruling"],
};
const STAGES: typeof KINDS = {
  proposed: ["拟议", "Proposed"],
  consultation: ["征求意见", "Consultation"],
  adopted: ["已通过", "Adopted"],
  published: ["已公布", "Published"],
};
const CHANGES: typeof KINDS = {
  first_publication: ["首次公布", "First published"],
  substantive_change: ["内容有改动", "Changed"],
  correction: ["更正", "Corrected"],
  repeal: ["废止", "Repealed"],
  enforcement: ["开始执行", "In force"],
  registration_compilation: ["登记或汇编", "Registered or compiled"],
};
const LABELS: Record<Version["label"], readonly [zh: string, en: string]> = {
  period_change: ["期间内来源变化", "Source changed in the period"],
  source_date_unknown: ["来源日期尚未确认", "Source date not yet confirmed"],
  backfill: ["补录", "Added later"],
  interpretation_update: ["解读更新", "Interpretation updated"],
};
/** Stands where the interface asks for words and the document has none. */
const NOT_STATED = "原文未写明";

/** The local clock of a source's date column, which is no time of day. */
const MIDNIGHT = /^00:00(?::00(?:\.0+)?)?$/;
/** Times this site writes down itself are read on the Beijing calendar; a source's keep the date it gave. */
const OWN_TIMES = new Set(["site_public", "checked", "discovered"]);
/** How this site numbers the copies it keeps of a document that has no version of its own. */
const KEPT_COPY = /^(?:本站存档第 (\d+) 版|本站取得修订 (\d+)（法定版本标签未核实）)$/;
/** “DECRETO 719/26 - P1/3”: one document published in three parts. */
const PART = /\s*(?:[-–—]\s*)?\(?\s*P(?:arte?)?\.?\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\)?\s*$/i;
const squash = (text: string) => text.replace(/\s+/g, "").toLowerCase();
const present = <T>(parts: ReadonlyArray<T | null | undefined | false | "">): T[] => parts.filter(Boolean) as T[];

function speaker(locale: Locale) {
  const english = locale === "en";
  const words = lawReportWords(locale);
  const { monthDay } = dateFormatFor(english);
  const pick = (names: readonly [string, string] | undefined) => names?.[english ? 1 : 0] ?? null;
  const say = (zh: string, en: string) => (english ? en : zh);
  const told = (text: string) => (english ? (ENGLISH[text] ?? text) : text);
  const full = (date: string) => (english ? `${monthDay(date)}, ${date.slice(0, 4)}` : `${date.slice(0, 4)}年${monthDay(date)}`);
  const dateOf = (time: Time | null | undefined): string | null => {
    if (!time || time.precision === "unknown") return null;
    return OWN_TIMES.has(time.meaning) ? (time.beijing_date ?? time.local_date) : (time.local_date ?? time.beijing_date);
  };
  const names = new Intl.DisplayNames([english ? "en" : "zh-CN"], { type: "language" });
  return {
    words,
    pick,
    say,
    told,
    full,
    dateOf,
    /** A day the source or this site gave, after what it is the day of. */
    on(time: Time | null | undefined, zh: string, en: string) {
      const date = dateOf(time);
      return date && say(`${zh} ${full(date)}`, `${en} ${full(date)}`);
    },
    /** A day, with the Beijing clock where the source stated one. */
    moment(time: Time | null) {
      const date = dateOf(time);
      const clock = time?.utc && (time.precision === "minute" || time.precision === "second") && !MIDNIGHT.test(time.local_time ?? "") ? time.utc : null;
      return clock ? `${full(beijingDate(clock))} ${beijingTime(clock)}${say("（北京时间）", " (Beijing time)")}` : date && full(date);
    },
    /** A period starts at 00:00 of its first day and ends before 00:00 of the day after its last. */
    period({ period_start, period_end }: { period_start: string; period_end: string }) {
      const [from, to] = [beijingDate(period_start), beijingDate(Date.parse(period_end) - 1)];
      const sameYear = from.slice(0, 4) === to.slice(0, 4);
      return english ? `${sameYear ? monthDay(from) : full(from)} – ${full(to)}` : `${full(from)}至${sameYear ? monthDay(to) : full(to)}`;
    },
    places: (places: Card["jurisdictions"]) =>
      places
        .map(({ code, label }) => {
          const name = english ? countryName(code, locale) : label;
          return name === code ? label : name;
        })
        .join(say("、", ", ")),
    themes: (themes: Card["themes"]) => themes.map(({ code, label }) => words.themes[code] ?? label),
    language(code: string) {
      const base = code.split("-")[0]!.toLowerCase();
      return base && base !== "und" ? (names.of(base) ?? code) : null;
    },
    copy(label: string) {
      const kept = KEPT_COPY.exec(label);
      return kept ? say(`本站存档第 ${kept[1] ?? kept[2]} 版`, `Archived copy ${kept[1] ?? kept[2]}`) : label;
    },
    title(title: string) {
      const named = TITLE.exec(title);
      return english && named ? `${named[1] === "周" ? "Weekly" : "Monthly"} law report · ${named[2]}` : told(title);
    },
    /** The sentences of a note on what a report covers. */
    sentences: (note: string) =>
      note.split(/(?<=。)/).flatMap((sentence) => {
        if (!sentence.trim()) return [];
        const counted = COUNTED.exec(sentence);
        return english && counted ? `${counted[1]} more documents cannot yet be placed in an issue period.` : told(sentence);
      }),
    join: (sentences: string[]) => sentences.join(say("", " ")),
  };
}
type Speaker = ReturnType<typeof speaker>;

/** What to call a document: its Chinese title where it has one, with the mark of a part taken out of it. */
function nameOf(card: Card, { say }: Speaker) {
  // One without a Chinese title is kept as “文书 <number>”, which is no title.
  const own = card.title.trim() && !(card.instrument_number && card.title === `文书 ${card.instrument_number}`);
  const whole = own ? card.title : card.original_title;
  const part = PART.exec(whole);
  const title = (part && whole.slice(0, part.index).trim()) || whole;
  const official = card.original_title.replace(PART, "").trim();
  const number = card.instrument_number?.replace(PART, "").trim();
  return {
    id: card.id,
    title,
    part: part && say(`第 ${part[1]}/${part[2]} 部分`, `Part ${part[1]} of ${part[2]}`),
    /** Only where they say something the title does not. */
    original: official && squash(official) !== squash(title) ? card.original_title : null,
    number: number && !squash(title).includes(squash(number)) ? card.instrument_number : null,
  };
}

/** What identifies one copy of a document, in the address of its page. */
const copyPath = (id: string, { policy_version_id, expression_id, document_revision_id }: Copy) =>
  `/policies/${encodeURIComponent(id)}?${new URLSearchParams({ policy_version_id, expression_id, document_revision_id })}`;
const keyOf = ({ policy_version_id, expression_id, document_revision_id }: Copy) => `${policy_version_id}|${expression_id}|${document_revision_id}`;

function impactOf(impact: Impact, { say, moment }: Speaker) {
  const facts: Array<[string, string | null | undefined]> = [
    [say("适用对象", "Applies to"), impact.legal_actor],
    [say("范围", "Scope"), impact.region],
    [say("条件", "Condition"), impact.condition],
    [say("活动", "Activity"), impact.activity],
    [say("影响方式", "Effect"), impact.effect_mode === "direct" ? say("直接影响", "Direct") : say("间接影响", "Indirect")],
    [say("例外", "Exceptions"), impact.exceptions],
    [say("期限", "Deadline"), moment(impact.deadline) ?? impact.deadline_text],
  ];
  return {
    id: impact.id,
    who: impact.affected_actor,
    what: impact.impact,
    facts: facts.filter((fact): fact is [string, string] => !!fact[1] && fact[1] !== NOT_STATED),
  };
}

function versionOf(id: string, version: Version, speak: Speaker) {
  const { pick, on, language, copy } = speak;
  return {
    key: keyOf(version),
    to: copyPath(id, version),
    facts: present([
      pick(LABELS[version.label]),
      on(version.published_time, "来源发布", "Source published"),
      version.instrument_number,
      language(version.language),
      // The number under which this site keeps a copy says nothing among the facts.
      KEPT_COPY.test(version.original_version) ? null : copy(version.original_version),
      version.public_after_period_end
        ? on(version.first_public_at, "期末后公开", "Public after the period,")
        : on(version.first_public_at, "本站公开", "On this site"),
    ]),
    summary: version.summary,
    points: (version.main_points ?? []).map(({ clause_ref, text }) => ({ clause: clause_ref, text })),
    impacts: (version.impacts ?? []).map((impact) => impactOf(impact, speak)),
    evidence: (version.evidence_references ?? []).map(({ evidence_id, source, locator, excerpt }) => ({
      id: evidence_id,
      url: source.original_url,
      title: source.title_original,
      place: locator,
      excerpt,
    })),
  };
}
export type ReportVersion = ReturnType<typeof versionOf>;

export const GROUPS = ["domestic", "foreign", "organizations"] as const;
/** One report, or one part of it; `next` is where the rest begins. */
export function reportView(report: Report, locale: Locale) {
  const speak = speaker(locale);
  const { full, period, on, sentences, told, title } = speak;
  return {
    version: report.content_version,
    next: report.next_cursor,
    title: title(report.title),
    monthly: report.type === "policy_monthly",
    period: period(report),
    issued: `${full(beijingDate(report.issued_at))} ${beijingTime(report.issued_at)}`,
    count: report.item_count,
    /** Documents that left the issue after it was out; the numbers of its compilations are the site's own affair. */
    removed: report.edition > 1 && report.change && report.change.reason !== "initial" ? report.change.removed : 0,
    about: [...sentences(report.coverage_note), told(report.limitation)],
    places: report.coverage.map(({ jurisdiction }) => ({ value: jurisdiction.code, name: speak.places([jurisdiction]) })),
    groups: GROUPS.map((kind) => ({
      kind,
      documents: report.groups
        .filter((group) => group.kind === kind)
        .flatMap(({ documents }) =>
          documents.map(({ policy, versions }) => ({
            ...nameOf(policy, speak),
            facts: [speak.places(policy.jurisdictions), ...speak.themes(policy.themes)],
            versions: versions.map((version) => versionOf(policy.id, version, speak)),
          })),
        ),
    })),
    pending: report.pending_interpretations.map((policy) => ({
      ...nameOf(policy, speak),
      facts: present([policy.authority.name, on(policy.published_time, "来源发布", "Source published")]),
    })),
  };
}
export type ReportView = ReturnType<typeof reportView>;
export type ReportDocument = ReportView["groups"][number]["documents"][number];

/** The reports of one kind. What every one of them says of its coverage is said once, as `note`. */
export function reportRows({ items }: z.infer<typeof schemas.PolicyReportList>, locale: Locale) {
  const { title, period, full, sentences, join } = speaker(locale);
  const notes = items.map(({ coverage_note }) => sentences(coverage_note));
  const common = (notes[0] ?? []).filter((sentence) => notes.every((note) => note.includes(sentence)));
  return {
    note: join(common),
    rows: items.map((report, i) => ({
      id: report.id,
      title: title(report.title),
      summary: report.summary,
      period: period(report),
      issued: full(beijingDate(report.issued_at)),
      count: report.item_count,
      note: join(notes[i]!.filter((sentence) => !common.includes(sentence))),
    })),
  };
}

export function placeNames(places: Card["jurisdictions"], locale: Locale) {
  const speak = speaker(locale);
  return places.map((place) => ({ value: place.code, name: speak.places([place]) }));
}

/** A document's copies, or some of them; `next` is where the rest begins. */
export function historyView(history: History, locale: Locale) {
  const { copy, language, on } = speaker(locale);
  const id = encodeURIComponent(history.policy_id);
  return {
    version: history.content_version,
    next: history.next_cursor,
    copies: history.items.map((item) => ({
      key: keyOf(item),
      to: copyPath(history.policy_id, item),
      /** Beside the copy of now, provision by provision; a translation of ours has nothing of its own to compare. */
      compare: item.current || item.kind === "ai_translation" ? null : `/policies/${id}?compare_from=${encodeURIComponent(item.document_revision_id)}#compare`,
      current: item.current,
      title: copy(item.original_version),
      facts: present([language(item.language), item.instrument_number]),
      days: present([
        on(item.first_public_at, "本站公开", "On this site"),
        on(item.published_time, "来源发布", "Source published"),
        on(item.checked_at, "原件核对", "Original checked"),
      ]),
    })),
  };
}
export type HistoryView = ReturnType<typeof historyView>;

/** Documents that name each other, in the order they came; one that no step speaks of follows at the end. */
export function threadView(thread: Thread, locale: Locale) {
  const speak = speaker(locale);
  const { say, pick, on, told } = speak;
  const documentOf = (card: Card) => {
    const name = nameOf(card, speak);
    return {
      ...name,
      summary: card.summary,
      applies: card.applicability_summary,
      facts: present([
        speak.places(card.jurisdictions),
        card.authority.name,
        name.number,
        pick(KINDS[card.nature.code]),
        pick(STAGES[card.legal_brief.stage]),
        card.change_kind && pick(CHANGES[card.change_kind.code]),
        ...speak.themes(card.themes),
      ]),
      days: present([
        on(card.published_time, "来源发布", "Source published"),
        on(card.first_public_at, "本站公开", "On this site"),
        card.is_backfill && say("补录", "Added later"),
        card.interpretation_state === "complete" && say("完整解读", "Full interpretation"),
      ]),
    };
  };
  const named = new Set(thread.stages.map(({ policy_id }) => policy_id));
  const stepOf = (time: Time, relation: string | null, card: Card | undefined) => ({
    iso: speak.dateOf(time),
    date: speak.moment(time),
    relation,
    document: card ? documentOf(card) : null,
  });
  return {
    title: told(thread.title),
    summary: thread.summary && told(thread.summary),
    places: speak.places(thread.jurisdictions),
    count: thread.policies.length,
    steps: [
      ...thread.stages.map(({ policy_id, relation, time }) =>
        stepOf(
          time,
          relation.split("、").map(told).join(say("、", ", ")),
          thread.policies.find(({ id }) => id === policy_id),
        ),
      ),
      ...thread.policies.filter(({ id }) => !named.has(id)).map((card) => stepOf(card.published_time, null, card)),
    ],
  };
}
export type ThreadView = ReturnType<typeof threadView>;

/** `added` after what is `here`; `both` is made of the ones that are in either. */
function joined<T>(here: readonly T[], added: readonly T[], keyOf: (each: T) => string, both: (here: T, added: T) => T = (each) => each): T[] {
  const rest = new Map(added.map((each) => [keyOf(each), each]));
  const kept = here.map((each) => {
    const again = rest.get(keyOf(each));
    rest.delete(keyOf(each));
    return again ? both(each, again) : each;
  });
  return [...kept, ...rest.values()];
}

/** A document that goes on in the next part of a report gets the rest of its versions. */
export const joinReport = (here: ReportView, { next, groups, pending }: ReportView): ReportView => ({
  ...here,
  next,
  groups: here.groups.map(({ kind, documents }, i) => ({
    kind,
    documents: joined(
      documents,
      groups[i]!.documents,
      ({ id }) => id,
      (one, more) => ({ ...one, versions: joined(one.versions, more.versions, ({ key }) => key) }),
    ),
  })),
  pending: joined(here.pending, pending, ({ id }) => id),
});
export const joinHistory = (here: HistoryView, { next, copies }: HistoryView): HistoryView => ({
  ...here,
  next,
  copies: joined(here.copies, copies, ({ key }) => key),
});
