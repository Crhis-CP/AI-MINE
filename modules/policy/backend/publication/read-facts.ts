/**
 * What the program reads from an official text and says on its page, without a model (TASK-0576, TASK-1064): what it is,
 * when it was made, begins and ends to apply, until when comments are taken, and which documents it changes. Each value
 * says how it was established and quotes its clause; a day that was worked out is told as such. A draft (TASK-0664) has
 * no force and no day on which it begins: what it says of that is as proposed as the rest of it.
 */
import type { Policy as PolicyRecord } from "@amp/contracts/http/public";
import { Policy } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { argentineLifecycle } from "../core/ar-lifecycle.ts";
import type { InstrumentGateResult } from "../core/instrument-gate.ts";
import { instrumentLabel } from "../core/instrument-label.ts";
import { AS_WRITTEN, type CitedTarget, type Clause, clip, type Lifecycle, partTold, SOME_ARTICLES, spoken } from "../core/lifecycle.ts";
import { placeAt } from "../core/places.ts";
import type { AsPrinted } from "../core/printed-facts.ts";
import { chineseLifecycle } from "../core/zh-lifecycle.ts";
import { titleTargets } from "../core/zh-targets.ts";
import { natureLabels, type PolicyDocumentFacts } from "./policies-project.ts";

const KIND_LABELS: Record<string, string> = {
  ley: "Ley（法律）",
  decreto: "Decreto（法令）",
  dnu: "Decreto de Necesidad y Urgencia（紧急法令）",
  decreto_ley: "Decreto-Ley（法令-法律）",
  decision_administrativa: "Decisión Administrativa（行政决定）",
  resolucion: "Resolución（决议）",
  resolucion_conjunta: "Resolución Conjunta（联合决议）",
  disposicion: "Disposición（处置令）",
  act: "Act",
  regulation: "Regulation",
  rule: "Rule",
  decree: "Decree",
  statutory_instrument: "Statutory Instrument",
  zh_law: "法律",
  zh_regulation: "法规、规章",
  zh_order: "令",
  zh_amendment_decision: "修改或废止决定",
  zh_normative_notice: "规范性文件",
  proyecto_de_ley: "Proyecto de ley（法案）",
  proyecto: "Proyecto de norma（草案）",
  zh_draft_for_comment: "征求意见稿",
  zh_draft: "草案",
};
type Meaning = "event" | "signed" | "published" | "formally_published" | "effective" | "expires" | "deadline" | "applicable";
/** A program-built date (source text or legal default rule); date only, the text's own words in `raw`. */
export function ruleDate(meaning: Meaning, date: string, raw: string, basis: string) {
  return normalizeSourceTime(
    { meaning, raw: raw.slice(0, 300), local_date: date, local_time: null, timezone: null, utc: null, precision: "date", basis, condition_text: null },
    { instantBasis: null, timezoneEvidence: null },
  );
}

/** The gazette edition's date of an Argentine item: the source's own parsed date, else the date in a national gazette item address. */
export function argentinePublicationDate(meta: Pick<PolicyDocumentFacts, "publicationDate" | "officialUrl">) {
  const listed = listedDay(meta);
  if (listed) return listed;
  const fromUrl = meta.officialUrl.match(/^https:\/\/www\.boletinoficial\.gob\.ar\/detalleAviso\/[a-z]+\/\d+\/(\d{4})(\d{2})(\d{2})$/);
  return fromUrl ? `${fromUrl[1]}-${fromUrl[2]}-${fromUrl[3]}` : null;
}
function listedDay({ publicationDate: source }: Pick<PolicyDocumentFacts, "publicationDate">): string | null {
  return source?.origin === "source" && source.interpretation === "parsed" && !source.time.condition_text ? source.time.local_date : null;
}

/** Everything the program reads from one text, and where in it a clause stands. */
export type ReadFacts = {
  lifecycle: Lifecycle;
  placeOf: (at: number) => string | null;
  /** Of a draft: what it would have begin and end when, in words. Null for a final document. */
  proposed: string[] | null;
  /** It decides about one company and says nothing of when that takes effect. */
  uponNotice?: true;
};
/** A page that is laid out with hundreds of blanks in a row would keep the patterns of the readers trying for minutes. */
const withoutGaps = (text: string) => text.replace(/\s{9,}/gu, (gap) => (gap.includes("\n") ? "\n" : "    "));
/** The dates of an Argentine or a Chinese text (rules only); other countries' texts have no rules yet. */
export function readFacts(
  meta: Pick<PolicyDocumentFacts, "jurisdiction" | "publicationDate" | "officialUrl" | "originalTitle">,
  reading: { text: string; confirmed: string },
  gate: Pick<InstrumentGateResult, "final" | "particular" | "nature">,
): ReadFacts | null {
  const text = withoutGaps(reading.confirmed),
    chinese = meta.jurisdiction === "CN";
  if (!chinese && meta.jurisdiction !== "AR") return null;
  const draft = !gate.final;
  const lifecycle = chinese
    ? chineseLifecycle({ text, title: meta.originalTitle, publicationDate: listedDay(meta), draft })
    : argentineLifecycle({ text, whole: withoutGaps(reading.text), publicationDate: argentinePublicationDate(meta), particular: gate.particular, draft });
  // Congress passes laws; where a resolution has these words they are those of a law it cites.
  if (!chinese && gate.nature !== "law") Object.assign(lifecycle, { sanction: null, promulgation: null });
  const { vigencia, begins, validity } = lifecycle,
    placeOf = placeAt(text, chinese ? "zh" : "es");
  if (gate.final) return { lifecycle, placeOf, proposed: null, ...(!chinese && gate.particular && !vigencia && !begins ? { uponNotice: true } : {}) };
  // The Spanish clause may be that of the resolution which puts the draft up for comments, and not the draft's.
  const clauses = chinese ? [vigencia, begins, validity].flatMap((clause) => clause?.raw ?? []) : [];
  return {
    lifecycle: { ...lifecycle, sanction: null, promulgation: null, vigencia: null, begins: null, validity: null },
    placeOf,
    proposed: [...new Set(clauses)].map((clause) => `草案里写的施行安排：“${clip(clause, 120)}”，以正式公布的为准。`),
  };
}

const UNREAD_END = "有效到什么时候、有没有附带条件，原文有专门的条文，请看官方原文。";
/** What no day could be given for, in words; it is told among what a reader has to look up. */
export function dateNotes(facts: ReadFacts | null): string[] {
  if (!facts) return [];
  const { vigencia, begins, apart, validity, comment } = facts.lifecycle;
  return [
    ...(facts.proposed ?? []),
    ...(begins && !vigencia
      ? [begins.zh ? `生效时间：${begins.zh}，原文没有写具体日期。` : "从哪天起施行，原文有专门的条文，没能读成一个日期，请看官方原文。"]
      : []),
    ...(vigencia && apart ? ["施行时间还有另外的安排（比如个别条文晚些施行，或者往前追溯），请看官方原文。"] : []),
    ...(facts.uponNotice ? ["原文没有写从哪天起生效。这类只针对具体企业的决定，一般从通知企业时起生效。"] : []),
    ...(validity && !validity.until ? [validity.zh ? `${validity.zh}，原文没有写到期的具体日期。` : UNREAD_END] : []),
    ...(comment && !comment.until ? [`${comment.zh}${comment.where.length ? `，提交到 ${comment.where.join("、")}` : ""}。`] : []),
  ];
}
/** The same facts as lines for whoever interprets the document: they are settled, and nothing may contradict them. */
export function knownFacts(facts: ReadFacts | null): string[] {
  if (!facts) return [];
  const { sanction, promulgation, signature, publication, vigencia, validity, comment, targets } = facts.lifecycle,
    draft = facts.proposed !== null;
  /** With what it was counted from, where the text does not name the day itself. */
  const day = (name: string, read: { date: string; how?: string | null } | null) =>
    read ? [`${name}：${spoken(read.date)}${read.how?.startsWith("推算：") ? `（${read.how}）` : ""}`] : [];
  return [
    ...(draft ? ["这是官方发布的草案，还没有正式公布，也没有生效；写的都是打算怎么规定"] : []),
    ...day("立法机关通过", sanction),
    ...day("颁布", promulgation),
    ...day("成文日期", signature),
    ...day("公布日期", publication),
    ...day(vigencia?.basis === "legal_default" ? "生效日（原文没有写，按一般规则推算）" : "开始施行", vigencia),
    ...(validity?.until ? [`${validity.zh}，到 ${spoken(validity.until)}为止`] : []),
    ...day("征求意见截止", comment?.until ? { date: comment.until, how: comment.how } : null),
    ...dateNotes(facts),
    ...targets.map(({ relation, citation, clauses }) => {
      const part = partTold(clauses, 60);
      return `${draft ? "打算" : ""}${relation === "repeals" ? "废止" : "修改"}${draft ? "" : "了"}${part === AS_WRITTEN ? `（${AS_WRITTEN}）` : part ? `其中的${part}` : ""}：${citation}`;
    }),
  ];
}

/** Whose time it is: “El régimen establecido en la presente tendrá una vigencia de DOS (2) años, prorrogable”; “Con vigencia … fíjense los porcentajes” is another's. */
const OF_THE_DOCUMENT = /^(?:la|el|lo|est[ea])\s[^,;]{0,80}\b(?:presente|r[ée]gimen)\b/iu;
/** The words of the text that tell when the document itself begins and ends to apply: they say nothing of anybody else. */
export function forceClauses(facts: ReadFacts | null): string[] {
  const { vigencia = null, begins = null, validity = null } = facts?.lifecycle ?? {},
    its = [begins, validity].filter((clause) => clause && (clause.zh || OF_THE_DOCUMENT.test(clause.raw)));
  return [...new Set([vigencia?.basis === "legal_default" ? null : vigencia, ...its].flatMap((clause) => clause?.raw ?? []))];
}

/** Whether the document changes others, so that what it lays down may have read otherwise before. */
export const amendsOthers = (facts: ReadFacts | null, title: string): boolean =>
  !!facts?.lifecycle.targets.some(({ relation }) => relation === "updates") || /修改|修正|modif[ií]c|sustit[uú]y/iu.test(title);

type ReadTarget = Pick<CitedTarget, "relation" | "citation" | "clauses">;
/** What the text does to other documents, and behind it what the title of a decision on others says alone (`at` null). */
function targetsOf(gate: InstrumentGateResult, facts: ReadFacts | null, originalTitle: string) {
  const read: (ReadTarget & { quote: string; at: number | null })[] = [...(facts?.lifecycle.targets ?? [])];
  if (gate.kind === "zh_amendment_decision" && gate.change)
    for (const target of titleTargets(originalTitle))
      if (!read.some(({ citation }) => citation.startsWith(target.citation))) read.push({ ...target, quote: originalTitle, at: null });
  return read;
}
/** All that an interpretation may say is done to other documents. */
export const readTargets = (...read: Parameters<typeof targetsOf>): ReadTarget[] =>
  targetsOf(...read).map(({ relation, citation, clauses }) => ({ relation, citation, clauses }));

/** What the model is told of a document, on the site and in the exam: what its page prints, and what the program has read in its text. */
export const modelIsTold = (
  meta: AsPrinted<Pick<PolicyDocumentFacts, "originalTitle" | "documentNumber">>,
  gate: InstrumentGateResult,
  facts: ReadFacts | null,
) => ({
  title: meta.originalTitle,
  number: meta.documentNumber,
  authority: meta.issuer,
  documentType: meta.instrumentType,
  known: knownFacts(facts),
  force: forceClauses(facts),
  targets: readTargets(gate, facts, meta.originalTitle),
  amends: amendsOthers(facts, meta.originalTitle),
});

type About = "effective" | "validity" | "comment" | "updates" | "repeals";
/** Words of the text that a fact on the page rests on. */
export type ReadQuote = { about: About; citation: string | null; clause: string | null; quote: string; locator: string; place: string | null };
/** The clauses the dates come from, then the documents the text changes; the same words are quoted once. */
export function readQuotes(gate: InstrumentGateResult, facts: ReadFacts | null, originalTitle: string): ReadQuote[] {
  const quotes: ReadQuote[] = [];
  if (facts) {
    const { lifecycle, placeOf } = facts;
    const stated = lifecycle.vigencia?.basis === "legal_default" ? null : lifecycle.vigencia;
    const clause = (about: About, locator: string, one: Clause | null) => {
      if (one && !quotes.some(({ quote }) => quote === one.raw))
        quotes.push({ about, citation: null, clause: null, quote: one.raw, locator, place: placeOf(one.at) });
    };
    clause("effective", "原文施行条款", stated ?? lifecycle.begins);
    clause("validity", "原文有效期条款", lifecycle.validity);
    clause("comment", "原文征求意见的说明", lifecycle.comment);
  }
  for (const { relation, citation, clauses, quote, at } of targetsOf(gate, facts, originalTitle)) {
    const part = partTold(clauses);
    quotes.push({
      about: relation,
      citation,
      // That an amendment is one of some articles goes without saying; a repeal of some is another thing than one of all.
      clause: relation === "updates" && part === SOME_ARTICLES ? null : part,
      quote,
      locator: at === null ? "标题" : part && part !== AS_WRITTEN ? `原文修改条款（${part}）` : "原文修改条款",
      place: at === null ? "标题" : (facts?.placeOf(at) ?? null),
    });
  }
  return quotes;
}
/**
 * A decision may end hundreds of documents, and each of these has to say so on its own page, which is worked out from
 * what is kept here (laws/later.ts). Of a list longer than any on record the page says how many more there are.
 */
export const MOST_QUOTED = 1000;
export const unlistedNote = (documents: number) => `这份文件改动或废止的文件很多，还有 ${documents} 份没有列在这里，请看官方原文。`;
export type QuotedFacts = {
  relationships: PolicyRecord["relationships"];
  evidence: PolicyRecord["evidence"];
  /** The evidence a clause is quoted in, by its words. */
  quoted: ReadonlyMap<string, string>;
};
/** The quotes as evidence of the record; the document a relation names is looked up when the page is read. */
export function quotedFacts(
  quotes: readonly ReadQuote[],
  evidenceIds: readonly string[],
  basic: Policy,
  sourceId: string,
  excerptAllowed: boolean,
): QuotedFacts {
  return {
    quoted: new Map(quotes.map(({ quote }, i) => [quote, evidenceIds[i]!])),
    evidence: quotes.map((item, i) => ({
      evidence_id: evidenceIds[i]!,
      source: {
        source_id: sourceId,
        publisher: basic.authority,
        title_original: basic.original_title,
        original_url: basic.original_url,
        insecure_transport: basic.original_url.startsWith("http:"),
        published_time: basic.published_time,
      },
      locator: item.locator,
      place_zh: item.place,
      excerpt: excerptAllowed ? item.quote.slice(0, 200) : null,
      relation: "supports",
    })),
    relationships: quotes.flatMap((item, i) =>
      item.citation && (item.about === "updates" || item.about === "repeals")
        ? [
            {
              relation: item.about,
              target_policy_id: null,
              target_citation: item.citation,
              ...(item.clause ? { target_clause: item.clause } : {}),
              evidence_ids: [evidenceIds[i]!],
            },
          ]
        : [],
    ),
  };
}

type Arrangement = Policy["legal_state"]["deadlines"][number];
export type InstrumentFacts = QuotedFacts & {
  gate: InstrumentGateResult;
  facts: ReadFacts | null;
  /** The projection's own day (YYYY-MM-DD): a stated entry into force on or before it has occurred; nothing later is claimed. */
  today: string;
  /** That there are more documents than the relationships name. */
  unlisted?: string | null;
};
/**
 * Basic facts of an instrument that passed the gate: nature, stage, and the dates and relations the program read from the
 * official text. A computed entry into force (CCyC art. 5) is never marked as having occurred; a day that no
 * rule could tell is said in words, among what is to be noted.
 */
export function withInstrumentFacts(basic: Policy, { gate, facts, today, relationships, evidence, quoted, unlisted }: InstrumentFacts): Policy {
  if (!gate.publishable || !gate.nature) return basic;
  const lifecycle = facts?.lifecycle ?? null;
  const kind = KIND_LABELS[gate.kind] ?? gate.kind;
  const gazette = basic.jurisdictions[0]?.code === "AR",
    fromText = !lifecycle ? "程序判定" : gazette ? "程序从公报原文抽取" : "程序从原文抽取";
  const idsOf = (words: string) => [quoted.get(words) ?? []].flat();
  const dates: Policy["dates"] = [...basic.dates];
  const arrangements: Arrangement[] = [],
    deadlines: Arrangement[] = [],
    notes = [...dateNotes(facts), ...(unlisted ? [unlisted] : [])];
  const add = (time: ReturnType<typeof ruleDate>, event_kind?: Policy["dates"][number]["event_kind"], occurrence: "occurred" | "planned" = "occurred") =>
    dates.push({ ...time, ...(event_kind ? { event_kind } : {}), occurrence });
  const draft = !gate.final;
  let enforcement: Policy["legal_state"]["enforcement"]["value"] = draft ? "not_in_force" : "unknown";
  let publicationTime = basic.published_time.local_date ? basic.published_time : null;
  if (lifecycle) {
    const { sanction, promulgation, signature, publication, vigencia, begins, validity, comment } = lifecycle;
    if (sanction) add(ruleDate("event", sanction.date, sanction.raw, `${fromText}：${gazette ? "立法机关通过（Sancionada）" : "会议审议通过"}`), "adoption");
    if (promulgation) {
      const how = promulgation.tacit ? "未经明示颁布而依法自动颁布（Promulgada de hecho）" : "行政机关颁布（Promulgada）";
      add(ruleDate("signed", promulgation.date, promulgation.raw, `${fromText}：${how}`), "promulgation");
    }
    if (signature && (gate.nature !== "law" || !gazette))
      add(ruleDate("signed", signature.date, signature.raw, `${fromText}：${gazette ? "签发日期（文首地点与日期）" : "文件自己写的日期（落款或题注）"}`));
    if (publication && !dates.some((d) => d.event_kind === "original_publication")) {
      const published = ruleDate("formally_published", publication.date, publication.raw, "公报刊登日期（来源单件地址中的公报日期）");
      add(published, "original_publication");
      publicationTime ??= published;
    }
    if (vigencia) {
      const { basis, how, raw, date } = vigencia;
      const written = basis !== "legal_default",
        occurred = written && date <= today;
      const time = ruleDate(
        "effective",
        date,
        raw,
        how ??
          (written
            ? `${fromText}：原文写明的施行日期`
            : "原文未写明施行日；按阿根廷《民商法典》第5条一般规则推算（公布后第八日届满，次日起施行），不是原文所写"),
      );
      add(time, "entry_into_force", occurred ? "occurred" : "planned");
      arrangements.push({
        text: written ? `原文写明的施行安排：${raw}` : "原文未写明施行日；按《民商法典》第5条推算的施行日",
        time,
        occurrence: occurred ? "occurred" : written ? "planned" : "conditional",
        scope: null,
        condition: written ? null : "推算日期：若其他规定或原文另有安排，以官方原文为准",
        evidence_ids: idsOf(raw),
        kind: "effective",
      });
      if (occurred) enforcement = "whole";
    } else if (begins?.by && begins.by <= today) enforcement = "whole";
    if (validity) {
      const time = validity.until && ruleDate("expires", validity.until, validity.raw, validity.how ?? `${fromText}：原文写明的有效期`);
      if (time) add(time, undefined, validity.until! < today ? "occurred" : "planned");
      arrangements.push({
        text: !time ? (validity.zh ?? "有效到什么时候，原文另有条文") : `${validity.how ? `${validity.zh}，` : "有效期"}到这一天为止`,
        time: time || null,
        occurrence: !time ? "unknown" : validity.until! < today ? "occurred" : "planned",
        scope: null,
        condition: null,
        evidence_ids: idsOf(validity.raw),
        kind: "expires",
      });
      // What ends on a day that nobody could tell may have ended by now.
      if (!validity.until) enforcement = "unknown";
      else if (validity.until < today) enforcement = "not_in_force";
    }
    if (comment) {
      const { zh, raw, until, how, where } = comment;
      const time = until ? ruleDate("deadline", until, raw, how ?? `${fromText}：原文写明的意见截止日期`) : null;
      deadlines.push({
        text: zh,
        time,
        occurrence: !time ? "unknown" : until! < today ? "occurred" : "planned",
        scope: null,
        condition: null,
        evidence_ids: idsOf(raw),
        kind: "comment_until",
        how: where.join("；") || null,
      });
    }
  }
  const force = { whole: "yes", partial: "partial", not_in_force: "no", unknown: "unknown" } as const;
  const stage = !draft ? "published" : lifecycle?.comment || gate.kind === "zh_draft_for_comment" ? "consultation" : "proposed";
  const brief = { stage, in_force: force[enforcement], repeal: "unknown" } as const;
  return Policy.parse({
    ...basic,
    nature: { code: gate.nature, label: natureLabels[gate.nature] },
    instrument_label: instrumentLabel(gate, basic.authority.name, basic.instrument_number),
    legal_brief: brief,
    legal_state: {
      ...basic.legal_state,
      nature: { value: gate.nature, basis: `${fromText}：${kind}`, evidence_ids: [] },
      legislative_stage: { value: stage, basis: `${fromText}：官方来源${draft ? "发布" : "已正式公布"}的${kind}`, evidence_ids: [] },
      publication: draft
        ? { value: "not_published", basis: `${fromText}：还是${natureLabels.draft}，没有正式公布`, evidence_ids: [], time: null }
        : { value: "published", basis: `${fromText}：官方来源公布`, evidence_ids: [], time: publicationTime },
      enforcement: {
        value: enforcement,
        basis: draft ? `${fromText}：${natureLabels.draft}没有效力` : arrangements.length || notes.length ? `${fromText}：施行安排` : null,
        evidence_ids: [],
        arrangements,
      },
      deadlines,
    },
    dates,
    versions: basic.versions.map((version) => ({ ...version, legal_brief: brief })),
    relationships,
    evidence,
    gaps: [...notes, ...basic.gaps].slice(0, 5),
    limitation: lifecycle ? `仅展示已核原题、文号、官方入口，以及${fromText}的日期与修改、废止关系；不作为完整政策解读。` : basic.limitation,
  });
}
