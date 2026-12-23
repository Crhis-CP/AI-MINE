// The policy exam (TASK-1060) puts before its invigilator what a reader can read about a document on its page. This
// holds that text (modules/policy/backend/pipeline/exam/reader-text.ts) against the page itself, rendered as the site
// renders it: every line of the exam stands on the page, and everything the page says of a document is in the exam,
// but for the list below. A page that changes without it would leave the exam grading words no reader sees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Policy } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import * as cheerio from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: "custom" });
after(() => server.close());
const load = (file: string) => server.ssrLoadModule(fileURLToPath(new URL(`../../../modules/policy/${file}`, import.meta.url)));
const route = await load("web/policy.tsx");
const readerLines = (await load("backend/pipeline/exam/reader-text.ts")).readerLines as (policy: Policy) => { section: string; text: string }[];

/** Words of the page that say nothing of what the document provides. The passages quoted from the official text are left out with the text itself: the exam asks whether our own words are right. */
const FURNITURE = [
  /^← 返回(?:法规政策动态)?$/,
  /^(?:查看)?官方原文$/,
  /^(?:收藏|版本记录|解读|原文|尚未显示|政策脉络 →)$/,
  /^这份文书的全文没有在本站显示。$/,
  /^本页是对法规文本的整理，由 AI 辅助生成，/,
  /^(?:概要|规定了什么|涉及谁|时间|与其他法规的关系|尚待明确|附件|相关报道|原文摘录)$/,
];
/** Text as page and exam compare: the exam writes a line's parts with other punctuation, and marks the current step in brackets. */
const bare = (text: string) => text.replace(/当前|[\s\p{P}\p{S}]+/gu, "");

function check(policy: Policy) {
  const router = createMemoryRouter([{ id: "policy", path: "*", element: createElement(route.default) }], {
    initialEntries: ["/policies/x"],
    hydrationData: {
      loaderData: { policy: { policy, history: false, initialReading: null, initialReadingFailed: false, comparison: null, compareRequested: false } },
    },
  });
  let html: string;
  try {
    html = renderToStaticMarkup(createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
  const $ = cheerio.load(html);
  // The official text beside the interpretation, its quoted passages, and the closing notes.
  $("#pr-src,#evidence,[data-pr-disclaimer],[data-pr-disclaimer] ~ p").remove();
  const lines = readerLines(policy);
  const withClauses = bare($("body").text());
  // The clause a sentence rests on: part of what a main point says, and only a way into the text everywhere else.
  $(".pr-ref,.pr-ref-plain").remove();
  const page = bare($("body").text());
  for (const line of lines)
    assert.ok(page.includes(bare(line.text)) || withClauses.includes(bare(line.text)), `not on the page: ${line.section}｜${line.text}\n${$("body").text()}`);
  const exam = lines.map((line) => bare(line.text)).join("\n");
  for (const node of $("body").find("*").contents().toArray()) {
    if (node.type !== "text" || !bare(node.data)) continue;
    const text = node.data.replace(/↗/u, "").trim();
    assert.ok(exam.includes(bare(text)) || FURNITURE.some((known) => known.test(text)), `on the page and not in the exam: ${text}`);
  }
  return lines.map((line) => `${line.section}｜${line.text}`);
}

const fixture = (name: string): Policy =>
  Policy.parse(JSON.parse(readFileSync(new URL(`../../../tests/fixtures/policy-public/${name}.json`, import.meta.url), "utf8")));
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
const day = (meaning: Meaning, date: string, condition: string | null = null, basis = "原文") =>
  normalizeSourceTime(
    { meaning, raw: date, local_date: date, local_time: null, timezone: null, utc: null, precision: "date", basis, condition_text: condition },
    { instantBasis: null, timezoneEvidence: null },
  );
const minute = (meaning: Meaning, date: string, time: string) =>
  normalizeSourceTime(
    {
      meaning,
      raw: `${date} ${time} UTC`,
      local_date: date,
      local_time: time,
      timezone: "UTC",
      utc: `${date}T${time}:00Z`,
      precision: "minute",
      basis: "原文",
      condition_text: null,
    },
    { instantBasis: "explicit", timezoneEvidence: "原文" },
  );
const place = (code: string, label: string): Policy["jurisdictions"] => [{ code, label, kind: "country" }];
const note = (lines: readonly string[]) => lines.find((line) => line.startsWith("说明｜"));

test("the fixtures of the public pages: a full interpretation and basic facts", () => {
  assert.equal(note(check(fixture("complete"))), undefined);
  assert.equal(note(check(fixture("basic-facts"))), "说明｜决定性附件尚未取得，完整解读不可用");
});

test("an Argentine law with every step of its procedure, amended and repealed since", () => {
  const lines = check(
    changed("basic-facts", (policy) => {
      policy.title = "关于矿业投资的第 27.801 号法律";
      policy.original_title = "Ley 27.801 RÉGIMEN DE INVERSIONES MINERAS";
      policy.instrument_number = "27.801";
      stand(policy, { nature: "law", stage: "published", force: "unknown", repeal: "repealed" }, "法律");
      policy.dates = [
        { ...day("event", "2026-10-28"), event_kind: "adoption", occurrence: "occurred" },
        { ...day("signed", "2026-11-03"), event_kind: "promulgation", occurrence: "occurred" },
        { ...day("published", "2026-11-04"), event_kind: "original_publication", occurrence: "occurred" },
        { ...day("effective", "2026-11-13", null, "按《民商法典》第5条推算"), event_kind: "entry_into_force", occurrence: "planned" },
        { ...day("updated", "2026-12-01"), event_kind: "substantive_change", occurrence: "occurred" },
        { ...day("repealed", "2026-12-20"), event_kind: "repeal", occurrence: "occurred" },
      ];
      policy.relationships = [
        { relation: "updates", target_policy_id: null, target_citation: "Ley N° 24.196", evidence_ids: ["e1"] },
        { relation: "repeals", target_policy_id: "pol-other", target_citation: "Decreto N° 456/1997", evidence_ids: ["e1"] },
      ];
      policy.gaps = ["附件清单尚未完整。", "省级细则尚未公布。"];
    }),
  );
  assert.ok(lines.includes("进度｜施行 2026-11-13（推算）"));
  assert.ok(lines.includes("进度｜已废止 2026-12-20（当前）"));
});

test("a Chinese draft, a document partly in force, and the times a source gives to the minute", () => {
  const chinese = (policy: Policy) => {
    policy.jurisdictions = place("CN", "中国");
    policy.title = policy.original_title = "矿山安全规定（征求意见稿）";
  };
  const draft = check(
    changed("complete", (policy) => {
      chinese(policy);
      stand(policy, { nature: "draft", stage: "consultation", force: "not_in_force", repeal: "unknown" }, "草案");
      policy.legal_state.publication = { value: "not_published", basis: "原文", evidence_ids: ["e1"], time: null };
      policy.dates = [];
    }),
  );
  assert.ok(draft.includes("进度｜征求意见 —（当前）"));
  const partial = check(
    changed("complete", (policy) => {
      chinese(policy);
      policy.instrument_number = "矿安〔2026〕8号";
      policy.versions[0]!.version_label = "本站取得修订 2（法定版本标签未核实）";
      stand(policy, { nature: "regulation", stage: "published", force: "partial", repeal: "partly_repealed" });
      policy.legal_state.applicability = [
        { time: null, text: "大型矿山先行适用", scope: "年产 100 万吨以上", occurrence: "occurred", condition: null, evidence_ids: ["e1"] },
      ];
      policy.legal_state.deadlines = [
        { time: minute("deadline", "2027-01-15", "09:30"), text: "提交整改报告", scope: null, occurrence: "planned", condition: null, evidence_ids: ["e1"] },
      ];
      policy.published_time = minute("published", "2026-12-01", "01:20");
      policy.sort_kind = "substantive_change";
      policy.sort_time = day("updated", "2026-12-05");
      policy.is_backfill = true;
      policy.dates = [
        { ...day("registered", "2026-12-02"), event_kind: "registration", occurrence: "occurred" },
        { ...day("signed", "2026-11-28", "经主要负责人签署") },
      ];
    }),
  );
  assert.ok(partial.some((line) => /^进度｜部分施行 \S+（当前）$/.test(line)));
  assert.ok(partial.some((line) => line.includes("2027-01-15 17:30（北京时间）")));
});

test("a document the site has no Chinese title for, and one printed in parts", () => {
  const untitled = check(
    changed("basic-facts", (policy) => {
      policy.title = "文书 749/2024";
      policy.instrument_number = "749/2024";
      policy.original_title = "RÉGIMEN DE INCENTIVO PARA GRANDES INVERSIONES Decreto 749/2024";
      policy.attachment_inventory = [];
    }),
  );
  assert.ok(untitled.includes("标题｜RÉGIMEN DE INCENTIVO PARA GRANDES INVERSIONES Decreto 749/2024"));
  assert.equal(note(untitled), "说明｜已核实基本事实；完整解读暂不可用");
  check(
    changed("basic-facts", (policy) => {
      policy.title = policy.original_title = "DECRETO 719/26 - P1/3";
      policy.instrument_number = "719/26";
    }),
  );
});

test("whom it concerns, directly or not, with exception and term; every state of an annex and of the translation", () => {
  check(
    changed("complete", (policy) => {
      const [impact] = policy.impacts;
      policy.impacts = [
        { ...impact!, id: "i1", effect_mode: "direct", affected_actor: "勘探企业。", exceptions: "小型矿山除外。", deadline: day("deadline", "2027-03-31") },
        { ...impact!, id: "i2", effect_mode: "indirect", legal_actor: "勘探企业", affected_actor: "勘探企业" },
      ];
      const [annex] = policy.attachment_inventory;
      policy.attachment_inventory = (["complete", "missing", "restricted", "not_required", "blocked_capacity"] as const).map((status) => ({
        ...annex!,
        status,
        decisive: status === "complete",
        title: `附件 ${status}`,
        url: `https://example.invalid/${status}.pdf`,
      }));
    }),
  );
  const waiting = (completed: number) =>
    changed("complete", (policy) => {
      policy.interpretation_state = "basic_facts";
      policy.guide = null;
      policy.main_points = [];
      policy.impacts = [];
      policy.reading = { ...policy.reading!, state: "in_progress", completeness: "partial", completed_blocks: completed };
    });
  assert.equal(note(check(waiting(1))), "说明｜中文译文还在整理，先显示已完成的部分；完整解读暂不可用。");
  assert.equal(note(check(waiting(0))), "说明｜中文正文尚未提供，可先查看官方原文");
});
