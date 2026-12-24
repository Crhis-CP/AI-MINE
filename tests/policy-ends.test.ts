// TASK-1064: until when a document applies. The page says “现在有效” of one that has begun and has no end; so an end or a
// condition that the program does not understand from its first word to its last is told as one that is there, and leaves open
// whether the document is still in force. Made-up sentences in the wording of ministries and gazettes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { argentineLifecycle } from "../modules/policy/backend/core/ar-lifecycle.ts";
import { chineseLifecycle } from "../modules/policy/backend/core/zh-lifecycle.ts";

const chinese = (...clauses: string[]) =>
  chineseLifecycle({
    text: ["第一条 为了加强露天矿山安全管理，制定本办法。", "第二条 矿山企业应当每年组织一次边坡稳定性检查。", ...clauses].join("\n"),
    title: "某省露天矿山安全管理办法",
    publicationDate: "2026-12-20",
  });
const argentine = (...clauses: string[]) =>
  argentineLifecycle({
    text: [
      "Ciudad de Buenos Aires, 18/12/2026",
      "RESUELVE:",
      "ARTÍCULO 1°.- Los titulares deberán presentar un informe anual.",
      ...clauses.map((clause, at) => `ARTÍCULO ${at + 2}°.- ${clause}`),
      `ARTÍCULO ${clauses.length + 2}°.- Comuníquese, publíquese y archívese.`,
    ].join("\n"),
    publicationDate: "2026-12-20",
    draft: false,
  });
const end = ({ validity }: ReturnType<typeof chinese>) => validity && ([validity.zh, validity.until] as const);
const NOT_UNDERSTOOD = [null, null] as const,
  FROM = "本办法自2027年1月1日起施行",
  ES_FROM = "La presente resolución entrará en vigencia el 1° de enero de 2027";

test("China: how long it applies, however that is said", () => {
  for (const [rest, zh, until] of [
    ["，执行期限至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    ["，至2028年12月31日止。", "有效期到 2028年12月31日", "2028-12-31"],
    ["，至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    ["，执行至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    ["。有效期截至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    ["，有效期自2027年1月1日至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    // The last day of the month or the year that is named.
    ["，有效期至2028年底。", "有效期到 2028年12月31日", "2028-12-31"],
    ["，有效期至2028年11月。", "有效期到 2028年11月30日", "2028-11-30"],
    ["，有效期至2028年2月底。", "有效期到 2028年2月29日", "2028-02-29"],
    ["，实施期限为2年。", "有效期 2 年", "2028-12-31"],
    ["，执行期2年。", "有效期 2 年", "2028-12-31"],
    ["，期限2年。", "有效期 2 年", "2028-12-31"],
    ["，为期两年。", "有效期 2 年", "2028-12-31"],
    ["，有效期贰年。", "有效期 2 年", "2028-12-31"],
    ["，试行一年。", "有效期 1 年", "2027-12-31"],
    ["，暂行一年。", "有效期 1 年", "2027-12-31"],
    ["，试行期限暂定为两年。", "有效期 2 年", "2028-12-31"],
    ["，有效期自施行之日起两年。", "有效期 2 年", "2028-12-31"],
    ["，有效期为2年，到期后视情况修订。", "有效期 2 年", "2028-12-31"],
    ["，有效期两年，由省自然资源厅负责解释。", "有效期 2 年", "2028-12-31"],
    ["（有效期3年）。", "有效期 3 年", "2029-12-31"],
    ["，有效期5年。《某省矿山管理规定》（某政发〔2019〕5号）同时废止。", "有效期 5 年", "2031-12-31"],
    ["，有效期为5年。矿山企业安全生产许可证有效期为3年。", "有效期 5 年", "2031-12-31"],
    // What stands between is still about the document: who explains it, what gives way to it, what goes before it.
    ["，由省自然资源厅负责解释，有效期5年。", "有效期 5 年", "2031-12-31"],
    ["，原《某省矿山管理规定》（某政发〔2019〕5号）同时废止，有效期5年。", "有效期 5 年", "2031-12-31"],
    ["，国家另有规定的，从其规定，有效期5年。", "有效期 5 年", "2031-12-31"],
    ["。此前规定与本办法不一致的，以本办法为准，有效期5年。", "有效期 5 年", "2031-12-31"],
    ["，此前已受理的申请按原规定办理，本办法有效期5年。", "有效期 5 年", "2031-12-31"],
    ["，有效期5年，省级财政补贴政策执行至2027年12月31日。", "有效期 5 年", "2031-12-31"],
    ["，有效期两年，期满后视情况修订或者延续。", "有效期 2 年", "2028-12-31"],
    ["，有效期两年，期满需要继续执行的，应当重新公布。", "有效期 2 年", "2028-12-31"],
    // The last day that is written out goes before the one that is worked out.
    ["，有效期三年，至2029年11月30日止。", "有效期到 2029年11月30日", "2029-11-30"],
    ["，有效期5年（2027年1月1日至2031年12月31日）。", "有效期到 2031年12月31日", "2031-12-31"],
    ["，有效期5年，自2026年12月1日起计算。", "有效期 5 年", null],
  ] as const) {
    const read = chinese(`第三条 ${FROM}${rest}`);
    assert.deepEqual([read.vigencia?.date, ...(end(read) ?? [])], ["2027-01-01", zh, until], rest);
  }
  for (const [clause, zh, until] of [
    ["本办法自2027年1月1日起至2028年12月31日止施行。", "有效期到 2028年12月31日", "2028-12-31"],
    ["本办法有效期自2027年1月1日至2028年12月31日。", "有效期到 2028年12月31日", "2028-12-31"],
    ["本办法从2027年1月1日开始实施，暂定两年。", "有效期 2 年", "2028-12-31"],
    ["本办法自2027年1月1日起试行一年。", "有效期 1 年", "2027-12-31"],
    ["本办法自发布之日起30日后施行，有效期5年。", "有效期 5 年", null],
    ["本办法由省自然资源厅负责解释，有效期五年。", "有效期 5 年", null],
  ] as const)
    assert.deepEqual(end(chinese(`第三条 ${clause}`)), [zh, until], clause);
});

test("China: an end or a condition that is not understood is told as one, and never passes for none", () => {
  for (const rest of [
    "，2028年12月31日废止。",
    "，2028年12月31日自动失效。",
    "，有效期至下一轮矿产资源规划发布之日。",
    "，有效期满自动失效。",
    "，有效期满后自动废止。",
    "，有效期原则上不超过五年。",
    "，2028年12月31日后不再执行。",
    "，到2028年年底结束。",
    "，适用于2027年至2029年。",
    "。本办法仅适用于2027年度。",
    // An end that is none after all.
    "，有效期两年，期满后如无新的规定，继续执行。",
    "，有效期两年。期满后如无新的规定，继续执行。",
    "，有效期两年，期满未修订的继续有效。",
    "，有效期至2028年12月31日，到期后自动顺延一年。",
    "，试行期两年，期满后自动转为正式施行。",
    // Nobody here can tell whose that is.
    "，各地参照执行，有效期5年。",
    "，适用于新建矿山，有效期5年。",
    "，补贴政策执行至2027年12月31日，有效期5年。",
  ])
    assert.deepEqual(end(chinese(`第三条 ${FROM}${rest}`)), NOT_UNDERSTOOD, rest);
  // Until a new rule comes, by a term that nobody can count, or by what somebody may decide.
  for (const clause of [
    "本办法自印发之日起执行，待省人民政府出台新的规定后自行废止。",
    "以上政策自2027年1月1日起至2028年6月30日止执行。",
    "上述政策自2027年1月1日起执行，执行期限至2028年6月30日。",
    "本办法自2027年1月1日起执行，执行期限为2027—2028年。",
    "本办法自2027年1月1日起施行，至2027年6月30日止，企业应当完成整改。",
    "在新的管理办法出台前，本办法自印发之日起执行。",
    "在国家新的规定出台前，暂按本办法执行。",
    "本办法自印发之日起执行，国家新标准实施之日起停止执行。",
    "本办法自印发之日起执行，至国家出台新标准为止。",
    "本办法自印发之日起执行，有效期至另行通知之日。",
    "本办法自印发之日起执行，执行期限另行通知。",
    "本办法自印发之日起执行，与上位法不一致时自动失效。",
    "本办法自印发之日起执行，省厅可以根据情况提前终止。",
  ])
    assert.deepEqual(end(chinese(`第三条 ${clause}`)), NOT_UNDERSTOOD, clause);
  // What somebody else has to approve first has no day to begin.
  for (const clause of ["本办法自2027年1月1日起执行，报国务院批准后生效。", "本办法自2027年1月1日起执行，须经省人民政府批准后方可实施。"]) {
    const { vigencia, begins } = chinese(`第三条 ${clause}`);
    assert.deepEqual([vigencia, !!begins], [null, true], clause);
  }
});

test("China: what is said of others, or that there is no end, is no end of the document", () => {
  for (const clauses of [
    [`第三条 ${FROM}，长期有效。`],
    [`第三条 ${FROM}。本办法有效期内，国家有新规定的，从其规定。`],
    [`第三条 ${FROM}。截至2026年12月31日已受理未办结的，按原规定办理。`],
    [`第三条 ${FROM}。`, "第四条 截至2026年11月30日尚未办结的申请，按本办法办理。"],
    [`第三条 ${FROM}。至2027年6月30日仍未完成整改的矿山，依法责令停产。`],
    [`第三条 ${FROM}，到2027年12月31日，全省大中型矿山全部建成绿色矿山。`],
    [`第三条 ${FROM}，到2028年6月，全省完成整治。`],
    [`第三条 ${FROM}，原《某省矿山管理规定》（2019年5月1日发布）同时废止。`],
    [`第三条 ${FROM}，原规定同时废止。`],
    [`第三条 ${FROM}，此前有关规定与本办法不一致的，以本办法为准。`],
    [`第三条 ${FROM}，施行期间由省自然资源厅组织评估。`],
    ["第三条 本办法所称安全生产许可证，有效期为3年。", `第四条 ${FROM}。`],
    [`第三条 ${FROM}，2019年印发的原办法同时废止。`],
    [`第三条 ${FROM}，期限届满未完成整改的，依法关闭。`],
    [`第三条 ${FROM}。《关于加强管理的通知》（某自然资发〔2019〕5号）、《关于规范登记的通知》（某自然资发〔2020〕6号）自动失效。`],
    [`第三条 ${FROM}，过渡期至2027年12月31日。`],
    [`第三条 ${FROM}。采矿许可证有效期届满的，应当提前30日申请延续。`],
    [`第三条 ${FROM}。各市要在2027年6月30日前执行到位。`],
    [`第三条 ${FROM}。具体政策措施已明确执行期限的，从其规定。`],
    [`第三条 ${FROM}。已取得的采矿许可证继续有效至期满为止。`],
  ]) {
    const read = chinese(...clauses);
    assert.deepEqual([read.vigencia?.date, read.validity], ["2027-01-01", null], clauses.join("\n"));
  }
});

test("China: behind its beginning, the time that something else has is none of the document", () => {
  for (const rest of [
    "，过渡期一年，至2027年12月31日止。",
    "，设置一年过渡期，至2027年12月31日止。",
    "，给予一年过渡期，截止日期为2027年12月31日。",
    "。过渡期自2027年1月1日起，至2027年12月31日止。",
    "。过渡期自本办法施行之日起计算，期限为一年。",
    "，此前已受理的申请按照原规定办理，至2027年6月30日止。",
    "，已取得采矿许可证的，有效期至2028年12月31日。",
    "，已取得矿用产品安全标志的，有效期内可以继续销售，至2027年12月31日止。",
    "。旧版采矿许可证可以继续使用，有效期至2027年12月31日。",
    "。旧版许可证继续有效，但有效期最长至2027年12月31日。",
    "。原许可证在有效期内继续有效，到期后换发新证。",
    "。本办法施行前已取得的绿色矿山称号，有效期3年，期满后按本办法重新申报。",
    "。本办法施行前取得的采矿许可证，有效期届满前继续有效。",
    "。已签订的合同继续履行，期限至2027年12月31日。",
    "。原办法规定的备案继续有效，执行至2027年12月31日。",
    "。已经批准的试点项目，执行期限为2年。",
    "，先在某市试点，期限一年，再在全省推开。",
    "，矿山企业应当完成备案，期限为6个月。",
    "。现有矿山应当按照本办法进行整改，期限一年，逾期未完成的停产。",
    "。现有矿山应当限期达标，截止时间为2027年12月31日。",
    "。申报工作自2027年1月1日开始，至2027年3月31日止。",
    "。为保证平稳过渡，原系统与新系统并行运行，至2027年6月30日止。",
    "，原《某省矿山管理规定》延续执行至2027年6月30日。",
    "，本办法施行前已受理的申请，按原规定办理，期限为一年。",
  ]) {
    const read = chinese(`第三条 ${FROM}${rest}`);
    assert.deepEqual([read.vigencia?.date, read.validity], ["2027-01-01", null], rest);
  }
  assert.equal(chinese("第三条 按照本办法取得的绿色矿山称号，有效期五年。", `第四条 ${FROM}。`).validity, null);
});

test("Argentina: until when it applies, however that is said", () => {
  for (const [rest, zh, until] of [
    [" y se mantendrá vigente hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [" y regirá hasta el 31 de diciembre de 2028, inclusive.", "有效到 2028年12月31日", "2028-12-31"],
    [" y permanecerá en vigencia hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [", con vigencia hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [", manteniéndose vigente hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [", y vencerá el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [" y finalizará el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [" y se aplicará hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    [". Su vigencia se extenderá hasta el 31 de diciembre de 2028.", "有效到 2028年12月31日", "2028-12-31"],
    // A term runs from date to date, its first day not counted.
    [", por el plazo de DOS (2) años.", "有效期 2 年", "2029-01-01"],
    [", con una duración de DOS (2) años, prorrogable por igual período.", "有效期 2 年", "2029-01-01"],
    [" y tendrá validez por DOS (2) años.", "有效期 2 年", "2029-01-01"],
    [" y caducará a los DOS (2) años.", "有效期 2 年", "2029-01-01"],
  ] as const) {
    const read = argentine(`${ES_FROM}${rest}`);
    assert.deepEqual([read.vigencia?.date, ...(end(read) ?? [])], ["2027-01-01", zh, until], rest);
  }
  for (const clause of [
    "La presente medida tendrá vigencia desde el 1° de enero de 2027 al 31 de diciembre de 2028.",
    "La presente medida tendrá vigencia del 1° de enero de 2027 al 31 de diciembre de 2028.",
  ])
    assert.deepEqual(end(argentine(clause)), ["有效到 2028年12月31日", "2028-12-31"], clause);
  for (const clause of [
    "La presente resolución caducará el 31 de diciembre de 2028.",
    "Lo dispuesto en la presente se mantendrá vigente hasta el 31 de diciembre de 2028.",
  ])
    assert.deepEqual(end(argentine(`${ES_FROM}.`, clause)), ["有效到 2028年12月31日", "2028-12-31"], clause);
});

test("Argentina: an end or a condition that is not understood is told as one, and never passes for none", () => {
  for (const rest of [
    " y quedará supeditada a la aprobación del Ministerio de Economía.",
    " y sus efectos estarán sujetos a la ratificación de la Legislatura.",
    " y su aplicación quedará condicionada a la disponibilidad presupuestaria.",
    " y dejará de tener efecto el 31 de diciembre de 2028.",
    " y cesará de pleno derecho el 31 de diciembre de 2028.",
    " y quedará sin efecto el 31 de diciembre de 2028.",
  ])
    assert.deepEqual(end(argentine(`${ES_FROM}${rest}`)), NOT_UNDERSTOOD, rest);
  for (const clause of [
    "La presente medida regirá mientras dure la emergencia energética.",
    "El presente régimen tendrá carácter transitorio.",
    "La presente resolución tendrá validez hasta la sanción de la nueva ley.",
    "La presente medida es de carácter excepcional y transitorio.",
    "La presente resolución perderá eficacia si no es ratificada en el plazo de NOVENTA (90) días.",
    "La presente resolución deberá ser ratificada por la Legislatura Provincial.",
    "La presente resolución quedará sin efecto una vez aprobado el nuevo Reglamento.",
    "La presente medida tendrá efectos por única vez.",
    "La presente resolución permanecerá vigente en tanto subsistan las causas que la motivaron.",
    "La presente medida será revisada a los SEIS (6) meses de su entrada en vigencia.",
    "El plazo de vigencia de la presente podrá ser prorrogado por la Secretaría.",
    "La presente ordenanza regirá durante el ejercicio 2027.",
    "Vencido el plazo indicado, la presente perderá vigencia.",
    // It is made, or changes another act, for some time, or somebody has to say yes to it.
    "La presente resolución modifica transitoriamente, hasta el 31 de diciembre de 2027, la Resolución N° 5/2020.",
    "La presente resolución deberá ser aprobada por el Ministerio de Economía.",
    "La presente resolución será remitida a la Legislatura para su ratificación.",
    // What it orders ends, whatever that is called.
    "La suspensión dispuesta en el artículo 1° se extenderá hasta el 31 de diciembre de 2027.",
    "La suspensión dispuesta en el artículo precedente tendrá una duración de CIENTO OCHENTA (180) días corridos.",
    "La suspensión dispuesta en el artículo 1° será por el término de CIENTO OCHENTA (180) días.",
    "La prohibición establecida en el artículo 1° cesará el 31 de diciembre de 2027.",
    "La emergencia declarada por la presente ley tendrá una duración de UN (1) año.",
    "La presente suspensión se prolongará hasta el 31 de diciembre de 2027.",
    "La medida se extenderá hasta el 31 de diciembre de 2027.",
    "Las medidas dispuestas en los artículos 1° y 2° tendrán una duración de UN (1) año.",
    "Lo dispuesto en el artículo 1° de la presente resolución tendrá vigencia hasta el 31 de diciembre de 2027.",
    "Lo dispuesto precedentemente tendrá vigencia por el plazo de CIENTO OCHENTA (180) días.",
    "El plazo de la presente medida será de CIENTO OCHENTA (180) días.",
    "El plazo de vigencia de la medida dispuesta en el artículo 1° será de UN (1) año.",
    "El régimen que se aprueba por la presente caducará el 31 de diciembre de 2030.",
    "El programa creado por el artículo 1° tendrá una duración de DOS (2) años.",
  ])
    assert.deepEqual(end(argentine(`${ES_FROM}.`, clause)), NOT_UNDERSTOOD, clause);
  // What it lays down may end without it: whether it is the document that does, only its own page can say.
  for (const clause of [
    "El presente régimen se extinguirá el 30 de junio de 2027.",
    "Los beneficios establecidos en la presente ley regirán hasta el 31 de diciembre de 2030.",
    "La prohibición dispuesta por la presente tendrá vigencia por CIENTO OCHENTA (180) días.",
    "Limítase la vigencia de la presente resolución al 30 de junio de 2027.",
    "Las disposiciones de la presente ley se aplicarán por el término de CINCO (5) años.",
    "La presente resolución, el Anexo I y los formularios regirán hasta el 30 de junio de 2027.",
  ])
    assert.notEqual(argentine(`${ES_FROM}.`, clause).validity, null, clause);
});

test("Argentina: one that waits for something has no day that a silent text would have", () => {
  for (const clause of [
    "La presente resolución no será exigible hasta que se apruebe el formulario.",
    "La presente medida se aplicará una vez reglamentada.",
    "La vigencia de la presente comenzará cuando se constituya el registro.",
    "Hasta tanto se dicte la reglamentación, la presente no será de aplicación.",
    "La presente ley será operativa a partir de su reglamentación.",
    "La presente quedará firme una vez ratificada por la Legislatura.",
    "La entrada en vigencia de la presente queda sujeta a la adhesión de las provincias.",
    "La aplicación de la presente se suspende hasta el 1° de julio de 2027.",
    "Difiérese la aplicación de la presente hasta el 1° de julio de 2027.",
    "La presente resolución solo tendrá efectos a partir de su homologación.",
  ])
    assert.notEqual(argentine(clause).vigencia?.basis, "legal_default", clause);
  assert.equal(argentine("La presente resolución será notificada a las provincias.").vigencia?.basis, "legal_default");
});

test("Argentina: what ends another act, or has a day for somebody else, is no end of the document", () => {
  for (const rest of [
    " y quedará sin efecto la Resolución N° 5/2020.",
    " y derógase la Resolución N° 5/2020.",
    " y será de aplicación a los trámites iniciados hasta esa fecha.",
    ", y otórgase un plazo de TREINTA (30) días para la presentación de los informes.",
    " y deberá ser comunicada a las provincias.",
    " y se aplicará a los permisos vigentes.",
  ]) {
    const read = argentine(`${ES_FROM}${rest}`);
    assert.deepEqual([read.vigencia?.date, read.validity], ["2027-01-01", null], rest);
  }
  for (const clause of [
    "La presente resolución podrá ser recurrida dentro de los DIEZ (10) días hábiles de notificada.",
    "La presente ley tiene por objeto reducir a DIEZ (10) días los plazos de tramitación.",
    "La presente resolución alcanza a los titulares de permisos otorgados hasta el 30 de junio de 2026.",
    "La presente resolución aprueba el modelo de contrato, que tendrá una vigencia de UN (1) año.",
    "El Poder Ejecutivo reglamentará la presente ley dentro de los NOVENTA (90) días de su promulgación.",
    "Los titulares deberán adecuarse a lo dispuesto en la presente dentro de los SESENTA (60) días de su entrada en vigencia.",
    "El incumplimiento de lo dispuesto en la presente será sancionado con multa e inhabilitación por UN (1) año.",
    "La presente resolución deja sin efecto la Resolución N° 5/2020 a partir de su publicación.",
    "Las disposiciones de la presente no afectan los derechos adquiridos durante la vigencia de la Ley N° 24.196.",
    "La presente resolución prorroga hasta el 30 de junio de 2027 el plazo para presentar las declaraciones juradas.",
    "La presente resolución deberá ser exhibida durante TREINTA (30) días en la sede de la Dirección.",
    "El plazo para la inscripción en el Registro creado por la presente será de SESENTA (60) días.",
    "La capacitación prevista en el artículo 2° tendrá una duración de CUARENTA (40) horas.",
    "Los permisos otorgados por el artículo 1° tendrán validez por el término de DOS (2) años.",
    "El área de la reserva se extenderá hasta el límite con la Provincia de Salta.",
    "El monitoreo previsto en el artículo 3° se extenderá durante la vida útil de la mina.",
    "La evaluación prevista en el artículo 3° se realizará hasta el 31 de diciembre de 2027.",
  ])
    assert.equal(argentine(`${ES_FROM}.`, clause).validity, null, clause);
  assert.equal(argentine("Prorrógase hasta el 31 de diciembre de 2029 la vigencia del régimen establecido por el Decreto N° 100/2010.").validity, null);
});
