// Which documents a text names and which of their parts (TASK-1064): two ways of writing one citation are one document, a
// name that begins alike is another one, and a clause counts only where it stands beside the name. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { citesItself, clauseNamed, names, sameDocument } from "../modules/policy/backend/core/citations.ts";
import { holdsParts } from "../modules/policy/backend/core/document-parts.ts";

test("two citations are one document by its number or its whole name, never by a part of the name", () => {
  for (const [a, b] of [
    ["Ley 24.196", "Ley N° 24196"],
    ["resolución 55 del 21 de mayo de 2008", "Resolución N° 55/2008"],
    ["Código de Minería", "CÓDIGO DE MINERÍA"],
    ["《矿产资源法》", "《中华人民共和国矿产资源法》"],
    ["矿产资源法", "《中华人民共和国矿产资源法》"],
    ["《关于加强矿山安全的通知》", "《某省人民政府关于加强矿山安全的通知》"],
    ["《某办法》（国土资发〔2010〕5号）", "国土资发[2010]5号"],
    ["《某办法》（国土资发〔2010〕5号）", "《某办法》"],
    ["国务院令第999号", "中华人民共和国国务院令第999号"],
    ["应急管理部令第12号", "部令第12号"],
    ["《关于印发〈某办法〉的通知》", "关于印发《某办法》的通知"],
    ["《关于印发〈某办法〉的通知》（矿安〔2022〕4号）", "矿安〔2022〕4号"],
    ["《中华人民共和国矿产资源法》（2024年修订）", "矿产资源法（2024年修订）"],
    ["Decreto N° 456 de fecha 21 de mayo de 1997", "Decreto N° 456/97"],
  ] as const)
    assert.ok(sameDocument(a, b) && sameDocument(b, a), `${a} = ${b}`);
  for (const [a, b] of [
    ["Resolución N° 55/2008", "Resolución N° 55/2009"],
    ["Resolución N° 5/2008", "Disposición N° 5/2008"],
    ["Código de Minería", "Código de Minería de la Provincia"],
    ["《矿产资源法》", "《矿产资源法实施细则》"],
    ["《某省矿山安全条例》", "《关于修改〈某省矿山安全条例〉的决定》"],
    ["《矿山救援规程（试行）》", "《矿山救援规程》"],
    ["国土资发〔2010〕5号", "《某办法》"],
    ["矿安〔2022〕4号", "矿安综〔2022〕4号"],
    ["矿安〔2022〕4号", "矿安〔2022〕14号"],
    ["某部令第12号", "某部公告第12号"],
    ["某部公告2026年第12号", "某部公告2025年第12号"],
    ["关于修改《某办法》的决定", "《某办法》"],
    ["《某省转发关于加强矿山安全的通知》", "《关于加强矿山安全的通知》"],
    ["Decreto N° 456 de fecha 21 de mayo de 1997", "Decreto N° 456/1998"],
  ] as const)
    assert.ok(!sameDocument(a, b) && !sameDocument(b, a), `${a} ≠ ${b}`);
});

test("words name a document by its own number or its whole name", () => {
  for (const [words, citation, there] of [
    ["conforme las Leyes Nros. 24.196, 24.224 y 25.243", "Ley N° 24.224", true],
    ["las Resoluciones Nros. 5 y 7 de 2020", "Resolución N° 7/2020", true],
    ["el Decreto N° 5/2020", "Resolución N° 5/2020", false],
    ["según la Resolución N° RESOL-2021-17-APN-SM#MDP", "Resolución N° 17/2021", true],
    ["según la Acordada Nº 5/2020", "Acordada N° 5/2020", true],
    ["conforme al Código Aduanero", "Código de Minería", false],
    ["根据《矿产资源法实施细则》制定", "《矿产资源法》", false],
    ["根据《矿产资源法》和《矿产资源法实施细则》制定", "《矿产资源法》", true],
    ["根据矿产资源法制定", "《矿产资源法》", true],
    ["按照国土资发〔2010〕5号文件", "《某办法》（国土资发〔2010〕5号）", true],
    ["按照国土资发〔2010〕15号文件", "国土资发〔2010〕5号", false],
    ["按照国土\n资发〔2010〕5号文件", "国土资发〔2010〕5号", true],
    ["资发〔2010〕5号）", "国土资发〔2010〕5号", true],
    ["见资发〔2010〕5号）", "国土资发〔2010〕5号", false],
  ] as const)
    assert.equal(names(words, citation), there, `${words}: ${citation}`);
  assert.equal(names("la Ley N° 24.196", `Ley N° ${"9".repeat(20_000)}`), false, "no number at all");
});

test("a document is itself by its own number and its own name, not by one that its title mentions", () => {
  const notice = "自然资源部关于贯彻实施《中华人民共和国矿产资源法》有关事项的通知",
    issues = "关于印发《某省矿山安全办法》的通知";
  for (const [citation, title, number, itself] of [
    ["《中华人民共和国矿产资源法》", notice, "自然资规〔2026〕8号", false],
    ["自然资规〔2026〕8号", notice, "自然资规〔2026〕8号", true],
    ["《某省矿山安全办法》", issues, null, true],
    ["《关于印发〈某省矿山安全办法〉的通知》", issues, null, true],
    ["《某省矿山安全办法》（矿安〔2019〕2号）", issues, null, false],
    ["Resolución N° 77/2026", "RESOLUCIÓN N° 77/2026", "Resolución 77/2026", true],
    ["Resolución N° 12/2019", "Modificación de la Resolución N° 12/2019", "Resolución 77/2026", false],
    ["Código de Minería", "Modificación del Código de Minería", null, false],
    ["Código de Minería", "Código de Minería", null, true],
  ] as const)
    assert.equal(citesItself(citation, title, number), itself, `${citation}: ${title}`);
});

test("a clause of ours is held against the parts that the words name, in either language", () => {
  for (const [words, clause, there] of [
    ["el inciso a) del artículo 5° de la", "第5条a项", true],
    ["el inciso b) del artículo 5° de la", "第5条a项", false],
    ["los artículos 1º, 5º, 8º y 10 bis de la", "第5条、第10条之二", true],
    ["los artículos 5°, 8° y 10 bis de la", "第10条", false],
    ["los artículos 5° a 9° de la", "第5条至第9条", true],
    ["incisos a), b) y c) del art. 7° de la", "第7条a、c项", true],
    ["incisos a), b) y c) del art. 7° de la", "第7条d项", false],
    ["el segundo párrafo del artículo 22 de la", "第22条第二款", true],
    ["el cuarto párrafo del artículo 7° de la", "第7条第三款", false],
    ["el apartado iii) del inciso b) del artículo 7° de la", "第7条b项iii项", true],
    ["el punto 3.2 del Anexo I de la", "附件一第3.2项", true],
    ["el punto 3.2 del Anexo I de la", "附件一第3.1项", false],
    ["los Capítulos III y IV del Título Segundo de la", "第二编第三章、第四章", true],
    ["el Título II de la", "第III章", false],
    ["el Anexo II de la", "附件二", true],
    ["el Anexo II de la", "附件三", false],
    ["el Anexo de la", "附件一", false],
    ["第八条第一款（二）项、第十条至第十二条", "第8条第1款第2项、第10条至第12条", true],
    ["第八条", "第9条", false],
    ["第八条", "全文", false],
  ] as const)
    assert.equal(holdsParts(words, clause), there, `${words}: ${clause}`);
});

test("a clause belongs to the document whose name it stands beside", () => {
  const two = "ARTÍCULO 2°.- Sustitúyense el artículo 5° de la Ley N° 24.196 y el artículo 8° de la Ley N° 24.224.",
    title = "关于修改《某省矿山办法》的决定",
    changed = "第一条 将第五条第一款中的“三年”修改为“五年，并适用第六条”。";
  for (const [clause, citation, words, of, there] of [
    ["第5条", "Ley N° 24.196", two, "", true],
    ["第8条", "Ley N° 24.224", two, "", true],
    ["第5条", "Ley N° 24.224", two, "", false],
    ["第2条", "Ley N° 24.196", two, "", false],
    ["第22条第2款", "Ley N° 24.196", "Modifícase la Ley N° 24.196, en su artículo 22, segundo párrafo, que quedará así.", "", true],
    ["第八条", "《某省矿山办法》", "《某省矿山办法》第八条、第十条修改如下", title, true],
    ["第5条", "《某省矿山办法》", changed, title, true],
    ["第1条", "《某省矿山办法》", changed, title, false],
    ["第6条", "《某省矿山办法》", changed, title, false],
    // What stands between the name and the clause belongs to somebody else.
    ["第9条", "《矿产资源法》", "违反《矿产资源法》和本办法第九条规定的，由县级以上主管部门责令改正。", "", false],
    ["第3条", "《矿产资源法》", "按照《矿产资源法》规定取得采矿权，且符合本办法第三条条件的，可以申请。", "", false],
    ["第42条", "《矿产资源法》", "依照《矿产资源法》《行政许可法》第四十二条的规定办理。", "", false],
    ["第42条", "《行政许可法》", "依照《矿产资源法》《行政许可法》第四十二条的规定办理。", "", true],
    ["第2条", "Ley N° 24.196", "Quienes no cumplan el artículo 2° de la presente resolución perderán los beneficios de la Ley N° 24.196.", "", false],
    ["附件一", "Ley N° 24.196", "Deberán presentar el formulario del Anexo I de la presente medida a los fines de la Ley N° 24.196.", "", false],
    ["第8条", "Ley N° 24.196", "Se regirá por la Ley N° 24.196, el artículo 8° del Decreto N° 2.686/1993 y la Resolución N° 89/2019.", "", false],
    ["第8条", "Decreto N° 2686/1993", "Se regirá por la Ley N° 24.196, el artículo 8° del Decreto N° 2.686/1993 y la Resolución N° 89/2019.", "", true],
    [
      "第3条a项",
      "Ley N° 24.196",
      "La solicitud que no reúna los requisitos del artículo 3°, incisos a) y b), será rechazada, sin perjuicio de la Ley N° 24.196.",
      "",
      false,
    ],
    ["第3条", "Ley N° 24.196", "Los sujetos comprendidos en la Ley N° 24.196 y en el artículo 3° del presente decreto deberán inscribirse.", "", false],
    // Only what is tied to its name: a clause that is joined to it, or stands before or behind it in another part of the sentence, is this document's own.
    ["第1条", "Ley N° 24.585", "Lo dispuesto en el artículo 1° y en la Ley N° 24.585 será de cumplimiento obligatorio.", "", false],
    ["第1条", "Ley N° 24.585", "El incumplimiento del artículo 1° y de la Ley N° 24.585 dará lugar a sanciones.", "", false],
    ["第1条", "Ley N° 24.585", "Sin perjuicio de lo dispuesto en la Ley N° 24.585, el artículo 1° se aplicará a los trámites iniciados.", "", false],
    ["第1条", "Ley N° 24.585", "En los términos de la Ley N° 24.585, en el artículo 1° se fijan los plazos.", "", false],
    ["附件一", "Ley N° 24.585", "Según la Ley N° 24.585, el Anexo I detalla la información que deberá presentar el titular.", "", false],
    ["第5条", "Ley N° 24.585", "Conforme a la Ley N° 24.585, artículo 5°, se presentará el informe.", "", true],
    ["第5条", "Ley N° 24.585", "La Ley N° 24.585 en su artículo 5° dispone lo contrario.", "", true],
    ["第5条b项", "Ley N° 24.585", "Según el artículo 5°, inciso b), de la Ley N° 24.585, se presentará el informe.", "", true],
    ["第2条", "Resolución N° 5/2020", "Sustitúyese el artículo 2° del Anexo aprobado por la Resolución N° 5/2020.", "", true],
    ["第八条", "《矿产资源法》", "依照《矿产资源法》，第八条所列情形从其规定。", "", false],
    ["第八条", "《矿产资源法》", "除第八条和《矿产资源法》另有规定外，按本办法执行。", "", false],
    [
      "第3条",
      "Ley N° 24.196",
      "Los sujetos comprendidos en la Ley N° 24.196, el artículo 3° del presente decreto y sus anexos deberán inscribirse.",
      "",
      false,
    ],
  ] as const)
    assert.equal(clauseNamed(clause, citation, words, of), there, `${clause}: ${citation}`);
});
