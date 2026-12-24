/**
 * 把数据库里的一份法规文书变成和底账同一个形状。只用这份文书自己的内容，不引用底账：
 * 考试（TASK-1060）读的就是这里的输出，底账的内容永远进不到自动解读里。
 * 只有基本信息的，不带任何“原来、现在”；程序从公报读出或推算的日期照写。
 */
import type { Policy, PolicyCard } from "@amp/contracts/http/public";
import { AGENT_METALS } from "@amp/contracts/http/agent";
import type { LawChange, LawDateKind, LawDay, LawDocumentRef } from "@amp/contracts/http/laws";
import type { TimeAssertion } from "@amp/contracts/time-assertion";
import type { z } from "zod";
import { spoken } from "../core/lifecycle.ts";
import { writtenDates } from "../core/written-dates.ts";
import { NOT_STATED } from "../reader-copy.ts";
import { foldLaw } from "./search.ts";
import { byDate, lawLabel, lawPlace, type BriefBody, type LawEntry } from "./shape.ts";
import { dayLine, lawEvent, lawStatus, nextDay } from "./state.ts";

type Rule = NonNullable<Policy["rules"]>[number];
type Arrangement = Policy["legal_state"]["deadlines"][number];
const dateOf = (time: TimeAssertion | null | undefined) => (time && !time.condition_text ? time.local_date : null);
/** 列表用得到的那几样正文信息；只有基本信息的，没有范围和规定，引文只留日期用到的那几句。 */
export type Particulars = Pick<Policy, "interpretation_state" | "dates" | "legal_state" | "scope" | "rules" | "evidence">;
export function particularsOf({ interpretation_state, dates, legal_state, scope, rules, evidence }: Particulars): Particulars {
  if (interpretation_state === "complete") return { interpretation_state, dates, legal_state, scope, rules, evidence };
  const dated = new Set([...legal_state.enforcement.arrangements, ...legal_state.deadlines].flatMap((arrangement) => arrangement.evidence_ids));
  return { interpretation_state, dates, legal_state, evidence: evidence.filter((one) => dated.has(one.evidence_id)) };
}
/** 这一类日期只有一个才算数；有几个不同的，哪一个也不替读者挑。 */
function only({ dates }: Pick<Policy, "dates">, meaning: TimeAssertion["meaning"]): string | null {
  const days = new Set(dates.filter((date) => date.meaning === meaning).flatMap((date) => dateOf(date) ?? []));
  return days.size === 1 ? [...days][0]! : null;
}
const KINDS = {
  effective: "effective",
  comment_until: "comment",
  apply_until: "apply",
  comply_until: "comply",
  file_until: "file",
  expires: "expires",
  other: "other",
} as const satisfies Record<NonNullable<Arrangement["kind"]>, z.infer<typeof LawDateKind>>;
/** 早先的解读没有分类，看日期本身写的是不是生效、到期。 */
const kindOf = ({ kind, time }: Arrangement) =>
  kind ? KINDS[kind] : time?.meaning === "effective" ? ("effective" as const) : time?.meaning === "expires" ? ("expires" as const) : ("other" as const);
const MINERALS: Record<string, string> = { ...AGENT_METALS, coal: "煤", u: "铀", other: "其他" };

/** 旧条文：找到的写出来；没找到的分清“以前没有”“没变”和“没取到”。 */
const beforeOf = (rule: Rule) => ({
  before: rule.change === "restated" ? null : rule.before,
  before_state:
    rule.change === "new"
      ? ("none" as const)
      : rule.change === "restated"
        ? ("same" as const)
        : rule.before === null
          ? ("unknown" as const)
          : ("earlier" as const),
});

function evidenceOf(policy: Pick<Policy, "evidence">, ids: readonly string[], language: string, clause: string | null = null) {
  const found = policy.evidence.find((evidence) => ids.includes(evidence.evidence_id));
  return { clause: clause ?? found?.place_zh ?? null, quote: found?.excerpt ?? null, quote_language: language, quote_from: null };
}

function refOf(card: PolicyCard): LawDocumentRef {
  const instrument = card.instrument_label ?? null;
  // 中文叫法后面只跟号：“总统令 749/2024”，不写成“总统令 Decreto 749/2024”。
  const number = instrument ? card.instrument_number?.replace(/^[\p{Script=Latin}\s.°º]+(?=\d)/u, "") : card.instrument_number;
  return {
    id: card.id,
    label: lawLabel(instrument, number ?? null, card.title),
    headline: card.headline_zh ?? card.title,
    published: dateOf(card.published_time),
    original_changed: false,
  };
}
/** 一个日子要是推算出来的，怎么推的；页面自己会说这是推算的。 */
const howWorkedOut = (time: TimeAssertion | null | undefined) => (time?.basis?.includes("推算") ? time.basis.replace(/^推算：/, "") : null);
const workedOut = (dates: Policy["dates"]) =>
  dates.flatMap((date) => {
    const how = howWorkedOut(date);
    return date.local_date && how ? [{ value: date.local_date, how }] : [];
  });

/** 列表的一行；detail 是同一版的正文信息，没有就只按卡片写；language 是官方原文的语言。 */
export function policyEntry(card: PolicyCard, detail: Particulars | null, language: string, today: string): LawEntry {
  const jurisdiction = card.jurisdictions.find((j) => j.kind === "subdivision") ?? card.jurisdictions[0]!;
  const place = lawPlace(jurisdiction.code);
  const ref = refOf(card);
  const arrangements: Arrangement[] = detail
    ? [...detail.legal_state.enforcement.arrangements, ...detail.legal_state.applicability, ...detail.legal_state.deadlines]
    : [];
  const interpreted = detail?.interpretation_state === "complete";
  /** 原文没写、按一般规则推算的生效日；安排上的“条件”只是说它由推算得来，不是真的附了条件。 */
  const inferred = (a: Arrangement) => kindOf(a) === "effective" && !!a.time?.basis?.includes("推算");
  /** 程序从原文读出的生效安排。早先的解读由模型写生效安排，那种不标种类。 */
  const byProgram = (a: Arrangement) => kindOf(a) === "effective" && (!interpreted || (a.kind === "effective" && (a.condition === null || inferred(a))));
  /** 附条件的安排，条件可能只写在安排上、没写在日期上。 */
  const conditional = (a: Arrangement) => !dateOf(a.time) || (interpreted && !byProgram(a) && (a.condition !== null || a.occurrence === "conditional"));
  const on = (kind: ReturnType<typeof kindOf>) => dateOf(arrangements.find((a) => kindOf(a) === kind && !conditional(a))?.time);
  /** 别处写的同一个日子：说到它的安排都附了条件，就不能当成定下来的。 */
  const settled = (kind: "effective" | "expires", date: string | null) => {
    const same = arrangements.filter((a) => date !== null && kindOf(a) === kind && a.time?.local_date === date);
    return same.length && same.every(conditional) ? null : date;
  };
  const project = detail?.scope?.project ?? null;
  const force = card.legal_brief.in_force;
  const draft = card.nature.code === "draft" || card.legal_brief.stage === "proposed" || card.legal_brief.stage === "consultation";
  const inForce = force === "yes" || force === "partial";
  const effective =
    detail &&
    (on("effective") ?? settled("effective", dateOf(detail.dates.find((date) => date.event_kind === "entry_into_force")) ?? only(detail, "effective")));
  /** 原文写明的施行日，到了那天就算施行；程序按一般规则推算的，过去了也不等于核实过它现在有效，有没有解读都一样。 */
  const starts = arrangements.filter((a) => kindOf(a) === "effective" && dateOf(a.time) === effective);
  const written = starts.some((a) => a.occurrence !== "conditional");
  const read = written || (interpreted && !starts.some(inferred));
  const times = {
    kind: draft ? ("draft" as const) : project ? ("project" as const) : ("rule" as const),
    published: ref.published,
    effective: effective && (read || inForce || effective > today) ? effective : null,
    comment_until: on("comment"),
    expires: on("expires") ?? settled("expires", detail && only(detail, "expires")),
    ended: null,
  };
  /** 有期限、但没写到哪天为止的：开始施行了，也可能已经到期。 */
  const openEnded = !inForce && arrangements.some((a) => kindOf(a) === "expires" && !dateOf(a.time));
  const status =
    card.legal_brief.repeal === "repealed"
      ? "repealed"
      : openEnded && effective && effective <= today
        ? "unknown"
        : draft || project || times.effective || inForce || (times.expires && times.expires < today)
          ? lawStatus(times, today)
          : force === "no"
            ? "not_in_force"
            : "unknown";
  const days = (status === "repealed" ? [] : arrangements)
    .flatMap((arrangement): LawDay[] => {
      const { time } = arrangement;
      const date = time?.local_date;
      if (!date || date < today) return [];
      const kind = kindOf(arrangement);
      // 程序写的生效安排，说的是日期怎么来的；那一句在 derived 里。
      const plain = byProgram(arrangement);
      return [
        {
          date,
          every: null,
          kind,
          what: plain ? "开始施行" : arrangement.text,
          who: arrangement.who ?? null,
          condition: plain ? null : (arrangement.condition ?? time.condition_text ?? (conditional(arrangement) ? "附有条件，见官方原文" : null)),
          place,
          document: ref,
          sets: [],
          rule: null,
          one_project: project !== null,
          derived: howWorkedOut(time),
          ...evidenceOf(detail!, arrangement.evidence_ids, language),
        },
      ];
    })
    .sort(byDate);
  const rules = detail?.rules ?? [];
  return {
    listed: {
      id: card.id,
      headline: ref.headline,
      summary: card.summary,
      title: card.title,
      original_title: card.original_title,
      language,
      place,
      instrument: card.instrument_label ?? null,
      number: card.instrument_number,
      label: ref.label,
      authority: card.authority.name,
      status,
      basis: interpreted ? "automatic" : "basic",
      importance: card.importance ?? null,
      themes: card.themes.map((theme) => theme.code),
      published: times.published,
      effective,
      comment_until: times.comment_until,
      event: lawEvent(times, today),
      next: status === "repealed" || status === "expired" ? null : nextDay(days),
      sets: [],
      project: project
        ? {
            name: project.name,
            place,
            company: project.company,
            minerals: project.minerals.map((code) => MINERALS[code] ?? code),
            amount_usd: null,
            investment: project.investment,
            joined: null,
            invest_by: (project.invest_by && writtenDates(project.invest_by)[0]?.date) || null,
          }
        : null,
      url: card.original_url,
      original_changed: false,
      policy_id: card.id,
    },
    changes: rules
      .filter((rule) => rule.change !== "restated")
      .map((rule) => ({ item: rule.item, change: rule.change, ...beforeOf(rule), now: rule.now, from: null })),
    days,
    times,
    since: dateOf(card.first_public_at),
    ref,
    text: [
      [ref.headline, card.title, ref.label, project?.name],
      rules.map((rule) => `${rule.item} ${rule.now ?? ""}`),
      [card.original_title, card.authority.name, card.summary, place.label, place.parent?.label],
    ].map((parts) => foldLaw(parts.filter(Boolean).join(" "))),
  };
}

function changeOf(policy: Policy, rule: Rule, language: string): LawChange {
  const earlier = policy.evidence.find((evidence) => rule.before_evidence_ids.includes(evidence.evidence_id));
  return {
    item: rule.item,
    rule: null,
    set: null,
    change: rule.change,
    ...beforeOf(rule),
    before_from:
      rule.before === null || rule.change === "restated" || !earlier
        ? null
        : {
            document: null,
            title: rule.target?.citation ?? earlier.source.title_original,
            url: earlier.source.original_url,
            // 引文在本文件里的位置，不是那份旧文件的条号。
            clause: rule.target ? rule.target.clause : (earlier.place_zh ?? null),
            quote: earlier.excerpt,
            quote_language: language,
          },
    now: rule.now,
    from: null,
    note: rule.applies_to,
    later: null,
    ...evidenceOf(policy, rule.evidence_ids, language, rule.clause_ref),
  };
}

/** 库里别的文书，按编号找；并进底账的，找到的是底账那一份。 */
export type FindEntry = (policyId: string) => LawEntry | undefined;

/** 标题说的是哪几份规定：书名号里的名字，没有书名号就是标题本身；“（征求意见稿）”“（试行）”不算名字。太短的认不准，不算。 */
function namesOf({ title, original_title }: LawEntry["listed"]): string[] {
  const written = original_title ?? title;
  return (written.match(/《[^《》]+》/gu) ?? [written])
    .map((name) =>
      name
        .replace(/[（(][^（）()]*(?:征求意见|草案|送审|讨论|试行|暂行)[^（）()]*[）)]/gu, "")
        .replace(/[《》\s]/gu, "")
        .replace(/^中华人民共和国/u, ""),
    )
    .filter((name) => name.length >= 6);
}
/**
 * 一份草案和同一个地方的同名文件（TASK-0664）：后来公布的是它转正，早先公布的是它打算改的那一份。
 * 两份都是正式文件的不在这里连，看原文写明的关系。
 */
export function sameRule(entry: LawEntry, others: Iterable<LawEntry>): string[] {
  const names = new Set(namesOf(entry.listed)),
    draft = entry.times.kind === "draft";
  return [...others].flatMap((other) =>
    other !== entry &&
    (draft || other.times.kind === "draft") &&
    other.listed.place.code === entry.listed.place.code &&
    namesOf(other.listed).some((name) => names.has(name))
      ? [other.listed.id]
      : [],
  );
}

/** 来龙去脉：原文写明有关系的几份，按日子排；`thread` 是同一条脉络里各份的编号。 */
function pathOf(entry: LawEntry, thread: readonly string[], find: FindEntry): BriefBody["path"] {
  const { published, status } = entry.listed;
  const others = [...new Set(thread.flatMap((id) => find(id) ?? []))].filter((other) => other !== entry && other.listed.id !== entry.listed.id);
  const row = (relation: "earlier" | "later", { ref, listed }: LawEntry) => ({ relation, document: ref, date: listed.published, status: listed.status });
  const [earlier, later] = [true, false].map((before) =>
    others
      .filter(({ listed }) => (listed.published ?? "") < (published ?? "") === before)
      .map((other) => row(before ? "earlier" : "later", other))
      .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")),
  );
  return [...earlier!, { relation: "this", document: entry.ref, date: published, status }, ...later!];
}

/** 意见怎么提：原文写的地址；期限写成多少天、没写到哪天的，先说期限。 */
function commentsOf({ legal_state }: Pick<Policy, "legal_state">): string | null {
  const call = legal_state.deadlines.find(({ kind }) => kind === "comment_until");
  return call ? [dateOf(call.time) ? null : call.text, call.how].filter(Boolean).join("；") || null : null;
}

/** 别的文件怎么叫：中文名后面跟着原文写的文号，读者照着能查到。 */
function documentName(title: string | null, citation: string): string {
  if (!title) return citation;
  const [name, cited] = [title, citation].map((text) => text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "")) as [string, string];
  const number = citation.match(/\d[\d.]*(?:\/\d+)?/u)?.[0];
  if (cited.includes(name)) return citation;
  return name.includes(cited) || (number && title.includes(number)) ? title : `${title}（${citation}）`;
}

/** 过去了的期限不在日程里，写在要点里：读者还是要知道有过这么一天。施行、失效和征求意见的日子，页面开头已经写着。 */
function daysOver({ interpretation_state, legal_state }: Policy, today: string) {
  if (interpretation_state !== "complete") return [];
  const told = new Set<Arrangement["kind"]>(["effective", "expires", "comment_until"]);
  return [...legal_state.deadlines, ...legal_state.applicability].flatMap((arrangement) => {
    const { kind, time, text, who, condition } = arrangement,
      date = time?.local_date;
    if (!kind || told.has(kind) || !date || date >= today) return [];
    return [{ text: `${spoken(date)}：${dayLine({ who: who ?? null, what: text })}${condition ? `（${condition}）` : ""}`, ids: arrangement.evidence_ids }];
  });
}

/** 没有写谁要做什么的文书，旧页面拿最要紧的一条规定或要点顶上（publication/interpreted-policy.ts）；新页面上面已经有这一条，不再说一遍。 */
const saidAbove = ({ rules, main_points }: Policy, { modality, impact }: Policy["impacts"][number]) =>
  !modality && ((rules ?? []).some(({ item }) => impact.startsWith(`${item}：`)) || main_points.some(({ text }) => text === impact));

/** 一份文书的要点；entry 是同一份文书在 today 这天的 policyEntry。 */
export function policyBrief(policy: Policy, entry: LawEntry, today: string, find: FindEntry = () => undefined, thread: readonly string[] = []): BriefBody {
  const { language } = entry.listed;
  const quoted = (ids: readonly string[], clause: string | null) => evidenceOf(policy, ids, language, clause);
  return {
    ...entry.listed,
    signed: only(policy, "signed"),
    expires: entry.times.expires,
    checked_on: null,
    why: null,
    comment_how: commentsOf(policy),
    guide: policy.guide === policy.summary ? null : policy.guide,
    changes: (policy.rules ?? []).map((rule) => changeOf(policy, rule, language)),
    points: [
      ...policy.main_points.map((point) => ({ text: point.text, ...quoted(point.evidence_ids, point.clause_ref) })),
      ...daysOver(policy, today).map(({ text, ids }) => ({ text, ...quoted(ids, null) })),
    ],
    duties: policy.impacts
      .filter((impact) => !saidAbove(policy, impact))
      .map((impact) => ({
        who: impact.affected_actor,
        modality: impact.modality ?? null,
        action: impact.impact,
        when: impact.deadline_text ?? dateOf(impact.deadline),
        otherwise: impact.consequence ?? null,
        condition: impact.condition === NOT_STATED ? null : impact.condition,
        exceptions: impact.exceptions,
        ...quoted(impact.evidence_ids, impact.clause_ref ?? null),
      })),
    dates: [...entry.days],
    set_facts: [],
    path: pathOf(entry, thread, find),
    relations: policy.relationships.map((relation) => ({
      relation: relation.relation,
      title: documentName(relation.target_title_zh ?? null, relation.target_citation),
      clause: relation.target_clause ?? null,
      document: (relation.target_policy_id && find(relation.target_policy_id)?.ref) || null,
    })),
    repealed_by: null,
    attachments: policy.attachment_inventory.map((attachment) => ({ title: attachment.title, url: attachment.url })),
    reports: policy.related_items,
    open: policy.open_points ? policy.open_points.map((point) => point.text) : policy.gaps,
    derived: workedOut(policy.dates),
  };
}

/** 一份文书单独的一页，不查别的文书：没有来龙去脉，也没有通向别处的链接。考试（TASK-1060）读的就是它。 */
export const briefAlone = (policy: Policy, today: string): BriefBody =>
  policyBrief(policy, policyEntry(policy, particularsOf(policy), policy.expressions[0]?.language ?? "und", today), today);
