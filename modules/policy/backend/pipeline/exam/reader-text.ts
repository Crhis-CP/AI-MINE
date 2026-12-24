/**
 * What a reader can read about a document on its page (apps/web/reader/routes/law.tsx, Chinese interface), as lines for
 * the invigilator of the policy exam (TASK-1060). They are made of the answer the page itself is made of
 * (laws/from-policy.ts), a document of the library taken by itself: a field no reader sees cannot earn a point. Three
 * things are left out: what the page says of other documents; the official words behind a line and the official text,
 * because the exam asks whether our own words are right; and whether a full interpretation is there yet. Days carry their
 * year, which the page leaves off where it is clear: a reader knows what day it is, the invigilator does not.
 * tests/policy-exam-page.test.ts renders the page and holds these lines against it, so a change of the page
 * that forgets this file fails there.
 */
import type { LawChange, LawDay, LawDuty, LawPlace, LawRelation, LawStatus } from "@amp/contracts/http/laws";
import { addDays } from "@amp/contracts/time";
import type { BriefBody } from "../../laws/shape.ts";

/** One statement of the page: the heading it stands under and its words. “进度” is where the document stands, and since when. */
export interface ReaderLine {
  section:
    | "进度"
    | "页首"
    | "标题"
    | "概要"
    | "怎么提意见"
    | "接下来"
    | "这个项目"
    | "变了什么"
    | "定了什么"
    | "打算改什么"
    | "谁要做什么"
    | "要点"
    | "要留意的"
    | "文件信息";
  text: string;
}

const STATUS: Record<LawStatus, string> = {
  consultation: "正在征求意见",
  consultation_closed: "意见已截止，等正式发布",
  draft: "还是草案，没有效力",
  final_published: "正式文本已经公布",
  not_in_force: "还没生效",
  in_force: "现在有效",
  one_project: "只管这一个项目",
  expired: "已经到期",
  repealed: "已经废止",
  unknown: "是否有效，还没核实",
};
const MODALITY: Record<NonNullable<LawDuty["modality"]>, string> = { must: "必须", may: "可以", must_not: "不得", exempt: "不用" };
const RELATION: Record<LawRelation["relation"], string> = {
  updates: "修改了",
  corrects: "更正了",
  repeals: "废止了",
  implements: "依据",
  related: "相关文件",
};
const PROPOSED_RELATION: Partial<typeof RELATION> = { updates: "拟修改", corrects: "拟更正", repeals: "拟废止" };

type Texts = Array<string | null | undefined | false>;
const joined = (parts: Texts, by = " · ") => parts.filter(Boolean).join(by);
const aside = (text: string) => text && `（${text}）`;
/** 2026年12月31日 */
function written(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return `${year}年${month}月${day}日`;
}
const placeName = ({ label, parent }: LawPlace) => (parent ? `${parent.label} ${label}` : label);

const DEADLINES: ReadonlyArray<LawDay["kind"]> = ["comment", "apply", "comply", "file", "pay", "invest"];
/** Up to this many days away the first day is counted down to: “到 12月31日”; the others say what kind of day they are. */
const COUNTED_DOWN = 60;
function dayLine({ date, kind, who, what, condition, derived, quote }: LawDay, first: boolean, today: string): string {
  const on = written(date);
  const last = DEADLINES.includes(kind) && !/(?:截止日?|最后一天|期限)$/.test(what);
  const when =
    first && date <= addDays(today, COUNTED_DOWN) ? (date === today ? on : `到 ${on}`) : !last ? on : /[日底]前/.test(quote ?? "") ? `${on}前` : `最迟${on}`;
  return `${when} ${who && !what.includes(who) ? `${who}：` : ""}${what}${aside(condition ? `条件：${condition}` : "")}${aside(derived ? `推算：${derived}` : "")}`;
}

type Block = "变了什么" | "定了什么" | "打算改什么";
function changeLines(changes: readonly LawChange[], draft: boolean): { block: Block; lines: string[] } {
  const compares = changes.some((change) => change.before_state === "earlier" || change.change === "removed");
  const block = draft ? "打算改什么" : compares ? "变了什么" : "定了什么";
  /** Beside rules that did change, one only written out again stands as it reads now. */
  const allRestated = changes.every((change) => change.change === "restated");
  const line = ({ item, before, before_state, now, change, note, clause }: LawChange) => {
    const compared = block !== "定了什么" && (allRestated || change !== "restated");
    const was =
      before_state === "earlier" && before ? `${draft ? "现行" : "原来"} ${before}；` : before_state === "none" ? `${draft ? "现在" : "以前"}没有；` : "";
    const said = now ?? (change === "removed" ? "取消" : "");
    return `${item}：${compared ? `${was}${draft ? "拟改成" : "改成"} ` : ""}${said}${aside(joined([note, clause], "；"))}`;
  };
  const earlier = ({ before_from }: LawChange) => (before_from?.quote ? [`原来的条文：${joined([before_from.title, before_from.clause])}`] : []);
  return { block, lines: changes.flatMap((change) => [line(change), ...earlier(change)]) };
}

function dutyLine({ who, modality, action, when, otherwise, condition, exceptions, clause }: LawDuty): string {
  const by = when && (/^\d{4}-\d{2}-\d{2}$/.test(when) ? `${written(when)}前` : when);
  const limits = [by, otherwise && `没做到：${otherwise}`, condition && `什么情况下：${condition}`, exceptions && `例外：${exceptions}`];
  return `${joined([`${who}：${modality ? MODALITY[modality] : ""}${action}`, ...limits], "；")}${aside(clause ?? "")}`;
}

/** The page of one document of the library, top to bottom; `today` is the day it is read on. */
export function readerLines(brief: BriefBody, today: string): ReaderLine[] {
  const { status, published, effective, expires, comment_until, project, relations, attachments } = brief;
  const draft = status === "consultation" || status === "consultation_closed" || status === "draft" || status === "final_published";
  const { block, lines } = changeLines(brief.changes, draft);
  const related = (relation: LawRelation["relation"]) => relations.filter((row) => row.relation === relation).map((row) => joined([row.title, row.clause]));
  /** Which of the page's days it is that we worked out. */
  const use = (value: string) =>
    [
      [value === effective, "生效"],
      [value === expires, "到期"],
      [value === comment_until, "怎么提意见"],
      [brief.duties.some(({ when }) => when === value), "谁要做什么"],
      [brief.dates.some(({ date }) => date === value), "接下来"],
    ].find(([here]) => here)?.[1] as string | undefined;
  const shown: Array<[ReaderLine["section"], Texts]> = [
    ["进度", [STATUS[status]]],
    ["页首", [joined([placeName(brief.place), brief.label !== brief.headline && brief.label])]],
    ["标题", [brief.headline]],
    ["概要", [brief.summary]],
    [
      "进度",
      [
        joined([
          published && `${written(published)}公布`,
          effective && (effective === published ? "当天生效" : `${written(effective)}生效`),
          expires && status !== "expired" && status !== "repealed" && `${written(expires)}到期`,
        ]),
      ],
    ],
    [
      "怎么提意见",
      status === "consultation" || status === "draft"
        ? [comment_until && `${comment_until === today ? "" : "到 "}${written(comment_until)} 可以提意见`, brief.comment_how]
        : [],
    ],
    ["接下来", brief.dates.filter(({ kind, date }) => !(kind === "comment" && date === comment_until)).map((day, i) => dayLine(day, i === 0, today))],
    [
      "这个项目",
      [
        project &&
          joined(
            [
              project.name,
              project.investment && `投资额 ${project.investment}`,
              project.company && `公司 ${project.company}`,
              project.minerals.length > 0 && `矿种 ${project.minerals.join("、")}`,
              `在哪 ${placeName(project.place)}`,
              project.invest_by && `哪天前投够最低额 ${written(project.invest_by)}`,
            ],
            "；",
          ),
      ],
    ],
    [block, lines],
    ["谁要做什么", brief.duties.map(dutyLine)],
    ["要点", [brief.guide, ...brief.points.map(({ text, clause }) => `${text}${aside(clause ?? "")}`)]],
    ["要留意的", brief.open],
    [
      "文件信息",
      [
        brief.title !== brief.headline && `标题 ${brief.title}`,
        brief.original_title !== null && brief.original_title !== brief.title && `官方标题 ${brief.original_title}`,
        `发布机关 ${brief.authority}`,
        brief.number !== null && `文号 ${brief.number}`,
        brief.signed && `签署 ${written(brief.signed)}`,
        published && `公布 ${written(published)}`,
        !draft && `生效 ${effective ? written(effective) : "还没核实"}`,
        expires && `到期 ${written(expires)}`,
        ...(Object.keys(RELATION) as Array<LawRelation["relation"]>).map(
          (relation) => related(relation).length > 0 && `${(draft && PROPOSED_RELATION[relation]) || RELATION[relation]} ${related(relation).join("；")}`,
        ),
        attachments.length > 0 && `附件 ${attachments.map(({ title }) => title).join("；")}`,
        ...brief.derived.map(({ value, how }) => `${written(value)} ${joined([use(value), how], "：")}`),
      ],
    ],
  ];
  return shown.flatMap(([section, texts]) => texts.flatMap((text) => (text ? [{ section, text }] : [])));
}
