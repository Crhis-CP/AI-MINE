// The policy exam (TASK-1060) puts before its invigilator what a reader can read about a document on its page. This
// holds that text (modules/policy/backend/pipeline/exam/reader-text.ts) against the page itself, rendered as the site
// renders it with everything on it opened: every line of the exam stands on the page, under the heading it names, and
// everything the page says of a document is in the exam, but for the list below. A page that changes without it would
// leave the exam grading words no reader sees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { LawStatus, V3LawBrief } from "@amp/contracts/http/laws";
import { Policy } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createServer } from "vite";
import { briefAlone } from "../modules/policy/backend/laws/from-policy.ts";
import type { BriefBody } from "../modules/policy/backend/laws/shape.ts";
import { readerLines } from "../modules/policy/backend/pipeline/exam/reader-text.ts";
import { readerPolicy } from "../modules/policy/backend/reader-copy.ts";

const TODAY = "2026-12-22";
const file = (path: string) => fileURLToPath(new URL(`../apps/web/reader/${path}`, import.meta.url));
/** What is opened on a page is kept in lib/entry-state.ts: here every row, list and note is open. */
const OPENED = `export const useEntryState = (name, initial) =>
  [name.startsWith("open-") ? { includes: () => true } : typeof initial === "boolean" ? true : initial, () => {}];`;
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: "custom",
  plugins: [{ name: "everything-open", enforce: "pre", load: (id) => (id === file("lib/entry-state.ts") ? OPENED : null) }],
});
after(() => server.close());
const { default: LawPage } = await server.ssrLoadModule(file("routes/law.tsx"));

/** Words of the page that say nothing of what the document provides: its headings' notes, its tools, how our interpretation is coming on. */
const FURNITURE = [
  /^(?:返回|法律法规|看官方原文)$/,
  /^(?:只有基本信息|AI 解读，以官方原文为准|列出的每条都对过官方原文)$/,
  /^(?:这份还没有解读好|先看基本信息和官方原文。解读好了，改了什么、谁要做什么会出现在这里。)$/,
  /^没写“(?:原来|现行)”的，是(?:旧|现行)条文没有取到。$/,
  // How far off a day is: the day itself is in the exam.
  /^(?:\d+ 天|今天)$/,
];
/** Text as page and exam compare: the exam writes a line's parts with other punctuation, and every day with its year. */
const bare = (text: string) =>
  text
    .replace(/\u2060/gu, "")
    .replace(/\d{4}年(?=\d{1,2}月)/gu, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

function checkBrief(alone: BriefBody) {
  const {
    content_version: version,
    generated_at: _made,
    ...brief
  } = V3LawBrief.parse({
    ...alone,
    as_of: TODAY,
    content_version: "v",
    generated_at: `${TODAY}T00:00:00Z`,
  });
  const loaderData = { brief, version, title: [brief.headline], base: "https://example.invalid", text: null, variant: false };
  const router = createMemoryRouter([{ path: "*", element: createElement(LawPage, { loaderData }) }], { initialEntries: [`/policies/${brief.id}`] });
  let html: string;
  try {
    html = renderToStaticMarkup(createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
  const $ = cheerio.load(html);
  // The official words behind each line, what the page says of other documents, its buttons, and what it says over again
  // for a browser without scripts.
  $("noscript,blockquote,#law-path,#law-reports,button:not(.law-row),dialog,[aria-hidden=true],a .sr-only").remove();
  const lines = readerLines(alone, TODAY);
  const heading = bare($("#law-overview").text());
  const sections = $("section")
    .toArray()
    .map((section) => bare($(section).text()));
  for (const { section, text } of lines) {
    const inHeading = ["进度", "页首", "标题", "概要"].includes(section);
    const places = inHeading ? [heading] : sections.filter((words) => words.startsWith(section));
    assert.ok(
      places.some((words) => words.includes(bare(text))),
      `not on the page: ${section}｜${text}\n${places.join("\n") || $("body").text()}`,
    );
  }
  const exam = lines.map((line) => bare(line.section) + bare(line.text)).join("\n");
  for (const node of $("body").find("*").contents().toArray()) {
    if (node.type !== "text" || !bare(node.data)) continue;
    for (const text of node.data.replaceAll("\u2060", "").split(" · "))
      assert.ok(exam.includes(bare(text)) || FURNITURE.some((known) => known.test(text.trim())), `on the page and not in the exam: ${text}`);
  }
  return lines.map((line) => `${line.section}｜${line.text}`);
}
const check = (policy: Policy) => checkBrief(briefAlone(policy, TODAY));

const fixture = (name: string): Policy => Policy.parse(JSON.parse(readFileSync(new URL(`./fixtures/policy-public/${name}.json`, import.meta.url), "utf8")));
function changed(name: string, change: (policy: Policy) => void): Policy {
  const policy = structuredClone(fixture(name));
  change(policy);
  return Policy.parse(policy);
}
/** Where a document stands, as the record states it twice: with its basis, and in brief. */
function stand(policy: Policy, { nature, stage, force, repeal }: Record<"nature" | "stage" | "force" | "repeal", string>, label = policy.nature.label) {
  const said = (value: string) => (value === "unknown" ? { value, basis: null, evidence_ids: [] } : { value, basis: "原文", evidence_ids: ["e1"] });
  const legal = policy.legal_state;
  policy.evidence = fixture("complete").evidence;
  Object.assign(legal, { nature: said(nature), legislative_stage: said(stage), repeal: said(repeal), enforcement: { ...legal.enforcement, ...said(force) } });
  Object.assign(policy, {
    nature: { code: nature, label },
    legal_brief: { stage, in_force: { whole: "yes", partial: "partial", not_in_force: "no", unknown: "unknown" }[force], repeal },
  });
}
type Meaning = Parameters<typeof normalizeSourceTime>[0]["meaning"];
const day = (meaning: Meaning, date: string, basis = "原文") =>
  normalizeSourceTime(
    { meaning, raw: date, local_date: date, local_time: null, timezone: null, utc: null, precision: "date", basis, condition_text: null },
    { instantBasis: null, timezoneEvidence: null },
  );
const evidence_ids = ["e1"];
type Arrangement = Policy["legal_state"]["deadlines"][number];
const arrangement = (kind: NonNullable<Arrangement["kind"]>, date: string, text: string, more: Partial<Arrangement> = {}): Arrangement => ({
  kind,
  time: day(kind === "effective" || kind === "expires" ? kind : "deadline", date),
  text,
  scope: null,
  occurrence: "planned",
  condition: null,
  evidence_ids,
  ...more,
});
type Rule = NonNullable<Policy["rules"]>[number];
const rule = (item: string, change: Rule["change"], before: string | null, now: string | null, more: Partial<Rule> = {}): Rule => ({
  item,
  change,
  before,
  before_basis: before === null ? "not_stated" : "this_document",
  before_evidence_ids: before === null ? [] : evidence_ids,
  now,
  applies_to: null,
  clause_ref: "第1条",
  target: null,
  evidence_ids,
  ...more,
});

test("the fixtures of the public pages: a full interpretation and basic facts", () => {
  const full = check(fixture("complete"));
  assert.equal(full[0], "进度｜还没生效");
  assert.ok(full.some((line) => line.startsWith("谁要做什么｜参与指定融资活动的矿企：")));
  assert.ok(check(fixture("basic-facts")).every((line) => /^(?:进度|页首|标题|概要|要留意的|文件信息)｜/.test(line)));
});

test("an Argentine law read by rules alone: the days of its procedure, one of them worked out, and what it does to others", () => {
  const law = (effective: string, repeal: string) =>
    check(
      changed("basic-facts", (policy) => {
        policy.title = "关于矿业投资的第 27.801 号法律";
        policy.original_title = "Ley 27.801 RÉGIMEN DE INVERSIONES MINERAS";
        policy.instrument_number = "27.801";
        policy.published_time = day("published", "2026-12-04");
        stand(policy, { nature: "law", stage: "published", force: "unknown", repeal }, "法律");
        policy.dates = [
          { ...day("event", "2026-11-28"), event_kind: "adoption", occurrence: "occurred" },
          { ...day("signed", "2026-12-03"), event_kind: "promulgation", occurrence: "occurred" },
          { ...day("effective", effective, "原文未写明施行日，按《民商法典》第5条推算"), event_kind: "entry_into_force", occurrence: "planned" },
        ];
        policy.relationships = [
          { relation: "updates", target_policy_id: null, target_citation: "Ley N° 24.196", evidence_ids },
          { relation: "updates", target_policy_id: null, target_citation: "Ley N° 1.919", target_title_zh: "矿业法典", target_clause: "第22条", evidence_ids },
          { relation: "repeals", target_policy_id: "pol-other", target_citation: "Decreto N° 456/1997", evidence_ids },
        ];
        policy.gaps = ["附件清单尚未完整。", "省级细则尚未公布。"];
      }),
    );
  const ahead = law("2027-01-13", "unknown");
  for (const line of [
    "进度｜还没生效",
    "进度｜2026年12月4日公布 · 2027年1月13日生效",
    "文件信息｜签署 2026年12月3日",
    "文件信息｜修改了 Ley N° 24.196；矿业法典（Ley N° 1.919） · 第22条",
    "文件信息｜2027年1月13日 生效：原文未写明施行日，按《民商法典》第5条推算",
  ])
    assert.ok(ahead.includes(line), `${line}\n${ahead.join("\n")}`);
  assert.equal(law("2026-12-13", "unknown")[0], "进度｜是否有效，还没核实", "a day worked out that has gone by proves nothing");
  assert.equal(law("2026-12-13", "repealed")[0], "进度｜已经废止");
});

test("a draft, on its last day for comments and before; a document that took effect on the day it was published and runs out", () => {
  const draft = (until: string) =>
    check(
      changed("complete", (policy) => {
        policy.jurisdictions = [{ code: "CN", label: "中国", kind: "country" }];
        policy.title = policy.original_title = "矿山安全规定（征求意见稿）";
        stand(policy, { nature: "draft", stage: "consultation", force: "not_in_force", repeal: "unknown" }, "草案");
        policy.legal_state.publication = { value: "not_published", basis: "原文", evidence_ids, time: null };
        policy.legal_state.enforcement.arrangements = [];
        policy.legal_state.deadlines = [arrangement("comment_until", until, "提出意见的截止日"), arrangement("other", "2027-09-01", "试点结束")];
        policy.dates = [];
        policy.rules = [
          rule("安全出口", "changed", "至少两个", "至少三个"),
          rule("人员定位", "new", null, "每人一张卡"),
          rule("通风", "changed", null, "每班检查一次"),
        ];
      }),
    );
  const open = draft("2027-01-10");
  for (const line of [
    "进度｜正在征求意见",
    "怎么提意见｜到 2027年1月10日 可以提意见",
    "接下来｜2027年9月1日 试点结束",
    "打算改什么｜安全出口：现行 至少两个；拟改成 至少三个（第1条）",
    "打算改什么｜人员定位：现在没有；拟改成 每人一张卡（第1条）",
    "打算改什么｜通风：拟改成 每班检查一次（第1条）",
  ])
    assert.ok(open.includes(line), `${line}\n${open.join("\n")}`);
  assert.ok(draft(TODAY).includes("怎么提意见｜2026年12月22日 可以提意见"));
  const notice = check(
    changed("complete", (policy) => {
      stand(policy, { nature: "notice", stage: "published", force: "whole", repeal: "unknown" }, "通知");
      policy.published_time = day("published", "2026-11-20");
      policy.legal_state.enforcement.arrangements = [arrangement("effective", "2026-11-20", "自印发之日起施行", { occurrence: "occurred" })];
      policy.legal_state.deadlines = [arrangement("expires", "2031-11-19", "有效期五年")];
      policy.dates = [];
    }),
  );
  assert.deepEqual(notice.slice(0, 1), ["进度｜现在有效"]);
  assert.ok(notice.includes("进度｜2026年11月20日公布 · 当天生效 · 2031年11月19日到期"));
});

test("a draft that says how long it takes comments and never until which day; one whose days for comments are over", () => {
  const draft = (stage: string, more: Partial<Arrangement>) =>
    check(
      changed("complete", (policy) => {
        policy.title = policy.original_title = "矿山安全规定（征求意见稿）";
        stand(policy, { nature: "draft", stage, force: "not_in_force", repeal: "unknown" }, "草案");
        policy.legal_state.enforcement.arrangements = [];
        policy.legal_state.deadlines = [
          { ...arrangement("comment_until", "2026-12-01", "公开征求意见 30 天"), how: "发到 kuangshan@example.invalid", ...more },
        ];
        policy.dates = [];
        policy.gaps = ["公开征求意见 30 天，原文没写从哪天算起。", "附件没有取到。"];
      }),
    );
  const open = draft("proposed", { time: null });
  for (const line of ["进度｜还是草案，没有效力", "怎么提意见｜公开征求意见 30 天；发到 kuangshan@example.invalid", "要留意的｜附件没有取到。"])
    assert.ok(open.includes(line), `${line}\n${open.join("\n")}`);
  assert.ok(!open.some((line) => line.startsWith("要留意的｜公开征求意见")), "said once, where a reader looks for how to comment");
  const over = draft("consultation", {});
  assert.equal(over[0], "进度｜意见已截止，等正式发布");
  assert.ok(!over.some((line) => line.startsWith("怎么提意见｜")));
});

test("every kind of change, duty and day that a full interpretation can hold", () => {
  const lines = check(
    changed("complete", (policy) => {
      policy.headline_zh = "示例：特许费提到 5%";
      policy.instrument_label = "总统令";
      policy.instrument_number = "9/2026";
      const [impact] = policy.impacts;
      const duty = (id: string, who: string, more: Partial<Policy["impacts"][number]>) => ({
        ...impact!,
        id,
        affected_actor: who,
        impact: "提交季度报告",
        ...more,
      });
      policy.impacts = [
        duty("i1", "矿权人", { modality: "must", deadline_text: "登载后 15 个工作日内", consequence: "每晚一天罚 1%", clause_ref: "第4条" }),
        duty("i2", "勘探企业", { modality: "may", deadline: day("deadline", "2027-03-31"), exceptions: "小型矿山除外。" }),
        duty("i3", "承包单位", { modality: "must_not" }),
        duty("i4", "采石企业", { modality: "exempt" }),
      ];
      policy.rules = [
        rule("特许费", "changed", "3%", "5%", { applies_to: "锂和铜", target: { citation: "Ley 24.196", clause: "第22条" } }),
        rule("登记费", "new", null, "每份 100 比索"),
        rule("纸质申报", "removed", "一式三份", null),
        rule("申报", "changed", null, "每季度一次"),
        rule("管辖", "restated", null, "由矿业秘书处管"),
        // Where the quote stands in this document is not its place in the older one.
        rule("登记期限", "changed", "30 天", "60 天", { target: { citation: "Ley 24.585", clause: null } }),
      ];
      policy.scope = {
        kind: "project",
        project: { name: "示例项目", company: "示例公司", minerals: ["li", "cu"], investment: "6.13 亿美元", invest_by: "2028年9月1日", evidence_ids },
      };
      policy.legal_state.enforcement.arrangements = [];
      policy.legal_state.deadlines = [
        arrangement("apply_until", "2026-12-31", "提交申请", { who: "矿业企业" }),
        arrangement("comply_until", "2027-06-30", "达到新标准", { condition: "已取得资格" }),
        arrangement("file_until", "2027-07-08", "备案截止"),
      ];
      policy.dates = [day("effective", "2027-06-30", "按收到通知那天推算")];
      policy.relationships = (["updates", "corrects", "repeals", "implements", "related"] as const).map((relation) => ({
        relation,
        target_policy_id: null,
        target_citation: `Ley ${relation}`,
        evidence_ids,
      }));
      policy.attachment_inventory = ["附件一", "附件二"].map((title) => ({ ...policy.attachment_inventory[0]!, title }));
      policy.open_points = [{ kind: "not_stated", text: "细则哪天出，原文没写。" }];
    }),
  );
  for (const line of [
    "页首｜阿根廷 · 总统令 9/2026",
    "标题｜示例：特许费提到 5%",
    "接下来｜到 2026年12月31日 矿业企业：提交申请",
    "接下来｜最迟2027年6月30日 达到新标准（条件：已取得资格）",
    "接下来｜2027年7月8日 备案截止",
    "这个项目｜示例项目；投资额 6.13 亿美元；公司 示例公司；矿种 锂、铜；在哪 阿根廷；哪天前投够最低额 2028年9月1日",
    "变了什么｜特许费：原来 3%；改成 5%（锂和铜；第1条）",
    "变了什么｜原来的条文：Ley 24.196 · 第22条",
    "变了什么｜原来的条文：Ley 24.585",
    "变了什么｜登记费：以前没有；改成 每份 100 比索（第1条）",
    "变了什么｜纸质申报：原来 一式三份；改成 取消（第1条）",
    "变了什么｜申报：改成 每季度一次（第1条）",
    "变了什么｜管辖：由矿业秘书处管（第1条）",
    "谁要做什么｜承包单位：不得提交季度报告；什么情况下：仅当参与规则列明的融资活动且条件成立",
    "要留意的｜细则哪天出，原文没写。",
    "文件信息｜附件 附件一；附件二",
  ])
    assert.ok(lines.includes(line), `${line}\n${lines.join("\n")}`);
  assert.ok(lines.some((line) => line.startsWith("谁要做什么｜矿权人：必须提交季度报告；登载后 15 个工作日内；没做到：每晚一天罚 1%；")));
  assert.ok(lines.some((line) => line.startsWith("谁要做什么｜勘探企业：可以提交季度报告；2027年3月31日前；")));
});

test("a document the site has no Chinese title for", () => {
  const lines = check(
    readerPolicy(
      changed("basic-facts", (policy) => {
        policy.title = "文书 749/2024";
        policy.instrument_number = "749/2024";
        policy.original_title = "RÉGIMEN DE INCENTIVO PARA GRANDES INVERSIONES Decreto 749/2024";
      }),
    ),
  );
  assert.ok(lines.includes("标题｜RÉGIMEN DE INCENTIVO PARA GRANDES INVERSIONES Decreto 749/2024"));
});

test("where a document can stand is called what the page calls it", () => {
  const brief = briefAlone(fixture("complete"), TODAY);
  for (const status of LawStatus.options) checkBrief({ ...brief, status, comment_until: status === "consultation" ? "2027-01-10" : null });
});
