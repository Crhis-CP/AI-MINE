// What a statement of ours may say of the document itself (TASK-1064): the days and terms that the program has read, in a
// sentence of their own, and never another; for anybody else those days prove nothing. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { countedInOriginal, countedOtherwise } from "../modules/policy/backend/pipeline/interpretation/counted-from.ts";
import { asOne } from "../modules/policy/backend/pipeline/interpretation/numbered-rows.ts";
import { itselfIn, ownDate, saidOfItself } from "../modules/policy/backend/pipeline/interpretation/own-days.ts";

const KNOWN = [
    "成文日期：2026年12月18日",
    "公布日期：2026年12月20日",
    "开始施行：2027年1月1日",
    "有效期 5 年，到 2031年12月31日为止",
    "征求意见截止：2026年10月20日",
    "废止了其中的第5条：《关于公布目录的通知》（矿安〔2024〕7号）",
  ],
  RULES = itselfIn(KNOWN, "矿山水污染物排放管理办法");
/** "again": it only repeats what the page has; "wrong": the program has read otherwise; "other": it is not about that. */
function said(text: string, itself = RULES, as?: "summary" | "headline"): string {
  const { wrong, rest } = saidOfItself(text, itself, as);
  if (wrong !== null) return "wrong";
  return rest === text ? "other" : /[\p{L}\p{N}]/u.test(rest) ? rest.replace(/\s+/gu, "") : "again";
}
const all = (texts: readonly string[], expected: string, itself = RULES, as?: "summary" | "headline") => {
  for (const text of texts) assert.equal(said(text, itself, as), expected, text);
};

test("a sentence that only repeats the document's own days is told already", () => {
  all(
    [
      "办法从2027年1月1日起施行",
      "施行日期是2027年1月1日",
      "有效期5年",
      "有效期 5 年，到 2031年12月31日为止",
      "办法试行5年",
      "办法执行到2031年12月31日",
      "本办法2026年12月20日公布",
      "2026年12月20日公布，2026年12月18日印发",
      "意见征求到2026年10月20日",
      "公众可以在2026年10月20日前提出意见",
    ],
    "again",
  );
  assert.equal(said("办法从2027年1月1日起施行，探矿权人必须办理延续。"), "，探矿权人必须办理延续。");
  // As the original has it, with the number of the provision before it.
  assert.equal(said("第十二条 本办法自2027年1月1日起施行，有效期5年。监测记录应当长期保存。"), "。监测记录应当长期保存。");
  assert.equal(said("（三）本办法有效期5年，监测记录应当长期保存。"), "，监测记录应当长期保存。");
  assert.equal(said("第三条自2027年7月1日起施行。"), "other", "that article alone");
  // Behind a sentence on somebody a day without a subject may be theirs; a summary is about the document.
  const both = "探矿权人必须办理延续。2027年1月1日起施行，有效期5年。";
  assert.equal(said(both), "other");
  assert.equal(said(both, RULES, "summary"), "探矿权人必须办理延续。。");
  all(["现有矿山也要执行新的限值。2027年1月1日起执行。", "检测仪器到期要换；有效期5年。", "许可证持有人必须按新标准交费；2027年1月1日起生效"], "other");
  all(["2027年1月1日起施行。有效期5年。"], "again");
});

test("another day or term of the document itself is wrong, whatever the quote has", () => {
  all(
    [
      "办法从2027年7月1日起施行",
      "矿山水污染物排放办法2027年7月1日起施行",
      "办法从2027年7月1日起施行，新建矿山和现有矿山都要执行。",
      "《矿山水污染物排放管理办法》2027年7月1日起施行",
      "新标准从2027年7月1日起执行",
      "矿企要先登记，2027年7月1日起施行。",
      "办法有效期3年",
      "有效期：3 年",
      "试行两年",
      "公布之日起施行",
      "本办法自公布之日起施行",
      "本办法2026年12月19日公布",
      "办法已经生效",
      "草案尚未生效",
      // In other words, and with a part of the day.
      "办法从2027年7月1日起适用",
      "从2027年7月1日起，办法正式施行。",
      "办法从2027年7月起生效",
      "办法2028年起施行",
      "办法7月1日起施行",
      "办法明年1月1日起施行",
      "办法管用6年，到期要重新评估",
      "办法有效期到2030年底",
    ],
    "wrong",
  );
  all(["办法1月1日起施行", "办法2027年1月起施行", "从2027年1月1日起，办法正式施行", "办法有效期到2031年底"], "again");
  // A headline has no room to say whose day it is.
  all(["矿业租金新标准7月1日起生效", "每公顷500比索，7月1日起执行", "明年1月1日起施行"], "wrong", RULES, "headline");
  all(["现有矿山从2027年7月1日起执行新的限值"], "other");
});

test("a day of somebody or something else is not the document's, though it may be the same one", () => {
  all(
    [
      "从2027年1月1日起，企业要先登记",
      "企业要在2027年1月1日前完成整改",
      "现有矿山从2027年1月1日起执行新的排放限值",
      "三等以上尾矿库2027年1月1日起实施在线监测",
      "第三章2027年1月1日起施行",
      "其中第三章从2027年7月1日起施行",
      "《中华人民共和国矿产资源法》2025年7月1日起施行",
      "第89/2019号决议2027年7月1日起废止",
      "采矿许可证有效期5年",
      "勘查许可证（有效期5年）要延续的，到期30日前申请",
      "勘查许可证，有效期5年，要延续的到期30日前申请。",
      "勘查许可证有效期：3 年",
      "勘查合同从2026年12月18日起有效，租金也从那天起交",
      "旧许可证继续有效",
      "办法施行后6个月内完成整改",
      "本办法施行前已经开工的项目不用办",
      "企业必须立即执行停产决定",
      "建设单位要在2027年1月20日前答复公众意见",
      "出让公告2027年3月1日发布",
      "补贴执行到2027年12月31日",
    ],
    "other",
  );
});

const TAILINGS = itselfIn(
  ["成文日期：2026年12月18日", "公布日期：2026年12月20日", "开始施行：2027年1月1日", "有效期 5 年，到 2031年12月31日为止"],
  "某省尾矿库安全管理办法",
);
test("the document's own days and terms are known in everyday words too, and what is somebody else's is not taken for them", () => {
  all(
    [
      "这个办法要等到2027年7月1日才开始施行",
      "办法明确，2027年7月1日起施行",
      "这套新规定2027年下半年上路",
      "《某省尾矿库安全管理办法》2027年7月1日正式落地",
      "省里的新办法管3年",
      "办法的期限是3年",
      "办法三年后自动失效",
      "办法只适用到2028年底",
      "办法2030年12月31日废止",
      "本办法自2027年7月1日起至2030年6月30日止执行",
      "办法的施行时间推迟到2027年7月1日",
      "办法即日起施行",
      "办法公布满30天后施行",
      "本办法在全省范围内自2027年7月1日起施行",
      "全省自2027年7月1日起执行本办法",
      "办法有效期延长到2033年底",
      "办法暂定执行三年",
      "办法执行期为三年，从2027年1月1日算起",
      "办法2026年12月1日就公布了",
      "办法已于2027年1月1日生效",
      "办法现在还没生效",
      // It is called new, or somebody's, or by what it is about.
      "新的尾矿库管理办法自2027年7月1日起施行",
      "新修订的《某省尾矿库安全管理办法》自2027年7月1日起施行",
      "修订后的办法自2027年7月1日起施行",
      "这次出台的办法有效期3年",
      "省里出台的尾矿库办法有效期3年",
      "某省的尾矿库新规2027年7月1日起施行",
      "关于尾矿库的这份办法2027年7月1日起施行",
      "《尾矿库安全管理办法》2027年7月1日起施行",
    ],
    "wrong",
    TAILINGS,
  );
  all(
    [
      "办法2027年1月1日上路",
      "这部新规从2027年1月1日起管5年",
      "办法管到2031年底",
      "办法管5年，2031年12月31日到期",
      "办法2026年12月20日公布，2027年1月1日起施行，有效期5年",
      "本办法自2027年1月1日起至2031年12月31日止有效",
      "办法有效期五年，从2027年1月1日算起",
      "新修订的《某省尾矿库安全管理办法》自2027年1月1日起施行",
      "省里出台的尾矿库办法有效期5年",
      "《尾矿库安全管理办法》2027年1月1日起施行",
    ],
    "again",
    TAILINGS,
  );
  all(
    [
      "新建尾矿库从2027年7月1日起执行新的坝高要求",
      "企业要在2027年7月1日前按新办法登记",
      "安全评价报告有效期3年",
      "省厅每3年评估一次本办法",
      "在建尾矿库2027年7月1日起适用本办法",
      "2027年7月1日前建成的尾矿库不适用本办法",
      "停用3年后必须闭库",
      "安全生产许可证2027年7月1日后到期的，提前3个月申请延期",
      "旧办法2027年1月1日起废止",
      "上级的办法有效期3年",
      "办法施行前已经建成的尾矿库，3年内补办手续",
      "细则由省厅在2027年6月30日前印发",
      "过渡期3年，到2029年底",
      "尾矿库名录2027年3月31日前公布",
      "《某市尾矿库安全管理办法》2027年7月1日起施行",
      "《安全管理办法》2027年7月1日起施行",
      "新建的尾矿库2027年7月1日起施行在线监测",
    ],
    "other",
    TAILINGS,
  );
  all(["尾矿库新办法2027年7月1日施行", "尾矿库要装在线监测，7月1日起执行", "尾矿库安全新规管三年"], "wrong", TAILINGS, "headline");
  all(["已投用的尾矿库2027年7月1日起必须在线监测", "停用3年的尾矿库必须闭库"], "other", TAILINGS, "headline");
  all(["全省尾矿库有了新规矩。2027年7月1日起执行，管三年。", "尾矿库要装在线监测。办法有效期三年。"], "wrong", TAILINGS, "summary");
  assert.equal(
    said("已投用的尾矿库2027年7月1日起必须在线监测。本办法2027年1月1日起施行，有效期5年。", TAILINGS, "summary"),
    "已投用的尾矿库2027年7月1日起必须在线监测。。",
  );
  // A sentence of a summary that begins with the document goes on with it to its end.
  for (const [summary, expected] of [
    ["本办法规定了尾矿库的在线监测和安全评价，自2027年1月1日起施行。", "本办法规定了尾矿库的在线监测和安全评价，。"],
    ["省里出台了尾矿库安全管理办法，要求装在线监测，2027年1月1日起施行，有效期5年。", "省里出台了尾矿库安全管理办法，要求装在线监测，，。"],
    ["本办法规定了尾矿库的在线监测和安全评价，自2027年7月1日起施行。", "wrong"],
    ["省里出台了尾矿库安全管理办法，要求装在线监测，2027年1月1日起施行，有效期3年。", "wrong"],
  ] as const)
    assert.equal(said(summary, TAILINGS, "summary"), expected, summary);
});

test("a period of somebody is counted from what the original counts it from", () => {
  const misled = (ours: string, original: string) =>
    countedOtherwise(
      asOne(ours, true),
      TAILINGS,
      countedInOriginal([{ sentence: original, provision: original }], { spanish: !/\p{Script=Han}/u.test(original) }),
    ) !== null;
  const notice = "尾矿库运营单位应当自收到整改通知之日起30日内完成整改。",
    start = "尾矿库运营单位应当自本办法施行之日起30日内完成登记。",
    notified = "Los titulares deberán presentar la declaración dentro de los TREINTA (30) días de notificados.",
    begins = "Los titulares deberán inscribirse dentro de los TREINTA (30) días de la entrada en vigencia de la presente.",
    printed = "Los titulares deberán inscribirse en el plazo de TREINTA (30) días contados desde la publicación de la presente en el Boletín Oficial.",
    several = "尾矿库停用、变更或者发生事故的，应当在30日内报告。",
    listed = "尾矿库运营单位取得安全生产许可证的，应当自收到整改通知之日起30日内完成整改。",
    after = "尾矿库发生事故的，运营单位接到报告后，应当在30日内提交调查结果。",
    before = "安全生产许可证需要延期的，应当在有效期届满30日前提出申请。";
  for (const [ours, original, wrong] of [
    ["办法一施行，30日内要完成整改", notice, true],
    ["运营单位必须完成整改；30日内；办法生效之后", notice, true],
    ["运营单位最迟在办法施行后30日完成整改", notice, true],
    ["以办法施行为起点，30日内完成整改", notice, true],
    ["新规公布后30日内完成整改", notice, true],
    ["接到通知30日内要改完", notice, false],
    ["整改通知送达后，30日内完成整改", notice, false],
    ["运营单位要在30日内完成整改", notice, false],
    ["办法施行后，运营单位要在30日内登记", start, false],
    ["运营单位有30日时间登记，从办法施行那天算", start, false],
    ["合同签订后30日内登记", start, true],
    ["许可证到期后30日内登记", start, true],
    ["决议生效后30天内交申报表", notified, true],
    ["签合同后30天内交申报表", notified, true],
    ["被通知后30天内交申报表", notified, false],
    ["持证人要在决议生效后30天内登记", begins, false],
    ["收到通知后30天内登记", begins, true],
    ["在官方公报刊登后30天内登记", printed, false],
    ["停用后30日内报告", several, false],
    ["事故发生后30日内报告", several, false],
    // What the sentence says first is not what it is counted from.
    ["拿到许可证后30日内完成整改", listed, true],
    ["收到整改通知后30日内完成整改", listed, false],
    ["事故发生后30日内提交调查结果", after, true],
    ["接到报告后30日内提交调查结果", after, false],
    ["许可证有效期届满前30日申请延期", before, false],
  ] as const)
    assert.equal(misled(ours, original), wrong, `${ours} | ${original}`);
});

test("a day that was worked out is told with that remark alone, or in the words it was worked out from", () => {
  const silent = itselfIn([KNOWN[0]!, KNOWN[1]!, "生效日（原文没有写，按一般规则推算）：2026年12月29日"], "RESOLUCIÓN N° 77/2026");
  all(["决议从2026年12月29日起生效，探矿许可持有人要登记", "第77/2026号决议2026年12月29日起生效", "2026年12月29日起生效。"], "wrong", silent);
  const next = itselfIn([KNOWN[0]!, KNOWN[1]!, "开始施行：2026年12月21日"], "RESOLUCIÓN N° 77/2026");
  all(["公布次日起生效", "第77/2026号决议2026年12月21日起生效"], "again", next);
  all(["决议自公布之日起生效"], "wrong", next);
  all(["第78/2026号决议2026年12月29日起生效"], "other", next);
  const counted = itselfIn(
    [
      "成文日期：2026年4月13日",
      "开始施行：2026年5月14日（推算：原文只写“自发布之日起30日后施行”，按成文那天（2026年4月13日）算）",
      "有效期 3 年，到 2029年5月13日为止",
    ],
    "关于印发《某办法》的通知",
  );
  all(["2026年5月14日起施行，有效期3年。", "印发之日起30日后施行", "《某办法》2026年5月14日起施行"], "again", counted);
  all(["2026年4月13日起施行"], "wrong", counted);
  const undated = itselfIn(["公布日期：2026年12月20日", "生效时间：公布后满 10 个工作日起施行，原文没有写具体日期。"], "RESOLUCIÓN N° 77/2026");
  all(["公布后满 10 个工作日起施行。"], "again", undated);
  all(["公布后满 15 个工作日起施行。", "公布之日起施行"], "wrong", undated);
  all(
    ["从公布之日起施行"],
    "wrong",
    itselfIn(["这是官方发布的草案", "草案里写的施行安排：“自公布之日起施行”，以正式公布的为准。"], "《某办法（征求意见稿）》"),
  );
});

test("a date in the calendar that is only the document's own is on its page already", () => {
  const told = (what: string, date: string, who: string | null = null) => ownDate({ what, who, date }, RULES);
  for (const [what, date, who] of [
    ["本办法施行", "2027-01-01"],
    ["施行", "2027-01-01", "本办法"],
    ["本办法施行", "2027-01-01", "企业"],
    ["公布", "2026-12-20"],
    ["有效期届满", "2031-12-31"],
    ["公开征求意见截止", "2026-10-20", "公众"],
  ] as const)
    assert.equal(told(what, date, who), "same", what);
  for (const [what, date] of [
    ["本办法施行", "2027-07-01"],
    ["开始执行", "2027-07-01"],
    ["有效期届满", "2027-01-01"],
    ["公开征求意见截止", "2027-01-01"],
    ["办法全面施行", "2027-07-01"],
    ["办法起效", "2027-07-01"],
    ["本办法各项要求开始执行", "2027-07-01"],
    ["新修订的《矿山水污染物排放管理办法》正式施行", "2027-07-01"],
  ] as const)
    assert.equal(told(what, date), "another", what);
  for (const [what, date, who] of [
    ["施行", "2027-01-01", "第三章"],
    ["开始执行", "2027-07-01", "现有矿山"],
    ["失效", "2031-12-31", "旧许可证"],
    ["旧许可证失效", "2031-12-31"],
    ["完成整改", "2027-01-01"],
    ["实施监测计划", "2027-01-01"],
    ["在线监测全面实施", "2027-07-01"],
    ["新的排放限值开始执行", "2027-07-01"],
  ] as const)
    assert.equal(told(what, date, who), null, what);
});
