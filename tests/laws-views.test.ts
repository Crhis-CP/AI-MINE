// 法律法规读取侧的纯函数：“今天”往后拨，状态、倒数和单子跟着变；一条规定的先后由各份文件排出来；底账和数据库只留一份。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { LawDocument } from "@amp/industry/laws";
import { LAW_DOCUMENTS, LAW_KNOWN } from "@amp/industry/laws";
import * as contract from "@amp/contracts/http/laws";
import { Policy, PolicyCard } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { aroundOf, combine, lawAnswer, reconcile, type Laws, type Library } from "../modules/policy/backend/laws/combine.ts";
import { policyBrief, policyEntry } from "../modules/policy/backend/laws/from-policy.ts";
import { registerBrief } from "../modules/policy/backend/laws/from-register.ts";
import { progressView } from "../modules/policy/backend/laws/progress.ts";
import { LAW_REGISTER, type Register } from "../modules/policy/backend/laws/register.ts";
import { foldLaw, lawScore } from "../modules/policy/backend/laws/search.ts";
import { nextYearly } from "../modules/policy/backend/laws/state.ts";
import { changesView, datesView, documentsView, ruleSetsView, ruleSetView } from "../modules/policy/backend/laws/views.ts";

const EMPTY: Library = { entries: [], withdrawn: [] };
const NOW = new Date("2026-12-23T02:00:00Z");
const read = (register: Register, today: string, library = EMPTY, changed: string[] = []) =>
  combine(reconcile(register, library), library, new Set(changed), today);
const Q = {
  changes: (q: object = {}) => contract.LawChangesQuery.parse(q),
  dates: (q: object = {}) => contract.LawDatesQuery.parse(q),
  sets: (q: object = {}) => contract.LawRuleSetsQuery.parse(q),
  documents: (q: object = {}) => contract.LawDocumentsQuery.parse(q),
};
/** 每一种回答都过一遍公开契约。 */
function answers(laws: Laws) {
  const { reading } = laws;
  const wrap = <T extends object>(body: T) => lawAnswer(laws, NOW, body);
  return {
    changes: contract.V3LawChanges.parse(wrap(changesView(reading, Q.changes()))),
    dates: contract.V3LawDates.parse(wrap(datesView(reading, Q.dates({ projects: "true", limit: 200 })))),
    sets: contract.V3LawRuleSets.parse(wrap(ruleSetsView(reading, Q.sets()))),
    each: [...reading.index.sets.keys()].map((id) => contract.V3LawRuleSet.parse(wrap(ruleSetView(reading, id)!))),
    documents: contract.V3LawDocuments.parse(wrap(documentsView(reading, Q.documents({ page_size: 100 })))),
    briefs: reading.entries
      .filter((entry) => entry.listed.basis === "register")
      .map((entry) =>
        contract.V3LawBrief.parse(
          wrap(registerBrief(reading.index.documents.get(entry.listed.id)!, entry, reading.index, reading.today, aroundOf(laws, entry))),
        ),
      ),
    progress: contract.V3LawProgress.parse(wrap(progressView(laws, [...reading.index.sets.keys(), ...laws.byId.keys()]))),
  };
}

const doc = (id: string, published: string, more: Partial<LawDocument>): LawDocument => ({
  id,
  place: "AR",
  kind: "rule",
  instrument: "总统令",
  number: `${id}/2026`,
  authority: "总统府",
  title: `示例 ${id}`,
  original_title: null,
  language: "es",
  url: `https://gov.invalid/${id}`,
  dates: { published },
  checked: { on: "2026-12-01", sha256: "0".repeat(64) },
  importance: 3,
  themes: ["tax_finance"],
  headline: `结论 ${id}`,
  ...more,
});
const said = { clause: "第1条", quote: "texto oficial" };
const SAMPLE: Register = {
  sets: [
    {
      id: "fees",
      place: "AR",
      name: "示例年费",
      name_en: "Sample fees",
      summary: "示例",
      groups: [
        {
          title: "交多少",
          title_en: "How much",
          rules: [
            { id: "fee", item: "交多少", full: "示例矿的年费", words: ["矿权费"] },
            { id: "who", item: "谁来交", full: "示例年费谁来交" },
          ],
        },
      ],
      facts: ["fee"],
    },
  ],
  coverage: [
    { place: "AR", until: "2026-12-22", how: "示例" },
    { place: "CN", until: null, how: "示例" },
  ],
  documents: [
    doc("law", "2020-01-10", {
      changes: [
        { rule: "fee", change: "new", now: "每年 100 比索", ...said },
        { rule: "who", change: "new", now: "矿主", ...said },
      ],
    }),
    doc("raise", "2026-10-01", {
      dates: { published: "2026-10-01", effective: "2026-10-10" },
      importance: 4,
      changes: [
        { rule: "fee", change: "changed", now: "每年 200 比索", ...said },
        { rule: "who", change: "restated", now: "矿主", ...said },
      ],
      ahead: [{ every: "06-30", kind: "pay", what: "交上半年的年费", who: "矿主", rule: "fee", ...said }],
    }),
    doc("draft", "2026-12-01", {
      kind: "draft",
      dates: { published: "2026-12-01", comment_until: "2026-12-31" },
      comment_how: { text: "发邮件到 ley@gov.invalid", quote: "texto oficial" },
      changes: [{ rule: "fee", change: "changed", now: "每年 300 比索", ...said }],
    }),
    doc("salta", "2026-11-20", { place: "AR-A", changes: [{ rule: "fee", change: "changed", now: "萨尔塔减半", ...said }] }),
    doc("mine", "2026-12-10", {
      kind: "project",
      importance: 2,
      sets: ["fees"],
      project: { name: "示例铜矿", place: "AR-J", invest_by: "2028-12-31" },
      ahead: [
        { day: "2027-01-08", kind: "comment", what: "环评提意见截止", who: "任何人", ...said },
        { day: "2028-12-31", kind: "invest", what: "投满", ...said },
      ],
      derived: { "2027-01-08": "公布次日起数 15 个工作日" },
    }),
    doc("replace", "2026-12-20", {
      dates: { published: "2026-12-20", effective: "2027-02-01" },
      importance: 5,
      changes: [
        { rule: "fee", change: "changed", now: "每年 250 比索", ...said },
        { rule: "who", change: "changed", now: "实际开采的人", ...said },
      ],
      repeals: [{ title: "示例 raise", document: "raise" }],
    }),
  ],
};

test("真实底账：七种回答在不同的“今天”都合契约，同样的输入两次一样", () => {
  for (const today of ["2026-12-23", "2027-01-01", "2027-07-09", "2029-01-01"]) {
    const first = answers(read(LAW_REGISTER, today)),
      again = answers(read({ ...LAW_REGISTER, documents: [...LAW_DOCUMENTS].reverse() }, today));
    assert.equal(first.documents.total, LAW_DOCUMENTS.length);
    // 底账文件写的次序不影响结果：每一种都是排好的。
    assert.equal(first.changes.content_version, again.changes.content_version, today);
    assert.equal(first.dates.content_version, again.dates.content_version, today);
    assert.equal(first.documents.content_version, again.documents.content_version, today);
    assert.deepEqual([first.progress.items.length, first.progress.unavailable_ids], [first.sets.items.length + LAW_DOCUMENTS.length, []]);
    for (const { developments, development_count } of first.progress.items)
      assert.ok(developments[0]!.day <= today && development_count >= developments.length);
    assert.ok(first.dates.items.every((day) => day.date >= today));
    for (const card of first.changes.recent) assert.notEqual(card.id, first.changes.lead?.id);
  }
});

test("一条规定的先后由各份文件排出来，“原来”接着前一份", () => {
  const { reading } = read(SAMPLE, "2026-12-23");
  const view = (on?: string) => ruleSetView(reading, "fees", on)!;
  const [fee, who] = view().groups[0]!.rules;
  assert.deepEqual(
    fee!.steps.map((step) => [step.on, step.now, step.before_state, step.before]),
    [
      ["2020-01-10", "每年 100 比索", "none", null],
      ["2026-10-10", "每年 200 比索", "earlier", "每年 100 比索"],
      ["2027-02-01", "每年 250 比索", "earlier", "每年 200 比索"],
    ],
  );
  assert.deepEqual(
    ["2019-12-31", "2026-10-09", "2026-10-10", "2027-02-01"].map((on) => view(on).groups[0]!.rules[0]!.at),
    [null, 0, 1, 2],
  );
  // 重写一遍、内容没变的不算改过；草案和省里的写法不改全国的规定。
  assert.deepEqual(view().changed_on, [
    { date: "2020-01-10", rules: 2 },
    { date: "2026-10-10", rules: 1 },
    { date: "2027-02-01", rules: 2 },
  ]);
  assert.equal(who!.steps[1]!.before_state, "same");
  assert.deepEqual([fee!.local.map((step) => step.now), fee!.local[0]!.before_state], [["萨尔塔减半"], "unknown"]);
  // 正式规定出来以后，前面的征求意见稿不再算“打算怎么写”。
  assert.deepEqual(fee!.proposed, []);
  const before = ruleSetView(read({ ...SAMPLE, documents: SAMPLE.documents.filter((row) => row.id !== "replace") }, "2026-12-23").reading, "fees")!;
  assert.deepEqual(
    before.groups[0]!.rules[0]!.proposed.map((step) => [step.now, step.before]),
    [["每年 300 比索", "每年 200 比索"]],
  );
  // 中间重写过一遍的不算改：“原来”还是上一次真正改动时的写法，草案也一样。
  const again = doc("again", "2026-11-10", { changes: [{ rule: "fee", change: "restated", now: "每年 200", ...said }] });
  const retold = (without?: string) =>
    ruleSetView(read({ ...SAMPLE, documents: [...SAMPLE.documents.filter(({ id }) => id !== without), again] }, "2026-12-23").reading, "fees")!.groups[0]!
      .rules[0]!;
  assert.deepEqual(
    retold().steps.map((step) => step.before),
    [null, "每年 100 比索", null, "每年 200 比索"],
  );
  assert.deepEqual(
    retold("replace").proposed.map((step) => step.before),
    ["每年 200 比索"],
  );
  assert.equal(ruleSetView(reading, "absent"), null);
  // 写它的文件有有效期的，一步和速查卡都带上哪天到期：过了那天又没有新的一份，读的人才知道不能当现行规定。
  const ending = SAMPLE.documents.map((row) => (row.id === "raise" ? { ...row, dates: { ...row.dates, expires: "2026-12-31" } } : row));
  const lapsing = read({ ...SAMPLE, documents: ending.filter((row) => row.id !== "replace") }, "2027-01-05").reading;
  assert.deepEqual(
    ruleSetView(lapsing, "fees")!.groups[0]!.rules[0]!.steps.map((step) => step.until),
    [null, "2026-12-31"],
  );
  const [card] = ruleSetsView(lapsing, Q.sets()).items;
  assert.deepEqual([card!.facts[0]!.now, card!.facts[0]!.until], ["每年 200 比索", "2026-12-31"]);
});

test("速查卡和搜到的规定：已经公布、还没到的下一步写明哪天起、改成什么；到了那天就不再写", () => {
  const fact = (today: string) => {
    const { items, matches } = ruleSetsView(read(SAMPLE, today).reading, Q.sets({ q: "年费" }));
    assert.deepEqual(matches!.find((match) => match.rule === "fee")!.next, items[0]!.facts[0]!.next);
    return [items[0]!.facts[0]!.now, items[0]!.facts[0]!.next];
  };
  assert.deepEqual(fact("2027-01-31"), ["每年 200 比索", { on: "2027-02-01", now: "每年 250 比索" }]);
  assert.deepEqual(fact("2027-02-01"), ["每年 250 比索", null]);
  // 重写一遍、内容没变的，不算下一步。
  assert.equal(
    ruleSetsView(read(SAMPLE, "2026-10-09").reading, Q.sets({ q: "年费谁来交" })).matches!.find((match) => match.rule === "who")!.next!.now,
    "实际开采的人",
  );
});

test("“今天”往后拨：征求意见到期、开始施行、被废止，状态和单子跟着变", () => {
  const status = (today: string) => Object.fromEntries(read(SAMPLE, today).reading.entries.map(({ listed }) => [listed.id, listed.status]));
  assert.deepEqual(status("2026-12-31"), {
    law: "in_force",
    raise: "in_force",
    draft: "consultation",
    salta: "in_force",
    mine: "one_project",
    replace: "not_in_force",
  });
  const later = status("2027-02-01");
  assert.deepEqual([later.draft, later.raise, later.replace], ["consultation_closed", "repealed", "in_force"]);
  const dates = (today: string, projects = "false") => datesView(read(SAMPLE, today).reading, Q.dates({ projects })).items.map((day) => [day.date, day.what]);
  assert.deepEqual(dates("2026-12-31"), [
    ["2026-12-31", "征求意见截止"],
    // 一个项目的环评，谁都能提意见；它自己哪天投满，不进这张单子。
    ["2027-01-08", "环评提意见截止"],
    ["2027-02-01", "开始施行"],
    // 交年费的那条到 2 月 1 日就被新规定废止，6 月 30 日不再提。
  ]);
  assert.deepEqual(dates("2027-01-09"), [["2027-02-01", "开始施行"]]);
  // 每个日子写清说的是哪一条规定、是不是推算的；卡片上单提一个日子时，先说是谁的事。
  const kept = { ...SAMPLE, documents: SAMPLE.documents.filter(({ id }) => id !== "replace") };
  const entry = (id: string) => read(kept, "2026-12-31").reading.entries.find(({ listed }) => listed.id === id)!;
  assert.deepEqual([entry("raise").days[0]!.rule, entry("mine").days[0]!.rule], [{ id: "fee", set: "fees" }, null]);
  assert.deepEqual([entry("raise").days[0]!.derived, entry("mine").days[0]!.derived], [null, "公布次日起数 15 个工作日"]);
  assert.deepEqual([entry("raise").listed.next!.what, entry("mine").listed.next!.what], ["矿主：交上半年的年费", "任何人：环评提意见截止"]);
  assert.equal(answers(read(SAMPLE, "2026-12-31")).briefs.find((brief) => brief.id === "draft")!.comment_how, "发邮件到 ley@gov.invalid");
  assert.deepEqual(dates("2027-02-02", "true"), [["2028-12-31", "投满"]]);
  // 每年都有的日子，过了有效期就没有下一次。
  const yearly = (expires: string) =>
    datesView(
      read(
        { ...SAMPLE, documents: SAMPLE.documents.flatMap((row) => (row.id === "raise" ? [{ ...row, dates: { ...row.dates, expires } }] : [])) },
        "2026-12-23",
      ).reading,
      Q.dates(),
    ).items.map((day) => day.what);
  assert.deepEqual([yearly("2027-06-29"), yearly("2027-06-30")], [["有效期到这一天"], ["交上半年的年费", "有效期到这一天"]]);
  assert.equal(nextYearly("06-30", "2026-07-01"), "2027-06-30");
  assert.equal(nextYearly("02-29", "2027-01-01"), "2027-02-28");
});

test("追踪：一步一个固定编号，新来的排在前面；文件和一套规定混着问", () => {
  const ask = (today: string, ids: string[], register = SAMPLE, library = EMPTY) => progressView(read(register, today, library), ids);
  const steps = (today: string, id: string, register = SAMPLE) =>
    ask(today, [id], register).items[0]!.developments.map((step) => [step.day, step.fact_id, step.title]);
  assert.deepEqual(steps("2026-12-23", "raise"), [
    ["2026-12-20", "repealed_replace", "被总统令 replace/2026 废止，2027年2月1日起"],
    ["2026-12-01", "draft_draft", "有了新的征求意见稿：结论 draft"],
    ["2026-10-10", "effective", "开始施行"],
    ["2026-10-01", "published", "公布"],
  ]);
  assert.deepEqual(steps("2027-01-01", "draft"), [
    ["2026-12-31", "closed", "征求意见截止"],
    ["2026-12-20", "final_replace", "正式文件公布：结论 replace"],
    ["2026-12-01", "published", "公布征求意见稿"],
  ]);
  assert.deepEqual(
    steps("2026-10-11", "law").map(([, id]) => id),
    ["amended_raise", "published"],
  );
  const [set, raised] = ask("2026-12-23", ["fees", "raise"]).items;
  assert.deepEqual(
    [set!.kind, set!.title, set!.title_en, set!.status, set!.latest],
    ["rule_set", "示例年费", "Sample fees", null, "总统令 replace/2026：结论 replace"],
  );
  // 每一步都说得出是哪份文件带来的；一份文件自己走的一步不写。
  const from = (item: typeof set) => item!.developments.map((step) => step.document);
  assert.deepEqual(
    [from(raised), from(set).slice(0, 2)],
    [
      ["replace", "draft", null, null],
      ["replace", "mine"],
    ],
  );
  // 一个项目自己的期限不算整套规定的；征求意见的截止日、开始施行的日子算，写明是哪份文件的。
  assert.deepEqual(
    set!.next.map((next) => [next.when, next.what]),
    [
      ["2026年12月31日", "总统令 draft/2026：征求意见截止"],
      ["2027年1月8日", "任何人：环评提意见截止"],
      ["2027年2月1日", "总统令 replace/2026：开始施行"],
    ],
  );
  // 补进来的旧文件：排在它自己的日子上，写着哪天才来，浏览器靠这个认出它是新来的。
  const found = doc("found", "2026-11-25", { added: "2026-12-29", sets: ["fees"] });
  const more = ask("2026-12-29", ["fees"], { ...SAMPLE, documents: [...SAMPLE.documents, found] }).items[0]!;
  assert.deepEqual([more.developments[0]!.fact_id, more.latest_at], ["published_replace", "2026-12-19T16:00:00.000Z"]);
  const late = more.developments.find((step) => step.document === "found")!;
  assert.deepEqual([late.day, late.first_public_at, late.title], ["2026-11-25", "2026-12-28T16:00:00.000Z", "总统令 found/2026：结论 found"]);
  assert.ok(more.developments.indexOf(late) > 0);
  // 超过十二步的只列最近十二步，另给第一步。
  const many = Array.from({ length: 13 }, (_, i) => doc(`n${i + 10}`, `2026-09-${i + 10}`, { sets: ["fees"] }));
  const long = ask("2026-12-23", ["fees"], { ...SAMPLE, documents: [...SAMPLE.documents, ...many] }).items[0]!;
  assert.deepEqual([long.development_count, long.developments.length, long.first_development?.fact_id], [20, 12, "published_law"]);
  // 库里的编号答底账那一份；没有的、撤下的分开说。
  const twin = inLibrary("pol_twin", "https://gov.invalid/raise"),
    gone = inLibrary("pol_gone", "https://gov.invalid/draft");
  const both = ask("2026-12-23", ["pol_twin", "raise", "draft", "nothing"], SAMPLE, { entries: [twin.entry], withdrawn: [gone.entry.listed] });
  assert.deepEqual(
    [both.items.map((item) => item.id), both.moved, both.unavailable_ids],
    [["raise"], [{ from: "pol_twin", to: "raise" }], ["draft", "nothing"]],
  );
  assert.equal(contract.LawProgressQuery.safeParse({ ids: "a,,b" }).success, false);
  assert.equal(contract.LawProgressQuery.safeParse({ ids: Array(61).fill("a").join() }).success, false);
});

test("新变化：头条一件，最近 30 天按重要度，再往前按月，哪一份都不重复", () => {
  const view = (today: string, q: object = {}) => changesView(read(SAMPLE, today).reading, Q.changes(q));
  const now = view("2026-12-23");
  assert.equal(now.lead?.id, "replace");
  assert.deepEqual(
    now.recent.map((card) => card.id),
    ["draft", "mine"],
  );
  assert.deepEqual(
    now.earlier.map((group) => [group.month, group.items.map((card) => card.id)]),
    [
      ["2026-11", ["salta"]],
      ["2026-10", ["raise"]],
    ],
  );
  assert.deepEqual(now.lead?.changes[0], {
    item: "示例矿的年费",
    change: "changed",
    before: "每年 200 比索",
    before_state: "earlier",
    now: "每年 250 比索",
    from: null,
  });
  // 开始施行也算一件新变化。
  assert.deepEqual(view("2027-02-10").lead?.event, { kind: "effective", date: "2027-02-01" });
  // 筛一个省只剩这个省；查到哪天连国家的一起说。
  const salta = view("2026-12-23", { jurisdiction: "AR-A", months: 0 });
  assert.deepEqual([salta.lead?.id, salta.recent, salta.earlier, salta.coverage.map((row) => row.place.code)], ["salta", [], [], ["AR"]]);
  assert.equal(view("2026-12-23", { jurisdiction: "CN" }).lead, null);
});

test("选了一个省：先是它自己的，管着它的全国规定另列；一个项目只算在它所在的省", () => {
  const { reading } = read(SAMPLE, "2026-12-23");
  const ids = (cards: readonly contract.LawCard[]) => cards.map(({ id }) => id);
  const changes = (jurisdiction?: string) => {
    const { lead, recent, nationwide } = changesView(reading, Q.changes({ jurisdiction }));
    return [lead?.id, ids(recent), ids(nationwide)];
  };
  assert.deepEqual(changes("AR-A"), ["salta", [], ["replace", "draft", "raise"]]);
  // 全国的部门批的，项目在胡胡伊：胡胡伊的读者先看到它，萨尔塔的读者看不到。
  assert.deepEqual(changes("AR-J"), [undefined, ["mine"], ["replace", "draft", "raise"]]);
  assert.deepEqual(changes("AR").at(-1), [], "选了整个国家，没有另列的");
  assert.deepEqual(changes().at(-1), []);
  const sets = (q: object) => {
    const { items, nationwide, matches } = ruleSetsView(reading, Q.sets(q));
    return [items.map(({ id }) => id), nationwide.map(({ id }) => id), matches?.map(({ rule }) => rule)];
  };
  assert.deepEqual(sets({ jurisdiction: "AR-A", q: "矿权费" }), [[], ["fees"], ["fee"]]);
  assert.deepEqual(sets({ jurisdiction: "CN", q: "矿权费" }), [[], [], []]);
  assert.deepEqual(sets({}), [["fees"], [], undefined]);
  const dates = (jurisdiction: string) => datesView(reading, Q.dates({ jurisdiction })).items.map(({ document }) => document.id);
  assert.deepEqual([dates("AR-A"), dates("AR-J"), dates("CN")], [["draft", "replace"], ["draft", "mine", "replace"], []]);
  assert.deepEqual(
    documentsView(reading, Q.documents({ jurisdiction: "AR-J" })).items.map(({ id }) => id),
    ["mine"],
  );
});

test("筛选的份数：选了别的条件跟着变，选它自己不变；国家带上省，选中的一份没有也列出来", () => {
  const { reading } = read(SAMPLE, "2026-12-23");
  const places = (rows: contract.V3LawDocuments["places"]) => rows.map(({ place, count }) => [place.code, count]);
  const all = documentsView(reading, Q.documents());
  assert.deepEqual(places(all.places), [
    ["AR", 6],
    ["AR-A", 1],
    ["AR-J", 1],
  ]);
  assert.deepEqual(all.themes, [{ theme: "tax_finance", count: 6 }]);
  assert.deepEqual(
    all.statuses.map((row) => [row.status, row.count]),
    [
      ["in_force", 3],
      ["consultation", 1],
      ["not_in_force", 1],
      ["one_project", 1],
    ],
  );
  const drafts = documentsView(reading, Q.documents({ status: "consultation", jurisdiction: "AR-A" }));
  assert.equal(drafts.total, 0);
  assert.deepEqual(places(drafts.places), [
    ["AR", 1],
    ["AR-A", 0],
  ]);
  assert.deepEqual(
    drafts.statuses.map((row) => [row.status, row.count]),
    [
      ["in_force", 1],
      ["consultation", 0],
    ],
  );
  assert.deepEqual(places(documentsView(reading, Q.documents({ jurisdiction: "CN" })).places).at(-1), ["CN", 0]);
  // “新变化”数的是单子里这段时间的，不是全部。
  const changes = changesView(reading, Q.changes({ jurisdiction: "AR-A", theme: "mineral_rights" }));
  assert.deepEqual(
    [places(changes.places), changes.themes],
    [
      [
        ["AR", 0],
        ["AR-A", 0],
      ],
      [
        { theme: "tax_finance", count: 1 },
        { theme: "mineral_rights", count: 0 },
      ],
    ],
  );
  const listed = changesView(reading, Q.changes());
  assert.equal(listed.places[0]!.count, 1 + listed.recent.length + listed.earlier.reduce((sum, { items }) => sum + items.length, 0));
  assert.deepEqual(places(ruleSetsView(reading, Q.sets()).places), [["AR", 1]]);
});

test("搜索：别的说法、问句、西语不带重音都找得到，对不上的不给", () => {
  const { reading } = read(LAW_REGISTER, "2026-12-23");
  const rule = (q: string) => ruleSetsView(reading, Q.sets({ q })).matches!;
  assert.ok(rule("权利金")[0]!.item.includes("特许费"));
  assert.ok(rule("regalias").length > 0 && rule("regalías").length > 0);
  assert.equal(rule("年费什么时候交")[0]!.item, "年费什么时候交");
  assert.ok(rule("矿权费多少钱")[0]!.item.includes("年费"));
  assert.ok(rule("外汇").every((match) => match.set.id === "ar-rigi"));
  assert.deepEqual(rule("钓鱼许可"), []);
  assert.equal(ruleSetsView(reading, Q.sets()).matches, null);
  // 搜到很多条时只给前面的，总数照实写。
  const many = ruleSetsView(reading, Q.sets({ q: "矿" }));
  assert.ok(many.matches!.length === 60 && many.matches_total! > 60);
  assert.deepEqual([ruleSetsView(reading, Q.sets()).matches_total, ruleSetsView(reading, Q.sets({ q: "钓鱼许可" })).matches_total], [null, 0]);
  const document = (q: object) => documentsView(reading, Q.documents(q));
  // 文号怎么写都找得到那一份，而且排第一；数字从头对，“7号”不会找出一堆 2027 年的。
  for (const q of ["1366/2026", "第1366/2026号总统令", "1366/2026号", "总统令 1366/2026", "总统令1366", "136"])
    assert.equal(document({ q }).items[0]!.id, "ar-decreto-1366-2026", q);
  for (const q of ["自然资规〔2026〕7号", "自然资规2026 7号"]) assert.equal(document({ q }).items[0]!.id, "cn-zrg-2026-7", q);
  assert.equal(document({ q: "第27.742号法律" }).items[0]!.id, "ar-ley-27742");
  assert.equal(document({ q: "矿业法典" }).items[0]!.id, "ar-codigo-de-mineria");
  assert.ok(document({ status: "consultation" }).items.every((row) => row.status === "consultation"));
  const month = document({ month: "2026-12", page_size: 5 });
  assert.equal(month.items.length, 5);
  assert.equal(month.has_more, month.total > 5);
  // 选了一个月，月份计数还是全部的。
  assert.deepEqual(month.months, document({}).months);
  const older = document({ before: "2020-01", page_size: 100 });
  assert.ok(older.total > 0 && older.items.every((row) => row.published! < "2020-01"));
  assert.equal(foldLaw("Régimen 1.366/2026（RIGI）"), "regimen 1 366 2026 rigi");
  assert.equal(lawScore(["进口设备"], "进口设备 免税"), 0);
});

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));
const cardOf = (policy: Policy) => PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((key) => [key, policy[key as keyof Policy]])));
const inLibrary = (id: string, url: string, more: object = {}, name = "basic-facts") => {
  const base = fixture(name);
  const policy = Policy.parse({ ...base, id, ai_metadata: { ...base.ai_metadata, content_id: id }, original_url: url, ...more });
  return { policy, entry: policyEntry(cardOf(policy), policy, "es", "2026-12-23") };
};

test("底账和数据库的同一份只列一次；人工下架的两边都不出现；只有基本信息的不带“原来、现在”", () => {
  const twin = inLibrary("pol_twin", "https://www.gov.invalid/raise/?utm_source=x"),
    plain = inLibrary("pol_plain", "https://gov.invalid/other"),
    known = inLibrary("pol_known", LAW_KNOWN[0]!.url),
    mining = inLibrary("pol_mining", "https://gov.invalid/mining", { importance: 3 }),
    complete = inLibrary("pol_complete", "https://gov.invalid/complete", {}, "complete");
  const library: Library = {
    entries: [twin, plain, known, mining, complete].map((row) => row.entry),
    withdrawn: [inLibrary("pol_gone", "https://gov.invalid/draft").entry.listed, inLibrary("pol_old_twin", "https://gov.invalid/raise").entry.listed],
  };
  const laws = read(SAMPLE, "2026-12-23", library, ["raise"]);
  const listed = laws.reading.entries.map((entry) => entry.listed.id);
  assert.deepEqual(listed, ["law", "raise", "salta", "mine", "replace", "pol_known", "pol_mining", "pol_complete"]);
  // 库里的编号打得开，给的是底账那一份；没列出来的也打得开。
  assert.equal(laws.byId.get("pol_twin")!.listed.id, "raise");
  assert.equal(laws.byId.get("raise")!.listed.policy_id, "pol_twin");
  assert.equal(laws.byId.get("pol_plain")!.listed.id, "pol_plain");
  assert.deepEqual([...laws.withdrawn], ["draft"]);
  assert.equal(laws.byId.has("draft"), false);
  // 核对以后官网换过内容的，每种回答里凡是提到它的地方都带着标记；别的文件不带。
  const marks: Record<string, Record<string, boolean>> = {};
  const walk = (answer: string, value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("original_changed" in value && "id" in value) marks[answer] = { ...marks[answer], [String(value.id)]: value.original_changed === true };
    for (const inside of Object.values(value)) walk(answer, inside);
  };
  // 没有废止它的那一份，它的日子才列得出来。
  const kept = { ...SAMPLE, documents: SAMPLE.documents.filter((row) => row.id !== "replace") };
  for (const [name, answer] of Object.entries(answers(read(kept, "2026-12-23", library, ["raise"])))) walk(name, answer);
  for (const name of ["changes", "dates", "each", "documents", "briefs", "progress"])
    assert.deepEqual(
      Object.entries(marks[name] ?? {}).flatMap(([id, marked]) => (marked ? [id] : [])),
      name === "progress" ? ["fees", "raise"] : ["raise"],
      name,
    );
  assert.deepEqual(
    laws.changed.map((row) => row.id),
    ["raise"],
  );
  for (const entry of laws.reading.entries.filter((row) => row.listed.basis === "basic")) assert.deepEqual(entry.changes, []);
  const brief = contract.V3LawBrief.parse(lawAnswer(laws, NOW, policyBrief(plain.policy, plain.entry, "2026-12-23")));
  assert.deepEqual([brief.basis, brief.changes, brief.duties, brief.set_facts], ["basic", [], [], []]);
});

test("合格的自动解读：旧条文、日子和出处照它自己的字段写，来历标成自动", () => {
  const base = fixture("complete");
  const evidence = base.evidence[0].evidence_id;
  const { policy, entry } = inLibrary(
    "pol_auto",
    "https://gov.invalid/auto",
    {
      headline_zh: "示例：特许费提到 5%",
      instrument_label: "总统令",
      instrument_number: "9/2026",
      rules: [
        {
          item: "特许费",
          change: "changed",
          before: "3%",
          before_basis: "this_document",
          before_evidence_ids: [evidence],
          now: "5%",
          target: null,
          clause_ref: "第1条",
          applies_to: null,
          evidence_ids: [evidence],
        },
        {
          item: "申报",
          change: "changed",
          before: null,
          before_basis: "not_stated",
          before_evidence_ids: [],
          now: "每季度",
          target: null,
          clause_ref: "第2条",
          applies_to: null,
          evidence_ids: [evidence],
        },
      ],
    },
    "complete",
  );
  assert.equal(entry.listed.basis, "automatic");
  assert.equal(entry.listed.label, "总统令 9/2026");
  assert.equal(entry.listed.headline, "示例：特许费提到 5%");
  assert.deepEqual(
    entry.changes.map((row) => [row.before, row.before_state, row.now]),
    [
      ["3%", "earlier", "5%"],
      [null, "unknown", "每季度"],
    ],
  );
  const brief = policyBrief(policy, entry, "2026-12-23");
  assert.deepEqual([brief.reports, brief.comment_how], [policy.related_items, null]);
  assert.equal(brief.changes[0]!.quote, base.evidence[0].excerpt);
  assert.equal(brief.checked_on, null);
});

const time = (meaning: "published" | "signed" | "effective" | "deadline", date: string, basis = "示例依据") =>
  normalizeSourceTime(
    { meaning, raw: date, local_date: date, local_time: null, timezone: null, utc: null, precision: "date", basis, condition_text: null },
    { instantBasis: null, timezoneEvidence: null },
  );
const WORKED_OUT = "原文未写明施行日；按一般规则推算，不是原文所写";
/** 程序从公报读出日期的一份：没有解读，生效日是推算的。 */
const byProgram = (id: string, date: string) => {
  const facts = fixture("basic-facts");
  const effective = time("effective", date, WORKED_OUT);
  return inLibrary(id, `https://gov.invalid/${id}`, {
    dates: [time("signed", "2026-11-28"), { ...effective, event_kind: "entry_into_force", occurrence: "planned" }],
    legal_state: {
      ...facts.legal_state,
      enforcement: {
        ...facts.legal_state.enforcement,
        arrangements: [{ text: WORKED_OUT, time: effective, occurrence: "conditional", scope: null, condition: "以官方原文为准", evidence_ids: [] }],
      },
    },
  });
};

test("没有解读的也写出日期；推算的生效日过去了，不说成已经核实有效", () => {
  const past = byProgram("pol_past", "2026-12-10"),
    ahead = byProgram("pol_ahead", "2027-01-08");
  assert.deepEqual([past.entry.listed.status, past.entry.listed.effective, past.entry.listed.event], ["unknown", "2026-12-10", null]);
  assert.equal(ahead.entry.listed.status, "not_in_force");
  assert.deepEqual(
    ahead.entry.days.map((day) => [day.date, day.kind, day.what, day.condition]),
    [["2027-01-08", "effective", "开始施行", null]],
  );
  const brief = policyBrief(past.policy, past.entry, "2026-12-23");
  assert.deepEqual([brief.basis, brief.signed, brief.changes, brief.derived], ["basic", "2026-11-28", [], [{ value: "2026-12-10", how: WORKED_OUT }]]);

  // 有了解读，这一天还是程序推算的那一天：说法不变，也不当成附了条件。
  const interpreted = (date: string) => {
    const full = fixture("complete"),
      effective = time("effective", date, WORKED_OUT);
    const start = {
      text: WORKED_OUT,
      time: effective,
      occurrence: "conditional",
      scope: null,
      condition: "以官方原文为准",
      evidence_ids: [],
      kind: "effective",
    };
    const policy = {
      ...full,
      legal_brief: { ...full.legal_brief, in_force: "unknown" },
      dates: [{ ...effective, event_kind: "entry_into_force", occurrence: "planned" }],
      legal_state: { ...full.legal_state, applicability: [], deadlines: [], enforcement: { ...full.legal_state.enforcement, arrangements: [start] } },
    } as never;
    const { listed, days } = policyEntry(cardOf(policy), policy, "es", "2026-12-23");
    return [listed.basis, listed.status, listed.effective, days.map((day) => [day.date, day.what, day.condition])];
  };
  assert.deepEqual(interpreted("2026-12-10"), ["automatic", "unknown", "2026-12-10", []]);
  assert.deepEqual(interpreted("2027-01-08"), ["automatic", "not_in_force", "2027-01-08", [["2027-01-08", "开始施行", null]]]);
});

test("原文写明的施行日到了那天就算施行，不用等重新发布；过去了的期限改写在要点里", () => {
  const facts = fixture("basic-facts");
  const stated = time("effective", "2026-12-30", "原文写明的施行日期");
  const basic = {
    ...facts,
    dates: [{ ...stated, event_kind: "entry_into_force", occurrence: "planned" }],
    legal_state: {
      ...facts.legal_state,
      enforcement: {
        ...facts.legal_state.enforcement,
        arrangements: [{ text: "原文写明的施行安排", time: stated, occurrence: "planned", scope: null, condition: null, evidence_ids: [], kind: "effective" }],
      },
    },
  };
  assert.equal(basic.legal_brief.in_force, "unknown");
  const statusOn = (today: string) => policyEntry(cardOf(basic as never), basic as never, "es", today).listed.status;
  assert.deepEqual(["2026-12-29", "2026-12-30", "2027-06-01"].map(statusOn), ["not_in_force", "in_force", "in_force"]);

  const base = fixture("complete");
  const due = time("deadline", "2027-01-05", "原文写明的日期");
  const arrangement = { text: "交上一年的产量表", time: due, occurrence: "planned", scope: null, condition: null, kind: "file_until", who: "采矿权人" };
  const policy = {
    ...base,
    legal_state: {
      ...base.legal_state,
      applicability: [],
      deadlines: [{ ...arrangement, evidence_ids: [base.evidence[0].evidence_id] }],
    },
  } as never;
  const on = (today: string) => {
    const brief = policyBrief(policy, policyEntry(cardOf(policy), policy, "es", today), today);
    return [brief.dates.filter(({ kind }) => kind === "file").map(({ what }) => what), brief.points.slice(base.main_points.length).map(({ text }) => text)];
  };
  assert.deepEqual(on("2027-01-05"), [["交上一年的产量表"], []]);
  assert.deepEqual(on("2027-01-06"), [[], ["2027年1月5日：采矿权人：交上一年的产量表"]]);
});

test("库里的解读：附条件的日子写明条件、不进总单子；关系和来龙去脉认得出并进底账的那一份", () => {
  const base = fixture("complete");
  const evidence = base.evidence[0].evidence_id;
  const auto = inLibrary(
    "pol_auto",
    "https://gov.invalid/auto",
    {
      published_time: time("published", "2026-11-20"),
      relationships: [
        {
          relation: "implements",
          target_policy_id: "pol_twin",
          target_citation: "Ley 1",
          target_title_zh: "示例法",
          target_clause: "第2条",
          evidence_ids: [evidence],
        },
        { relation: "related", target_policy_id: null, target_citation: "Ley 9", evidence_ids: [evidence] },
      ],
      gaps: ["附件还没取到"],
    },
    "complete",
  );
  const twin = inLibrary("pol_twin", "https://www.gov.invalid/raise/?utm_source=x");
  const laws = read(SAMPLE, "2026-12-23", { entries: [auto.entry, twin.entry], withdrawn: [] });
  assert.deepEqual(
    auto.entry.days.map((day) => [day.date, day.condition]),
    [["2027-01-01", "取得主管机关批准后"]],
  );
  assert.equal(auto.entry.listed.next, null);
  assert.ok(datesView(laws.reading, { projects: "true", limit: 200 }).items.every((day) => day.document.id !== "pol_auto"));
  const brief = contract.V3LawBrief.parse(
    lawAnswer(laws, NOW, policyBrief(auto.policy, auto.entry, "2026-12-23", aroundOf(laws, auto.entry, ["pol_auto", "pol_twin"]))),
  );
  assert.deepEqual(
    brief.relations.map((one) => [one.relation, one.title, one.clause, one.document?.id ?? null]),
    [
      ["implements", "示例法（Ley 1）", "第2条", "raise"],
      ["related", "Ley 9", null, null],
    ],
  );
  assert.deepEqual(
    brief.path.map((step) => [step.relation, step.document.id]).sort(),
    [
      [laws.byId.get("raise")!.listed.published! < "2026-11-20" ? "earlier" : "later", "raise"],
      ["this", "pol_auto"],
    ].sort(),
  );
  assert.deepEqual([brief.open, brief.duties[0]!.condition, brief.duties[0]!.exceptions], [["附件还没取到"], base.impacts[0].condition, null]);
  assert.deepEqual(progressView(laws, ["pol_auto"]).items[0]!.next, []);
});

/** 一份解读：生效日和一个申报的日子；condition 写在安排上，日期自己不写。 */
const dated = (id: string, { on, condition = null, repeal = "unknown" }: { on: string; condition?: string | null; repeal?: string }) => {
  const base = fixture("complete");
  const evidence_ids = [base.evidence[0].evidence_id];
  const day = (kind: string, text: string, date: string, more: object = {}) => ({
    text,
    kind,
    time: time("effective", date),
    occurrence: "planned",
    scope: null,
    condition: null,
    evidence_ids,
    ...more,
  });
  return inLibrary(
    id,
    `https://gov.invalid/${id}`,
    {
      published_time: time("published", "2026-10-08"),
      dates: [time("published", "2026-10-08"), { ...time("effective", on), event_kind: "entry_into_force" }],
      legal_brief: { stage: "published", in_force: "unknown", repeal },
      legal_state: {
        ...base.legal_state,
        enforcement: { value: "unknown", basis: null, evidence_ids: [], arrangements: [day("effective", "开始施行", on, { condition })] },
        deadlines: [day("file_until", "交年报", "2027-03-31")],
        repeal: { value: repeal, basis: null, evidence_ids: repeal === "unknown" ? [] : evidence_ids },
      },
    },
    "complete",
  );
};

test("库里的解读：条件只写在安排上的生效日，过去了也不说成已经生效；废止了的不再提醒日子", () => {
  const facts = ({ entry: { listed, days } }: ReturnType<typeof dated>) => [listed.status, listed.effective, listed.event?.kind, days.map((row) => row.what)];
  assert.deepEqual(facts(dated("pol_firm", { on: "2026-12-01" })), ["in_force", "2026-12-01", "effective", ["交年报"]]);
  assert.deepEqual(facts(dated("pol_if", { on: "2026-12-01", condition: "主管机关批准后" })), ["unknown", null, "published", ["交年报"]]);
  const repealed = dated("pol_over", { on: "2026-12-01", repeal: "repealed" });
  assert.deepEqual(facts(repealed), ["repealed", "2026-12-01", "effective", []]);
  const laws = read(SAMPLE, "2026-12-23", { entries: [repealed.entry], withdrawn: [] });
  assert.ok(datesView(laws.reading, Q.dates()).items.every((row) => row.document.id !== "pol_over"));
  assert.deepEqual(progressView(laws, ["pol_over"]).items[0]!.next, []);
});

/** 底账里有文号、有书名号的几份，库里的新文件认得出它们。 */
const NAMED: Register = {
  ...SAMPLE,
  documents: SAMPLE.documents.flatMap((row) =>
    row.id === "replace"
      ? []
      : row.id === "raise"
        ? [{ ...row, number: "200/2026", original_title: "Decreto N° 200/2026" }]
        : row.id === "draft"
          ? [{ ...row, title: "关于公开征求《示例年费管理办法（征求意见稿）》意见的通知" }]
          : [row],
  ),
};
const issued = (id: string, published: string, more: object) =>
  inLibrary(id, `https://gov.invalid/${id}`, { authority: { id: "a", name: "阿根廷总统府" }, published_time: time("published", published), ...more });
/** 库里新来的总统令，动了第 200/2026 号。 */
const acting = (relation: Partial<Policy["relationships"][number]>, effective: string, more: object = {}) => {
  const { legal_state } = fixture("basic-facts"),
    begins = time("effective", effective, "原文写明的施行日期"),
    cited = relation.target_citation ?? "Decreto N° 200/2026";
  const arrangement = { text: "原文写明的施行安排", time: begins, occurrence: "planned", scope: null, condition: null, evidence_ids: [], kind: "effective" };
  return issued("pol_new", "2026-12-10", {
    title: "改示例年费",
    original_title: "Decreto 300/2026",
    instrument_label: "总统令",
    instrument_number: "Decreto 300/2026",
    dates: [{ ...begins, event_kind: "entry_into_force", occurrence: "planned" }],
    legal_state: { ...legal_state, enforcement: { ...legal_state.enforcement, arrangements: [arrangement] } },
    relationships: [{ target_policy_id: null, target_citation: cited, evidence_ids: ["e1"], ...relation }],
    evidence: [{ ...fixture("complete").evidence[0], evidence_id: "e1", excerpt: `el ${cited}` }],
    ...more,
  });
};

test("库里的新文件动了底账里的一份：两边互相点得开，那一份标成正在核对，那套规定里也看得到它；草案等到了正式文本", () => {
  const final = issued("pol_final", "2026-12-20", { title: "关于印发《示例年费管理办法》的通知", original_title: "关于印发《示例年费管理办法》的通知" });
  const amending = acting({ relation: "updates", target_clause: "第2条" }, "2026-12-15");
  const today = "2026-12-23";
  const laws = read(NAMED, today, { entries: [amending.entry, final.entry], withdrawn: [] });
  const { briefs, each, progress } = answers(laws);
  const one = (id: string) => laws.byId.get(id)!.listed;

  // 没有解读、也没有初筛过的新文件，动了底账就列出来。
  assert.deepEqual([one("pol_new").importance, laws.reading.entries.some(({ listed }) => listed.id === "pol_new")], [null, true]);
  assert.deepEqual([one("raise").status, one("raise").original_changed, one("pol_new").sets.map(({ id }) => id)], ["in_force", true, ["fees"]]);
  assert.deepEqual(
    laws.overtaken.map(({ document, by }) => [document.id, by.map(({ listed }) => listed.id)]),
    [
      ["raise", ["pol_new"]],
      ["draft", ["pol_final"]],
    ],
  );
  assert.deepEqual(laws.changed, [], "官网换过内容是另一回事");
  const raised = briefs.find(({ id }) => id === "raise")!;
  assert.deepEqual(
    raised.amended_by.map(({ document, clause }) => [document.id, document.label, clause]),
    [["pol_new", "总统令 300/2026", "第2条"]],
  );
  const path = (brief: { path: { relation: string; document: { id: string } }[] }) => brief.path.map(({ relation, document }) => [relation, document.id]);
  assert.deepEqual(path(raised), [
    ["earlier", "law"],
    ["this", "raise"],
    ["later", "draft"],
    ["later", "pol_new"],
  ]);
  const { entry, policy } = amending;
  const brief = policyBrief(policy, laws.byId.get("pol_new")!, today, aroundOf(laws, entry));
  assert.deepEqual(
    [brief.relations.map(({ title, document }) => [title, document?.id]), path(brief)],
    [
      [["Decreto N° 200/2026", "raise"]],
      [
        ["earlier", "raise"],
        ["this", "pol_new"],
      ],
    ],
  );
  const set = each[0]!;
  assert.ok(set.documents.some(({ id }) => id === "pol_new"));
  const steps = (id: string) => progress.items.find((item) => item.id === id)!.developments.map(({ fact_id, title }) => [fact_id, title]);
  assert.deepEqual(steps("raise")[0], ["amended_pol_new", "总统令 300/2026 改了第2条"]);
  assert.ok(steps("fees").some(([id]) => id === "published_pol_new"));

  // 草案不再等，页面写明正式文本是哪份；那套规定里也不再当成“打算怎么写”。
  const draft = briefs.find(({ id }) => id === "draft")!;
  assert.deepEqual([draft.status, draft.final_text?.id, draft.original_changed, draft.dates, draft.next], ["final_published", "pol_final", false, [], null]);
  assert.deepEqual(steps("draft")[0], ["final_pol_final", "正式文件公布：关于印发《示例年费管理办法》的通知"]);
  const proposed = (library: Library) => ruleSetView(read(NAMED, today, library).reading, "fees")!.groups[0]!.rules[0]!.proposed.length;
  assert.deepEqual([proposed(EMPTY), proposed({ entries: [final.entry], withdrawn: [] })], [1, 0]);

  // 整份废止：到了那天，在有人对过新文件之前只写“还没核实”。
  const ended = (effective: string) => {
    const read_ = read(NAMED, today, { entries: [acting({ relation: "repeals" }, effective).entry], withdrawn: [] });
    const { status, repealed_by, repealed_on, amended_by } = answers(read_).briefs.find(({ id }) => id === "raise")!;
    const days = ruleSetView(read_.reading, "fees")!.dates.flatMap(({ document, what }) => (document.id === "pol_new" ? [what] : []));
    return [status, repealed_by?.id, repealed_on, amended_by.length, progressView(read_, ["raise"]).items[0]!.latest, days];
  };
  assert.deepEqual(ended("2026-12-15"), ["unknown", "pol_new", null, 0, "可能被总统令 300/2026 废止，还没核实", []]);
  assert.deepEqual(ended("2027-02-01"), ["in_force", "pol_new", "2027-02-01", 0, "被总统令 300/2026 废止，2027年2月1日起", ["总统令 300/2026：开始施行"]]);
  // 人工下架的新文件，说过的话也跟着撤掉。
  assert.deepEqual(read(NAMED, today, { entries: [], withdrawn: [amending.entry.listed, final.entry.listed] }).overtaken, []);
});

test("库里的草案：还在征求意见时写怎么提，正式文本出来了就不再叫人几天内提意见", () => {
  const base = fixture("complete"),
    within = "公开征求意见 30 天",
    title = "关于公开征求《示例年费管理办法（征求意见稿）》意见的通知";
  const evidence_ids = [base.evidence[0].evidence_id];
  const says = (value: string) => ({ value, basis: "示例依据", evidence_ids });
  const call = { text: within, how: "发到 ley@gov.invalid", kind: "comment_until", time: null, occurrence: "planned", scope: null, condition: null };
  const { entry, policy } = inLibrary(
    "pol_draft",
    "https://gov.invalid/pol_draft",
    {
      title,
      original_title: title,
      nature: { code: "draft", label: "草案" },
      published_time: time("published", "2026-11-01"),
      legal_brief: { stage: "proposed", in_force: "no", repeal: "unknown" },
      legal_state: {
        ...base.legal_state,
        nature: says("draft"),
        legislative_stage: says("proposed"),
        enforcement: { ...says("not_in_force"), arrangements: [] },
        deadlines: [{ ...call, evidence_ids }],
      },
      gaps: [`${within}，原文没写从哪天算起。`, "附件没有取到。"],
    },
    "complete",
  );
  const formal = "关于印发《示例年费管理办法》的通知";
  const final = issued("pol_final", "2026-12-20", { title: formal, original_title: formal }).entry;
  const page = (...others: Library["entries"]) => {
    const laws = read(SAMPLE, "2026-12-23", { entries: [entry, ...others], withdrawn: [] }),
      now = laws.byId.get("pol_draft")!;
    const { status, final_text, open } = policyBrief(policy, now, "2026-12-23", aroundOf(laws, now));
    return [status, final_text?.id, open];
  };
  assert.deepEqual(page(), ["draft", undefined, ["附件没有取到。"]]);
  assert.deepEqual(page(final), ["final_published", "pol_final", ["附件没有取到。"]]);
});

test("新文件可能废止了一份，说不准：那套规定里也看得到它，追踪那套规定也看得到它的日子", () => {
  const laws = read(NAMED, "2026-12-23", {
    // 只写了号，没写年份。
    entries: [acting({ relation: "repeals", target_citation: "Decreto N° 200" }, "2027-02-01").entry],
    withdrawn: [],
  });
  const { briefs, each, progress } = answers(laws);
  const { status, repealed_by, repealed_on, original_changed } = briefs.find(({ id }) => id === "raise")!;
  assert.deepEqual([status, repealed_by?.id, repealed_on, original_changed], ["unknown", "pol_new", null, true]);
  assert.ok(each[0]!.documents.some(({ id }) => id === "pol_new"));
  assert.deepEqual(
    laws.overtaken.map(({ document, by }) => [document.id, by.map(({ listed }) => listed.id)]),
    [["raise", ["pol_new"]]],
  );
  const next = progress.items.find(({ id }) => id === "fees")!.next.map(({ what }) => what);
  assert.ok(next.includes("总统令 300/2026：开始施行"), next.join("\n"));
  // 引用只写了号，那句原文里写着年份：就是那一年的。
  const evidence = [{ ...fixture("complete").evidence[0], evidence_id: "e1", excerpt: "Derógase el Decreto N° 200/2026" }];
  const full = acting({ relation: "repeals", target_citation: "Decreto N° 200" }, "2027-02-01", { evidence }).entry;
  assert.deepEqual(read(NAMED, "2026-12-23", { entries: [full], withdrawn: [] }).relations.later.get("raise")!.ended, { by: "pol_new", on: "2027-02-01" });
});

const rewrite = ({ documents, ...rest }: Register, change: (row: LawDocument) => LawDocument): Register => ({ ...rest, documents: documents.map(change) });
/** 库里新来的那份总统令，后来整理进了底账。 */
const WORKED: Register = {
  ...NAMED,
  documents: [
    ...NAMED.documents,
    doc("new", "2026-12-10", {
      url: "https://gov.invalid/pol_new",
      number: "300/2026",
      added: "2026-12-22",
      changes: [{ rule: "fee", change: "changed", now: "每年 260 比索", ...said }],
    }),
  ],
};
const step = (laws: Laws, id: string, by: RegExp) => progressView(laws, [id]).items[0]!.developments.filter(({ fact_id }) => by.test(fact_id));

test("新文件整理进底账以后，追踪的人看过的几步还是那几步；库里没报过的才算新的", () => {
  const today = "2026-12-23";
  const seen = acting({ relation: "updates", target_clause: "第2条" }, "2026-12-12");
  assert.equal(seen.entry.since, "2026-10-09");
  const library = { entries: [seen.entry], withdrawn: [] };
  const [before, after] = [read(NAMED, today, library), read(WORKED, today, library)];
  assert.equal(after.byId.get("pol_new")!.listed.id, "new");
  for (const [id, by] of [
    ["raise", /^amended_/],
    ["fees", /^published_(?:pol_)?new$/],
  ] as const) {
    const [was, is] = [step(before, id, by), step(after, id, by)];
    assert.deepEqual([was.length, is.map((one) => [one.fact_id, one.first_public_at])], [1, was.map((one) => [one.fact_id, one.first_public_at])], id);
    assert.deepEqual(
      is.map(({ document }) => document),
      ["new"],
      "点开是底账的那一份",
    );
  }
  // 追踪的就是这份新文件：它自己的几步也还是那几步。
  const own = (laws: Laws) => step(laws, "pol_new", /./).map((one) => [one.fact_id, one.first_public_at]);
  assert.deepEqual([own(after), own(before).length], [own(before), 1]);
  // 核对旧文件时新文件已经在库里，那时没在旧文件的页面上报过：整理进底账那天才算新的。
  const checkedLater = (register: Register) =>
    rewrite(register, (row) => (row.id === "raise" ? { ...row, checked: { ...row.checked, on: "2026-12-20" } } : row));
  assert.deepEqual(
    [NAMED, WORKED].map((register) =>
      step(read(checkedLater(register), today, library), "raise", /^amended_/).map((one) => [one.fact_id, one.first_public_at]),
    ),
    [[], [["amended_new", "2026-12-21T16:00:00.000Z"]]],
  );
  // 被它废止的一份只在库里：库里那份新文件没读出来的，整理时才写上，也算新的；读出来了的，照旧。
  const old = issued("pol_old", "2020-05-01", { title: "示例旧令", original_title: "Decreto 150/2020", instrument_number: "Decreto 150/2020" }).entry;
  const ending = rewrite(WORKED, (row) => (row.id === "new" ? { ...row, repeals: [{ title: "Decreto N° 150/2020" }] } : row));
  for (const [relationships, known] of [
    [[], ["repealed_new", "2026-12-21T16:00:00.000Z"]],
    [undefined, ["repealed_pol_new", "2026-12-09T16:00:00.000Z"]],
  ] as const) {
    const { entry } = acting({ relation: "repeals", target_citation: "Decreto N° 150/2020" }, "2026-12-12", relationships && { relationships });
    const laws = read(ending, today, { entries: [entry, old], withdrawn: [] });
    assert.deepEqual(
      step(laws, "pol_old", /^repealed_/).map((one) => [one.fact_id, one.first_public_at]),
      [known],
    );
  }
  // 库里那份没写明动了谁：读者没在这里见过，算新来的。
  const quiet = read(WORKED, today, { entries: [acting({}, "2026-12-12", { relationships: [] }).entry], withdrawn: [] });
  for (const [id, by] of [
    ["raise", "amended_new"],
    ["fees", "published_new"],
  ] as const)
    assert.deepEqual(
      step(quiet, id, /_(?:pol_)?new$/).map((one) => [one.fact_id, one.first_public_at]),
      [[by, "2026-12-21T16:00:00.000Z"]],
      id,
    );
});

test("新文件在库里时写的是一种，整理进底账才看出是另一种：是新的一步，读者还没见过", () => {
  const today = "2026-12-23";
  /** 整理以前、以后，读者在 id 那一份的追踪里看到它的哪几步。 */
  const seen = (entry: Library["entries"][number], id: string, before: Register, after: Register) =>
    [before, after].map((register) =>
      step(read(register, today, { entries: [entry], withdrawn: [] }), id, /_(?:pol_)?(?:new|final)$/).map(({ fact_id }) => fact_id),
    );
  // 库里写的是改了几条，整理时看出是整份废止。
  const ends = rewrite(WORKED, (row) => (row.id === "new" ? { ...row, repeals: [{ title: "第200/2026号总统令", document: "raise" }] } : row));
  const amending = acting({ relation: "updates", target_clause: "第2条" }, "2026-12-12").entry;
  assert.deepEqual(seen(amending, "raise", NAMED, ends), [["amended_pol_new"], ["repealed_new"]]);
  // 决议各机关各排各的号：库里那份看不出是哪个机关的，那时没写它改了几条，整理时才写明机关。
  const MINING = "阿根廷经济部矿业秘书处";
  const resolutions = (register: Register) =>
    rewrite(register, (row) =>
      ["raise", "new"].includes(row.id) ? { ...row, instrument: "部门决议", authority: MINING, original_title: `Resolución ${row.number}` } : row,
    );
  for (const [name, was, is] of [
    [MINING, ["amended_pol_new"], ["amended_pol_new"]],
    ["SECRETARÍA DE EJEMPLO", [], ["amended_new"]],
  ] as const) {
    const { entry } = acting({ relation: "updates", target_citation: "Resolución N° 200/2026", target_clause: "第2条" }, "2026-12-12", {
      authority: { id: "a", name },
      original_title: "Resolución 300/2026",
      instrument_label: "部门决议",
      instrument_number: "Resolución 300/2026",
    });
    assert.deepEqual(seen(entry, "raise", resolutions(NAMED), resolutions(WORKED)), [was, is], name);
  }
  // 草案的正式文本，库里的标题只有令号，那时认不出；整理时才写全了标题。
  const FORMAL = "关于印发《示例年费管理办法》的通知";
  const final = doc("final", "2026-12-20", { title: FORMAL, url: "https://gov.invalid/pol_final", added: "2026-12-22" });
  for (const [title, was, is] of [
    [FORMAL, ["final_pol_final"], ["final_pol_final"]],
    ["示例部令第20号", [], ["final_final"]],
  ] as const) {
    const { entry } = issued("pol_final", "2026-12-20", { title, original_title: title });
    assert.deepEqual(seen(entry, "draft", NAMED, { ...NAMED, documents: [...NAMED.documents, final] }), [was, is], title);
  }
});
