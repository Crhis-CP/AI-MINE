// Fixed samples for deterministic provision splitting and comparison (法规线重启设计 §6 步骤 1/4). Pure code: no
// database, model or network. The fixtures are synthetic texts written in the style of a Chinese law amendment,
// an Argentine decree with bis articles and an annex, and an English act; none is an official text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  chineseNumber,
  compareProvisions,
  diffText,
  provisionBody,
  provisionSetHash,
  splitProvisions,
  textSimilarity,
  type ProvisionComparison,
} from "../modules/policy/backend/core/provisions.ts";

const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, "fixtures/policy/provisions", name), "utf8");
const summary = (result: ProvisionComparison) =>
  result.entries.map((e) => `${e.change}:${e.from?.key ?? "-"}>${e.to?.key ?? "-"}${e.renumbered ? ":renumbered" : ""}`);

test("Chinese numerals, Arabic and full-width digits read as the same numbers", () => {
  assert.deepEqual(
    ["一", "十", "十二", "二十", "二十一", "一百", "一百零五", "一百一十", "两百", "12", "１２"].map(chineseNumber),
    [1, 10, 12, 20, 21, 100, 105, 110, 200, 12, 12],
  );
  assert.equal(chineseNumber("条"), null);
});

test("Chinese law: 第X条 with chapter and section context, 之一, cross references and the table of contents", () => {
  const v1 = splitProvisions(fixture("zh-mineral-law-v1.txt"), { language: "zh-CN" });
  assert.equal(v1.numbering, "zh");
  assert.deepEqual(
    v1.provisions.map((p) => p.key),
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"],
  );
  assert.deepEqual(
    v1.provisions.map((p) => p.label),
    ["第一条", "第二条", "第三条", "第四条", "第五条", "第六条", "第七条", "第八条", "第九条", "第十条", "第十一条"],
  );
  const third = v1.provisions[2]!;
  assert.deepEqual(third.path, ["第一章 总则"]);
  assert.equal(third.text.split("\n").length, 2, "a second paragraph (款) stays inside its article");
  assert.ok(third.text.startsWith("矿产资源属于国家所有"));
  assert.deepEqual(v1.provisions[4]!.path, ["第二章 矿业权", "第一节 探矿权"]);
  assert.deepEqual(v1.provisions[6]!.path, ["第二章 矿业权", "第二节 采矿权"], "a new section replaces the previous one");
  assert.deepEqual(v1.provisions[9]!.path, ["第三章 附则"], "a new chapter drops the old section");
  assert.match(v1.provisions[7]!.text, /依照本法第六条规定/, "a reference at the start of a paragraph is text, not a new article");
  assert.match(v1.preamble, /合成测试样本/);
  assert.equal(new Set(v1.provisions.map((p) => p.hash)).size, 11);
  const v2 = splitProvisions(fixture("zh-mineral-law-v2.txt"));
  assert.deepEqual(
    v2.provisions.map((p) => p.key),
    ["1", "2", "3", "4", "5", "6", "7", "8", "8-1", "9", "10", "11"],
  );
  assert.equal(v2.provisions[8]!.label, "第八条之一");
});

test("right behind its number an article begins with any word but one that only refers to it", () => {
  const starts = [
      "规划编制机关应当公开征求意见。",
      "项目单位应当办理备案。",
      "中央企业适用本办法。",
      "所有矿山应当建档。",
      "及时报告的，从轻处理。",
      "第三方机构应当独立核查。",
      "至少每年检查一次。",
      "前期工作经费列入预算。",
      "中止勘查的，应当报告。",
      "第一类矿山应当配备备用电源。",
      "规费按年缴纳。",
      "至迟在三十日内答复。",
      "中国有色示例协会应当加强自律。",
      "中国土地示例院承担技术工作。",
      "中深层地热能开发应当取得许可。",
      "和解协议应当备案。",
      "后备资源勘查由财政支持。",
      "前三年免缴占用费。",
      "中铁示例公司负责运输。",
      "是否公开由审批机关决定。",
      "是示例企业的，由其主管部门审核。",
      "为准确掌握示例储量，制定本办法。",
      "除外商投资企业外，其他企业应当备案。",
      "以外购矿石为原料的选矿厂应当登记。",
      "以及时、准确为原则公开信息。",
      "与其他矿业权重叠的，应当签订协议。",
      "与第三方合作勘查的，应当备案。",
      "与本办法不一致的，以本办法为准。",
      "至2030年全部完成。",
      "内容不真实的，责令改正。",
      "内有采空区的矿山应当治理。",
      "中标明细应当公示。",
      "前半年未开工的，应当说明理由。",
    ],
    refers = [
      "规定的条件不适用。",
      "中“省级”修改为“市级”。",
      "所称矿山包括选矿厂。",
      "第二款除外。",
      "至第九条不适用。",
      "及第九条不适用。",
      "前款除外。",
      "项下的费用除外。",
      "中部分内容已经失效。",
      "中国务院有关部门的职责不变。",
      "第（二）项除外。",
      "第2点规定的条件不适用。",
      "第二段规定的条件不适用。",
      "第一句中的“矿山”是指选矿厂。",
      "前两款规定的条件不适用。",
      "后增加一条。",
      "中增加一款。",
      "中应当载明的事项不变。",
      "中将“省级”修改为“市级”。",
      "和国家有关规定不一致的，从其规定。",
      "前半段不适用。",
      "后附的清单同时废止。",
      "以外的情形不适用。",
      "情形之一的，不予受理。",
      "之规定不适用。",
      "之一规定的条件不适用。",
    ],
    digits = ["", ..."一二三四五六七八九"],
    numbers = Array.from({ length: starts.length }, (_, n) => {
      const [tens, ones] = [Math.floor((n + 1) / 10), (n + 1) % 10];
      return `${tens > 1 ? digits[tens] : ""}${tens ? "十" : ""}${digits[ones]}`;
    });
  assert.deepEqual(
    splitProvisions(
      starts.map((words, n) => `第${numbers[n]}条${words}`),
      { language: "zh-CN" },
    ).provisions.map((one) => [one.key, one.text]),
    starts.map((words, n) => [`${n + 1}`, words]),
  );
  for (const words of refers)
    assert.deepEqual(
      splitProvisions(["第一条 应当备案。", `第二条${words}`, "第二条 应当监测。"], { language: "zh-CN" }).provisions.map((one) => one.text),
      [`应当备案。\n第二条${words}`, "应当监测。"],
      words,
    );
});

test("Chinese amendment: insertion renumbers later articles; each article is added, modified, removed or unchanged", () => {
  const v1 = splitProvisions(fixture("zh-mineral-law-v1.txt")).provisions,
    v2 = splitProvisions(fixture("zh-mineral-law-v2.txt")).provisions;
  const result = compareProvisions(v1, v2);
  assert.deepEqual(summary(result), [
    "modified:1>1",
    "unchanged:2>2",
    "modified:3>3",
    "added:->4",
    "modified:4>5:renumbered",
    "unchanged:5>6:renumbered",
    "removed:6>-",
    "unchanged:7>7",
    "unchanged:8>8",
    "added:->8-1",
    "modified:9>9",
    "unchanged:10>10",
    "modified:11>11",
  ]);
  assert.deepEqual(result.counts, { added: 2, modified: 5, removed: 1, unchanged: 5 });
  const third = result.entries[2]!;
  // Character diff: 由国务院行使国家对矿产资源 → 由国务院代表国家行使矿产资源.
  assert.deepEqual(third.diff!.slice(0, 4), [
    { op: "equal", text: "矿产资源属于国家所有，由国务院" },
    { op: "delete", text: "行使国家对" },
    { op: "insert", text: "代表国家行使" },
    {
      op: "equal",
      text: "矿产资源的所有权。地表或者地下的矿产资源的国家所有权，不因其所依附的土地的所有权或者使用权的不同而改变。\n国家保障矿产资源的合理开发利用。禁止任何组织或者个人用任何手段侵占或者破坏矿产资源。",
    },
  ]);
  for (const entry of result.entries.filter((e) => e.change === "modified")) {
    assert.equal(
      entry
        .diff!.filter((s) => s.op !== "insert")
        .map((s) => s.text)
        .join(""),
      provisionBody(entry.from!),
      "old side rebuilds the old text",
    );
    assert.equal(
      entry
        .diff!.filter((s) => s.op !== "delete")
        .map((s) => s.text)
        .join(""),
      provisionBody(entry.to!),
      "new side rebuilds the new text",
    );
  }
  const supervisor = result.entries[4]!;
  assert.deepEqual(
    supervisor.diff!.filter((s) => s.op !== "equal"),
    [
      { op: "delete", text: "地质矿产" },
      { op: "insert", text: "自然资源" },
    ],
  );
  const date = result.entries.at(-1)!;
  assert.deepEqual(
    date.diff!.filter((s) => s.op !== "equal"),
    [
      { op: "delete", text: "1986年10" },
      { op: "insert", text: "2025年7" },
    ],
  );
});

test("Argentine decree: ARTÍCULO N°.- and bis, chapter titles on their own line, quoted amending text and the annex", () => {
  const v1 = splitProvisions(fixture("ar-decree-v1.txt"), { language: "es" });
  assert.equal(v1.numbering, "es");
  assert.deepEqual(
    v1.provisions.map((p) => p.key),
    ["1", "2", "3", "4", "5", "6", "anexo/1", "anexo/2"],
  );
  assert.deepEqual(v1.provisions[0]!.path, ["CAPÍTULO I DISPOSICIONES GENERALES"]);
  assert.deepEqual(v1.provisions[3]!.path, ["CAPÍTULO II RÉGIMEN DE TRANSICIÓN"]);
  assert.deepEqual(v1.provisions[6]!.path, ["ANEXO REGLAMENTO DE REGALÍAS MINERAS ESCALONADAS"]);
  assert.equal(v1.provisions[0]!.label, "Artículo 1");
  assert.ok(v1.provisions[0]!.text.startsWith("Apruébase el Reglamento"), "the “°.-” separator is not text");
  assert.match(v1.provisions[4]!.text, /"ARTÍCULO 22\.- Las provincias/, "quoted article 22 stays inside article 5");
  assert.match(v1.preamble, /Que el artículo 22 de la Ley/);
  const v2 = splitProvisions(fixture("ar-decree-v2.txt"), { language: "es" });
  assert.deepEqual(
    v2.provisions.map((p) => p.key),
    ["1", "2", "2bis", "4", "5", "6", "7", "anexo/1", "anexo/2"],
  );
  assert.equal(v2.provisions[2]!.label, "Artículo 2 bis");
  const result = compareProvisions(v1.provisions, v2.provisions);
  assert.deepEqual(summary(result), [
    "unchanged:1>1",
    "modified:2>2",
    "removed:3>-",
    "added:->2bis",
    "modified:4>4",
    "unchanged:5>5",
    "added:->6",
    "unchanged:6>7:renumbered",
    "unchanged:anexo/1>anexo/1",
    "modified:anexo/2>anexo/2",
  ]);
  assert.deepEqual(result.counts, { added: 2, modified: 3, removed: 1, unchanged: 4 });
  // Word diff for Latin text.
  assert.deepEqual(
    result.entries[4]!.diff!.filter((s) => s.op !== "equal"),
    [
      { op: "delete", text: "DOS" },
      { op: "insert", text: "TRES" },
      { op: "delete", text: "2" },
      { op: "insert", text: "3" },
    ],
  );
  assert.ok(
    result.entries[4]!.diff!.some((s) => s.op === "equal" && s.text === " ("),
    "words, not characters, are the diff unit",
  );
  assert.deepEqual(
    result.entries.at(-1)!.diff!.filter((s) => s.op !== "equal"),
    [
      { op: "delete", text: "trimestralmente" },
      { op: "insert", text: "mensualmente" },
    ],
  );
});

test("Spanish variants: Art. N°, ordinal words, único, accents and a lower-case reference", () => {
  const split = splitProvisions(
    [
      "ARTÍCULO PRIMERO.- Créase el Registro Provincial de Minas.",
      "ARTÍCULO SEGUNDO: El Registro dependerá de la Dirección de Minería.",
      "artículo 5 de la Ley 7.141 queda sin efecto.",
      "Art. 3° bis — Las inscripciones serán públicas.",
      "Artículo décimo.- De forma.",
    ],
    { language: "es" },
  ).provisions;
  assert.deepEqual(
    split.map((p) => [p.key, p.label]),
    [
      ["1", "Artículo primero"],
      ["2", "Artículo segundo"],
      ["3bis", "Art. 3 bis"],
      ["10", "Artículo décimo"],
    ],
  );
  assert.match(split[1]!.text, /artículo 5 de la Ley/);
  assert.deepEqual(
    splitProvisions(["Artículo único.- Apruébase el convenio."]).provisions.map((p) => [p.key, p.label]),
    [["1", "Artículo único"]],
  );
  assert.deepEqual(
    splitProvisions(["Capítulo Primero. Objeto", "Sección Primera", "Art. 1°.- Créase el registro.", "SECCIÓN 2ª.- INSCRIPCIÓN", "Art. 2°.- Será pública."], {
      language: "es",
    }).provisions.map((p) => p.path),
    [
      ["Capítulo Primero. Objeto", "Sección Primera"],
      ["Capítulo Primero. Objeto", "SECCIÓN 2ª.- INSCRIPCIÓN"],
    ],
  );
});

test("a line with a number the text does not go on from is no provision: an article of another law, or a misread number", () => {
  const labels = (lines: string[], language: string) => splitProvisions(lines, { language }).provisions.map((p) => [p.label, p.text]);
  assert.deepEqual(
    labels(
      [
        "ARTÍCULO 3.- Sustitúyese el artículo 22 de la Ley N° 100:",
        "ARTÍCULO 22.- El pago será trimestral.",
        "ARTÍCULO 4.- El registro será público.",
        "ARTÍCULO 5.- Comuníquese.",
      ],
      "es",
    ),
    [
      ["Artículo 3", "Sustitúyese el artículo 22 de la Ley N° 100:\nARTÍCULO 22.- El pago será trimestral."],
      ["Artículo 4", "El registro será público."],
      ["Artículo 5", "Comuníquese."],
    ],
  );
  assert.deepEqual(
    labels(["第三条 应当备案。", "第八条 应当监测。", "第五条 应当公开。", "第六条 自公布之日起施行。"], "zh-CN").map(([label]) => label),
    ["第三条", "第五条", "第六条"],
  );
  // An excerpt skips numbers and goes on from there; an annex that is not named begins anew.
  assert.deepEqual(
    labels(["第三条 应当备案。", "第十二条 应当监测。", "第十三条 应当公开。", "第三十条 自公布之日起施行。"], "zh-CN").map(([label]) => label),
    ["第三条", "第十二条", "第十三条", "第三十条"],
  );
  assert.deepEqual(
    labels(["第一条 应当备案。", "第四条 自公布之日起施行。", "第一条 表格一式两份。", "第二条 由申请人填写。"], "zh-CN").map(([label]) => label),
    ["第一条", "第四条"],
  );
  // One number skipped, but near the last: the article above it was misread, or belongs to another law.
  assert.deepEqual(
    labels(["第一条 应当备案。", "第三十条 情形除外。", "第三条 应当监测。", "第四条 自公布之日起施行。"], "zh-CN").map(([label]) => label),
    ["第一条", "第三条", "第四条"],
  );
  // The number behind a gap in the law stays, though a note below it names one of those left out.
  assert.deepEqual(
    labels(
      [
        "ARTÍCULO 1°.- Créase.",
        "ARTÍCULO 2°.- Será público.",
        "ARTÍCULOS 3° a 5°.- (Derogados).",
        "ARTÍCULO 6°.- Comuníquese.",
        "Artículo 5° - Texto anterior.",
      ],
      "es",
    ).map(([label]) => label),
    ["Artículo 1", "Artículo 2", "Artículo 6"],
  );
  // One of the numbers behind it alone can as well be that of the other law.
  assert.deepEqual(
    labels(["ARTÍCULO 19.- La falta de pago se rige por la Ley N° 100:", "ARTÍCULO 11.- Los plazos son los del Código."], "es").map(([label]) => label),
    ["Artículo 19"],
  );
});
test("the title of an annex: with a number, a mark or alone; with only a space before its name when the articles count from 1 below it", () => {
  const keys = (lines: string[], language: string) => splitProvisions(lines, { language }).provisions.map((p) => p.key);
  for (const [title, key] of [
    ["ANEXO RÉGIMEN DE FOMENTO", "anexo"],
    ["ANEXO REGLAMENTO", "anexo"],
    ["ANEXO I REGLAMENTO", "anexo-I"],
    ["ANEXO B", "anexo-B"],
    ["ANEXO: CÓDIGO DE CONDUCTA", "anexo"],
    ["ANEXO ÚNICO", "anexo"],
    ["ANEXO I - REGLAMENTO DE LA LEY N° 8.164 DE PROMOCIÓN DE LA ACTIVIDAD MINERA Y DESARROLLO DE PROVEEDORES LOCALES.", "anexo-I"],
    ["Anexo I - Reglamento del Registro Minero.", "anexo-I"],
    ["ANEXO N° 1 - REGLAMENTO", "anexo-1"],
    ["ANEXO NRO. 1 REGLAMENTO", "anexo-1"],
    ["ANEXO “A” REGLAMENTO", "anexo-A"],
    ["ANEXO I (Artículo 1°)", "anexo-I"],
    ["ANEXO I: reglamento de canteras", "anexo-I"],
    ["ANEXO I bis", "anexo-I"],
    ["ANEXO I a la Resolución N° 9/2026", "anexo-I"],
    ["Anexo del Decreto N° 9/2026", "anexo"],
    ["ANEXO I - REGLAMENTO DE HIGIENE,\nSEGURIDAD Y AMBIENTE", "anexo-I"],
    ["ANEXO II - DE LAS INFRACCIONES,\nSANCIONES Y RECURSOS", "anexo-II"],
    ["ANEXO I DE LA RESOLUCIÓN N° 12/2026,\nREGLAMENTO DE CANTERAS", "anexo-I"],
    ["Anexo I de la Resolución N° 12/2026,\nReglamento de Canteras", "anexo-I"],
  ] as const)
    assert.deepEqual(
      keys(["ARTÍCULO 1°.- Apruébase.", "ARTÍCULO 2°.- Comuníquese.", title, "ARTÍCULO 1°.- Objeto.", "ARTÍCULO 2°.- Alcance."], "es"),
      ["1", "2", `${key}/1`, `${key}/2`],
      title,
    );
  for (const [title, key] of [
    ["附件 2026年度总量控制方案", "附件"],
    ["附件：2026年度总量控制方案", "附件"],
    ["附件 某省采矿权出让管理办法", "附件"],
    ["附件2 某省采矿权出让管理办法", "附件-2"],
    ["附件２ 某省采矿权出让管理办法", "附件-2"],
    ["附件1-2 某省采矿权出让管理办法", "附件-1-2"],
    ["附件（二）某省采矿权出让管理办法", "附件-二"],
    ["（附件）某省采矿权出让管理办法", "附件"],
    ["附：某省采矿权出让管理办法", "附"],
    ["附录 某省采矿权出让管理办法", "附录"],
    ["附件：中华人民共和国某类矿产管理办法", "附件"],
    ["附件 中外合作勘查办法", "附件"],
    ["附件1中央和省级收益管理办法", "附件-1"],
    ["附件（一）所有权人登记办法", "附件-一"],
    ["附件一 一般示例废物管理办法", "附件-一"],
    ["附件 一般示例废物管理办法", "附件"],
    ["附件1 中牟县采矿权出让办法", "附件-1"],
    // A space between two characters is layout and gone before the title is looked at.
    ["附件一 中深层示例资源管理办法", "附件-一"],
    ["附件 中国有色示例协会管理办法", "附件"],
    ["附件1、2027年度示例考核办法", "附件-1"],
    ["附件12027年度示例考核办法", "附件-1"],
    ["附件1 第八条实施细则", "附件-1"],
    ["附件1：某省示例资源勘查、\n开采登记管理办法", "附件-1"],
  ] as const)
    assert.deepEqual(
      keys(["第一条 予以批准。", "第二条 自公布之日起施行。", title, "第一条 目的。", "第二条 范围。"], "zh-CN"),
      ["1", "2", `${key}/1`, `${key}/2`],
      title,
    );
  // A sentence that goes on with the word is none, also above the first article; the annex counts for itself, so nothing
  // is said about the numbers before it.
  for (const named of ["附件所列的样式填写", "附件中的表格填写", "附件1所附的说明执行", "附件1中有关标准执行", "附件1、附件2执行", "附件1和附件2执行"]) {
    assert.deepEqual(keys(["第一条 应当按照", named, "第二条 自公布之日起施行。"], "zh-CN"), ["1", "2"]);
    assert.deepEqual(keys(["申请人应当按照", named, "第一条 予以批准。", "第二条 自公布之日起施行。"], "zh-CN"), ["1", "2"]);
  }
  for (const named of [
    "Anexo de la presente",
    "ANEXO I que integra la presente",
    "Anexo I del presente acto",
    "Anexo I de la Resolución N° 5/2026,",
    "Anexo I de la Resolución N° 5/2026 por el siguiente:",
  ]) {
    assert.deepEqual(keys(["ARTÍCULO 1°.- Apruébase el", named, "ARTÍCULO 2°.- Comuníquese."], "es"), ["1", "2"]);
    assert.deepEqual(keys(["VISTO el Reglamento que figura como", named, "ARTÍCULO 1°.- Apruébase.", "ARTÍCULO 2°.- Comuníquese."], "es"), ["1", "2"]);
  }
  assert.deepEqual(keys(["第一条 予以批准。", "第三条 自公布之日起施行。", "附件", "第一条 目的。", "第二条 范围。", "第三条 解释。"], "zh-CN"), [
    "1",
    "3",
    "附件/1",
    "附件/2",
    "附件/3",
  ]);
  // Where the next article goes on from the one above, the annex is only named between the two, however plainly.
  for (const [language, lines] of [
    ["zh-CN", ["第一条 应当提交：", "附件1：申请表", "附件2 承诺书", "第二条 十日内答复。", "附件：", "第三条 自公布之日起施行。"]],
    [
      "es",
      ["ARTÍCULO 1°.- Se presentarán:", "ANEXO I: SOLICITUD", "ANEXO II - PLANILLA", "ARTÍCULO 2°.- Comuníquese.", "ANEXO III", "ARTÍCULO 3°.- Archívese."],
    ],
  ] as const) {
    const { provisions } = splitProvisions(lines, { language });
    assert.deepEqual(
      provisions.map((one) => [one.key, one.text.split("\n").length]),
      [
        ["1", 3],
        ["2", 2],
        ["3", 1],
      ],
    );
  }
  // An article of another act can be given anew without quotation marks, below the words that name the annex it stands in.
  for (const named of ["Anexo I de la Resolución N° 5/2020 de la Provincia,", "Anexo I de la Resolución N° 5/2020 de la Provincia"]) {
    const [first, second] = ["ARTÍCULO 1°.- Apruébase.", "ARTÍCULO 2°.- Sustitúyese el primer artículo del Reglamento vigente,"];
    assert.deepEqual(keys([first, second, named, "por este texto.", "ARTÍCULO 1°.- Objeto.", "ARTÍCULO 3°.- Comuníquese."], "es"), ["1", "2", "3"]);
    assert.deepEqual(keys([first, `${second} que figura en el`, named, "por este texto.", "ARTÍCULO 1°.- Objeto.", "ARTÍCULO 2°.- Alcance."], "es"), [
      "1",
      "2",
    ]);
  }
  // Below the last article the name of an annex may hold a comma when it ends like that of a rule, though its first article was misread.
  assert.deepEqual(keys(["第一条 甲。", "第二条 乙。", "附件1：关于加强勘查，促进增储上产的办法", "第一奈 丙。", "第二条 丁。", "第三条 戊。"], "zh-CN"), [
    "1",
    "2",
    "附件-1/2",
    "附件-1/3",
  ]);
  // Behind the last article nothing tells: a line that goes on behind a comma is no title there and stays in the text.
  const last = ["第一条 示例甲。", "第二条 收费标准由示例机关参照", "附件1分类表分别确定，并于2027年7月", "1日起施行。"];
  assert.equal(splitProvisions(last, { language: "zh-CN" }).provisions.at(-1)!.text, last.slice(1).join("\n").slice(4));
  // "Artículo Único" is the only one of a decree that approves an annex.
  assert.deepEqual(keys(["Artículo Único.- Apruébase el Reglamento.", "ANEXO I", "Artículo Primero.- Objeto.", "Artículo Segundo.- Alcance."], "es"), [
    "1",
    "anexo-I/1",
    "anexo-I/2",
  ]);
});

test("English act: Section N with titles, Part context, letter suffixes; removed and added sections", () => {
  const v1 = splitProvisions(fixture("en-royalty-act-v1.txt"), { language: "en" }),
    v2 = splitProvisions(fixture("en-royalty-act-v2.txt"), { language: "en" });
  assert.equal(v1.numbering, "en");
  assert.deepEqual(
    v1.provisions.map((p) => [p.key, p.label, p.heading]),
    [
      ["1", "Section 1", "Short title"],
      ["2", "Section 2", "Interpretation"],
      ["3", "Section 3", "Royalty payable"],
      ["4", "Section 4", "Exemptions"],
      ["5", "Section 5", "Commencement"],
    ],
  );
  assert.deepEqual(v1.provisions[2]!.path, ["PART 2 ROYALTY"]);
  assert.deepEqual(
    v2.provisions.map((p) => p.key),
    ["1", "2", "3", "3A", "5"],
  );
  const result = compareProvisions(v1.provisions, v2.provisions);
  assert.deepEqual(summary(result), ["unchanged:1>1", "unchanged:2>2", "modified:3>3", "removed:4>-", "added:->3A", "unchanged:5>5"]);
  const royalty = result.entries[2]!.diff!;
  assert.deepEqual(
    royalty.filter((s) => s.op !== "equal").map((s) => [s.op, s.text.trim().replace(/^\.\s*/, "")]),
    [
      ["delete", "5"],
      ["insert", "7"],
      ["insert", "(3) Interest accrues on unpaid royalty at the prescribed rate"],
    ],
  );
  assert.equal(
    royalty
      .filter((s) => s.op !== "delete")
      .map((s) => s.text)
      .join(""),
    provisionBody(v2.provisions[2]!),
  );
  assert.deepEqual(
    splitProvisions(["Article 1", "Scope of this Regulation.", "ARTICLE 2 Definitions apply."]).provisions.map((p) => p.label),
    ["Article 1", "Article 2"],
  );
});

test("documents without numbered provisions, identical revisions and stable set hashes", () => {
  const none = splitProvisions("关于做好矿产资源储量统计工作的通知\n各省、自治区、直辖市自然资源主管部门：\n现就有关事项通知如下。");
  assert.equal(none.numbering, null);
  assert.deepEqual(none.provisions, []);
  const a = splitProvisions(fixture("zh-mineral-law-v1.txt")).provisions,
    b = splitProvisions(fixture("zh-mineral-law-v1.txt").replaceAll("　", " ")).provisions;
  assert.equal(provisionSetHash(a), provisionSetHash(b), "layout whitespace does not change provisions");
  assert.deepEqual(compareProvisions(a, b).counts, { added: 0, modified: 0, removed: 0, unchanged: 11 });
  assert.equal(splitProvisions("第 一 条　国家保障矿产资源的合理开发利用。").provisions[0]!.label, "第一条", "PDF letter spacing");
  assert.equal(textSimilarity("同一文本", "同一文本"), 1);
  assert.deepEqual(diffText("", "新增"), [{ op: "insert", text: "新增" }]);
  assert.deepEqual(diffText("abc", "abc"), [{ op: "equal", text: "abc" }]);
});
