// TASK-1064: what a program reads from an official text by itself — when it begins to apply, for how long, until when
// comments are taken and where they go, which documents it ends or amends, and in which clause that stands. No model.
// Every text here is made up in the wording Argentine gazettes and Chinese ministries use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Policy } from "@amp/contracts/http/public";
import { argentineLifecycle } from "../modules/policy/backend/core/ar-lifecycle.ts";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { partTold } from "../modules/policy/backend/core/lifecycle.ts";
import { hanNumeral, placeAt, placesOf } from "../modules/policy/backend/core/places.ts";
import { addMonths, writtenDates } from "../modules/policy/backend/core/written-dates.ts";
import { chineseLifecycle } from "../modules/policy/backend/core/zh-lifecycle.ts";
import { briefAlone } from "../modules/policy/backend/laws/from-policy.ts";
import { basicPolicy } from "../modules/policy/backend/publication/policies-project.ts";
import { dateNotes, knownFacts, quotedFacts, readFacts, readQuotes, withInstrumentFacts } from "../modules/policy/backend/publication/read-facts.ts";

const daysOf = (text: string) => writtenDates(text).map(({ date }) => date);

test("whole dates in every spelling official texts use, and nothing that only looks like one", () => {
  assert.deepEqual(daysOf("el 1° de enero de 2027, 15 de Diciembre de 2026 y 3 de marzo del 2027"), ["2027-01-01", "2026-12-15", "2027-03-03"]);
  assert.deepEqual(daysOf("SALTA, 14 DIC. 2026 / 03/11/2026 / 3-11-2026 / 2026-11-04"), ["2026-12-14", "2026-11-03", "2026-11-03", "2026-11-04"]);
  assert.deepEqual(daysOf("a los tres días del mes de noviembre del año dos mil veintiséis"), ["2026-11-03"]);
  assert.deepEqual(daysOf("自2026年3月5日起，至二〇二八年十二月三十一日；2026 年 7 月 1 日"), ["2026-03-05", "2028-12-31", "2026-07-01"]);
  assert.deepEqual(daysOf("November 4, 2026 and 5 December 2026"), ["2026-11-04", "2026-12-05"]);
  // No such day, no day, a file number, a year of which only the beginning was read.
  assert.deepEqual(daysOf("31/02/2026, 2026年2月30日, noviembre de 2026, 2026年6月, EX-2026-01-02345678, 1.2.2026.4"), []);
  assert.deepEqual(daysOf("a los tres días del mes de noviembre del año dos mil"), ["2000-11-03"]);
  assert.deepEqual(daysOf("a los tres días del mes de noviembre del año dos mil ▯▯▯▯"), []);
  assert.deepEqual([addMonths("2026-01-31", 1), addMonths("2026-11-30", 3), addMonths("2024-02-29", 12)], ["2026-02-28", "2027-02-28", "2025-02-28"]);
});

const HEADING =
  "Ciudad de Buenos Aires, 03/11/2026\nVISTO el Expediente N° EX-2026-1-APN, y CONSIDERANDO:\nQue corresponde actualizar el régimen.\nRESUELVE:\n";
const argentine = (body: string, draft = false) =>
  argentineLifecycle({ text: `${HEADING}ARTÍCULO 1°.- Apruébase.\n${body}`, publicationDate: "2026-11-05", draft });
const OWN_START = "\nARTÍCULO 8°.- La presente medida entrará en vigencia el día de su publicación en el Boletín Oficial.";

test("Argentina: the day an instrument begins to apply, however the clause names it", () => {
  for (const [clause, date, basis] of [
    ["El presente decreto entrará en vigencia el día de su publicación en el BOLETÍN OFICIAL.", "2026-11-05", "stated"],
    ["La presente norma entrará en vigencia a partir de su publicación en el Boletín Oficial de la República Argentina.", "2026-11-05", "stated"],
    ["Las disposiciones de la presente medida entrarán en vigencia a partir de la fecha de su publicación.", "2026-11-05", "stated"],
    ["El presente decreto entrará en vigencia el día siguiente al de su publicación en el Boletín Oficial.", "2026-11-06", "stated"],
    ["El presente Decreto N° 900/2026 entrará en vigencia el 15 de noviembre de 2026.", "2026-11-15", "stated"],
    ["La presente Resolución 5/2026 regirá a partir del día de su publicación en el Boletín Oficial.", "2026-11-05", "stated"],
    ["La presente medida entrará en vigencia a partir de su dictado.", "2026-11-03", "counted"],
    ["La presente tendrá vigencia a partir de la fecha de su firma.", "2026-11-03", "counted"],
    ["La presente resolución entrará en vigencia a los SEIS (6) meses de su publicación.", "2027-05-05", "counted"],
    ["La presente regirá desde el 15 de diciembre de 2026.", "2026-12-15", "stated"],
    ["La presente resolución entrará en vigencia a los 30 (treinta) días de su publicación en el Boletín Oficial.", "2026-12-05", "counted"],
    ["La presente resolución será de aplicación a partir del 1° de enero de 2027.", "2027-01-01", "stated"],
    ["Fíjase la vigencia de la presente medida a partir del 1° de enero de 2027.", "2027-01-01", "stated"],
    ["Entrará en vigencia la presente resolución a partir del 1° de diciembre de 2026.", "2026-12-01", "stated"],
    ["Establécese que las modificaciones introducidas por la presente entrarán en vigencia el 1° de diciembre de 2026.", "2026-12-01", "stated"],
    ["La presente tendrá efectos retroactivos al 1° de octubre de 2026.", "2026-10-01", "stated"],
    // One article later than the rest.
    [
      "La presente entrará en vigencia el 1° de diciembre de 2026, con excepción del artículo 4°, que entrará en vigencia el 1° de marzo de 2027.",
      "2026-12-01",
      "stated",
    ],
    // Silence: the Civil and Commercial Code fills in.
    ["Comuníquese, publíquese y archívese.", "2026-11-14", "legal_default"],
  ] as const) {
    const { vigencia, begins } = argentine(`ARTÍCULO 2°.- ${clause}`);
    assert.deepEqual([vigencia?.date, vigencia?.basis, begins], [date, basis, null], clause);
    assert.equal(vigencia?.how !== null, basis === "counted", clause);
  }
  // A text that speaks of the beginning of anything is not silent: the reader is sent to it, and no day is worked out.
  for (const clause of [
    "Los certificados emitidos en virtud de la presente tendrán vigencia a partir del 1° de enero de 2027.",
    "El permiso regirá a partir de la notificación, y los plazos se computarán desde la entrada en vigencia de la presente.",
  ]) {
    const { vigencia, begins } = argentine(`ARTÍCULO 2°.- ${clause}`);
    assert.deepEqual([vigencia, begins?.zh, begins?.by], [null, null, null], clause);
  }
});

test("Argentina: a decision about one company does not begin on the day a silent rule would", () => {
  const approval = (more: string) =>
    `${HEADING}ARTÍCULO 1°.- Apruébase la solicitud de adhesión presentada por COBRE ANDINO S.A. (CUIT N° 30-00000000-0) para su proyecto minero.\n${more}`;
  const facts = (text: string) => {
    const originalTitle = "Resolución 900/2026",
      gate = classifyInstrument({ title: originalTitle, number: null, issuer: "MINISTERIO DE ECONOMÍA", text, language: "es" });
    const officialUrl = "https://www.boletinoficial.gob.ar/detalleAviso/primera/900/20261105";
    return readFacts({ jurisdiction: "AR", publicationDate: null, officialUrl, originalTitle }, { text, confirmed: text }, gate);
  };
  const silent = facts(approval("ARTÍCULO 2°.- Comuníquese."));
  assert.equal(silent!.lifecycle.vigencia, null);
  assert.deepEqual(dateNotes(silent), ["原文没有写从哪天起生效。这类只针对具体企业的决定，一般从通知企业时起生效。"]);
  assert.ok(knownFacts(silent).includes(dateNotes(silent)[0]!));
  // What it says of itself is told as ever.
  const stated = facts(approval("ARTÍCULO 2°.- La presente entrará en vigencia el día de su publicación en el Boletín Oficial."));
  assert.deepEqual([stated!.lifecycle.vigencia?.date, dateNotes(stated)], ["2026-11-05", []]);
});

test("Argentina: a clause without a day is told in its words, never as the day a silent text would begin", () => {
  const { vigencia, begins } = argentine(
    "ARTÍCULO 2°.- Esta resolución general entrará en vigencia a los DIEZ (10) días hábiles contados a partir de su publicación en el Boletín Oficial.",
  );
  assert.equal(vigencia, null);
  assert.equal(begins?.zh, "公布后满 10 个工作日起施行");
  // Not before the days have passed, holidays included.
  assert.ok(begins!.by! > "2026-11-19");
  for (const clause of [
    // One of the two numbers is wrong.
    "La presente entrará en vigencia a los DIEZ (30) días de su publicación.",
    // Something else begins on that day.
    "Los artículos 3° y 4° entrarán en vigencia el 1 de enero de 2027.",
    "La presente entrará en vigencia una vez constituido el registro.",
    "El Régimen aprobado por el artículo 1° de la presente entrará en vigencia el 1° de diciembre de 2026.",
    "La presente resolución entrará en vigencia a partir de la firma del convenio con la Provincia.",
    // In words that no rule here reads.
    "Con vigencia al 1° de abril de 2026 y hasta el 30 de septiembre del mismo año, fíjense los aranceles.",
    // Nothing closes the quotation: whose clause it is, nobody can say.
    "Sustitúyese el artículo 7° de la Ley N° 1234 por el siguiente: “ARTÍCULO 7°.- La presente ley regirá a partir del 1° de enero de 2021.",
  ]) {
    const read = argentine(`ARTÍCULO 2°.- ${clause}`);
    assert.deepEqual([read.vigencia, read.begins?.zh ?? null, !!read.begins], [null, null, true], clause);
  }
  // Nor the day of the rules that are still to come.
  for (const [clause, zh] of [
    ["El presente régimen entrará en vigencia a los SESENTA (60) días de la publicación de su reglamentación.", "实施细则公布后满 60 天起施行"],
    ["La presente ley entrará en vigencia a partir de la publicación en el Boletín Oficial de su reglamentación.", "实施细则公布当天起施行"],
  ] as const) {
    const read = argentine(`ARTÍCULO 2°.- ${clause}`);
    assert.deepEqual([read.vigencia, read.begins?.zh, read.begins?.by], [null, zh, null], clause);
  }
  // Words of another instrument, in quotation marks, are not this one's.
  const quoted = argentine(
    "ARTÍCULO 2°.- Sustitúyese el artículo 9° de la Ley N° 1234 por el siguiente: “ARTÍCULO 9°.- La presente entrará en vigencia el 1 de enero de 2020”.",
  );
  assert.deepEqual([quoted.vigencia, quoted.begins], [null, null]);
  for (const [open, close] of ["“”", "«»", '""'])
    assert.equal(
      argentine(
        `ARTÍCULO 2°.- Sustitúyese el artículo 9° de la Ley N° 1234 por el siguiente: ${open}ARTÍCULO 9°.- La presente ley entrará en vigencia el 1 de enero de 2020.${close}${OWN_START}`,
      ).vigencia?.date,
      "2026-11-05",
      open,
    );
});

test("Argentina: how long it applies", () => {
  const until = argentine("ARTÍCULO 2°.- La presente entrará en vigencia el 1 de enero de 2027 y hasta el 31 de diciembre de 2028.");
  assert.deepEqual([until.vigencia?.date, until.validity?.until, until.validity?.how], ["2027-01-01", "2028-12-31", null]);
  const years = argentine(
    "ARTÍCULO 2°.- La presente entrará en vigencia el día de su publicación. ARTÍCULO 3°.- La presente medida tendrá una vigencia de DOS (2) años.",
  );
  // As the Civil Code counts, art. 6: the first day is none of them, and years go from date to date.
  assert.deepEqual([years.validity?.zh, years.validity?.until], ["有效期 2 年", "2028-11-05"]);
  assert.match(years.validity!.how!, /推算.*第6条/);
  for (const [clause, zh, end] of [
    ["La presente medida tendrá vigencia por el plazo de CIENTO OCHENTA (180) días a partir de su publicación.", "有效期 180 天", "2027-05-04"],
    ["La presente resolución tendrá una vigencia de 2 (dos) años contados a partir de su publicación en el Boletín Oficial.", "有效期 2 年", "2028-11-05"],
    ["La presente medida tendrá una vigencia de UN (1) año y medio a partir de su publicación.", "有效期 18 个月", "2028-05-05"],
    ["La presente medida regirá hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
  ] as const) {
    const { vigencia, validity } = argentine(`ARTÍCULO 2°.- ${clause}`);
    assert.deepEqual([validity?.zh, validity?.until], [zh, end], clause);
    // Two years from its publication: then it holds from that day, and not from the one on which a silent text begins.
    if (clause.includes("publicación")) assert.equal(vigencia?.date, "2026-11-05", clause);
  }
  // How long something else lasts, although the sentence has the words for this one in it.
  for (const clause of [
    "El permiso tendrá una vigencia de DOS (2) años.",
    "El certificado otorgado conforme la presente resolución tendrá una validez de UN (1) año.",
    "El registro creado por la presente tendrá una duración de CINCO (5) años.",
    "La información presentada en los términos de la presente tendrá el carácter de declaración jurada.",
  ]) {
    const read = argentine(`ARTÍCULO 2°.- ${clause}${OWN_START}`);
    assert.deepEqual([read.validity, read.vigencia?.date], [null, "2026-11-05"], clause);
  }
});

test("Argentina: where a part of it ends on another day, no day is told as the last one of all of it", () => {
  const UNTIL = "La presente resolución entrará en vigencia el 1° de enero de 2027 y regirá hasta el 31 de diciembre de 2028",
    YEARS = "La presente medida tendrá una vigencia de DOS (2) años a partir de su publicación";
  const ends = (clause: string) => {
    const { validity } = argentine(`ARTÍCULO 2°.- ${clause}`);
    return validity && [validity.zh, validity.until];
  };
  for (const clause of [
    `${UNTIL}, excepto el artículo 3°.`,
    `${UNTIL}, con excepción de lo dispuesto en el artículo 3°, que regirá hasta el 31 de diciembre de 2029.`,
    `${UNTIL}; el artículo 3° tendrá vigencia permanente.`,
    `${UNTIL}. El artículo 3° regirá hasta el 31 de diciembre de 2029.`,
    `${YEARS}. Los artículos 3° y 4° de la presente tendrán una vigencia de TRES (3) años.`,
    `${YEARS}. La vigencia del Anexo II será de TRES (3) años.`,
    `${YEARS}, y el artículo 3° hasta el 31 de diciembre de 2029.`,
    `${YEARS}.\nARTÍCULO 3°.- El artículo 1° de la presente vencerá el 31 de diciembre de 2029.`,
    "Con excepción del artículo 3°, la presente resolución regirá hasta el 31 de diciembre de 2028.",
    "La presente resolución entrará en vigencia el 1° de enero de 2027. El artículo 3° regirá hasta el 31 de diciembre de 2029.",
  ])
    assert.deepEqual(ends(clause), [null, null], clause);
  // Another act's article, a part that begins later, what the end is without prejudice to, a longer time that may be given.
  for (const more of [
    ". El artículo 3° del Decreto N° 300/2024 regirá hasta el 31 de diciembre de 2029.",
    ". El artículo 3° entrará en vigencia el 1° de julio de 2027.",
    ", sin perjuicio de lo dispuesto en el artículo 3°.",
    ", prorrogable por igual período.",
  ])
    assert.deepEqual(ends(YEARS + more), ["有效期 2 年", "2028-11-05"], more);
});

test("Argentina: every instrument a list repeals, with the year that says which one it is", () => {
  const { targets } = argentine(
    "ARTÍCULO 2°.- Deróganse las resoluciones 71 del 21 de mayo de 2009 y 95 del 3 de agosto de 2009, ambas de la ex Secretaría de Minería, 12 del 9 de abril de 2021 (RESOL-2021-12-APN-SM#MDP); y 61 (RESOL-2022-61-APN-SM#MEC).\n" +
      "ARTÍCULO 3°.- Déjase sin efecto el artículo 4° de la resolución 30/2018 de la entonces Secretaría de Minería.\n" +
      "ARTÍCULO 4°.- Abrogar la Resolución General N° 1.234 de la Administración Federal.\n" +
      "ARTÍCULO 5°.- Sustitúyese el Anexo del Decreto N° 1500 del 9 de septiembre de 1997 por el que se aprueba en los términos de la Ley N° 24.196.\n" +
      "ARTÍCULO 6°.- Incorporar al Régimen a la empresa en los términos del artículo 8° del Anexo del Decreto N° 700/99.",
  );
  assert.deepEqual(
    targets.map(({ relation, citation, clauses }) => `${relation === "repeals" ? "−" : "±"} ${citation}${clauses ? ` · ${clauses.join()}` : ""}`),
    [
      "− Resolución N° 71/2009",
      "− Resolución N° 95/2009",
      "− Resolución N° 12/2021",
      "− Resolución N° 61/2022",
      "− Resolución N° 30/2018 · 第4条",
      "− Resolución General N° 1234",
      "± Decreto N° 1500/1997 · 附件",
    ],
  );
});

test("Argentina: a repeal is one of the instrument, or of the parts it names, and never of what the instrument did", () => {
  const told = (sentence: string) =>
    argentine(`ARTÍCULO 2°.- ${sentence}`).targets.map(
      ({ relation, citation, clauses }) => `${relation} ${citation}${clauses ? ` · ${clauses.join("、")}` : ""}`,
    );
  for (const [sentence, ...expected] of [
    ["Déjase sin efecto la suspensión dispuesta por la Resolución N° 33/2025."],
    ["Déjase sin efecto la designación efectuada mediante el Decreto N° 12/2025."],
    ["Sustitúyese la garantía prevista en la Ley N° 24.196 por una póliza de seguro."],
    ["Derógase toda norma que se oponga a la Ley N° 24.196."],
    ["Derógase, a partir de la entrada en vigencia de la presente medida, la Resolución N° 33 del 5 de mayo de 2025.", "repeals Resolución N° 33/2025"],
    ["Déjanse sin efecto los artículos 3°, 4° y 7° de la Resolución N° 33/2025 y sus modificatorias.", "repeals Resolución N° 33/2025 · 第3条、第4条、第7条"],
    ["Derógase el inciso d) del artículo 45 del Anexo I al Decreto N° 300/24.", "repeals Decreto N° 300/2024 · 附件一第45条d项"],
    ["Derógase la Ley N° 100, sus normas reglamentarias y la Ley N° 200.", "repeals Ley N° 100", "repeals Ley N° 200"],
    ["Sustitúyense los artículos 5° a 8° de la Ley N° 24.196 por los siguientes:", "updates Ley N° 24.196 · 第5条至第8条"],
    ["Incorpórase como artículo 7° bis de la Ley N° 24.196 el siguiente:", "updates Ley N° 24.196 · 第7条之二"],
    ["Sustitúyese el artículo 27 de la Reglamentación aprobada por el Decreto N° 300/24 por el siguiente:", "updates Decreto N° 300/2024 · 第27条"],
    ["Sustitúyese el anexo al artículo 1º de la resolución 30/2018 por el que se agrega.", "updates Resolución N° 30/2018 · 第1条的附件"],
    ["Rectifícase el artículo 2° de la Resolución N° 5/2026.", "updates Resolución N° 5/2026 · 第2条"],
  ] as const)
    assert.deepEqual(told(sentence), expected, sentence);
  // What several articles do to one instrument is told together; repealed as a whole is more than some of it.
  assert.deepEqual(
    told(
      "Sustitúyese el artículo 5° de la Ley N° 24.196.\nARTÍCULO 3°.- Incorpórase como artículo 9° de la Ley N° 24.196 el siguiente.\nARTÍCULO 4°.- Derógase la Ley N° 24.196.",
    ),
    ["updates Ley N° 24.196 · 第5条、第9条", "repeals Ley N° 24.196"],
  );
  assert.deepEqual([partTold(null), partTold(["部分条文"]), partTold(["第5条", "部分条文"])], [null, "部分条文", "第5条等部分条文"]);
  assert.equal(partTold(["第1条", "第2条", "第3条", "第4条", "第5条"]), "第1条、第2条、第3条、第4条等");
  assert.equal(partTold(["附件一第3条f项", "附件一第47条", "第5条", "附件二第1条"]), "第5条、附件一第3条f项、第47条、附件二第1条");
  assert.equal(partTold(["附件一", "附件一第3条"]), "附件一、附件一第3条");
});

test("Argentina: a call for comments gives its period and its address", () => {
  const { comment } = argentine(
    "ARTÍCULO 2°.- Publíquese el inicio de la evaluación del Informe de Impacto Ambiental del proyecto SALAR AZUL.\nARTÍCULO 3°.- Habilítese la recepción de consultas y observaciones sobre dicho Informe a través del enlace https://www.example.gob.ar/consulta/form.php, durante quince (15) días hábiles contados desde su publicación en el Boletín Oficial, conforme a los considerandos.",
  );
  assert.deepEqual([comment?.zh, comment?.until, comment?.where], ["公布后 15 个工作日内可以提意见", null, ["https://www.example.gob.ar/consulta/form.php"]]);
  const dated = argentine(
    "ARTÍCULO 2°.- Invítase a presentar opiniones y propuestas sobre el proyecto de resolución que como Anexo I forma parte de la presente, hasta el 15/01/2027 en consultas@example.gob.ar.",
  ).comment;
  assert.deepEqual([dated?.until, dated?.how, dated?.where], ["2027-01-15", null, ["consultas@example.gob.ar"]]);
  // “Aportes” are contributions to a fund, “propuestas” are bids: only where a draft is put up is such a day one for comments.
  const proposals = "ARTÍCULO 3°.- Las propuestas deberán presentarse hasta el 15 de enero de 2027 en la sede de la Secretaría.",
    putUp = `ARTÍCULO 2°.- Sométese a consulta pública el proyecto de resolución que como Anexo I forma parte de la presente.\n${proposals}`;
  assert.deepEqual([argentine(proposals).comment, argentine(proposals, true).comment, argentine(putUp, true).comment?.until], [null, null, "2027-01-15"]);
  for (const sentence of [
    "Las empresas deberán acreditar el pago de los aportes al Fondo presentando la constancia hasta el 15 de enero de 2027.",
    "Los titulares deberán presentar sus observaciones al acta hasta el 15 de enero de 2027.",
    "Los interesados podrán presentar observaciones al pliego de la licitación hasta el 15 de enero de 2027.",
  ])
    assert.equal(argentine(`ARTÍCULO 2°.- ${sentence}`).comment, null, sentence);
  assert.equal(argentine("ARTÍCULO 2°.- El interesado podrá formular su descargo en el plazo de DIEZ (10) días hábiles.").comment, null);
});

const chinese = (...lines: string[]) => chineseLifecycle({ text: lines.join("\n"), publicationDate: "2026-07-16" });
const chineseDraft = (...lines: string[]) => chineseLifecycle({ text: lines.join("\n"), publicationDate: "2026-07-16", draft: true });
const NOTICE = ["各省、自治区、直辖市自然资源主管部门：", "为规范矿山管理，现将有关事项通知如下。"] as const;
const SIGNED = ["自然资源部", "2026年6月24日"] as const;

test("China: 自…起施行 with its own date, or from the date under the document", () => {
  for (const [clause, date, basis] of [
    ["本通知自2026年8月1日起施行。", "2026-08-01", "stated"],
    ["第三十条　本办法由自治区自然资源厅负责解释，自 2026 年 8 月 1 日起实施，有效期5年。", "2026-08-01", "stated"],
    ["本通知自二〇二六年八月一日起执行。", "2026-08-01", "stated"],
    ["本通知自印发之日起施行。", "2026-06-24", "counted"],
    ["本意见自发布之日起实施，有效期五年。", "2026-06-24", "counted"],
    ["本办法自公布之日起30日后施行。", "2026-07-24", "counted"],
    ["本标准自发布之日起六个月后实施。", "2026-12-24", "counted"],
    ["本办法经省人民政府同意后自印发之日起施行。", "2026-06-24", "counted"],
    ["本通知有效期为5年，自2026年8月1日起施行。", "2026-08-01", "stated"],
    ["本通知自2026年8月1日起施行（有效期5年）。", "2026-08-01", "stated"],
    ["本通知执行期限为2026年1月1日至2027年12月31日。", "2026-01-01", "stated"],
  ] as const) {
    const { vigencia, signature } = chinese(...NOTICE, clause, ...SIGNED);
    assert.deepEqual([vigencia?.date, vigencia?.basis, signature?.date], [date, basis, "2026-06-24"], clause);
  }
  // The order that issues a rule, and the line under the title of one printed without its order.
  const order = chinese(
    "《矿山管理条例》已经2026年4月3日国务院第70次常务会议通过，现予公布，自2026年7月1日起施行。",
    "总理 某某",
    "2026年4月20日",
    "第一条 为了规范管理，制定本条例。",
  );
  assert.deepEqual([order.sanction?.date, order.signature?.date, order.vigencia?.date], ["2026-04-03", "2026-04-20", "2026-07-01"]);
  const heading = chinese(
    "（2025年3月18日自然资源部令第99号公布 经2025年3月6日自然资源部第4次部务会议审议通过 自2025年5月1日起施行）",
    "第一条 为了规范管理，制定本办法。",
  );
  assert.deepEqual([heading.sanction?.date, heading.signature?.date, heading.vigencia?.date], ["2025-03-06", "2025-03-18", "2025-05-01"]);
});

test("China: what is not the document's own beginning gives no day", () => {
  for (const clause of [
    "《矿山安全条例》自2026年8月1日起施行后，原有规定不再适用。",
    "新建矿山自2026年8月1日起执行新的标准。",
    "采矿权人应当自收到通知之日起30日内执行。",
    "依照本条例订立的出让合同自双方签字之日起生效。",
    "依照本办法取得的许可证，自颁发之日起生效。",
    "本办法施行前已取得的矿业权，自2027年1月1日起执行。",
    "现将有关事项通知如下：凡新建矿山，自2026年8月1日起执行。",
  ])
    assert.deepEqual([chinese(...NOTICE, clause, ...SIGNED).vigencia, chinese(...NOTICE, clause, ...SIGNED).begins], [null, null], clause);
  // Some of it begins on that day: that the original says more is told, and no day.
  for (const clause of ["本办法第十条自2027年1月1日起施行。", "上述规定自2026年8月1日起执行。"]) {
    const { vigencia, begins } = chinese(...NOTICE, clause, ...SIGNED);
    assert.deepEqual([vigencia, begins?.zh ?? null, begins?.by ?? null, !!begins], [null, null, null, true], clause);
  }
  // A day years before the document was made is that of a text printed with it.
  const old = chinese(...NOTICE, "本办法自2020年1月1日起施行。", ...SIGNED);
  assert.deepEqual([old.vigencia, old.begins?.zh ?? null, !!old.begins], [null, null, true]);
  // The rules it waits for are not out: it has not begun because it was published itself.
  const waiting = chinese(...NOTICE, "本办法自实施细则发布之日起施行。", ...SIGNED);
  assert.deepEqual([waiting.vigencia, waiting.begins?.zh, waiting.begins?.by], [null, "自实施细则发布之日起施行", null]);
  // Two days: which is the document's, no rule can tell.
  const two = chinese(...NOTICE, "本通知自2026年8月1日起施行。", ...SIGNED, "矿山管理办法", "第九条 本办法自2027年1月1日起施行。");
  assert.deepEqual([two.vigencia, two.begins?.zh], [null, null]);
  // Without a date of its own the day it was put on the site is not the day it was issued; it has begun by then.
  const undated = chinese(...NOTICE, "本通知自印发之日起施行。");
  assert.deepEqual([undated.vigencia, undated.begins?.zh, undated.begins?.by], [null, "自印发之日起施行", "2026-07-16"]);
  const working = chinese(...NOTICE, "本办法自公布之日起10个工作日后施行。", ...SIGNED);
  assert.deepEqual([working.vigencia, working.begins?.zh], [null, "自公布之日起10个工作日后施行"]);
});

test("China: how long it applies, and not how long a licence does", () => {
  const validity = (clause: string) => chinese(...NOTICE, clause, ...SIGNED).validity;
  assert.deepEqual(
    [validity("本办法自2026年3月5日起施行，有效期2年。")?.zh, validity("本办法自2026年3月5日起施行，有效期2年。")?.until],
    ["有效期 2 年", "2028-03-04"],
  );
  for (const [length, zh, until] of [
    ["6个月", "有效期 6 个月", "2027-01-31"],
    ["半年", "有效期 6 个月", "2027-01-31"],
    ["一年半", "有效期 18 个月", "2028-01-31"],
    ["三年零六个月", "有效期 42 个月", "2030-01-31"],
    ["十年", "有效期 10 年", "2036-07-31"],
  ] as const) {
    const read = validity(`本通知自2026年8月1日起施行，有效期${length}。`);
    assert.deepEqual([read?.zh, read?.until], [zh, until], length);
  }
  assert.equal(validity("本通知自印发之日起施行，有效期至2030年12月31日。")?.until, "2030-12-31");
  assert.equal(validity("本通知自2026年1月1日起执行至2027年12月31日止。")?.until, "2027-12-31");
  assert.equal(validity("本通知自2026年1月1日起至2027年12月31日执行。")?.until, "2027-12-31");
  assert.equal(validity("本通知自2026年8月1日起施行。有效期五年。")?.until, "2031-07-31");
  for (const licence of [
    "采矿许可证有效期最长为30年。",
    "本通知自2026年8月1日起施行。依照本通知取得的测量资质证书有效期为3年。",
    "本通知自2026年8月1日起施行，取得的资质证书有效期为3年。",
    "本通知规定的采矿许可证有效期为5年。",
  ])
    assert.equal(validity(licence), null, licence);
});

test("China: where a part of it ends on another day, no day is told as the last one of all of it", () => {
  const validity = (...clauses: string[]) => {
    const read = chinese(...NOTICE, ...clauses, ...SIGNED).validity;
    return read && [read.zh, read.until];
  };
  const UNTIL = "本办法自2026年8月1日起施行，有效期至2027年12月31日";
  for (const clauses of [
    [`${UNTIL}，其中第三条有效期至2028年12月31日。`],
    [`${UNTIL}。其中第三条、第五条有效期至2028年12月31日。`],
    [`${UNTIL}（第三条有效期至2028年12月31日）。`],
    [`${UNTIL}，第三条规定的优惠政策执行至2028年12月31日。`],
    [`${UNTIL}，附件2有效期3年。`],
    [`${UNTIL}，但第三条长期有效。`],
    [`${UNTIL}，第三条除外。`],
    [`${UNTIL}，除第三条外。`],
    [`第八条 ${UNTIL}。`, "第九条 第三条的有效期至2028年12月31日。"],
    ["本办法自2026年8月1日起施行，除第三条外，有效期至2027年12月31日。"],
    ["本办法自2026年8月1日起施行，除第三条有效期至2028年12月31日外，有效期至2027年12月31日。"],
    ["本办法自2026年8月1日起施行，第三条有效期至2028年12月31日，其余条款有效期至2027年12月31日。"],
    ["本办法自2026年8月1日起施行，其中第三条自2028年1月1日起停止执行。"],
    ["本办法自2026年8月1日起至2027年12月31日施行，其中第三条施行至2028年12月31日。"],
  ])
    assert.deepEqual(validity(...clauses), [null, null], clauses.join("⏎"));
  // A part that begins later, a term laid down in a part, what the exception is no part of: the end is that of all of it.
  for (const clauses of [
    [`${UNTIL}，其中第三条自2027年1月1日起施行。`],
    [`${UNTIL}。第三条规定的期限为30日。`],
    [`${UNTIL}。第三条所称的许可证有效期3年。`],
    [`${UNTIL}，除第三条外，《矿山旧办法》同时废止。`],
    ["第三条 采矿许可证有效期3年。", `第八条 ${UNTIL}。`],
    ["第三条 有效期届满的，应当重新申请。", `第八条 ${UNTIL}。`],
    ["除第三条外，本办法自2026年8月1日起施行，有效期至2027年12月31日。"],
  ])
    assert.deepEqual(validity(...clauses), ["有效期到 2027年12月31日", "2027-12-31"], clauses.join("⏎"));
});

test("a page laid out with thousands of blanks in a row is read like any other, and as fast", () => {
  const gap = " ".repeat(5_000);
  for (const [jurisdiction, language, originalTitle, lines] of [
    [
      "CN",
      "zh",
      "矿山管理办法",
      ["矿山管理办法", "第三条 尾矿库应当在2026年12月30日前完成整改，过渡期一年。", "第九条 本办法自2026年8月1日起施行，有效期2年。"],
    ],
    [
      "AR",
      "es",
      "Resolución 17/2026",
      [
        "Resolución 17/2026",
        "LA SECRETARÍA DE MINERÍA",
        "RESUELVE:",
        "ARTÍCULO 2°.- La presente entrará en vigencia el 1 de agosto de 2026 y regirá hasta el 31 de julio de 2028.",
      ],
    ],
  ] as const) {
    const read = (text: string) => {
      const gate = classifyInstrument({ jurisdiction, language, title: originalTitle, issuer: null, text, documentNumber: null } as never);
      const { vigencia, validity } = readFacts(
        { jurisdiction, publicationDate: null, officialUrl: "https://example.org/1", originalTitle },
        { text, confirmed: text },
        gate,
      )!.lifecycle;
      return [vigencia?.date, validity?.until ?? null];
    };
    const plain = lines.join("\n");
    assert.equal(read(plain)[0], "2026-08-01");
    for (const wide of [gap + plain, plain.replace(/[，,]|2026(?= y)/u, (sign) => sign + gap), plain.replaceAll("\n", `${gap}\n${gap}`)])
      assert.deepEqual(read(wide), read(plain), originalTitle);
  }
});

test("China: a decision that changes another document has its own days, not those of the text printed again behind it", () => {
  const again = [
    "矿山登记管理办法",
    "（1998年2月12日国务院令第999号发布 根据2014年7月29日《关于修改部分行政法规的决定》第一次修订 根据2026年11月20日《关于修改〈矿山登记管理办法〉的决定》第二次修订）",
    "第一条 为了加强管理，制定本办法。",
    "第三十四条 本办法自1998年5月1日起施行，有效期40年。1987年发布的《矿山登记管理暂行办法》同时废止。",
  ];
  const decision = ["国务院关于修改《矿山登记管理办法》的决定", "国务院决定对《矿山登记管理办法》作如下修改：", "一、将第七条修改为：“……”"];
  const signed = ["国务院总理 李 某", "2026年11月20日"];
  const read = (...lines: string[]) => {
    const { signature, vigencia, validity, targets } = chinese(...lines);
    return [signature?.date, vigencia?.date, validity, targets.map(({ relation, citation }) => `${relation} ${citation}`)];
  };
  const amends = ["updates 《矿山登记管理办法》"];
  assert.deepEqual(read(...decision, "本决定自2026年12月1日起施行。", ...signed, ...again), ["2026-11-20", "2026-12-01", null, amends]);
  // The order that promulgates it comes first; the history of the old text is not printed.
  const order = ["现公布《关于修改〈矿山登记管理办法〉的决定》，自2026年12月1日起施行。", ...signed];
  assert.deepEqual(read(...order, ...decision, "本决定自2026年12月1日起施行。", again[0]!, ...again.slice(2)), ["2026-11-20", "2026-12-01", null, amends]);
  // By itself the old text is what it is about, and so are the rules that a notice issues anew.
  assert.deepEqual(read(...again).slice(0, 2), ["1998-02-12", "1998-05-01"]);
  const issued = [
    ...NOTICE.slice(0, 1),
    "现将修订后的《矿山登记管理办法》印发给你们，请遵照执行。",
    ...SIGNED,
    again[0]!,
    "（2019年1月1日发布 2026年6月24日修订）",
    again[2]!,
  ];
  assert.deepEqual(read(...issued, "第九条 本办法自2026年8月1日起施行。").slice(0, 2), ["2026-06-24", "2026-08-01"]);
  // A law that is only cited was passed on a day of its own.
  const cites = "《矿产资源条例》已经2026年4月3日国务院第70次常务会议通过，为做好贯彻落实工作，现就有关事项通知如下：";
  assert.equal(chinese(cites, "本通知自印发之日起施行。", ...SIGNED).sanction, null);
});

test("China: until when comments are taken and where they go, without the names of who takes them", () => {
  const { comment } = chineseDraft(
    "关于公开征求《矿山分级办法（征求意见稿）》意见的通知",
    "现向社会公开征求意见，公开征求意见截止时间为2027年2月10日。有关意见请通过以下方式反馈：",
    "1.电子邮箱：yijian@example.gov.cn",
    "2.通信地址：北京市朝阳区某某街21号某某司，邮编：100000，联系人：张三，电话010-00000000。",
    "国家矿山安全监察局",
    "2027年1月11日",
  );
  assert.equal(comment?.until, "2027-02-10");
  assert.deepEqual(comment?.where, ["yijian@example.gov.cn", "来信地址：北京市朝阳区某某街21号某某司"]);
  const until = (line: string) => {
    const read = chineseDraft(line).comment;
    return read && [read.from, read.until, read.zh];
  };
  assert.deepEqual(until("如有意见建议，请于2026年8月14日前登录平台（https://bz.example.gov.cn/）反馈。"), [null, "2026-08-14", "意见收到 2026年8月14日"]);
  assert.deepEqual(until("征求意见时间：2026年12月1日至12月31日。"), ["2026-12-01", "2026-12-31", "意见收到 2026年12月31日"]);
  assert.deepEqual(until("请自公告发布之日起30日内将意见反馈我部。"), [null, null, "发布之日起30日内可以提意见"]);
  assert.equal(until("各单位要于2026年8月14日前完成整改。"), null);
  // A final document that wants suggestions by some day wants a report.
  assert.equal(chinese(...NOTICE, "请各省局于2027年1月15日前将工作方案及有关意见建议报送我局。", ...SIGNED).comment, null);
});

test("China: what is ended or amended, with the number that tells it from its namesakes", () => {
  const { targets } = chinese(
    ...NOTICE,
    "按照《矿产资源法》，《关于加强管理的通知》（国土资规〔2017〕1号）、《关于贯彻〈暂行规定〉的通知》同时废止。",
    "将《矿山安全规定》第三条修改为：“矿山应当每年检查一次。”",
    "本通知印发前的文件与本通知不一致的，以本通知为准。",
    ...SIGNED,
  );
  assert.deepEqual(
    targets.map(({ relation, citation, clauses }) => [relation, citation, clauses]),
    [
      ["repeals", "《关于加强管理的通知》（国土资规〔2017〕1号）", null],
      ["repeals", "《关于贯彻〈暂行规定〉的通知》", null],
      ["updates", "《矿山安全规定》", ["第三条"]],
    ],
  );
});

test("China: what a document rests on it does not amend, and what is no document is not repealed", () => {
  const told = (line: string) =>
    chinese(...NOTICE, line, ...SIGNED).targets.map(({ relation, citation, clauses }) => `${relation} ${citation}${clauses ? ` · ${clauses.join("、")}` : ""}`);
  for (const [line, ...expected] of [
    ["依照《矿产资源法》第二十四条，对出让收益按年征收，并增加网上缴款方式。"],
    ["按照《矿产资源法》第二十四条增加网上缴款方式。"],
    ["《矿山安全规定》增加的内容应当执行。"],
    ["《采矿许可证》自行废止。"],
    ["根据《立法法》，将《矿山安全规定》第三条、第五条第二款中的“三年”修改为“五年”。", "updates 《矿山安全规定》 · 第三条、第五条第二款"],
    ["《矿山安全规定》（国土资发〔2010〕5号）第八条后增加一条，作为第九条。", "updates 《矿山安全规定》（国土资发〔2010〕5号） · 部分条文"],
    ["对《矿山安全规定》作如下修改：", "updates 《矿山安全规定》 · 部分条文"],
    ["《矿山安全规定》中与本通知不一致的规定同时废止。", "repeals 《矿山安全规定》 · 部分条文"],
    [
      "《矿山安全规定》、《矿山环保办法（试行）》中有关押金的规定同时废止。",
      "repeals 《矿山安全规定》 · 部分条文",
      "repeals 《矿山环保办法（试行）》 · 部分条文",
    ],
    // Whether “第五条” is said of the first one too, nobody can tell from the words.
    ["《矿山安全规定》、《矿山环保办法（试行）》第五条同时废止。", "repeals 《矿山安全规定》 · 范围见原文", "repeals 《矿山环保办法（试行）》 · 第五条"],
    // On a day that is not known to be the document's own.
    ["《矿山安全规定》自2026年8月1日起废止。", "repeals 《矿山安全规定》 · 范围见原文"],
  ] as const)
    assert.deepEqual(told(line), expected, line);
});

test("the place of a line, as far down as the numbering goes", () => {
  assert.deepEqual([1, 10, 11, 20, 34].map(hanNumeral), ["一", "十", "十一", "二十", "三十四"]);
  const es = [
    "VISTO el expediente",
    "Que corresponde.",
    "ARTÍCULO 1°.- Apruébase el Anexo II.",
    "a) Los insumos.",
    "(i) una lista",
    "ARTÍCULO 2° bis.- Comuníquese.",
    "ANEXO II",
    "Texto introductorio del anexo.",
    "ARTÍCULO 1°.- Definiciones.",
    "f) Mercadería.",
  ];
  assert.deepEqual(placesOf(es, "es"), [
    "理由部分",
    "理由部分",
    "第1条",
    "第1条a项",
    "第1条",
    "第2条之二",
    "附件二",
    "附件二",
    "附件二第1条",
    "附件二第1条f项",
  ]);
  const zh = ["各单位：", "一、总体要求", "（一）基本原则。", "二、规范审批", "（二）办理时限。", "1.省级审批。", "2.部级审批。"];
  assert.deepEqual(placesOf(zh, "zh"), [null, "第一部分", "第一部分（一）", "第二部分", "第二部分（二）", "第二部分（二）第1项", "第二部分（二）第2项"]);
  const text = "前言\n第一条 为了规范管理。\n第二条 下列情形：\n（一）首次申请；\n（二）延续。\n第三条 本办法自公布之日起施行。";
  const place = placeAt(text, "zh");
  assert.deepEqual([place(0), place(text.indexOf("延续")), place(text.length - 1)], [null, "第二条（二）", "第三条"]);
});

test("a Chinese notice tells its days, its end and what it replaces without a model, each with its clause", () => {
  const text = [
    ...NOTICE,
    "一、加强管理",
    "（一）矿山企业应当每年报告。",
    "二、附则",
    "本通知自印发之日起施行，有效期5年。《关于加强管理的通知》（国土资规〔2017〕1号）同时废止。",
    ...SIGNED,
  ].join("\n");
  const published = { origin: "source", interpretation: "parsed", time: { local_date: "2026-07-16", condition_text: null } };
  const meta = {
    originalTitle: "自然资源部关于规范矿山管理的通知",
    titleZh: "自然资源部关于规范矿山管理的通知",
    documentNumber: "自然资规〔2026〕9号",
    authority: "自然资源部",
    jurisdiction: "CN",
    officialUrl: "https://www.example.gov.cn/a/1.html",
    observedAt: "2026-07-17T04:00:00.000Z",
    discoveredAt: "2026-07-17T04:00:00.000Z",
  };
  const ids = Object.fromEntries(
    ["policy", "version", "originalExpression", "originalRevision", "translationExpression", "translationRevision", "authority", "publisher"].map((k) => [
      k,
      k,
    ]),
  ) as Parameters<typeof basicPolicy>[1];
  const basic = basicPolicy(meta, { ...ids, policy: "pol_synthetic" }, "2026-07-17T04:00:00.000Z", 1)!;
  const gate = classifyInstrument({ title: meta.originalTitle, number: meta.documentNumber, issuer: meta.authority, text, language: "zh-CN" });
  const facts = readFacts({ ...meta, publicationDate: published as never }, { text, confirmed: text }, gate);
  const quotes = readQuotes(gate, facts, meta.originalTitle);
  const cited = quotedFacts(
    quotes,
    quotes.map((_, i) => `ev-${i}`),
    basic,
    "source",
    true,
  );
  const policy = Policy.parse(withInstrumentFacts(basic, { gate, facts, ...cited, today: "2026-07-20" })),
    page = briefAlone(policy, "2026-07-20");
  assert.deepEqual([page.status, page.signed, page.effective, page.expires], ["in_force", "2026-06-24", "2026-06-24", "2031-06-23"]);
  assert.deepEqual(page.derived, [
    { value: "2026-06-24", how: "原文只写“自印发之日起施行”，按成文那天（2026年6月24日）算" },
    { value: "2031-06-23", how: "原文写的是有效期 5 年，从生效那天起算，到满 5 年的前一天" },
  ]);
  assert.deepEqual(page.dates, [], "an end years away is nothing to prepare for yet");
  assert.deepEqual(
    briefAlone(policy, "2030-12-01").dates.map(({ date, kind, what, clause, quote }) => [date, kind, what, clause, quote]),
    [["2031-06-23", "expires", "有效期 5 年，到这一天为止", "第二部分", "本通知自印发之日起施行，有效期5年"]],
  );
  assert.deepEqual(
    page.relations.map(({ relation, title }) => [relation, title]),
    [["repeals", "《关于加强管理的通知》（国土资规〔2017〕1号）"]],
  );
});

test("a decision that ends some articles of a document leaves the rest of it in force", () => {
  const told = (title: string) =>
    readQuotes({ kind: "zh_amendment_decision", change: title.includes("废止") ? "repeal" : "amendment" } as never, null, title).map(
      ({ about, citation, clause }) => [about, citation, clause],
    );
  assert.deepEqual(told("关于废止《示例管理办法》的决定"), [["repeals", "《示例管理办法》", null]]);
  assert.deepEqual(told("关于废止《示例管理办法》部分条款的决定"), [["repeals", "《示例管理办法》", "部分条文"]]);
  assert.deepEqual(told("关于废止《示例管理办法》第八条的决定"), [["repeals", "《示例管理办法》", "第八条"]]);
  assert.deepEqual(told("关于废止《甲办法》《乙规定》等三部规章的决定"), [
    ["repeals", "《甲办法》", null],
    ["repeals", "《乙规定》", null],
  ]);
  assert.deepEqual(told("关于修改《示例管理办法》的决定"), [["updates", "《示例管理办法》", null]]);
});
