// What a statement of ours may say of other documents and of what is forbidden (TASK-1064): that one is repealed or
// changed only as the program has read it, and “不得” never as “可以”. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { saidOfOthers, type Target } from "../modules/policy/backend/pipeline/interpretation/done-to-others.ts";
import { turnedRound } from "../modules/policy/backend/pipeline/interpretation/turned-round.ts";

const TARGETS: Target[] = [
  { relation: "repeals", citation: "《某省矿产资源开采登记管理办法》（国土资规〔2010〕5号）", clauses: ["部分条文"] },
  { relation: "repeals", citation: "《关于矿山管理工作的通知》", clauses: null },
  { relation: "updates", citation: "《某省矿产资源管理办法》", clauses: ["第五条", "第八条"] },
  { relation: "repeals", citation: "Resolución N° 89/2019", clauses: ["第4条"] },
  { relation: "repeals", citation: "Resolución General Conjunta N° 2305/2007", clauses: null },
  { relation: "updates", citation: "Decreto N° 300/2024", clauses: ["第27条"] },
];

test("a repeal or a change is told of as much as the program has read, and of nothing else", () => {
  for (const text of [
    "《某省矿产资源开采登记管理办法》中与本办法不一致的规定同时废止",
    "部分废止《某省矿产资源开采登记管理办法》",
    "《关于矿山管理工作的通知》同时废止",
    "废止《关于矿山管理工作的通知》，《某省矿产资源开采登记管理办法》中的有关规定",
    "第89/2019号决议第4条废止",
    "2007 年的联合总决议第2305号废止",
    "修改了《某省矿产资源管理办法》第八条",
    "把《某省矿产资源管理办法》第五条的三年改为五年",
    "修改第300/2024号法令第27条",
  ])
    assert.equal(saidOfOthers(text, TARGETS), null, text);
  for (const text of [
    "《某省矿产资源开采登记管理办法》同时废止",
    "《某省矿产资源开采登记管理办法》：取消",
    "《关于矿山管理工作的通知》第三条废止",
    "废止《关于矿山管理工作的通知》和《某省矿产资源开采登记管理办法》",
    "第89/2019号决议不再执行",
    "废止第89/2019号决议第5条",
    "第2306号联合总决议废止",
    "第300/2024号法令同时废止",
    "修改了《中华人民共和国矿产资源法》第20条",
    "《中华人民共和国矿产资源法》第20条改为：30 日前申请",
    // Other words for the same, of a document of which only a part is ended.
    "《某省矿产资源开采登记管理办法》不再适用",
    "《某省矿产资源开采登记管理办法》：不再适用",
    "《某省矿产资源开采登记管理办法》自本办法施行之日起废止",
    "《某省矿产资源开采登记管理办法》随新办法施行一并废止",
    "《某省矿产资源开采登记管理办法》，自2027年1月1日起停止执行",
    "本办法取代《某省矿产资源开采登记管理办法》",
    "《某省矿产资源开采登记管理办法》由本办法代替",
    "以后不再按《某省矿产资源开采登记管理办法》办理采矿登记",
    "新办法施行后，《某省矿产资源开采登记管理办法》失去效力",
    "第89/2019号决议不再适用",
    "废止矿业秘书处第89/2019号决议",
    "矿业秘书处第77/2026号决议：废止第89/2019号决议",
    "新决议废止了第89/2019号决议",
    "新办法主要修改了第12/2019号决议",
    "本决定相应修改《某省探矿权登记暂行规定》",
    "持证人每年交报告，第89/2019号决议不再适用",
    // Of one that is only mentioned.
    "第24.196号法律由第27.742号法律取代",
    "修改了矿业秘书处第12/2019号决议，已登记的供应商每年要更新资料",
    "修改了矿业投资法（第24.196号法律），受益人每年要报投资情况",
    "修改了矿业投资法（Ley N° 24.196）",
    "修改了矿业投资法（第24.196号法律）的申报要求，受益人每年要报投资情况",
    "废止了矿业秘书处第12/2019号决议，供应商要重新登记",
    "《某省探矿权登记暂行规定》第六条不再适用，改由县级受理",
    "本通知代替了《某省探矿权登记暂行规定》",
    "调整了《中华人民共和国矿产资源法》的延续登记要求",
  ])
    assert.notEqual(saidOfOthers(text, TARGETS), null, text);
});

test("what a document gives, or a name beside a repeal, says nothing of the document itself", () => {
  for (const text of [
    "依照新修订的《中华人民共和国矿产资源法》办理",
    "不再提交《矿产资源勘查区块登记管理办法》规定的纸质图件",
    "取消第24.196号法律给的优惠",
    "矿业权人违反第24.196号法律的，取消优惠",
    "根据《某省安全条例》的规定，取消审批",
    "《采矿许可证》作废",
    "矿业秘书处废止一批旧矿业计划和拨款规则",
    "旧决议有效期间签的协议，已经产生的权利和义务不受废止影响",
    "原办法废止前已经受理的，按原办法办理",
    "按第24.196号法律第八条取消资格",
    "依据《某省安全条例》撤销许可证",
    "各省要在2027年6月30日前修订《某省安全条例》",
    "企业必须每年更新《应急预案》",
    "《某省安全条例》规定的复垦方案有调整的，要重新报批",
    "图纸更新超过3个月的，算重大隐患",
    "用地报批时不再审查压覆矿产资源的内容",
    "改变计算办法，按销售收入计提",
    "依法撤销许可证",
  ])
    assert.equal(saidOfOthers(text, TARGETS), null, text);
});

const RULES = "《某省矿山监督管理规定》";
test("however it is said that a document is gone or changed, it is told only as the program has read it", () => {
  const part: Target[] = [
      { relation: "repeals", citation: `${RULES}（省政府令第50号）`, clauses: ["第12条"] },
      { relation: "updates", citation: "Resolución N° 88/2020", clauses: ["附件第5条"] },
    ],
    whole: Target[] = [
      { relation: "repeals", citation: `${RULES}（省政府令第50号）`, clauses: null },
      { relation: "repeals", citation: "Resolución N° 45/2018", clauses: null },
    ];
  for (const text of [
    `${RULES}从此作古，按新办法来`,
    `${RULES}不管用了`,
    `${RULES}退出历史舞台`,
    `${RULES}由新办法接替`,
    `新办法接替${RULES}`,
    `${RULES}以后不再用`,
    `${RULES}不再是依据`,
    `不再依据${RULES}审批`,
    `停用${RULES}`,
    `${RULES}停止使用`,
    `${RULES}到2026年底为止`,
    `${RULES}已被废止`,
    `${RULES}没有效力了`,
    `${RULES}不复适用`,
    `${RULES}整个取消`,
    `废掉${RULES}`,
    `新办法一施行，${RULES}就失效`,
    `${RULES}今后不得再适用`,
    `企业不必再执行${RULES}`,
    `企业不用再按${RULES}报送`,
    `${RULES}第3条废止`,
    "以前的监督管理规定不算了",
    "监督管理规定不再适用，企业按新办法办",
    "第50号令同时废止",
    "省政府令第50号废止",
    "第88/2020号决议废止",
    "第88/2020号决议整体失效",
    "第88/2020号决议第5条废止",
    "第88/2020号决议由本决议取代",
    "第99/2015号决议第2条改为每年报告",
    "第99/2015号决议有修改",
    "第99/2015号决议改了",
    "对第99/2015号决议作出修改",
    "第99/2015号决议的附件换了",
    // Of the kinds that are named by what they are for.
    "旧的尾矿库整治行动方案作废",
    "尾矿库专项整治工作方案同时废止",
    "原来的安全技术规程不再执行",
    "淘汰落后设备指导意见停止执行",
    `${RULES}过期作废`,
    "第99/2015号决议有了新的修订",
    "本办法是对第99/2015号决议的修订",
    `本办法是对${RULES}的全面替代`,
  ])
    assert.notEqual(saidOfOthers(text, part), null, text);
  for (const text of [
    `${RULES}第十二条不再执行`,
    `${RULES}部分条款废止`,
    `${RULES}继续有效，只有第12条废止`,
    `除第12条外，${RULES}继续执行`,
    `${RULES}第12条规定的检查不再进行`,
    `按${RULES}领的证继续有效`,
    `依据${RULES}作出的处罚不受影响`,
    `违反${RULES}被吊销许可证的，不得申请`,
    "第88/2020号决议附件第5条改为每半年报告一次",
    "把第88/2020号决议的附件换成新的",
    "第88/2020号决议要求的报告改为每半年交一次",
    "执行第99/2015号决议的企业，停止使用旧表格",
    "不执行第99/2015号决议的，撤销许可",
    "第99/2015号决议给企业的优惠到2027年底结束",
    "第99/2015号决议管不到的小矿，按本决议办",
    "由第99/2015号决议设立的委员会取消",
    "矿山停产后，安全规定仍然适用",
    "监管部门发现不符合规定的，责令停止使用设备",
    "企业内部管理制度作废后要重新报备",
    "收到停止作业通知后，立即撤人",
    "通知送达后30日内不处理的，取消资格",
    "企业的施工方案过期作废",
    "整改方案有了新的修订，要重新报批",
    "本办法是对第99/2015号决议的补充说明",
    "企业要对照第99/2015号决议修订操作手册",
    // A part of it is gone, so it is changed.
    `${RULES}有了新的修订`,
    `本办法是对${RULES}的修订`,
  ])
    assert.equal(saidOfOthers(text, part), null, text);
  for (const text of [
    `${RULES}废止`,
    `${RULES}由本办法接替`,
    "老规定不用了",
    "2010年的规定同时废止",
    "原来的监督管理规定作废",
    "新办法施行后，旧办法不再执行",
    "第45/2018号决议到此为止",
    "以后不再按第45/2018号决议登记",
    "第45/2018号决议的全部内容作废",
    "旧的监督管理实施方案作废",
    `本办法是对${RULES}的替代`,
    `${RULES}过期作废`,
  ])
    assert.equal(saidOfOthers(text, whole), null, text);
});

test("a law by its short name is changed only by a document that changes one", () => {
  assert.notEqual(saidOfOthers("修改矿业投资法：受益人每年报投资", []), null);
  assert.notEqual(saidOfOthers("矿业投资法不再适用", [TARGETS[5]!]), null);
  assert.equal(saidOfOthers("修改矿业投资法：受益人每年报投资", [TARGETS[5]!]), null);
  assert.equal(saidOfOthers("按矿业投资法享受的优惠不变", []), null);
});

test("what is forbidden is not told as allowed, and what is allowed not as demanded", () => {
  const forbidden = "探矿权人不得在勘查许可证规定的勘查作业区范围以外进行勘查作业。",
    allowed = "采矿权人可以申请分期缴纳。";
  for (const [claim, words] of [
    ["可以在勘查作业区范围以外进行勘查作业", forbidden],
    ["必须在勘查作业区范围以外进行勘查作业", forbidden],
    ["可以转让许可证", "Los permisos no podrán transferirse."],
    ["必须分期缴纳", allowed],
    ["不得分期缴纳", allowed],
  ] as const)
    assert.notEqual(turnedRound(claim, words, words), null, claim);
  for (const [claim, words] of [
    ["不得在勘查作业区范围以外进行勘查作业", forbidden],
    ["只能在勘查作业区范围内勘查", forbidden],
    ["可以申请分期缴纳", allowed],
    // Either way of putting it is right where a condition stands beside it.
    ["可以转让，但要先批准", "未经批准不得转让采矿权。"],
    ["每年最多排放 5 吨", "排放总量不得超过每年 5 吨。"],
    ["必须先登记", "未登记的，不得开工。"],
    ["各省可以收到 3%", "Las provincias no podrán percibir regalías superiores al tres por ciento (3%)."],
    ["能不能分期缴纳，由主管部门定", "是否分期缴纳，由主管部门决定。"],
    ["可以在批准的范围内开采", "采矿权人不得超越批准的矿区范围采矿。"],
    ["不得未经验收就投产", "矿山建设项目经验收合格后，方可投入生产。"],
    ["没有事先批准，不得转让", "Los permisos podrán transferirse, previa autorización de la Autoridad."],
    // What says neither is left to whoever reads both.
    ["转让许可证的规定", "Los permisos no podrán transferirse."],
    ["可以不缴纳", "Quedan exentos del pago y no deberán abonar el canon."],
  ] as const)
    assert.equal(turnedRound(claim, words, words), null, claim);
});
