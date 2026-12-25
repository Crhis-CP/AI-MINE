// Amounts in the Chinese copy settled against the source (editorial/figure-copy.ts). The cases marked with a
// date are what readers saw on the site that day. Pure: no database, no model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleWritingFigures } from "../packages/backend/src/editorial/analyze.ts";
import { chineseAmount, misscaledAmounts, settleFigures } from "../packages/backend/src/editorial/figure-copy.ts";
import { numberStyle } from "../packages/backend/src/editorial/figures.ts";

const ARIZARO =
  "El Gobierno de Canadá rechazó la venta del proyecto de litio Arizaro a China Union Holdings Ltd., en una operación valuada en US$ 175 millones. El reclamo de REMSa asciende a US$ 13.011.503. La tasa interna de retorno es del 42,1% y el valor actual neto de US$ 3.853 millones.";
const CENTINELA =
  "La iniciativa contempla una inversión de US$4.400 millones, con un avance de 90,6%, y procesará 95.000 toneladas al día. Sumará 144.000 toneladas de cobre.";

const CASES: Array<{ name: string; source: string; language?: string; copy: string; settled: string }> = [
  // What readers saw
  {
    name: "millones converted a hundred times too large (2026-12-17)",
    source: ARIZARO,
    copy: "否决了出售Arizaro锂项目的交易，该交易价值US$ 175亿美元。无法偿还US$ 13,011,503债务。",
    settled: "否决了出售Arizaro锂项目的交易，该交易价值1.75亿美元。无法偿还US$ 13,011,503债务。",
  },
  {
    name: "a thousands dot copied before 百万 (2026-12-17)",
    source: CENTINELA,
    copy: "项目投资 US$4.400 百万，总体进度 90,6%，日处理 95.000 吨矿石，新增 144.000 吨铜。",
    settled: "项目投资 44亿美元，总体进度 90.6%，日处理 95,000 吨矿石，新增 144,000 吨铜。",
  },
  {
    name: "millones left in Spanish (2026-12-21)",
    source: "una fusión valuada en torno a US$53.000 millones con Teck Resources",
    copy: "约 US$53.000 millones 的合并仍在推进",
    settled: "约 530亿美元 的合并仍在推进",
  },
  {
    name: "a decimal comma before 百万 (2026-12-04)",
    source: "autorizó hasta US$28,98 millones en asesoramiento legal",
    copy: "最高合计US$28,98百万的法律服务",
    settled: "最高合计2898万美元的法律服务",
  },
  {
    name: "a Peruvian report groups with commas (2026-12-19)",
    source: "multas de hasta US$13.8 millones; la expansión, de más de US$3,000 millones",
    copy: "最高 US$13.8 million 罚款，价值超过 US$3,000 million 的项目",
    settled: "最高 1380万美元 罚款，价值超过 30亿美元 的项目",
  },
  // The same digits mean different amounts in the two styles
  {
    name: "a decimal point in a comma text",
    source: "costará US$4.425 millones; en total 13,011,503 pesos y 90.6% listo",
    copy: "投资US$4.425 百万",
    settled: "投资442.5万美元",
  },
  {
    name: "a text that groups both ways",
    source: "costará US$4.400 millones; en total 13,011,503 pesos",
    copy: "投资US$4.400 百万",
    settled: "投资US$4.400 百万",
  },
  { name: "nothing in the text says which style", source: "una caída de £1.865 millones", copy: "缩水约 £1.865 百万", settled: "缩水约 £1.865 百万" },
  // Other languages and signs
  { name: "bilhões", source: "investimento de R$ 4,2 bilhões", language: "pt", copy: "投资R$ 4,2 bilhões", settled: "投资42亿雷亚尔" },
  { name: "mil millones", source: "invertirá 2,5 mil millones de dólares", copy: "投资2.5亿美元", settled: "投资25亿美元" },
  { name: "milliards", source: "un investissement de 3,5 milliards d'euros", language: "fr", copy: "投资3.5亿欧元", settled: "投资35亿欧元" },
  { name: "thousands grouped with spaces", source: "potenciales por USD 104 100 millones", copy: "合计 USD 104 100 millones", settled: "合计 1041亿美元" },
  { name: "billion left in English", source: "raised by A$3.6 billion", language: "en", copy: "提高A$3.6 billion", settled: "提高36亿澳元" },
  {
    name: "billion written as 亿",
    source: "Rio Tinto approves $2.5-billion expansion",
    language: "en",
    copy: "批准2.5亿美元扩建",
    settled: "批准25亿美元扩建",
  },
  {
    name: "a bare $ keeps its sign: it may be pesos",
    source: "ventas por $3.081 millones y un alza de 4,5%",
    copy: "销售额$3.081 百万",
    settled: "销售额$30.81亿",
  },
  // Left as written
  { name: "right as it is", source: "Rio Tinto approves $2.47 billion expansion", language: "en", copy: "批准约25亿美元扩建", settled: "批准约25亿美元扩建" },
  {
    name: "not in the source at any scale",
    source: "Rio Tinto approves $2.5 billion expansion",
    language: "en",
    copy: "投资37亿美元",
    settled: "投资37亿美元",
  },
  { name: "one digit may be a coincidence", source: "a $30 million loan", language: "en", copy: "总额3亿美元", settled: "总额3亿美元" },
  {
    name: "the source spells the amount out",
    source: "a two hundred and fifty million dollar plan; the project costs $2.5 billion",
    language: "en",
    copy: "投资2.5亿美元",
    settled: "投资2.5亿美元",
  },
  {
    name: "the source spells the amount out in Spanish",
    source: "un plan de doscientos cincuenta millones de dólares; el proyecto cuesta US$2.500 millones",
    copy: "投资2.5亿美元",
    settled: "投资2.5亿美元",
  },
  {
    name: "ore with the same digits is no amount (the money may come from an image)",
    source: "a reserve of 12 million tonnes",
    language: "en",
    copy: "项目投资1.2亿美元。",
    settled: "项目投资1.2亿美元。",
  },
  {
    name: "ore with the same digits beside the amount",
    source: "a reserve of 12 million tonnes and a US$1.2 billion plant",
    language: "en",
    copy: "投资1.2亿美元。",
    settled: "投资12亿美元。",
  },
  {
    name: "the currency named after the amount",
    source: "a 175 million dollar deal",
    language: "en",
    copy: "交易额17.5亿美元。",
    settled: "交易额1.75亿美元。",
  },
  {
    name: "both amounts are the source's",
    source: "revenue of $1.2 billion, up from $120 million",
    language: "en",
    copy: "收入12亿美元，高于1.2亿美元",
    settled: "收入12亿美元，高于1.2亿美元",
  },
  // Amounts the writer may have worked out: the digits match another source amount by chance (review of #723)
  {
    name: "a difference beside the amount it shares digits with",
    source: "Revenue was $3.2 billion, up from $2.88 billion a year earlier.",
    language: "en",
    copy: "营收32亿美元，同比增加3.2亿美元。",
    settled: "营收32亿美元，同比增加3.2亿美元。",
  },
  ...["同比增加3.2亿美元。", "较上年多出3.2亿美元。", "每年节省3.2亿美元。", "付款后剩余3.2亿美元。", "两笔合计3.2亿美元。", "租金3.2亿美元/年。"].map(
    (copy) => ({
      name: `worked out: ${copy}`,
      source: "Revenue was $3.2 billion, up from $2.88 billion a year earlier.",
      language: "en",
      copy,
      settled: copy,
    }),
  ),
  {
    name: "the copy already gives the source's amount, rounded",
    source: "The plant costs $3.21 billion.",
    language: "en",
    copy: "工厂造价约32亿美元。首期投入3.2亿美元。",
    settled: "工厂造价约32亿美元。首期投入3.2亿美元。",
  },
  {
    name: "a table in thousands holds the amount",
    source: "The $2.5 billion company. In US$ 000: capital expenditure 250,312.",
    language: "en",
    copy: "资本开支2.5亿美元。",
    settled: "资本开支2.5亿美元。",
  },
  {
    name: "a unit that is not read",
    source: "un proyecto de US$2.500 millones con un crédito de 250 MMUSD y 35,5% de avance",
    copy: "获得贷款2.5亿美元。",
    settled: "获得贷款2.5亿美元。",
  },
  {
    name: "a language whose scale words are not read",
    source: "proyek US$2.5 billion, pinjaman US$250 juta",
    language: "id",
    copy: "获得贷款2.5亿美元。",
    settled: "获得贷款2.5亿美元。",
  },
  {
    name: "a word about change in another clause does not matter",
    source: "Output rose. The plant costs $3.2 billion.",
    language: "en",
    copy: "产量增加，工厂造价3.2亿美元。",
    settled: "产量增加，工厂造价32亿美元。",
  },
  { name: "another currency", source: "un crédito de 2.500 millones de pesos", copy: "投资2.5亿美元", settled: "投资2.5亿美元" },
  { name: "one end of a range", source: "entre US$15 y US$20 millones", copy: "投资1500万至2000万美元", settled: "投资1500万至2000万美元" },
  {
    name: "tonnes and grades keep their units",
    source: "2.7 million tonnes at 1.15g/t for 2.01Moz",
    language: "en",
    copy: "2.7百万吨，品位1.15g/t，含金2.01Moz",
    settled: "2.7百万吨，品位1.15g/t，含金2.01Moz",
  },
  { name: "metres are not millions", source: "a $5 fee for each 300 m drilled", language: "en", copy: "每钻$300 m", settled: "每钻$300 m" },
];

for (const c of CASES)
  test(`settled: ${c.name}`, () => {
    const source = { texts: [c.source], language: c.language ?? "es" };
    const first = settleFigures({ titleZh: "", summaryZh: c.copy, reasonZh: null }, source);
    assert.equal(first.copy.summaryZh, c.settled);
    assert.equal(first.changes.length > 0, c.copy !== c.settled);
    // Settling the settled copy changes nothing more.
    assert.deepEqual(settleFigures(first.copy, source).changes, []);
  });

test("the title and reason are settled too, and every change is recorded", () => {
  const { copy, changes } = settleFigures(
    { titleZh: "扩建项目启动试运行，投资 US$4.400 百万", summaryZh: "进展顺利。", reasonZh: "进度 90,6%" },
    { texts: [CENTINELA], language: "es" },
  );
  assert.deepEqual(copy, { titleZh: "扩建项目启动试运行，投资 44亿美元", summaryZh: "进展顺利。", reasonZh: "进度 90.6%" });
  assert.deepEqual(changes, [
    { field: "title", from: "US$4.400 百万", to: "44亿美元" },
    { field: "reason", from: "90,6", to: "90.6" },
  ]);
});

test("when the source has the digits at several scales, the sentence is left out rather than guessed", () => {
  const source = { texts: ["The $2.5 billion project got a $25 million loan."], language: "en" };
  const both = settleFigures({ titleZh: "项目获得贷款，总额2.5亿美元", summaryZh: "项目获得贷款。总额2.5亿美元。将于明年投产。", reasonZh: null }, source);
  assert.deepEqual(both.copy, { titleZh: "项目获得贷款", summaryZh: "项目获得贷款。将于明年投产。", reasonZh: null });
  assert.deepEqual(
    both.changes.map((c) => c.to),
    [null, null],
  );
  // A field that is nothing else is kept: an empty summary would hide the item. The figure check still flags it.
  const only = settleFigures({ titleZh: "", summaryZh: "总额2.5亿美元。", reasonZh: null }, source);
  assert.equal(only.copy.summaryZh, "总额2.5亿美元。");
});

test("the sentence is left out also when its digits were copied in the source's style", () => {
  const source = { texts: ["Una planta de US$28,9 mil millones y un préstamo de US$28,9 millones, con un avance de 90,6%."], language: "es" };
  const { copy, changes } = settleFigures({ titleZh: "", summaryZh: "项目推进。投资28,9亿美元。进度90,6%。", reasonZh: null }, source);
  assert.equal(copy.summaryZh, "项目推进。进度90.6%。");
  assert.deepEqual(changes, [
    { field: "summary", from: "28,9亿美元", to: null },
    { field: "summary", from: "90,6", to: "90.6" },
  ]);
  // Nothing else in the field: it stays, with no trace of the mark that stood behind the figure.
  assert.equal(settleFigures({ titleZh: "", summaryZh: "投资28,9亿美元。", reasonZh: null }, source).copy.summaryZh, "投资28.9亿美元。");
});

test("an amount that may come from the image is changed only when three digits agree", () => {
  const settled = (text: string, summaryZh: string, image: boolean) =>
    settleFigures({ titleZh: "", summaryZh, reasonZh: null }, { texts: [text], language: "en", image }).copy.summaryZh;
  assert.equal(settled("The $2.5 billion plant.", "图中贷款2.5亿美元。", true), "图中贷款2.5亿美元。");
  assert.equal(settled("The $2.5 billion plant.", "工厂造价2.5亿美元。", false), "工厂造价25亿美元。");
  assert.equal(settled("The $175 million deal.", "交易额175亿美元。", true), "交易额1.75亿美元。");
});

test("an amount left at another scale than the source's is named for a person to look at", () => {
  const named = (text: string, summaryZh: string, language = "en") => misscaledAmounts({ titleZh: "", summaryZh, reasonZh: null }, { texts: [text], language });
  // Left alone by the rules above (one digit, two currencies, a language not read) and still wrong or in doubt.
  assert.deepEqual(named("a $30 million loan", "总额3亿美元"), ["3亿"]);
  assert.deepEqual(named("un crédito de 2.500 millones de pesos", "投资2.5亿美元", "es"), ["2.5亿"]);
  // Right as it is, not in the source at any scale, or no scaled figure at all.
  assert.deepEqual(named("Rio Tinto approves $2.47 billion expansion", "批准约25亿美元扩建"), []);
  assert.deepEqual(named("a $30 million loan", "总额7亿美元"), []);
  assert.deepEqual(named("a $30 million loan", "2026年获得30笔贷款"), []);
});

test("only copy a model wrote is settled", () => {
  const article = {
    id: "a",
    revision: 1,
    title: "Arizaro",
    language: "es",
    url: "https://example.com",
    author: null,
    publishedAt: null,
    bodyText: ARIZARO,
    excerpt: null,
    media: [],
    source: { name: "s", kind: "rss", tier: "T1", firstParty: false },
  };
  const writing = { model: "m", titleZh: "交易", summaryZh: "价值175亿美元。", reasonZh: null, tags: null, receiptIds: [], reused: false };
  const written = settleWritingFigures(article, { ...writing, kind: "summarize" });
  assert.equal(written.summaryZh, "价值1.75亿美元。");
  assert.deepEqual(written.figureChanges, [{ field: "summary", from: "175亿美元", to: "1.75亿美元" }]);
  assert.equal(settleWritingFigures(article, { ...writing, kind: "verbatim" }).summaryZh, "价值175亿美元。");
  // Two currencies: left as written, and named for the daily message.
  const doubt = settleWritingFigures(
    { ...article, bodyText: "un crédito de 2.500 millones de pesos" },
    { ...writing, kind: "summarize", summaryZh: "贷款2.5亿美元。" },
  );
  assert.deepEqual([doubt.summaryZh, doubt.figureChanges, doubt.figuresToCheck], ["贷款2.5亿美元。", undefined, ["2.5亿"]]);
  // Whether the writer saw the image reaches the rule for it.
  const plant = { ...article, language: "en", bodyText: "The $2.5 billion plant." };
  const loan = { ...writing, kind: "understand" as const, summaryZh: "贷款2.5亿美元。" };
  assert.equal(settleWritingFigures(plant, { ...loan, sawImage: true }).summaryZh, "贷款2.5亿美元。");
  assert.equal(settleWritingFigures(plant, loan).summaryZh, "贷款25亿美元。");
});

test("an amount in the tail of a long body counts: the writer was shown it", () => {
  const body = `A US$12 million loan. ${"The mine kept working. ".repeat(3_000)} The plant will cost US$120 million.`;
  assert.ok(body.length > 60_000);
  const article = {
    id: "a",
    revision: 1,
    title: "Plant",
    language: "en",
    url: "https://example.com",
    author: null,
    publishedAt: null,
    bodyText: body,
    excerpt: null,
    media: [],
    source: { name: "s", kind: "rss", tier: "T1", firstParty: false },
  };
  const writing = {
    kind: "summarize" as const,
    model: "m",
    titleZh: "工厂",
    summaryZh: "工厂耗资1.2亿美元。",
    reasonZh: null,
    tags: null,
    receiptIds: [],
    reused: false,
  };
  assert.equal(settleWritingFigures(article, writing), writing);
});

test("a text's own figures say how it groups thousands", () => {
  assert.equal(numberStyle(ARIZARO, "es"), "dot");
  assert.equal(numberStyle("US$ 13,011,503 y 42.1%", "es-PE"), "comma");
  assert.equal(numberStyle("una inversión de US$4.400 millones", "es"), "dot");
  assert.equal(numberStyle("una caída de £1.865 millones", "es"), null);
  assert.equal(numberStyle("90,6% de avance y 42.1% de retorno", "es"), null, "both styles: undecided");
  assert.equal(numberStyle("gold at 0.250 g/t and $3.250 per pound", "en"), "comma", "English always groups with commas");
});

test("amounts are written the way Chinese readers count", () => {
  assert.deepEqual([1.2e12, 4.4e9, 1.75e8, 1.38e7, 5000].map(chineseAmount), ["1.2万亿", "44亿", "1.75亿", "1380万", "5,000"]);
});
