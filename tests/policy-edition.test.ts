// The page of one document (TASK-1064): what it is called and where it is from, and how the statements that stood up to
// the original are laid out on it. Both the site and the exam make their pages here. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { instrumentLabel } from "../modules/policy/backend/core/instrument-label.ts";
import { briefAlone } from "../modules/policy/backend/laws/from-policy.ts";
import { type Interpretation, type Item, saysOf, type Told } from "../modules/policy/backend/pipeline/interpretation/items.ts";
import { type EditionInput, editionOf } from "../modules/policy/backend/publication/edition.ts";
import { basicPolicy, policyBackfill, type PolicyDocumentFacts } from "../modules/policy/backend/publication/policies-project.ts";
import { readFacts } from "../modules/policy/backend/publication/read-facts.ts";

const TODAY = "2026-08-10";
const URL_OF = "https://source.invalid/resolucion-77";
const day = (date: string, meaning: "published" | "updated" = "published") =>
  normalizeSourceTime(
    { meaning, raw: date, local_date: date, local_time: null, utc: null, timezone: null, precision: "date", basis: "来源列表日期", condition_text: null },
    { instantBasis: null, timezoneEvidence: null },
  );
const META: PolicyDocumentFacts = {
  originalTitle: "Resolución 77/2026",
  documentNumber: "Resolución 77/2026",
  authority: "阿根廷经济部矿业秘书处",
  jurisdiction: "AR",
  officialUrl: URL_OF,
  observedAt: `${TODAY}T04:00:00.000Z`,
  discoveredAt: `${TODAY}T04:00:00.000Z`,
  publicationDate: { origin: "source", interpretation: "parsed", time: day("2026-08-03") },
};
const TEXT = [
  "Ciudad de Buenos Aires, 31/07/2026",
  "EL SECRETARIO DE MINERÍA RESUELVE:",
  "ARTÍCULO 1°.- Apruébase el Registro de Exploradores Mineros.",
  "ARTÍCULO 2°.- Los titulares deberán inscribirse antes del 30 de septiembre de 2026.",
  "ARTÍCULO 3°.- La presente entrará en vigencia el día de su publicación en el Boletín Oficial.",
  "",
].join("\n");
const IDS = {
  policy: "pol",
  version: "ver",
  originalExpression: "exp",
  originalRevision: "rev",
  translationExpression: "zh",
  translationRevision: "zh-rev",
  authority: "org",
  publisher: "pub",
};
const quotes = [
  { id: "e1", part_id: "part-1", quote: "Apruébase el Registro de Exploradores Mineros", place: "第1条" },
  { id: "e2", part_id: "part-2", quote: "deberán inscribirse antes del 30 de septiembre de 2026", place: "第2条" },
];
let serial = 0;
const item = (told: Told, ...evidence_ids: string[]): Item => ({ ...told, id: `i${++serial}`, says: saysOf(told), evidence_ids });
const duty = (value: Partial<Extract<Told, { kind: "duty" }>> = {}) =>
  item(
    {
      kind: "duty",
      theme: "mineral_rights",
      who: "勘查许可持有人",
      modality: "must",
      action: "登记",
      when: "2026年9月30日前",
      otherwise: null,
      condition: null,
      exceptions: null,
      ...value,
    },
    "e2",
  );
const rule = (value: Partial<Extract<Told, { kind: "rule" }>>) =>
  item({ kind: "rule", item: "登记", change: "new", now: "要先登记", before: null, before_evidence_ids: [], applies_to: null, target: null, ...value }, "e1");
const point = (text: string) => item({ kind: "point", text }, "e1");
const interpretation = (items: Item[], more: Partial<Interpretation> = {}): Interpretation => ({
  relevance: "relevant",
  headline_zh: "勘查许可持有人要在 9 月底前登记",
  summary_zh: "新设勘查人登记，2026年9月30日前办完。",
  items,
  evidence: quotes,
  unread: [],
  refused: 0,
  ...more,
});
async function edition(told: Interpretation | null, meta: PolicyDocumentFacts = META, text = TEXT) {
  const basic = basicPolicy(meta, IDS, `${TODAY}T04:00:00.000Z`, 1)!;
  // The whole text is there to be read; without that the record holds no interpretation.
  basic.expressions[0]!.reading_state = "complete";
  basic.reading = {
    mode: "original",
    state: "complete",
    completeness: "complete",
    completed_blocks: 1,
    total_blocks: 1,
    blocks: [],
    next_cursor: null,
    attribution: "原文",
    limitation: null,
    language: "es",
    document_revision_id: IDS.originalRevision,
    expression_id: IDS.originalExpression,
    redistribution: "restricted",
  };
  const gate = classifyInstrument({ title: meta.originalTitle, number: meta.documentNumber, issuer: "SECRETARÍA DE MINERÍA", text, language: "es" });
  assert.equal(gate.reason, "instrument");
  const input: EditionInput = {
    gate,
    facts: readFacts(meta, { text, confirmed: text }, gate),
    triage: null,
    chineseTitle: false,
    interpretation: told,
    sourceOf: (part) => ({ url: URL_OF, locator: part }),
    sourceId: "source",
    excerptAllowed: true,
    today: TODAY,
    evidenceId: async (name) => `x-${name.replace(":", "-")}`,
  };
  return editionOf(basic, input);
}

test("a document is called what readers call it, by its kind and the body that made it", () => {
  const called = (kind: string, authority: string, number: string | null = null, change: "amendment" | "repeal" | null = null) =>
    instrumentLabel({ kind, change }, authority, number);
  assert.equal(called("decreto", "阿根廷总统府"), "总统令");
  assert.equal(called("decreto", "萨尔塔省政府"), "省长令");
  assert.equal(called("resolucion", "阿根廷经济部"), "经济部决议");
  assert.equal(called("resolucion", "阿根廷经济部矿业秘书处"), "矿业秘书处决议");
  assert.equal(called("resolucion", "阿根廷矿业秘书处、税务和海关局（ARCA）"), "联合决议");
  assert.equal(called("resolucion", "Ministerio de Obras"), null, "no half Chinese, half Spanish name");
  assert.equal(called("zh_regulation", "国务院", "国务院令第900号"), "行政法规");
  assert.equal(called("zh_normative_notice", "自然资源部", "自然资规〔2026〕9号"), "部门规范性文件");
  assert.equal(called("zh_normative_notice", "云南省自然资源厅", "云自然资规〔2026〕9号"), "地方规范性文件");
  assert.equal(called("zh_amendment_decision", "自然资源部", "自然资源部令第99号", "repeal"), "废止决定");
  assert.equal(called("zh_regulation", "国家矿山安全监察局"), null, "an order or not: nothing says so");
});

test("a province's document is from that province, and from its country", () => {
  const places = (authority: string, jurisdiction = "AR") =>
    basicPolicy({ ...META, authority, jurisdiction }, IDS, `${TODAY}T04:00:00.000Z`, 1)!.jurisdictions.map(({ code }) => code);
  assert.deepEqual(places("阿根廷经济部"), ["AR"]);
  assert.deepEqual(places("萨尔塔省政府"), ["AR", "AR-A"]);
  assert.deepEqual(places("Secretaría de Obras de la Provincia de San Juan"), ["AR", "AR-J"]);
  assert.deepEqual(places("新疆维吾尔自治区自然资源厅", "CN"), ["CN", "CN-XJ"]);
});

test("without an interpretation the page has the program's own facts, and says what is not there", async () => {
  const { basic, full } = await edition(null);
  assert.equal(full, null);
  assert.deepEqual([basic.instrument_label, basic.legal_brief.in_force, basic.interpretation_state], ["矿业秘书处决议", "yes", "basic_facts"]);
  const page = briefAlone(basic, TODAY);
  assert.deepEqual([page.label, page.signed, page.effective, page.changes, page.duties], ["矿业秘书处决议 77/2026", "2026-07-31", "2026-08-03", [], []]);
});

test("every statement stands in the field the page has for it, with its clause and its quote", async () => {
  const { full } = await edition(
    interpretation([
      item({ kind: "title", text: "设立勘查人登记的第77/2026号决议" }),
      rule({}),
      duty({ exceptions: "面积不到 10 公顷的除外" }),
      item({ kind: "date", what_kind: "comply_until", date: "2026-09-30", what: "办完登记", who: "勘查许可持有人", condition: null }, "e2"),
      item({ kind: "date", what_kind: "comply_until", date: "2026-08-01", what: "提交旧表", who: null, condition: null }, "e2"),
      point("登记只收电子件"),
      item({ kind: "open", text: "登记的网址" }, "e1"),
    ]),
  );
  assert.ok(full);
  assert.deepEqual([full.title, full.headline_zh, full.guide], ["设立勘查人登记的第77/2026号决议", "勘查许可持有人要在 9 月底前登记", full.summary]);
  const page = briefAlone(full, TODAY);
  assert.deepEqual([page.basis, page.summary, page.guide], ["automatic", "新设勘查人登记，2026年9月30日前办完。", null], "the same words are not told twice");
  assert.deepEqual(
    page.changes.map(({ item, change, now, clause, quote }) => [item, change, now, clause, quote]),
    [["登记", "new", "要先登记", "第1条", quotes[0]!.quote]],
  );
  assert.deepEqual(
    page.duties.map(({ who, modality, action, when, condition, exceptions, clause }) => [who, modality, action, when, condition, exceptions, clause]),
    [["勘查许可持有人", "must", "登记", "2026年9月30日前", null, "面积不到 10 公顷的除外", "第2条"]],
    "what the original leaves unsaid is left out, not filled in",
  );
  assert.deepEqual(
    page.dates.map(({ date, kind, what }) => [date, kind, what]),
    [["2026-09-30", "comply", "办完登记"]],
  );
  assert.deepEqual(
    page.points.map(({ text }) => text),
    ["登记只收电子件", "2026年8月1日：提交旧表"],
    "a day that is over is still told",
  );
  assert.deepEqual(page.open, ["登记的网址"]);
});

test("a rule is only called new beside others that compare if the document changes any", async () => {
  const compared = rule({ item: "费率", change: "changed", now: "5%", before: "3%", before_evidence_ids: ["e1"] });
  const { full } = await edition(interpretation([compared, rule({}), duty()]));
  assert.deepEqual(
    full!.rules!.map(({ change, before }) => [change, before]),
    [
      ["changed", "3%"],
      ["changed", null],
    ],
  );
  const many = await edition(interpretation([...Array.from({ length: 14 }, (_, at) => rule({ item: `第 ${at + 1} 项` })), duty()]));
  assert.deepEqual(
    [many.full!.rules!.length, many.full!.main_points.map(({ text }) => text)],
    [12, ["第 13 项：要先登记", "第 14 项：要先登记"]],
    "what the table cannot hold is told among the points",
  );
});

test("little that stood up beside much that did not is said so, and parts nobody could read are named", async () => {
  const { full } = await edition(interpretation([duty()], { refused: 5, unread: ["第3条到第5条"] }));
  assert.deepEqual(
    full!.open_points!.map(({ kind, text }) => [kind, text]),
    [
      ["unclear", "这几处没能解读，请看官方原文：第3条到第5条"],
      ["unclear", "另有 5 条内容没有通过和原文的核对，这里没有写；完整规定请看官方原文。"],
    ],
  );
  const said = async (items: Item[], refused: number) => (await edition(interpretation(items, { refused }))).full!.open_points!.length > 0;
  assert.equal(await said([duty(), point("一"), point("二")], 1), false);
  assert.equal(await said([duty()], 2), true, "one stood up and two did not");
  assert.equal(await said([duty(), point("一")], 1), true, "a third of it did not");
});

test("a decision on one project names it, and a page without any duty still says whom it concerns", async () => {
  const { full } = await edition(
    interpretation([
      item({ kind: "project", name: "Proyecto Alfa", company: null, minerals: ["锂", "硼"], investment: "3 亿美元", invest_by: null }, "e1"),
      item({ kind: "project", name: "PROYECTO ALFA", company: "Alfa S.A.", minerals: ["锂"], investment: "1 亿美元", invest_by: "2029-12-31" }, "e2"),
      point("批准这个项目"),
    ]),
  );
  assert.deepEqual([full!.scope!.kind, full!.scope!.project!.minerals], ["project", ["li", "other"]]);
  assert.equal(full!.impacts.length, 1);
  const page = briefAlone(full!, TODAY);
  assert.equal(page.status, "one_project");
  const { name, company, investment, invest_by } = page.project!;
  assert.deepEqual([name, company, investment, invest_by], ["Proyecto Alfa", "Alfa S.A.", "3 亿美元", "2029-12-31"], "what two parts say of it, together");
  assert.deepEqual(page.duties, [], "the page of the library has said it above");
});

test("a document that others are named in is linked by the program's reading, with the name the interpretation gives it", async () => {
  const text = TEXT.replace(
    "Apruébase el Registro de Exploradores Mineros.",
    "Sustitúyese el artículo 4° de la Resolución N° 12/2019 por el siguiente: “Todos”.",
  );
  const { full } = await edition(
    interpretation([
      duty(),
      item({ kind: "relation", relation: "updates", citation: "resolución 12 del 4 de marzo de 2019", title_zh: "勘查登记办法", clause: "第4条" }, "e1"),
      item({ kind: "relation", relation: "related", citation: "ley 24.196", title_zh: "矿业投资法", clause: null }, "e1"),
      item({ kind: "relation", relation: "related", citation: "Resolución 77/2026", title_zh: "本决议", clause: null }, "e1"),
      item({ kind: "relation", relation: "updates", citation: "Resolución N° 77 de 2026 de la Secretaría de Minería", title_zh: null, clause: "第1条" }, "e1"),
      item({ kind: "relation", relation: "related", citation: "Resolución N° 177/2026", title_zh: null, clause: null }, "e1"),
    ]),
    META,
    text,
  );
  assert.deepEqual(
    full!.relationships.map(({ relation, target_title_zh, target_clause }) => [relation, target_title_zh, target_clause]),
    [
      ["updates", "勘查登记办法", "第4条"],
      ["related", "矿业投资法", null],
      ["related", null, null],
    ],
    "and never with itself, however its number is written",
  );
  assert.deepEqual(
    briefAlone(full!, TODAY).relations.map(({ title }) => title),
    ["勘查登记办法（Resolución N° 12/2019）", "矿业投资法（Ley N° 24.196）", "Resolución N° 177/2026"],
    "however the text writes its number, which stands beside the name",
  );
});

test("each thing done to a document keeps its own clause, whatever else the text says of the same one and in which order", async () => {
  const text = TEXT.replace(
    "ARTÍCULO 2°.-",
    [
      "ARTÍCULO 1° BIS.- Sustitúyese el artículo 5° de la Resolución N° 12/2019 por el siguiente: “ARTÍCULO 5°.- Todos”.",
      "ARTÍCULO 1° TER.- Derógase el artículo 10 de la Resolución N° 12/2019.",
      "ARTÍCULO 1° QUATER.- Derógase la Resolución N° 13/2019.",
      "ARTÍCULO 2°.-",
    ].join("\n"),
  );
  const about = (relation: "updates" | "repeals" | "related" | "implements", number: string, clause: string | null, title_zh: string | null = null) =>
    item({ kind: "relation", relation, citation: `Resolución N° ${number}`, title_zh, clause }, "e1");
  const told = [
    about("updates", "12/2019", "第5条"),
    about("repeals", "12/2019", "第10条"),
    about("related", "12/2019", "第3条", "勘查登记办法"),
    // The program has read that this one is gone as a whole.
    about("updates", "13/2019", "第2条"),
    about("repeals", "13/2019", "第2条"),
    // Two parts of the text speak of one document, and a mention stands before what is done to it.
    about("related", "14/2019", null),
    about("updates", "14/2019", "第1条", "矿权费办法"),
    about("updates", "14/2019", "第7条"),
  ];
  for (const order of [told, [...told].reverse()]) {
    const { full } = await edition(interpretation([duty(), ...order]), META, text);
    const relations = full!.relationships.map(({ relation, target_citation, target_title_zh, target_clause }) =>
      [relation, target_citation, target_title_zh, target_clause].join("｜"),
    );
    assert.deepEqual(relations.slice(0, 3), [
      "updates｜Resolución N° 12/2019｜勘查登记办法｜第5条",
      "repeals｜Resolución N° 12/2019｜勘查登记办法｜第10条",
      "repeals｜Resolución N° 13/2019｜｜",
    ]);
    assert.equal(relations.length, 4);
    assert.match(relations[3]!, /^updates｜Resolución N° 14\/2019｜矿权费办法｜(?:第1条、第7条|第7条、第1条)$/u);
  }
});

test("a very long document says how much of it the page has no room for", async () => {
  const many = (count: number, make: (at: number) => Item) => Array.from({ length: count }, (_, at) => make(at + 1));
  const { full } = await edition(
    interpretation([
      ...many(33, (at) => duty({ action: `登记第 ${at} 类矿区`, when: null })),
      ...many(39, (at) => point(`第 ${at} 点`)),
      ...many(12, (at) => item({ kind: "open", text: `第 ${at} 件没定的事` }, "e1")),
    ]),
  );
  assert.deepEqual([full!.impacts.length, full!.main_points.length, full!.open_points!.length], [30, 40, 12]);
  assert.equal(full!.main_points.at(-1)!.text, "勘查许可持有人必须登记第 31 类矿区");
  assert.equal(full!.open_points![0]!.text, "这份文件内容很多，还有 2 条没有列在这里，请看官方原文。");
  assert.equal(full!.open_points!.at(-1)!.text, "还有 2 条留待以后规定或没有写明的，没有列在这里，请看官方原文。");
});

test("a day that was worked out says how beside itself, and a day that is written says nothing of the kind", async () => {
  const ends = TEXT.replace(
    "ARTÍCULO 3°.- La presente entrará en vigencia el día de su publicación en el Boletín Oficial.",
    "ARTÍCULO 3°.- La presente medida tendrá vigencia hasta el 31 de diciembre de 2026.",
  );
  const { basic } = await edition(null, META, ends);
  assert.deepEqual(
    briefAlone(basic, TODAY).dates.map(({ date, kind, derived }) => [date, kind, derived?.slice(0, 8) ?? null]),
    [
      ["2026-08-12", "effective", "原文未写明施行日"],
      ["2026-12-31", "expires", null],
    ],
  );
  // Past the day that only a rule gives nobody says it is in force; past the last day that is written it is over.
  assert.deepEqual(
    ["2026-09-01", "2027-01-01"].map((today) => briefAlone(basic, today).status),
    ["unknown", "expired"],
  );
  const comments = TEXT.replace(
    "ARTÍCULO 2°.- Los titulares deberán inscribirse antes del 30 de septiembre de 2026.",
    "ARTÍCULO 2°.- Sométese a consulta pública, por el plazo de QUINCE (15) días corridos contados desde la publicación de la presente, el proyecto que se agrega como Anexo I.",
  );
  const [counted] = briefAlone((await edition(null, META, comments)).basic, TODAY).dates;
  assert.deepEqual([counted!.date, counted!.kind], ["2026-08-18", "comment"]);
  assert.match(counted!.derived!, /15 天，从公布那天算起/u);
});

test("a term without a last day leaves open whether the document is still in force", async () => {
  // It begins on the day that a silent text does; two years from when, it does not say.
  const lasts = TEXT.replace(
    "ARTÍCULO 3°.- La presente entrará en vigencia el día de su publicación en el Boletín Oficial.",
    "ARTÍCULO 3°.- La presente medida tendrá una vigencia de DOS (2) años.",
  );
  const { basic } = await edition(null, META, lasts);
  assert.ok(briefAlone(basic, TODAY).open.includes("有效期 2 年，原文没有写到期的具体日期。"));
  assert.deepEqual(
    ["2026-08-04", "2027-01-01", "2030-01-01"].map((today) => briefAlone(basic, today).status),
    ["not_in_force", "unknown", "unknown"],
  );
});

test("an end or a condition that the program does not understand never leaves a document in force", async () => {
  const written = "ARTÍCULO 3°.- La presente entrará en vigencia el día de su publicación en el Boletín Oficial.",
    note = "有效到什么时候、有没有附带条件，原文有专门的条文，请看官方原文。";
  const page = async (more: string, told: Interpretation | null = null) => {
    const { basic, full } = await edition(told, META, TEXT.replace(written, `${written}\nARTÍCULO 4°.- ${more}`));
    const { status, open } = briefAlone(full ?? basic, TODAY);
    return [status, open.includes(note)];
  };
  assert.deepEqual(await page("Comuníquese y archívese."), ["in_force", false]);
  for (const told of [null, interpretation([duty()])]) {
    assert.deepEqual(await page("La presente caducará cuando la Autoridad de Aplicación apruebe el nuevo procedimiento.", told), ["unknown", true]);
    assert.deepEqual(await page("Esta medida se aplicará mientras dure la emergencia energética.", told), ["unknown", true]);
  }
});

test("a text that ends more documents than a page has room for says how many are not on it", async () => {
  const list = (count: number) => Array.from({ length: count }, (_, at) => `${at + 1}/2019`).join(", ");
  const ending = (count: number) =>
    TEXT.replace(
      "ARTÍCULO 2°.- Los titulares deberán inscribirse antes del 30 de septiembre de 2026.",
      `ARTÍCULO 2°.- Deróganse las Resoluciones Nros. ${list(count)}.`,
    );
  const told = async (count: number, interpreted: boolean) => {
    const { basic, full } = await edition(interpreted ? interpretation([point("登记只收电子件")]) : null, META, ending(count));
    const page = briefAlone(full ?? basic, TODAY);
    return [page.relations.length, page.open.filter((text) => text.includes("没有列在这里"))];
  };
  for (const interpreted of [false, true]) {
    assert.deepEqual(await told(60, interpreted), [60, []]);
    assert.deepEqual(await told(130, interpreted), [130, []], "each of them has to learn of its end from here");
    // One of the thousand quotes is that of its own beginning.
    assert.deepEqual(await told(1_050, interpreted), [999, ["这份文件改动或废止的文件很多，还有 51 份没有列在这里，请看官方原文。"]]);
  }
});

test("what the public record refuses leaves the reader the basic facts", async () => {
  const { basic, full } = await edition(interpretation([duty()], { headline_zh: "长".repeat(61) }));
  assert.equal(full, null);
  assert.equal(basic.interpretation_state, "basic_facts");
});

test("backfill compares the source calendar and never guesses an unknown timezone", () => {
  const time = { ...day("2026-01-01"), timezone: "Asia/Shanghai" };
  assert.equal(policyBackfill(time, "2026-01-01T17:00:00Z"), true);
  assert.equal(policyBackfill(time, "2026-01-01T10:00:00Z"), false);
  assert.equal(policyBackfill({ ...time, timezone: null }, "2026-01-02T17:00:00Z"), false);
});
