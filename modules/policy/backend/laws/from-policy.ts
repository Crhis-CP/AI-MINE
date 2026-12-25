/**
 * 把数据库里的一份法规文书变成和底账同一个形状。只用这份文书自己的内容，不引用底账：
 * 考试（TASK-1060）读的就是这里的输出，底账的内容永远进不到自动解读里。
 * 只有基本信息的，不带任何“原来、现在”；程序从公报读出或推算的日期照写。
 */
import type { Policy, PolicyCard } from "@amp/contracts/http/public";
import { AGENT_METALS } from "@amp/contracts/agent-brief";
import type { LawChange, LawDateKind, LawDay, LawDocumentRef } from "@amp/contracts/http/laws";
import type { TimeAssertion } from "@amp/contracts/time-assertion";
import type { z } from "zod";
import { spoken } from "../core/lifecycle.ts";
import { writtenDates } from "../core/written-dates.ts";
import { NOT_STATED } from "../reader-copy.ts";
import { draftName } from "./names.ts";
import { foldLaw } from "./search.ts";
import { ALONE, type Around, byDate, lawLabel, lawPlace, pathOf, PLAIN_DAY, type BriefBody, type LawAct, type LawCited, type LawEntry } from "./shape.ts";
import { dayLine, inSight, lawEvent, lawStatus, nextDay } from "./state.ts";

type Rule = NonNullable<Policy["rules"]>[number];
type Arrangement = Policy["legal_state"]["deadlines"][number];
const dateOf = (time: TimeAssertion | null | undefined) => (time && !time.condition_text ? time.local_date : null);
/** 列表用得到的那几样正文信息；只有基本信息的，没有范围和规定，引文只留日期和“改了谁”用到的那几句。 */
export type Particulars = Pick<Policy, "interpretation_state" | "dates" | "legal_state" | "scope" | "rules" | "relationships" | "evidence">;
export function particularsOf({ interpretation_state, dates, legal_state, scope, rules, relationships, evidence }: Particulars): Particulars {
  if (interpretation_state === "complete") return { interpretation_state, dates, legal_state, scope, rules, relationships, evidence };
  const used = new Set([...legal_state.enforcement.arrangements, ...legal_state.deadlines, ...relationships].flatMap((one) => one.evidence_ids));
  return { interpretation_state, dates, legal_state, relationships, evidence: evidence.filter((one) => used.has(one.evidence_id)) };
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

type Relation = Policy["relationships"][number];
/** 原文里说到那份文件的几句话；离得远的几处隔开。 */
const quoteOf = ({ evidence_ids }: Pick<Relation, "evidence_ids">, evidence: Policy["evidence"]) =>
  evidence.flatMap((one) => (evidence_ids.includes(one.evidence_id) && one.excerpt ? [one.excerpt] : [])).join(" … ") || null;
/** 基本信息里的编号是按文号猜的，不分是哪个机关的；只有解读里的是按网址认准的。 */
const citedBy = (relation: Relation, { evidence, interpretation_state }: Pick<Policy, "evidence" | "interpretation_state">): LawCited => ({
  citation: relation.target_citation,
  clause: relation.target_clause ?? null,
  quote: quoteOf(relation, evidence),
  target: interpretation_state === "complete" ? relation.target_policy_id : null,
});
const DOES: readonly string[] = ["updates", "corrects", "repeals"] satisfies LawAct["relation"][];
const actsOf = (detail: Particulars): LawAct[] =>
  detail.relationships
    .filter((relation): relation is Relation & Pick<LawAct, "relation"> => DOES.includes(relation.relation))
    .map((relation) => ({ relation: relation.relation, ...citedBy(relation, detail) }));

const isDraft = ({ nature, legal_brief }: PolicyCard) => nature.code === "draft" || legal_brief.stage === "proposed" || legal_brief.stage === "consultation";

function refOf(card: PolicyCard): LawDocumentRef {
  const instrument = card.instrument_label ?? null;
  // 中文叫法后面只跟号：“总统令 749/2024”，不写成“总统令 Decreto 749/2024”。
  const number = instrument ? card.instrument_number?.replace(/^[\p{Script=Latin}\s.°º]+(?=\d)/u, "") : card.instrument_number;
  return {
    id: card.id,
    label: lawLabel(instrument, number ?? null, (isDraft(card) && draftName(card.title)) || card.title),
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
  const draft = isDraft(card);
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
    signed: detail && only(detail, "signed"),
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
      const kind = kindOf(arrangement);
      if (!date || date < today || !inSight(kind, date, today)) return [];
      // 程序写的生效安排，说的是日期怎么来的；那一句在 derived 里。
      const plain = byProgram(arrangement);
      return [
        {
          date,
          every: null,
          kind,
          what: plain ? PLAIN_DAY.effective : arrangement.text,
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
    acts: detail && !draft ? actsOf(detail) : [],
    twin: null,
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

/** 意见怎么提：原文写的地址；期限写成多少天、没写到哪天的，先说期限。 */
function commentsOf({ legal_state }: Pick<Policy, "legal_state">) {
  const call = legal_state.deadlines.find(({ kind }) => kind === "comment_until"),
    within = call && !dateOf(call.time) ? call.text : null;
  return { how: [within, call?.how].filter(Boolean).join("；") || null, within };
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
export function policyBrief(policy: Policy, entry: LawEntry, today: string, around: Around = ALONE): BriefBody {
  const { language, status } = entry.listed;
  const comments = commentsOf(policy);
  const open = policy.open_points ? policy.open_points.map((point) => point.text) : policy.gaps;
  const quoted = (ids: readonly string[], clause: string | null) => evidenceOf(policy, ids, language, clause);
  return {
    ...entry.listed,
    signed: entry.times.signed,
    expires: entry.times.expires,
    checked_on: null,
    why: null,
    comment_how: comments.how,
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
    path: pathOf(entry, around.near, around.find),
    relations: policy.relationships.map((relation) => ({
      relation: relation.relation,
      title: documentName(relation.target_title_zh ?? null, relation.target_citation),
      clause: relation.target_clause ?? null,
      document: around.cited(citedBy(relation, policy))?.ref ?? null,
    })),
    ...around.since,
    attachments: policy.attachment_inventory.map((attachment) => ({ title: attachment.title, url: attachment.url })),
    reports: policy.related_items,
    // 还在征求意见的，“怎么提意见”那里已经说了期限和地址；正式文本出来了，就不用再提。
    open: comments.within && (status === "draft" || status === "final_published") ? open.filter((text) => !text.startsWith(comments.within!)) : open,
    derived: workedOut(policy.dates),
  };
}

/** 一份文书单独的一页，不查别的文书：没有来龙去脉，也没有通向别处的链接。考试（TASK-1060）读的就是它。 */
export const briefAlone = (policy: Policy, today: string): BriefBody =>
  policyBrief(policy, policyEntry(policy, particularsOf(policy), policy.expressions[0]?.language ?? "und", today), today);
