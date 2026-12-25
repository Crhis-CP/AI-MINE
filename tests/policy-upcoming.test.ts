// 即将出台 (TASK-0664, Owner 2026-11-13; built with TASK-1064): official drafts, consultation texts and bills of Argentina
// and China are taken in beside what is in force, and nothing on their pages reads as if it were. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { classifyInstrument } from "../modules/policy/backend/core/instrument-gate.ts";
import { asksTriage, gateWithTriage, type TriageResult } from "../modules/policy/backend/core/triage-answer.ts";
import { aroundOf, combine, reconcile } from "../modules/policy/backend/laws/combine.ts";
import { particularsOf, policyBrief, policyEntry } from "../modules/policy/backend/laws/from-policy.ts";
import { readerLines } from "../modules/policy/backend/pipeline/exam/reader-text.ts";
import { type Interpretation, type Item, saysOf, type Told } from "../modules/policy/backend/pipeline/interpretation/items.ts";
import { editionOf } from "../modules/policy/backend/publication/edition.ts";
import { basicPolicy } from "../modules/policy/backend/publication/policies-project.ts";
import { knownFacts, readFacts } from "../modules/policy/backend/publication/read-facts.ts";

type Document = { title: string; number?: string; authority: string; country: "AR" | "CN"; listed: string; text: string };
const DRAFT: Document = {
  title: "关于公开征求《示例矿山安全管理办法（征求意见稿）》意见的通知",
  authority: "示例矿山安全监察局",
  country: "CN",
  listed: "2026-08-03",
  text: [
    "关于公开征求《示例矿山安全管理办法（征求意见稿）》意见的通知",
    "现向社会公开征求意见。请于2026年9月30日前将意见反馈至电子邮箱 yijian@example.invalid。",
    "示例矿山安全监察局",
    "2026年8月3日",
    "示例矿山安全管理办法（征求意见稿）",
    "第一条 地下矿山应当每季度测一次地压。",
    "第二条 本办法自2027年1月1日起施行。《示例矿山安全管理规定》（示安〔2010〕5号）同时废止。",
  ].join("\n"),
};
const FINAL: Document = {
  title: "示例矿山安全监察局关于印发《示例矿山安全管理办法》的通知",
  number: "示安〔2026〕9号",
  authority: "示例矿山安全监察局",
  country: "CN",
  listed: "2026-12-10",
  text: "示例矿山安全监察局关于印发《示例矿山安全管理办法》的通知\n示安〔2026〕9号\n第一条 地下矿山应当每季度测一次地压。\n第二条 本办法自2027年1月1日起施行。",
};
const CALL: Document = {
  title: "SECRETARÍA DE MINERÍA Resolución 50/2026",
  number: "Resolución 50/2026",
  authority: "阿根廷经济部矿业秘书处",
  country: "AR",
  listed: "2026-08-03",
  text: [
    "Ciudad de Buenos Aires, 31/07/2026",
    "CONSIDERANDO: Que el artículo 12 de la Ley N° 24.585 encomienda reglamentar el cierre de minas.",
    "EL SECRETARIO DE MINERÍA RESUELVE:",
    "ARTÍCULO 1°.- Sométese a consulta pública el proyecto de “Reglamento de Cierre de Minas” que como Anexo forma parte de la presente.",
    "ARTÍCULO 2°.- Las opiniones y propuestas podrán presentarse hasta el 31 de agosto de 2026 en https://consulta.example.invalid/minas.",
    "ARTÍCULO 3°.- La presente medida entrará en vigencia el día de su publicación en el Boletín Oficial.",
  ].join("\n"),
};
const gateOf = ({ title, number, authority, country, text }: Document) =>
  classifyInstrument({ title, number: number ?? null, issuer: authority, text, language: country === "CN" ? "zh-CN" : "es", jurisdiction: country });

let serial = 0;
/** The document's page as readers get it on `today`: its facts alone, or with what an interpretation says. */
async function page(document: Document, today: string, told: Told[] = [], name = "one") {
  const gate = gateOf(document),
    at = `${document.listed}T04:00:00.000Z`,
    chinese = document.country === "CN";
  const time = normalizeSourceTime(
    {
      meaning: "published",
      raw: document.listed,
      local_date: document.listed,
      local_time: null,
      utc: null,
      timezone: null,
      precision: "date",
      basis: "来源列表日期",
      condition_text: null,
    },
    { instantBasis: null, timezoneEvidence: null },
  );
  const meta = {
    originalTitle: document.title,
    documentNumber: document.number ?? null,
    authority: document.authority,
    jurisdiction: document.country,
    officialUrl: `https://source.invalid/${name}`,
    observedAt: at,
    discoveredAt: at,
    publicationDate: { origin: "source" as const, interpretation: "parsed" as const, time },
  };
  const ids = {
    policy: name,
    version: `${name}-v`,
    originalExpression: `${name}-o`,
    originalRevision: `${name}-r`,
    translationExpression: `${name}-t`,
    translationRevision: `${name}-tr`,
    authority: "org",
    publisher: "pub",
  };
  const basic = basicPolicy(meta, ids, at, 1)!;
  basic.expressions[0]!.language = chinese ? "zh-CN" : "es";
  basic.expressions[0]!.reading_state = "complete";
  basic.reading = {
    mode: "original",
    state: "not_needed",
    completeness: "complete",
    completed_blocks: 1,
    total_blocks: 1,
    blocks: [],
    next_cursor: null,
    attribution: "原文",
    limitation: null,
    language: basic.expressions[0]!.language,
    document_revision_id: ids.originalRevision,
    expression_id: ids.originalExpression,
    redistribution: "restricted",
  };
  const facts = readFacts(meta, { text: document.text, confirmed: document.text }, gate);
  const items: Item[] = told.map((one) => ({ ...one, id: `i${++serial}`, says: saysOf(one), evidence_ids: ["e1"] }));
  const interpretation: Interpretation = {
    relevance: "relevant",
    headline_zh: "地下矿山拟每季度测一次地压",
    summary_zh: "拟要求地下矿山每季度测一次地压。",
    items,
    evidence: [{ id: "e1", part_id: "p1", quote: "地下矿山应当每季度测一次地压", place: "第1条" }],
    unread: [],
    refused: 0,
  };
  const { basic: plain, full } = await editionOf(basic, {
    gate,
    facts,
    triage: null,
    chineseTitle: chinese,
    interpretation: told.length ? interpretation : null,
    sourceOf: (part) => ({ url: meta.officialUrl, locator: part }),
    sourceId: "source",
    excerptAllowed: true,
    today,
    evidenceId: async (id) => `${name}-${id.replace(":", "-")}`,
  });
  assert.equal(full !== null, told.length > 0);
  const policy = full ?? plain,
    entry = policyEntry(policy, particularsOf(policy), basic.expressions[0]!.language, today),
    brief = policyBrief(policy, entry, today);
  return { gate, facts, policy, entry, brief, lines: readerLines(brief, today).map(({ section, text }) => `${section}｜${text}`) };
}

test("the draft itself is taken in, whatever the paper that carries it; what only speaks of one is not, nor another country's", () => {
  const zh = (title: string, country = "CN") => classifyInstrument({ title, number: null, issuer: null, text: "", language: "zh-CN", jurisdiction: country });
  const es = (title: string, text = "", country = "AR") =>
    classifyInstrument({ title, number: null, issuer: "Secretaría de Minería", text, language: "es", jurisdiction: country });
  for (const title of [
    DRAFT.title,
    "关于征求《示例矿山安全管理办法（修订草案征求意见稿）》意见的函",
    "中华人民共和国示例矿产资源法实施条例（草案）",
    "矿业权出让示例办法（送审稿）",
    "关于公开征求《示例金属矿山安全规程》修订意见的公告",
    "《示例矿山救护规程（征求意见稿）》公开征求意见",
  ]) {
    const gate = zh(title);
    assert.deepEqual([gate.reason, gate.nature, gate.final, gate.publishable], ["upcoming", "draft", false, true], title);
    assert.equal(zh(title, "MN").publishable, false, `${title}, of a country whose drafts stay out`);
  }
  for (const title of [
    "《示例矿山安全管理办法（征求意见稿）》起草说明",
    "《示例矿山安全管理办法（草案）》公开征求意见情况",
    "关于《示例矿山安全管理办法（征求意见稿）》公众意见采纳情况的公告",
    "示例部即将发布新版矿业权出让办法",
    "关于公开征集矿山安全科技成果的通知",
    "关于拟同意某矿山延续采矿许可证的公告",
  ])
    assert.equal(zh(title).publishable, false, title);
  assert.deepEqual([zh("示例食品标签管理办法（征求意见稿）").reason, zh("示例食品标签管理办法（征求意见稿）").final], ["not_mining", false]);

  const bill = es("Proyecto de Ley de fomento de la minería del cobre");
  assert.deepEqual([bill.kind, bill.reason], ["proyecto_de_ley", "upcoming"]);
  assert.equal(es("Proyecto de Ley de fomento de la minería del cobre", "", "CL").reason, "not_final");
  assert.deepEqual([gateOf(CALL).kind, gateOf(CALL).reason], ["proyecto", "upcoming"]);
  const act = (words: string) => es("Decreto 900/2026", `EL PRESIDENTE DE LA NACIÓN ARGENTINA DECRETA:\nARTÍCULO 1°.- ${words}`);
  assert.equal(act("Convócase a audiencia pública para considerar el informe ambiental del proyecto minero Ejemplo.").reason, "not_final");
  assert.equal(act("Convócase a sesiones extraordinarias para tratar el Proyecto de Ley de Glaciares y minería.").reason, "not_final");
  // What a final instrument does to a draft leaves it what it is.
  for (const words of ["Obsérvase en su totalidad el Proyecto de Ley", "Promúlgase el Proyecto de Ley", "Apruébase el proyecto de Reglamento"]) {
    const gate = act(`${words} sobre la actividad minera registrado bajo el N° 27.900.`);
    assert.deepEqual([gate.reason, gate.final, gate.kind], ["instrument", true, "decreto"], words);
  }
  // Nor is it a draft because somebody is told to write one, or lays down how drafts are consulted on.
  for (const words of [
    "Créase la Comisión de Trabajo para la elaboración del anteproyecto de reglamento de seguridad minera.",
    "Encomiéndase a la Secretaría de Minería la redacción de un proyecto de decreto reglamentario de la actividad minera.",
    "Apruébase el Procedimiento de Consulta Pública para proyectos mineros.",
    "Instrúyese a la Subsecretaría de Minería a elevar, en el plazo de NOVENTA (90) días, el proyecto de resolución que fije los nuevos cánones.",
    "Instrúyese a la Dirección Nacional de Inversiones Mineras a elaborar y elevar a consideración un proyecto de resolución que actualice los cánones.",
    "Créase la Mesa de Trabajo Minera, que tendrá a su cargo proponer un anteproyecto de ley de promoción minera.",
    "Créase la Comisión Asesora, la que deberá presentar, en el plazo de SESENTA (60) días, un anteproyecto de reglamento de cierre de minas.",
    "Dispónese la participación ciudadana en la elaboración de todo proyecto normativo de la Secretaría de Minería.",
    "Remítase al Congreso la opinión de esta Secretaría sobre el proyecto de ley de promoción minera.",
    // The consultation is over: what is approved now is final.
    "Dase por concluida la consulta pública del proyecto de reglamento de seguridad minera, dispuesta por la Resolución N° 5/2026.",
    "Declárase cerrada la instancia de participación ciudadana del proyecto de reglamento de seguridad minera.",
    "Declárase cumplido el procedimiento de elaboración participativa de normas y apruébase el Reglamento de Seguridad Minera.",
  ])
    assert.deepEqual([act(words).reason, act(words).final], ["instrument", true], words);
  // An order to write one and to ask the public about it then: no draft yet, and not worth a page of its own.
  for (const words of [
    "Ordénase la elaboración de un proyecto de reglamento de seguridad minera que será sometido a consulta pública.",
    "Dispónese que la Subsecretaría de Minería elabore, previa consulta pública, un proyecto de reglamento.",
    "Autorízase a la Subsecretaría de Minería a convocar a consulta pública sobre el proyecto de reglamento.",
  ])
    assert.equal(act(words).reason, "not_final", words);
  for (const words of [
    "Póngase a consideración de la ciudadanía el proyecto de resolución sobre cierre de minas que como Anexo I forma parte de la presente.",
    "Dése a conocer el proyecto de reglamento de seguridad minera que como Anexo I forma parte de la presente y recíbanse opiniones.",
    "Pónese en consulta pública el proyecto de resolución sobre cierre de minas.",
    "Difúndase el proyecto de reglamento de cierre de minas para consulta pública.",
    "Convócase a la ciudadanía a participar de la consulta pública del anteproyecto de ley de promoción minera.",
    "Prorrógase por TREINTA (30) días el plazo de la consulta pública del proyecto de reglamento de cierre de minas.",
    "Sométese a consulta pública, por el plazo de TREINTA (30) días, un proyecto de resolución sobre cierre de minas que, como Anexo, forma parte de la presente.",
    "Sométese a consulta pública el proyecto de resolución sobre cierre de minas, cuya elaboración estuvo a cargo de la Dirección.",
    "Declárase abierto el procedimiento de Elaboración Participativa de Normas respecto del Proyecto de Decreto de la actividad minera.",
    "Dispónese la apertura del Procedimiento de Consulta Pública del anteproyecto de reglamento de seguridad minera.",
    "Convócase a la ciudadanía a presentar opiniones sobre el proyecto de reglamento de cierre de minas.",
    "Remítese a la Legislatura el proyecto de ley de promoción minera.",
  ])
    assert.deepEqual([act(words).reason, act(words).final], ["upcoming", false], words);
});

test("the 初筛 is asked about a draft like about a rule in force, and its answer never makes it one", () => {
  const says = (verdict: TriageResult["verdict"]): TriageResult => ({
    verdict,
    importance: verdict === "mining_instrument" ? 3 : null,
    title_zh: "标题",
    summary_zh: null,
    themes: [],
    evidence: [],
    reason_zh: "理由",
    recipe: "policy-triage-2/x",
  });
  const unsure = classifyInstrument({ title: "示例用地管理办法（征求意见稿）", number: null, issuer: null, text: "", language: "zh-CN", jurisdiction: "CN" });
  assert.deepEqual([unsure.reason, asksTriage(unsure)], ["not_mining", true]);
  const kept = gateWithTriage(unsure, says("mining_instrument"));
  assert.deepEqual([kept.reason, kept.publishable, kept.final], ["upcoming", true, false]);
  assert.equal(gateWithTriage(gateOf(DRAFT), says("not_mining")).publishable, false);
  assert.equal(gateWithTriage(gateOf(DRAFT), says("not_instrument")).reason, "not_normative");
  assert.equal(gateWithTriage(gateOf(DRAFT), says("uncertain")).reason, "upcoming");
});

test("a draft's page says until when and where to comment, and what the draft would have begin; never that it is in force", async () => {
  const open = await page(DRAFT, "2026-08-10");
  const { nature, instrument_label, legal_brief, legal_state } = open.policy;
  assert.deepEqual(
    [nature, instrument_label, legal_brief],
    [{ code: "draft", label: "草案" }, "征求意见稿", { stage: "consultation", in_force: "no", repeal: "unknown" }],
  );
  assert.deepEqual([legal_state.publication.value, legal_state.enforcement.arrangements], ["not_published", []]);
  assert.deepEqual([open.brief.status, open.brief.effective, open.brief.comment_until], ["consultation", null, "2026-09-30"]);
  assert.match(open.brief.comment_how ?? "", /yijian@example\.invalid/);
  assert.ok(open.lines.includes("进度｜正在征求意见") && open.lines.some((line) => line.startsWith("怎么提意见｜到 2026年9月30日")));
  assert.ok(open.lines.some((line) => /^要留意的｜草案里写的施行安排：“.*2027年1月1日起施行.*”，以正式公布的为准。$/u.test(line)));
  assert.ok(open.lines.some((line) => line.startsWith("文件信息｜拟废止 ")) && !open.lines.some((line) => /废止了|\d日生效|文件信息｜生效/u.test(line)));
  assert.match(knownFacts(open.facts)[0]!, /草案，还没有正式公布/);
  assert.ok(knownFacts(open.facts).some((line) => line.startsWith("打算废止：")));

  // The day after the last one the page says so by itself; without a day there is nothing to wait for.
  assert.equal((await page(DRAFT, "2026-10-01")).brief.status, "consultation_closed");
  const undated = await page({ ...DRAFT, text: DRAFT.text.replace("请于2026年9月30日前", "请") }, "2026-08-10");
  assert.deepEqual([undated.brief.status, undated.brief.comment_until, undated.policy.legal_brief.stage], ["draft", null, "consultation"]);
  assert.ok(!undated.lines.some((line) => /截止|怎么提意见/u.test(line)));

  // The resolution that puts a draft up for comments begins to apply; the draft does not.
  const call = await page(CALL, "2026-08-10");
  assert.deepEqual([call.brief.status, call.brief.effective, call.brief.comment_until], ["consultation", null, "2026-08-31"]);
  assert.deepEqual([call.policy.instrument_label, call.brief.label], ["草案", "草案 50/2026"]);
  assert.match(call.brief.comment_how ?? "", /consulta\.example\.invalid/);
});

test("an interpreted draft tells what it would lay down: no claim about today it does not make, and no day anybody has to keep", async () => {
  const quoted = { clause: null };
  const { brief, lines } = await page(DRAFT, "2026-08-10", [
    { kind: "rule", item: "测地压", change: "new", now: "每季度测一次", before: null, before_evidence_ids: [], applies_to: "地下矿山", target: null },
    { kind: "rule", item: "责任人", change: "changed", now: "矿长", before: "安全科长", before_evidence_ids: ["e1"], applies_to: null, target: null },
    { kind: "date", what_kind: "comply_until", date: "2027-06-30", what: "装好监测设备", who: "地下矿山", condition: null },
    { kind: "relation", relation: "updates", citation: "示安〔2012〕7号", title_zh: "示例矿山地压通知", ...quoted },
  ]);
  assert.ok(lines.includes("打算改什么｜测地压：拟改成 每季度测一次（地下矿山；第1条）"), "that there is no such rule today is not said");
  assert.ok(lines.some((line) => line.startsWith("打算改什么｜责任人：现行 安全科长；拟改成 矿长")));
  assert.deepEqual(
    brief.dates.map(({ date, kind }) => [date, kind]),
    [["2026-09-30", "comment"]],
  );
  assert.ok(lines.some((line) => line.startsWith("要点｜草案拟定的日子，2027年6月30日：地下矿山：装好监测设备")));
  assert.ok(lines.includes("文件信息｜拟修改 示例矿山地压通知（示安〔2012〕7号）") && lines.some((line) => line.startsWith("文件信息｜拟废止 ")));
});

test("a draft and what came of it lead to each other, each keeping its own page; the draft no longer says it waits for its final text", async () => {
  const today = "2026-12-20";
  const laws = (...pages: Awaited<ReturnType<typeof page>>[]) => {
    const library = { entries: pages.map(({ entry }) => entry), withdrawn: [] };
    const read = combine(reconcile({ sets: [], documents: [], coverage: [] }, library), library, new Set(), today);
    const near = (id: string) => [...(read.relations.near.get(id) ?? [])].sort();
    const briefOf = (id: string) => {
      const entry = read.byId.get(id)!;
      return policyBrief(pages.find((one) => one.entry.listed.id === id)!.policy, entry, today, aroundOf(read, entry));
    };
    return { near, briefOf };
  };
  const draft = await page(DRAFT, today, [], "draft"),
    final = await page(FINAL, today, [], "final");
  const elsewhere = await page({ ...FINAL, number: "示安〔2026〕10号", title: "示例矿山安全管理办法实施细则" }, today, [], "rules-to-it");
  const { near, briefOf } = laws(draft, final, elsewhere);
  assert.deepEqual([near("draft"), near("final"), near("rules-to-it")], [["final"], ["draft"], []]);
  const path = (id: string) => briefOf(id).path.map(({ relation, document, date, status }) => [relation, document.id, date, status]);
  assert.deepEqual(path("final"), [
    ["earlier", "draft", "2026-08-03", "final_published"],
    ["this", "final", "2026-12-10", "not_in_force"],
  ]);
  const came = briefOf("draft");
  assert.deepEqual([came.status, came.final_text?.id, came.next, came.dates], ["final_published", "final", null, []]);
  // It has no number: it is called by the rules it would lay down, and never again by its whole title.
  assert.equal(came.label, "《示例矿山安全管理办法》征求意见稿");

  // Two final documents of one name are no draft and its outcome; what a draft would replace stands before it.
  const older = await page({ ...FINAL, number: "示安〔2019〕3号", listed: "2019-05-06" }, today, [], "older");
  assert.deepEqual(laws(final, older).near("final"), []);
  const three = laws(draft, final, older);
  assert.deepEqual([three.near("draft"), three.briefOf("draft").final_text?.id], [["final", "older"], "final"]);
  assert.equal(laws(draft, older).briefOf("draft").status, "consultation_closed", "what it would replace is not what came of it");
});
