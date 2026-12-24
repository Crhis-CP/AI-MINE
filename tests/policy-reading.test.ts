// How official files become paragraphs and tables (TASK-1062): the text layer of a PDF, a web page, what a document
// recognition says, two readings of it held against each other, and a whole document with its attachments. Pure, on
// made-up text and the synthetic files of tests/fixtures/policy; no network, no model.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sha256 } from "@amp/backend/lib/ids";
import * as cheerio from "cheerio";
import { type ExtractionProfile, readingNotices } from "../modules/policy/backend/core/extraction-parse.ts";
import { withoutUnconfirmed } from "../modules/policy/backend/core/numbers.ts";
import { splitProvisions } from "../modules/policy/backend/core/provisions.ts";
import { proseFragments } from "../modules/policy/backend/domain/processing-fragments.ts";
import { buildPolicyFulltextPlan } from "../modules/policy/backend/domain/processing-plan.ts";
import { joinReadings } from "../modules/policy/backend/pipeline/reading/agreement.ts";
import { annexedRules } from "../modules/policy/backend/pipeline/reading/annexed-rules.ts";
import { missingAnnexes, spokenAnnexes } from "../modules/policy/backend/pipeline/reading/annexes.ts";
import { byArticles } from "../modules/policy/backend/pipeline/reading/articles.ts";
import { isCaption } from "../modules/policy/backend/pipeline/reading/captions.ts";
import { readDocument, type SourceFile } from "../modules/policy/backend/pipeline/reading/document.ts";
import { type FileRecognition, fileRecognition } from "../modules/policy/backend/pipeline/reading/file.ts";
import { carriesWords, readPage } from "../modules/policy/backend/pipeline/reading/html.ts";
import { fileKind } from "../modules/policy/backend/pipeline/reading/kind.ts";
import { likeness } from "../modules/policy/backend/pipeline/reading/likeness.ts";
import { type LayoutPage, layoutBlocks, type Rule, type Run } from "../modules/policy/backend/pipeline/reading/layout.ts";
import { type RecognisedPage, readRecognition } from "../modules/policy/backend/pipeline/reading/recognised.ts";

const pages = (...texts: string[]): RecognisedPage[] => texts.map((text, index) => ({ index, text, finish_reason: "stop" }));
const area = (ref: string, box: string, words = "") => `<｜ref｜>${ref}<｜/ref｜><｜box｜>[[${box}]]<｜/box｜>\n${words}\n`;
const texts = (read: { blocks: { text: string }[] }) => read.blocks.map((block) => block.text);

test("areas that are named give their words: headings, clauses and tables stay, headers, page numbers and pictures go", () => {
  const header = area("header", "50, 20, 950, 40", "某某省公报 第三期"),
    last = "第三条 本规定由某某省自然资源厅负责解释。";
  const [page, next] = readRecognition(
    pages(
      [
        header,
        area("title", "200, 80, 800, 110", "# 某某省矿山试验规定"),
        area("text", "100, 150, 900, 200", "第一条 本规定自2027年3月1日起施行。"),
        area("table", "100, 250, 900, 400", "<table><tr><td>档次</td><td>金额</td></tr><tr><td>一档</td><td>\\(\\geq 200\\)万元</td></tr></table>"),
        area("image", "700, 800, 800, 850"),
        area("page_number", "480, 960, 520, 980", "— 7 —"),
      ].join(""),
      [header, area("text", "100, 100, 900, 200", "第二条 省级主管部门负责监督管理。"), area("footer", "100, 920, 900, 960", last)].join(""),
    ),
  );
  assert.deepEqual(texts(page!), ["某某省公报 第三期", "某某省矿山试验规定", "第一条 本规定自2027年3月1日起施行。", "档次\t金额\n一档\t≥200万元"]);
  // The header is said once; what is called a footer and stands on one page only is text, here the last clause.
  assert.deepEqual(texts(next!), ["第二条 省级主管部门负责监督管理。", last]);
  assert.equal(cheerio.load(page!.blocks[3]!.html!)("td").length, 4);
  assert.ok(page!.picture > 0 && page!.picture < 0.01);
  assert.ok(page!.whole);
});

test("areas that are the words themselves are put together by where they stand", () => {
  const line = (words: string, y: number, right = 900) => area(words, `100, ${y}, ${right}, ${y + 14}`);
  const read = readRecognition(
    pages(
      line("La autoridad minera provincial otorgará los permisos dentro de los", 100) +
        line("treinta días de presentada la solicitud.", 120, 560) +
        line("ARTÍCULO 2°.- El canon se fija en $ 1.500 por hectárea.", 140, 760),
    ),
  );
  assert.deepEqual(texts(read[0]!), [
    "La autoridad minera provincial otorgará los permisos dentro de los treinta días de presentada la solicitud.",
    "ARTÍCULO 2°.- El canon se fija en $ 1.500 por hectárea.",
  ]);
});

test("plain pages: marks and formulas become the characters of the page, lines that ran to the edge are one paragraph", () => {
  const read = readRecognition(
    pages(
      [
        "## CAPÍTULO I",
        "",
        "La presente ley N\\(^{\\circ}\\) 99.001 fija una regalía de \\(3\\%\\) sobre el valor boca",
        "de mina, con un tope de $ 5.000 y un piso de $ 1.000.",
        "",
        "| Mineral | Tasa |",
        "|---|---|",
        "| **Litio** | 3% |",
        "| Cobre \\| oro | 1,5% |",
        "",
        "Página 1 de 2",
      ].join("\n"),
    ),
  );
  assert.deepEqual(texts(read[0]!), [
    "CAPÍTULO I",
    "La presente ley N° 99.001 fija una regalía de 3% sobre el valor boca de mina, con un tope de $ 5.000 y un piso de $ 1.000.",
    "Mineral\tTasa\nLitio\t3%\nCobre | oro\t1,5%",
  ]);
});

test("text taken out of a file keeps one paragraph a line, however long", () => {
  const read = readRecognition(
    pages("某某矿山安全办法\n为了规范试验矿山的安全管理，制定本办法。\n第一条 试验矿山应当每年检查两次\n第二条 本办法由某某局解释。"),
  );
  assert.deepEqual(texts(read[0]!), [
    "某某矿山安全办法",
    "为了规范试验矿山的安全管理，制定本办法。",
    "第一条 试验矿山应当每年检查两次",
    "第二条 本办法由某某局解释。",
  ]);
});

test("a number counts only where both readings have it at the same place", () => {
  /** The numbers of one page that a second reading of it does not confirm; of a line that it reads otherwise both ways are given. */
  const unsure = (one: string, second: string) => joinReadings(pages(second), pages(one)).blocks.flatMap((block) => block.unsure ?? []);
  const words = "第二条 罚款 5 万元，期限 30 日，自2027年3月1日起施行，合计 1,250,000 元。";
  assert.deepEqual(unsure(words, words.replaceAll(" ", "")), []);
  assert.deepEqual(unsure(words.replace("5 万", "3 万"), words), ["3万", "5万"]);
  assert.deepEqual(unsure(words.replace("2027", "2028"), words), ["2028", "2027"]);
  // Both numbers are in both readings, but not where they belong.
  assert.deepEqual(unsure("采矿权占用费每年5万元，探矿权占用费每年3万元。", "采矿权占用费每年3万元，探矿权占用费每年5万元。"), ["5万", "3万", "3万", "5万"]);
  assert.deepEqual(unsure("铜\t5\t10\n铝\t6\t12\n锌\t7\t14", "铜 5 10\n铝 6 12\n锌 7 74"), ["14", "74"]);
  // For a long paragraph no other one can stand: it is given once, and the number is marked.
  const long =
    "矿山企业应当在每年第一季度向所在地县级以上人民政府自然资源主管部门提交上一年度的开采情况报告，并对报告的真实性负责；逾期不提交的，由主管部门责令限期改正，处5万元罚款，并向社会公布。";
  assert.deepEqual(
    joinReadings(pages(long.replace("5万", "3万")), pages(long)).blocks.map((block) => [block.text, block.unsure]),
    [[long, ["5万"]]],
  );
  // The number of a clause is no quantity; the numerals of the text are.
  assert.deepEqual(unsure("第九条 有效期三年", "第九条 有效期五年"), ["三", "五"]);
  const ninth = "第九条 采矿权人应当在每年3月底前向登记机关提交上一年度的开采情况报告。";
  assert.deepEqual(unsure(ninth, ninth.replace("第九条", "第八条")), []);
  // Numbers in words are numbers, however they are written; one letter misread leaves the word unconfirmed.
  for (const [one, second, flagged] of [
    ["处人民币伍万元罚款。", "处人民币叁万元罚款。", ["伍万", "叁万"]],
    ["每平方公里每年缴纳壹佰元。", "每平方公里每年缴纳叁佰元。", ["壹佰", "叁佰"]],
    ["期限为半年。", "期限为一年。", ["半", "一"]],
    ["La tasa es de medio por ciento del valor.", "La tasa es de medio por mil del valor.", ["medioporciento", "mediopormil"]],
    ["El plazo de la concesión es de un año desde la notificación.", "El plazo de la concesión es de dos años desde la notificación.", ["un", "dos"]],
    ["El plazo de pago es de veinticuatro meses.", "El plazo de pago es de velnticuatro meses.", ["veinticuatro"]],
    ["Salta, 3 de noviembre de 2026. VISTO el expediente.", "Salta, 3 de noviernbre de 2026. VISTO el expediente.", ["noviembre"]],
    // Ordinals, halves and multiples, and the numeral that says which annex or chapter is meant.
    ["Vence el vigésimo día de cada período.", "Vence el trigésimo día de cada período.", ["vigesimo", "trigesimo"]],
    ["Vence el decimoquinto día hábil de cada mes.", "Vence el decimotercer día hábil de cada mes.", ["decimoquinto", "decimotercer"]],
    ["La multa será equivalente al doble del canon anual.", "La multa será equivalente al triple del canon anual.", ["doble", "triple"]],
    ["Se requiere el voto de dos terceras partes del consejo.", "Se requiere el voto de dos quintas partes del consejo.", ["dosterceras", "dosquintas"]],
    ["Los requisitos constan en el Anexo II de la presente.", "Los requisitos constan en el Anexo III de la presente.", ["ii", "iii"]],
    ["占用费减半征收。", "占用费减免征收。", ["半"]],
    ["应当于每年上半年完成填报。", "应当于每年下半年完成填报。", ["上半", "下半"]],
    ["应当于每年3月底前缴纳。", "应当于每年3月初前缴纳。", ["底", "初"]],
  ] as const)
    assert.deepEqual(unsure(one, second), flagged, one);
  assert.ok(unsure("El plazo es de dos años y medio desde la notificación.", "El plazo es de dos años desde la notificación.").includes("ymedio"));
  // Months, number words and what a share is of are part of the number.
  const canon = "El pago vence el 31 de marzo de 2027, dentro de los sesenta días, y el canon es del tres por ciento (3 %) del valor.";
  assert.deepEqual(unsure(canon, canon.toUpperCase()), []);
  const otherwise = unsure(canon, canon.replace("marzo", "mayo").replace("sesenta", "setenta").replace("(3 %)", "(3 ‰)"));
  for (const number of ["marzo", "mayo", "sesenta", "setenta", "3%", "3‰"]) assert.ok(otherwise.includes(number), number);
  assert.deepEqual(unsure(canon, canon.replace("por ciento", "por mil")), ["tresporciento", "trespormil"]);
  assert.ok(likeness("本规定自公布之日起施行。", "本规定自公布之日起施行") === 1);
});

test("what only one of two readings has is put in where it stands there, and none of its numbers counts", () => {
  const read = (used: string, other: string) => joinReadings(pages(other), pages(used)).blocks.map((block) => [block.text, block.unsure ?? []]);
  const clauses = [
    "第四条 采矿权人应当每年报告开采情况，并对报告的真实性负责，不得隐瞒或者虚报。",
    "第五条 违反本办法第三条规定的，处五万元以上十万元以下罚款。",
    "第六条 违反本办法第四条规定的，处十万元以上二十万元以下罚款。",
    "第七条 本办法由某某省自然资源厅负责解释，自2027年3月1日起施行，有效期五年。",
  ];
  // A whole clause, though the next one reads almost the same; which reading left it out does not matter.
  const without = clauses.filter((_, i) => i !== 1).join("\n\n");
  const full = clauses.map((text, i) => [text, i === 1 ? ["三", "五万", "十万"] : []]);
  assert.deepEqual(read(without, clauses.join("\n\n")), full);
  assert.deepEqual(
    read(clauses.join("\n\n"), without),
    clauses.map((text, i) => [text, i === 1 ? ["三", "五万", "十万"] : []]),
  );
  // The header of the page is said once.
  const headed = joinReadings(
    pages(`某某省人民政府公报 2027年第3期\n\n${clauses.join("\n\n")}`),
    pages(area("header", "100, 20, 900, 50", "某某省人民政府公报 2027年第3期") + area("text", "100, 100, 900, 900", clauses.join("\n\n"))),
  );
  assert.deepEqual(texts(headed), ["某某省人民政府公报 2027年第3期", ...clauses]);
  // Another reading that goes on where the first one ends adds to it.
  assert.deepEqual(read("矿山企业应当提交年度报告，并缴纳费用。", "矿山企业应当提交年度报告，并缴纳费用。逾期不缴的，每日加收滞纳金。"), [
    ["矿山企业应当提交年度报告，并缴纳费用。逾期不缴的，每日加收滞纳金。", []],
  ]);
});
test("letters that look the same in print are no other clause; any other word, or a missing one, gives both ways to read the line", () => {
  const read = (used: string, other: string) => joinReadings(pages(other), pages(used)).blocks;
  for (const [used, other] of [
    ["采矿权人应当在三十日内向登记机关提出申请。", "釆矿权人应当在三十曰内向登记机关提出申请。"],
    ["El titular presentará el informe anual ante la autoridad de aplicación.", "EI titular presentará el inforrne anual ante la autoridacl de aplicación."],
    ["Sustitúyese el artículo 9° de la Ley N° 90.001 por el siguiente:", "Sustitúyese el artículo 9º de la Ley No 90.001 por el siguiente:"],
  ] as const)
    for (const [one, second] of [
      [used, other],
      [other, used],
    ] as const)
      assert.deepEqual(
        read(one, second).map((block) => [block.text, block.unsure ?? []]),
        [[one, []]],
      );
  // An article more or less is no other clause either; the one that a reading left out is put in.
  for (const [whole, short] of [
    ["La Provincia adhiere al régimen de los contratos.", "La Provincia adhiere al régimen de contratos."],
    ["采矿权人应当按照经批准的方案开采。", "采矿权人应当按照经批准方案开采。"],
  ] as const)
    assert.deepEqual([read(whole, short), read(short, whole)].flat(), [read(whole, whole), read(whole, whole)].flat());
  for (const [one, second] of [
    ["采矿权人不得将采矿权转让给他人。", "采矿权人得将采矿权转让给他人。"],
    ["逾期不改正的，处三万元罚款。", "逾期改正的，处三万元罚款。"],
    ["金矿每平方公里每年一千元。", "银矿每平方公里每年一千元。"],
    ["由省级人民政府自然资源主管部门审批。", "由市级人民政府自然资源主管部门审批。"],
    ["La concesión no necesita renovarse cada año.", "La concesión necesita renovarse cada año."],
    ["b) La falta de presentación del informe anual;", "b) La falta de presentación del informe final;"],
    ["El canon de exploración se paga por año adelantado.", "El canon de explotación se paga por año adelantado."],
    ["El titular podrá pedir la prórroga con el informe anual.", "El titular podrá pedir la prórroga sin el informe anual."],
    // One of the two may be no word at all; that is not for the reading to say.
    ["采矿权人应当向登记机关提出申请。", "采矿权人应当向登纪机关提出申请。"],
    ["El titular presentará el informe anual.", "El titular presentará el informe anuol."],
    ["Se grava la extracción de carbono en la Provincia.", "Se grava la extracción de carbón en la Provincia."],
    ["El titular o la autoridad, el que resulte obligado, pagará.", "El titular o la autoridad, la que resulte obligado, pagará."],
  ] as const)
    for (const [used, other] of [
      [one, second],
      [second, one],
    ] as const)
      assert.deepEqual(
        read(used, other).map((block) => [block.text, block.again ?? false]),
        [
          [used, false],
          [other, true],
        ],
      );
});
test("in a long paragraph, too, another word is another way to read the sentence, however much the two look alike", () => {
  // What stands behind the sentence is the same in both readings, and long enough that no other paragraph can stand for it.
  const es =
      "; a tal efecto la autoridad de ejemplo llevará un registro en el que se asentarán las actuaciones, los antecedentes del caso y toda otra documentación que resulte útil para su seguimiento, conforme a las normas que se dicten.",
    zh =
      "；主管部门应当建立档案，记载检查的时间、地点、内容、发现的问题及其处理情况，并由检查人员和被检查单位的负责人签字，负责人拒绝签字的，检查人员应当记录在案并向上一级主管部门报告，同时向社会公布检查结果。";
  const silent: string[] = [];
  for (const [form, one, other] of [
    ["Los derechos del titular son {} por acto entre vivos", "transferibles", "intransferibles"],
    ["Se aplicará una multa en caso de {} de las obligaciones", "cumplimiento", "incumplimiento"],
    ["El hecho deberá ser {} al titular de la concesión", "imputable", "inimputable"],
    ["El titular presentará un informe {} de sus labores", "trimestral", "bimestral"],
    ["Las obras quedan {} en el régimen de ejemplo", "incluidas", "excluidas"],
    ["El área se ubica al {} de la ruta provincial", "este", "oeste"],
    ["El área se ubica al {} de la ruta provincial", "noreste", "noroeste"],
    ["La autoridad podrá {} al titular el pago del canon", "exigir", "eximir"],
    ["Las facultades quedan {} por la presente", "delegadas", "derogadas"],
    ["El {} responderá por los daños causados", "asegurador", "asegurado"],
    ["El titular {}podrá ceder sus derechos a terceros", "", "no "],
    ["Se presentará dentro de {} meses siguientes", "los", "dos"],
    ["采矿权人{}得将采矿权转让给他人", "", "不"],
    ["矿山企业应当在次{}报送统计报表", "日", "月"],
    ["矿山企业应当{}月报送统计报表", "每", "三"],
    ["矿井应当建立瓦斯{}采系统", "抽", "开"],
    ["该区域内的地下水应当{}采", "限", "开"],
    ["采矿权人应当按照通知{}缴采矿权出让收益", "停", "补"],
    ["La omisión y la {} del certificado serán sancionadas", "remisión", "emisión"],
    ["La autoridad podrá {} al titular", "condonar", "condenar"],
    ["El consejo podrá {} la propuesta de la autoridad", "votar", "vetar"],
    ["El titular {} presentar el informe de cierre", "deberá", "debería"],
    ["La regalía será pagada {} la Provincia de ejemplo", "por", "a"],
    ["Los bienes serán transferidos {} Estado provincial", "del", "al"],
    ["The costs of the audit shall be borne by the {} alone", "licensor", "licensee"],
    ["矿石经{}后方可出厂", "报检", "拒检"],
    ["主管部门应当{}多缴的占用费", "退缴", "追缴"],
    ["该矿区{}排土场", "设有", "没有"],
    ["{}废石应当单独堆放并设置标志", "含铅", "含铜"],
    ["区域内的{}应当按照计划开采", "铀矿", "铂矿"],
  ] as const)
    for (const tail of ["", /\p{Script=Han}/u.test(form) ? zh : es])
      for (const [used, second] of [
        [one, other],
        [other, one],
      ] as const) {
        const [said, read] = [used, second].map((word) => form.replace("{}", word)) as [string, string],
          { blocks } = joinReadings(pages(`${read}${tail || "."}`), pages(`${said}${tail || "."}`));
        const [all, certain] = [texts({ blocks }).join("\n"), blocks.map(withoutUnconfirmed).join("\n")];
        if (![said, read].every((sentence) => all.includes(sentence) && !certain.includes(sentence))) silent.push(`${said} | ${read}${tail ? " …" : ""}`);
      }
  assert.deepEqual(silent, []);
  // Letters that look the same are a slip there as well.
  for (const [used, second] of [
    ["La aplicación de la presente corresponde a la autoridad minera", "La aplicaclón de la presente corresponde a la autoridacl minera"],
  ] as const)
    for (const [one, other] of [
      [used, second],
      [second, used],
    ] as const)
      assert.deepEqual(texts(joinReadings(pages(other + es), pages(one + es))), [one + es]);
});
test("a line each reading has and the other one lacks may be one line: both are shown, and nothing is concluded from either", () => {
  const table = (rows: readonly string[]) =>
      `<table>${rows.map((row) => `<tr>${row.replace(/[^\t]+/gu, "<td>$&</td>").replaceAll("\t", "")}</tr>`).join("")}</table>`,
    lines = (some: readonly string[]) => some.join("\n\n");
  for (const [shape, all, i, k] of [
    [table, ["项目\t限值", "总锌\t2.0", "总铅\t0.5", "总铜\t0.5", "总镉\t0.1"], 2, 3],
    [table, ["Mineral\tCanon", "Grafito\t10 UMA", "Granito\t10 UMA", "Cuarzo\t20 UMA"], 1, 2],
    [lines, ["处理方式如下：", "含铅的，单独堆放", "含铜的，单独堆放", "其他废石按照规定处置。"], 1, 2],
    [lines, ["Se consideran faltas:", "la omisión de informes", "la emisión de polvo", "Comuníquese y archívese."], 1, 2],
  ] as const)
    for (const [mine, theirs] of [
      [i, k],
      [k, i],
    ] as const) {
      const without = (left: number) => pages(shape(all.filter((_, n) => n !== left))),
        { blocks } = joinReadings(without(theirs), without(mine)),
        flat = (text: string) => text.replace(/\s+/gu, "");
      const [shown, certain] = [flat(texts({ blocks }).join("\n")), flat(blocks.map(withoutUnconfirmed).join("\n"))];
      for (const line of [all[i], all[k]]) assert.ok(shown.includes(flat(line)) && !certain.includes(flat(line.split("\t")[0]!)), line);
      for (const [n, line] of all.entries()) if (n !== i && n !== k) assert.ok(certain.includes(flat(line)), line);
      // Where the other reading has nothing of its own the line was left out, and its words count.
      const one = joinReadings(without(theirs), pages(shape(all))).blocks;
      assert.ok(flat(one.map(withoutUnconfirmed).join("\n")).includes(flat(all[theirs].split("\t")[0]!)), all[theirs]);
    }
});
test("words the readings differ in are marked in both, however each of them divides its lines and whatever comes first", () => {
  const [zh, es] = [
      [
        "第五条 采矿权人应当在开工前向主管部门报检。",
        "采矿权人应当对开采区域内的地下水位进行监测，监测数据保存期限不得少于十年，并定期报送主管部门。",
        "逾期不办理的，由主管部门依法追缴违法所得。",
      ],
      [
        "ARTÍCULO 5.- El titular llevará un registro de la producción.",
        "El registro será público para toda persona que acredite interés legítimo ante la autoridad de aplicación de la Provincia.",
        "La falta de presentación en término dará lugar a la suspensión.",
      ],
    ],
    flat = (text: string) => text.replace(/\s+/gu, ""),
    silent: string[] = [];
  /** Both ways to read a sentence are given, and nothing is concluded from either; what the readings agree on counts. */
  const check = (used: string, second: string, disputed: readonly string[], agreed: readonly string[], what: string) => {
    const { blocks } = joinReadings(pages(second), pages(used)),
      [all, certain] = [flat(texts({ blocks }).join("\n")), flat(blocks.map(withoutUnconfirmed).join("\n"))];
    if (!disputed.every((line) => all.includes(flat(line)) && !certain.includes(flat(line)))) silent.push(`${what}: ${disputed.join(" | ")}`);
    if (!agreed.every((line) => certain.includes(flat(line)))) silent.push(`${what}, not certain: ${agreed.join(" | ")}`);
  };
  for (const [doc, slips] of [
    [
      zh,
      [
        ["报检", "拒检"],
        ["少于", "多于"],
        ["追缴", "退缴"],
      ],
    ],
    [
      es,
      [
        ["registro", "reserva"],
        ["público", "secreto"],
        ["falta", "omisión"],
      ],
    ],
  ] as const)
    for (const [k, slip] of slips.entries()) {
      const other = doc.map((line, n) => (n === k ? line.replace(slip[0], slip[1]) : line)),
        space = doc === zh ? "" : " ";
      // The sentences are lines in one of them and a paragraph in the other, or lines or a paragraph in both.
      for (const [mine, theirs] of [
        ["\n\n", space],
        [space, "\n\n"],
        ["\n\n", "\n\n"],
        [space, space],
      ] as const)
        check(
          doc.join(mine),
          other.join(theirs),
          [doc[k]!, other[k]!],
          mine === "\n\n" ? doc.filter((_, n) => n !== k) : [],
          `${mine ? "lines" : "paragraph"} and ${theirs ? "lines" : "paragraph"}`,
        );
    }
  // A table of the one can be lines of the other, or one line.
  for (const [rows, k, slip] of [
    [["1\t擅自开采的\t责令停止开采", "2\t越界开采的\t没收违法所得", "3\t未按规定提交年度报告的\t责令限期改正"], 2, ["改正", "缴清"]],
    [
      ["1\tExplotar sin permiso\tSuspensión", "2\tOcultar la producción\tMulta y decomiso", "3\tNo presentar informes\tApercibimiento"],
      1,
      ["decomiso", "depósito"],
    ],
  ] as const) {
    const table = `<table>${rows.map((row) => `<tr>${row.replace(/[^\t]+/gu, "<td>$&</td>").replaceAll("\t", "")}</tr>`).join("")}</table>`,
      others = rows.map((row, n) => (n === k ? row.replace(...(slip as [string, string])) : row)).map((row) => row.replaceAll("\t", " "));
    for (const between of ["\n\n", " "])
      for (const [used, second] of [
        [table, others.join(between)],
        [others.join(between), table],
      ] as const)
        check(used, second, [rows[k]!, others[k]!], used === table ? rows.filter((_, n) => n !== k) : [], "table and lines");
  }
  // Columns can be read in another order.
  for (const [clauses, slip] of [
    [
      [
        "第五条 采矿权人应当按照批准的开采方案组织生产，并建立完整的生产台账。",
        "第六条 主管部门应当每年对矿山企业的安全生产情况进行一次全面检查。",
        "第七条 检查中发现重大隐患的，应当责令矿山企业立即停产，并限期整改。",
        "第八条 本办法由省自然资源厅负责解释，自公布之日起施行。",
      ],
      ["停产", "复产"],
    ],
    [
      [
        "ARTÍCULO 5.- El titular deberá ejecutar los trabajos según el plan aprobado y llevar un registro completo de la producción.",
        "ARTÍCULO 6.- La autoridad inspeccionará cada año las condiciones de seguridad de todas las minas de la provincia.",
        "ARTÍCULO 7.- Si se comprobara un riesgo grave, la autoridad ordenará suspender los trabajos y fijará un plazo para corregirlo.",
        "ARTÍCULO 8.- La presente resolución entrará en vigencia el día de su publicación en el Boletín Oficial.",
      ],
      ["suspender", "reanudar"],
    ],
  ] as [string[], [string, string]][]) {
    const others = clauses.map((line) => line.replace(...slip)),
      turned = [...others.slice(2), ...others.slice(0, 2)].join("\n\n");
    for (const [used, second] of [
      [clauses.join("\n\n"), turned],
      [turned, clauses.join("\n\n")],
    ] as const)
      check(used, second, [clauses[2]!, others[2]!], [], "columns in another order");
  }
  assert.deepEqual(silent, []);
  // A stamp or the number of a sheet where the other reading left clauses out says nothing against these.
  for (const [doc, stamp] of [
    [
      [
        "第一条 本办法适用于某某省的矿山。",
        "第二条 矿山企业应当设置安全生产管理机构。",
        "第三条 从业人员应当接受安全生产教育。",
        "第四条 本办法自公布之日起施行。",
      ],
      "（此件公开发布）",
    ],
    [
      [
        "ARTÍCULO 1.- La presente rige en la Provincia.",
        "ARTÍCULO 2.- El titular designará un responsable.",
        "ARTÍCULO 3.- El personal recibirá capacitación.",
        "ARTÍCULO 4.- Comuníquese y archívese.",
      ],
      "Es copia fiel",
    ],
  ] as const) {
    const { blocks } = joinReadings(pages([doc[0], stamp, doc[3]].join("\n\n")), pages(doc.join("\n\n")));
    const certain = blocks.map(withoutUnconfirmed);
    for (const line of doc) assert.ok(certain.includes(line), line);
    assert.ok(texts({ blocks }).includes(stamp));
  }
});
test("what stands at one place and reads otherwise is in doubt, however little of it the two readings have in common", () => {
  const flat = (text: string) => text.replace(/\s+/gu, ""),
    tableOf = (rows: readonly (readonly string[])[]) =>
      `<table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`,
    fines = [
      ["违法行为", "处罚种类", "罚款幅度"],
      ["越界勘查", "责令停止", "二万元以上八万元以下"],
      ["毁坏界桩", "警告", "三千元"],
      ["逾期汇交资料", "限期改正", "一万元"],
    ],
    multas = [
      ["Infracción", "Sanción", "Multa"],
      ["Explorar fuera del área", "Suspensión", "de 2.000 a 8.000 pesos"],
      ["Mover mojones", "Apercibimiento", "3.000 pesos"],
      ["Demorar informes", "Intimación", "1.000 pesos"],
    ],
    wrong: string[] = [];
  /** Two readings, what both ways to read is to be shown of and nothing concluded from, and what they agree on. */
  for (const [what, used, other, disputed, agreed] of [
    [
      "an item left out, another word in what introduces it",
      [
        "第九条 采矿权人应当编制闭坑计划。",
        "第十条 有下列情形之一的，不得批准转让：（一）矿区范围存在争议的；（二）未缴清占用费的。",
        "第十一条 本办法自公布之日起施行。",
      ],
      ["第九条 采矿权人应当编制闭坑计划。", "第十条 有下列情形之一的，可以批准转让：（二）未缴清占用费的。", "第十一条 本办法自公布之日起施行。"],
      ["第十条 有下列情形之一的，不得批准转让：", "第十条 有下列情形之一的，可以批准转让："],
      ["（一）矿区范围存在争议的；", "（二）未缴清占用费的。"],
    ],
    [
      "an item left out, another word in what introduces it",
      [
        "ARTÍCULO 9.- El titular presentará el plan de cierre.",
        "ARTÍCULO 10.- Se prohíbe la cesión del derecho: a) cuando el área esté en litigio; b) cuando se adeude el canon.",
        "ARTÍCULO 11.- Comuníquese y archívese.",
      ],
      [
        "ARTÍCULO 9.- El titular presentará el plan de cierre.",
        "ARTÍCULO 10.- Se permite la cesión del derecho: b) cuando se adeude el canon.",
        "ARTÍCULO 11.- Comuníquese y archívese.",
      ],
      ["ARTÍCULO 10.- Se prohíbe la cesión del derecho:", "ARTÍCULO 10.- Se permite la cesión del derecho:"],
      ["a) cuando el área esté en litigio;", "b) cuando se adeude el canon."],
    ],
    [
      "a short introduction, and another word in the item below it",
      ["第二十条 主管部门应当公布检查结果。", "第二十一条 禁止：（一）向附近河道排放选矿废水；（二）在库房以外存放炸药。"],
      ["第二十条 主管部门应当公布检查结果。", "第二十一条 允许：", "（一）向周边河道排放选矿废水；", "（二）在库房以外存放炸药。"],
      ["第二十一条 禁止：", "第二十一条 允许：", "（一）向附近河道排放选矿废水；", "（一）向周边河道排放选矿废水；"],
      ["（二）在库房以外存放炸药。"],
    ],
    [
      "a short introduction, and another word in the item below it",
      [
        "ARTÍCULO 20.- La autoridad publicará el resultado de las inspecciones.",
        "ARTÍCULO 21.- Queda prohibido: a) verter efluentes en los cauces cercanos; b) guardar explosivos fuera del polvorín.",
      ],
      [
        "ARTÍCULO 20.- La autoridad publicará el resultado de las inspecciones.",
        "ARTÍCULO 21.- Queda permitido:",
        "a) verter efluentes en los cauces próximos;",
        "b) guardar explosivos fuera del polvorín.",
      ],
      [
        "ARTÍCULO 21.- Queda prohibido:",
        "ARTÍCULO 21.- Queda permitido:",
        "a) verter efluentes en los cauces cercanos;",
        "a) verter efluentes en los cauces próximos;",
      ],
      ["b) guardar explosivos fuera del polvorín."],
    ],
    [
      "a short article before or behind a long one",
      ["第六条 矿山企业不得拒绝监督检查。", "第七条 土地复垦费用应当列入生产成本，专户存储，专款专用。"],
      ["第七条 土地复垦费用应当列入生产成本，专户存储，专款专用。", "第六条 矿山企业可以拒绝监督检查。"],
      ["第六条 矿山企业不得拒绝监督检查。", "第六条 矿山企业可以拒绝监督检查。"],
      ["第七条 土地复垦费用应当列入生产成本，专户存储，专款专用。"],
    ],
    [
      "words left out at the end of an item, and the items behind it read otherwise",
      [
        "第七条 有下列情形之一的，由主管部门责令限期改正：",
        "（一）未按照批准的开采方案组织生产，擅自改变开采顺序，",
        "（二）超过规定期限20日仍未提交储量年报的；",
        "（三）拒绝检查人员进入矿区的；",
        "（四）未设置警示标志的。",
        "第八条 本办法自公布之日起施行。",
      ],
      [
        "第七条 有下列情形之一的，由主管部门责令限期改正：（一）未按照批准的开采方案组织生产，擅自改变开采顺序，经书面通知仍不改正的；（二）超过规定期限70日仍未提交储量年报的；（三）允许检查人员进入矿区的；（四）未设置警示标志的。",
        "第八条 本办法自公布之日起施行。",
      ],
      [
        "（二）超过规定期限20日仍未提交储量年报的；",
        "（二）超过规定期限70日仍未提交储量年报的；",
        "（三）拒绝检查人员进入矿区的；",
        "（三）允许检查人员进入矿区的；",
      ],
      ["（一）未按照批准的开采方案组织生产，擅自改变开采顺序，经书面通知仍不改正的；", "（四）未设置警示标志的。"],
    ],
    [
      "words left out at the end of an item, and the items behind it read otherwise",
      [
        "ARTÍCULO 7.- Serán intimados los titulares que:",
        "a) alteren la secuencia de explotación aprobada,",
        "b) demoren más de 20 días el informe de reservas;",
        "c) impidan el ingreso de los inspectores;",
        "d) no coloquen carteles de advertencia.",
        "ARTÍCULO 8.- Comuníquese y archívese.",
      ],
      [
        "ARTÍCULO 7.- Serán intimados los titulares que: a) alteren la secuencia de explotación aprobada, pese a los avisos por escrito; b) demoren más de 70 días el informe de reservas; c) permitan el ingreso de los inspectores; d) no coloquen carteles de advertencia.",
        "ARTÍCULO 8.- Comuníquese y archívese.",
      ],
      [
        "b) demoren más de 20 días el informe de reservas;",
        "b) demoren más de 70 días el informe de reservas;",
        "c) impidan el ingreso de los inspectores;",
        "c) permitan el ingreso de los inspectores;",
      ],
      ["a) alteren la secuencia de explotación aprobada, pese a los avisos por escrito;", "d) no coloquen carteles de advertencia."],
    ],
    [
      "a printed line left out from the midst of one item to the midst of the next, and another word before it",
      [
        "ARTÍCULO 12.- El plan de cierre observará estas pautas: a) el titular recorre los caminos sobre un cauce las trasladará a un sitio seguro; c) el plan se revisará cada cinco años.",
      ],
      [
        "ARTÍCULO 12.- El plan de cierre observará estas pautas: a) el titular repara los caminos internos del yacimiento al finalizar las labores; b) si quedaran escombreras sobre un cauce las trasladará a un sitio seguro; c) el plan se revisará cada cinco años.",
      ],
      [
        "a) el titular recorre los caminos sobre un cauce las trasladará a un sitio seguro;",
        "a) el titular repara los caminos internos del yacimiento al finalizar las labores;",
        "b) si quedaran escombreras sobre un cauce las trasladará a un sitio seguro;",
      ],
      ["ARTÍCULO 12.- El plan de cierre observará estas pautas:", "c) el plan se revisará cada cinco años."],
    ],
    // One reading has the table, the other one its cells as lines: row by row, or one column after the other.
    ...(
      [
        [
          "第十五条 罚则按照下表执行，由县级以上主管部门实施，处罚决定应当书面送达当事人，并告知其申请行政复议的权利和期限。",
          fines,
          "责令停止",
          ["准许继续", "责令停业"],
        ],
        [
          "ARTÍCULO 15.- Las sanciones se aplicarán según el cuadro que sigue; la autoridad las notificará por escrito e informará el plazo para recurrir.",
          multas,
          "Suspensión",
          ["Autorización", "Suspención"],
        ],
      ] as const
    ).flatMap(([above, rows, cell, [another, alike]]) => {
      const read = (word: string) => rows.map((row) => row.map((one) => (one === cell ? word : one))),
        byColumn = (table: readonly string[][]) => table[0]!.flatMap((_, k) => table.map((row) => row[k]!));
      return [
        [
          "another word in a cell, row by row",
          [above, tableOf(rows)],
          [above, ...read(another).flat()],
          [cell, another],
          [rows[2]!.join(""), rows[3]!.join("")],
        ],
        ["another word in a cell, column by column", [above, tableOf(rows)], [above, ...byColumn(read(alike))], [cell, alike], []],
      ] as [string, string[], string[], string[], string[]][];
    }),
  ] as [string, string[], string[], string[], string[]][])
    for (const [one, second] of [
      [used, other],
      [other, used],
    ] as const) {
      const { blocks } = joinReadings(pages(second.join("\n\n")), pages(one.join("\n\n"))),
        [all, certain] = [flat(texts({ blocks }).join("\n")), flat(blocks.map(withoutUnconfirmed).join("\n"))];
      for (const line of disputed.map(flat))
        if (!all.includes(line) || certain.includes(line)) wrong.push(`${what}: ${all.includes(line) ? "certain" : "lost"}: ${line}`);
      for (const line of agreed.map(flat)) if (!certain.includes(line)) wrong.push(`${what}: ${all.includes(line) ? "not certain" : "lost"}: ${line}`);
    }
  assert.deepEqual(wrong, []);
});
/** Both readings have this paragraph above the others, so that the first one stays the better of the two. */
const above =
  "第二十八条 省、市、县级主管部门应当按照职责分工对矿山企业进行监督检查，并将检查结果记入企业信用档案，同时向社会公布。La autoridad publicará el resultado de las inspecciones en su portal y lo asentará en el legajo de la empresa. El público podrá consultarlo sin cargo durante el horario de atención de la mesa de entradas.";
const belowIt = (used: readonly string[], other: readonly string[]) =>
  joinReadings(pages([above, ...other].join("\n\n")), pages([above, ...used].join("\n\n"))).blocks.slice(1);
/** The lines of every article together, whichever way the readings divide them. */
const byArticle = (lines: readonly string[]) =>
  lines
    .join("\n")
    .split(/\n(?=第|ARTÍCULO)/u)
    .map((article) => article.replace(/\s+/gu, ""));
test("what one reading left out of a paragraph is put in where it stood, once", () => {
  const read = (used: readonly string[], other: readonly string[]) => texts({ blocks: belowIt(used, other) });
  // The used reading has two articles in one paragraph and lacks an item of the first one, or the second one's beginning.
  for (const [used, other, whole] of [
    [
      [
        "第三十条 有下列情形之一的，责令停产整顿：（一）未设置界桩的；（二）擅自移动界桩的。第三十一条 有下列情形之一的，予以警告：（一）未悬挂许可证的；（二）未更换标志牌的。",
      ],
      [
        "第三十条 有下列情形之一的，责令停产整顿：",
        "（一）未设置界桩的；",
        "（二）擅自移动界桩的。",
        "（三）拒不提交储量年报的。",
        "第三十一条 有下列情形之一的，予以警告：",
        "（一）未悬挂许可证的；",
        "（二）未更换标志牌的。",
      ],
      [
        "第三十条 有下列情形之一的，责令停产整顿：（一）未设置界桩的；（二）擅自移动界桩的。",
        "（三）拒不提交储量年报的。",
        "第三十一条 有下列情形之一的，予以警告：（一）未悬挂许可证的；（二）未更换标志牌的。",
      ],
    ],
    [
      [
        "ARTÍCULO 30.- Se clausurarán las minas cuyo titular: a) explote sin permiso; b) dañe los mojones ajenos. ARTÍCULO 31.- Serán apercibidos quienes: a) no exhiban la licencia; b) demoren el informe.",
      ],
      [
        "ARTÍCULO 30.- Se clausurarán las minas cuyo titular:",
        "a) explote sin permiso;",
        "b) dañe los mojones ajenos.",
        "c) oculte la producción obtenida.",
        "ARTÍCULO 31.- Serán apercibidos quienes:",
        "a) no exhiban la licencia;",
        "b) demoren el informe.",
      ],
      [
        "ARTÍCULO 30.- Se clausurarán las minas cuyo titular: a) explote sin permiso; b) dañe los mojones ajenos.",
        "c) oculte la producción obtenida.",
        "ARTÍCULO 31.- Serán apercibidos quienes: a) no exhiban la licencia; b) demoren el informe.",
      ],
    ],
    [
      ["ARTÍCULO 5.- El canon se abonará en un solo pago. a) Los inspectores labrarán un acta de lo observado; b) la autoridad la publicará."],
      [
        "ARTÍCULO 5.- El canon se abonará en un solo pago.",
        "ARTÍCULO 6.- Reglas de la inspección:",
        "a) Los inspectores labrarán un acta de lo observado;",
        "b) la autoridad la publicará.",
      ],
      [
        "ARTÍCULO 5.- El canon se abonará en un solo pago.",
        "ARTÍCULO 6.- Reglas de la inspección:",
        "a) Los inspectores labrarán un acta de lo observado; b) la autoridad la publicará.",
      ],
    ],
  ])
    assert.deepEqual(read(used!, other!), whole);
  // Where a line breaks off in the midst of a sentence, no word of the next one is said twice.
  const [short, long, next] = [
    "ARTÍCULO 46.- El concesionario evitará verificar.",
    "ARTÍCULO 46.- El concesionario evitará verificar la señalización interna.",
    "La empresa elaborará el libro de obra.",
  ];
  assert.deepEqual(read([`${short} ${next}`], [long, next]), [`${short} ${next}`, long]);
  assert.deepEqual(read([long, next], [`${short} ${next}`]), [long, short, next]);
  // Of a line with a word read otherwise only the sentence that has it is given again.
  const doc = ["第八条 申请人应当在规定的期限内提交下列材料：", "（一）采矿权变更申请书；", "（二）矿区范围图和坐标表；", "（三）储量评审意见书。"],
    flat = (text: string) => text.replace(/\s+/gu, "");
  for (const [used, other] of [
    [doc, [doc.join("").replace("坐标表", "说明书")]],
    [[doc.join("")], doc.map((line) => line.replace("坐标表", "说明书"))],
    [
      [doc.join("")],
      [
        doc
          .filter((_, n) => n !== 1)
          .join("")
          .replace("坐标表", "说明书"),
      ],
    ],
    [doc.filter((_, n) => n !== 1), [doc.join("").replace("坐标表", "说明书")]],
  ] as const) {
    const all = flat(read(used, other).join("\n"));
    for (const [n, line] of doc.entries()) assert.equal(all.split(flat(line)).length - 1, 1, `${n}: ${all}`);
    assert.ok(all.includes("（二）矿区范围图和说明书；"));
  }
});
test("every article of a page that was read as one paragraph begins a line; what refers to one, or quotes it, does not", () => {
  for (const lines of [
    [
      "第六条 采矿权人应当每年提交储量年报。",
      "第七条 违反本办法第六条 的规定，或者不按第六条、第八条提交年报的，由主管部门责令改正。",
      "第二章 附则",
      "第八条 年报的样式：第六条 之外另行公布。将原条文修改为“第九条 年报应当公开。第十条 年报免费查阅。”。",
    ],
    [
      "ARTÍCULO 6.- El titular presentará el informe anual.",
      "ARTÍCULO 7.- Quien incumpla el artículo 6° o el Art. 8 de la presente será apercibido.",
      "CAPÍTULO II",
      "ARTÍCULO 8.- Sustitúyese el texto anterior por el siguiente: “ARTÍCULO 9.- El informe será público. ARTÍCULO 10.- Su consulta es gratuita.”.",
    ],
  ]) {
    const page = pages(lines.join(" "));
    assert.deepEqual(texts(joinReadings(page, page)), lines);
  }
});
/** The articles a joined text is split into, and what each of them says. */
const articlesOf = (blocks: readonly { text: string }[], language = "es") =>
  splitProvisions(
    blocks.map((block) => block.text),
    { language },
  ).provisions.map((one) => [one.label, one.text] as const);
test("an article of another law that a sentence names begins no article, in lines or in one paragraph", () => {
  for (const [language, lines, space] of [
    [
      "es",
      [
        "VISTO el Expediente N° 1.234/2025 y en uso de las facultades conferidas por el Artículo 128 - inciso 2) de la Constitución Provincial, EL MINISTRO RESUELVE:",
        "ARTÍCULO 1.- La reducción se otorgará en los términos del Art. 22 - inciso b) de la Ley N° 24.196.",
        "ARTÍCULO 2.- Rigen las normas siguientes: Ley N° 24.196; Art. 3° y concordantes; ARTÍCULO 215 – CÓDIGO DE MINERÍA (conf. Art. 7° - Ley N° 19.549).",
        "ARTÍCULO 3.- Los plazos son los del Código de Minería. Art. 28°. Texto ordenado.",
        "ARTÍCULO 4.- Sustitúyese el artículo 5 de la Ley N° 100 por el siguiente: Artículo 5.- El pago será trimestral.",
        "ARTÍCULO 5.- La presente rige desde su publicación.",
      ],
      " ",
    ],
    [
      "zh-CN",
      [
        "矿山监督管理办法",
        "第一条 依照《中华人民共和国矿产资源法》第三十九条 对无证开采的予以处罚。",
        "第二条 《条例》对此已有规定。第二十条明确了禁采区的范围。第三条所称矿山企业，包括选矿厂。",
        "第三条 违反第八条的，处一万元罚款；第四条 情形除外。",
        "第四条 本办法自公布之日起施行。",
      ],
      "",
    ],
  ] as const) {
    const labels = lines.slice(1).map((_, n) => (language === "es" ? `Artículo ${n + 1}` : `第${"一二三四五"[n]}条`));
    for (const page of [pages(lines.join("\n\n")), pages(lines.join(space)), pages(lines.slice(0, 3).join("\n\n"), lines.slice(3).join("\n\n"))]) {
      const { blocks } = joinReadings(page, page);
      assert.deepEqual(texts({ blocks }), lines);
      assert.deepEqual(
        articlesOf(blocks, language).map(([label]) => label),
        labels,
      );
    }
  }
  // A sentence that is given in two versions stands on a line of its own.
  const lines = [
    "ARTÍCULO 3.- Rigen las normas siguientes: Ley N° 24.196; Art. 19° de la Ley N° 24.585; Decreto N° 2.686/93.",
    "ARTÍCULO 4.- El titular presentará la declaración jurada anual.",
  ];
  const { blocks } = joinReadings(pages(lines.join("\n\n")), pages(lines.join("\n\n").replace("24.585", "24.535")));
  assert.equal(blocks[1]!.text, "… Art. 19° de la Ley N° 24.585;");
  assert.deepEqual(blocks[1]!.disputed, ["Art. 19° de la Ley N° 24.585;"]);
  assert.deepEqual(
    articlesOf(blocks).map(([label]) => label),
    ["Artículo 3", "Artículo 4"],
  );
});
test("the articles of an annex count from 1 again, however its title runs into them; none of them is counted in the text before it", () => {
  const decree = {
      zh: ["第一条 批准《某省采矿权出让管理办法》。", "第二条 本决定自公布之日起施行。"],
      es: ["ARTÍCULO 1°.- Apruébase el Reglamento que como Anexo I integra la presente.", "ARTÍCULO 2°.- Comuníquese, publíquese y archívese."],
    },
    annex = {
      zh: ["第一条 为了规范采矿权出让，制定本办法。", "第二条 依照第一条 出让的，应当公开进行。", "第三条 受让人应当在三十日内缴纳首期价款。"],
      es: [
        "ARTÍCULO 1°.- El Registro Minero será público y gratuito.",
        "ARTÍCULO 2°.- El titular pedirá la inscripción dentro de los treinta días.",
        "ARTÍCULO 3°.- La falta de inscripción prevista en el artículo 2° será sancionada con multa.",
      ],
    };
  for (const [language, key, ...title] of [
    ["zh", "附件", "附件：某省采矿权出让管理办法"],
    ["zh", "附件", "附件：《某省采矿权出让管理办法》"],
    ["zh", "附件", "附件 某省采矿权出让管理办法（试行）"],
    ["zh", "附件", "附件：2026年度稀土开采总量控制方案"],
    ["zh", "附件-1", "附件1 某省采矿权出让管理办法 第一章 总则"],
    ["zh", "附件", "附件", "某省采矿权出让管理办法"],
    ["zh", "附件", "附件", "某省采矿权出让管理办法", "第一章 总则"],
    ["zh", "附件", "附件：某省采矿权出让管理办法 目录 第一章 总则 第二章 登记 第三章 出让 第四章 法律责任 第五章 附则 第一章 总则"],
    ["zh", "附件-1", "附件１ 某省采矿权出让管理办法"],
    ["zh", "附件-一", "附件（一）某省采矿权出让管理办法"],
    ["zh", "附件-1-1", "附件1-1 某省采矿权出让管理办法"],
    ["zh", "附件", "附件：1.某省采矿权出让管理办法"],
    ["zh", "附件", "【附件】某省采矿权出让管理办法"],
    ["zh", "附", "附：某省采矿权出让管理办法（2026年3月1日省人民政府第12次常务会议通过，自2026年4月1日起施行）"],
    ["zh", "附录", "附录 某省采矿权出让管理办法"],
    ["zh", "附件", "附件：中华人民共和国某类矿产出让管理办法"],
    ["zh", "附件-1", "附件1中央和省级出让收益管理办法"],
    ["zh", "附件-1", "附件1 所有权人登记办法"],
    ["zh", "附件", "附件：《某省出让条例》第十条实施细则"],
    ["zh", "附件-1", "附件1 某省出让实施细则（根据《某省出让条例》第十条制定）"],
    ["zh", "附件-1", "附件1 中央财政示例资金管理办法"],
    ["zh", "附件-2", "附件2 规划编制办法"],
    ["zh", "附件-1", "附件1 和田地区采矿权出让办法"],
    ["zh", "附件-1", "附件1 内蒙古自治区采矿权出让办法"],
    ["zh", "附件-一", "附件一", "某省采矿权出让管理办法"],
    ["zh", "附件-一", "附件一 一般示例废物管理办法"],
    ["zh", "附件", "（附件）某省采矿权出让管理办法"],
    ["zh", "附", "附：和平矿区管理办法"],
    ["es", "anexo-I", "ANEXO I: REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-I", "ANEXO I - REGLAMENTO DEL REGISTRO MINERO (texto ordenado)"],
    ["es", "anexo", "ANEXO REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo", "ANEXO RÉGIMEN DE FOMENTO MINERO"],
    ["es", "anexo", "ANEXO ÚNICO: REGLAMENTO DE LA LEY N° 8.164 DE PROMOCIÓN DE LA ACTIVIDAD MINERA Y DESARROLLO DE PROVEEDORES LOCALES."],
    ["es", "anexo-I", "ANEXO I REGLAMENTO DEL REGISTRO MINERO CAPÍTULO I. DISPOSICIONES GENERALES."],
    ["es", "anexo-I", "ANEXO I", "REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-I", "ANEXO I", "REGLAMENTO DEL REGISTRO MINERO", "CAPÍTULO I. OBJETO"],
    ["es", "anexo-1", "ANEXO N° 1 - REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-1", "ANEXO NRO. 1 REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-A", "ANEXO “A” REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-I", "ANEXO I (Artículo 1°) REGLAMENTO DEL REGISTRO MINERO"],
    ["es", "anexo-I", "ANEXO I REGLAMENTO DE LA RESOLUCIÓN S.M. N° 45/2026"],
    ["es", "anexo-I", "ANEXO I REGLAMENTO DEL REGISTRO MINERO 1. OBJETO"],
    ["es", "anexo-I", "Anexo I - Reglamento del Registro Minero."],
    ["es", "anexo-I", "ANEXO I CAPÍTULO I°: DISPOSICIONES GENERALES"],
    ["es", "anexo-I", "ANEXO I Capítulo Primero. Sección 1ª. Objeto"],
    ["es", "anexo-I", "ANEXO I"],
    ["es", "anexo-I", "ANEXO I.-"],
    ["es", "anexo-I", "ANEXO I a la Resolución N° 9/2026"],
    ["es", "anexo", "ANEXO del Decreto N° 9/2026"],
    ["es", "anexo-I", "ANEXO I: reglamento del registro"],
    ["es", "anexo-I", "ANEXO I REGLAMENTACIÓN DEL ARTÍCULO 5° DE LA LEY N° 100"],
    ["es", "anexo-I", "ANEXO I - Reglamentación del Art. 5° de la Ley N° 100"],
  ] as const) {
    const [main, articles] = [decree[language], annex[language]],
      signed = language === "zh" ? "某省自然资源厅 2026年3月1日" : "Ing. María Pérez - Secretaria de Minería";
    for (const [layout, paragraphs] of Object.entries({
      "one paragraph": [[...main, ...title, ...articles].join(" ")],
      "the title with the first article": [...main, [...title, articles[0]].join(" "), ...articles.slice(1)],
      "the title above the first article": [...main, ...title.slice(0, -1), `${title.at(-1)} ${articles[0]}`, ...articles.slice(1)],
      "a paragraph a page": [main.join(" "), [...title, ...articles].join(" ")],
      "the title behind the last article": [main[0], [main[1], ...title].join(" "), ...articles],
      "the title behind the names": [...main, [signed, ...title].join(" "), articles.join(" ")],
      "only one article": [...main, [...title, articles[0]].join(" ")],
      lines: [...main, signed, ...title, ...articles],
      // No full stop stands behind a signature or a date, and still nothing at the top of the next page goes on from it.
      "a page behind the names": [...main, signed, "\f", ...title, ...articles],
      "a page of one paragraph behind the names": [[...main, signed].join(" "), "\f", [...title, ...articles].join(" ")],
    })) {
      const page = pages(...paragraphs.join("\n\n").split("\f")),
        { blocks } = joinReadings(page, page),
        { provisions } = splitProvisions(texts({ blocks }), { language });
      assert.deepEqual(
        provisions.map((one) => one.key),
        ["1", "2", ...(layout === "only one article" ? [1] : [1, 2, 3]).map((n) => `${key}/${n}`)],
        `${title.join(" / ")}, ${layout}`,
      );
      // The title of the annex is none of the words of the article before it, nor of the names below that one. What stands on a line below it still is.
      if (title.length === 1)
        assert.ok(
          `${main[1]} ${signed}`.replace(/\s/gu, "").includes(provisions[1]!.text.replace(/\s/gu, "")),
          `${title[0]}, ${layout}: ${provisions[1]!.text}`,
        );
      for (const [n, provision] of provisions.slice(2).entries())
        assert.ok(articles[n]!.endsWith(provision.text), `${title.join(" / ")}, ${layout}: ${provision.text}`);
      assert.ok(!blocks.some((block) => block.disputed), layout);
    }
  }
  // A decree of one article: the annex goes on to 2 as well, however its articles are written.
  for (const [language, key, title, only] of [
    ["zh", "附件", "附件：《某省采矿权出让管理办法》", "第一条 批准《某省采矿权出让管理办法》。2026年3月1日"],
    ["zh", "附件", "（附件）", "第一条 批准《某省采矿权出让管理办法》。"],
    ["es", "anexo-I", "ANEXO I", "ARTÍCULO ÚNICO.- Apruébase el Reglamento. Ing. María Pérez - Secretaria de Minería"],
    ["es", "anexo", "ANEXO ÚNICO", "ARTÍCULO 1°.- Las multas son las de la Resolución N° 7/2021, ANEXO II, Artículo 3°. Mendoza, 3 de marzo de 2026"],
  ] as const)
    for (const restyled of language === "es" ? [".- ", " ", " - ", ": "] : [" "]) {
      const [first, ...articles] = [only, ...annex[language]].map((line) => line.replace(".- ", restyled)),
        page = pages([first, title, ...articles].join(" "));
      assert.deepEqual(
        splitProvisions(texts(joinReadings(page, page)), { language }).provisions.map((one) => [one.key, articles.some((line) => line.endsWith(one.text))]),
        [["1", false], ...[1, 2, 3].map((n) => [`${key}/${n}`, true])],
        `${title}, ${restyled}`,
      );
    }
  // Two annexes, each with its own count; what only names an annex begins none.
  const two = pages(
    [
      ...decree.es,
      "ANEXO I REGLAMENTO",
      ...annex.es.slice(0, 2),
      "ANEXO II: RÉGIMEN DE MULTAS SEGÚN EL ANEXO I",
      ...annex.es.slice(1).map((line, n) => line.replace(/\d/u, `${n + 1}`)),
    ].join(" "),
  );
  assert.deepEqual(
    splitProvisions(texts(joinReadings(two, two)), { language: "es" }).provisions.map((one) => one.key),
    ["1", "2", "anexo-I/1", "anexo-I/2", "anexo-II/1", "anexo-II/2"],
  );
});
test("a sentence that only names an annex or a chapter begins none, also where its full stop was not read", () => {
  for (const [language, main, annex] of [
    [
      "es",
      [
        "ARTÍCULO 1°.- El régimen se rige por la Resolución N° 12/2026 ANEXO III.",
        "ARTÍCULO 2°.- El cuadro de tasas figura en la Tabla ANEXO I",
        "ARTÍCULO 3°.- Los límites son los del Decreto Anexo IV",
        "ARTÍCULO 4°.- Apruébase el Reglamento (ANEXO II), que como ANEXO II forma parte de la presente.",
        "ARTÍCULO 5°.- Las multas son las de la Ley N° 100 ANEXO II.",
      ],
      [
        "ANEXO II: RÉGIMEN DE INSPECCIÓN Y MODIFICACIONES AL CAPÍTULO I",
        "ARTÍCULO 1°.- La inspección será anual.",
        "ARTÍCULO 2°.- El acta se labrará en el lugar.",
      ],
    ],
    [
      "zh-CN",
      [
        "第一条 式样见附件1。",
        "第二条 收费标准依照《收费目录》（附件2）执行。",
        "第三条 附件3所列矿种除外。具体名单见附件。",
        "第四条 批准《某省矿山检查办法》（见附件1）。",
      ],
      ["附件1：某省矿山检查办法", "第一条 每年检查一次。", "第二条 检查应当制作笔录。"],
    ],
  ] as const)
    for (const lines of [main, [...main, ...annex]]) {
      const page = pages(lines.join(" ")),
        { blocks } = joinReadings(page, page);
      assert.deepEqual(texts({ blocks }), lines);
      assert.deepEqual(
        splitProvisions(lines, { language }).provisions.map((one) => one.key),
        [...main.map((_, n) => `${n + 1}`), ...(lines === main ? [] : [1, 2].map((n) => `${language === "es" ? "anexo-II" : "附件-1"}/${n}`))],
      );
    }
});
test("a text that names an annex, or an article of one, goes on with its own numbers behind it", () => {
  for (const [language, named, label, annex] of [
    [
      "zh-CN",
      [
        "收费标准按照《某省收费办法》附件1第一条执行。",
        "处罚依照《某省处罚规定》（附件2）第三条办理。",
        "办理的程序见附件1第一条、第二条。",
        "《某省收费办法》附件1 第一条所列的情形除外。",
        "申请的式样详见：附件1。",
        "应当提交的材料：附件1、附件2。",
        "有关表格如下：附件1：申请表；附件2：审查表。",
        "附件1中有关标准与第一条不一致的，以第一条为准。",
        "附件1中规模标准低于《某省收费办法》第一条标准的，从高执行。",
        "附件1所有标准均按第一条调整。",
        "附件1有关标准与本规定第一条不一致的，以本规定为准。",
      ],
      (n: number) => `第${"一二三四"[n]}条 `,
      ["附件1：某省矿山检查办法", "第一条 每年检查一次。", "第二条 检查应当制作笔录。"],
    ],
    [
      "es",
      [
        "La tasa es la de la Resolución N° 12/2026 (Anexo I) Art. 1°.",
        "Rige la Resolución N° 12/2026, ANEXO II, Artículo 3° inciso b).",
        "El trámite es el del ANEXO I ARTÍCULO 1°.",
        "Los requisitos son los que siguen: ANEXO I.",
        "Se aprueban los formularios siguientes: ANEXO I - Solicitud; ANEXO II - Planilla.",
        "Las multas son las de la Ley N° 100 Anexo I Art. 2° Inciso a).",
      ],
      (n: number) => `ARTÍCULO ${n + 1}°.- `,
      ["ANEXO I: RÉGIMEN DE INSPECCIÓN", "ARTÍCULO 1°.- La inspección será anual.", "ARTÍCULO 2°.- El acta se labrará en el lugar."],
    ],
  ] as const)
    for (const sentence of named)
      for (const place of [0, 1, 2, 3]) {
        const others = language === "es" ? "El titular presentará su informe anual." : "矿山企业应当每年提交年报。",
          main = [0, 1, 2, 3].map((n) => `${label(n)}${n === place ? sentence : others}`);
        for (const lines of [main, [...main, ...annex]])
          for (const page of [pages(lines.join(" ")), pages(lines.join("\n\n")), pages(lines.slice(0, 2).join(" "), lines.slice(2).join(" "))]) {
            const { blocks } = joinReadings(page, page);
            assert.deepEqual(texts({ blocks }), lines);
            assert.deepEqual(
              splitProvisions(texts({ blocks }), { language }).provisions.map((one) => one.key),
              [..."1234", ...(lines === main ? [] : [1, 2].map((n) => `${language === "es" ? "anexo-I" : "附件-1"}/${n}`))],
              lines.join(" "),
            );
          }
      }
  // The words an article brings in for one of another text's annex are those of the article, without quotation marks as well.
  for (const brings of [
    "la Resolución N° 12/2026 en su Anexo I:",
    "la Resolución N° 12/2026 (ANEXO I):",
    "la Resolución N° 12/2026 - ANEXO I:",
    "el\nAnexo I de la Resolución N° 12/2026 por el siguiente:",
  ]) {
    const lines = [`ARTÍCULO 1°.- Modifícase ${brings}`, "ARTÍCULO 1°.- La inspección será anual.", "ARTÍCULO 2°.- Regístrese."],
      changed = pages(lines.join("\n"));
    assert.deepEqual(
      articlesOf(joinReadings(changed, changed).blocks).map(([label]) => label),
      ["Artículo 1", "Artículo 2"],
      brings,
    );
  }
  // What an article asks for is listed by its annexes, each on a line of its own.
  const listed = [
      "第一条 申请人应当提交下列材料：",
      "附件1：申请表",
      "附件2 承诺书",
      "（附件3：审查表）",
      "第二条 主管部门应当在十日内答复。",
      "第三条 本办法自公布之日起施行。",
    ],
    page = pages(listed.join("\n\n"));
  assert.deepEqual(
    articlesOf(joinReadings(page, page).blocks, "zh-CN").map(([label, text]) => [label, text.split("\n").length]),
    [
      ["第一条", 4],
      ["第二条", 1],
      ["第三条", 1],
    ],
  );
});
test("a table of contents of hundreds of chapters is gone through in a moment, whatever stands behind it", () => {
  const start = performance.now();
  for (const contents of ["CAPÍTULO I. OBJETO ", "ANEXO I CAPÍTULO I ", "第一章 总则 ", "附件1 第一章 "])
    for (const behind of [
      "; ARTÍCULO 1°.- Objeto. ARTÍCULO 2°.- Alcance.",
      "；第一条 目的。第二条 范围。",
      "ARTÍCULO 1°.- Objeto. ARTÍCULO 2°.- Alcance.",
      "第一条 目的。第二条 范围。",
    ]) {
      const page = pages(`${contents.repeat(600)}${behind}`);
      assert.ok(joinReadings(page, page).blocks.length);
    }
  for (const contents of ["CAPÍTULO I ", "ANEXO I ", "第一章 ", "附件1 "])
    assert.equal(byArticles([{ page: 1, text: `${contents.repeat(20_000)}; ARTÍCULO 1°.- Objeto. ARTÍCULO 2°.- Alcance.` }]).length, 1);
  // Nor does a text without a single stop take longer.
  assert.equal(byArticles([{ page: 1, text: `第一条 ${"矿山企业应当按照规定".repeat(6_000)} 第二条 自公布之日起施行。` }]).length, 2);
  assert.ok(performance.now() - start < 10_000);
});
test("titles with a stop behind their number, articles that begin like a comment and new words for an article are read for what they are", () => {
  const titled = pages(
    "CAPÍTULO I. OBJETO. ARTÍCULO 1°.- Créase el registro. CAPÍTULO II.- INSCRIPCIÓN ARTÍCULO 2°.- El registro será público. CAPÍTULO III: SANCIONES ARTÍCULO 3°.- La multa será de diez unidades.",
  );
  assert.deepEqual(
    splitProvisions(texts(joinReadings(titled, titled)), { language: "es" }).provisions.map((one) => [one.path, one.text]),
    [
      [["CAPÍTULO I. OBJETO."], "Créase el registro."],
      [["CAPÍTULO II.- INSCRIPCIÓN"], "El registro será público."],
      [["CAPÍTULO III: SANCIONES"], "La multa será de diez unidades."],
    ],
  );
  for (const lines of [
    ["第八条 主管部门应当告知听证权利。", "第九条 要求听证的，应当在五日内提出。第八条明确了告知的方式。", "第十条 明确受理的，应当在十日内举行。"],
    ["第八条主管部门应当告知听证权利。", "第九条要求听证的，应当在五日内提出。", "第十条明确受理的，应当在十日内举行。"],
    ["第八条合作各方应当签订协议。", "第九条与第三方合作的，应当备案。", "第十条之前已经设立的矿业权继续有效。"],
    ["第三条 每年检查一次。《条例》第三十条 情形除外。第三十条 对此另有规定。", "第四条 检查应当制作笔录。", "第五条 笔录保存三年。"],
    ["ARTÍCULO 1°.- Apruébase el Reglamento (Anexo I)", "ARTÍCULO 2°.- El registro será público.", "ARTÍCULO 3°.- Comuníquese."],
  ]) {
    const page = pages(lines.join(/^第/u.test(lines[0]!) ? "" : " "));
    assert.deepEqual(texts(joinReadings(page, page)), lines);
  }
  // The words an article is to have stand below it under its own number, without quotation marks.
  const amended = [
    "ARTÍCULO 1°.- Créase el registro.",
    "ARTÍCULO 2°.- Sustitúyese el artículo 2° de la Ley N° 100, que quedará redactado así:",
    "ARTÍCULO 2°.- La multa será de diez unidades.",
    "ARTÍCULO 3°.- Comuníquese.",
  ];
  for (const paragraphs of [amended, [amended.slice(0, 2).join(" "), ...amended.slice(2)], [amended.join(" ").replace("así:", "así.")]]) {
    const read = pages(paragraphs.join("\n\n")),
      { blocks } = joinReadings(read, read);
    assert.deepEqual(
      articlesOf(blocks).map(([label, text]) => [label, text.replace("así.", "así:").replace(" ARTÍCULO", "\nARTÍCULO")]),
      [
        ["Artículo 1", "Créase el registro."],
        ["Artículo 2", `${amended[1]!.slice(14)}\n${amended[2]}`],
        ["Artículo 3", "Comuníquese."],
      ],
    );
  }
});
test("where one reading misread the number of an article, that one and those behind it keep their own", () => {
  const laws = {
    es: [
      "La empresa pagará el canon por adelantado. El plazo es improrrogable.",
      "La autoridad resolverá dentro de los treinta días. El silencio se tendrá por negativa.",
      "El titular informará la producción de cada mes. La falta se sancionará con multa.",
      "Queda prohibida la cesión sin autorización. Los gastos estarán a cargo del titular.",
      "El inspector labrará un acta de lo observado. Una copia quedará en la mina.",
      "La presente rige desde su publicación. Comuníquese y archívese.",
    ],
    zh: [
      "采矿权人应当每年提交储量年报。逾期不提交的，予以通报。",
      "主管部门应当在二十日内作出决定。情况复杂的，可以延长十日。",
      "矿山企业应当对边坡进行监测。监测记录保存三年。",
      "任何单位不得擅自改变开采方式。确需改变的，应当重新报批。",
      "施工单位应当设置界桩和标志牌。费用由责任单位承担。",
      "本办法自公布之日起施行。原办法同时废止。",
    ],
  };
  const lineOf = (language: "es" | "zh", n: number, body: string) =>
    language === "es" ? `ARTÍCULO ${n}.- ${body}` : `第${"零一二三四五六七八九"[n]}条 ${body}`;
  for (const language of ["es", "zh"] as const)
    for (const [n, wrong] of [
      [1, 7],
      [2, 1],
      [3, 8],
      [3, 4],
      [4, 1],
      [5, 6],
      [6, 9],
    ] as const) {
      const right = laws[language].map((body, k) => lineOf(language, k + 1, body)),
        misread = laws[language].map((body, k) => lineOf(language, k + 1 === n ? wrong : k + 1, body));
      const asPages = (lines: readonly string[], how: string) =>
        how === "lines"
          ? pages(lines.join("\n\n"))
          : how === "one"
            ? pages(lines.join(" "))
            : pages(lines.slice(0, n - 1).join("\n\n"), lines.slice(n - 1).join("\n\n"));
      for (const how of ["lines", "one", ...(n > 1 ? ["page"] : [])])
        for (const [one, two] of [
          [right, misread],
          [misread, right],
        ] as const) {
          const { blocks } = joinReadings(asPages(one, how), asPages(two, how)),
            found = new Map(articlesOf(blocks, language === "es" ? "es" : "zh-CN")),
            where = `${language} ${how} ${n} → ${wrong}`;
          assert.equal(found.size, laws[language].length, where);
          for (const [k, body] of laws[language].entries())
            for (const sentence of body.match(/[^.。]+[.。]/gu)!)
              assert.ok(found.get(language === "es" ? `Artículo ${k + 1}` : `第${"一二三四五六"[k]}条`)?.includes(sentence.trim()), `${where}: ${sentence}`);
          // Which of the two is right only the numbers around it say: nothing is concluded from the sentence.
          const [first] = laws[language][n - 1]!.split(/(?<=[.。])/u);
          for (const block of blocks.filter(({ text }) => text.includes(first!)))
            assert.ok(
              block.disputed?.some((words) => words.includes(first!.slice(0, -1))),
              where,
            );
        }
    }
  // When neither number goes with those around it nobody knows whose words these are.
  const numbered = (at3: number) => laws.es.map((body, k) => lineOf("es", k === 2 ? at3 : k + 1, body)).join("\n\n"),
    { blocks } = joinReadings(pages(numbered(8)), pages(numbered(9)));
  assert.deepEqual(
    articlesOf(blocks).map(([label]) => label),
    [1, 2, 4, 5, 6].map((n) => `Artículo ${n}`),
  );
  for (const sentence of ["El titular informará la producción de cada mes", "La falta se sancionará con multa"])
    for (const block of blocks.filter(({ text }) => text.includes(sentence)))
      assert.ok(
        block.disputed?.some((words) => words.includes(sentence)),
        sentence,
      );
});
test("what is left of an article whose first line one reading skipped stands under that article, and nothing else does", () => {
  const [zh, zhItems] = [
      [
        "第三十条 矿山企业应当每年提交储量年报。",
        "第三十一条 矿山企业应当对边坡进行监测，监测记录保存三年。发现异常的，应当立即停止作业。人员撤离以后方可开展排查。",
        "第三十二条 本办法自公布之日起施行。",
      ],
      [
        "第三十条 矿山企业应当每年提交储量年报。",
        "第三十一条 有下列情形的，予以警告：",
        "（一）未悬挂许可证的；",
        "（二）未更换标志牌的。",
        "第三十二条 本办法自公布之日起施行。",
      ],
    ],
    [es, esItems] = [
      [
        "ARTÍCULO 30.- La empresa presentará el informe anual de reservas.",
        "ARTÍCULO 31.- La empresa controlará los taludes y guardará los registros tres años. Si advierte una anomalía, detendrá los trabajos. El personal se retirará antes de la inspección.",
        "ARTÍCULO 32.- La presente rige desde su publicación.",
      ],
      [
        "ARTÍCULO 30.- La empresa presentará el informe anual de reservas.",
        "ARTÍCULO 31.- Serán apercibidos quienes:",
        "a) no exhiban la licencia;",
        "b) demoren el informe.",
        "ARTÍCULO 32.- La presente rige desde su publicación.",
      ],
    ];
  for (const [whole, skipped] of [
    [zh, zh.map((line) => line.replace(/^第三十一条 .*监测记录/u, ""))],
    [es, es.map((line) => line.replace(/^ARTÍCULO 31.*guardará los /u, ""))],
    [zhItems, zhItems.filter((_, n) => n !== 1)],
    [esItems, esItems.filter((_, n) => n !== 1)],
  ] as const)
    for (const [one, two] of [
      [skipped, whole],
      [[skipped.join(" ")], [whole.join(" ")]],
      [skipped, [whole.join(" ")]],
      [[skipped.join(" ")], whole],
    ] as const)
      for (const read of [belowIt(one, two), belowIt(two, one)]) {
        assert.deepEqual(byArticle(texts({ blocks: read })), byArticle(whole));
        assert.deepEqual(byArticle(read.map(withoutUnconfirmed)), byArticle(whole));
      }
  // The two halves of its line ran together, so it is no version of any one sentence the used reading has.
  const [before, after] = [
      [
        "ARTÍCULO 25.- La empresa cumplirá estas condiciones:",
        "a) el fondo será administrado por la empresa y auditado por la Secretaría;",
        "b) los pozos y las trincheras abiertas se cegarán al terminar la exploración.",
      ],
      "ARTÍCULO 27.- La denegatoria deberá expresar sus fundamentos por escrito.",
    ],
    rest = "La autoridad remitirá el plan de cierre al municipio en 3 días y dará aviso. El plazo podrá prorrogarse por única vez.",
    { blocks } = joinReadings(
      pages(
        [...before, `ARTÍCULO 26.- Quien oculte información será excluido del procedimiento e honorarios y será dado de baja del padrón. ${rest}`, after].join(
          "\n\n",
        ),
      ),
      pages(
        [
          before.join(" "),
          `inscripto en el registro. El perito que falsee una valuación perderá sus honorarios y será dado de baja del padrón. ${rest}`,
          after,
        ].join("\n\n"),
      ),
    );
  assert.ok(new Map(articlesOf(blocks)).get("Artículo 26")!.endsWith(rest));
});
test("a sentence that may belong to another article is in doubt there, and one that only one reading has at a place is not lost", () => {
  const of = (used: readonly string[], other: readonly string[]) =>
    [belowIt(used, other), belowIt(other, used)].map((blocks) =>
      blocks.map((block) => {
        const certain = withoutUnconfirmed(block);
        return certain === block.text ? block.text : `${/[^▯.。]/u.test(certain) ? "~" : "?"}${block.text}`;
      }),
    );
  // The one reading lacks the last sentence of an article, the other one the article after it.
  for (const [first, more, next, last] of [
    [
      "第三十条 勘查单位应当在开工前书面告知乡镇人民政府。",
      "告知内容包括施工地点和联系人。",
      "第三十一条 勘查单位应当为野外作业人员购买意外伤害保险。",
      "第三十二条 勘查施工应当避开候鸟繁殖季节。",
    ],
    [
      "ARTÍCULO 30.- La empresa avisará al municipio antes de iniciar los trabajos.",
      "El aviso indicará el lugar y una persona de contacto.",
      "ARTÍCULO 31.- La empresa contratará un seguro de accidentes para el personal de campo.",
      "ARTÍCULO 32.- Los trabajos respetarán la época de cría de las aves.",
    ],
  ] as const)
    for (const read of of([[first, next, last].join(" ")], [first, more, last])) assert.deepEqual(read, [first, `?${more}`, `?${next}`, last]);
  // Two articles end with the same sentence, and each reading left it out once: or one of them has it at the wrong one.
  for (const [first, same, next, last] of [
    ["第三十条 勘查单位应当设置界桩。", "逾期未改正的，处以罚款。", "第三十一条 监理单位应当填写日志。", "第三十二条 本办法自公布之日起施行。"],
    [
      "ARTÍCULO 30.- La empresa colocará los mojones.",
      "Si no lo hace, se le aplicará una multa.",
      "ARTÍCULO 31.- El supervisor llevará el libro.",
      "ARTÍCULO 32.- La presente rige desde su publicación.",
    ],
  ] as const)
    for (const read of of([first, same, next, last], [first, next, same, last])) assert.deepEqual(read, [first, `?${same}`, next, `?${same}`, last]);
  // The same words, left out once by each reading in two sentences of one paragraph.
  const inspect = (words: string) => `第六条 监理单位应当${words}定期检查通风设备。`,
    close = (words: string) => `第八条 勘查单位应当${words}封闭废弃井口。`,
    between = "第七条 边坡出现裂缝的，应当停止作业并撤离人员，排除险情以后方可恢复生产。";
  for (const read of of([[inspect(""), between, close("会同公安机关")].join("")], [[inspect("会同公安机关"), between, close("")].join("")]))
    assert.deepEqual(read.sort(), [between, ...["", "会同公安机关"].flatMap((words) => [`?${inspect(words)}`, `?${close(words)}`])].sort());
});
test("of two clauses that say much the same each reading may leave out one: both are there, whole and in their order", () => {
  for (const lines of [
    [
      "ARTÍCULO 12.- El régimen comprende los sectores que siguen:",
      "(vi) Sector de siderurgia. Las actividades de transformación del mineral de hierro en productos de acero;",
      "(vii) Sector de energía. Las actividades de generación de electricidad a partir de fuentes renovables;",
      "(viii) Sector de infraestructura. Las obras de transporte de personas y de mercaderías.",
    ],
    [
      "ARTÍCULO 8.- La solicitud contendrá:",
      "a) Inscripción. Constancia de inscripción en el registro de productores mineros.",
      "b) Domicilio. Constancia del domicilio constituido en el registro de proveedores.",
      "c) Firma del representante legal.",
    ],
    [
      "ARTÍCULO 110.- La audiencia será pública.",
      "ARTÍCULO 111.- Efectos. En caso de que la empresa solicite la baja, los beneficios cesarán desde la fecha de la solicitud.",
      "ARTÍCULO 112.- Efectos. En caso de que la empresa pierda el permiso, los beneficios cesarán desde la fecha de la sanción.",
      "ARTÍCULO 113.- La presente rige desde su publicación.",
    ],
    [
      "第四十四条 勘查单位应当设置界桩。",
      "第四十五条 矿山企业应当制定应急预案，并报县级人民政府备案。应急预案每三年修订一次。",
      "第四十六条 尾矿库应当制定应急预案，并报县级人民政府备案。应急预案每年修订一次。",
      "第四十七条 本办法自公布之日起施行。",
    ],
    [
      "第十二条 申请材料包括：",
      "（三）安全设施。安全设施设计审查意见书及其批复文件；",
      "（四）人员配备。安全生产管理人员配备情况及其证明文件；",
      "（五）其他材料。",
    ],
  ])
    for (const [one, two] of [
      [1, 2],
      [2, 1],
    ])
      assert.deepEqual(
        texts({
          blocks: belowIt(
            lines.filter((_, n) => n !== one),
            lines.filter((_, n) => n !== two),
          ),
        }),
        lines,
      );
  // Two articles can begin with the same words, too: they are no article under two numbers.
  for (const lines of [
    [
      "ARTÍCULO 34.- La empresa presentará el informe anual de reservas.",
      "ARTÍCULO 35.- Serán pasibles de sanción quienes:",
      "a) omitan la señalización;",
      "b) demoren el informe.",
      "ARTÍCULO 36.- Serán pasibles de sanción quienes:",
      "a) retiren los mojones;",
      "b) cedan la concesión.",
    ],
    [
      "第三十四条 矿山企业应当每年提交储量年报。",
      "第三十五条 有下列情形之一的，处以罚款：",
      "（一）未悬挂许可证的；",
      "（二）未更换标志牌的。",
      "第三十六条 有下列情形之一的，处以罚款：",
      "（一）擅自移动界桩的；",
      "（二）未封闭废弃井口的。",
    ],
  ])
    for (const [one, two] of [
      [1, 4],
      [4, 1],
    ])
      assert.deepEqual(
        texts({
          blocks: belowIt(
            lines.filter((_, n) => n !== one),
            lines.filter((_, n) => n !== two),
          ),
        }),
        lines,
      );
  // Another way to read a sentence stands with the article it is of, also where the next one was found in the same paragraph.
  const [first, slip, skipped, last] = [
      "第三十条 矿山企业应当每年提交储量年报。",
      "第三十条 矿山企业应当每年提交储量月报。",
      "第三十一条 矿山企业应当对边坡进行监测。发现异常的，应当立即停止作业。",
      "第三十二条 本办法自公布之日起施行。",
    ],
    rest = skipped.replace(/^.*监测。/u, "");
  for (const [one, two] of [
    [first, slip],
    [slip, first],
  ] as const) {
    const all = byArticle([one, two, skipped, last]);
    assert.deepEqual(byArticle(texts({ blocks: belowIt([[one, rest, last].join("")], [two, skipped, last]) })), all);
    assert.deepEqual(byArticle(texts({ blocks: belowIt([one, skipped, last], [[two, rest, last].join("")]) })), all);
  }
});

test("a clause and the items below it find their places when each reading lacks some of them", () => {
  // The other reading lacks the clause the items belong to; the items begin a list of their own, or go on with it.
  for (const [text, own, others] of [
    [
      [
        "第十一条 申请采矿权应当提交：",
        "（一）申请书；",
        "（二）范围图。",
        "第十二条 申请变更应当提交：",
        "（一）变更书；",
        "（二）许可证；",
        "（三）合同。",
        "第十三条 本办法由某某省自然资源厅解释。",
      ],
      [4, 5],
      [3],
    ],
    [["一、适用范围", "（一）探矿权。", "（二）采矿权。", "二、处罚标准", "（一）处五万元罚款。", "（二）吊销许可证。"], [4], [3]],
    // An item under the wrong article would have the wrong fine.
    [
      [
        "第二十条 有下列行为之一的，处五万元罚款：",
        "（一）未取得许可证的；",
        "（二）超越批准范围的。",
        "第二十一条 有下列行为之一的，处三万元罚款：",
        "（一）未按规定报送资料的；",
        "（二）未按规定编制图件的。",
        "第二十二条 本办法自发布之日起施行。",
      ],
      [2, 3],
      [4],
    ],
    [["二、重点任务", "1.排查尾矿库。", "2.排查边坡。", "三、保障措施", "1.加强领导。", "2.加强督查。"], [4], [3]],
    [
      [
        "ARTÍCULO 20.- Son faltas leves:",
        "a) no llevar libros;",
        "b) no colocar mojones.",
        "ARTÍCULO 21.- Son faltas graves:",
        "a) explotar fuera del área;",
        "b) explotar sin permiso;",
        "c) impedir la inspección.",
        "ARTÍCULO 22.- Comuníquese.",
      ],
      [4, 5],
      [3],
    ],
    [["ARTÍCULO 8.- El plan contendrá:", "i) el área;", "ii) el plazo;", "iii) la inversión.", "ARTÍCULO 9.- Comuníquese."], [2], [3]],
  ] as [string[], number[], number[]][])
    for (const [used, second] of [
      [own, others],
      [others, own],
    ] as const) {
      const without = (left: readonly number[]) => pages(text.filter((_, i) => !left.includes(i)).join("\n\n"));
      assert.deepEqual(texts(joinReadings(without(second), without(used))), text);
    }
});
test("where both readings leave out lines the numbers say how these go together, and what no number says is marked", () => {
  const laws = [
    [
      "第二十九条 采矿权人应当按照批准的方案开采，并建立台账。",
      "第三十条 有下列情形之一的，处二万元以上五万元以下罚款：",
      "（一）未设置矿区界桩的；",
      "（二）擅自移动界桩的；",
      "（三）未提交储量年报的。",
      "第三十一条 有下列情形之一的，处一百元以下罚款：",
      "（一）未悬挂许可证的；",
      "（二）未按时更换标志牌的。",
      "第三十二条 当事人对处罚不服的，可以依法申请行政复议。",
      "第三十三条 本办法自公布之日起施行。",
    ],
    [
      "ARTÍCULO 30.- Serán sancionados con multa de cien salarios quienes:",
      "a) exploten sin permiso;",
      "b) dañen los mojones ajenos;",
      "ARTÍCULO 31.- Se declarará la caducidad cuando el titular:",
      "a) ceda sin autorización;",
      "b) abandone las labores por cuatro años.",
      "ARTÍCULO 32.- Las multas se depositarán en el fondo minero.",
      "ARTÍCULO 33.- Regístrese, publíquese y archívese.",
    ],
  ];
  /** Calls `check` with every pair of runs of up to three lines, near each other, of which each reading leaves out one. */
  const each = (lines: readonly string[], check: (blocks: ReturnType<typeof joinReadings>["blocks"], what: string) => void) => {
    for (let i = 0; i < lines.length; i++)
      for (let n = 1; n <= 3 && i + n <= lines.length; n++)
        for (let k = i + n; k < Math.min(lines.length, i + n + 2); k++)
          for (let m = 1; m <= 3 && k + m <= lines.length; m++) {
            const [one, two] = [
              [...lines.slice(0, i), ...lines.slice(i + n)],
              [...lines.slice(0, k), ...lines.slice(k + m)],
            ].map((left) => pages(left.join("\n\n"))) as [RecognisedPage[], RecognisedPage[]];
            for (const [used, second] of [
              [one, two],
              [two, one],
            ] as const) {
              const { blocks, unread } = joinReadings(second, used);
              if (!unread.length) check(blocks, `${n} left out from ${i}, ${m} from ${k}`);
            }
          }
  };
  const wrong: string[] = [];
  for (const lines of laws)
    each(lines, (blocks, what) => {
      if (texts({ blocks }).join("\n") !== lines.join("\n"))
        wrong.push(
          `${what}: ${texts({ blocks })
            .map((line) => lines.indexOf(line))
            .join(" ")}`,
        );
    });
  // Paragraphs without a number: under the clause before or the one behind them.
  const paragraphs = [
    "第五条 申请人应当提交下列材料。",
    "材料不齐的，应当一次告知。",
    "第六条 登记机关应当在二十日内作出决定。",
    "情况复杂的，可以延长十日。",
    "第七条 采矿权人应当按年缴纳占用费。",
    "欠缴的，按日加收滞纳金。",
    "第八条 本办法自公布之日起施行。",
  ];
  each(paragraphs, (blocks, what) => {
    let clause = -1;
    for (const block of blocks) {
      const at = paragraphs.indexOf(block.text);
      if (at % 2 === 0) clause = at;
      else if (clause !== at - 1 && withoutUnconfirmed(block).includes(block.text.slice(0, -1))) wrong.push(`${what}: ${block.text}`);
    }
  });
  assert.deepEqual(wrong, []);
});
test("two readings that each leave out another clause or a row give all of them, in their order", () => {
  const clauses = [
      "第一条 申请人隐瞒情况或者提供虚假材料的，三年内不得再次申请。",
      "第二条 省级主管部门负责本行政区域内矿产资源的监督管理。",
      "第三条 违反前款规定的，处五万元以上十万元以下罚款。",
      "第四条 矿山企业应当按照批准的方案治理恢复矿山地质环境。",
      "第五条 本办法自2027年3月1日起施行，有效期五年。",
    ],
    without = (...left: number[]) => clauses.filter((_, i) => !left.includes(i)).join("\n\n");
  // Beside each other or not: no reading's clause is taken for the other's, and none is written over.
  for (const [used, other] of [
    [2, 3],
    [3, 2],
    [2, 0],
    [0, 4],
  ] as const)
    assert.deepEqual(texts(joinReadings(pages(without(other)), pages(without(used)))), clauses, `${used} ${other}`);
  const rows = ["Mineral Regalía", "Cobre 3%", "Oro 5%", "Plata 4%", "Litio 2%"],
    table = (some: string[]) =>
      `<table>${some
        .map(
          (row) =>
            `<tr>${row
              .split(" ")
              .map((cell) => `<td>${cell}</td>`)
              .join("")}</tr>`,
        )
        .join("")}</table>`,
    laid = pages(`La regalía minera se liquida según la escala.\n\n${table(rows.filter((row) => !row.startsWith("Oro")))}\n\nComuníquese y archívese.`);
  const read = joinReadings(pages(`La regalía minera se liquida según la escala.\n${rows.join("\n")}\nComuníquese y archívese.`), laid);
  assert.ok(read.blocks.some((block) => block.text.includes("Oro 5%") && block.unsure?.includes("5%")));
});
test("whichever line each reading leaves out, every line is in the result, whole", () => {
  const rows = (some: readonly string[]) =>
    `<table>${some
      .map(
        (row) =>
          `<tr>${row
            .split("\t")
            .map((cell) => `<td>${cell}</td>`)
            .join("")}</tr>`,
      )
      .join("")}</table>`;
  // Lines that read almost like their neighbours, begin with the same words, or stand twice under two articles.
  const law = [
      "ARTÍCULO 1°.- Las Exportaciones Estratégicas de Largo Plazo gozan de los siguientes beneficios:",
      "a) Exención del canon de exploración por el término de tres años.",
      "b) Exención del canon de explotación por el término de cinco años.",
      "c) Devolución del impuesto pagado por la compra de bienes de capital.",
      "La autoridad de aplicación podrá prorrogar el plazo por única vez, por resolución fundada.",
      "ARTÍCULO 2°.- El titular que no presente el informe anual será sancionado con multa de 100 a 500 UVA.",
      "La autoridad de aplicación podrá prorrogar el plazo por única vez, por resolución fundada.",
      "ARTÍCULO 3°.- El titular que no pague el canon anual será sancionado con multa de 500 a 900 UVA.",
      "a. Anualmente, antes del 31 de marzo.",
      "b. Trimestralmente, si la autoridad lo dispone.",
      "ARTÍCULO 4°.- Comuníquese, publíquese y archívese.",
    ],
    rules = [
      "第一条 为了规范试验矿山的安全管理，制定本办法。",
      "第二条 探矿权人应当按年度缴纳探矿权占用费，逾期不缴的，由县级主管部门责令限期缴纳。",
      "第三条 采矿权人应当按年度缴纳采矿权占用费，逾期不缴的，由县级主管部门责令限期缴纳。",
      "（一）金属矿每平方公里每年一千元；",
      "（二）非金属矿每平方公里每年八百元；",
      "主管部门应当将缴纳情况向社会公布。",
      "第四条 有下列情形之一的，处五万元以上十万元以下罚款：",
      "（一）未按照规定报告开采情况的；",
      "（二）未按照规定治理恢复环境的；",
      "主管部门应当将缴纳情况向社会公布。",
      "第五条 本办法自2027年3月1日起施行。",
    ],
    fees = ["矿种\t每年", "金属矿\t1000元", "非金属矿\t900元", "煤矿\t800元", "铁矿\t700元", "砂石\t500元", "建材\t500元"],
    // The same sanction under two articles, with one amount and with two.
    fines = [
      "第四条 矿山企业未按规定报送年度报告的，由县级主管部门责令限期改正。",
      "逾期不改正的，处三万元罚款。",
      "第五条 矿山企业未按规定治理恢复地质环境的，由县级主管部门责令限期改正。",
      "逾期不改正的，处十万元罚款。",
      "第六条 矿山企业未按规定汇交地质资料的，由县级主管部门责令限期改正。",
      "逾期不改正的，处三万元罚款。",
      "第七条 本办法自2027年3月1日起施行。",
    ],
    penalties = [
      "ARTÍCULO 20.- El titular que no presente el informe anual será intimado por la autoridad de aplicación.",
      "El incumplimiento será sancionado con multa de 100 UMA.",
      "ARTÍCULO 21.- El titular que no presente el plan de cierre será intimado por la autoridad de aplicación.",
      "El incumplimiento será sancionado con multa de 500 UMA.",
      "ARTÍCULO 22.- El titular que no repare el daño ambiental será intimado por la autoridad de aplicación.",
      "El incumplimiento será sancionado con multa de 100 UMA.",
      "ARTÍCULO 23.- Comuníquese, publíquese y archívese.",
    ],
    amendments = [
      "ARTÍCULO 7°.- Sustitúyese el artículo 15 de la Ley de Procedimientos Mineros N° 90.001 (t.o. 1976) por el siguiente:",
      "ARTÍCULO 8°.- Sustitúyese el artículo 16 de la Ley de Procedimientos Mineros N° 90.001 (t.o. 1976) por el siguiente:",
      "ARTÍCULO 9°.- Sustitúyese el artículo 18 de la Ley de Procedimientos Mineros N° 90.001 (t.o. 1976) por el siguiente:",
      "ARTÍCULO 10.- Derógase el artículo 19 de la Ley de Procedimientos Mineros N° 90.001 (t.o. 1976).",
    ],
    canon = ["Clase\tCanon", "Primera categoría\t100 UMA", "Segunda categoría\t50 UMA", "Tercera categoría\t20 UMA", "Cateo\t10 UMA"],
    terms = ["事项\t时限", "探矿权新立\t40个工作日", "探矿权延续\t30个工作日", "采矿权新立\t40个工作日", "采矿权延续\t30个工作日"];
  const flat = (text: string) => text.replace(/\s+/gu, ""),
    lines = (some: readonly string[]) => some.join("\n\n");
  const wrong: string[] = [];
  for (const [text, shape] of [
    [law, lines],
    [rules, lines],
    [fines, lines],
    [penalties, lines],
    [amendments, lines],
    [fees, rows],
    [canon, rows],
    [terms, rows],
  ] as const)
    for (const i of text.keys())
      for (const j of text.keys()) {
        if (i === j) continue;
        const without = (left: number) => shape(text.filter((_, at) => at !== left)),
          read = texts(joinReadings(pages(without(j)), pages(without(i))));
        const all = flat(read.join("\n"));
        for (const line of new Set(text)) {
          const times = (words: string) => words.split(flat(line)).length - 1;
          if (times(all) < times(flat(text.join("\n")))) wrong.push(`${i} and ${j} left out, lost: ${line}`);
        }
        // Of a line that stands both above and below a clause nobody can say which one a reading left out with the clause.
        const beside = [text[Math.min(i, j) - 1], text[Math.max(i, j) + 1]],
          open = Math.abs(i - j) === 1 && beside.some((line) => line === text[i] || line === text[j]);
        if (shape === lines && !open && read.join("\n") !== text.join("\n"))
          wrong.push(`${i} and ${j} left out, not in their order: ${read.map((line) => text.indexOf(line)).join(" ")}`);
      }
  assert.deepEqual(wrong, []);
});
test("two readings that go through the columns of a page in different ways are the same text", () => {
  const left = [
      "ARTÍCULO 1°.- Fíjase el canon minero anual en la suma",
      "que determine la autoridad de aplicación, según la",
      "superficie de cada pertenencia de 100 hectáreas.",
    ],
    right = [
      "ARTÍCULO 2°.- El pago vence el 31 de marzo de cada",
      "año y se acredita ante la escribanía de minas dentro",
      "de los 10 días hábiles siguientes.",
    ];
  const read = joinReadings(pages(left.map((line, i) => `${line} ${right[i]}`).join("\n")), pages(`${left.join(" ")}\n\n${right.join(" ")}`));
  assert.deepEqual(
    read.blocks.map((block) => [block.text, block.unsure ?? []]),
    [
      [left.join(" "), []],
      [right.join(" "), []],
    ],
  );
});
test("a long text is compared in a moment, even one that says the same again and again", () => {
  const words = Array.from({ length: 12_000 }, (_, i) => `palabra${(i * 7919) % 1009}`),
    started = performance.now();
  const read = joinReadings(pages(words.join(" ")), pages(words.join(" ").replace("palabra7919", "palabra")), true);
  assert.equal(read.blocks.length, 1);
  assert.ok(performance.now() - started < 5_000);
});

test("two readings of a scan: the better one is used, what they disagree on is given both ways, a sentence goes on over the page", () => {
  const laid = pages(
    area("text", "100, 100, 900, 200", "第一条 矿山企业应当在2027年6月30日前提交报告，逾期的处三万元罚款；情节严重的，"),
    area("text", "100, 100, 900, 200", "责令停产整顿。\n\n第二条 本规定自公布之日起施行。"),
  );
  const plain = pages("第一条 矿山企业应当在2027年6月30日前提交报告，逾期的处五万元罚款；情节严重的，", "责令停产整顿。\n\n第二条 本规定自公布之日起施行。");
  const read = joinReadings(plain, laid);
  assert.deepEqual(read.unread, []);
  assert.deepEqual(texts(read), [
    "第一条 矿山企业应当在2027年6月30日前提交报告，逾期的处三万元罚款；情节严重的，责令停产整顿。",
    "第一条 矿山企业应当在2027年6月30日前提交报告，逾期的处五万元罚款；",
    "第二条 本规定自公布之日起施行。",
  ]);
  assert.deepEqual(
    read.blocks.map((block) => [block.page, block.recognised, block.unsure ?? []]),
    [
      [1, true, ["三万"]],
      [1, true, ["五万"]],
      [2, true, []],
    ],
  );
  // With one reading alone nothing confirms its numbers.
  assert.deepEqual(joinReadings(null, laid).blocks[0]!.unsure, ["2027", "6", "30", "三万"]);
});

test("a caption at the end of a recognised page does not run into the text of the next one", () => {
  const twice = pages("图1 示例矿区位置", "本办法自2027年3月1日起施行。");
  assert.deepEqual(texts(joinReadings(twice, twice)), ["图1 示例矿区位置", "本办法自2027年3月1日起施行。"]);
  for (const caption of [
    "附图一：某某矿区范围",
    "图：某某矿区范围",
    "（图3）某某矿区范围",
    "表二 采矿权占用费标准",
    "Imagen 1. Área de la concesión",
    "Croquis de ubicación",
  ]) {
    const both = pages(caption, "采矿权人应当按年度缴纳采矿权占用费。");
    assert.deepEqual(texts(joinReadings(both, both)), [caption, "采矿权人应当按年度缴纳采矿权占用费。"]);
  }
  // A sentence still goes on over the page, past a caption at the foot of the one or at the head of the other.
  const twiceRead = (...of: string[]) => texts(joinReadings(pages(...of), pages(...of)));
  assert.deepEqual(twiceRead("第一条 采矿权人应当按年度缴纳采矿权", "占用费，逾期不缴的处以罚款。"), [
    "第一条 采矿权人应当按年度缴纳采矿权占用费，逾期不缴的处以罚款。",
  ]);
  const [es, esRest] = [
      "Artículo 3°.- El titular presentará el informe de las labores realizadas en la zona",
      "delimitada por las coordenadas de la solicitud.",
    ],
    [zh, zhRest] = ["第三条 采矿权人应当在规定的期限内提交开采范围内的", "资源储量年度变化情况，逾期不提交的不予受理。"];
  for (const [first, rest, caption] of [
    ...[
      "Figura 1. Ubicación del área",
      "TABLA N° 2",
      "Tabla A-1. Valores",
      "Ilustración 2. Corte geológico",
      "Continuación Tabla 2",
      "Fuente: Secretaría de Minería",
      "Escala 1:50.000",
      "Figura 1 Ubicación del área, departamento de ejemplo",
      "Figura 2a. Corte del área",
      "Organigrama del organismo",
      "Gráfico: evolución del canon",
      "Planilla 1. Valores",
      "Vista general del área",
      "Vista en planta",
      "Corte transversal",
      "Plano del yacimiento (escala 1:2.000)",
      "Plano general del yacimiento, escala 1:2.000",
      "Mapa del área solicitada (Esc. 1:50.000)",
      "Tabla de coordenadas (unidad: metros)",
    ].map((caption) => [es, esRest, caption] as const),
    ...[
      "图1-1 矿区范围图",
      "续表1",
      "表1（续）",
      "单位：万元",
      "注1：以上金额均为人民币",
      "图例：1—露天采场",
      "图例",
      "图例说明：",
      "附图：矿区范围图",
      "附图 示例矿区地形地质图",
      "附图 示例矿区地形地质图（1:5000）",
      "附图 示例矿区范围图，比例尺1:2000",
      "附图 示例矿区范围图（1∶2000）",
      "附图 示例矿区范围图（比例尺一比二千）",
      "附图 示例矿区范围图（局部）",
      "附表 示例矿区投资估算表（金额单位：万元，人民币）",
      "矿区范围图（2000国家大地坐标系）",
      "矿区范围示意图",
      "矿区总平面布置图（1:2000）",
      "图7 矿区平面图，单位：米，比例1:500",
      "图6 示例矿区投影图，比例1:2000",
      "表3 占用费标准，单位：元",
      "表3 中央财政示例补助标准",
      "图2 内蒙古示例矿区分布",
      "表4 规模划分标准",
    ].map((caption) => [zh, zhRest, caption] as const),
  ]) {
    const whole = /\p{Script=Han}/u.test(first) ? first + rest : `${first} ${rest}`;
    assert.deepEqual(twiceRead(first, `${caption}\n\n${rest}`), [whole, caption]);
    assert.deepEqual(twiceRead(`${first}\n\n${caption}`, rest), [whole, caption]);
  }
  // The same words may be the rest of the sentence, and a heading above a picture is no half of one.
  for (const [first, rest] of [
    [`${es} indicada en la`, "tabla 2 del presente, conforme a los valores que se detallan en ella."],
    ["Artículo 4°.- Los valores del canon son los que se consignan en la", "Tabla 2 del Anexo I, que se actualizará cada año."],
    ["Artículo 4°.- Los valores del canon son los que se consignan en la", "Tabla 2."],
    ["Artículo 4°.- El canon será el que resulte del", "Esquema Tarifario de ejemplo aprobado"],
    ["第四条 采矿权占用费的缴纳标准按照本办法", "表1所列的标准执行，由税务机关征收。"],
    ["第四条 采矿权人应当缴纳占用费，具体标准见", "附表1，由税务机关征收。"],
    ["第四条 采矿权人的开采范围以经批准的", "附图 示例矿区地形地质图所示的范围为准。"],
    ["第四条 采矿权占用费的缴纳标准按照本办法", "表1中国家规定的标准执行"],
    ["第四条 采矿权人应当缴纳占用费，具体标准按照", "附件1中的标准执行，由税务机关征收。"],
    ["第四条 采矿权人应当缴纳占用费，具体标准按照", "附件1和附件2执行，由税务机关征收。"],
    ["第四条 采矿权人应当缴纳占用费，具体标准按照", "附件二标准执行，由税务机关征收。"],
    ["第四条 采矿权人应当在每年3月底前将年度报告", "附件及有关材料报送登记机关备案。"],
    ["第五条 采矿权人应当按照国家规定的", "单位面积标准缴纳占用费，逾期不缴纳的加收滞纳金。"],
    ["第六条 申请人应当向登记机关提交采矿权申请登记书和", "矿区范围图（一式三份）"],
    ["第六条 申请人应当向登记机关提交采矿权申请登记书和", "矿区范围图（比例尺不小于1:2000）"],
    ["第六条 申请人应当向登记机关提交采矿权申请登记书和", "矿区地形地质图（比例尺1:2000，加盖公章）"],
    ["第六条 申请人应当向登记机关提交采矿权申请登记书和", "开采设计平面图（标注拐点坐标）"],
  ] as const)
    assert.equal(twiceRead(first, rest).length, 1, rest);
  assert.equal(twiceRead("Áreas de reserva\n\nMapa 1. Áreas de reserva", "El titular deberá respetarlas.").length, 3);
});
test("the words right behind the number of an article, an annex or a table tell a name from a sentence, alike in every place", () => {
  // The same characters begin both: "中央…" and "中的…", "外商…" and "外的…", "第三方…" and "第三款…".
  const names = `中央财政 中共 中国矿山 中国有色金属 中国土地 中国标准化 中国外商 中华人民共和国 中小型 中小学 中型 中等规模 中级职称 中长期 中期 中外合作
      中心城区 中部地区 中西部地区 中标人 中介机构 中转料场 中止 中断供电 中途停工 中毒窒息 中暑 中深孔 中深层地热能 中厚煤层 中重稀土 中试基地 中段运输
      中间产品 中文版 中英文 中药材 中医药 中学 中选人 中低品位 中低放 中高级 中高风险 中卫市 中牟县 中原 中方人员 中水回用 中亚 中美 中游 中标明细 中国家用电器 中铁示例公司
      和丰矿区 后补助项目 后加工企业 是非认定 所有权 所有制
      所得税 所属矿山 规划 规模 规范化 规章 规则 规程 规格 规费 至少 至迟 及时 及早 和田地区 和平矿区 和谐矿区 和解 和顺县 和县 内蒙古 内部 内河 内陆
      内资 外商 外资 外籍 外汇 外包 外贸 外部 外国 上市公司 上海市 上半年 上年度 上游 上报材料 上岗 下游 下半年 下放事项 下井人员 下达资金 下属单位 列车
      第三方 第一批 第二类 第三项目部 前置 前期 后续 后备 项目 款项 款物`
      .split(/\s+/u)
      .map((beginning) => `${beginning}示例办法`),
    // Where a mistake costs an article or an annex, these are names as well: "为准确掌握…", though "…以附件1为准。"
    seldom = `为准确掌握 除外商投资 以外购矿石 以及时公开 与其他矿区 与第三方合作 至2030年 内容安全 内有采空区 规定动作 前半年 和溪镇 第八条第二款实施
      内容不完整申请处理 内容一致性审查 内容执行情况评估 内容执行期限不明的 内容如下列情形的 内增加值核算 除外情形 除外各项费用 以外条件相同的
      之前各级机关核发的许可证 之后各年度的费用 是对环境有重大影响的项目`
      .split(/\s+/u)
      .map((beginning) => `${beginning}示例办法`),
    sentences = `中的坐标 中有关标准 中无规定的 中未列明的 中所列矿种 中列明的 中规定的 中部分矿种 中部门规定的 中国家规定的 中国务院规定的 中标准不一致的
      中标注的 中标明的 中各矿种 中其他矿种 中“矿山”一词 中关于矿种的 规定的标准 规定标准 及第八条 及附件3 至附件3 和第八条 和附件3 所列标准 所规定的
      所附图件 的标准 第二款 第二条规定的 内的数据 内容 内所列矿种 中增加的内容 中应当载明的 中将“省级”修改为“市级” 中（一）项 和国家有关规定 前半段
      后附的清单 以外的矿种 以及附件2 为准， 除外， 情形之一的 之规定 之后增加一条
      末尾增加一款 和第八、九条 和附则 以外其他情形 情形之一， 内容执行， 至三所列标准 第三栏所列标准 和营业执照复印件 是指示例矿种
      和法人证书复印件 和授权委托书原件 有关规定的， 之后各条 以外各条 以外情形的 是对前款的补充， 内增加的内容`.split(/\s+/u),
    // Said of an annex these are no name, of an article they can be what it says.
    ofAnnex = "内容与原件一致 内容与正本一致 内容不完整的 内有关数据 第二条第一款限定的 第三条限定的 第八条第二款 第三栏第2行所列标准".split(" "),
    // A name, or an article, can begin like these too. Where that would cost it its articles they are taken for one.
    likely = `中等级划分 中期限届满的 中转让的 中小于十吨的 中共有五处 中试点矿山 中文字部分 中外商投资的 中矿区范围 中企业名单 列明的矿种 列入的企业
      由示例机关制定 外的矿种 是各矿种的标准 上的签字 上标注的范围 上述内容 下的说明 下列矿山 第三栏`.split(/\s+/u);
  const keys = (...lines: string[]) => splitProvisions(lines, { language: "zh-CN" }).provisions.map(({ key }) => key);
  const isArticle = (words: string) => keys("第二条 示例甲。", `第三条${words}由示例机关负责。`, "第四条 示例乙。").includes("3"),
    beginsAnnex = (line: string) => keys("第一条 示例甲。", line, "第一条 示例乙。").length === 2,
    goesOver = (above: string, line: string) => texts(joinReadings(pages(above, line), pages(above, line))).length === 1,
    isInBody = (line: string) => spokenAnnexes([{ text: line }, { text: "第一条 示例资金实行专户管理，专款专用。" }], "zh-CN").inBody.length === 1;
  const numbered = ["附件1", "附件1 ", "附件1：", "附件一", "附件一 "];
  for (const [place, isRight, words] of [
    ["an article", (name) => isArticle(name), [...names, ...seldom.filter((name) => !/^(?:规定|第)/u.test(name))]],
    ["the first article of an annex", (name) => [...numbered, "附件 ", "附件："].every((word) => beginsAnnex(word + name)), [...names, ...seldom]],
    [
      "the top of a page",
      (name) =>
        !numbered.some((word) =>
          ["示例省财政厅 2027年6月18日", "局长 示例", "局长 张和", "起草人：李平、张和", "本表由企业填写"].some((above) => goesOver(above, word + name)),
        ),
      [...names, ...seldom],
    ],
    ["an annex printed below", (name) => ["附件1", "附件1 ", "附件1："].every((word) => isInBody(word + name)), names],
    ["a table", (name) => ["表1", "表1 ", "图2 "].every((word) => isCaption(word + name)), names],
    ["no article", (words) => !isArticle(words), sentences.filter((one) => one !== "内容")],
    ["still an article", (words) => isArticle(words), ofAnnex.filter((one) => one.startsWith("内容"))],
    ["no annex", (words) => !["附件1", "附件一", "附件"].some((word) => beginsAnnex(word + words)), [...sentences, ...ofAnnex]],
    ["the rest of a page", (words) => ["附件1", "附件一"].every((word) => goesOver("收费按照", word + words)), [...sentences, ...likely]],
    ["the rest of a page behind any word", (words) => ["附件1", "附件一"].every((word) => goesOver("收费标准低于", word + words)), [...sentences, ...ofAnnex]],
    ["no annex printed below", (words) => !isInBody(`附件1${words}`), [...sentences, ...likely]],
    ["no table", (words) => !["表1", "图2 "].some((word) => isCaption(word + words)), [...sentences, ...likely]],
  ] as [string, (words: string) => boolean, string[]][])
    assert.deepEqual(
      words.filter((one) => !isRight(one)),
      [],
      place,
    );
});

test("a page that broke off or that the two readings do not agree on is not used, and is named", () => {
  const words = "某某省自然资源厅决定对试验区内的探矿权实行统一登记，具体办法另行公布。";
  const cut: RecognisedPage = { index: 1, text: "第二条 本", finish_reason: "length" };
  const read = joinReadings([...pages(words), cut], [...pages(words), cut]);
  assert.deepEqual([texts(read), read.unread], [[words], [{ page: 2, why: "cut_off" }]]);
  const strange = joinReadings(pages(words), pages("完全不同的另一段文字，说的是别的事情，与上一段没有任何相同之处，长度也差不多。"));
  assert.deepEqual([strange.blocks, strange.unread], [[], [{ page: 1, why: "unreliable" }]]);
  const map = joinReadings(pages("附图一"), pages(area("image", "0, 0, 1000, 700")));
  assert.deepEqual(map.unread, [{ page: 1, why: "picture" }]);
});

test("text taken out of a Word file is certain; its printed pages are used where they show numbers Word only draws", () => {
  const body = ["为了规范试验矿山的安全管理，制定本办法。", "试验矿山应当每年检查两次，费用不超过5万元。", "本办法由某某局解释。"];
  const direct = pages(body.join("\n"));
  const same = joinReadings(direct, pages(`${body[0]}\n\n${body[1]}`, body[2]!), true);
  assert.deepEqual(
    same.blocks,
    body.map((text) => ({ page: 1, text })),
  );
  const numbered = joinReadings(direct, pages(`第一条 ${body[0]}\n\n第二条 ${body[1]!.replace("5", "8")}`, `第三条 ${body[2]}`), true);
  // The misread digit gives way to the file's own; only the numbers of the clauses come from the picture.
  assert.deepEqual(
    numbered.blocks.map((block) => [block.text, block.unsure ?? [], block.recognised]),
    body.map((text, i) => [`第${"一二三"[i]}条 ${text}`, [], true]),
  );
});

test("a file is what its bytes say, whatever the server calls it", () => {
  const utf16 = (name: string) => Buffer.from(name, "utf16le");
  const ole = (stream: string) => Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(100), utf16(stream)]);
  const zip = (entry: string) => Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(26), Buffer.from(entry)]);
  const cases: [Buffer, string | null, string][] = [
    [Buffer.from("%PDF-1.7"), "text/html", "pdf"],
    [Buffer.from("ffd8ffe000104a464946", "hex"), "application/octet-stream", "image"],
    [ole("WordDocument"), "application/pdf", "word"],
    [ole("Workbook"), null, "sheet"],
    [zip("word/document.xml"), null, "word"],
    [zip("xl/workbook.xml"), null, "sheet"],
    [zip("readme.txt"), "application/zip", "archive"],
    [Buffer.from("<!DOCTYPE html><html></html>"), null, "page"],
    [Buffer.from("texto"), "text/html; charset=utf-8", "page"],
    [Buffer.from("texto"), "text/plain", "unknown"],
  ];
  for (const [body, mediaType, kind] of cases) assert.equal(fileKind(body, mediaType), kind);
});

/** A line of text on a page of 600 × 800 points; `right` stretches it to the margin, as a line that was wrapped. */
const line = (text: string, y: number, { x = 60, size = 11, right }: { x?: number; size?: number; right?: number } = {}): Run => ({
  text,
  x,
  y,
  width: right ? right - x : text.length * size * 0.5,
  size,
});
const sheet = (page: number, runs: Run[], rules: Rule[] = []): LayoutPage => ({ page, width: 600, height: 800, runs, rules });

test("lines of a PDF become paragraphs: clauses begin anew, divided words are whole again, running heads and page numbers go", () => {
  const blocks = layoutBlocks(
    [
      [
        line("ARTÍCULO 1°.- La empresa presentará el informe técnico-", 100, { right: 540 }),
        line("económico y el plan de explo-", 114, { right: 540 }),
        line("ración dentro de los treinta días de", 128, { right: 540 }),
      ],
      [line("notificada.", 100), line("ARTÍCULO 2°.- El canon es de $ 1.500", 114, { right: 540 }), line("por hectárea.", 128)],
      [line("ARTÍCULO 3°.- Comuníquese el informe técnico-económico.", 100)],
    ].map((text, i) => sheet(i + 1, [line("BOLETÍN DE EJEMPLO", 40), ...text, line(String(i + 7), 770, { x: 300 })])),
  );
  assert.deepEqual(blocks, [
    { page: 1, text: "BOLETÍN DE EJEMPLO" },
    { page: 1, text: "ARTÍCULO 1°.- La empresa presentará el informe técnico-económico y el plan de exploración dentro de los treinta días de notificada." },
    { page: 2, text: "ARTÍCULO 2°.- El canon es de $ 1.500 por hectárea." },
    { page: 3, text: "ARTÍCULO 3°.- Comuníquese el informe técnico-económico." },
  ]);
});

test("below a signature and a date the title of an annex begins a paragraph, wherever on the page these stand", () => {
  const written = (words: string, y: number, { x = 60, right }: { x?: number; right?: number } = {}): Run => {
    const width = [...words].reduce((sum, one) => sum + (/[\p{Script=Han}，。：]/u.test(one) ? 11 : 5.5), 0);
    return { ...line(words, y, { right }), x: right ? right - width : x, width };
  };
  for (const [signed, title, first] of [
    [["示例省自然资源厅", "2027年6月18日"], ["附件1 示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["示例省自然资源厅", "2027年6月18日"], ["附件：示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["示例省自然资源厅", "2027年6月18日"], ["附件一", "中深层示例资源管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["2027年6月18日"], ["附件1", "示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["Salta, 18 de junio de 2027"], ["ANEXO I", "REGLAMENTO DE CANTERAS"], "ARTÍCULO 1°.- El presente rige en toda la Provincia de ejemplo."],
    [["Salta, 18 de junio de 2027"], ["ANEXO I - REGLAMENTO DE CANTERAS"], "ARTÍCULO 1°.- El presente rige en toda la Provincia de ejemplo."],
    [["示例省自然资源厅"], ["附件1 示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["（此件公开发布）"], ["附件1 示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["示例省自然资源厅办公室 2027年6月18日印发"], ["附件1 示例采矿权管理办法"], "第一条 本办法适用于示例省行政区域。"],
    [["Lic. Ana Ruiz"], ["ANEXO I", "REGLAMENTO DE CANTERAS"], "ARTÍCULO 1°.- El presente rige en toda la Provincia de ejemplo."],
  ] as const)
    for (const inMiddle of [false, true])
      for (const isWide of [false, true]) {
        let y = 100;
        const next = () => (y += 16),
          main = /^第/u.test(first) ? "第二条 本规定自公布之日起施行。" : "ARTÍCULO 2°.- La presente entrará en vigencia el día de su publicación.",
          long = /^第/u.test(first)
            ? "第一条 县级以上人民政府自然资源主管部门负责本行政区域内的示例监督管理工作和检查。"
            : `ARTÍCULO 1°.- ${"Apruébase el reglamento de ejemplo. ".repeat(2)}`,
          runs = [
            ...(isWide ? [written(long, next(), { x: 82 })] : []),
            written(main, next(), { x: 82 }),
            ...signed.map((words) => written(words, next(), { right: 540 })),
            ...title.map((words, n) => written(words, next(), { x: inMiddle && n ? 230 : 60 })),
            written(first, next(), { x: 82 }),
          ];
        const read = layoutBlocks([sheet(1, runs)]).map(({ text }) => text);
        assert.ok(read.includes(title[0]), `${title[0]}: ${read.join(" | ")}`);
        if (isWide || inMiddle || title.length === 1) assert.ok(read.includes(first), `${first}: ${read.join(" | ")}`);
      }
});

test("the title of a chapter or an annex is over where its first article begins, and a form is over above the next annex", () => {
  const written = (words: string, y: number, x: number | "right" | "middle" = 60): Run => {
    const width = [...words].reduce((sum, one) => sum + (/[\p{Script=Han}，。：、《》（）]/u.test(one) ? 14 : 7), 0);
    return { text: words, x: x === "right" ? 540 - width : x === "middle" ? 300 - width / 2 : x, y, width, size: 14 };
  };
  const full = "第七条 采矿权人应当按照规定缴纳占用费，并在每年三月底前向示例机关报告上一年度的产量。";
  for (const [title, first] of [
    ["第三章 示例资源出让收益的征收、管理和使用", "第八条 采矿权人应当在三十日内缴纳示例费用。"],
    ["第三章 示例资源出让收益的征收、管理和使用", "第八条采矿权人应当在三十日内缴纳示例费用。"],
    ["第四章 示例资源储量年度报告的编制和报送", "第八条以外购矿石为原料的，应当在三十日内报告。"],
    ["附件1《示例省矿产资源勘查开采管理办法》", "第一条 为了规范示例登记工作，制定本办法。"],
    ["附件1《示例省矿产资源勘查开采管理办法》", "第一条为了规范示例登记工作，制定本办法。"],
  ] as const) {
    const lines = [written(full.slice(0, 32), 100, 88), written(full.slice(32), 124), written(title, 148, "middle"), written(first, 172, 88)];
    assert.deepEqual(
      layoutBlocks([sheet(1, [{ ...lines[0]!, width: 452 }, ...lines.slice(1)])])
        .map(({ text }) => text)
        .slice(1),
      [title, first],
    );
  }
  // In a narrow column a title fills its line as well.
  const narrow = (words: string, y: number, x: number): Run => ({ text: words, x, y, width: words.length * 5, size: 10 });
  assert.deepEqual(
    layoutBlocks([
      sheet(1, [
        narrow("ARTÍCULO 4°.- El plazo es de 2 años.", 100, 60),
        narrow("CAPÍTULO III", 114, 120),
        narrow("OBLIGACIONES DEL TITULAR", 128, 90),
        narrow("ARTÍCULO 5°.- a) Presentar el informe;", 142, 60),
      ]),
    ]).map(({ text }) => text),
    ["ARTÍCULO 4°.- El plazo es de 2 años.", "CAPÍTULO III", "OBLIGACIONES DEL TITULAR", "ARTÍCULO 5°.- a) Presentar el informe;"],
  );
  // Those who sign together fill more than half of the line.
  for (const below of ["（此件公开发布）", "联系人：李平", "示例省采矿权管理办法"]) {
    const signed = "示例省自然资源厅 示例省发展和改革委员会 示例省财政厅";
    assert.deepEqual(
      layoutBlocks([sheet(1, [written("第七条 本办法自公布之日起施行。", 100, 88), written(signed, 124, "right"), written(below, 148)])]).map(
        ({ text }) => text,
      ),
      ["第七条 本办法自公布之日起施行。", signed, below],
    );
  }
  for (const last of ["本表由采矿权人如实填写", "请于每年三月底前报送", "起草人：李平、张和", "新旧条文对照"]) {
    const read = pages(`第一条 示例甲。\n\n第二条 示例乙。\n\n${last}`, "附件1 示例省采矿权管理细则\n\n第一条 示例丙。\n\n第二条 示例丁。");
    assert.deepEqual(
      splitProvisions(texts(joinReadings(read, read)), { language: "zh-CN" }).provisions.map(({ key }) => key),
      ["1", "2", "附件-1/1", "附件-1/2"],
      last,
    );
  }
});

test("a wrapped line that begins with an annex or an article goes on with the sentence that names it, but for an article that is given there", () => {
  for (const [first, indent, rest, x] of [
    ["第五条 矿山企业应当在规定期限内向所在地县级自然资源主管部门如实填写", 22, "附件1申请表并报送相关材料。"],
    ["第五条 采矿权人缴纳占用费的标准和减免条件由省级财政主管部门参照", 22, "第八条规定的条件另行制定。"],
    ["第五条 有前款行为的，由县级以上自然资源主管部门责令限期改正，逾期不改正的依照", 22, "第六条 处以罚款。"],
    ["第五条 采矿权人缴纳占用费的标准和减免条件由省级财政主管部门参照本办法", 22, "第八条 有关条件另行制定。"],
    ["注：示例处罚幅度由县级以上自然资源主管部门根据情节", 66, "轻重确定。"],
    ["ARTÍCULO 2°.- El incumplimiento se sanciona con la multa que para cada caso establece el", 0, "Artículo 3°.- de la Ley N° 1.234."],
    ["ARTÍCULO 5°.- Sustitúyese por el siguiente texto lo dispuesto en el Capítulo II y en el", 0, "ARTÍCULO 12: “El canon será anual.”"],
    ["附件：1.示例省矿产资源勘查开采监督管理实施细则和示例州砂石资源管理", 22, "办法（试行）", 115],
    ["ARTÍCULO 5°.- Apruébase para todas las explotaciones de la Provincia el texto que como", 35, "ANEXO I “Reglamento de Canteras” integra la presente."],
    ["ARTÍCULO 5°.- Los titulares de permisos vigentes presentarán el informe que establece el", 57, "Artículo 8° de la Ley N° 1.234."],
  ] as const)
    assert.deepEqual(
      layoutBlocks([sheet(1, [line(first, 100, { x: 60 + indent, right: 540 }), line(rest, 116, x ? { x } : {})])]).map(({ text }) => text),
      [/^[第附注]/u.test(first) ? first + rest : `${first} ${rest}`],
    );
  const title = "ANEXO I REGLAMENTO DE CANTERAS",
    article = "ARTÍCULO 1°.- El presente rige en toda la Provincia de ejemplo.";
  assert.deepEqual(
    layoutBlocks([sheet(1, [line("ARTÍCULO 2°.- Comuníquese y archívese.", 100), line(title, 116)]), sheet(2, [line(article, 100)])]).map(({ text }) => text),
    ["ARTÍCULO 2°.- Comuníquese y archívese.", title, article],
  );
  // The first article under a title that fills its line is not the rest of that title.
  assert.deepEqual(
    layoutBlocks([
      sheet(1, [line("附件1：示例省矿产资源勘查开采监督管理办法", 100, { right: 540 }), line("第一条 本办法适用于示例省行政区域。", 116, { x: 82 })]),
    ]).map(({ text }) => text),
    ["附件1：示例省矿产资源勘查开采监督管理办法", "第一条 本办法适用于示例省行政区域。"],
  );
});

test("only what repeats word for word or counts the pages is left out, however alike the lines at the edge look", () => {
  const read = (tops: string[], bottoms: string[] = [], texts: string[] = []) =>
    layoutBlocks(
      tops.map((top, i) =>
        sheet(i + 1, [
          line(top, 60),
          line(texts[i] ?? `Texto de la página ${"abcdef"[i]}.`, 300),
          ...(bottoms[i] === undefined ? [] : [line(bottoms[i], 770, { x: 250 })]),
        ]),
      ),
    ).map((block) => block.text);
  for (const tops of [
    ["Anexo 1", "Anexo 2", "Anexo 3", "Anexo 4"],
    ["第1条 甲", "第2条 甲", "第3条 甲", "第4条 甲"],
    ["Canon: $ 1", "Canon: $ 2", "Canon: $ 3", "Canon: $ 4"],
    ["Total 1.500", "Total 2.300", "Total 900.100", "Total 7.000"],
    ["Canon 2027", "Canon 2028", "Canon 2029", "Canon 2030"],
    ["Zona 1", "Zona 2", "Zona 3", "Zona 4"],
    ["Vence el 31 de marzo de 2027", "Vence el 31 de marzo de 2028", "Vence el 31 de marzo de 2029", "Vence el 31 de marzo de 2030"],
  ])
    assert.deepEqual(
      read(tops).filter((text) => !text.startsWith("Texto")),
      tops,
    );
  // The first row of a table that goes on from page to page: its label and its number stand apart.
  for (const [label, values] of [
    ["Canon", ["2027", "2028", "2029", "2030"]],
    ["Zona", ["1", "2", "3", "4"]],
    ["ANEXO", ["I", "II", "III", "IV"]],
    ["缴纳年度", ["2027", "2028", "2029", "2030"]],
  ] as const) {
    const drawn = layoutBlocks(
      values.map((value, i) =>
        sheet(i + 1, [line(label, 60), line(value, 60, { x: 320 }), line("Categoría primera", 80), line(`$ ${i + 1}.500`, 80, { x: 320 })]),
      ),
    ).map((block) => block.text);
    for (const value of values)
      assert.ok(
        drawn.some((text) => text.replace(/\s+/gu, " ") === `${label} ${value}`),
        `${label} ${value}`,
      );
  }
  // The number of the file is said once, the count of the pages not at all.
  assert.deepEqual(
    read(["IF-2027-9-APN Página 1 de 4", "IF-2027-9-APN Página 2 de 4", "IF-2027-9-APN Página 3 de 4", "IF-2027-9-APN Página 4 de 4"]).length,
    5,
  );
  // A lone numeral counts the pages at their foot; at the head of a page it is as likely the number of an annex.
  assert.deepEqual(read(Array(4).fill("Digesto de ejemplo"), ["I", "II", "III", "IV"]).length, 5);
  assert.deepEqual(read(["I", "II", "III", "IV"]).length, 8);
  assert.deepEqual(read(["II", "Uno.", "Dos.", "Tres."])[0], "II");
  // Said once, and never in the middle of a sentence that goes on over the page.
  assert.deepEqual(
    read(["Portada.", ...Array(3).fill("ANEXO ÚNICO")], Array(4).fill("Casa de Gobierno"), ["El plazo es de", "diez días.", "Fin.", "Nada más."]),
    ["Portada.", "El plazo es de diez días.", "ANEXO ÚNICO", "Fin.", "Nada más.", "Casa de Gobierno"],
  );
});
test("columns that a page draws row by row are read one after the other, a table without rules row by row", () => {
  const left = [
    "ARTÍCULO 1°.- Fíjase el canon",
    "minero anual en la suma que",
    "determine la autoridad de",
    "aplicación de cada provincia,",
    "según la superficie de cada",
    "pertenencia y el mineral que",
    "se declare en la solicitud del",
    "titular, sin excepción.",
  ];
  const right = [
    "ARTÍCULO 2°.- El pago vence el",
    "31 de marzo de cada año y se",
    "acredita ante la escribanía de",
    "minas dentro de los diez días",
    "hábiles siguientes, bajo pena",
    "de caducidad del derecho que",
    "se hubiera otorgado por la",
    "autoridad minera provincial.",
  ];
  const rows = left.flatMap((text, i) => [line(text, 120 + 14 * i, { right: 280 }), line(right[i]!, 120 + 14 * i, { x: 320, right: 540 })]);
  assert.deepEqual(
    layoutBlocks([sheet(1, [line("RESOLUCIÓN DE EJEMPLO SOBRE EL CANON MINERO DE LA PROVINCIA PARA EL AÑO", 90, { right: 540 }), ...rows])]).map(
      ({ text }) => text,
    ),
    ["RESOLUCIÓN DE EJEMPLO SOBRE EL CANON MINERO DE LA PROVINCIA PARA EL AÑO", left.join(" "), right.join(" ")],
  );
  const table = Array.from({ length: 9 }, (_, i) => [
    line(`Mineral ${i + 1}`, 120 + 14 * i, { right: 140 }),
    line(`$ ${i + 1}.500`, 120 + 14 * i, { x: 320, right: 360 }),
  ]).flat();
  assert.ok(layoutBlocks([sheet(1, table)]).some(({ text }) => text === "Mineral 3\t$ 3.500"));
  // Two short columns of clauses: a few of them begin side by side by chance.
  const clauses = [
      "ARTÍCULO 2°.- Los titulares deberán",
      "presentar ante la autoridad minera:",
      "a) El plan de inversiones firmado por",
      "un profesional matriculado;",
      "b) La declaración de los trabajos ya",
      "realizados durante el año anterior;",
      "c) El comprobante del pago del canon",
      "correspondiente a cada pertenencia.",
      "La autoridad de aplicación controlará",
      "la documentación y podrá pedir otra",
      "cuando la presentada no alcance.",
    ],
    beside = [
      "No se computarán a tal fin las tasas",
      "que el titular pague a la provincia.",
      "ARTÍCULO 3°.- El plazo del artículo",
      "anterior es improrrogable y corre en",
      "días hábiles administrativos.",
      "ARTÍCULO 4°.- La falta de pago será",
      "sancionada con la caducidad de la",
      "concesión, previa intimación.",
      "ARTÍCULO 5°.- La presente norma rige",
      "desde el día de su publicación.",
      "ARTÍCULO 6°.- Comuníquese.",
    ];
  const drawn = layoutBlocks([
    sheet(
      1,
      clauses.flatMap((text, i) => [line(text, 90 + 12 * i, { x: 50 }), line(beside[i]!, 90 + 12 * i, { x: 289 })]),
    ),
  ]);
  assert.equal(drawn.map(({ text }) => text).join(" "), [...clauses, ...beside].join(" "));
});
test("a table without rules keeps every fine with what it is for, however long its cells", () => {
  const fines = [
    ["Falta de informe anual de producción", "Multa de 10 UVA por hectárea"],
    ["Falta de pago del canon anual", "Multa de 25 UVA por hectárea"],
    ["Trabajos sin declaración ambiental", "Multa de 90 UVA por hectárea"],
    ["Ocupación de área no concedida", "Multa de 70 UVA por hectárea"],
    ["Obstrucción de una inspección", "Multa de 40 UVA por hectárea"],
    ["Falta de cerco en labores viejas", "Multa de 15 UVA por hectárea"],
    ["Venta sin guía de tránsito minero", "Multa de 60 UVA por hectárea"],
    ["Datos falsos en la solicitud", "Multa de 80 UVA por hectárea"],
    ["Abandono sin plan de cierre", "Multa de 99 UVA por hectárea"],
  ];
  const drawn = (rows: string[][], at: number[]) =>
    layoutBlocks([
      sheet(
        1,
        rows.flatMap((row, i) => row.map((text, k) => line(text, 100 + 16 * i, { x: at[k]!, size: 10 }))),
      ),
    ]).map(({ text }) => text);
  assert.deepEqual(
    drawn(fines, [60, 330]),
    fines.map((row) => row.join("\t")),
  );
  // A fine that begins with its figure begins like the rest of a line; the offence beside it begins anew each time.
  const figures = fines.map(([what, fine]) => [what!, fine!.replace("Multa de ", "")]);
  assert.deepEqual(
    drawn(figures, [60, 330]),
    figures.map((row) => row.join("\t")),
  );
  const three = fines.map((row, i) => [`Clase ${i + 1}`, ...row]);
  assert.deepEqual(
    drawn(three, [60, 130, 370]),
    three.map((row) => row.join("\t")),
  );
});
test("a table without rules whose rows are counted keeps every fine with what it is for", () => {
  const rows = [
    ["N°", "Infracción", "Multa"],
    ["1", "Falta de presentación del informe", "50 a 200 UMA, según la gravedad"],
    ["", "anual de producción", "de la falta"],
    ["2", "Inicio de trabajos sin la", "500 UMA y clausura preventiva"],
    ["", "declaración de impacto ambiental", "del establecimiento"],
    ["3", "Ocupación de un área que no", "300 UMA por cada hectárea"],
    ["", "le fue concedida", "ocupada sin título"],
    ["4", "Transporte de mineral sin la", "2% del valor boca de mina"],
    ["", "guía correspondiente", "del mineral transportado"],
  ];
  const drawn = layoutBlocks([
    sheet(
      1,
      rows.flatMap((cells, i) => cells.flatMap((text, k) => (text ? [line(text, 100 + 14 * i, { x: [50, 80, 330][k]!, size: 10 })] : []))),
    ),
  ]);
  assert.deepEqual(
    drawn.map(({ text }) => text),
    rows.map((cells) => cells.filter(Boolean).join("\t")),
  );
});
test("a page of thousands of lines is read in a moment", () => {
  const runs = Array.from({ length: 2_500 }, (_, i) => line(`Punto ${i} de la lista de coordenadas`, 40 + i * 0.29, { x: 60 + (i % 5) * 100, size: 4 }));
  const start = performance.now();
  layoutBlocks([sheet(1, runs)]);
  assert.ok(performance.now() - start < 5_000);
});
test("a ruled table keeps every amount in its row", () => {
  const across = [100, 130, 170].map((y) => ({ x0: 60, x1: 540, y0: y, y1: y })),
    down = [60, 300, 540].map((x) => ({ x0: x, x1: x, y0: 100, y1: 170 }));
  const runs = [
    line("Concepto", 115, { x: 70 }),
    line("Monto", 115, { x: 310 }),
    line("Canon minero de", 145, { x: 70 }),
    line("exploración", 157, { x: 70 }),
    line("$ 1.500", 145, { x: 310 }),
    line("Total de la tabla", 200),
  ];
  const [table, after] = layoutBlocks([sheet(1, runs, [...across, ...down])]);
  assert.equal(table!.text, "Concepto\tMonto\nCanon minero de exploración\t$ 1.500");
  assert.equal(cheerio.load(table!.html!).root().text(), table!.text);
  assert.equal(after!.text, "Total de la tabla");
});

const page = (html: string, omit?: string) => {
  const $ = cheerio.load(html);
  return readPage($, $("#body")[0]!, { url: "https://gazette.invalid/x/", ...(omit ? { omit } : {}) });
};
test("the body of a page: bare words, nested styling and empty lines become paragraphs, a table and a list stay whole", () => {
  const read = page(
    `<div id="body">Texto suelto <b>con <i>estilo</i></b> y cierre.<div><span>Primera línea<br>segunda línea</span><br><br>Párrafo aparte.</div>
    <table><tr><td>Mineral</td><td>Tasa</td></tr><tr><td>Litio</td><td>3%</td></tr></table>
    <ol start="3"><li>Tercero</li><li>Cuarto</li></ol><script>x()</script><div class="related">Otras noticias</div><p>&nbsp;</p></div>`,
    ".related",
  );
  assert.deepEqual(texts(read), [
    "Texto suelto con estilo y cierre.",
    "Primera línea\nsegunda línea",
    "Párrafo aparte.",
    "Mineral\tTasa\nLitio\t3%",
    "Tercero\nCuarto",
  ]);
  assert.match(read.blocks[4]!.html, /^<ol start="3">/u);
  assert.deepEqual(read.gaps, []);
  // The text is exactly the text of the markup, so a quote found in one is found in the other.
  for (const block of read.blocks) assert.equal(cheerio.load(block.html).root().text(), block.text);
  assert.match(page('<div id="body"><p>Norma</p><iframe src="/anexo"></iframe></div>').gaps.join(), /没有读到/u);
});

test("a page nested hundreds of elements deep is read in a moment", () => {
  const depth = 800,
    $ = cheerio.load(`<main>${"<div><p>Uno</p><p>Dos</p><p>Tres</p>".repeat(depth)}cuatro${"</div>".repeat(depth)}</main>`),
    started = performance.now();
  const read = readPage($, $("main")[0]!, { url: "https://source.invalid/" });
  assert.deepEqual([read.blocks.length, read.blocks.at(-1)?.text, read.gaps], [3 * depth + 1, "cuatro", []]);
  assert.ok(performance.now() - started < 2_000);
});
test("a picture is asked about unless it says itself that it is an icon, a button or a spacer", () => {
  const carries = (tag: string) => {
    const $ = cheerio.load(tag);
    return carriesWords($("img")[0]!);
  };
  for (const tag of [
    '<img src="/file/upload/2026/a1.jpg">',
    '<img src="/imagenes/getImagen/2026/8394_fmt.jpg">',
    '<img src="./W020260922.png" width="600">',
    '<img src="/download/2026/scan.png">',
  ])
    assert.equal(carries(tag), true, tag);
  for (const tag of [
    '<img src="/icons/a.gif">',
    '<img src="/default/images/icon16/a.gif">',
    '<img src="/images/xls.gif">',
    '<img src="../images/pdf_download.png">',
    '<img src="/images/logo.png">',
    '<img src="/a/x9.png" width="16">',
    '<img src="/a/x9.png" style="height: 24px">',
    '<a href="/files/annex.pdf"><img src="/a/x9.png"></a>',
  ])
    assert.equal(carries(tag), false, tag);
  const read = page('<div id="body"><p>Texto<img src="/a/scan.jpg"><img src="/a/scan.jpg"><img src="data:image/png;base64,AAAA"></p></div>');
  assert.deepEqual([read.pictures, read.lostPictures, read.gaps], [["https://gazette.invalid/a/scan.jpg"], 1, []]);
});

test("an annex is the document's own, another document's or neither, by the words around it", () => {
  for (const [language, blocks, own, inBody, unplaced] of [
    ["zh-CN", ["现将《示例办法》印发给你们，见附件1。", "附件：1. 示例办法", "2. 申请表.docx", "某某厅"], ["附件1 示例办法", "附件2 申请表"], [], []],
    ["zh-CN", ["附件：1.评价指标 2.信息表"], ["附件1 评价指标", "附件2 信息表"], [], []],
    ["zh-CN", ["附件：标准文本"], ["标准文本"], [], []],
    ["zh-CN", ["按照《甲细目》《乙细目》（附件1、2）规定的范围汇交，格式见附件四。"], ["附件1", "附件2", "附件3", "附件4"], [], []],
    ["zh-CN", ["《别的办法》附件3、公告2027年第5号附件4和某发〔2027〕1号）附件5同时废止。"], [], [], []],
    ["zh-CN", ["申请表及附件应当齐全。", "附件2027年度计划另行印发。"], [], [], []],
    ["zh-CN", ["附件", "示例表格", "申请人应当填写名称、代码、联系人和电话。"], [], [""], []],
    ["zh-CN", ["附件1中央财政示例资金管理办法", "第一条 示例资金实行专户管理，专款专用。"], [], ["1"], []],
    ["zh-CN", ["附件1 规划编制办法", "第一条 规划由示例机关编制，每五年修订一次。"], [], ["1"], []],
    ["zh-CN", ["附件1中的坐标以批复为准", "第一条 示例资金实行专户管理，专款专用。"], ["附件1"], [], []],
    // A heading with nothing under it but its title, a date, an office or a note is not the annex.
    ["zh-CN", ["附件", "示例表格"], ["示例表格"], [], []],
    ["zh-CN", ["收费标准见附件1，名单见附件2。", "附件1", "附件2", "2027年3月1日"], ["附件1", "附件2"], [], []],
    [
      "zh-CN",
      ["附件1：申请表", "附件2：收费标准", "（此件公开发布。联系人：矿业权管理处，联系电话：010-00000000，传真同号）"],
      ["附件1 申请表", "附件2 收费标准"],
      [],
      [],
    ],
    [
      "zh-CN",
      ["附件2：收费标准", "某某省自然资源厅", "相关链接：", "某某厅负责人解读《关于某某工作的通知》全文和有关背景情况介绍"],
      ["附件1", "附件2 收费标准"],
      [],
      [],
    ],
    ["zh-CN", ["附：1.收费标准", "2.申请表", "某某厅"], ["附件1 收费标准", "附件2 申请表"], [], []],
    ["zh-CN", ["附：收费标准"], ["收费标准"], [], []],
    // What ends with a colon introduces the words that follow: this annex stands in the text.
    ["zh-CN", ["附：", "1.关于第9项的调整内容：", "原为“五年一次”，现为“三年一次”。", "2.关于第10项的调整内容：", "删去第二款。"], [], [""], []],
    ["zh-CN", ["附：第9项调整后的内容：", "示例事项由示例机关办理，办理期限二十日。"], [], [""], []],
    ["zh-CN", ["附件 :", "· 1. 成果细目.docx", "· 2. 原始细目.docx"], ["附件1 成果细目", "附件2 原始细目"], [], []],
    ["zh-CN", ["附件", "1. 示例办法", "2. 申请表"], ["附件1 示例办法", "附件2 申请表"], [], []],
    ["zh-CN", ["技术要求见附件Ⅰ、附件Ⅱ。"], ["附件1", "附件2"], [], []],
    ["zh-CN", ["填报附件1，3月1日前报送，并交申请表及附件3份。"], ["附件1"], [], []],
    // What a decision changes is the annex of the document it amends; what else its sentence names may be too.
    ["zh-CN", ["将《某某办法》附件3中的“5万元”修改为“3万元”，附件4删去。"], [], [], []],
    ["zh-CN", ["将附件1中“收费标准”一栏的“5元”修改为“3元”。", "删去附件2。"], [], [], []],
    ["zh-CN", ["附件2所列事项改为备案管理。"], ["附件1", "附件2"], [], []],
    ["zh-CN", ["依照《某某办法》附件1执行，附件2不再执行，表格见附件3。"], ["附件1", "附件2", "附件3"], [], []],
    ["zh-CN", ["依照《某某办法》附件1执行，附件2不再执行。"], [], [], ["附件2"]],
    ["zh-CN", ["按照某某厅2025年印发的收费办法的附件一中规定的标准执行。", "按照某发〔2027〕1号文件附件3执行。"], [], [], []],
    ["zh-CN", ["收费标准见附表1，矿区范围见附图，分级方法按照附录A执行。"], [], [], ["附表1", "附图", "附录A"]],
    ["zh-CN", ["企业名单附后。", "收到本通知后执行。"], [], [], ["企业名单附后"]],
    ["zh-CN", ["企业名单附后。", "第三批试点企业名单"], [], [], []],
    ["es", ["Apruébase el Anexo I (IF-2027-111-APN) que forma parte integrante de la presente resolución."], ["Anexo I"], [], []],
    ["es", ["Apruébanse los Anexos I (IF-2027-111-APN) y II (IF-2027-222-APN), que integran el presente decreto."], ["Anexo I", "Anexo II"], [], []],
    ["es", ["Los requisitos detallados en el Anexo I de la presente medida."], ["Anexo I"], [], []],
    ["es", ["Las planillas que obran en el Anexo II de la presente resolución."], ["Anexo 1", "Anexo II"], [], []],
    ["es", ["El modelo que, como Anexo I, se acompaña a la presente."], ["Anexo I"], [], []],
    ["es", ["El listado que como ANEXO (IF-2027-111-APN-X#MEC) se adjunta."], ["Anexo (IF-2027-111)"], [], []],
    ["es", ["El reglamento forma parte del presente como Anexo I."], ["Anexo I"], [], []],
    ["es", ["NOTA: El/los Anexo/s que integra/n este(a) Resolución se publican en la edición web."], ["Anexo"], [], []],
    ["es", ["El anexo aprobado por el artículo 1° de esta resolución."], ["Anexo"], [], []],
    ["es", ["Sustitúyese el Anexo II del Decreto N° 99/2027.", "El artículo 3° del Anexo II regula la ampliación."], [], [], []],
    ["es", ["Conforme el artículo 3° del Anexo I aprobado por el Decreto N° 99/27 y el Anexo I al Acuerdo N° 18."], [], [], []],
    ["es", ["El anexo de esa medida, el Anexo Único (IF-2020-1-APN) integrante de dicha resolución y la ley, cuyo anexo fue sustituido."], [], [], []],
    ["es", ["El canon se paga según el Anexo III."], [], [], ["Anexo III"]],
    ["es", ["ANEXO I", "CAPÍTULO PRIMERO", "Artículo 1°.- Podrán inscribirse las personas humanas y jurídicas."], [], ["1"], []],
    ["es", ["ANEXO I REGLAMENTO DEL REGISTRO", "Artículo 1°.- Podrán inscribirse las personas humanas y jurídicas."], [], ["1"], []],
    [
      "es",
      ["Apruébase el Anexo I y el Anexo II que forman parte de la presente.", "ANEXO I", "ANEXO II", "Publicado el 12/11/2027"],
      ["Anexo I", "Anexo II"],
      [],
      [],
    ],
    [
      "es",
      [
        "Apruébase el Anexo I que forma parte de la presente.",
        "ANEXO I",
        "NOTA: El/los Anexo/s que integra/n este(a) Resolución se publican en la edición web.",
      ],
      ["Anexo I"],
      [],
      [],
    ],
    // What is named behind an annex says whose it is only when nothing but ties stand between them.
    ["es", ["Apruébase el Reglamento que como Anexo I (IF-2027-111-APN) sustituye al aprobado por la Resolución N° 50/2020."], ["Anexo I"], [], []],
    ["es", ["Apruébase el Anexo I (IF-2027-111-APN), en reemplazo del aprobado por la Resolución N° 50/2020."], ["Anexo I"], [], []],
    ["es", ["Apruébanse los requisitos del Anexo I (IF-2027-111-APN) para la inscripción prevista en la Ley N° 24.196."], ["Anexo I"], [], []],
    ["es", ["Los formularios que como Anexo I se agregan para el registro creado por la Ley N° 24.196."], ["Anexo I"], [], []],
    ["es", ["Apruébase el Anexo I (IF-2027-111-APN), de acuerdo con la Ley N° 24.196."], ["Anexo I"], [], []],
    ["es", ["Sustitúyese el Anexo I de la Resolución N° 50/2020 por el Anexo I (IF-2027-111-APN)."], ["Anexo I"], [], []],
    [
      "es",
      ["Sustitúyese el anexo al artículo 1º de la resolución 30 del 27 de diciembre de 2018 por el anexo (IF-2027-111-APN) que integra la presente."],
      ["Anexo (IF-2027-111)"],
      [],
      [],
    ],
    ["es", ["Se consignan en el Anexo I que se aprueba y forma parte de la presente."], ["Anexo I"], [], []],
    ["es", ["Apruébanse los Anexos I a III que integran esta resolución N° 5/2027."], ["Anexo I", "Anexo 2", "Anexo III"], [], []],
    ["es", ["EL ANEXO A LA PRESENTE CONTIENE LOS REQUISITOS.", "La Ley N° 24.196 y sus Anexos."], ["Anexo"], [], []],
    ["es", ["Que el informe obra como Anexo de la Ley Nro. 24.196.", "Que el Anexo II (IF-2027-222-APN) obra en el expediente."], [], [], ["Anexo II"]],
    [
      "es",
      ["Fíjanse los valores de la planilla anexa al presente artículo.", "La planilla anexa al artículo 2° de la Ley N° 24.196."],
      [],
      [],
      ["planilla anexa"],
    ],
    ["en", ["See Attachment 2 for the form."], ["Attachment 1", "Attachment 2"], [], []],
  ] as const) {
    const spoken = spokenAnnexes(
      blocks.map((text) => ({ text })),
      language,
    );
    assert.deepEqual([spoken.own.map(({ name }) => name), spoken.inBody, spoken.unplaced.map(({ name }) => name)], [own, inBody, unplaced], blocks[0]);
  }
});
test("what is told of an annex that is not there names it, and nothing is told of one that is", () => {
  const told = (language: string, blocks: string[], files: [words: string, taken: boolean, text?: string[]][] = [], also: string[] = []) =>
    missingAnnexes(
      blocks.map((text) => ({ text })),
      language,
      files.map(([words, taken, text]) => ({ words, taken, text: (text ?? []).map((line) => ({ text: line })) })),
      also,
    );
  const list = ["附件：1. 示例办法", "2. 申请表", "3. 说明"];
  assert.deepEqual(told("zh-CN", list), ["正文提到的“附件1 示例办法”“附件2 申请表”“附件3 说明”没有取到，没有读。"]);
  // The one that is missing is named, also beside a file that is there.
  assert.deepEqual(
    told("zh-CN", list, [
      ["1.示例办法", true],
      ["附件3说明.pdf", true],
      ["2.申请表", false],
    ]),
    ["正文提到的“附件2 申请表”没有取到，没有读。"],
  ); // prettier-ignore
  assert.deepEqual(
    told("zh-CN", list, [
      ["1.示例办法", true],
      ["W0202.pdf", true],
    ]),
    ["正文提到的“附件2 申请表”“附件3 说明”没有找到对应的文件，可能没有读全。"],
  ); // prettier-ignore
  // Where no file says which annex it is, each may be any of them.
  assert.deepEqual(
    told("zh-CN", list, [
      ["W01.pdf", true],
      ["W02.pdf", true],
    ]),
    ["正文提到 3 份附件，本站只取到 2 份，其余没有读。"],
  ); // prettier-ignore
  assert.deepEqual(
    told("zh-CN", list, [
      ["W01.pdf", true],
      ["W02.pdf", true],
      ["W03.pdf", true],
    ]),
    [],
  ); // prettier-ignore
  assert.deepEqual(told("es", ["El detalle obra en el Anexo que forma parte del presente decreto.", "VER ANEXO"], [["VER ANEXO", false]]), [
    "正文提到的“Anexo”没有取到，没有读。",
  ]);
  // A linked file nobody fetched is told also where the text has no word of an annex, whatever else was fetched.
  for (const others of [[], [["图解.pdf", true, ["甲"]]]] as [string, boolean, string[]][][])
    assert.deepEqual(told("zh-CN", ["目录已经公布。"], [["矿种目录.xlsx", false], ...others]), ["正文里链接的“矿种目录”没有取回，没有读。"]);
  // Nor does another file stand in for an annex whose own link led to nothing; a link that says nothing may be the annex's.
  const canon = ["Apruébanse los nuevos valores del canon que como Anexo I forman parte integrante de la presente resolución."];
  for (const [language, blocks, files, words] of [
    [
      "zh-CN",
      ["现将占用费标准印发给你们。", "附件：占用费标准"],
      [
        ["附件", false],
        ["矿山规程.pdf", true, ["甲"]],
      ],
      "正文提到的“占用费标准”没有取到，没有读。",
    ],
    [
      "es",
      canon,
      [
        ["Anexo", false],
        ["Preguntas frecuentes", true, ["Uno"]],
      ],
      "正文提到的“Anexo I”没有取到，没有读。",
    ],
    [
      "es",
      canon,
      [
        ["Descargar", false],
        ["Preguntas frecuentes", true, ["Uno"]],
      ],
      "正文提到的“Anexo I”没有取到，没有读。",
    ],
    [
      "es",
      canon,
      [
        ["Descargar", false],
        ["Normas del registro", true, ["Uno"]],
      ],
      "正文提到的“Anexo I”没有找到对应的文件，可能没有读全。",
    ],
    [
      "zh-CN",
      ["具体标准见附件1。申报表请点击下载。"],
      [
        ["申报表", false],
        ["占用费标准.pdf", true, ["甲"]],
      ],
      "正文里链接的“申报表”没有取回，没有读。",
    ],
  ] as [string, string[], [string, boolean, string[]?][], string][])
    assert.deepEqual(told(language, blocks, files), [words], files[0]![0]);
  assert.deepEqual(told("zh-CN", ["收费标准见附表1。"]), ["正文还提到“附表1”，没有找到对应的内容，可能没有读全。"]);
  assert.deepEqual(told("zh-CN", ["收费标准见附表1。", "附件：1. 标准"], [["1. 标准", true, ["附表1 收费标准", "一档 5 元"]]]), []);
  assert.deepEqual(told("zh-CN", ["收费标准见附表1。"], [], ["附表1 收费标准"]), []);
});
test("the rules of a document stand in the annex that it issues, approves or puts up for comment, and in no other", () => {
  /** The annexes with rules that were not read, and the files in which rules stand. */
  const rules = (title: string, blocks: string[], files: [words: string, taken: boolean][] = [], language = "zh-CN") => {
    const found = annexedRules(
      title,
      blocks.map((text) => ({ text })),
      language,
      files.map(([words, taken]) => ({ words, taken, text: taken ? [{ text: "甲" }] : [] })),
    );
    return [found.unread.map(({ name }) => name), [...found.files].map(({ words }) => words)];
  };
  const issued = ["现将《示例办法》印发给你们，请遵照执行。", "附件：1. 示例办法", "2. 示例矿山申请表"];
  for (const [title, blocks, files, expected] of [
    ["关于印发《示例办法》的通知", issued, [], [["附件1 示例办法"], []]],
    ["关于加强示例矿山管理的通知", issued, [], [["附件1 示例办法"], []]],
    ["关于印发《示例办法》的通知", issued, [["1.示例办法.doc", true]], [[], ["1.示例办法.doc"]]],
    // The measure is printed below the notice: its own annexes are named, and nothing waits for them.
    ["关于印发《示例办法》的通知", [issued[0]!, "第一条 为了规范管理，制定本办法。", "第二条 示例矿山每年自查一次。", "附件：示例办法评价指标"], [], [[], []]],
    [
      "关于公开征求《示例规程（征求意见稿）》意见的通知",
      ["我局起草了《示例规程（征求意见稿）》，现公开征求意见。", "附件：1.示例规程（征求意见稿）", "2.《示例规程（征求意见稿）》修订说明", "3.征求意见反馈表"],
      [
        ["1.示例规程（征求意见稿）.pdf", false],
        ["2.《示例规程（征求意见稿）》修订说明.pdf", true],
      ],
      [["附件1 示例规程（征求意见稿）"], ["1.示例规程（征求意见稿）.pdf"]],
    ],
    // No name says which it is, but a call for comments has nothing else to show.
    [
      "关于公开征求《示例规程（征求意见稿）》意见的通知",
      ["现公开征求意见，请于六月三十日前反馈。", "附件：1.标准文本", "2.编制说明", "3.意见反馈表"],
      [],
      [["附件1 标准文本"], []],
    ],
    ["关于公布示例目录的公告", ["现予公布。"], [["示例目录.pdf", false]], [["示例目录"], ["示例目录.pdf"]]],
    ["关于加强示例矿山管理的通知", ["一、示例矿山按照评价指标（附件1）每年自查一次。", "附件：1.示例矿山评价指标", "2.申请表"], [], [[], []]],
    // What is charged, or what is changed, is in the annex and nowhere else.
    ["示例税法", ["第一条 开采矿产的，缴纳示例税。", "第二条 具体税率按照所附《示例税税目税率表》执行。"], [], [["示例税税目税率表"], []]],
    ["示例税法", ["第一条 开采矿产的，缴纳示例税。", "第二条 税率依照所附《税目税率表》执行。", "附：示例税税目税率表"], [], [["示例税税目税率表"], []]],
    ["示例税法", ["第二条 具体税率按照所附《示例税税目税率表》执行。", "示例税税目税率表", "锂矿，每吨征收二十元；铜矿，每吨征收十元。"], [], [[], []]],
    ["关于调整示例管理要求的公告", ["现对部分要求作出调整，修改内容见附件。", "附件：修改条文"], [], [["修改条文"], []]],
    ["关于占用费的通知", ["一、占用费按年缴纳，具体标准见附件1。", "二、按收费标准填写申报表（附件2）。"], [], [["附件1"], []]],
    ["示例公告", ["决定对附件所列物项实施出口管制。", "附件：管制物项清单"], [["管制物项清单.pdf", true]], [[], ["管制物项清单.pdf"]]],
    ["示例办法", ["第一条 评审按照本办法进行，具体工作要求见附件1。", "第二条 申请材料的样式见附件2。"], [], [[], []]],
  ] as [string, string[], [string, boolean][], [string[], string[]]][])
    assert.deepEqual(rules(title, blocks, files), expected, `${title} ${blocks[0]}`);
  const file = "(IF-2027-111-APN-DEMO#MEC)";
  for (const [block, files, expected] of [
    [
      `ARTÍCULO 1°.- Apruébase el Reglamento del Registro que como Anexo I ${file} forma parte integrante de la presente.`,
      [["Anexo I", true]],
      [[], ["Anexo I"]],
    ],
    [`ARTÍCULO 1°.- Apruébase el Reglamento del Registro que como Anexo I ${file} forma parte integrante de la presente.`, [], [["Anexo I"], []]],
    [`ARTÍCULO 2°.- Las pautas se consignan en el Anexo ${file} que se aprueba y forma parte de la presente.`, [], [["Anexo (IF-2027-111)"], []]],
    [
      `ARTÍCULO 1°.- Sustitúyese el anexo al artículo 1° de la resolución 5 del 27 de diciembre de 2020 de la entonces Secretaría de Ejemplo, y su modificatoria, por el anexo ${file} que integra la presente medida.`,
      [],
      [["Anexo (IF-2027-111)"], []],
    ],
    ["ARTÍCULO 3°.- Apruébase el modelo de declaración jurada que como Anexo I forma parte de la presente.", [], [[], []]],
    ["ARTÍCULO 5°.- Fíjanse los porcentajes de participación de los municipios, que se indican en el Anexo de la presente resolución.", [], [[], []]],
    ["ARTÍCULO 1°.- Establécense los requisitos para la inscripción en el Registro, detallados en el ANEXO.", [], [["Anexo"], []]],
    ["ARTÍCULO 4°.- Fíjanse los aranceles por hectárea que se indican en el Anexo II de la presente.", [], [["Anexo II"], []]],
    ["ARTÍCULO 6°.- La solicitud se presentará conforme al modelo de formulario que obra como ANEXO I.", [], [[], []]],
    ["ARTÍCULO 7°.- Establécense los requisitos indicados en el Anexo I de la Resolución N° 5/2020.", [], [[], []]],
    [`Que como Anexo I ${file} obra el informe técnico.`, [], [[], []]],
  ] as [string, [string, boolean][], [string[], string[]]][])
    assert.deepEqual(rules("RESOLUCIÓN N° 1/2027", [block], files, "es"), expected, block);
});
test("what a text decides stands in an annex, or the annex only says how to go about it", () => {
  const waits = (title: string, language: string, blocks: string[]) =>
    annexedRules(
      title,
      blocks.map((text) => ({ text })),
      language,
      [],
    ).unread.length > 0;
  // How much, up to what, on what and for whom: by whatever words the annex is named.
  for (const [there, ...sentences] of [
    [
      true,
      "Fíjanse los valores del canon minero conforme el Anexo I.",
      "Fíjanse los valores del canon minero que surgen del Anexo I.",
      "Fíjanse, a partir del 1° de enero de 2027, los aranceles que se detallan en el Anexo I de la presente.",
      "Los valores del canon minero serán los del Anexo I.",
      "El canon minero se abonará según la escala del Anexo I.",
      "El canon será abonado por los titulares, conforme el Anexo I.",
      "Las empresas deberán cumplir los límites máximos permisibles del Anexo II.",
      "Las infracciones y sus multas se detallan en el Anexo III.",
      "Prohíbese la exportación de los minerales detallados en el Anexo I.",
      "Quedan alcanzados por el régimen los proyectos detallados en el Anexo I.",
      "Suspéndese el otorgamiento de permisos en las áreas incluidas en el Anexo I.",
      "Fíjase el cronograma de vencimientos que se detalla en el Anexo.",
      "Deróganse las resoluciones detalladas en el Anexo I.",
      "Modifícase la Resolución N° 5/2020 conforme se detalla en el Anexo.",
      "Apruébase la planilla de valores del canon que como Anexo I forma parte de la presente.",
      "Apruébase la Guía para la presentación de la documentación que como Anexo I (IF-2027-111-APN-DEMO#MEC) forma parte de la presente.",
      "Apruébase el Reglamento de Ejemplo que, identificado como IF-2027-111-APN-DEMO#MEC, forma parte integrante de la presente.",
    ],
    [
      false,
      "Apruébase el listado de documentación a presentar que como Anexo I (IF-2027-111-APN-DEMO#MEC) forma parte de la presente.",
      "Apruébase la planilla de relevamiento que como Anexo I forma parte de la presente.",
      "Apruébase el modelo de contrato que, identificado como IF-2027-111-APN-DEMO#MEC, forma parte integrante de la presente.",
      "Establécense los requisitos documentales que se detallan en el Anexo I.",
      "Los interesados deberán presentar la documentación detallada en el Anexo I.",
      "Los titulares presentarán el informe de pago del canon según el Anexo II.",
      "Los titulares deberán completar el formulario del Anexo II.",
      "Declárense homologados el acuerdo y anexos celebrados entre las partes.",
      // The values stand here; those of the next one are another act's.
      "Fíjanse los valores del Anexo I en los siguientes: a) CIEN PESOS ($ 100).",
      "Sustitúyese el artículo 3° de la Resolución N° 5/2020 por el siguiente: “ARTÍCULO 3°.- Fíjanse los valores del canon que se detallan en el Anexo I.”",
    ],
  ] as [boolean, ...string[]][])
    for (const sentence of sentences) {
      const blocks = [
        "VISTO el Expediente N° EX-2027-1; y",
        "CONSIDERANDO:",
        "Que los valores del canon se detallan en el Anexo IV.",
        "Por ello,",
        "LA SECRETARIA DE EJEMPLO",
        "RESUELVE:",
        `ARTÍCULO 1°.- ${sentence}`,
        "ARTÍCULO 2°.- Comuníquese, publíquese y archívese.",
      ];
      assert.equal(waits("RESOLUCIÓN N° 1/2027", "es", blocks), there, sentence);
    }
  for (const [there, title, ...blocks] of [
    [true, "关于占用费的通知", "一、矿业权占用费按附件1执行。"],
    [true, "关于有关事项的通知", "一、按附件1执行。", "附件：1.矿业权占用费标准"],
    [true, "关于调整关税的公告", "对部分矿产品出口关税进行调整，具体见附件。"],
    [true, "关于出口许可的公告", "出口经营者出口下列物项，应当申请许可，具体见附件1。"],
    [true, "关于回收率的通知", "一、“三率”指标应当达到附件规定的水平。"],
    [true, "关于清理文件的通知", "决定停止执行一批规范性文件，目录见附件。"],
    [true, "关于清理文件的通知", "经清理，决定废止2件规范性文件，现予公布。", "附件：废止的规范性文件目录"],
    [true, "关于关闭矿山的通知", "一、决定关闭一批矿山，名单附后。"],
    // The list stands below, under nearly the same name.
    [
      false,
      "关于清理文件的通知",
      "经清理，决定停止执行2件文件。",
      "附件：示例厅停止执行部分文件目录",
      "2027年8月13日",
      "示例厅停止执行部分规范性文件目录",
      "1 示例厅 示例发〔2010〕1号 关于规范示例登记工作的通知；2 示例厅 示例发〔2011〕2号 关于规范示例收费工作的通知",
    ],
    [false, "关于评估的通知", "一、检测单位应当按季度开展复核工作（具体工作要求见附件1）。"],
    [false, "关于评估的通知", "一、清单每半年更新一次（具体要求见附件2），及时删去已经关闭的矿山。"],
    [false, "关于评估的通知", "一、细化打分标准（见附件3），必备项为最低要求。"],
    [false, "关于汇交的通知", "一、成果资料按照《示例资料汇交细目》（附件1）规定的范围汇交。"],
    [false, "关于缴费的通知", "一、缴费情况汇总表见附件1。"],
    [false, "关于评估的通知", "一、做好评估。", "附件：1.处罚裁量基准修订说明"],
    // What the changed document will say, with its own annex.
    [false, "关于修改《示例办法》的决定", "一、将第八条修改为：“第八条 占用费按年缴纳。", "具体标准见附件1。”"],
  ] as [boolean, string, ...string[]][])
    assert.equal(waits(title, "zh-CN", blocks), there, blocks.join(" "));
  // A paragraph that names its annex a thousand times is gone through in a moment.
  const from = performance.now();
  waits("关于有关事项的通知", "zh-CN", [Array.from({ length: 1000 }, (_, at) => `附件1规定的标准${at}`).join("，")]);
  assert.ok(performance.now() - from < 2000);
});
test("a fetched file is the annex it says it is, and nothing stands in for another one", () => {
  const body = ["现将有关事项通知如下：各单位应当在三月一日之前完成填报工作。", "申请表见附件1，名单见附件2。"],
    told = (files: [words: string, text: string[]][], blocks = body, language = "zh-CN") =>
      missingAnnexes(
        blocks.map((text) => ({ text })),
        language,
        files.map(([words, text]) => ({ words, taken: true, text: text.map((line) => ({ text: line })) })),
      );
  // Beside a file that says its number, one that says nothing is as likely something else; the notice's own PDF is no annex.
  assert.deepEqual(
    told([
      ["附件1.申请表.docx", ["申请人"]],
      ["下载.pdf", ["甲"]],
    ]),
    ["正文提到的“附件2”没有找到对应的文件，可能没有读全。"],
  );
  assert.deepEqual(
    told([
      ["附件1.申请表.docx", ["申请人"]],
      ["关于填报工作的通知.pdf", body],
    ]),
    ["正文提到的“附件2”没有取到，没有读。"],
  );
  assert.deepEqual(told([["关于填报工作的通知.pdf", body]]), ["正文提到的“附件1”“附件2”没有取到，没有读。"]);
  // A file is known by the heading it begins with, and may hold them all; an annex has annexes of its own.
  assert.deepEqual(told([["W0202.pdf", ["附件2", "名单", "甲公司"]]]), ["正文提到的“附件1”没有取到，没有读。"]);
  assert.deepEqual(told([["附件.pdf", ["附件1", "申请表", "申请人", "附件2", "名单", "甲公司"]]]), []);
  for (const words of ["附件1.办法.doc", "W1.doc"])
    assert.deepEqual(told([[words, ["附件1", "某某办法", "附件1", "申请表", "附件2", "承诺书"]]]), ["正文提到的“附件2”没有取到，没有读。"]);
  // An annex whose own link led to nothing is not there, whatever else was fetched; a link without an address may be the one that did.
  const linked = (one: { blind?: boolean }) =>
    missingAnnexes(
      body.map((text) => ({ text })),
      "zh-CN",
      [
        { words: "附件1.申请表.xlsx", taken: false, ...one },
        { words: "附件2.名单.xlsx", taken: false, ...one },
        ...["甲", "乙"].map((text) => ({ words: "下载.pdf", taken: true, text: [{ text }] })),
      ],
    );
  assert.deepEqual([linked({}), linked({ blind: true })], [["正文提到的“附件1”“附件2”没有取到，没有读。"], []]);
  // Nor is it a guide to the notice, another norm, or the notice's own scan with a letter read wrong here and there.
  const canon = [
    "Apruébase el canon minero que como Anexo I forma parte de la presente resolución de la autoridad de aplicación.",
    "La presente rige desde el día de su publicación en el Boletín Oficial de la Provincia de Ejemplo.",
  ];
  for (const [file, blocks, language, name] of [
    [["政策解读.pdf", ["政策解读", "一、起草背景"]], body.slice(0, 1).concat("标准见附件1。"), "zh-CN", "附件1"],
    [["下载.docx", ["《关于填报工作的通知》解读", "一、起草背景"]], body.slice(0, 1).concat("标准见附件1。"), "zh-CN", "附件1"],
    [["res-30-2020.pdf", ["RESOLUCIÓN N° 30/2020", "Artículo 1°.- Fíjase el canon."]], canon, "es", "Anexo I"],
    [["Descargar.pdf", canon.map((text) => text.replace("autoridad", "autoridacl").replace("Oficial", "Oficia1"))], canon, "es", "Anexo I"],
  ] as [[string, string[]], string[], string, string][])
    assert.deepEqual(told([file], blocks, language), [`正文提到的“${name}”没有取到，没有读。`], file[0]);
  // A guide bears the name of the annex it explains, and an annex may be a guide.
  const guided = (language: string, blocks: string[], ...files: [words: string, taken: boolean, text?: string[]][]) =>
    missingAnnexes(
      blocks.map((text) => ({ text })),
      language,
      files.map(([words, taken, text]) => ({ words, taken, text: (text ?? []).map((line) => ({ text: line })) })),
    );
  const [guide, listed] = [
    ["《某某矿山管理办法》解读", "一、起草背景"],
    ["现将《某某矿山管理办法》印发给你们。", "附件：某某矿山管理办法"],
  ];
  for (const own of [[], [["某某矿山管理办法.docx", false]], [["附件：某某矿山管理办法", false]]] as [string, boolean][][])
    assert.deepEqual(guided("zh-CN", listed, ...own, [guide[0]!, true, guide]), ["正文提到的“某某矿山管理办法”没有取到，没有读。"]);
  assert.deepEqual(guided("es", canon, ["Anexo I - Canon", false], ["Guía del Anexo I", true, ["Guía del Anexo I", "Uno"]]), [
    "正文提到的“Anexo I”没有取到，没有读。",
  ]);
  assert.deepEqual(guided("zh-CN", ["附件：1.某某矿山管理办法", `2.${guide[0]}`], ["1.某某矿山管理办法", true, ["第一条"]], [guide[0]!, true, guide]), []);
  assert.deepEqual(guided("es", canon, ["Anexo I", true, ["GUÍA PARA EL PAGO DEL CANON", "Uno"]]), []);
  for (const words of [
    "某某矿山管理办法解读.pdf",
    "关于《某某矿山管理办法》的解读",
    "某某矿山管理办法起草说明",
    "关于《某某矿山管理办法》的说明",
    "某某矿山管理办法解读（一）",
    "某某矿山管理办法解读材料.docx",
    "某某厅负责人就《某某矿山管理办法》答记者问",
    "关于某某矿山管理办法的解读说明",
    "某某矿山管理办法（解读）",
    "某某矿山管理办法解读之一",
    "专家解读：某某矿山管理办法",
    "某某矿山管理办法宣传手册",
    "关于某某矿山管理办法的说明",
    "某某矿山管理办法有关情况说明",
    "某某矿山管理办法要点",
    "某某矿山管理办法新旧对照表",
  ])
    assert.deepEqual(
      guided("zh-CN", listed, [words, true, [words.replace(/\.\w+$/u, ""), "一、起草背景"]]),
      ["正文提到的“某某矿山管理办法”没有取到，没有读。"],
      words,
    );
  assert.deepEqual(guided("zh-CN", listed, ["下载", true, ["某某矿山管理办法", "解读", "一、起草背景"]]), ["正文提到的“某某矿山管理办法”没有取到，没有读。"]);
  for (const words of [
    "附件1解读",
    "附件1《某某矿山管理办法》解读",
    "附件1的说明",
    "关于附件1的说明",
    "附件1有关问题的说明",
    "对附件1的解释",
    "附件1政策说明",
    "附件1常见问题",
  ])
    assert.deepEqual(guided("zh-CN", ["标准见附件1。"], [words, true, [words, "一、起草背景"]]), ["正文提到的“附件1”没有取到，没有读。"], words);
  for (const words of [
    "Resumen del Anexo I",
    "Presentación del Anexo I",
    "Explicación del Anexo I",
    "Nota aclaratoria al Anexo I",
    "Charla sobre el Anexo I",
    "Anexo I explicado",
    "Anexo I (resumen)",
    "Anexo I - Guía explicativa",
    "FAQ Anexo I",
  ])
    assert.deepEqual(guided("es", canon, [words, true, [words, "Uno"]]), ["正文提到的“Anexo I”没有取到，没有读。"], words);
  for (const words of [
    "Texto del Anexo I",
    "Descargar copia del Anexo I",
    "Planilla del Anexo I",
    "Ir al Anexo I",
    "Nuevo texto del Anexo I",
    "Primera parte del Anexo I",
    "Hacer click para acceder al Anexo I",
    "Anexo I - Resumen de valores",
  ])
    assert.deepEqual(guided("es", canon, [words, true, ["VALORES DEL CANON", "Uno"]]), [], words);
  for (const words of ["附件1：图解审批流程", "附件1 占用费标准及说明", "附件1编制说明"])
    assert.deepEqual(guided("zh-CN", ["标准见附件1。"], [words, true, ["一、总则"]]), [], words);
  // Beside a file that calls itself the annex too, such a one is about it.
  const about: [string, boolean, string[]] = ["附件1编制说明.doc", true, ["编制说明", "一、背景"]];
  assert.deepEqual(guided("zh-CN", ["标准见附件1。"], ["附件1.占用费标准.doc", false], about), ["正文提到的“附件1”没有取到，没有读。"]);
  assert.deepEqual(guided("zh-CN", ["标准见附件1。"], ["附件1.占用费标准.doc", true, ["一档 5 元"]], about), []);
  // What a file says first can be a sentence about something of this kind.
  assert.deepEqual(guided("zh-CN", ["标准见附件。"], ["W1.docx", true, ["各单位应当按照本标准编制宣传手册，并向社会公布。", "一档 5 元"]]), []);
  // Of two annexes the one with the shorter title is the file that has just this title.
  for (const title of ["矿山生态修复方案", "年度报告表"])
    assert.deepEqual(
      guided(
        "zh-CN",
        [`附件：1.${title}`, `2.${title}编制说明`],
        [title, true, [title, "一、概况"]],
        [`${title}编制说明`, true, [`${title}编制说明`, "一、依据"]],
      ),
      [],
      title,
    );
  // It is one when it says so itself, by its heading or its file number, or when the text calls the annex so.
  const approved = (code: string) => [`Apruébase la Guía de Procedimientos que como Anexo I${code} forma parte de la presente.`],
    procedures = ["GUIA DE PROCEDIMIENTOS", "1. Objeto"];
  assert.deepEqual(guided("zh-CN", ["具体见附件1和附件2。"], ["附件1.docx", true, ["申请表"]], ["图解.pdf", true, ["附件2", "图解审批流程"]]), []);
  assert.deepEqual(guided("es", approved(""), ["Guía de Procedimientos", true, procedures]), []);
  assert.deepEqual(guided("es", approved(""), ["Descargar", true, procedures]), []);
  assert.deepEqual(guided("es", approved(" (IF-2026-1-APN-SM#MEC)"), ["Guía", true, ["GUÍA", "1. Objeto", "IF-2026-1-APN-SM#MEC Página 1 de 3"]]), []);
  // A regulation says much of what the resolution approving it says, and is its annex all the same.
  assert.deepEqual(
    told(
      [
        [
          "7187829.pdf",
          ["REGLAMENTO DEL CANON MINERO", "La autoridad de aplicación de la Provincia de Ejemplo publicará en el Boletín Oficial el canon minero."],
        ],
      ],
      canon,
      "es",
    ),
    [],
  );
  // By its title, too: of two that fit, the longer.
  const draft = "某某矿山安全生产许可证实施办法（征求意见稿）";
  assert.deepEqual(told([["W2.doc", [`关于《${draft}》的说明`, "一、背景"]]], [`附件：1.${draft}`, `2.关于《${draft}》的说明`]), [
    `正文提到的“附件1 ${draft}”没有取到，没有读。`,
  ]);
  assert.deepEqual(told([["申请表.docx", []]], ["附件：1.申请表", "2.收费标准"]), ["正文提到的“附件2 收费标准”没有取到，没有读。"]);
  // The number of its file stands on every page of an Argentine annex.
  assert.deepEqual(
    told(
      [["7187829.pdf", ["Requisitos", "IF-2027-222-APN-SM#MEC Página 1 de 3"]]],
      ["Apruébanse los Anexos I (IF-2027-111-APN) y II (IF-2027-222-APN)."],
      "es",
    ),
    ["正文提到的“Anexo I”没有取到，没有读。"],
  ); // prettier-ignore
});
const fixtureFile = (name: string) => readFileSync(new URL(`./fixtures/policy/${name}`, import.meta.url));
const limits: ExtractionProfile = {
  bodySelector: ".article",
  attachmentSelector: null,
  maxBytes: 1_000_000,
  maxResources: 10,
  maxPages: 50,
  maxTextBytes: 1_000_000,
};
const home = "https://gazette.invalid/notice/";
const source = (name: string, body: Buffer, mediaType: string | null = null): SourceFile => ({
  url: home + name,
  sha256: sha256(body),
  body,
  mediaType,
  reason: null,
  attachment: true,
  state: "acquired",
});
const notice = (html: string): SourceFile => ({
  ...source("1", Buffer.from(`<div class="article">${html}</div>`), "text/html; charset=utf-8"),
  attachment: false,
});
const document = (
  resources: SourceFile[],
  known: Record<string, FileRecognition> = {},
  profile: Partial<ExtractionProfile> = {},
  language = "zh-CN",
  title = "关于有关事项的通知",
) => readDocument({ revisionId: "synthetic", language, title, resources }, { ...limits, ...profile }, ({ sha256: hash }) => known[hash] ?? null);

test("a document says which of its annexes were not taken, and is read all the same", async () => {
  const main = { ...source("annex-unlisted.html", fixtureFile("annex-unlisted.html"), "text/html; charset=utf-8"), attachment: false };
  const none = await document([main]);
  assert.equal(none.state, "extracted");
  const nothing = "具体内容写在“附件1 示例办法”里，本站没有读全，所以只列基本信息，没有解读。";
  assert.deepEqual(readingNotices(none), [nothing, "正文提到的“附件1 示例办法”“附件2 申请表”没有取到，没有读。"]);
  const one = await document([main, { ...source("annex-2.pdf", fixtureFile("text.pdf")), url: "https://gazette.invalid/files/annex-2.pdf" }]);
  assert.deepEqual(readingNotices(one), [nothing, "正文提到的“附件1 示例办法”没有取到，没有读。"]);
  assert.equal(one.resources[1]!.title, "附件2 申请表");
  assert.deepEqual([...new Set(one.resources[1]!.nodes.map((node) => node.page))], [1, 2]);
});

test("a scan holds its document until it is recognised; what the recognition refuses is left out and named", async () => {
  const main = notice('<p>现将示例办法印发给你们。</p><p><a href="scan.pdf">示例办法</a></p>'),
    scan = source("scan.pdf", fixtureFile("scan.pdf"));
  const waiting = await document([main, scan]);
  assert.equal(waiting.state, "incomplete");
  assert.deepEqual([waiting.resources[1]!.waits, waiting.resources[1]!.nodes.length], [true, 0]);
  assert.equal(waiting.resources[0]!.state, "extracted", "the document itself is read already");
  const nothing = "具体内容写在“示例办法”里，本站没有读全，所以只列基本信息，没有解读。";
  assert.deepEqual(readingNotices(waiting), [nothing, "附件“示例办法”要先识别文字才能读，还没有识别。"]);

  const words = ["第一条 示例矿山应当在2027年6月30日前提交报告，逾期的处三万元罚款。", "第二条 本办法自2027年3月1日起施行。"];
  const answered = { pages: pages(...words), inputTokens: 900 };
  const read = await document([main, scan], {
    [scan.sha256!]: fileRecognition(answered, { pages: pages(words[0]!.replace("三万", "五万"), words[1]!), inputTokens: 900 }),
  });
  assert.equal(read.state, "extracted");
  assert.deepEqual(
    read.resources[1]!.nodes.map(({ page: at, recognised, unsure }) => [at, recognised, unsure ?? []]),
    [
      [1, true, ["五万"]],
      [1, true, ["三万"]],
      [2, true, []],
    ],
  );
  const both = "附件“示例办法”的文字由机器识别，可能有错，请以官方原件为准。两遍识别不一样的地方，两种读法都列了出来。";
  assert.deepEqual(readingNotices(read), [both]);
  // Also where one of them has a paragraph of what is lines in the other.
  const parted = await document([main, scan], {
    [scan.sha256!]: fileRecognition(answered, { pages: pages(words[0]!.replace("，逾期的处", "。\n\n逾期的免"), words[1]!), inputTokens: 900 }),
  });
  assert.deepEqual(readingNotices(parted), [both]);

  for (const [refusal, reason] of [
    ["protected", "设有打开密码，读不了。"],
    ["timeout", "太长，文字识别没能完成，没有读。"],
  ] as const) {
    const refused = await document([main, scan], { [scan.sha256!]: fileRecognition({ refusal }, null) });
    assert.deepEqual([refused.state, refused.resources[1]!.state], ["extracted", "left_out"]);
    assert.deepEqual(readingNotices(refused), [nothing, `附件“示例办法”第 1–2 页是扫描件或图片，${reason}`]);
  }
});

test("a measure that stands in an annex is interpreted when all of it was read, and not before", async () => {
  const context = { sourceId: "synthetic", expressionId: "synthetic", language: "zh-CN", identityHash: sha256("identity"), recipeVersion: "test" },
    scan = source("scan.pdf", fixtureFile("scan.pdf")),
    [first, second] = pages("第一条 示例矿山每年自查一次。", "第二条 本办法自2027年3月1日起施行。") as [RecognisedPage, RecognisedPage];
  const planned = async (links: string, ...seen: RecognisedPage[]) => {
    const answer = { pages: seen, inputTokens: 900 },
      read = await document([notice(`<p>现将示例办法印发给你们。</p>${links}`), scan], { [scan.sha256!]: fileRecognition(answer, answer) });
    return { read, status: buildPolicyFulltextPlan(read, context).status, told: readingNotices(read) };
  };
  const annex = '<p><a href="scan.pdf">示例办法</a></p>';
  const all = await planned(annex, first, second);
  assert.deepEqual([all.status, all.read.gaps, all.read.resources[1]!.decisive], ["planned", [], true]);
  // One of its pages was not recognised to its end.
  const part = await planned(annex, first, { ...second, finish_reason: "length" });
  assert.deepEqual([part.status, part.read.resources[1]!.state, part.read.resources[1]!.decisive], ["incomplete", "extracted", true]);
  assert.equal(part.told[0], "具体内容写在“示例办法”里，本站没有读全，所以只列基本信息，没有解读。");
  // A form that is not there is named, and the measure is interpreted.
  const form = await planned(`${annex}<p><a href="form.xlsx">示例办法申请表</a></p>`, first, second);
  assert.deepEqual([form.status, form.told[0]], ["planned", "正文里链接的“示例办法申请表”没有取回，没有读。"]);
});

test("a file nobody reads, a file too long or too large and a file inside a file are each said once", async () => {
  const main = notice("<p>示例通知。</p>");
  const sheetFile = source("tabla.xlsx", Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(26), Buffer.from("xl/workbook.xml")]));
  assert.deepEqual(readingNotices(await document([main, sheetFile])), ["附件“tabla.xlsx”是 Excel 表格，没有读。"]);
  const text = source("text.pdf", fixtureFile("text.pdf"));
  assert.deepEqual(readingNotices(await document([main, text], {}, { maxPages: 1 })), ["附件“text.pdf”共 2 页，超过单份 1 页的上限，没有读。"]);
  assert.deepEqual(readingNotices(await document([main, text], {}, { maxBytes: 500 })), ["附件“text.pdf”文件太大，没有读。"]);
  assert.deepEqual(readingNotices(await document([main, source("e.pdf", fixtureFile("embedded-file.pdf"))])), ["附件“e.pdf”里另外嵌有 1 个文件，没有读。"]);
  const many = await document([main, ...["a", "b", "c", "d", "e"].map((name) => ({ ...sheetFile, url: `${home}${name}.xlsx` }))]);
  const lines = readingNotices(many);
  assert.equal(lines.length, 4);
  assert.equal(lines[3], "另有 2 处没有读或由机器识别，请以官方原文为准。");
  // The document itself is never read in part.
  const long = await document([{ ...text, attachment: false }], {}, { maxPages: 1 });
  assert.deepEqual([long.state, long.resources[0]!.nodes.length], ["incomplete", 0]);
});

/** A PDF of 600 by 800 points a page with the given drawing operators; /F is Helvetica. */
function pdfOf(...contents: string[]): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${contents.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${contents.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...contents.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let body = "%PDF-1.7\n";
  const at = objects.map((object, i) => {
    const offset = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = at.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(
    `${body}xref\n0 ${at.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${at.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
    "latin1",
  );
}
/** Words at a place, running in the direction of (a, b). */
const words = (text: string, x: number, y: number, a = 1, b = 0) => `BT /F 11 Tf ${a} ${b} ${-b} ${a} ${x} ${y} Tm (${text}) Tj ET`;
test("a page is read the way its words run; what stands another way round or is drawn is told", async () => {
  const lines = ["ARTICULO 1.- El canon minero anual es de $ 1.500 por pertenencia.", "ARTICULO 2.- El plazo de pago vence el 31 de marzo de 2027."];
  for (const page of [
    lines.map((text, i) => words(text, 60 + 30 * i, 100, 0, 1)),
    lines.map((text, i) => words(text, 540 - 30 * i, 700, 0, -1)),
    lines.map((text, i) => words(text, 540, 100 + 30 * i, -1, 0)),
  ]) {
    const read = await document([{ ...source("lado.pdf", pdfOf(page.join("\n"))), attachment: false }], {}, {}, "es");
    assert.deepEqual([read.resources[0]!.nodes.map((node) => node.text), readingNotices(read)], [lines, []]);
  }
  const upright = lines.map((text, i) => words(text, 60, 700 - 30 * i));
  const stamped = await document(
    [{ ...source("sello.pdf", pdfOf([...upright, words("Registro 88", 30, 200, 0, 1)].join("\n"))), attachment: false }],
    {},
    {},
    "es",
  );
  assert.deepEqual([stamped.state, readingNotices(stamped)], ["extracted", ["正文第 1 页有横放、倒置或斜放的文字，没有读。"]]);
  // A map of slanting lines has no words to miss, a frame of straight ones is no map, and an empty file is no document.
  const map = Array.from({ length: 250 }, (_, i) => `${60 + i} 100 m ${300 - i} ${400 + (i % 7)} l S`).join("\n");
  const frame = Array.from({ length: 250 }, (_, i) => `60 ${100 + i} m 540 ${100 + i} l S`).join("\n");
  const mapped = await document([{ ...source("plano.pdf", pdfOf([...upright, map].join("\n"))), attachment: false }], {}, {}, "es");
  assert.deepEqual([mapped.state, readingNotices(mapped)], ["extracted", ["正文第 1 页有图（可能是地图或示意图），图里的内容没有读。"]]);
  assert.deepEqual(readingNotices(await document([{ ...source("marco.pdf", pdfOf([...upright, frame].join("\n"))), attachment: false }], {}, {}, "es")), []);
  const blank = await document([{ ...source("blanco.pdf", pdfOf("")), attachment: false }]);
  assert.deepEqual([blank.state, blank.resources[0]!.gaps], ["incomplete", ["正文里没有读到文字。"]]);
});
test("a page with text and a large picture is held until the picture is recognised, a small seal is not", async () => {
  const file = { ...source("text-image.pdf", fixtureFile("text-image.pdf")), attachment: false };
  assert.equal((await document([file], {}, {}, "en")).resources[0]!.waits, true);
  const own = readFileSync(new URL("./fixtures/policy/text-image.pdf", import.meta.url), "latin1").match(/\(([^)]{8,})\) Tj/u)![1]!;
  const seen = { pages: pages(`${own}\n\nWords that only the picture shows.`, "Page two"), inputTokens: 900 };
  const read = await document([file], { [file.sha256!]: fileRecognition(seen, seen) }, {}, "en");
  assert.equal(read.state, "extracted");
  const added = read.resources[0]!.nodes.filter((node) => node.recognised).map((node) => node.text);
  assert.deepEqual(added, ["Words that only the picture shows."], "what the text layer has is not told twice");
});

test("a text cut into parts keeps every word and every line break exactly once", () => {
  const markup =
    "<p><span><b>Artículo uno. </b></span><span>Texto primero.<br><br></span><b><br>Texto segundo.</b><i></i> Texto tercero,<br>con más palabras.<br></p>" +
    "<ol><li>Primero.<br></li><li><br>Segundo.</li></ol>";
  const count = (value: string, what: RegExp) => (value.match(what) ?? []).length;
  const whole = cheerio.load(markup, null, false);
  for (let limit = 40; limit <= 260; limit += 10) {
    const parts = proseFragments(markup, true, limit);
    assert.equal(parts.map((part) => cheerio.load(part.source, null, false).root().text()).join(""), whole.root().text(), `words at ${limit}`);
    assert.equal(
      parts.reduce((sum, part) => sum + count(part.source, /<br>/gu), 0),
      count(markup, /<br>/gu),
      `line breaks at ${limit}`,
    );
  }
});
