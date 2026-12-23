/**
 * What a reader can read about a document on its page (modules/policy/web/features/PolicyDetail.tsx, Chinese interface),
 * as lines for the invigilator of the policy exam (TASK-1060). Only what the page shows: a field no reader sees cannot
 * earn a point, and neither can the official text or its translation beside the interpretation, because the exam asks
 * whether our own words are right. apps/web/tests/policy-exam-page.test.ts renders the page and holds these lines
 * against it, so a change of the page that forgets this file fails there.
 */
import type { Policy } from "@amp/contracts/http/public";
import { beijingDate, beijingTime } from "@amp/contracts/time";

type Time = Policy["published_time"];
type Arrangement = Policy["legal_state"]["deadlines"][number];

/** One statement of the page: the heading it stands under and its words. */
export interface ReaderLine {
  section: "页首" | "标题" | "进度" | "说明" | "概要" | "规定了什么" | "涉及谁" | "时间" | "与其他法规的关系" | "尚待明确" | "附件";
  text: string;
}

const NATURES: Record<string, string> = {
  law: "法律",
  regulation: "法规",
  amendment: "修正",
  draft: "草案",
  notice: "通知",
  guidance: "指引",
  treaty: "条约",
  judgment: "裁决",
};
const RELATIONS = { updates: "修订", corrects: "更正", repeals: "废止", implements: "实施", related: "相关" };
const ATTACHMENT = { complete: "已取得", missing: "尚未取得", restricted: "未获展示许可", not_required: "非必要附件", blocked_capacity: "尚未完成处理" };
const EVENTS: Record<string, string> = {
  original_publication: "首次公布",
  substantive_change: "实质变化",
  registration: "登记",
  other: "其他日期事件",
  adoption: "立法机关通过",
  promulgation: "行政颁布",
  entry_into_force: "施行日期",
  repeal: "已废止",
};
/** The kinds of dated record the page lists after the legal dates. */
const RECORDS = ["published", "updated", "signed", "registered", "formally_published", "compiled", "public_inspection", "event"];

/** This site's own times are read on the Beijing calendar; a source's date stays as the source wrote it. */
const OWN_TIMES = ["site_public", "checked", "discovered"];
/** The date column of an official list, not a clock. */
const MIDNIGHT = /^00:00(?::00(?:\.0+)?)?$/;

function day(time: Time | null | undefined): string | null {
  if (!time || time.precision === "unknown") return null;
  return OWN_TIMES.includes(time.meaning) ? (time.beijing_date ?? time.local_date) : (time.local_date ?? time.beijing_date);
}
function clock(time: Time | null | undefined): string | null {
  if (!time?.utc || (time.precision !== "minute" && time.precision !== "second") || MIDNIGHT.test(time.local_time ?? "")) return null;
  return `${beijingDate(time.utc)} ${beijingTime(time.utc)}（北京时间）`;
}
const moment = (time: Time | null | undefined) => clock(time) ?? day(time);
/** A date written out, as the sections of the interpretation write it. */
function written(time: Time | null | undefined): string | null {
  const parts = clock(time) ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(day(time) ?? "");
  return parts ? `${Number(parts[1])} 年 ${Number(parts[2])} 月 ${Number(parts[3])} 日` : moment(time);
}
const joined = (parts: Array<string | null | undefined | false>) => parts.filter(Boolean).join(" · ");
const squashed = (text: string) => text.replace(/\s+/g, "").toLowerCase();
/** A value inside a sentence, without the full stop it came with. */
const bare = (value: string) => value.replace(/[\s。．.；;，,]+$/u, "");

/** “DECRETO 719/26 - P1/3”: the marker of a document printed in parts. */
const PART = /\s*(?:[-–—]\s*)?\(?\s*P(?:arte?)?\.?\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*\)?\s*$/i;
function title(policy: Policy) {
  const { instrument_number: number, original_title: official } = policy;
  // “文书 749/2024” is what a document without a Chinese title is called: the page shows the official title instead.
  const main = !policy.title.trim() || (number && policy.title === `文书 ${number}`) ? official : policy.title;
  const part = PART.exec(main);
  const shown = part ? main.slice(0, part.index).trim() || main : main;
  const bareOfficial = official.replace(PART, "").trim();
  const bareNumber = number?.replace(PART, "").trim() ?? "";
  return {
    shown: part ? `${shown} 第 ${Number(part[1])}/${Number(part[2])} 部分` : shown,
    official: bareOfficial && squashed(bareOfficial) !== squashed(shown) ? official : null,
    number: bareNumber && !squashed(shown).includes(squashed(bareNumber)) ? number : null,
  };
}

type Dated = Policy["dates"][number];
/** The steps of an Argentine document in the gazette (lifecycle.ts argentineStages), or null for any other. */
function argentineSteps(policy: Policy): Array<{ label: string; date: Dated | null; state: "occurred" | "planned" | "computed" | "none" }> | null {
  if (policy.jurisdictions[0]?.code !== "AR" || policy.legal_brief.stage !== "published") return null;
  const step = (label: string, date: Dated | undefined, undated: "occurred" | "none" = "occurred") => ({
    label,
    date: date ?? null,
    state: !date ? undated : date.occurrence === "occurred" ? ("occurred" as const) : /推算/.test(date.basis) ? ("computed" as const) : ("planned" as const),
  });
  const event = (kind: string) => policy.dates.find((date) => date.event_kind === kind);
  const law = policy.nature.code === "law" || /^\s*ley\b/i.test(policy.original_title);
  const repealed = event("repeal") || policy.legal_brief.repeal === "repealed";
  return [
    ...(law
      ? [step("国会通过（Sancionada）", event("adoption")), step("行政颁布（Promulgada）", event("promulgation"))]
      : [
          step(
            "签发",
            policy.dates.find((date) => date.meaning === "signed" || date.event_kind === "promulgation"),
          ),
        ]),
    step("公报公布", event("original_publication")),
    step("施行", event("entry_into_force"), "none"),
    ...policy.dates.filter((date) => date.event_kind === "substantive_change").map((date) => step("已修订", date)),
    ...(repealed ? [step("已废止", event("repeal"))] : policy.legal_brief.repeal === "partly_repealed" ? [step("部分废止", undefined)] : []),
  ];
}

const earliest = (times: Array<Time | null | undefined>) =>
  times
    .filter((time): time is Time => !!time && time.precision !== "unknown")
    .sort((a, b) => (a.beijing_date ?? "9999").localeCompare(b.beijing_date ?? "9999"))[0] ?? null;
/** The five stages of any other document (review.ts lifecycleOf); null when the record states neither a stage nor a date. */
function steps(policy: Policy): Array<{ label: string; time: Time | null; now: boolean }> | null {
  const { legal_state: legal, legal_brief: brief } = policy;
  const stages = ["proposed", "consultation", "adopted", "published", "in_force"] as const;
  const current = brief.in_force === "yes" || brief.in_force === "partial" ? "in_force" : brief.stage === "unknown" ? null : brief.stage;
  const reached = current ? stages.indexOf(current) : -1;
  const dated = (kinds: string[], meanings: string[]) =>
    earliest(policy.dates.filter((time) => (time.event_kind ? kinds.includes(time.event_kind) : meanings.includes(time.meaning))));
  const times: Record<(typeof stages)[number], Time | null> = {
    proposed: null,
    consultation: null,
    adopted: dated(["adoption"], []),
    published:
      dated(["promulgation"], []) ??
      (reached >= 3
        ? ((legal.publication.value === "published" ? legal.publication.time : null) ??
          dated([], ["formally_published", "published"]) ??
          earliest([policy.published_time]))
        : null),
    in_force: earliest([...legal.enforcement.arrangements.map((row) => row.time), dated(["entry_into_force"], ["effective"])]),
  };
  if (!current && !Object.values(times).some(Boolean)) return null;
  const labels = {
    proposed: "拟议",
    consultation: "征求意见",
    adopted: "通过",
    published: "公布",
    in_force: brief.in_force === "partial" ? "部分施行" : "施行",
  };
  return stages.map((stage) => ({ label: labels[stage], time: times[stage], now: stage === current }));
}
function progress(policy: Policy): string[] {
  const argentine = argentineSteps(policy);
  if (argentine) {
    const current = argentine.map((step) => step.state).lastIndexOf("occurred");
    return [
      ...argentine.map(({ label, date, state }, index) => {
        const on = day(date);
        return `${label} ${on ?? "—"}${on && state === "computed" ? "（推算）" : on && state === "planned" ? "（计划）" : ""}${index === current ? "（当前）" : ""}`;
      }),
      ...(argentine.some((step) => step.state === "computed") ? ["施行日原文未写明，按阿根廷《民商法典》第5条推算，以官方原文为准。"] : []),
    ];
  }
  return (steps(policy) ?? []).map(({ label, time, now }) => `${label} ${day(time) ?? "—"}${now ? "（当前）" : ""}`);
}

/** Why there is no complete interpretation (PolicyUI.tsx stateText and the note above the summary). */
function note(policy: Policy): string {
  const { reading } = policy;
  const waiting = reading && ["pending", "in_progress"].includes(reading.state);
  if (waiting && reading.completed_blocks > 0 && reading.mode === "ai_translation") return "中文译文还在整理，先显示已完成的部分；完整解读暂不可用。";
  if (policy.attachment_inventory.some((row) => row.decisive && row.status === "blocked_capacity")) return "决定性附件尚未取得，完整解读暂不可用";
  if (policy.attachment_inventory.some((row) => row.decisive && row.status === "missing")) return "决定性附件尚未取得，完整解读不可用";
  if (waiting) return "中文正文尚未提供，可先查看官方原文";
  if (policy.interpretation_state !== "basic_facts") return "完整解读暂不可用";
  return "已核实基本事实；完整解读暂不可用";
}

function dates(policy: Policy): string[] {
  const { legal_state: legal } = policy;
  const occurrence = { occurred: "原文确认已发生", planned: "计划", conditional: "附条件", unknown: null };
  const line = (label: string, when: string | null, what: string | null, remark: string) =>
    `${label} ${[when, what].filter(Boolean).join("　")}${remark && ` · ${remark}`}`;
  const arrangements = (label: string, rows: Arrangement[]) =>
    rows.map((row) => line(label, written(row.time), row.text, joined([occurrence[row.occurrence], row.scope, row.condition && `条件：${row.condition}`])));
  const publication = legal.publication.value === "published" ? legal.publication.time : null;
  return [
    ...(publication && written(publication) ? [line("公布", written(publication), null, "")] : []),
    ...arrangements("施行", legal.enforcement.arrangements),
    ...arrangements("适用", legal.applicability),
    ...arrangements("截止", legal.deadlines),
    ...(legal.repeal.value === "unknown" ? [] : [line("废止", null, legal.repeal.value === "repealed" ? "已废止" : "部分废止", "")]),
    ...policy.dates
      .filter((time) => RECORDS.includes(time.meaning) && time.precision !== "unknown")
      .filter((time) => !(publication && !time.event_kind && time.meaning === publication.meaning && time.local_date === publication.local_date))
      .map((time) =>
        line(
          EVENTS[time.event_kind ?? ""] ?? time.meaning_label,
          written(time),
          null,
          joined([time.occurrence && (time.occurrence === "occurred" ? "已发生" : "计划"), time.condition_text && `条件：${time.condition_text}`]),
        ),
      ),
  ];
}

function concern(impact: Policy["impacts"][number]): string {
  const actor = bare(impact.affected_actor);
  const activity = bare(impact.activity);
  const deadline = written(impact.deadline);
  return [
    impact.effect_mode === "direct"
      ? `从条文看，直接涉及${actor}，活动是${activity}。`
      : impact.legal_actor !== impact.affected_actor
        ? `从条文看，间接涉及${actor}，活动是${activity}；承担法定义务的是${bare(impact.legal_actor)}。`
        : `从条文看，间接涉及${actor}，活动是${activity}。`,
    `适用条件：${bare(impact.condition)}。`,
    impact.exceptions && `例外：${bare(impact.exceptions)}。`,
    deadline && `期限：${deadline}。`,
  ]
    .filter(Boolean)
    .join("");
}

/** The page of a record as the read interface gives it (reader-copy.ts readerPolicy), top to bottom. */
export function readerLines(policy: Policy): ReaderLine[] {
  const complete = policy.interpretation_state === "complete";
  const name = title(policy);
  const version = policy.versions.find((row) => row.id === policy.selected_policy_version_id)?.version_label;
  const lead = (complete ? policy.guide : null) ?? policy.summary;
  const changed = policy.sort_kind === "substantive_change" ? moment(policy.sort_time) : null;
  const shown: Array<[ReaderLine["section"], Array<string | null | undefined | false>]> = [
    [
      "页首",
      [
        joined([
          policy.jurisdictions.map((place) => place.label).join("、"),
          policy.authority.name,
          policy.nature.code !== "unknown" && (NATURES[policy.nature.code] ?? policy.nature.label),
          name.number,
          version && !/^本站(?:存档第 \d+ 版|取得修订 \d+（法定版本标签未核实）)$/.test(version) && version,
        ]),
      ],
    ],
    ["标题", [name.shown, name.official]],
    ["进度", progress(policy)],
    [
      "页首",
      [
        joined([
          moment(policy.published_time) && `来源发布 ${moment(policy.published_time)}`,
          moment(policy.first_public_at) && `本站公开 ${moment(policy.first_public_at)}`,
          day(policy.source_checked_at) && `原文最近核对 ${day(policy.source_checked_at)}`,
          changed && `原文确认的变化日期 ${changed}`,
          policy.is_backfill && "补录 · 按原文真实日期呈现",
          policy.legal_brief.repeal === "repealed" ? "本文件已废止。" : policy.legal_brief.repeal === "partly_repealed" && "本文件部分废止。",
        ]),
      ],
    ],
    ["说明", [!complete && note(policy)]],
    ["概要", [lead]],
    ["规定了什么", complete ? policy.main_points.map((point) => `${point.text}（${point.clause_ref}）`) : []],
    ["涉及谁", complete ? policy.impacts.map(concern) : []],
    ["时间", dates(policy)],
    ["与其他法规的关系", policy.relationships.map((row) => `${RELATIONS[row.relation]} ${row.target_citation}`)],
    ["尚待明确", policy.gaps],
    ["附件", policy.attachment_inventory.map((row) => joined([row.title, ATTACHMENT[row.status], row.decisive && "决定性附件"]))],
  ];
  return shown.flatMap(([section, texts]) => texts.flatMap((text) => (text ? [{ section, text }] : [])));
}
