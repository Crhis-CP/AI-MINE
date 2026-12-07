// The rule layer in front of the model prefilter (TASK-0786, packages/backend/src/pipeline/scope/rules.ts). Every title
// below is a real one from the public site, 2026-11-20 to 12-04: the blocks were published without analysis during the
// 11-28 outage; the model cases are articles the model passed and scored.
import assert from "node:assert/strict";
import { test } from "node:test";
import { departmentKind, miningSignal, scopeVerdict } from "../packages/backend/src/pipeline/scope/rules.ts";

const verdictOf = (sourceName: string, title: string, excerpt?: string | null, body?: string | null) => scopeVerdict({ sourceName, title, excerpt, body });

test("general-department news without a mining word is blocked without a model call", () => {
  for (const [source, title] of [
    ["西藏农业农村厅 · 要闻", "2026年度全区农业系列高级职称评审通过人员名单公示"],
    ["安徽省人力资源和社会保障厅 · 要闻", "习近平同朝鲜劳动党总书记、国务委员长金正恩会谈"],
    ["新疆卫生健康委员会 · 要闻", "新疆雪假来了 疾控部门提示做好这几点"],
    ["贵州省交通运输厅 · 要闻", "贵州省交通运输厅关于2026年度工程系列交通运输专业工程师任职资格评审结果的公示"],
    ["福建省市场监督管理局 · 要闻", "福建省市场监管局公布“守护消费”铁拳行动典型案例（第四批）"],
  ] as const)
    assert.deepEqual(verdictOf(source, title), { verdict: "block", rule: "general-department" }, title);
});

test("any mining, metal, company or resource-country word sends the article to the model, from any source", () => {
  for (const [source, title, signal] of [
    ["河南省应急管理厅 · 要闻", "永泰县领导带队检查探矿企业安全生产工作", "矿"],
    ["湖南省国有资产监督管理委员会 · 要闻", "关于湖南能源集团有限公司2026年拟关闭退出煤矿名单公示", "矿"],
    ["商务部驻智利经商处 · 经贸新闻", "智利5G连接数首次超过4G", "智利"],
    ["国务院国资委 · 国资要闻", "中钢集团已整体划入中国宝武", "钢"],
    ["上海有色网 SMM · 行业资讯", "印度出台新政旨在补齐电池矿物加工短板", "矿"],
    ["MINING.COM", "Copper price slides as traders weigh tariffs", "Copper"],
    ["交通运输部 · 要闻", "必和必拓运输船在黑德兰港完成首次绿色氨加注", "必和必拓"],
  ] as const) {
    const v = verdictOf(source, title);
    assert.equal(v.verdict, "model", title);
    assert.equal(v.verdict === "model" && v.signal, signal, title);
  }
});

test("the signal is read in the excerpt and the body head too, not only the title", () => {
  assert.equal(verdictOf("贵州省水利厅 · 要闻", "取水许可审批公示", "某铅锌矿选矿厂取水许可").verdict, "model");
  assert.equal(verdictOf("贵州省水利厅 · 要闻", "取水许可审批公示", null, `${"项目概况。".repeat(10)}用于金矿选矿用水。`).verdict, "model");
  // Past the body head nothing is read.
  assert.equal(verdictOf("贵州省水利厅 · 要闻", "取水许可审批公示", null, `${"项".repeat(2_000)}金矿`).verdict, "block");
});

test("one-character metals count only outside everyday words", () => {
  assert.equal(miningSignal("习近平同金正恩会谈"), null);
  assert.equal(miningSignal("省财政下达奖补资金和基金"), null);
  assert.equal(miningSignal("中老铁路开通五周年 地铁新线开通"), null);
  assert.equal(miningSignal("无锡召开银行业座谈会"), null);
  assert.equal(miningSignal("农夫山泉矿泉水"), null);
  assert.equal(miningSignal("金价创新高"), "金");
  assert.equal(miningSignal("刚果（金）暂停钴出口"), "钴");
  assert.equal(miningSignal("白银期货大涨"), "银");
});

test("routine party and personnel titles are blocked from any source only when nothing in them is about mining", () => {
  assert.deepEqual(verdictOf("中国有色网 · 重点新闻", "中心组集体学习研讨会召开"), { verdict: "block", rule: "routine-admin" });
  assert.equal(verdictOf("中国有色网 · 重点新闻", "公司党委理论学习中心组专题学习冶炼厂安全生产").verdict, "model");
  assert.equal(verdictOf("Mining Weekly", "Board appoints new chair").verdict, "model");
});

test("department lists: general, adjacent (measured on its own), and commerce left to the model", () => {
  assert.equal(departmentKind("黑龙江省农业农村厅 · 要闻"), "general");
  assert.equal(departmentKind("福建省应急管理厅 · 通知公告"), "adjacent");
  assert.equal(departmentKind("贵州省生态环境厅 · 要闻"), "adjacent");
  assert.equal(departmentKind("商务部驻秘鲁经商处 · 经贸新闻"), null);
  assert.equal(departmentKind("福建省商务厅 · 要闻"), null);
  assert.equal(departmentKind("国家矿山安全监察局 · 要闻"), null);
  assert.deepEqual(verdictOf("福建省应急管理厅 · 通知公告", "泉州市泉港区着力夯实防震减灾救灾基层基础"), { verdict: "block", rule: "adjacent-department" });
  assert.deepEqual(verdictOf("福建省商务厅 · 要闻", "香港举行2026年度勋衔颁授典礼"), { verdict: "model", signal: null });
});

test("an adjacent department's rule texts go to the model: they bind mines without naming them", () => {
  // Synthetic titles shaped like the 2026-12-05 replay's disagreements.
  for (const title of [
    "生态环境部修订发布《建设项目生态环境影响评价分类管理名录（2027年版）》",
    "《合成省突发事件应对条例》",
    "【规范性文件】关于《合成产业园区环评联动改革试点实施方案》的政策解读",
    "合成部办公厅关于印发2026年度合成行业标准制修订工作计划的通知",
    "合成管理部公告：批准11项行业标准",
    "【合成部】合成部修订发布《建设项目生态环境影响评价分类管...",
  ])
    assert.equal(verdictOf("贵州省生态环境厅 · 要闻", title).verdict, "model", title);
  // News and activities from the same columns are still blocked; general departments are unchanged.
  assert.deepEqual(verdictOf("贵州省生态环境厅 · 要闻", "合成市开展冬季大气污染防治专项检查"), { verdict: "block", rule: "adjacent-department" });
  assert.deepEqual(verdictOf("黑龙江省市场监督管理局 · 要闻", "《合成地方标准》立项公示"), { verdict: "block", rule: "general-department" });
});
