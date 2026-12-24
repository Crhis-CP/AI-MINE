// The policy exam makes its reader pages with modules/policy/backend/exam-chain.ts (TASK-1060), without a database. Here
// the same official page and the same model replies go through it and through the real workflow (capture, triage, full
// text, interpretation, publication, read interface), and what a reader reads has to come out the same: an exam that
// graded another page than the one the site shows would be worth nothing. Synthetic pages and replies; no network.
import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { config } from "@amp/backend/config";
import { stopBoss } from "@amp/backend/jobs/queue";
import { sha256 } from "@amp/backend/lib/ids";
import { readAnswer, type RecognitionMode, requestRecognition } from "@amp/backend/providers/deepseek-ocr";
import { chatRequestBody } from "@amp/backend/providers/llm";
import { beijingDate } from "@amp/contracts/time";
import { listAdminPolicies } from "../modules/policy/backend/admin.ts";
import { advancePolicyMaterial, discoverPolicyWorkflows, type PolicyAutomationPorts, readPolicyWorkflow } from "../modules/policy/backend/domain/automation.ts";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { loadPolicyInterpretation } from "../modules/policy/backend/domain/interpretation-runtime.ts";
import { installPolicyQualityRelease } from "../modules/policy/backend/domain/quality.ts";
import { policyInterpretationQualityRecipe } from "../modules/policy/backend/domain/references.ts";
import { readerRecord } from "../modules/policy/backend/exam-chain.ts";
import { briefAlone } from "../modules/policy/backend/laws/from-policy.ts";
import { lawBrief } from "../modules/policy/backend/laws/read.ts";
import { type ReaderLine, readerLines } from "../modules/policy/backend/pipeline/exam/reader-text.ts";
import { fileRecognition } from "../modules/policy/backend/pipeline/reading/file.ts";
import { publishPolicyPublication } from "../modules/policy/backend/publication/policies-publish.ts";
import { listPolicies, policyDetail } from "../modules/policy/backend/read.ts";
import { readerPolicy } from "../modules/policy/backend/reader-copy.ts";
import { documentFixture, type FixtureDocument } from "./policy-automation-fixture.ts";
import { answer, interpretReply, triageReply } from "./policy-automation-provider.ts";
import { recognition, recognitionService } from "./policy-recognition-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

type Payload = ReturnType<typeof JSON.parse>;
interface Asked {
  messages: Array<{ role: string; content: string }>;
  max_tokens: number;
}
let replies: (input: Payload) => Payload = answer;
let asked: Asked[] = [];
/** One reply to one request, whoever sent it. */
function respond(body: Asked) {
  asked.push({ messages: body.messages, max_tokens: body.max_tokens });
  return {
    id: `synthetic-${asked.length}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(replies(JSON.parse(body.messages.at(-1)!.content))) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
}
const provider = await stub(async (_hit, request) => respond(JSON.parse(request.body)));
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  COLLECT_ENABLED: "true",
  COLLECT_POLICY_ENABLED: "true",
  POLICY_TRIAGE_ENFORCE: "true",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
after(async () => {
  await stopBoss();
  await provider.close();
  await closeDb();
});

const today = beijingDate(Date.now());
/** The day their source lists the documents under: the site interprets new ones only, the exam also old ones. */
const listed = beijingDate(Date.now() - 2 * 86_400_000);
/** Still ahead whatever the day: the page stops listing a deadline once it has passed. */
const DEADLINE = beijingDate(Date.now() + 90 * 86400_000);
/** The document through the workflow until nothing is left to do for it. */
async function worked(f: Awaited<ReturnType<typeof documentFixture>>) {
  const job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  const ports: PolicyAutomationPorts = {
    publish: publishPolicyPublication,
    capture: (sourceId, materialId) => capturePolicyMaterial(sourceId, materialId, f.get),
  };
  await discoverPolicyWorkflows();
  let row = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
  for (let turn = 0; turn < 20; turn++) {
    await advancePolicyMaterial(job, row.stage, ports, { root: new AbortController().signal, collectionEnabled: true });
    row = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
    if (row.stage === "acquire") break;
  }
  return row;
}
/** What the site shows of the document whose readers are sent to `link`. */
async function shown(link: string) {
  const card = (await listPolicies({ page: 1, page_size: 100 })).items.find((item) => item.original_url === link);
  return card ? policyDetail(card.id, {}) : null;
}
/** The page of the site: what the workflow publishes for this document, with the full interpretation qualified. */
async function published(input: FixtureDocument, link?: string) {
  const f = await documentFixture(input),
    row = await worked(f);
  const requests = asked;
  asked = [];
  const loaded = row.fulltext_run_id && (await loadPolicyInterpretation(row.fulltext_run_id));
  if (loaded) {
    await installPolicyQualityRelease({
      sourceIds: [f.sourceId],
      languages: [loaded.run.snapshot.language],
      fulltextRecipe: loaded.run.plan.context.recipeVersion,
      interpretationRecipe: policyInterpretationQualityRecipe(loaded.recipeVersion),
      models: loaded.models,
      reviewedBy: "owner",
      reviewEvidence: "SYNTHETIC isolated test qualification only; no actual Owner quality approval",
      evaluationHash: sha256(`synthetic-only:${loaded.contentHash}`),
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      validUntil: new Date(Date.now() + 3600_000).toISOString(),
    });
    await publishPolicyPublication({ expressionId: row.expression_id!, fulltextRunId: row.fulltext_run_id! });
  }
  return { f, status: row.status, requests, policy: await shown(link ?? f.url) };
}
/** The page of the exam: the same original through the chain, answered by the same replies. */
async function sat(f: Awaited<ReturnType<typeof documentFixture>>, terms: "restricted" | "open") {
  const record = await readerRecord(
    { url: f.url, body: f.body, mediaType: f.mediaType, listedOn: f.listedOn, files: f.files },
    {
      today,
      triageEnforced: true,
      sources: [{ id: f.sourceId, terms, collect: { config: f.config } as never }],
      recognise: async (file) => {
        const read = async (mode: RecognitionMode) => readAnswer((await requestRecognition(file.body, mode, "synthetic-only")).response)!;
        return fileRecognition(await read("text_recognition"), await read("rich_layout_recognition"));
      },
    },
    async ({ purpose: _purpose, attempt: _attempt, ...request }) =>
      respond(chatRequestBody({ key: "default", model: "synthetic-model", jsonMode: true }, request) as unknown as Asked),
  );
  const requests = asked;
  asked = [];
  return { record, requests, policy: record.policy && readerPolicy(record.policy) };
}
/** Each request by its fingerprint, with enough of it to tell which one it is. */
const words = (requests: readonly Asked[]) =>
  requests
    .map((request) => `${sha256(JSON.stringify(request))} ${request.messages[0]!.content.slice(0, 20)} … ${request.messages.at(-1)!.content.slice(0, 80)}`)
    .sort();

async function parity(input: FixtureDocument, link?: string) {
  asked = [];
  const site = await published(input, link);
  const exam = await sat(site.f, input.restricted ? "restricted" : "open");
  assert.deepEqual(words(exam.requests), words(site.requests), "the model is asked the same things in the same words");
  assert.equal(!!exam.policy, !!site.policy, `both show it or neither: ${exam.record.state} / ${site.status}`);
  if (!site.policy || !exam.policy) return { ...exam, site, lines: [] };
  assert.equal(exam.policy.interpretation_state, site.policy.interpretation_state, exam.record.state);
  // What the site answers for its page, without the documents checked by hand: the exam is about the program's own words.
  const answer = await lawBrief(site.policy.id, { register: { sets: [], documents: [], coverage: [] } });
  const lines = readerLines(answer, answer.as_of);
  assert.deepEqual(readerLines(briefAlone(exam.policy, today), today), lines);
  return { ...exam, site, lines };
}
const fixtureFile = (name: string) => readFileSync(new URL(`./fixtures/policy/${name}`, import.meta.url));
const zhDay = (day: string) => day.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");
const text = (lines: readonly ReaderLine[]) => lines.map((line) => `${line.section}｜${line.text}`).join("\n");

/** A decree whose every paragraph is its own: what the site has translated before, it does not ask for again. */
const decree = (number: string): FixtureDocument => ({
  restricted: true,
  title: `Régimen de Incentivo para Grandes Inversiones Mineras. Decreto ${number}. Modificación`,
  number,
  body: `Ciudad de Buenos Aires, 03/11/2026. Decreto ${number}
ARTÍCULO 1°.- Por el Decreto ${number}, sustitúyese el artículo 22 de la Ley N° 24.196 de Inversiones Mineras por el siguiente: "Las provincias no podrán percibir regalías mineras superiores al tres por ciento (3%)".
ARTÍCULO 2°.- El presente Decreto ${number} entrará en vigencia el 15 de noviembre de 2026.
ARTÍCULO 3°.- Las empresas mineras alcanzadas por el Decreto ${number} presentarán la declaración jurada hasta el ${DEADLINE}.`,
  language: "es",
  jurisdiction: "AR",
  type: "decreto",
  date: listed,
});
/** An interpretation with something under every heading of the page, each quoted from the parts sent. */
function fullReply(input: Payload): Payload {
  if (input.phase !== "interpret") return answer(input);
  const quoted = (words: string) => {
    const part = input.provisions.flatMap((provision: Payload) => provision.parts).find((row: Payload) => row.text.includes(words));
    return part ? [{ part: part.ref, quote: words }] : [];
  };
  const filing = quoted(`presentarán la declaración jurada hasta el ${DEADLINE}`);
  return {
    ...interpretReply(input),
    rules: [
      {
        item: "省级矿业权利金上限",
        change: "changed",
        now: "不得超过 3%",
        before: null,
        before_quotes: [],
        applies_to: null,
        target: { citation: "Ley N° 24.196", clause: "第22条" },
        quotes: quoted("no podrán percibir regalías mineras superiores al tres por ciento (3%)"),
      },
    ],
    dates: [{ kind: "file_until", date: DEADLINE, what: "提交宣誓声明", who: "矿业企业", condition: null, quotes: filing }],
    open: [{ text: "省级细则尚未公布", quotes: filing }],
  };
}

test("a decree with the full interpretation reads the same in the exam as on the site", async () => {
  replies = fullReply;
  const { record, lines } = await parity(decree("900/2026"));
  assert.equal(record.complete, true, record.state);
  const page = text(lines);
  for (const words of [
    "省级矿业权利金上限",
    "不得超过 3%",
    "要点｜矿业规定要点",
    "谁要做什么｜",
    "2026年11月15日生效",
    zhDay(DEADLINE),
    "提交宣誓声明",
    "要留意的｜省级细则尚未公布",
  ])
    assert.ok(page.includes(words), `${words}\n${page}`);
});

test("a translation is bought only where one may be shown, and the interpretation reads the same without", async () => {
  replies = fullReply;
  const translations = (requests: readonly Asked[]) => requests.filter(({ messages }) => JSON.parse(messages.at(-1)!.content).parts?.[0]?.sourceHash);
  const { restricted: _, ...open } = decree("907/2026");
  const permitted = await parity(open),
    refused = await parity(decree("908/2026"));
  assert.ok(translations(permitted.requests).length > 0);
  assert.equal(translations(refused.requests).length, 0);
  for (const [shown, mode] of [
    [permitted, "ai_translation"],
    [refused, undefined],
  ] as const)
    assert.deepEqual([shown.site.policy!.reading?.mode, shown.policy!.reading?.mode], [mode, mode]);
  const same = (lines: readonly ReaderLine[]) => text(lines).replaceAll(/90[78]\/2026|automation-\d+/gu, "…");
  assert.equal(same(refused.lines), same(permitted.lines));
});

test("a law the 初筛 finds of little weight stops at the basic facts, with its procedure dates and what it amends", async () => {
  replies = (input) => (input.document && !input.phase ? { ...triageReply(input), importance: 2 } : answer(input));
  const { record, lines, requests } = await parity({
    ...decree("27.801"),
    title: "Ley 27.801 RÉGIMEN DE INVERSIONES MINERAS. Modificación",
    type: "ley",
    body: `El Senado y Cámara de Diputados de la Nación Argentina reunidos en Congreso, etc. sancionan con fuerza de Ley:
ARTÍCULO 1°.- Sustitúyese el artículo 22 de la Ley N° 24.196 por el siguiente: "Las provincias no podrán percibir regalías mineras superiores al tres por ciento (3%)".
ARTÍCULO 2°.- Comuníquese al Poder Ejecutivo nacional.
DADA EN LA SALA DE SESIONES DEL CONGRESO ARGENTINO, EN BUENOS AIRES, A LOS VEINTIOCHO DÍAS DEL MES DE OCTUBRE DEL AÑO DOS MIL VEINTISÉIS.
Decreto 812/2026
Ciudad de Buenos Aires, 03/11/2026
En uso de las facultades conferidas por el artículo 99, inciso 3, de la CONSTITUCIÓN NACIONAL, Promúlgase la Ley N° 27.801.`,
  });
  assert.equal(requests.length, 1, "only the 初筛 is paid for");
  assert.equal(record.complete, false);
  const page = text(lines);
  for (const words of ["签署 2026年11月3日", `公布 ${zhDay(listed)}`, "修改了 Ley N° 24.196", "合成说明：规定矿业门槛。"])
    assert.ok(page.includes(words), `${words}\n${page}`);
});

test("a Chinese notice needs no translation and reads the same", async () => {
  replies = answer;
  const { record, requests } = await parity({
    restricted: true,
    title: "自然资源部关于规范矿业权出让登记的通知",
    number: "自然资规〔2026〕9号",
    body: "各省、自治区、直辖市自然资源主管部门：\n一、矿业权出让应当进入公共资源交易平台。\n二、本通知自印发之日起施行，有效期五年。",
    language: "zh-CN",
    jurisdiction: "CN",
    type: "规范性文件",
    date: listed,
  });
  assert.equal(record.complete, true, record.state);
  assert.equal(requests.length, 5, "the 初筛; the interpretation, the headline and what a second reading makes of each");
});

test("both keep out what is no mining instrument, before anything else is paid for", async () => {
  replies = (input) => (input.document && !input.phase ? triageReply(input, "not_mining") : answer(input));
  const { record, requests } = await parity({ ...decree("901/2026"), title: "Decreto 901/2026. Auspicio del congreso minero de cardiología" });
  assert.equal(record.policy, null);
  assert.equal(requests.length, 1);
});

test("one statement that the original does not bear out is left out of both; when none stands, both stay at the basic facts", async () => {
  const misquoted = (rows: Payload[]) => rows.map((row) => ({ ...row, quotes: [{ part: null, quote: "palabras que el decreto no dice" }] }));
  replies = (input) => (input.phase === "interpret" ? { ...fullReply(input), rules: misquoted(fullReply(input).rules) } : answer(input));
  const one = await parity(decree("902/2026"));
  assert.equal(one.record.complete, true, one.record.state);
  assert.doesNotMatch(text(one.lines), /省级矿业权利金上限/);
  assert.match(text(one.lines), /提交宣誓声明/);
  // The operator sees what was left out and why, and that this is no finding about the original.
  const leftOut = (await listAdminPolicies({ doc: one.site.policy!.id })).opened!;
  assert.deepEqual([leftOut.status, leftOut.models, leftOut.unread, leftOut.dropped.length], ["verified", ["synthetic-model"], [], 1]);
  assert.match(leftOut.dropped[0]!.item, /省级矿业权利金上限/);
  assert.match(leftOut.dropped[0]!.reason, /原文/);
  assert.match(one.record.notes.join("\n"), /^解读留下 \d+ 条，去掉 1 条\n去掉“省级矿业权利金上限.*”：.*原文/, "so does whoever reads the exam's report");
  const [listed] = (await listAdminPolicies({ q: one.site.policy!.id })).items;
  assert.deepEqual(listed!.interpretation, { kept: leftOut.kept, dropped: 1 });

  replies = (input) => {
    if (input.phase !== "interpret") return answer(input);
    const { rules, duties, dates, points, open, ...reply } = fullReply(input);
    return { ...reply, ...Object.fromEntries(Object.entries({ rules, duties, dates, points, open }).map(([name, rows]) => [name, misquoted(rows)])) };
  };
  const none = await parity(decree("906/2026"));
  assert.equal(none.record.complete, false);
  assert.match(none.record.state, /解读没有通过逐条核对/);
  assert.equal((await listAdminPolicies({ doc: none.site.policy!.id })).opened!.status, "failed");
});

test("annexes are read the same: a text layer as it is, a scan through its recognition, a table file named as unread", async (t) => {
  const service = recognitionService((request) =>
    recognition(request.mode, [
      "ANEXO DE EJEMPLO. El titular minero abonará un canon de $ 1.500 por hectárea.",
      "El plazo de presentación es de 45 días hábiles.",
    ]),
  );
  process.env.POLICY_VISION_ENABLED = "true";
  t.after(() => {
    delete process.env.POLICY_VISION_ENABLED;
    service.close();
  });
  replies = answer;
  const { record, requests, lines } = await parity({
    ...decree("903/2026"),
    files: [
      { name: "anexo-1.pdf", body: fixtureFile("text.pdf"), mediaType: "application/pdf" },
      { name: "anexo-2.pdf", body: fixtureFile("scan.pdf"), mediaType: "application/pdf" },
      {
        name: "anexo-3.xlsx",
        body: Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(26), Buffer.from("xl/workbook.xml")]),
        mediaType: "application/octet-stream",
      },
    ],
  });
  assert.equal(record.complete, true, record.state);
  assert.match(record.notes[0]!, /^识别来的文字里，两遍不一样、不能引用的 0 句，占 0\.0%/);
  assert.match(JSON.stringify(requests), /45 días hábiles/u);
  const page = text(lines);
  for (const words of ["附件“anexo-3.xlsx”是 Excel 表格，没有读。", "附件“anexo-2.pdf”的文字由机器识别，可能有错，请以官方原件为准。"])
    assert.ok(page.includes(words), `${words}\n${page}`);
  assert.equal(service.asked.length, 4, "both ways on the site, both ways in the exam");
});

test("a gazette's page tells the document's own title, issuer and published file in both; a later change of that reaches readers and is not paid for", async () => {
  replies = fullReply;
  const link = "https://source.invalid/pdf/905.pdf",
    printed = {
      title: [{ selector: "h1" }, { selector: ".sumario" }],
      number: [{ selector: "h1", pattern: "(\\d+/\\d{4})$" }],
      issuer: [{ selector: ".organismo" }],
      type: [{ selector: "h1", pattern: "^Resolución ", value: "resolución" }],
      link: "a.pdf",
    };
  const { record, site } = await parity(
    {
      ...decree("905/2026"),
      title: "Resolución 905/2026",
      gazette: {
        head: `<p class="organismo">MINISTERIO DE ECONOMÍA</p><p class="sumario">Régimen de Incentivo para Grandes Inversiones Mineras</p><a class="pdf" href="/pdf/905.pdf">Versión oficial</a>`,
        printed,
      },
    },
    link,
  );
  assert.equal(record.complete, true, record.state);
  const told = (policy: Awaited<ReturnType<typeof shown>>) =>
    policy && {
      title: policy.original_title,
      number: policy.instrument_number,
      issuer: policy.authority.name,
      from: policy.attributions,
      quotes: [...new Set(policy.evidence.map((row) => row.source.original_url))],
      state: policy.interpretation_state,
    };
  const all = {
    title: "Resolución 905/2026. Régimen de Incentivo para Grandes Inversiones Mineras",
    number: "905/2026",
    issuer: "阿根廷经济部",
    from: [{ name: site.f.sourceId, url: link }],
    quotes: [link],
    state: "complete",
  };
  assert.deepEqual(told(site.policy), all);
  assert.deepEqual(told(record.policy as never), { ...all, state: told(record.policy as never)!.state });
  const interpretation = JSON.parse(site.requests.map((request) => request.messages.at(-1)!.content).find((words) => words.includes('"interpret"'))!);
  assert.equal(JSON.stringify(interpretation).includes("MINISTERIO DE ECONOMÍA"), true, "the model is told the issuer in the page's words");

  const { title: _, ...rest } = printed;
  await site.f.configure({ ...site.f.profile, printed: rest });
  const row = await worked(site.f);
  assert.equal(row.status, "semantic_verified");
  assert.deepEqual(asked, [], "the interpretation stands");
  assert.deepEqual(told(await shown(link)), { ...all, title: "Resolución 905/2026" });
});
