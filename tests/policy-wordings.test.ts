// TASK-1064: one thing said in many ways. Each line is a made-up sentence in the wording of a gazette or a ministry, with what
// the program may tell of it — and, as often, nothing: a day of something else, a repeal that somebody only speaks of. An
// answer that is not certain is “read the original” (a clause without a day, “范围见原文”), never a guess.
import assert from "node:assert/strict";
import { test } from "node:test";
import { argentineLifecycle } from "../modules/policy/backend/core/ar-lifecycle.ts";
import { chineseLifecycle } from "../modules/policy/backend/core/zh-lifecycle.ts";
import { titleTargets } from "../modules/policy/backend/core/zh-targets.ts";
import { annexedRules } from "../modules/policy/backend/pipeline/reading/annexed-rules.ts";

type Target = { relation: string; citation: string; clauses: string[] | null };
const spelled = (targets: readonly Target[]) =>
  targets.map(({ relation, citation, clauses }) => `${relation} ${citation}${clauses ? ` · ${clauses.join("、")}` : ""}`);

const RECITALS =
  "Ciudad de Buenos Aires, 03/11/2026\nVISTO el Expediente N° EX-2026-1-APN, y CONSIDERANDO:\nQue corresponde actualizar el régimen.\nRESUELVE:\nARTÍCULO 1°.- Apruébase el registro.\n";
const argentine = (...articles: string[]) =>
  argentineLifecycle({
    text: `${RECITALS}${articles.map((article, at) => `ARTÍCULO ${at + 2}°.- ${article}`).join("\n")}\nARTÍCULO 9°.- Comuníquese, publíquese y archívese.`,
    publicationDate: "2026-11-05",
    draft: false,
  });
const FROM_ITS_DAY = "La presente medida entrará en vigencia el día de su publicación en el Boletín Oficial.";

test("Argentina: one day of beginning, however it is said", () => {
  const read = (clause: string) => {
    const { vigencia, begins } = argentine(clause);
    return vigencia ? `${vigencia.date} ${vigencia.basis}` : begins ? (begins.zh ?? "read the original") : null;
  };
  for (const clause of [
    "Lo dispuesto por la presente surtirá efectos a partir del día 1° de enero de 2027.",
    "La presente medida entrará a regir el 1° de enero de 2027.",
    "La presente medida empezará a regir el 1° de enero de 2027.",
    "La presente medida comenzará a regir el 1° de enero de 2027.",
    "Lo dispuesto en la presente medida se hará efectivo a partir del 1° de enero de 2027.",
    "La presente resolución tendrá efecto a partir del 1° de enero de 2027.",
    "Las disposiciones de la presente ley tendrán vigencia desde el 1° de enero de 2027.",
    "Establécese como fecha de entrada en vigencia de la presente el 1° de enero de 2027.",
    "Establécese el 1° de enero de 2027 como fecha de entrada en vigencia de la presente resolución.",
    "La fecha de entrada en vigencia de la presente resolución será el 1° de enero de 2027.",
    "La vigencia de la presente resolución será a partir del 1° de enero de 2027.",
    "La vigencia de la presente resolución se iniciará el 1° de enero de 2027.",
    "La presente resolución entrará en vigencia en fecha 1° de enero de 2027.",
    "La presente resolución entrará en vigencia a partir de las CERO (0) horas del día 1° de enero de 2027.",
    "Esta norma cobrará vigencia el 1° de enero de 2027.",
    "La presente medida adquirirá vigencia a partir del 1° de enero de 2027.",
    "La presente ley es de orden público y rige desde el 1° de enero de 2027.",
    "Los efectos de la presente medida se producirán a partir del 1° de enero de 2027.",
    "La presente resolución será de cumplimiento obligatorio a partir del 1° de enero de 2027.",
    "La presente resolución entrará en vigencia y será de aplicación a partir del 1° de enero de 2027.",
    "Establécese el plazo de vigencia de la presente medida en CIENTO OCHENTA (180) días contados a partir del 1° de enero de 2027.",
    "El plazo de vigencia de la presente resolución será de DOS (2) años a partir del 1° de enero de 2027.",
    "Fíjase la entrada en vigencia de esta disposición a partir del 1° de enero de 2.027.-",
  ])
    assert.equal(read(clause), "2027-01-01 stated", clause);
  for (const [clause, expected] of [
    ["La presente resolución entrará en vigencia en la fecha de su publicación en el Boletín Oficial.", "2026-11-05 stated"],
    ["La presente resolución entrará a regir a partir del día siguiente al de su publicación en el Boletín Oficial.", "2026-11-06 stated"],
    ["La presente resolución tendrá vigencia retroactiva al 1° de octubre de 2026.", "2026-10-01 stated"],
    ["La presente resolución rige a partir de la fecha.", "2026-11-03 counted"],
    ["La presente resolución entrará en vigencia en el plazo de TREINTA (30) días corridos desde su publicación.", "2026-12-05 counted"],
    ["La presente resolución entrará en vigencia de acuerdo con el cronograma que se consigna en el Anexo.", "read the original"],
    ["El presente Decreto Acuerdo entrará en vigencia a partir de la fecha del mismo.", "2026-11-03 counted"],
    ["La presente resolución entrará en vigencia el primer día del mes siguiente al de su publicación en el Boletín Oficial.", "2026-12-01 counted"],
    ["La presente entrará en vigencia a partir del día hábil siguiente al de su publicación.", "公布后的下一个工作日起施行"],
    [
      "Vigencia de la ley: La presente ley tendrá una vigencia de diez (10) años y comenzará a regir a partir del primer día hábil del mes siguiente al de la publicación, facultando al Poder Ejecutivo a prorrogarla.",
      "公布后下一个月的第一个工作日起施行",
    ],
    // How the tax agency words it: the act begins on one day, what it says of taxes counts from another.
    [
      "La presente resolución general entrará en vigencia el día de su publicación en el Boletín Oficial y resultará de aplicación para los períodos fiscales iniciados a partir del 1° de enero de 2026, inclusive.",
      "2026-11-05 stated",
    ],
    // Silent on itself: how long another act lasts, from when on something is counted, a rule for what may come.
    ["Prorrógase hasta el 31 de diciembre de 2027 la vigencia de la Resolución N° 5/2020.", "2026-11-14 legal_default"],
    ["Los titulares deberán inscribirse dentro de los TREINTA (30) días de la entrada en vigencia de la presente.", "2026-11-14 legal_default"],
    ["El presente régimen tendrá una vigencia de DIEZ (10) años contados a partir de su entrada en vigencia.", "2026-11-14 legal_default"],
    ["La presente resolución comprende los permisos otorgados a partir del 1° de enero de 2020.", "2026-11-14 legal_default"],
    ["La presente medida es de aplicación a partir del día de la fecha.", "2026-11-03 counted"],
    ["La presente ley entrará en vigencia a los TREINTA (30) días de su publicación en el Boletín Oficial de la Provincia.", "2026-12-05 counted"],
    // What begins later or earlier than the rest does not hide the day of the rest.
    [
      "La presente medida entrará en vigencia el día de su publicación, salvo lo dispuesto en el artículo 3°, que regirá desde el 1° de marzo de 2027.",
      "2026-11-05 stated",
    ],
    [
      "Con excepción de lo previsto en el artículo 3°, que entrará en vigencia el 1° de marzo de 2027, la presente resolución entrará en vigencia el día de su publicación.",
      "2026-11-05 stated",
    ],
  ] as const)
    assert.equal(read(clause), expected, clause);
});

test("Argentina: a day of something else is not the beginning, and blocks the one that a silent text would have", () => {
  for (const clause of [
    // It waits for what is still to come.
    "La presente medida entrará en vigencia cuando se publique la reglamentación prevista en el artículo 3°.",
    "La presente resolución entrará en vigencia a los TREINTA (30) días de dictada la reglamentación.",
    "La presente resolución entrará en vigencia una vez publicada su reglamentación en el Boletín Oficial.",
    "La presente resolución entrará en vigencia a partir de la publicación en el Boletín Oficial de las normas complementarias que dicte la Subsecretaría.",
    "El presente régimen regirá a partir de la publicación en el Boletín Oficial de la ley provincial de adhesión.",
    "Postérgase la entrada en vigencia de la presente hasta el 1° de enero de 2027.",
    "La presente resolución entrará en vigencia el 1° de enero de 2027, quedando supeditada a la aprobación del Consejo.",
    // In words or an order that are not gone into.
    "La presente resolución regirá para el ejercicio fiscal 2027.",
    "La vigencia de la medida será a partir del 1° de enero de 2027.",
    "La presente tendrá aplicación a partir del 1° de enero de 2027.",
    "La presente resolución tendrá efectividad a partir del 1° de enero de 2027.",
    "Su vigencia será a partir del 1° de enero de 2027.",
    "VIGENCIA. A partir del 1° de enero de 2027.",
    "La presente resolución se implementará a partir del 1° de enero de 2027.",
    "La presente medida será puesta en marcha desde el 1° de enero de 2027.",
    "Los efectos de la presente resolución se retrotraen al 1° de octubre de 2026.",
    "Dispónese la entrada en vigencia de los procedimientos aprobados mediante los artículos 1°, 2° y 3° de la presente resolución a partir del día siguiente al de su publicación íntegra.",
    // Only something in it begins on that day.
    "Las multas previstas en la presente resolución serán de aplicación a partir del 1° de julio de 2027.",
    "El canon fijado en el artículo 1° de la presente regirá a partir del 1° de julio de 2027.",
    "La obligación establecida por la presente medida entrará en vigencia el 1° de julio de 2027.",
    "La medida dispuesta en el artículo 1° comenzará a regir el 1° de enero de 2027.",
    "A partir del 1° de enero de 2027 regirán los valores aprobados por el artículo 1°.",
    "Apruébanse los nuevos valores del canon minero, vigentes a partir del 1° de enero de 2027.",
    "La presente resolución, en todo lo que respecta a los nuevos valores, regirá a partir del 1° de enero de 2027.",
    "La presente resolución entrará en vigencia el 1° de enero de 2027 (para las grandes empresas).",
    "La presente resolución entrará en vigencia el 1° de enero de 2027 y regirá para las demás empresas a partir del 1° de julio de 2027.",
    "Respecto de los proyectos en explotación: la presente resolución regirá a partir del 1° de enero de 2027; respecto de los proyectos en exploración: regirá a partir del 1° de julio de 2027.",
    "La presente medida se aplicará para las operaciones que se registren a partir del 1° de enero de 2027.",
    "Las disposiciones del presente decreto se aplicarán a los hechos imponibles que se perfeccionen a partir del 1° de enero de 2027.",
  ]) {
    const { vigencia, begins } = argentine(clause);
    assert.deepEqual([vigencia, begins?.zh ?? null, !!begins], [null, null, true], clause);
  }
  for (const [clause, zh] of [
    ["La presente resolución entrará en vigencia a partir de la publicación en el Boletín Oficial del reglamento operativo.", "实施细则公布当天起施行"],
    [
      "La presente ley entrará en vigencia a los TREINTA (30) días de la publicación en el Boletín Oficial del decreto reglamentario.",
      "实施细则公布后满 30 天起施行",
    ],
  ] as const) {
    const { vigencia, begins } = argentine(clause);
    assert.deepEqual([vigencia, begins?.zh], [null, zh], clause);
  }
  // The text of another one, printed without quotation marks or with one more in front of every article, begins on days of its own.
  for (const [change, clauses] of [
    [
      "Sustitúyese el artículo 7° de la Resolución N° 5/2020, el que quedará redactado de la siguiente manera:\nARTÍCULO 7°.- La presente resolución entrará en vigencia a partir del 1° de enero de 2021.",
      "第7条",
    ],
    [
      "Sustitúyense los artículos 7° y 8° de la Resolución N° 5/2020 por los siguientes:\n“ARTÍCULO 7°.- El Registro es público.\n“ARTÍCULO 8°.- La presente resolución entrará en vigencia el 1° de enero de 2021.”",
      "第7条、第8条",
    ],
    [
      "Modifícase el artículo 7° de la Resolución N° 5/2020, que dirá:\nARTÍCULO 7°.- La presente resolución tendrá vigencia hasta el 31 de diciembre de 2027.",
      "第7条",
    ],
    // Its numbers run on into those of the document that prints it.
    [
      "Sustitúyense los artículos 1°, 2° y 3° de la Resolución N° 5/2020, los que quedarán redactados de la siguiente manera:\nARTÍCULO 1°.- Créase el Registro.\nARTÍCULO 2°.- Derógase la Resolución N° 3/2010.\nARTÍCULO 3°.- La presente resolución tendrá vigencia hasta el 31 de diciembre de 2027.",
      "第1条、第2条、第3条",
    ],
    [
      "Sustitúyese el inciso c) del artículo 5° de la Resolución N° 5/2020 por el siguiente:\nc) El Registro será llevado por la Dirección. La presente resolución regirá hasta el 31 de diciembre de 2027.",
      "第5条c项",
    ],
    [
      "Incorpórase a la Resolución N° 5/2020 el siguiente capítulo:\nCAPÍTULO V - DISPOSICIONES TRANSITORIAS\nARTÍCULO 20.- Los titulares deberán adecuarse.\nARTÍCULO 21.- Las disposiciones de la presente resolución regirán a partir del 1° de julio de 2027.",
      null,
    ],
  ] as const) {
    const { vigencia, validity, targets } = argentine(change, FROM_ITS_DAY, "Comuníquese, publíquese y archívese.");
    assert.deepEqual(
      [vigencia?.date, validity, spelled(targets)],
      ["2026-11-05", null, [["updates Resolución N° 5/2020", clauses].filter(Boolean).join(" · ")]],
      change,
    );
  }
});

test("Argentina: where something in it begins on another day, the page says so beside the day of the whole", () => {
  for (const [clause, date] of [
    [
      "La presente resolución entrará en vigencia el día de su publicación en el Boletín Oficial, con excepción del artículo 4°, que regirá desde el 1° de enero de 2027.",
      "2026-11-05",
    ],
    ["Con excepción de lo dispuesto en el artículo 4°, la presente resolución entrará en vigencia el día de su publicación.", "2026-11-05"],
    ["La presente resolución entrará en vigencia el 1° de enero de 2027, salvo el artículo 4°, que lo hará a los TREINTA (30) días.", "2027-01-01"],
    ["La presente resolución entrará en vigencia el día de su publicación y los artículos 4° y 5° a partir del 1° de julio de 2027.", "2026-11-05"],
    ["La presente resolución entrará en vigencia el día siguiente al de su publicación y tendrá efectos retroactivos al 1° de octubre de 2026.", "2026-11-06"],
    ["La presente entrará en vigencia el día de su publicación. Lo dispuesto en el artículo 4° regirá a partir del 1° de enero de 2027.", "2026-11-05"],
    ["La presente entrará en vigencia el día de su publicación. El artículo 4° entrará en vigencia a los SESENTA (60) días.", "2026-11-05"],
    ["La presente entrará en vigencia el día de su publicación. Los nuevos valores serán de aplicación a partir del 1° de enero de 2027.", "2026-11-05"],
    [
      "La presente entrará en vigencia el día de su publicación. Establécese que, a partir del 1° de mayo de 2027, las empresas deberán informar por vía electrónica.",
      "2026-11-05",
    ],
    // Silent on its own beginning: the day of the general rule, and the later one is not passed over.
    ["Fíjase en PESOS CIEN ($ 100) el canon por hectárea a partir del 1° de enero de 2027.", "2026-11-14"],
  ] as const) {
    const { vigencia, apart } = argentine(clause);
    assert.deepEqual([vigencia?.date, apart], [date, true], clause);
  }
  for (const clause of [
    FROM_ITS_DAY,
    "La presente entrará en vigencia el día de su publicación. Los titulares tendrán SESENTA (60) días desde la entrada en vigencia de la presente para adecuarse.",
    "La presente entrará en vigencia el día de su publicación. Los permisos tendrán vigencia por DOS (2) años a partir de su otorgamiento.",
    "La presente entrará en vigencia el día de su publicación. Las empresas inscriptas a partir del 1° de enero de 2020 actualizarán sus datos.",
    "Prorrógase la vigencia del plazo para inscribirse en el Registro por UN (1) año a contar desde el 8 de julio de 2027. La presente entrará en vigencia el día de su publicación.",
    "La presente entrará en vigencia el día de su publicación. El pago fuera de término devengará intereses desde el vencimiento hasta la fecha de su efectivo pago.",
    "La presente entrará en vigencia el día de su publicación, de conformidad con el artículo 4° del Decreto N° 300 del 5 de junio de 2024.",
    "La presente entrará en vigencia el día de su publicación y se comunicará a las provincias que menciona el Decreto N° 5 del 3 de marzo de 2020.",
  ]) {
    const { vigencia, apart } = argentine(clause);
    assert.deepEqual([vigencia?.date, apart], ["2026-11-05", false], clause);
  }
});

test("Argentina: what stands behind the last article, an agreement, an older act, the bases of a programme, is not the document's own", () => {
  for (const behind of [
    "ANEXO\nCONVENIO MARCO DE COOPERACIÓN\nCLÁUSULA PRIMERA: OBJETO. Cooperar.\nCLÁUSULA SEGUNDA: VIGENCIA. El presente tendrá una vigencia de DOS (2) años a partir de la fecha de su suscripción.",
    "ANEXO I - MODELO DE CONTRATO\nPRIMERA. OBJETO. Prestar servicios.\nSEGUNDA. PLAZO. El presente instrumento tendrá una vigencia de CUATRO (4) años contados a partir de su firma.",
    "BASES Y CONDICIONES\n1. OBJETO. El programa fomenta la minería.\n2. PLAZO. El presente programa tendrá vigencia hasta el 31 de diciembre de 2027.",
    "DECRETO N° 45/2024\nSALTA, 3 de marzo de 2024\nEL GOBERNADOR DECRETA:\nARTÍCULO 1°.- Apruébase el régimen.\nARTÍCULO 2°.- Derógase el Decreto N° 1000/2010.\nARTÍCULO 3°.- Modifícase el artículo 5° del Decreto N° 2000/2015.\nARTÍCULO 4°.- El presente decreto entrará en vigencia el 1° de abril de 2024.",
    "ANEXO I - RESOLUCIÓN N° 5 DE FECHA 3 DE MARZO DE 2020 DE LA SECRETARÍA DE MINERÍA Y SUS MODIFICATORIAS (TEXTO ORDENADO)\nARTÍCULO 1°.- Créase el Registro.\nARTÍCULO 2°.- Derógase la Resolución N° 3/2010.",
  ]) {
    const { vigencia, validity, targets } = argentine(
      "Apruébase el documento que se acompaña.",
      FROM_ITS_DAY,
      `Comuníquese, publíquese y archívese.\nJuan Pérez\n${behind}`,
    );
    assert.deepEqual([vigencia?.date, validity, targets], ["2026-11-05", null, []], behind);
  }
});

test("Argentina: how long a permit, a certificate or an entry lasts is not how long the instrument does", () => {
  for (const clause of [
    "Tendrán una vigencia de DOS (2) años los permisos de exploración otorgados en el marco de la presente resolución.",
    "La inscripción en el Registro creado por la presente tendrá una vigencia de UN (1) año a partir de su emisión, y podrá renovarse.",
    "Los certificados emitidos conforme la presente medida tendrán vigencia hasta el 31 de diciembre de 2027.",
    "El certificado, en los términos de la presente resolución, tendrá una vigencia de SEIS (6) meses.",
    "La constancia de inscripción prevista en esta resolución regirá por el plazo de DOCE (12) meses.",
    "La presente autorización se otorga con carácter precario y tendrá una vigencia de UN (1) año.",
    "La presente resolución crea el Certificado de Proveedor Minero, que será emitido por la Secretaría y tendrá una vigencia de UN (1) año.",
    "El presente permiso es intransferible y tendrá una vigencia de DOS (2) años.",
    // “La disposición”, “la medida” is the one of the sentence before.
    "La inscripción se otorgará mediante disposición de la Dirección Nacional; la disposición tendrá una vigencia de UN (1) año.",
    "La Autoridad Minera podrá disponer la suspensión preventiva de las tareas. La medida regirá por el plazo de TREINTA (30) días corridos, prorrogable por única vez.",
  ]) {
    const { validity, vigencia } = argentine(clause, FROM_ITS_DAY);
    assert.deepEqual([validity, vigencia?.date], [null, "2026-11-05"], clause);
  }
  for (const [clause, zh, until] of [
    ["La presente medida tendrá vigencia hasta el 31 de enero de 2027.", "有效到 2027年1月31日", "2027-01-31"],
    ["La presente medida tendrá vigencia por el plazo de UN (1) año, prorrogable por igual período.", "有效期 1 年", "2027-11-05"],
    ["El plazo de vigencia de la presente medida será de UN (1) año contado a partir de su publicación en el Boletín Oficial.", "有效期 1 年", "2027-11-05"],
    ["El término de vigencia de la presente medida será de CIENTO OCHENTA (180) días contados desde el 1° de enero de 2027.", "有效期 180 天", "2027-06-30"],
    // Working days cannot be counted without the holidays: told in words.
    ["La presente medida tendrá una vigencia de SESENTA (60) días hábiles desde su publicación.", "有效期 60 个工作日", null],
  ] as const) {
    const { validity } = argentine(clause, FROM_ITS_DAY);
    assert.deepEqual([validity?.zh, validity?.until], [zh, until], clause);
  }
});

test("Argentina: observations on a file, a register or a request are no comments on a draft", () => {
  for (const clause of [
    "Las empresas inscriptas deberán presentar sus propuestas de inversión y observaciones hasta el 15 de enero de 2027.",
    "Invítase a las provincias a remitir sus observaciones al padrón de productores dentro de los TREINTA (30) días de la publicación de la presente.",
    "Publicada la solicitud de concesión, los interesados podrán formular observaciones dentro de los DIEZ (10) días hábiles.",
    "Habilítase la casilla consultas@example.gob.ar para la recepción de consultas y sugerencias sobre el uso del Registro, hasta el 31 de marzo de 2027.",
    // How it will be done each time, what companies owe, what the provinces are asked for.
    "La consulta pública de cada informe de impacto ambiental tendrá una duración de TREINTA (30) días corridos contados desde la publicación.",
    "Los interesados podrán presentar observaciones al Informe de Impacto Ambiental dentro de los DIEZ (10) días corridos de su publicación.",
    "Fíjase hasta el 31 de marzo de 2027 el plazo para que las empresas presenten el Informe de Impacto Ambiental actualizado y contesten las observaciones de la Autoridad de Aplicación.",
    "Dispónese que las empresas remitan los informes de impacto ambiental y las observaciones de los municipios hasta el 31 de marzo de 2027.",
    "Convócase a las Provincias a presentar propuestas para la elaboración de un proyecto de decreto reglamentario hasta el 31 de marzo de 2027.",
    // A rule for every report or draft that is still to come.
    "Establécese el procedimiento de consulta pública de los Informes de Impacto Ambiental, con un plazo de TREINTA (30) días corridos contados desde su publicación.",
    "Dispónese la participación ciudadana en la evaluación de los Informes de Impacto Ambiental de proyectos de explotación, por un plazo de TREINTA (30) días corridos contados desde su publicación.",
    "Fíjase el plazo para la recepción de observaciones al Informe de Impacto Ambiental en DIEZ (10) días corridos desde su publicación en el sitio web.",
    "Fíjase en DIEZ (10) días el plazo para la recepción de observaciones al Informe de Impacto Ambiental del Proyecto Minero, desde su publicación.",
    "Fíjase en DIEZ (10) días el plazo para la recepción de observaciones al Informe de Impacto Ambiental presentado por el Titular del Proyecto, desde su publicación.",
    "Dispónese la consulta pública obligatoria de los Informes de Impacto Ambiental de la etapa de explotación, por el término de TREINTA (30) días corridos.",
    "Declárase obligatoria la participación ciudadana en la evaluación de los Informes de Impacto Ambiental, con un plazo no menor a TREINTA (30) días corridos.",
    "Dispónese la consulta pública del proyecto de norma que elabore cada Dirección, por el plazo de QUINCE (15) días corridos desde su publicación.",
    "Establécese el procedimiento de consulta pública para los proyectos de resolución que elabore la Secretaría, por el término de QUINCE (15) días hábiles contados desde su publicación.",
  ])
    assert.equal(argentine(clause, FROM_ITS_DAY).comment, null, clause);
  // On the report of one project, by the name of the project or of the company.
  for (const [clause, zh] of [
    [
      "Sométese a consulta pública el Informe de Impacto Ambiental del proyecto “Cerro Alto”, presentado por la empresa Minera Alta S.A., por el plazo de TREINTA (30) días corridos contados desde su publicación en el Boletín Oficial.",
      "公布后 30 天内可以提意见",
    ],
    [
      "Convócase a consulta pública por TREINTA (30) días corridos, a partir de la publicación de la presente, respecto del Informe de Impacto Ambiental del Proyecto Ejemplo.",
      "公布后 30 天内可以提意见",
    ],
    [
      "Sométese a consulta pública el INFORME DE IMPACTO AMBIENTAL DEL PROYECTO MINERO CERRO ALTO por el plazo de TREINTA (30) días corridos contados desde su publicación.",
      "公布后 30 天内可以提意见",
    ],
    [
      "Sométese a consulta pública el Informe de Impacto Ambiental de la Etapa de Explotación presentado por MINERA ALTA S.A., por el plazo de TREINTA (30) días corridos contados desde su publicación.",
      "公布后 30 天内可以提意见",
    ],
    ["Fíjase en TREINTA (30) días el plazo para la recepción de observaciones al Informe de Impacto Ambiental del proyecto Cerro Alto.", "30 天内可以提意见"],
    [
      "Póngase en consulta pública los proyectos de resolución que como Anexos I y II forman parte de la presente, por el plazo de QUINCE (15) días corridos contados desde su publicación.",
      "公布后 15 天内可以提意见",
    ],
  ] as const)
    assert.equal(argentine(clause, FROM_ITS_DAY).comment?.zh, zh, clause);
  const own = argentine("Habilítase la recepción de opiniones sobre el proyecto de reglamento hasta el 15 de enero de 2027.", FROM_ITS_DAY).comment;
  assert.equal(own?.until, "2027-01-15");
  const report = argentine(
    "Dispónese la apertura de la participación ciudadana respecto del Informe de Impacto Ambiental del proyecto Cerro Alto.",
    "Habilítese la recepción de consultas y observaciones sobre dicho Informe durante quince (15) días hábiles a partir de la publicación de la presente.",
  ).comment;
  assert.equal(report?.zh, "公布后 15 个工作日内可以提意见");
});

test("Argentina: which instrument is ended or changed, and how much of it", () => {
  for (const [sentence, ...expected] of [
    ["Queda derogada la Resolución N° 55/2008.", "repeals Resolución N° 55/2008"],
    ["Quedan derogadas las Resoluciones N° 55/2008 y N° 56/2009.", "repeals Resolución N° 55/2008", "repeals Resolución N° 56/2009"],
    ["Revócase la Resolución N° 10/2015.", "repeals Resolución N° 10/2015"],
    ["Derógase la Resolución de la Secretaría de Minería N° 10/2015.", "repeals Resolución N° 10/2015"],
    ["Derógase la Resolución (SM) N° 10/2015, por los motivos expuestos en los considerandos.", "repeals Resolución N° 10/2015"],
    ["Derógase, a partir de la entrada en vigencia de la presente, la Resolución N° 10/2015.", "repeals Resolución N° 10/2015"],
    ["Déjase sin efecto, en los términos del artículo 17 de la Ley N° 19.549, la Resolución N° 10/2015.", "repeals Resolución N° 10/2015"],
    ["Derógase la Resolución N° 10/2015 y toda otra norma que se oponga a la presente.", "repeals Resolución N° 10/2015"],
    ["Derógase el Decreto N° 100 del 3 de marzo de 2010 y su modificatorio N° 200 del 4 de abril de 2011.", "repeals Decreto N° 100/2010"],
    ["Deróganse las Leyes Nros. 24.196, 24.224 y 25.243.", "repeals Ley N° 24.196", "repeals Ley N° 24.224", "repeals Ley N° 25.243"],
    ["Derógase el Código Aduanero.", "repeals Código Aduanero"],
    // By the number of the electronic file, which holds the year.
    ["Derógase la Resolución N° RESOL-2020-5-APN-SM#MDP.", "repeals Resolución N° 5/2020"],
    ["Derógase la Disposición DI-2020-7-APN-DNIM#MDP del 3 de marzo de 2020.", "repeals Disposición N° 7/2020"],
    ["Deróganse las Resoluciones Nros. RESOL-2019-1-APN-SM#MPYT y RESOL-2020-2-APN-SM#MDP.", "repeals Resolución N° 1/2019", "repeals Resolución N° 2/2020"],
    ["Derógase la Resolución General N° RESOG-2019-4400-E-AFIP-AFIP.", "repeals Resolución General N° 4400/2019"],
    ["Derógase la Resolución N° RESOL-2020-5-APN-SM#MDP, excepto su Anexo II.", "repeals Resolución N° 5/2020 · 范围见原文"],
    [
      "Derógase el artículo 3° de la Resolución N° RESOL-2020-5-APN-SM#MDP y su modificatoria, la Resolución N° RESOL-2021-9-APN-SM#MDP.",
      "repeals Resolución N° 5/2020 · 第3条",
    ],
    ["Sustitúyese el artículo 1° del Anexo II de la Resolución N° RESOL-2020-5-APN-SM#MDP por el siguiente:", "updates Resolución N° 5/2020 · 附件二第1条"],
    [
      "Deróganse las siguientes normas: a) la Resolución N° 5/2020; b) la Resolución N° 6/2020 de la ex Secretaría de Industria, Comercio y Minería; c) los artículos 3° y 4° de la Ley N° 24.196.",
      "repeals Resolución N° 5/2020",
      "repeals Resolución N° 6/2020",
      "repeals Ley N° 24.196 · 第3条、第4条",
    ],
    // Not on the day that this one begins.
    ["Derógase, a partir del 1° de enero de 2027, la Resolución N° 10/2015.", "repeals Resolución N° 10/2015 · 范围见原文"],
    ["Derógase, a partir de la entrada en vigencia de la Ley N° 27.742, el Decreto N° 100/2010.", "repeals Decreto N° 100/2010 · 范围见原文"],
    // What it once changed, or what comes back with its end, is named beside it.
    ["Derógase la Resolución N° 10/2015, modificatoria de la Resolución N° 5/2012.", "repeals Resolución N° 10/2015"],
    ["Derógase la Resolución N° 10/2015 y restablécese la vigencia de la Resolución N° 5/2012.", "repeals Resolución N° 10/2015"],
    // Parts, down to the item.
    ["Derógase el inciso b) del artículo 5° de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 第5条b项"],
    ["Derógase el segundo párrafo del artículo 5° de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 第5条的部分内容"],
    ["Deróganse los incisos b) y c) del artículo 5° de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 第5条的部分内容"],
    ["Derógase el Título II de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 部分条文"],
    ["Quedan sin efecto los Capítulos III y IV de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 部分条文"],
    ["Derógase el Anexo II de la Resolución N° 55/2008.", "repeals Resolución N° 55/2008 · 附件二"],
    ["Deróganse los artículos 3° a 7° de la Ley N° 24.196.", "repeals Ley N° 24.196 · 第3条至第7条"],
    ["Deróganse los artículos 3° a 7° inclusive de la Resolución N° 5/2020.", "repeals Resolución N° 5/2020 · 第3条至第7条"],
    ["Deróganse los artículos 3° a 7° y 12 de la Ley N° 24.196.", "repeals Ley N° 24.196 · 第3条至第7条、第12条"],
    ["Deróganse los artículos 3°, 5°, 7° a 9° y 12 de la Ley N° 24.196.", "repeals Ley N° 24.196 · 第3条、第5条、第7条至第9条、第12条"],
    ["Derógase el artículo 3° y el Anexo II de la Resolución N° 5/2020.", "repeals Resolución N° 5/2020 · 第3条、附件二"],
    ["Deróganse los Anexos II, III y IV de la Resolución N° 5/2020.", "repeals Resolución N° 5/2020 · 附件二、附件三、附件四"],
    [
      "Derógase el inciso a) del artículo 3°, el artículo 5° y el Anexo II de la Resolución N° 5/2020.",
      "repeals Resolución N° 5/2020 · 第3条a项、第5条、附件二",
    ],
    ["Deróganse el inciso c) del artículo 9° y el artículo 11 de la Ley N° 24.196.", "repeals Ley N° 24.196 · 第9条c项、第11条"],
    // Each part with its own instrument; what changed one of them is no target.
    ["Deróganse los artículos 12 de la Ley N° 24.196 y 4° de la Ley N° 25.429.", "repeals Ley N° 24.196 · 第12条", "repeals Ley N° 25.429 · 第4条"],
    [
      "Deróganse el artículo 3° de la Resolución N° 5/2020 y el 4° de la Resolución N° 6/2020.",
      "repeals Resolución N° 5/2020 · 第3条",
      "repeals Resolución N° 6/2020 · 第4条",
    ],
    [
      "Deróganse los artículos 3° y 4° de las Resoluciones N° 5/2020 y N° 6/2020.",
      "repeals Resolución N° 5/2020 · 范围见原文",
      "repeals Resolución N° 6/2020 · 范围见原文",
    ],
    ["Derógase el artículo 11 de la Ley N° 24.196 y su modificatoria, Ley N° 25.429.", "repeals Ley N° 24.196 · 第11条"],
    [
      "Derógase el inciso b) del artículo 3° de la Resolución N° 5/2020 y su modificatoria, la Resolución N° 6/2020.",
      "repeals Resolución N° 5/2020 · 第3条b项",
    ],
    ["Deróganse los artículos 3°, 4° y 7° bis de la Resolución N° 89/2019 de esta Secretaría.", "repeals Resolución N° 89/2019 · 第3条、第4条、第7条之二"],
    ["Elimínase el inciso c) del artículo 4° de la Resolución N° 55/2008.", "updates Resolución N° 55/2008 · 第4条c项"],
    ["Suprímese del Anexo II, aprobado por el artículo 2° del Decreto N° 50/2019, la Dirección de Minería.", "updates Decreto N° 50/2019 · 附件二"],
    [
      "Sustitúyese el inciso c) del artículo 5° del Anexo I de la Resolución N° 10/2015 por el siguiente: “c) Declaración jurada.”",
      "updates Resolución N° 10/2015 · 附件一第5条c项",
    ],
    [
      "Deróganse la Resolución N° 10/2015, el artículo 5° de la Resolución N° 20/2016 y la Resolución N° 30/2017.",
      "repeals Resolución N° 10/2015",
      "repeals Resolución N° 20/2016 · 第5条",
      "repeals Resolución N° 30/2017",
    ],
    ["Derógase parcialmente la Resolución N° 10/2015, en lo que respecta a los plazos de su artículo 4°.", "repeals Resolución N° 10/2015 · 范围见原文"],
    ["Déjase sin efecto el plazo fijado en la Resolución N° 33/2025.", "repeals Resolución N° 33/2025 · 范围见原文"],
    ["Déjase sin efecto el Reglamento “Mecanismos de Revisión” aprobado por la Resolución ORSNA N° 111/2008.", "repeals Resolución N° 111/2008 · 范围见原文"],
    // Not all of it, in words that are not gone into, before the full stop or behind it.
    ["Derógase la Resolución N° 5/2020 y mantiénese la vigencia de su artículo 3°.", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 5/2020 y exceptúase de la derogación al artículo 3°.", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 5/2020; mantiénese vigente su artículo 3°.", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 5/2020. Exceptúase de lo dispuesto precedentemente al artículo 3°.", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 5/2020 (excepto su artículo 3°).", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 5/2020 (artículos 3° y 4°).", "repeals Resolución N° 5/2020 · 范围见原文"],
    ["Derógase la Resolución N° 10/2015 en cuanto se oponga a la presente.", "repeals Resolución N° 10/2015 · 范围见原文"],
    ["Déjase sin efecto la Resolución N° 10/2015 en sus artículos 2° y 3°.", "repeals Resolución N° 10/2015 · 范围见原文"],
    ["Derógase la Resolución N° 10/2015, con excepción de sus artículos 1° y 2°, que mantienen su vigencia.", "repeals Resolución N° 10/2015 · 范围见原文"],
    [
      "Deróganse las Resoluciones N° 10/2015 y N° 11/2016, salvo el Anexo II de esta última.",
      "repeals Resolución N° 10/2015 · 范围见原文",
      "repeals Resolución N° 11/2016 · 范围见原文",
    ],
    // Named on the way to what is changed, or as what it is changed into.
    ["Modifícase, en los términos de la Ley N° 24.196, el artículo 3° de la Resolución N° 5/2020.", "updates Resolución N° 5/2020 · 第3条"],
    ["Sustitúyese el Anexo I del Decreto N° 100/2010 por el Anexo I de la Resolución N° 6/2020.", "updates Decreto N° 100/2010 · 附件一"],
    ["Sustitúyese el artículo 1° del Decreto N° 100/2010, modificado por el Decreto N° 200/2011, por el siguiente:", "updates Decreto N° 100/2010 · 第1条"],
    [
      "Sustitúyese el artículo 18 del Anexo I aprobado por el Decreto N° 300/24 y sus modificatorios por el siguiente:",
      "updates Decreto N° 300/2024 · 附件一第18条",
    ],
    ["Sustitúyese el artículo 6°, inciso c) del Anexo I al Decreto N° 300/24 por el siguiente:", "updates Decreto N° 300/2024 · 附件一第6条c项"],
    ["Sustitúyese el anexo al artículo 1° de la Resolución N° 30/2018 por el que integra la presente.", "updates Resolución N° 30/2018 · 第1条的附件"],
    ["Incorpórase como artículo 5° bis de la Resolución N° 5/2020 el siguiente:", "updates Resolución N° 5/2020 · 第5条之二"],
    ["Sustitúyese la referencia a la Ley N° 24.196 por la Ley N° 27.742 en el artículo 3° de la Resolución N° 5/2020."],
    ["Sustitúyese la expresión “Ley N° 24.196” por “Ley N° 27.742” en la Resolución N° 5/2020."],
    ["Sustitúyese, en los términos del Decreto N° 300/2024, el Anexo I de la Resolución N° 5/2020.", "updates Resolución N° 5/2020 · 附件一"],
    ["Sustitúyense el artículo 3° y el Anexo I de la Resolución N° 5/2020.", "updates Resolución N° 5/2020 · 第3条、附件一"],
    ["Modifícase el artículo 1° del Contrato aprobado por la Resolución N° 5/2020."],
    // More of it than the parts that stand before its name.
    ["Derógase el artículo 3° de la Resolución N° 5/2020 y los artículos 5° y 6° de su Anexo I.", "repeals Resolución N° 5/2020 · 第3条、部分条文"],
    ["Deróganse los artículos 3° y 4° de la Resolución N° 5/2020 y el Anexo II de la misma.", "repeals Resolución N° 5/2020 · 第3条、第4条、部分条文"],
    ["Sustitúyese el artículo 3° de la Resolución N° 5/2020 y el Anexo I de la misma por los siguientes.", "updates Resolución N° 5/2020 · 第3条、部分条文"],
    // An item of a list has the exception that stands in it, and no other has it.
    ["Deróganse: a) la Resolución N° 5/2020; b) la Resolución N° 6/2020.", "repeals Resolución N° 5/2020", "repeals Resolución N° 6/2020"],
    [
      "Deróganse las siguientes normas: a) la Resolución N° 5/2020, con excepción de su artículo 3°; b) la Resolución N° 6/2020.",
      "repeals Resolución N° 5/2020 · 范围见原文",
      "repeals Resolución N° 6/2020",
    ],
    [
      "Deróganse las siguientes normas:\n1. Resolución N° 5/2020, salvo en lo que respecta a los trámites iniciados;\n2. Resolución N° 6/2020;\n3. Resolución N° 7/2020.",
      "repeals Resolución N° 5/2020 · 范围见原文",
      "repeals Resolución N° 6/2020",
      "repeals Resolución N° 7/2020",
    ],
    // So many items that a pattern which reads each of them two ways would never end.
    [
      "Deróganse los incisos a), c), e), i), l), o), v) y x) del artículo 20, los incisos a), c), e), i), l) y o) del artículo 81 y los incisos a), c), e), i), l) y o) del artículo 87 de la Ley de Impuesto a las Ganancias, texto ordenado por el Decreto N° 824/2019.",
    ],
    // “Derogase” without its accent is a wish or a condition.
    ["Los beneficios no se verán afectados aunque se derogase el Decreto N° 100/2010."],
    ["En caso de que se modificase el artículo 8° de la Ley N° 24.196, la estabilidad fiscal se mantendrá."],
    ["La norma que sustituyese al Decreto N° 100/2010 deberá respetar los derechos adquiridos."],
    // What the instrument once granted, whatever stands against it, what would happen if.
    ["Queda sin efecto la autorización otorgada por la Resolución N° 55/2008."],
    ["Déjanse sin efecto las prórrogas concedidas mediante la Resolución N° 33/2025 y la Disposición N° 12/2024."],
    ["Queda derogada toda norma que se oponga a la presente."],
    ["Derógase toda disposición que se oponga a la presente resolución y a la Ley N° 24.196."],
    ["Si el titular no cumple, queda sin efecto la Resolución N° 55/2008."],
  ] as const)
    assert.deepEqual(spelled(argentine(sentence, FROM_ITS_DAY).targets), expected, sentence);
});

const SIGNED = ["自然资源部", "2026年12月1日"] as const,
  OLD = "《示例收益通知》（国土资发〔2010〕5号）",
  RULES = "《示例缴款规程》",
  OWN = "本通知自2027年1月1日起施行";
const chinese = (title: string, ...lines: string[]) => chineseLifecycle({ text: ["各省厅：", ...lines].join("\n"), title, publicationDate: "2026-12-05" });
const does = (sentence: string, title = "自然资源部关于规范收益管理的通知") => spelled(chinese(title, ...sentence.split("\n"), ...SIGNED).targets);

const issuing = (last: string) =>
  chineseLifecycle({
    title: "关于印发《矿产资源储量核查办法》的通知",
    text: `各省自然资源主管部门：\n现将《矿产资源储量核查办法》印发给你们，请遵照执行。\n自然资源部\n2026年11月3日\n矿产资源储量核查办法\n第一条 为规范储量核查，制定本办法。\n第二条 采矿权人应当每年核查一次。\n第十条 ${last}`,
    publicationDate: "2026-11-05",
  });

test("China: one day of beginning, however it is said", () => {
  for (const clause of [
    "本办法自2027年1月1日起施行。",
    "本办法自 2027 年 1 月 1 日 起 施 行 。",
    "本办法自二〇二七年一月一日起正式施行。",
    "本办法从2027年1月1日开始施行。",
    "本办法于2027年1月1日起实施。",
    "本办法2027年1月1日起执行。",
    "本办法自2027年1月1日零时起施行。",
    "本实施细则自2027年1月1日起实行。",
    "本管理办法由自然资源部负责解释，自2027年1月1日起施行。",
  ]) {
    const { vigencia, apart } = issuing(clause);
    assert.deepEqual([vigencia?.date, vigencia?.basis, apart], ["2027-01-01", "stated", false], clause);
  }
  assert.equal(issuing("本办法自公布之日后30日起施行。").vigencia?.date, "2026-12-03");
  const term = issuing("本办法执行期限为2027年1月1日至2029年12月31日。");
  assert.deepEqual([term.vigencia?.date, term.validity?.until], ["2027-01-01", "2029-12-31"]);
  // It says when, and no day follows from it.
  for (const clause of ["本办法的施行日期由自然资源部另行公布。", "本办法自2027年元旦起施行。"]) {
    const { vigencia, begins } = issuing(clause);
    assert.deepEqual([vigencia, begins?.zh, !!begins], [null, null, true], clause);
  }
  for (const clause of [
    "依照本办法订立的合同自双方签字之日起生效。",
    "本办法施行后6个月内，采矿权人应当完成整改并组织实施。",
    "核查报告延长至2027年1月1日执行。",
  ]) {
    const { vigencia, begins } = issuing(clause);
    assert.deepEqual([vigencia, begins], [null, null], clause);
  }
});

test("China: where some of it begins on another day, the page says so beside the day of the whole", () => {
  for (const [clause, date] of [
    ["本办法自2026年12月1日起施行，其中第二条自2027年1月1日起施行。", "2026-12-01"],
    ["本办法自2026年12月1日起施行。第二条自2027年1月1日起施行。", "2026-12-01"],
    ["除第二条自2027年1月1日起施行外，本办法自2026年12月1日起施行。", "2026-12-01"],
    ["除第二条外，本办法自2026年12月1日起施行。", "2026-12-01"],
    ["本办法自2026年12月1日起施行，第二条的施行日期另行公布。", "2026-12-01"],
    ["本办法自2026年12月1日起施行，现有矿山自2027年7月1日起执行。", "2026-12-01"],
    ["自2027年7月1日起，新建矿山应当按照本办法核查储量。本办法自2026年12月1日起施行。", "2026-12-01"],
  ] as const) {
    const { vigencia, apart } = issuing(clause);
    assert.deepEqual([vigencia?.date, apart], [date, true], clause);
  }
  for (const clause of [
    "本办法自2026年12月1日起施行，已经受理的申请按原规定办理。",
    "本办法自2026年12月1日起施行。2010年5月1日施行的《矿产资源储量核查规定》同时废止。",
    "采矿许可证自颁发之日起生效。本办法自2026年12月1日起施行。",
    "国家标准《矿产资源储量分类》自2027年5月1日起实施。本办法自2026年12月1日起施行。",
  ]) {
    const { vigencia, apart } = issuing(clause);
    assert.deepEqual([vigencia?.date, apart], ["2026-12-01", false], clause);
  }
});

test("until when comments are taken: between two days, and a day without its year", () => {
  const { comment } = argentineLifecycle({
    text: `${RECITALS}ARTÍCULO 2°.- Convócase a la ciudadanía a presentar opiniones sobre el proyecto de resolución que como Anexo integra la presente, entre el 10 de noviembre de 2026 y el 10 de enero de 2027.\nARTÍCULO 9°.- Comuníquese, publíquese y archívese.`,
    publicationDate: "2026-11-05",
    draft: true,
  });
  assert.deepEqual([comment?.from, comment?.until, comment?.how], ["2026-11-10", "2027-01-10", null]);
  for (const [clause, from, until, counted] of [
    ["现向社会公开征求意见，意见建议请于12月4日前反馈。", null, "2026-12-04", true],
    ["请于1月20日前将意见反馈自然资源部。", null, "2027-01-20", true],
    ["本次征求意见时间为30天，自2026年11月5日至12月4日。", "2026-11-05", "2026-12-04", false],
    ["公开征求意见的时间为2026年12月5日至1月4日。", "2026-12-05", "2027-01-04", false],
  ] as const) {
    const title = "自然资源部关于公开征求《矿产资源储量核查办法（征求意见稿）》意见的公告",
      { comment: read } = chineseLifecycle({ title, text: `${title}\n${clause}`, publicationDate: "2026-11-05", draft: true });
    assert.deepEqual([read?.from, read?.until, !!read?.how], [from, until, counted], clause);
  }
});

test("China: only a day by which opinions are wanted ends the time for them", () => {
  for (const [until, ...lines] of [
    ["2026-12-20", "请认真研究，于12月20日前书面反馈。"],
    ["2026-12-20", "请研究提出意见，于12月20日前以正式文件报送我部。"],
    ["2026-12-20", "请各单位组织有关人员研究，于12月20日前反馈意见。"],
    ["2026-12-20", "请各单位于12月20日下班前将意见反馈我部，逾期未反馈的视为无意见。"],
    ["2026-12-20", "请于12月20日前填写《意见反馈表》并发送至邮箱yijian@example.gov.cn。"],
    ["2027-01-05", "有关单位和各界人士可在2027年1月5日前，通过以下方式提出意见："],
    ["2027-01-04", "意见反馈截止时间为2027年1月4日。"],
    ["2027-01-04", "现向社会公开征求意见，截止时间为2027年1月4日。"],
    ["2027-01-03", "现向社会公开征求意见，公示期自2026年12月5日起至2027年1月3日止。"],
    // Beside another day, for something else.
    ["2026-12-30", "请各单位确定一名联系人，于2026年12月10日前反馈联系方式；书面意见请于2026年12月30日前报送我部。"],
    ["2026-12-30", "请于12月10日前反馈联系人名单，并于12月30日前提出修改意见。"],
    ["2026-12-20", "请于12月10日前反馈联系人名单。", "请于12月20日前将意见反馈自然资源部。"],
    ["2027-01-31", "我部定于2027年1月20日召开座谈会听取意见，请于2027年1月10日前报名。书面意见可于2027年1月31日前提交。"],
    ["2027-01-04", "报名截止时间为2026年12月10日，意见反馈截止时间为2027年1月4日。"],
    ["2026-12-30", "截至2026年11月30日，共收到反馈意见120条，现再次公开征求意见，请于2026年12月30日前反馈。"],
    ["2026-12-20", "请于12月20日前反馈意见。", "第一条 为规范统计，制定本办法。", "第五条 矿山企业应当于2027年3月31日前自查并提出改进意见。"],
    [null, "请于12月10日前反馈联系人名单。"],
    [null, "请各单位确定一名联系人，于2026年12月10日前反馈我部。"],
    [null, "请于12月10日前反馈联系方式，逾期未反馈的视为无意见。"],
    [null, "请于12月20日前将《关于加强统计的指导意见》落实情况反馈我部。"],
    [null, "请自通知印发之日起5日内报送联系人名单，并组织征求意见。"],
    [null, "整治期限自2027年1月1日至2027年12月31日，请提出意见。"],
    [null, "截至2026年11月30日，共收到反馈意见120条。"],
    [null, "第一条 为规范统计，制定本办法。", "第五条 矿山企业应当于2027年3月31日前自查并提出改进意见。"],
    // One day for some, another for the others.
    [null, "单位意见请于2026年12月20日前反馈，公众意见请于2026年12月30日前反馈。"],
  ] as const) {
    const title = "自然资源部关于公开征求《矿产资源储量核查办法（征求意见稿）》意见的公告",
      { comment } = chineseLifecycle({ title, text: [title, ...lines].join("\n"), publicationDate: "2026-11-05", draft: true });
    assert.equal(comment?.until ?? null, until, lines.join(""));
  }
});

test("China: a document that is ended, however it is said", () => {
  for (const sentence of [
    `${OWN}。${OLD}同时废止。`,
    `${OWN}，有效期5年，${OLD}同时废止。`,
    `${OWN}。${OLD}自2027年1月1日起废止。`,
    `${OLD}，自本通知印发之日起停止执行。`,
    `自标准实施之日起，${OLD}废止。`,
    `一、废止${OLD}。`,
    `将${OLD}予以废止。`,
    `对${OLD}予以废止。`,
    `${OLD}同时停止执行。`,
    `经研究，决定废止${OLD}。`,
    `经研究，我部决定，废止${OLD}。`,
    `自然资源部决定废止${OLD}。`,
    `${OLD}及其配套文件同时废止。`,
    `本办法施行后，${OLD}不再执行。`,
    `根据《规章制定程序条例》，${OLD}自本通知印发之日起废止。`,
    `现予公布，自2027年1月1日起施行，${OLD}同时废止。`,
    // Who made it, and when.
    `原${OLD}同时废止。`,
    `原国土资源部2010年印发的${OLD}同时废止。`,
    `2014年10月1日施行的${OLD}同时废止。`,
    `2013年1月2日经国务院同意、由国务院办公厅印发的${OLD}同时废止。`,
    `原国家安全生产监督管理总局2010年5月24日公布，2013年8月29日第一次修正、2015年5月29日第二次修正的${OLD}同时废止。`,
    // What stands behind says nothing of the old document.
    `${OWN}。${OLD}同时废止，${RULES}继续有效。`,
    `${OWN}。${OLD}同时废止，此前已受理的申请仍按原规定办理。`,
    `${OWN}。${OLD}同时废止。本通知施行前已取得的采矿许可证继续有效。`,
    `涉及收益的，按照《示例收益办法》执行。${OLD}同时废止。`,
  ])
    assert.deepEqual(does(sentence), [`repeals ${OLD}`], sentence);
  for (const sentence of [
    `${OWN}，${OLD}、${RULES}同时废止。`,
    `二、废止${OLD}、${RULES}。`,
    `自本通知施行之日起，${OLD}和${RULES}即行废止。`,
    `${OLD}、${RULES}等2件规范性文件同时废止。`,
    // One by one, in one sentence or line by line.
    `以下文件同时废止：${OLD}、${RULES}。`,
    `将下列文件予以废止：1.${OLD}；2.${RULES}。`,
    `经研究，决定废止下列规范性文件：\n1.${OLD}\n2.${RULES}；\n特此通知。`,
    `下列规范性文件自本通知印发之日起废止：\n一、${OLD}；\n二、${RULES}。\n《示例登记办法》继续有效。`,
  ])
    assert.deepEqual(does(sentence), [`repeals ${OLD}`, `repeals ${RULES}`], sentence);
});

test("China: some of a document is not all of it", () => {
  for (const [sentence, part] of [
    [`${OWN}。${OLD}除第三条外同时废止。`, "范围见原文"],
    [`${OWN}。${OLD}（除第三条外）同时废止。`, "范围见原文"],
    [`${OWN}。${OLD}（第三条除外）同时废止。`, "范围见原文"],
    [`${OWN}。${OLD}同时废止，但第三条继续有效。`, "范围见原文"],
    [`${OWN}。${OLD}同时废止。但其中第三条、第四条继续执行。`, "范围见原文"],
    [`${OWN}。${OLD}同时废止。原办法第三条继续执行至2027年底。`, "范围见原文"],
    // Not on the day on which this one begins.
    [`${OLD}自2027年1月1日起废止。`, "范围见原文"],
    [`${OWN}。${OLD}第十条至第十二条同时废止。`, "第十条至第十二条"],
    [`${OLD}第八条第二款、第九条废止。`, "第八条第二款、第九条"],
    [`${OLD}第三、五条废止。`, "第三条、第五条"],
    [`废止${OLD}第三条。`, "第三条"],
    [`不再执行${OLD}第二条的规定。`, "第二条"],
    [`废止${OLD}部分条款。`, "部分条文"],
    [`停止执行${OLD}中有关收费的规定。`, "部分条文"],
    [`${OLD}中关于缴款期限的规定停止执行。`, "部分条文"],
    [`${OLD}中与本通知不一致的，同时废止。`, "部分条文"],
    [`${OLD}规定的收费标准同时废止。`, "部分条文"],
    [`${OLD}有关出让收益缴款的内容同时停止执行。`, "部分条文"],
  ] as const)
    assert.deepEqual(does(sentence), [`repeals ${OLD} · ${part}`], sentence);
  for (const [sentence, ...expected] of [
    [`${OWN}。${OLD}附件3、${RULES}第十条至第十二条同时废止。`, `repeals ${OLD} · 附件3`, `repeals ${RULES} · 第十条至第十二条`],
    // All of the first, or its fifth article too? Nobody can say.
    [`${OLD}、${RULES}第五条同时废止。`, `repeals ${OLD} · 范围见原文`, `repeals ${RULES} · 第五条`],
    [`${OLD}、${RULES}中与本通知不一致的规定同时废止。`, `repeals ${OLD} · 部分条文`, `repeals ${RULES} · 部分条文`],
    [`决定废止下列规范性文件：\n1.${OLD}\n2.${RULES}（保留第三条）`, `repeals ${OLD}`, `repeals ${RULES} · 范围见原文`],
  ] as const)
    assert.deepEqual(does(sentence), expected, sentence);
});

test("China: what others ended, what ended long ago and what is only wished for this document does not end", () => {
  for (const sentence of [
    `新修订的《示例资源法》自2025年7月1日起施行，${OLD}同时废止。`,
    `《示例资源法实施条例》自2026年6月15日起施行。${OLD}同时废止。`,
    `《国务院关于修改和废止部分行政法规的决定》（国务院令第999号）公布后，${OLD}同时废止。`,
    `国务院令第999号公布后，${OLD}同时废止。`,
    `2026年3月，国务院决定废止${OLD}，各地要抓好落实。`,
    `国务院第5次常务会议决定废止${OLD}。为做好衔接工作，现就有关事项通知如下：`,
    `国务院决定废止${OLD}。`,
    `省人民政府同意废止${OLD}。`,
    // It waits for a text that is still to come.
    `${OLD}在新办法施行后废止。`,
    `${OLD}自新办法出台之日起废止。`,
    `自《示例资源法》施行之日起，${OLD}废止。`,
    `${RULES}规定，${OLD}同时废止。`,
    `${OLD}已于2020年废止。`,
    `${OLD}自2020年1月1日起废止，各地不得再作为依据。`,
    `${OLD}废止后，各地应当按新规定办理。`,
    `${OLD}有效期届满后自行废止。`,
    `${OLD}施行后，原有规定同时废止。`,
    `${OLD}暂不废止。`,
    `建议废止${OLD}。`,
    `拟废止${OLD}。`,
    "按照《示例资源法》第四十条取得的批准文件自行失效。",
    "《采矿许可证》自行废止。",
    // The words of the changed document, not of this one.
    `将第二十条修改为：“第二十条 本办法自公布之日起施行，${OLD}同时废止。”`,
    // Which part stays is said before the name: not read, and so not told.
    `除第三条外，${OLD}同时废止。`,
  ])
    assert.deepEqual(does(sentence), [], sentence);
  // The body that issues it is the one that decides.
  assert.deepEqual(does(`国务院第5次常务会议决定废止${OLD}。`, "国务院关于废止部分行政法规的决定"), [`repeals ${OLD}`]);
  // The rules that a notice issues are its own; a law that it only carries out is not.
  const begins = (name: string) => `${name}自2027年1月1日起施行，${OLD}同时废止。`,
    ISSUES = "自然资源部关于印发《示例登记办法》的通知";
  assert.deepEqual(does(`现将《示例登记办法》印发给你们。\n${begins("《示例登记办法》")}`, ISSUES), [`repeals ${OLD}`]);
  assert.deepEqual(does(`我部制定了《示例登记办法》，请遵照执行。\n${begins("该办法")}`, ISSUES), [`repeals ${OLD}`]);
  assert.deepEqual(does(begins("《示例资源法》"), "自然资源部关于做好《示例资源法》实施工作的通知"), []);
  assert.deepEqual(does(`为贯彻《示例资源法》，做好有关工作：\n${begins("该法")}`), []);
  // Its former version has the same name.
  assert.deepEqual(does(`${OWN}，2011年5月4日公布的《示例登记办法》同时废止。`, "示例登记办法"), ["repeals 原《示例登记办法》"]);
});

test("China: a document that is changed, and one that others changed or that is only followed", () => {
  for (const [sentence, ...expected] of [
    [`将${OLD}第八条第一款修改为：“按年征收。”`, `updates ${OLD} · 第八条第一款`],
    [`我部决定对${OLD}作如下修改：`, `updates ${OLD} · 部分条文`],
    [`对${OLD}第十条至第十二条作如下修改：`, `updates ${OLD} · 第十条至第十二条`],
    [`在${OLD}第三条增加一款，作为第二款：“按年征收。”`, `updates ${OLD} · 第三条`],
    [`（二）${OLD}第八条后增加一条，作为第九条。`, `updates ${OLD} · 部分条文`],
    [`将${OLD}第四十九条第二款改为第五十条，修改为：“按年征收。”`, `updates ${OLD} · 第四十九条第二款`],
    [`根据《立法法》，将${OLD}第三条、${RULES}第五条第二款中的“三年”修改为“五年”。`, `updates ${OLD} · 第三条`, `updates ${RULES} · 第五条第二款`],
    [`${OLD}第三条中的“国土资源”、第五条中的“国土资源”均修改为“自然资源”。`, `updates ${OLD} · 第三条、第五条`],
    [`将${OLD}、${RULES}中的“国土资源部”修改为“自然资源部”。`, `updates ${OLD} · 部分条文`, `updates ${RULES} · 部分条文`],
    [`三、删去${OLD}第二十条。`, `updates ${OLD} · 第二十条`],
    [`删去${OLD}第五条第二款中的“三年”。`, `updates ${OLD} · 第五条第二款`],
    [`将${OLD}第二十条删去。`, `updates ${OLD} · 第二十条`],
    [`决定删去${OLD}第二十条、${RULES}第三条。`, `updates ${OLD} · 第二十条`, `updates ${RULES} · 第三条`],
    // What one sentence does to it besides.
    [`一、将${OLD}第六条中的“三十日”修改为“二十日”，删去第九条。`, `updates ${OLD} · 第六条、第九条`],
    [`一、将${OLD}第六条中的“三十日”修改为“二十日”，并删去第九条第二款，第十条改为第九条。`, `updates ${OLD} · 第六条、第九条第二款、第十条`],
    [`一、将${OLD}第六条中的“三十日”修改为“二十日”，增加一条作为第十条。`, `updates ${OLD} · 第六条、部分条文`],
    [`一、将${OLD}第六条中的“三十日”修改为“二十日”，附件表格一并删除。`, `updates ${OLD} · 第六条、部分条文`],
    // The sentences behind go on with it, up to the next item.
    [
      `一、将${OLD}第二十一条、第二十八条第一款中的“三年”修改为“五年”，第二款中的“甲”修改为“乙”。\n第二十四条修改为：“依照《示例古树办法》的规定执行。”\n第三项修改为：“（三）其他。”\n删去第二十六条第三项。\n二、各地要按照第五条执行。\n第九条修改为：“另有规定的除外。”`,
      `updates ${OLD} · 第二十一条、第二十八条第一款、第二十八条第二款、第二十四条、第二十四条第三项、第二十六条第三项`,
    ],
    [
      `现对${OLD}作如下修改：\n一、第五条修改为：“第五条 按年征收。\n（一）甲；\n（二）第七条修改为乙。”\n二、增加一条，作为第九条。\n三、第十条增加一款，作为第三款。`,
      `updates ${OLD} · 第五条、部分条文、第十条`,
    ],
    [`国务院决定对${OLD}作如下修改：`],
    [`建议删去${OLD}第二十条。`],
    [`（三）修订${OLD}，完善有关制度。`],
    [`国务院已删去${OLD}第二十条，各地应当照办。`],
    [`删去${OLD}第二十条后，各地应当调整。`],
    [`一、2026年3月，国务院将${OLD}第八条修改为“按年缴纳”，各地要抓好落实。`],
    [`国务院已对${OLD}作出修改，各地应当按照新规定办理。`],
    [`${OLD}第八条修改为“按年缴纳”后，各地应当调整。`],
    [`${OLD}第八条增加的矿种，按照本通知执行。`],
    ["按照《示例资源法》第二十四条增加网上缴款方式。"],
    // So many that a pattern which reads each of them two ways would never end.
    [`将${OLD}${Array.from({ length: 24 }, (_, at) => `第${at + 1}条中的“国土资源”`).join("、")}一一对应。`],
  ] as const)
    assert.deepEqual(does(sentence), expected, sentence);
  // What the title says is changed needs no name in the text.
  assert.deepEqual(does("一、第五条修改为：“按年征收。”\n二、第八条第一款修改为：“按月征收。”", "自然资源部关于修改《示例登记办法》的通知"), [
    "updates 《示例登记办法》 · 第五条、第八条第一款",
  ]);
});

test("China: a title says which document is changed and which is ended", () => {
  for (const [title, ...expected] of [
    ["关于修改《甲办法》《乙规定》的决定", "updates 《甲办法》", "updates 《乙规定》"],
    ["国务院关于修改\n《甲办法》的决定", "updates 《甲办法》"],
    ["关于修改《甲办法》第十条至第十二条的决定", "updates 《甲办法》 · 第十条至第十二条"],
    ["关于修改《甲办法》和废止《乙规定》的决定", "updates 《甲办法》", "repeals 《乙规定》"],
    ["关于废止《甲办法》和修改《乙规定》第八条的决定", "repeals 《甲办法》", "updates 《乙规定》 · 第八条"],
    ["关于废止《甲办法》部分条款的决定", "repeals 《甲办法》 · 部分条文"],
    ["关于停止执行《甲办法》第三条的通知", "repeals 《甲办法》 · 第三条"],
    ["关于废止《甲办法》等三部规章的决定", "repeals 《甲办法》"],
    ["关于废止《甲办法》并做好《乙规定》实施工作的通知", "repeals 《甲办法》"],
    // One of the two, and nobody can say which.
    ["关于废止和修改《甲办法》的决定"],
    ["关于做好废止《甲办法》后续工作的通知"],
    ["关于公开征求《关于修改〈甲办法〉的决定（征求意见稿）》意见的通知"],
    ["关于印发《甲办法》的通知"],
  ] as const)
    assert.deepEqual(spelled(titleTargets(title)), expected, title);
});

test("China: what a decision names in its annex, and what stands behind a document that is another's", () => {
  const read = (title: string, ...lines: string[]) => {
    const { signature, vigencia, validity, targets } = chinese(title, ...lines);
    return [signature?.date ?? null, vigencia?.date ?? null, validity?.until ?? null, ...spelled(targets)];
  };
  const HEADS = [
      "附件",
      "废止的规范性文件目录",
      "1.关于规范探矿权转让的通知（某自然资规〔2010〕5号）",
      "2.《关于规范采矿权转让的通知》（某自然资规〔2011〕6号）",
    ],
    THESE = ["repeals 《关于规范探矿权转让的通知》（某自然资规〔2010〕5号）", "repeals 《关于规范采矿权转让的通知》（某自然资规〔2011〕6号）"];
  assert.deepEqual(read("自然资源部关于公布废止规范性文件目录的公告", "经清理，决定废止2件规范性文件，现予公布。", ...SIGNED, ...HEADS), [
    "2026-12-01",
    null,
    null,
    ...THESE,
  ]);
  // The same list says nothing in a document on something else, nor one of those that stay in force.
  assert.deepEqual(read("自然资源部关于规范登记的通知", "一、做好登记。", ...SIGNED, ...HEADS), ["2026-12-01", null, null]);
  assert.deepEqual(read("自然资源部关于公布规范性文件清理结果的公告", "现予公布。", ...SIGNED, "附件1", "继续有效的规范性文件目录", ...HEADS.slice(2)), [
    "2026-12-01",
    null,
    null,
  ]);
  const RULES_BEHIND = ["示例登记办法", "第一条 为规范登记，制定本办法。", "第二十条 本办法自2025年3月1日起施行，有效期五年。《示例旧办法》同时废止。"];
  for (const [title, lines, ...expected] of [
    // A notice that is passed on, with or without the own date of the one that passes it on.
    [
      "某省自然资源厅转发自然资源部关于规范登记的通知",
      [
        "现将通知转发给你们。",
        "某省自然资源厅",
        "2026年12月1日",
        "自然资源部关于规范登记的通知",
        `本通知自2026年10月1日起施行，有效期五年。${OLD}同时废止。`,
        "自然资源部",
        "2026年9月20日",
      ],
      "2026-12-01",
      null,
      null,
    ],
    [
      "某省自然资源厅转发自然资源部关于规范登记的通知",
      ["现将通知转发给你们。", "自然资源部关于规范登记的通知", `本通知自2026年10月1日起施行，有效期五年。${OLD}同时废止。`, "自然资源部", "2026年9月20日"],
      null,
      null,
      null,
    ],
    // The rules that are changed or carried out, printed behind the notice, with what they once replaced.
    [
      "自然资源部关于修改《示例登记办法》的通知",
      ["现对《示例登记办法》作如下修改，自发布之日起施行：", "一、第五条修改为：“按年登记。”", "附件：示例登记办法", ...SIGNED, ...RULES_BEHIND],
      "2026-12-01",
      "2026-12-01",
      null,
      "updates 《示例登记办法》 · 第五条",
    ],
    ["自然资源部关于延长《示例登记办法》有效期的通知", ["《示例登记办法》有效期延长至2031年2月28日。", ...SIGNED, ...RULES_BEHIND], "2026-12-01", null, null],
    ["自然资源部关于做好登记工作的通知", ["一、各地要抓好落实。", ...SIGNED, "附件", ...RULES_BEHIND], "2026-12-01", null, null],
    // Those that it issues are its own.
    [
      "自然资源部关于印发《示例登记办法》的通知",
      ["现将《示例登记办法》印发给你们。", ...SIGNED, ...RULES_BEHIND.slice(0, 2), "第二十条 本办法自2027年3月1日起施行，有效期五年。《示例旧办法》同时废止。"],
      "2026-12-01",
      "2027-03-01",
      "2032-02-29",
      "repeals 《示例旧办法》",
    ],
    [
      "某省人民代表大会常务委员会关于修改《某省示例条例》的决定",
      [
        "某省第十四届人民代表大会常务委员会第二十次会议决定对《某省示例条例》作如下修改：",
        "一、第八条第二款中的“三年”修改为“五年”。",
        "本决定自2027年1月1日起施行。",
        "某省示例条例",
        "（2010年3月1日通过 根据2026年11月28日《关于修改〈某省示例条例〉的决定》修正）",
        "第一条 为了保护资源，制定本条例。",
        "第五十条 本条例自2010年5月1日起施行。《某省旧办法》同时废止。",
      ],
      null,
      "2027-01-01",
      null,
      "updates 《某省示例条例》 · 第八条第二款",
    ],
  ] as const)
    assert.deepEqual(read(title, ...lines), expected, title);
});

test("China: how long a licence lasts, a day for reports and the days of a text printed again are not the document's", () => {
  const read = (title: string, ...lines: string[]) => {
    const { vigencia, begins, validity, comment, targets } = chinese(title, ...lines);
    return [vigencia?.date ?? begins?.zh ?? null, validity?.until ?? null, comment, spelled(targets)];
  };
  const ISSUED = "自然资源部关于印发《示例登记办法》的通知",
    issues = ["现将《示例登记办法》印发给你们，请遵照执行。", ...SIGNED, "示例登记办法"];
  assert.deepEqual(read(ISSUED, ...issues, "第五条 本办法所称采矿许可证有效期为10年，有效期届满可以续期。", "第二十条 本办法自2027年1月1日起施行。"), [
    "2027-01-01",
    null,
    null,
    [],
  ]);
  assert.deepEqual(
    read(ISSUED, ...issues, "第五条 依据本办法核发的临时许可自发证之日起执行，有效期至2027年12月31日。", "第二十条 本办法自2027年1月1日起施行，有效期五年。"),
    ["2027-01-01", "2031-12-31", null, []],
  );
  assert.deepEqual(
    read("自然资源部关于规范临时用地管理的通知", "一、本通知下发前已批准的临时用地，有效期至2027年6月30日。", "本通知自下发之日起执行，有效期5年。", ...SIGNED),
    ["2026-12-01", "2031-11-30", null, []],
  );
  assert.deepEqual(read(ISSUED, "现将《示例登记办法（试行）》印发给你们，自印发之日起施行，试行期两年。", ...SIGNED), ["2026-12-01", "2028-11-30", null, []]);
  assert.deepEqual(read(ISSUED, "现将《示例登记办法（试行）》印发给你们，自2027年1月1日起试行。试行中如有意见和建议，请于2027年12月31日前反馈。", ...SIGNED), [
    "2027-01-01",
    null,
    null,
    [],
  ]);
  // Some ended and some changed by one decision, with the changed one printed again behind it.
  const both = "自然资源部关于废止和修改部分规章的决定";
  assert.deepEqual(
    read(
      both,
      `《${both}》已经2026年11月20日部务会议通过，现予公布，自公布之日起施行。`,
      "部长 某某某",
      "2026年10月12日",
      "一、废止《示例统计办法》（国土资源部令第999号）。",
      "二、将《示例环境规定》第十二条第一款中的“国土资源主管部门”修改为“自然资源主管部门”。",
      "三、删去《示例监测办法》第二十条。",
      "本决定自公布之日起施行。",
      "附件：示例环境规定",
      "示例环境规定",
      "（2009年3月2日国土资源部令第998号公布 根据2026年10月12日自然资源部令第997号修正）",
      "第三十条 本规定自2009年5月1日起施行。《示例旧规定》同时废止。",
    ),
    [
      "2026-10-12",
      null,
      null,
      ["repeals 《示例统计办法》（国土资源部令第999号）", "updates 《示例环境规定》 · 第十二条第一款", "updates 《示例监测办法》 · 第二十条"],
    ],
  );
});

test("what a clause leaves to an annex that is not there: a rate, a limit or a list that binds is waited for, a form is not", () => {
  const missing = (language: string, title: string, blocks: readonly (string | { text: string; html: string })[]) =>
    annexedRules(
      title,
      blocks.map((block) => (typeof block === "string" ? { text: block } : block)),
      language,
      [],
    ).unread.map(({ name }) => name);
  const NOTICE = "自然资源部关于调整有关事项的通知",
    table = { text: "档次\t标准\n一档\t10元", html: "<table><tr><td>档次</td><td>标准</td></tr><tr><td>一档</td><td>10元</td></tr></table>" };
  for (const [blocks, ...expected] of [
    [["一、矿业权占用费按附件1规定的标准缴纳。", "附件：1.矿业权占用费标准"], "附件1 矿业权占用费标准"],
    [["一、各地应当按照附件所列的缴费标准执行。", "附件：缴费标准表"], "缴费标准表"],
    [["一、最低勘查投入按照本通知附表执行。", "附表：最低勘查投入标准"], "附表"],
    [["一、非煤矿山建设规模不得低于附件规定。", "附件：非煤矿山最小开采规模标准"], "非煤矿山最小开采规模标准"],
    [["一、矿业权出让收益率按照所附《矿种目录》规定的比例执行。", "附：矿种目录"], "矿种目录"],
    [["一、对《示例登记办法》作如下修改，具体见附件。", "附件：修改条款对照"], "修改条款对照"],
    [["一、出口管制物项清单见附件。", "二、未经许可，任何出口经营者不得出口附件所列物项。", "附件：出口管制物项清单"], "出口管制物项清单"],
    [["一、开采总量控制指标分配情况见附件。", "附件：2027年度示例开采总量控制指标"], "2027年度示例开采总量控制指标"],
    // A form, a list of papers to hand in, a report; and the table that stands below.
    [["一、申请人按收费标准缴费后，填写附件1并加盖公章报送。", "附件：1.缴费情况登记表"]],
    [["一、矿业权占用费标准为每平方公里1000元。", "二、已缴纳情况按附件汇总上报。", "附件：汇总表"]],
    [["一、申请限额以上项目的，应当提交附件1所列材料。", "附件：1.申请材料清单"]],
    [["一、矿业权占用费按附件规定的标准缴纳。", "附件", "矿业权占用费标准", table]],
    [["一、矿业权占用费按附件规定的标准缴纳。", "附件1", "矿业权占用费标准", "一、探矿权占用费每平方公里每年100元。二、采矿权占用费每平方公里每年1000元。"]],
  ] as const)
    assert.deepEqual(missing("zh-CN", NOTICE, blocks), expected, blocks[0]);
  for (const [articles, ...expected] of [
    [["Fíjanse los nuevos valores del canon minero, que se detallan en el Anexo I de la presente resolución."], "Anexo I"],
    [["Los titulares de derechos mineros abonarán el canon de acuerdo con los valores consignados en el Anexo I (IF-2026-1-APN-DEMO#MEC)."], "Anexo I"],
    [["Modifícase la Resolución N° 5/2020 en los términos del Anexo que forma parte integrante de la presente."], "Anexo"],
    [["Las alícuotas de los derechos de exportación aplicables a los minerales serán las que se indican en el Anexo de la presente medida."], "Anexo"],
    [["Los importes de las multas serán los establecidos en el Anexo II, que forma parte integrante de la presente."], "Anexo II"],
    [["Actualízanse, conforme al Anexo que integra la presente, los aranceles de los servicios que presta la Autoridad Minera."], "Anexo"],
    [["El canon se calculará de acuerdo con la metodología que se detalla en el Anexo I de la presente resolución."], "Anexo I"],
    [["Los minerales alcanzados por la presente medida son los que se listan en el Anexo I."], "Anexo I"],
    [["Los interesados deberán presentar la solicitud conforme al modelo que obra como Anexo I de la presente resolución."]],
    [["Apruébase el formulario de inscripción que, como Anexo I (IF-2026-1-APN-DEMO#MEC), forma parte de la presente."]],
    [["Fíjase el canon minero en PESOS MIL ($ 1.000) por pertenencia.", "La presentación se hará con el formulario del Anexo I de la presente."]],
    [["Fíjanse los valores del canon minero que se detallan en el Anexo I de la presente resolución.", "ANEXO I", "VALORES DEL CANON MINERO", table]],
  ] as const) {
    const blocks = articles.map((one, at) => (typeof one !== "string" || /^[^a-z]+$/u.test(one) ? one : `ARTÍCULO ${at + 1}°.- ${one}`));
    assert.deepEqual(missing("es", "Resolución 1/2026", ["VISTO el expediente, y", "CONSIDERANDO:", "RESUELVE:", ...blocks]), expected, String(articles[0]));
  }
});
