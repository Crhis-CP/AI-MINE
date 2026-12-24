// One document interpreted (TASK-1064), without a database: what a reply says is held against the original statement by
// statement, a second reading judges what is left, and the headline is made of that. Every text here is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { placeAt } from "../modules/policy/backend/core/places.ts";
import { sharedNumbers } from "../modules/policy/backend/core/shared-numbers.ts";
import { checkReply } from "../modules/policy/backend/pipeline/interpretation/check.ts";
import { type DocumentInput, interpretDocument, type Question } from "../modules/policy/backend/pipeline/interpretation/interpret.ts";
import { evidenceBook, type Item } from "../modules/policy/backend/pipeline/interpretation/items.ts";
import { asOne, rowsIn } from "../modules/policy/backend/pipeline/interpretation/numbered-rows.ts";
import { itselfIn } from "../modules/policy/backend/pipeline/interpretation/own-days.ts";
import { readReply, readVerdicts, UnusableReply } from "../modules/policy/backend/pipeline/interpretation/reply.ts";
import { openSource, sentenceAround, type SourcePart } from "../modules/policy/backend/pipeline/interpretation/source.ts";
import { givenToAnother } from "../modules/policy/backend/pipeline/interpretation/whose-number.ts";

type Payload = ReturnType<typeof JSON.parse>;
const LINES = [
  "RESOLUCIÓN N° 77/2026",
  "ARTÍCULO 1°.- Apruébase el Registro de Exploradores, de inscripción obligatoria para los titulares de permisos de exploración de litio.",
  "ARTÍCULO 2°.- Los titulares deberán presentar su inscripción dentro de los TREINTA (30) días hábiles de publicada la presente, y podrán acompañar un plan de trabajo.",
  "ARTÍCULO 3°.- La falta de inscripción será sancionada con una multa de hasta PESOS DOS MILLONES ($ 2.000.000).",
  "Quedan exceptuados los proyectos con una superficie menor a DIEZ HECTÁREAS (10 ha).",
  "ARTÍCULO 4°.- Sustitúyese el artículo 9° de la Resolución N° 12/2019 por el siguiente: “ARTÍCULO 9°.- El canon anual será de $ 500 por hectárea”.",
];
/** The text as parts of one line each, p1 the first; the provisions they belong to by their number. */
function partsOf(lines: readonly string[], change: Partial<Record<number, Partial<SourcePart>>> = {}, language = "es"): SourcePart[] {
  const place = placeAt(lines.join("\n"), language);
  let from = 0,
    unit = "head";
  return lines.map((text, at) => {
    const start = from;
    from += text.length + 1;
    unit = text.match(/^(?:ART[ÍI]CULO \d+|第.+?条)/u)?.[0] ?? unit;
    return {
      ref: `p${at + 1}`,
      id: `part-${at + 1}`,
      text,
      confirmed: text,
      disputed: [],
      units: [unit],
      place: (where) => place(start + where),
      ...change[at + 1],
    };
  });
}
const PARTS = partsOf(LINES);
const quote = (part: string, words: string) => ({ part, quote: words });
type Options = {
  amends?: boolean;
  spanish?: boolean;
  title?: string;
  known?: string[];
  force?: string[];
  targets?: Parameters<typeof checkReply>[1]["targets"];
};
function check(reply: Payload, parts = PARTS, options: Options = {}) {
  const source = openSource(parts, { spanish: options.spanish ?? true });
  const book = evidenceBook();
  const checked = checkReply(readReply({ relevance: "relevant", ...reply }), {
    source,
    book,
    title: options.title ?? LINES[0]!,
    itself: itselfIn(options.known ?? [], options.title ?? LINES[0]!, options.force),
    targets: options.targets ?? [],
    shared: sharedNumbers(parts.map(({ text }) => text).join("\n"), "SECRETARÍA DE MINERÍA"),
    document: source.amounts(),
    amends: options.amends ?? false,
    prefix: "c1i",
    told: new Set(),
  });
  return { ...checked, evidence: book.evidence };
}
const duty = (value: Payload) => ({ theme: "mineral_rights", who: "锂矿勘查许可持有人", modality: "must", action: "办理登记", ...value });

test("a quote is found whatever its blanks, accents and quotation marks, and is kept in the original's own words", () => {
  const { items, evidence, dropped } = check({
    duties: [
      duty({ when: "公布后 30 个工作日内", quotes: [quote("p3", "los titulares  deberan presentar su inscripcion dentro de los TREINTA (30) dias habiles")] }),
    ],
  });
  assert.deepEqual(dropped, []);
  assert.equal(items.length, 1);
  assert.deepEqual(
    evidence.map(({ part_id, quote, place }) => [part_id, quote, place]),
    [["part-3", "Los titulares deberán presentar su inscripción dentro de los TREINTA (30) días hábiles", "第2条"]],
  );
});

test("one statement that does not hold is left out with its reason, and the others stay", () => {
  const { items, dropped } = check({
    duties: [
      duty({ quotes: [quote("p2", "inscripción obligatoria para los titulares de permisos de exploración")] }),
      duty({ action: "缴纳押金", quotes: [quote("p2", "deberán constituir una garantía suficiente")] }),
      duty({ action: "提交工作计划", when: "45 个工作日内", quotes: [quote("p3", "deberán presentar su inscripción dentro de los TREINTA")] }),
      duty({ action: "缴纳罚款", otherwise: "最高罚 200 万美元", quotes: [quote("p4", "será sancionada con una multa de hasta PESOS DOS MILLONES")] }),
      duty({ action: "", quotes: [] }),
    ],
  });
  assert.deepEqual(
    items.map(({ says }) => says),
    ["锂矿勘查许可持有人必须办理登记"],
  );
  assert.deepEqual(
    dropped.map(({ reason }) => reason),
    ["引文在原文里找不到", "“45”在所引的原文里没有", "“200 万”和原文的单位对不上", "缺少谁或做什么"],
  );
});

test("a longer quote that differs in idle words alone is taken as the original has it; any other difference may matter", () => {
  const cited = (words: string, parts = PARTS) => {
    const { evidence, dropped } = check({ duties: [duty({ quotes: [quote("p3", words)] })] }, parts);
    return evidence[0]?.quote ?? dropped[0]!.reason;
  };
  const original = "Los titulares deberán presentar su inscripción dentro de los TREINTA (30) días hábiles de publicada la presente",
    nowhere = "引文在原文里找不到";
  assert.equal(cited("Los titulares deberán presentar su inscripción dentro de los TREINTA días hábiles de publicada la presente"), original);
  assert.equal(cited("Los titulares deberán presentar la su inscripción dentro de TREINTA (30) días hábiles de publicada la presente"), original);
  // An amount that stands there in words and again in figures.
  const fee = "ARTÍCULO 3°.- Los titulares abonarán PESOS DIEZ MIL ($ 10.000) por hectárea antes del vencimiento.";
  assert.equal(
    cited("Los titulares abonarán PESOS DIEZ MIL por hectárea antes del vencimiento", partsOf([LINES[0]!, LINES[1]!, fee])),
    fee.slice(fee.indexOf("Los")),
  );
  for (const [words, why] of [
    ["Los titulares deberán remitir su inscripción dentro de los TREINTA (30) días hábiles de publicada la presente", "a word changed"],
    ["Los titulares deberán presentar su inscripción dentro de los SESENTA (60) días hábiles de publicada la presente", "a number changed"],
    ["Apruébase el Registro de Exploradores, de inscripción obligatoria con multa de hasta PESOS DOS MILLONES", "two places are no sentence"],
  ] as const)
    assert.equal(cited(words), nowhere, why);
  assert.equal(
    cited("Los titulares deberán presentar su inscripción dentro de los TREINTA días hábiles", partsOf(LINES, { 3: { disputed: [LINES[2]!] } })),
    "引的这一句，两遍识别对不上",
  );
});

test("a slip is put right only in the part the words are said to be from, and only where they stand once", () => {
  const lines = [
    "ARTÍCULO 1°.- Los titulares de permisos de exploración de primera categoría abonarán un canon anual de $ 500 por hectárea.",
    "ARTÍCULO 2°.- Los titulares de concesiones de explotación de primera categoría abonarán un canon anual de $ 900 por hectárea.",
    "ARTÍCULO 3°.- Las provincias informarán cada año los permisos otorgados. A más tardar en marzo, las provincias informarán cada año los permisos otorgados.",
  ];
  const cited = (part: string | null, words: string) => {
    const { evidence, dropped } = check({ duties: [duty({ action: "缴纳租金", quotes: [{ part, quote: words }] })] }, partsOf(lines));
    return evidence[0]?.quote ?? dropped[0]!.reason;
  };
  const slip = "Los titulares de concesiones de explotación de la primera categoría abonarán un canon anual";
  assert.equal(cited("p2", slip), "Los titulares de concesiones de explotación de primera categoría abonarán un canon anual");
  assert.equal(cited("p1", slip), "引文在原文里找不到", "the article it is said to be from speaks of others");
  assert.equal(cited(null, slip), "引文在原文里找不到");
  // The points of a figure or a company's name end no sentence.
  const point = "ARTÍCULO 1°.- MINERA EJEMPLO S.A. pagará $ 2.000.000 por año. La Secretaría de Minería lo publicará en su sitio.";
  const at = point.indexOf("por año");
  const { from, to } = sentenceAround(point, at, at + 3);
  assert.equal(point.slice(from, to), "ARTÍCULO 1°.- MINERA EJEMPLO S.A. pagará $ 2.000.000 por año.");
  assert.equal(cited("p3", "Las provincias informarán cada año permisos otorgados"), "引文在原文里找不到", "it may be either sentence");
  const rows = [
    "第二条 新建矿山自2027年3月1日起执行本办法规定的提取标准，并向县级主管部门报告。",
    "第三条 现有矿山自2028年1月1日起执行本办法规定的提取标准，并向县级主管部门报告。",
  ];
  const mixed = { item: "现有矿山何时执行新标准", change: "new", now: "2027年3月1日起", applies_to: "现有矿山" };
  const { dropped } = check(
    { rules: [{ ...mixed, quotes: [quote("p1", "现有矿山自2027年3月1日起执行本办法规定的提取标准，并向县级主管部门报告")] }] },
    partsOf(rows, {}, "zh"),
    { spanish: false },
  );
  assert.equal(dropped[0]!.reason, "引文在原文里找不到", "a row copied with the subject of its neighbour is neither of them");
});

test("a quote that leaves words out stays in one sentence, or goes on with whole items; two rows are not made into one", () => {
  const rows = [
    "第八条 出让收益按照下列标准征收：",
    "（一）锂矿，按照销售收入的百分之二计征，由县级主管部门征收；",
    "（二）铜矿，按照销售收入的百分之三计征，由县级主管部门征收。",
    "第九条 采矿权人应当按月申报，在县级主管部门的网站上填写申报表，每月十日前完成。",
  ];
  const parts = partsOf(rows, {}, "zh");
  const cited = (words: string, now: string) => {
    const { items, dropped } = check({ rules: [{ item: "出让收益", change: "new", now, quotes: [quote("p2", words)] }] }, parts, { spanish: false });
    return dropped[0]?.reason ?? items.map(({ says }) => says).join();
  };
  assert.equal(cited("（一）锂矿，按照销售收入的……百分之三计征，由县级主管部门征收", "锂矿收 3%"), "引文把两处的话接成了一句");
  assert.equal(cited("（一）锂矿，按照……百分之二计征", "锂矿收 2%"), "出让收益：锂矿收 2%");
  assert.equal(
    cited("（一）锂矿，按照销售收入的百分之二计征……（二）铜矿，按照销售收入的百分之三计征", "锂矿收 2%，铜矿收 3%"),
    "出让收益：锂矿收 2%，铜矿收 3%",
  );
  assert.equal(cited("采矿权人应当按月申报……每月十日前完成", "每月 10 日前申报"), "出让收益：每月 10 日前申报");
});

test("the document's own days and terms are told as the program has read them, and prove nothing for anybody else", () => {
  const known = ["公布日期：2026年12月20日", "开始施行：2027年1月1日", "有效期 5 年，到 2031年12月31日为止"];
  const lines = [
    "第一条 采矿权人在本办法有效期内可以申请一次分期缴纳，从施行之日起受理。",
    "第二条 采矿权人应当自本办法施行之日起6个月内完成整改。",
    "第三条 现有矿山自2027年7月1日起执行本办法规定的排放限值。",
    "第四条 采矿许可证有效期为3年。",
  ];
  const zh = partsOf(lines, {}, "zh"),
    options = { spanish: false, known, title: "关于印发《某省矿山排放办法》的通知" };
  const outcome = ({ items, dropped }: ReturnType<typeof check>) => (items.length ? "told" : (dropped[0]?.reason ?? "told already"));
  const told = (part: number, says: Payload) => outcome(check({ duties: [duty({ quotes: [quote(`p${part}`, lines[part - 1]!)], ...says })] }, zh, options)),
    point = (part: number, text: string) => outcome(check({ points: [{ text, quotes: [quote(`p${part}`, lines[part - 1]!)] }] }, zh, options));
  const missing = "“2027年1月1日”在所引的原文里没有",
    against = (words: string) => `“${words}”：和程序从原文读出的施行日、有效期对不上`;
  assert.equal(told(2, { action: "完成整改", when: "办法施行后 6 个月内" }), "told");
  assert.equal(told(2, { action: "完成整改", when: "2027年1月1日起 6 个月内" }), missing, "a day that the clause does not have");
  assert.equal(told(1, { modality: "may", action: "申请分期缴纳", when: "2027年1月1日起" }), missing);
  assert.equal(told(1, { modality: "may", action: "申请一次", condition: "办法有效期 5 年" }), "told");
  assert.equal(told(1, { modality: "may", action: "申请一次", condition: "办法有效期 3 年" }), against("办法有效期3年"));
  assert.equal(point(3, "现有矿山从2027年7月1日起执行新的排放限值"), "told");
  assert.equal(point(3, "现有矿山从2027年1月1日起执行新的排放限值"), missing, "the day of the new ones");
  assert.equal(point(3, "办法从2027年7月1日起施行"), against("办法从2027年7月1日起施行"));
  assert.equal(point(3, "办法从2027年1月1日起施行"), "told already", "the page has that day in its own place");
  assert.equal(point(4, "采矿许可证有效期 3 年"), "told");
  assert.equal(point(4, "采矿许可证有效期 5 年"), "“5”在所引的原文里没有");
});

test("a period is told from the day from which the original counts it, and the document's own term of nothing else", () => {
  const zh = [
    "第一条 采矿权人应当自签订出让合同之日起30日内缴纳首期款。",
    "第二条 采矿权人应当自本办法施行之日起60日内完成登记。",
    "第三条 本办法自2027年1月1日起施行，有效期5年。监测记录应当长期保存。",
    "第四条 监测记录的保存期限为5年。",
  ];
  const known = ["公布日期：2026年12月20日", "开始施行：2027年1月1日", "有效期 5 年，到 2031年12月31日为止"];
  const told = (part: number, says: Payload) => {
    const { items, dropped } = check({ duties: [duty({ who: "采矿权人", quotes: [quote(`p${part}`, zh[part - 1]!)], ...says })] }, partsOf(zh, {}, "zh"), {
      spanish: false,
      known,
      title: "关于印发《某省出让办法》的通知",
    });
    return items.length ? "told" : dropped[0]!.reason;
  };
  const otherwise = /原文不是从那天算起的/u,
    lent = /说的是这份文件自己施行多久、从哪天起，原文没有拿它说别的/u;
  assert.equal(told(1, { action: "缴纳首期款", when: "签订出让合同后 30 日内" }), "told");
  assert.match(told(1, { action: "缴纳首期款", when: "本办法施行后 30 日内" }), otherwise);
  assert.match(told(1, { action: "缴纳首期款", when: "公布后 30 天内" }), otherwise);
  assert.equal(told(2, { action: "完成登记", when: "办法施行后 60 日内" }), "told");
  assert.match(told(2, { action: "完成登记", when: "公布后 60 日内" }), otherwise, "issued is not begun");
  assert.match(told(3, { action: "保存监测记录 5 年" }), lent);
  assert.equal(told(4, { action: "保存监测记录 5 年" }), "told");
  const es = partsOf([
    "ARTÍCULO 1°.- El titular deberá presentar el plan dentro de los TREINTA (30) días de notificado el otorgamiento del permiso.",
    "ARTÍCULO 2°.- El titular deberá inscribirse dentro de los SESENTA (60) días de la entrada en vigencia de la presente.",
  ]);
  const said = (part: number, action: string, when: string) => {
    const { items, dropped } = check({ duties: [duty({ action, when, quotes: [quote(`p${part}`, es[part - 1]!.text)] })] }, es);
    return items.length ? "told" : dropped[0]!.reason;
  };
  assert.equal(said(1, "提交计划", "收到批准许可的通知后 30 天内"), "told");
  assert.match(said(1, "提交计划", "决议公布后 30 天内"), otherwise);
  assert.equal(said(2, "登记", "决议生效后 60 天内"), "told");
});

test("a number is told of what the original says it of, where that can be told from the words beside it", () => {
  const zh = [
    "第一条 采矿权人按照下列标准计提修复基金：",
    "（一）大型矿山，每年按照销售收入的百分之一点五计提；",
    "（二）小型矿山，每年按照销售收入的百分之零点五计提。",
    "第二条 新设矿山应当在取得采矿许可证后30日内开立专用账户。",
    "第三条 已设矿山应当在本办法施行后90日内开立专用账户。",
  ];
  const told = (says: Payload, ...at: number[]) => {
    const quotes = at.map((part) => quote(`p${part}`, zh[part - 1]!));
    const { items, dropped } = check(
      "item" in says ? { rules: [{ change: "new", quotes, ...says }] } : { duties: [duty({ quotes, ...says })] },
      partsOf(zh, {}, "zh"),
      {
        spanish: false,
        known: ["开始施行：2027年1月1日"],
      },
    );
    return items.length ? "told" : dropped[0]!.reason;
  };
  const another = /原文里，这个数说的是另一件事/u;
  assert.equal(told({ item: "大型矿山计提比例", now: "销售收入的 1.5%" }, 2, 3), "told");
  assert.match(told({ item: "大型矿山计提比例", now: "销售收入的 0.5%" }, 2, 3), another);
  assert.equal(told({ who: "已设矿山", action: "开立专用账户", when: "本办法施行后 90 日内" }, 4, 5), "told");
  assert.match(told({ who: "新设矿山", action: "开立专用账户", when: "取得采矿许可证后 90 日内" }, 4, 5), another);
});

test("what is done to another document is told as the program has read it", () => {
  const lines = [
    "ARTÍCULO 1°.- Sustitúyese el artículo 5° de la Ley N° 24.196, conforme lo previsto en la Ley N° 27.742.",
    "ARTÍCULO 2°.- Las obligaciones de la Resolución N° 12/2019 quedarán derogadas para quienes se inscriban.",
    "ARTÍCULO 3°.- Rectifícase el Anexo II de la Resolución N° 5/2020.",
    "ARTÍCULO 4°.- La Resolución N° 5/2020 y la Resolución N° 8/2021 se modifican en lo pertinente.",
  ];
  const targets = [
    { relation: "updates" as const, citation: "Ley N° 24.196", clauses: ["第5条"] },
    { relation: "updates" as const, citation: "Resolución N° 5/2020", clauses: ["附件二"] },
  ];
  const told = (part: number, relation: string, citation: string, clause: string | null = null) => {
    const { items, dropped } = check(
      { relations: [{ relation, citation, title_zh: "某文件", clause, quotes: [quote(`p${part}`, lines[part - 1]!)] }] },
      partsOf(lines),
      { targets },
    );
    const [item] = items as Extract<Item, { kind: "relation" }>[];
    return item ? [item.relation, item.clause] : dropped[0]!.reason;
  };
  assert.deepEqual(told(1, "updates", "Ley N° 24.196", "第5条"), ["updates", "第5条"]);
  assert.deepEqual(told(1, "repeals", "Ley N° 24.196"), ["related", null], "it is changed, not repealed");
  assert.deepEqual(told(1, "updates", "Ley N° 27.742", "第5条"), ["related", null], "the clause is the other law's");
  assert.deepEqual(told(1, "implements", "Ley N° 27.742"), ["implements", null]);
  assert.deepEqual(told(2, "repeals", "Resolución N° 12/2019"), ["related", null], "that one is repealed only the program tells");
  assert.deepEqual(told(3, "corrects", "Resolución N° 5/2020", "附件二"), ["updates", "附件二"]);
  assert.deepEqual(told(3, "corrects", "Resolución N° 5/2020", "附件三"), ["updates", null]);
  assert.deepEqual(told(4, "updates", "Resolución N° 8/2021"), ["related", null], "the program has not read that it changes this one");
  assert.equal(told(4, "updates", "Disposición N° 5/2020"), "所引的原文里没有这份文件的文号或名称", "the number is a resolution's");
  // In a sentence too: only what stands in the provision that it quotes.
  const point = (part: number, text: string) => {
    const { items, dropped } = check({ points: [{ text, quotes: [quote(`p${part}`, lines[part - 1]!)] }] }, partsOf(lines), { targets });
    return items.length ? "told" : dropped[0]!.reason;
  };
  const unread = /程序没有从所引的条文里读出这样的废止或修改/u;
  assert.equal(point(1, "修改第24.196号法律第5条"), "told");
  assert.match(point(1, "第24.196号法律不再适用"), unread);
  assert.match(point(1, "修改第24.196号法律第5条，废止第27.742号法律"), unread);
  assert.match(point(1, "修改第5/2020号决议的附件二"), unread, "another article does");
});

test("a document is called by a name only where one document alone can be meant, and a Chinese one as the original does", () => {
  const named = (citation: string, line: string, title_zh: string, language = "es") => {
    const { items } = check({ relations: [{ relation: "related", citation, title_zh, quotes: [quote("p1", line)] }] }, partsOf([line], {}, language), {
      spanish: language === "es",
    });
    const [item] = items as Extract<Item, { kind: "relation" }>[];
    return item!.title_zh;
  };
  const one = "ARTÍCULO 1°.- Será de aplicación la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA.",
    two = "ARTÍCULO 1°.- Serán de aplicación la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA y la Resolución N° 5/2020 del MINISTERIO DE ECONOMÍA.";
  assert.equal(named("Resolución N° 5/2020", one, "矿山登记决议"), "矿山登记决议");
  assert.equal(named("Resolución N° 5/2020", two, "矿山登记决议"), null, "nobody can tell which of the two is meant");
  const zh = "第一条 依照《某省矿产资源开采登记管理办法》（某自然资规〔2020〕5号）办理。";
  assert.equal(named("某自然资规〔2020〕5号", zh, "《某省矿产资源开采登记管理办法》", "zh"), "《某省矿产资源开采登记管理办法》");
  assert.equal(named("某自然资规〔2020〕5号", zh, "《某省探矿管理办法》", "zh"), null);
});

test("a rule names the document it changes only where its own provision or the title does", () => {
  const lines = [
    "ARTÍCULO 1°.- Fíjase el canon anual en $ 500 por hectárea.",
    "ARTÍCULO 2°.- Sustitúyese el artículo 9° de la Resolución N° 12/2019 por el siguiente: “ARTÍCULO 9°.- El canon anual será de $ 700 por hectárea”.",
  ];
  const target = (part: string, words: string, citation: string, clause: string | null, title?: string) => {
    const rules = [{ item: "年租金", change: "changed", now: "按公顷收", target: { citation, clause }, quotes: [quote(part, words)] }];
    const targets = [title ?? "Resolución N° 12/2019"].map((one) => ({ relation: "updates" as const, citation: one.replace(/^.* del /u, ""), clauses: null }));
    const [rule] = check({ rules }, partsOf(lines), { targets, ...(title ? { title } : {}) }).items as Extract<Item, { kind: "rule" }>[];
    return rule!.target && [rule!.target.citation, rule!.target.clause];
  };
  const [first, second] = ["Fíjase el canon anual en $ 500 por hectárea", "El canon anual será de $ 700 por hectárea"];
  assert.deepEqual(target("p2", second, "Resolución N° 12/2019", "第9条"), ["Resolución N° 12/2019", "第9条"]);
  assert.deepEqual(target("p2", second, "Resolución N° 12/2019", "第8条"), ["Resolución N° 12/2019", null], "a clause it does not speak of");
  assert.equal(target("p1", first, "Resolución N° 12/2019", "第9条"), null, "another article does");
  assert.equal(target("p1", first, "Código de Minería", null), null);
  assert.deepEqual(target("p1", first, "Código de Minería", null, "Modificación del Código de Minería"), ["Código de Minería", null]);
});

test("what must, may or must not be done is said once, and never turned round", () => {
  // Allowed, demanded and forbidden in one sentence, so that none of them is turned round.
  const line = "ARTÍCULO 1°.- Los titulares deberán inscribirse, podrán solicitar prórrogas y no podrán transferir el permiso, salvo autorización.";
  const says = (modality: string | null, action: string) => {
    const { items } = check({ duties: [duty({ who: "企业", modality, action, quotes: [quote("p1", line)] })] }, partsOf([line]));
    return items[0]!.says;
  };
  for (const [modality, action, told] of [
    ["must", "应当办理登记", "企业必须办理登记"],
    ["must", "应急预案报主管机关备案", "企业必须应急预案报主管机关备案"],
    ["must", "不可抗力发生后通知主管机关", "企业必须不可抗力发生后通知主管机关"],
    ["must", "收到通知后，应当报告", "企业：收到通知后，应当报告"],
    ["must", "不得转让许可证", "企业不得转让许可证"],
    ["must", "无需交纸质件", "企业不用交纸质件"],
    ["may", "经批准后转让许可证", "企业可以经批准后转让许可证"],
    ["may", "可行性研究报告分阶段提交", "企业可以可行性研究报告分阶段提交"],
    ["must_not", "不得转让许可证，也不得出租", "企业不得转让许可证，也不得出租"],
    ["must_not", "转让许可证，不得出租", "企业不得转让许可证，不得出租"],
    ["must_not", "在井下不得使用劳务派遣工", "企业：在井下不得使用劳务派遣工"],
    ["must_not", "未经批准不得转让", "企业：未经批准不得转让"],
    ["must_not", "使用不能追溯来源的矿石", "企业不得使用不能追溯来源的矿石"],
    ["must_not", "在保护区内开采不能复垦的矿", "企业不得在保护区内开采不能复垦的矿"],
    ["exempt", "没有做勘查的，原则上不用汇交资料", "企业：没有做勘查的，原则上不用汇交资料"],
    ["exempt", "免交保证金", "企业：免交保证金"],
    [null, "禁止夜间爆破", "企业不得夜间爆破"],
  ] as const)
    assert.equal(says(modality, action), told);
});

test("a number that the quote leaves out is taken from its own sentence, where it can be meant of nothing else", () => {
  const fined = (says: Payload, words = "La falta de inscripción será sancionada con una multa", parts = PARTS) =>
    check({ duties: [duty({ quotes: [quote("p4", words)], ...says })] }, parts);
  const { items, evidence } = fined({ otherwise: "罚款，最高 200 万比索" });
  assert.deepEqual([items.length, items[0]!.evidence_ids.length], [1, 2]);
  assert.equal(evidence.at(-1)!.quote, LINES[3], "and that sentence becomes evidence too");
  const reason = (...of: Parameters<typeof fined>) => fined(...of).dropped[0]!.reason;
  assert.equal(reason({ exceptions: "面积不到 10 公顷的项目" }), "“10”在所引的原文里没有", "the next sentence is not what it quotes");
  const two =
    "La falta de inscripción será sancionada con una multa de PESOS UN MILLÓN ($ 1.000.000) o de PESOS DOS MILLONES ($ 2.000.000) en caso de reincidencia.";
  assert.equal(
    reason({ otherwise: "罚款，最高 200 万比索" }, undefined, partsOf([...LINES.slice(0, 3), two])),
    "“200 万”在所引的原文里没有",
    "one of two: nobody can tell which the statement means",
  );
  const both = "罚款，100 万比索，再犯的 200 万比索";
  assert.equal(fined({ otherwise: both }, undefined, partsOf([...LINES.slice(0, 3), two])).items.length, 1, "it names both of them");
});

test("words or numbers that the two readings of a scan have in different ways carry nothing", () => {
  const scanned = partsOf(LINES, { 3: { disputed: [LINES[2]!] }, 4: { confirmed: LINES[3]!.replace("DOS MILLONES", "▯ MILLONES").replace("2.000.000", "▯") } });
  const { items, dropped } = check(
    {
      duties: [
        duty({ quotes: [quote("p3", "deberán presentar su inscripción")] }),
        duty({ action: "缴纳罚款", otherwise: "最高 200 万比索", quotes: [quote("p4", "La falta de inscripción será sancionada con una multa")] }),
      ],
    },
    scanned,
  );
  assert.deepEqual(items, []);
  assert.deepEqual(
    dropped.map(({ reason }) => reason),
    ["引的这一句，两遍识别对不上", "“200 万”在两遍识别里对不上"],
  );
});

test("a rule keeps its earlier wording only when the document itself has it, and is new only where something is added", () => {
  const rule = (value: Payload) => ({
    item: "年租金",
    change: "changed",
    now: "每公顷 500 比索",
    quotes: [quote("p6", "El canon anual será de $ 500 por hectárea")],
    ...value,
  });
  const kept = check({ rules: [rule({ before: "每公顷 300 比索", before_quotes: [quote("p6", "El canon anual será de")] })] }, PARTS, { amends: true });
  const [told] = kept.items as Extract<Item, { kind: "rule" }>[];
  assert.deepEqual([told!.before, told!.before_evidence_ids, told!.change], [null, [], "changed"]);
  assert.equal(check({ rules: [rule({ change: "new" })] }, PARTS, { amends: true }).items.map((item) => item.kind === "rule" && item.change)[0], "changed");
  const removed = check({ rules: [rule({ change: "removed", now: null })] }, PARTS, { amends: true });
  assert.deepEqual(removed.items, []);
  assert.match(removed.dropped[0]!.reason, /没有取消或废止的字样/);

  const zh = partsOf(["第一条 将第五条中的“三年”修改为“五年”。"], {}, "zh");
  const compared = check(
    {
      rules: [
        {
          item: "探矿权首次登记年限",
          change: "changed",
          now: "5 年",
          before: "3 年",
          quotes: [quote("p1", "修改为“五年”")],
          before_quotes: [quote("p1", "将第五条中的“三年”")],
        },
      ],
    },
    zh,
    { amends: true, spanish: false },
  );
  const [row] = compared.items as Extract<Item, { kind: "rule" }>[];
  assert.equal(row!.before, "3 年");
  assert.ok(row!.before_evidence_ids.length);
});

test("a document is named only by a number or a name in the very words quoted, and as changed only as the program has read", () => {
  const relation = (value: Payload) => ({
    relation: "updates",
    title_zh: "登记办法",
    clause: "第9条",
    quotes: [quote("p6", "Sustitúyese el artículo 9° de la Resolución N° 12/2019")],
    ...value,
  });
  const { items, dropped } = check(
    {
      relations: [
        relation({ citation: "Resolución N° 12/2019" }),
        relation({ citation: "Resolución N° 13/2019" }),
        relation({ citation: "Resolución N° 77/2026", quotes: [quote("p1", "RESOLUCIÓN N° 77/2026")] }),
      ],
    },
    PARTS,
    { targets: INPUT.targets },
  );
  assert.deepEqual(
    items.map((item) => item.kind === "relation" && [item.relation, item.citation]),
    [
      ["updates", "Resolución N° 12/2019"],
      ["related", "Resolución N° 77/2026"],
    ],
  );
  assert.match(dropped[0]!.reason, /没有这份文件的文号/);
});

test("a document without a number is known by its name, and a project by the names and amounts its article gives", () => {
  const lines = [
    "ARTÍCULO 1°.- Apruébase la adhesión del proyecto “EJEMPLO NORTE”, de MINERA EJEMPLO S.A., para producir carbonato de litio, conforme al Código de Minería.",
    "ARTÍCULO 2°.- La inversión comprometida asciende a DÓLARES ESTADOUNIDENSES TRESCIENTOS MILLONES (USD 300.000.000), a completarse antes del 31 de diciembre de 2029.",
  ];
  const named = (citation: string) => ({ relation: "implements", citation, title_zh: "矿业法典", quotes: [quote("p1", "conforme al Código de Minería")] });
  const law = check({ relations: [named("Código de Minería"), named("Código Aduanero")] }, partsOf(lines));
  assert.deepEqual([law.items.map(({ says }) => says).length, law.dropped.map(({ item }) => item)], [1, ["Código Aduanero"]]);
  const project = (value: Payload = {}) => ({
    name: "EJEMPLO NORTE",
    company: "Minera Ejemplo S.A.",
    minerals: ["锂"],
    investment: "3 亿美元",
    invest_by: "2029 年 12 月 31 日前",
    quotes: [quote("p1", "Apruébase la adhesión del proyecto “EJEMPLO NORTE”"), quote("p2", "La inversión comprometida asciende a DÓLARES ESTADOUNIDENSES")],
    ...value,
  });
  const told = (value: Payload = {}) => check({ project: project(value) }, partsOf(lines));
  const { items, dropped } = told();
  assert.deepEqual(dropped, []);
  assert.deepEqual(
    items.map((item) => item.kind === "project" && [item.name, item.company, item.investment, item.invest_by]),
    [["EJEMPLO NORTE", "Minera Ejemplo S.A.", "3 亿美元", "2029-12-31"]],
  );
  assert.deepEqual(
    told({ company: "Otra Empresa S.A." }).items.map((item) => item.kind === "project" && item.company),
    [null],
    "a company the article does not name",
  );
  assert.match(told({ name: "EJEMPLO SUR" }).dropped[0]!.reason, /项目名称不在所引的条文里/);
  assert.match(told({ investment: "4 亿美元" }).dropped[0]!.reason, /4 亿/);
  assert.match(told({ invest_by: "2028 年 12 月 31 日前" }).dropped[0]!.reason, /2028-12-31/);
});

test("the same thing is told once, and a day the program has read itself is not told again", () => {
  const point = { text: "勘查许可持有人都要登记", quotes: [quote("p2", "de inscripción obligatoria para los titulares")] };
  assert.equal(check({ points: [point, { ...point, text: "勘查许可持有人都要登记。" }] }).items.length, 1);
  const lines = ["第一条 企业应当在2027年6月30日前完成整改。"];
  const date = { kind: "comply_until", date: "2027-06-30", what: "完成整改", who: "企业", quotes: [quote("p1", lines[0]!)] };
  const zh = partsOf(lines, {}, "zh");
  const told = (fact: string, what: string, who: string | null = null) => {
    const { items, dropped } = check({ dates: [{ ...date, what, who }] }, zh, { spanish: false, known: [`${fact}2027年6月30日`] });
    assert.deepEqual(dropped, []);
    return items.length;
  };
  const begins = "开始施行：";
  assert.deepEqual(
    ["本办法施行", "开始实施", "决议生效"].map((what) => told(begins, what)),
    [0, 0, 0],
  );
  assert.deepEqual([told("征求意见截止：", "公开征求意见截止"), told("有效期 2 年，到 ", "有效期届满"), told(begins, "施行", "本办法")], [0, 0, 0]);
  assert.deepEqual(
    ["完成整改", "旧许可证失效", "实施监测计划", "向主管机关提交整改报告"].map((what) => told(begins, what)),
    [1, 1, 1, 1],
    "what falls due on that day is another thing",
  );
  assert.equal(told(begins, "施行", "分期验收制度"), 1);
  const { items, dropped } = check({ dates: [{ ...date, what: "本办法施行" }] }, zh, { spanish: false, known: ["开始施行：2027年1月1日"] });
  assert.deepEqual([items, dropped.map(({ reason }) => reason)], [[], ["和程序从原文读出的施行日、有效期对不上"]], "another day for its own beginning");
});

test("a reply is only refused as a whole when nothing can be read from it", () => {
  assert.throws(() => readReply({ answer: "…" }), UnusableReply);
  assert.throws(() => readReply(null), UnusableReply);
  const reply = readReply({ relevance: "relevant", rules: [{ item: "名目", change: "somehow", now: 3 }, "not a rule"], duties: "none", points: null });
  assert.deepEqual([reply.rules.length, reply.rules[0]!.now, reply.rules[0]!.change, reply.points, reply.open], [2, "3", "new", [], []]);
  assert.deepEqual(
    readVerdicts(
      {
        checks: [
          { id: "a", verdict: "supports" },
          { id: "x", verdict: "supports" },
        ],
      },
      ["a", "b"],
    ),
    [{ id: "a", verdict: "supports", text_says: null }],
  );
  assert.throws(() => readVerdicts({ checks: [{ id: "x", verdict: "supports" }] }, ["a"]), UnusableReply);
});

const INPUT: DocumentInput = {
  document: {
    title: "RESOLUCIÓN N° 77/2026",
    number: "77/2026",
    jurisdiction: "AR",
    authority: "SECRETARÍA DE MINERÍA",
    document_type: "Resolución",
    language: "es",
  },
  known: ["成文日期：2026年7月3日"],
  force: [],
  targets: [{ relation: "updates", citation: "Resolución N° 12/2019", clauses: ["第9条"] }],
  amends: true,
  parts: PARTS,
  chunks: [
    [
      { label: "第1条", parts: PARTS.slice(1, 2) },
      { label: "第2条", parts: PARTS.slice(2, 3) },
    ],
    [{ label: "第3条", parts: PARTS.slice(3, 5) }],
  ],
};
const first = { relevance: "relevant", title_zh: "第77/2026号决议", duties: [duty({ quotes: [quote("p2", "inscripción obligatoria para los titulares")] })] };
const second = {
  relevance: "relevant",
  points: [
    { text: "不登记的，最高罚 200 万比索", quotes: [quote("p4", "será sancionada con una multa")] },
    { text: "面积不到 10 公顷的项目不用登记", quotes: [quote("p5", "Quedan exceptuados los proyectos")] },
  ],
};
/** Asks a scripted reader: its answer to each phase in turn, and what it was asked. */
function reader(answers: (question: Payload, nth: number) => unknown) {
  const asked: Payload[] = [];
  const ask = async <T>({ purpose, body, read }: Question<T>): Promise<T> => {
    asked.push({ purpose, ...structuredClone(body) });
    return read(answers(asked.at(-1), asked.filter((one) => one.phase === body.phase).length));
  };
  return { asked, ask, phases: () => asked.map((one) => one.phase) };
}
const supports = (question: Payload, but: Record<string, string> = {}) => ({
  checks: question.claims.map(({ id, says }: Payload) => {
    const [, verdict] = Object.entries(but).find(([words]) => says.includes(words)) ?? [];
    return { id, verdict: verdict ?? "supports", text_says: verdict ? "原文只说最高" : null };
  }),
});
const usual = (question: Payload, nth: number) =>
  question.phase === "interpret"
    ? [first, second][question.chunk.index - 1]
    : question.phase === "headline"
      ? { headline_zh: "锂矿勘查许可持有人都要登记", summary_zh: "不登记的，最高罚 200 万比索。", first: ["c2i1", "c1i1"] }
      : supports(question, nth > 99 ? { x: "limits" } : {});

test("every part is asked about once, each statement is judged against it, and the headline is made of what stood up", async () => {
  const { ask, asked, phases } = reader(usual);
  const { status, interpretation, dropped } = await interpretDocument(INPUT, ask);
  assert.equal(status, "verified");
  assert.deepEqual(dropped, []);
  assert.deepEqual(phases(), ["interpret", "verify", "interpret", "verify", "headline", "verify_headline"]);
  assert.deepEqual([asked[0].title_wanted, asked[2].title_wanted], [true, false]);
  assert.deepEqual(asked[2].already_told, ["中文标题：第77/2026号决议", "锂矿勘查许可持有人必须办理登记"]);
  assert.deepEqual(
    interpretation.items.map(({ kind, says }) => [kind, says]),
    [
      ["point", "不登记的，最高罚 200 万比索"],
      ["duty", "锂矿勘查许可持有人必须办理登记"],
      ["title", "中文标题：第77/2026号决议"],
      ["point", "面积不到 10 公顷的项目不用登记"],
    ],
    "the weightiest first",
  );
  assert.deepEqual([interpretation.headline_zh, interpretation.summary_zh], ["锂矿勘查许可持有人都要登记", "不登记的，最高罚 200 万比索。"]);
  assert.deepEqual([interpretation.unread, interpretation.refused], [[], 0]);
});

test("a line made of the facts gives each number to what they say it of", () => {
  const facts = [
    "现有矿山必须执行新的排放限值；期限：2027年7月1日起",
    "新建矿山必须执行新的排放限值；期限：2027年1月1日起",
    "锂矿出让收益率：销售收入的 2%",
    "铜矿出让收益率：销售收入的 3%",
    "采矿权人每年 3 月 31 日前报送年度报告",
  ].flatMap((says) => rowsIn(asOne(says, true)));
  for (const [line, clause] of [
    ["现有矿山从2027年1月1日起执行新的排放限值，新建矿山同时执行。", "现有矿山从2027年1月1日起执行新的排放限值"],
    ["锂矿出让收益率 3%", "锂矿出让收益率 3%"],
    ["采矿权人每年 3 月 31 日前报告；新建矿山2027年7月1日起执行排放限值。", "新建矿山2027年7月1日起执行排放限值"],
  ] as const)
    assert.equal(givenToAnother(line, facts), clause, line);
  for (const line of [
    "现有矿山2027年7月1日起、新建矿山2027年1月1日起执行新的排放限值。",
    "新的排放限值从2027年1月1日起分两批执行。",
    "锂矿按销售收入的 2% 收，铜矿按 3% 收。",
    "出让收益按销售收入收 2% 到 3%，每年 3 月 31 日前报告。",
    "矿山排放和出让收益都有新规定。",
  ])
    assert.equal(givenToAnother(line, facts), null, line);
});

test("a title or a headline that says more of other documents, or gives a number to another thing, is left out", async () => {
  const titled = async (original: string, title_zh: string, targets: DocumentInput["targets"] = []) => {
    const { ask } = reader((question, nth) => (question.phase === "interpret" && question.chunk.index === 1 ? { ...first, title_zh } : usual(question, nth)));
    const { interpretation, dropped } = await interpretDocument({ ...INPUT, targets, document: { ...INPUT.document, title: original } }, ask);
    return interpretation.items.some(({ kind }) => kind === "title") ? "told" : dropped.map(({ reason }) => reason).join();
  };
  const unread = /程序没有从原文读出这样的废止或修改/u;
  assert.equal(await titled("Resolución N° 77/2026", "第77/2026号决议：设立勘查登记册"), "told");
  assert.match(await titled("Resolución N° 77/2026", "第77/2026号决议：废止第12/2019号决议"), unread);
  assert.match(await titled("Resolución N° 77/2026", "第77/2026号决议：废止第12/2019号决议", INPUT.targets), unread, "it only changes that one");
  assert.equal(await titled("Resolución N° 77/2026", "第77/2026号决议：修改第12/2019号决议", INPUT.targets), "told");
  assert.equal(
    await titled("Resolución N° 77/2026. Deróganse la Resolución N° 12/2019", "第77/2026号决议：废止第12/2019号决议"),
    "told",
    "its own title says so",
  );
  assert.match(await titled("Resolución N° 77/2026", "第78/2026号决议"), /“78”在原文里没有/u);

  const points = [
    { text: "不登记的，最高罚 200 万比索", quotes: [quote("p4", "será sancionada con una multa")] },
    { text: "面积不到 10 公顷的项目不用登记", quotes: [quote("p5", "Quedan exceptuados los proyectos")] },
  ];
  const headed = async (headline_zh: string) => {
    const { ask } = reader((question, nth) =>
      question.phase === "headline"
        ? { headline_zh, summary_zh: null, first: [] }
        : question.phase === "interpret" && nth === 2
          ? { ...second, points }
          : usual(question, nth),
    );
    const { interpretation, dropped } = await interpretDocument(INPUT, ask);
    return interpretation.headline_zh ? "told" : dropped.map(({ reason }) => reason).join();
  };
  assert.equal(await headed("不登记的最高罚 200 万比索，小项目不用登记"), "told");
  assert.match(await headed("新决议废止了第12/2019号决议"), unread);
  assert.match(await headed("决议2026年8月1日起生效，勘查人要登记"), /对不上/u);
  assert.match(await headed("公布后 10 天内要登记"), /不在已核对的内容里/u);
});

test("what the second reading does not support is left out, and a judgment that is missing is asked for once more", async () => {
  const { ask, asked, phases } = reader((question, nth) => {
    if (question.phase !== "verify") return usual(question, nth);
    const all = supports(question, { "200 万": "limits" });
    return nth === 1 ? { checks: all.checks.slice(0, 1) } : all;
  });
  const { interpretation, dropped } = await interpretDocument(INPUT, ask);
  assert.deepEqual(phases().slice(0, 5), ["interpret", "verify", "verify", "interpret", "verify"]);
  assert.equal(asked[2].claims.length, 1);
  assert.ok(!interpretation.items.some(({ says }) => says.includes("200 万")));
  assert.deepEqual(
    dropped.map(({ reason }) => reason),
    ["核对没有通过（原文另有条件或范围）：原文只说最高", "“200 万”不在已核对的内容里"],
    "and the summary may not say it either",
  );
  assert.deepEqual([interpretation.summary_zh, interpretation.refused], [null, 1]);
});

test("what is refused in one part of a document may stand in the next; what stands is neither told nor asked about twice", async () => {
  const [plan, records] = ["勘查人必须提交工作计划", "勘查人必须保存记录"];
  const { ask, asked } = reader((question) => {
    if (question.phase === "verify") return supports(question, question.claims[0].id.startsWith("c1") ? { 工作计划: "not_found" } : {});
    if (question.phase !== "interpret") return { headline_zh: null, summary_zh: null, first: [] };
    const quotes = [question.chunk.index === 1 ? quote("p2", "inscripción obligatoria para los titulares") : quote("p4", "La falta de inscripción")];
    return { relevance: "relevant", points: [plan, records].map((text) => ({ text, quotes })) };
  });
  const { interpretation, dropped } = await interpretDocument(INPUT, ask);
  assert.deepEqual(interpretation.items.map(({ says }) => says).sort(), [plan, records].sort());
  const claims = asked.flatMap(({ phase, claims }) => (phase === "verify" ? claims.map(({ says }: Payload) => says) : []));
  assert.deepEqual(claims, [plan, records, plan]);
  assert.deepEqual(
    dropped.map(({ item, reason }) => [item, reason]),
    [[plan, "核对没有通过（原文没有这样说）：原文只说最高"]],
  );
});

test("a reply nobody can use is asked for once more with the reason; then its part is named as not read", async () => {
  const once = reader((question, nth) => (question.phase === "interpret" && nth === 1 ? "cut off" : usual(question, nth)));
  const good = await interpretDocument(INPUT, once.ask);
  assert.deepEqual(good.interpretation.unread, []);
  assert.match(once.asked[1].again, /上次的回复不能用/);
  const twice = reader((question, nth) => (question.phase === "interpret" && question.chunk.index === 2 ? "cut off" : usual(question, nth)));
  const { status, interpretation } = await interpretDocument(INPUT, twice.ask);
  assert.equal(status, "verified");
  assert.deepEqual(interpretation.unread, ["第3条"]);
});

test("a document is left out as none of ours only when every part says so and the second reading agrees", async () => {
  const none = { relevance: "excluded" };
  const agreed = reader((question) => (question.phase === "interpret" ? none : supports(question)));
  assert.equal((await interpretDocument(INPUT, agreed.ask)).status, "excluded");
  const denied = reader((question) => (question.phase === "interpret" ? none : supports(question, { 没有直接关系: "contradicts" })));
  assert.equal((await interpretDocument(INPUT, denied.ask)).status, "uncertain");
  const partly = reader((question, nth) => (question.phase === "interpret" && question.chunk.index === 1 ? none : usual(question, nth)));
  assert.equal((await interpretDocument(INPUT, partly.ask)).status, "verified");
  const nothing = reader((question) => (question.phase === "interpret" ? { relevance: "relevant" } : supports(question)));
  assert.equal((await interpretDocument(INPUT, nothing.ask)).status, "failed");
});
