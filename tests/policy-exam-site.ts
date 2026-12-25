// The site around the policy exam (TASK-1061): a registered source whose decrees are archived, read, interpreted and
// checked by the site's own programs, a paper of decrees like them that the worker's job sits, and what readers are
// shown. Pages, replies and the paper are made up; nothing here leaves the machine.
import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { after } from "node:test";
import { CrawlDeferred } from "@amp/backend/acquisition/crawl";
import { config } from "@amp/backend/config";
import { upsertMaterial } from "@amp/backend/content/materials";
import { closeDb, sql } from "@amp/backend/db";
import { stopBoss } from "@amp/backend/jobs/queue";
import { sha256 } from "@amp/backend/lib/ids";
import { ALL_POLICY_SOURCES } from "@amp/industry/policy-sources";
import { advancePolicyMaterial, deferPolicyWorkflow, discoverPolicyWorkflows, readPolicyWorkflow } from "../modules/policy/backend/domain/automation.ts";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { sitPolicyExams } from "../modules/policy/backend/exam-job.ts";
import { loadPaper } from "../modules/policy/backend/pipeline/exam/books.ts";
import { readPaper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { liftExam } from "../modules/policy/backend/pipeline/exam/releases.ts";
import { publishPolicyPublication } from "../modules/policy/backend/publication/policies-publish.ts";
import { listPolicies, policyDetail } from "../modules/policy/backend/read.ts";
import { asAnotherProgram, examinedAnother } from "./policy-another-program.ts";
import { answer, interpretReply, triageReply } from "./policy-automation-provider.ts";
import { type Asked, lines } from "./policy-exam-fixture.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

type Payload = ReturnType<typeof JSON.parse>;
const DAY = /(\d{4}) ?年 ?(\d{1,2}) ?月 ?(\d{1,2}) ?日/u;
const zh = (day: string) => day.replace(/^(\d+)-0?(\d+)-0?(\d+)$/u, "$1 年 $2 月 $3 日");
const es = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return `${date} de ${"enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ")[month! - 1]} de ${year}`;
};
/** Decrees of the province as its gazette prints them: a day they take effect, and a day something is due. */
const DECREES = [
  { id: "901", force: "2026-11-11", due: "2027-03-05" },
  { id: "902", force: "2026-11-12", due: "2027-04-16" },
  { id: "903", force: "2026-11-13", due: "2027-05-27" },
  { id: "904", force: "2026-11-14", due: "2027-06-08" },
];
/** Those that are not on the paper: one for each document whose page a test is about. No day is the end of another one's words. */
const LISTED = Array.from({ length: 30 }, (_, n) => ({ id: String(770 + n), force: "2026-11-20", due: `2027-0${n < 15 ? 7 : 8}-${10 + (n % 15)}` }));
type Decree = (typeof DECREES)[number] & { first?: string | undefined };
const page = ({ id, force, due, first }: Decree) =>
  Buffer.from(`<html><body><h2 class="itemTitle">DECRETO N° ${id}/26</h2><div class="itemIntroText">RÉGIMEN DE FOMENTO MINERO DE ENSAYO</div>
<div class="itemFullText"><p>RÍO GALLEGOS, 3 de noviembre de 2026.-</p>
<p>ARTÍCULO 1°.- ${first ?? `Créase por el Decreto N° ${id}/26 el régimen de fomento minero de ensayo.`}</p>
<p>ARTÍCULO 2°.- Las empresas mineras alcanzadas por el Decreto N° ${id}/26 presentarán la declaración jurada hasta el ${es(due)}.</p>
<p>ARTÍCULO 3°.- El presente Decreto N° ${id}/26 entrará en vigencia el ${es(force)}.</p></div></body></html>`);
/** An honour nobody mining has to know of. */
const HONOUR =
  Buffer.from(`<html><body><h2 class="itemTitle">DECRETO N° 990/26</h2><div class="itemIntroText">DECLÁRASE DE INTERÉS LA FERIA MINERA DEL LIBRO</div>
<div class="itemFullText"><p>ARTÍCULO 1°.- Declárase de interés la feria del libro de ensayo.</p></div></body></html>`);
const urlOf = (id: string) => `https://boletinoficial.santacruz.gob.ar/legislacion/decretos-completos/${id}`;

/** What the gazette hands out for each document the site has, by the material's id. */
const decrees = new Map<string, Decree>();
/** The gazette has other words for a document by now: for one of its two days, or for its first article. Returns those it had. */
export function reprinted(material: string, change: { force?: string; due?: string; first?: string | undefined }) {
  const { first, ...before } = decrees.get(material)!;
  decrees.set(material, { ...before, first, ...change });
  return { force: before.force, due: before.due, first };
}

/** Whether the program under examination tells another day for what is due than the one that stands there. */
let wrong = false;
export const tellWrongDays = (value: boolean) => {
  wrong = value;
};
function reply(input: Payload): Payload {
  if (input.document && !input.phase) return triageReply(input, JSON.stringify(input).includes("feria") ? "not_mining" : undefined);
  if (input.phase !== "interpret") return answer(input);
  const part = input.provisions.flatMap((provision: Payload) => provision.parts).find((row: Payload) => row.text.includes("declaración jurada"));
  const quote = /presentarán la declaración jurada hasta el (\d+) de (\w+) de (\d+)/u.exec(part.text)!;
  const { due } = [...DECREES, ...LISTED, ...decrees.values()].find((row) => quote[0].endsWith(es(row.due)))!;
  return {
    ...interpretReply(input),
    dates: [
      {
        kind: "file_until",
        date: wrong ? "2027-12-31" : due,
        what: "提交宣誓声明",
        who: "矿业企业",
        condition: null,
        quotes: [{ part: part.ref, quote: quote[0] }],
      },
    ],
  };
}
const FORCE = "哪一天起施行？",
  DUE = "宣誓声明最晚哪一天交？";
/** Reads the page and nothing else: the day in the line that the question is about. */
function invigilator({ page: seen, questions }: Asked) {
  return questions.map(({ id, ask, options }) => {
    const line = seen.find((row) => (ask === DUE ? row.includes("宣誓声明") : row.startsWith("文件信息｜生效 ")));
    if (!line) return { id, reading: "silent", option: null, quotes: [], says: "没有说到" };
    const words = line.slice(line.indexOf("｜") + 1),
      day = DAY.exec(words)!.slice(1, 4).join("-");
    const option = Object.keys(options).find((letter) => DAY.exec(options[letter]!)?.slice(1, 4).join("-") === day) ?? null;
    return { id, reading: option ? "option" : "other", option, quotes: [words], says: "照抄" };
  });
}
export const provider = await stub(async (hit, request) => {
  const input = JSON.parse(JSON.parse(request.body).messages.at(-1).content);
  return {
    id: `synthetic-${hit}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(input.questions ? { answers: invigilator(input) } : reply(input)) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
});
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1",
  DEEPSEEK_API_KEY: "synthetic-only",
  COLLECT_ENABLED: "true",
  COLLECT_POLICY_ENABLED: "true",
  POLICY_PILOT_ENABLED: "true",
  POLICY_TRIAGE_ENFORCE: "true",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
// Whole papers are sat here one after the other within a minute.
export const noLimits = () => sql`UPDATE budgets SET per_minute=100000,per_hour=100000,per_day=100000`;
await noLimits();
after(async () => {
  await stopBoss();
  await provider.close();
  await closeDb();
});

/** The paper: every decree with its two days, and the honour that has no place on the site. */
function paperText() {
  const originals = [...DECREES.map((decree) => ({ id: decree.id, body: page(decree) })), { id: "990", body: HONOUR }];
  const documents = originals.map(({ id, body }) => ({
    document: `decreto-${id}`,
    title: `Decreto ${id}/26`,
    number: `${id}/26`,
    authority: "Poder Ejecutivo",
    signed_on: "2026-11-03",
    published_on: "2026-11-05",
    url: urlOf(id),
    files: [{ role: "body", path: `originals/${id}.html`, sha256: sha256(body), bytes: body.byteLength }],
  }));
  const question = (id: string, nth: number, ask: string, right: string, others: string[], quote: string) => ({
    item: {
      item: `decreto-${id}/0${nth}`,
      document: `decreto-${id}`,
      aspect: "date",
      critical: true,
      ask,
      options: { A: zh(others[0]!), B: zh(right), C: zh(others[1]!) },
    },
    label: { item: `decreto-${id}/0${nth}`, judge: "claude", answer: "B", quotes: [quote], where: "body" },
  });
  const rows = DECREES.flatMap(({ id, force, due }) => [
    question(id, 1, FORCE, force, ["2026-11-03", "2026-12-01"], es(force)),
    question(id, 2, DUE, due, ["2027-01-31", "2027-12-31"], es(due)),
  ]);
  const honour = {
    item: {
      item: "decreto-990/01",
      document: "decreto-990",
      aspect: "relevance",
      critical: false,
      ask: "网站该不该收？",
      options: { A: "该收", B: "不该收" },
      excluded: "B",
    },
    label: { item: "decreto-990/01", judge: "claude", answer: "B", quotes: ["feria del libro"], where: "body" },
  };
  const set = {
    set: "policy",
    batch: "synthetic-decrees",
    kind: "facts",
    title: "合成法令题卷",
    country: "AR",
    snapshot_at: "2026-12-22",
    line: { critical_wrong: 0, other_wrong: 1, told: 0.8, rounds: 2 },
  };
  return {
    originals: originals.map(({ body }) => body),
    content: {
      set: JSON.stringify(set),
      documents: lines(documents),
      items: lines([...rows.map((row) => row.item), honour.item]),
      labels: { claude: lines([...rows.map((row) => row.label), honour.label]) },
    },
  };
}

/** Puts the paper into use, on a made-up word of the Owner. */
export async function useThePaper() {
  const { content, originals } = paperText();
  const word = {
    approved_by: "owner",
    approved_at: "2026-12-22T00:00:00Z",
    card: "synthetic",
    question: "认可吗？",
    choice: "认可",
    card_said: "合成",
    fingerprint: readPaper(content).fingerprint,
  } as const;
  await loadPaper(content, word, originals);
}
/** What came of the paper, sat by the site's own programs. */
export async function sat() {
  const done = await sitPolicyExams();
  assert.ok("papers" in done, JSON.stringify(done));
  return done.papers[0]!.did.replace(/^pqs_[\w-]+ /u, "");
}

export const SOURCE = "policy-ar-010";
const { kind, config: settings } = ALL_POLICY_SOURCES.find((entry) => entry.id === "AR-010")!.collect!;
assert.equal(kind, "rss");
await sql`INSERT INTO sources(id,name,kind,lane,enabled,config) VALUES(${SOURCE},'圣克鲁斯省公报','rss','policy',true,${sql.json(settings as never)})`;
await grantDateFixture(
  SOURCE,
  LISTED.map(({ id }) => urlOf(id)),
  "deny",
);
/** A document as the site has it, another one at every call: listed by its registered source two days ago. */
export async function listed(): Promise<string> {
  const decree = LISTED[decrees.size]!,
    discoveredAt = new Date(Date.now() - 2 * 86_400_000);
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: urlOf(decree.id), title: "Decreto", via: "fetch", discoveredAt });
  decrees.set(articleId, decree);
  return articleId;
}
export const workflow = async (material: string) => (await readPolicyWorkflow(SOURCE, material))!;
/** Whether the source does not hand out the page, or what is to happen when it is asked for it; it hands it out as ever otherwise. */
type OutOfReach = boolean | (() => unknown);
/** One turn of the worker on the document. */
export async function turn(material: string, outOfReach: OutOfReach = false) {
  const body = page(decrees.get(material)!),
    get = async (address: string) => ({
      status: 200,
      url: address,
      headers: new Headers({ "content-type": "text/html;charset=utf-8" }),
      body,
      text: () => body.toString(),
    });
  await advancePolicyMaterial(
    { lane: "policy", sourceId: SOURCE, materialId: material },
    (await workflow(material)).stage,
    {
      publish: publishPolicyPublication,
      capture: async (sourceId, id) => {
        if (typeof outOfReach === "function") outOfReach();
        return outOfReach ? { status: "metadata_unavailable" } : capturePolicyMaterial(sourceId, id, get);
      },
    },
    { root: new AbortController().signal, collectionEnabled: true },
  );
}
/** Looks at the document and goes on until nothing is left to do for it. */
export async function work(material: string) {
  await discoverPolicyWorkflows();
  for (let time = 0; time < 20; time++) {
    const row = await workflow(material);
    if (row.stage === "acquire" && time > 0) return row;
    await turn(material);
  }
  throw new Error("still at work");
}
/** Does what is due now and no more, as the worker does. */
export async function due(material: string, outOfReach: OutOfReach = false) {
  for (let time = 0; time < 20; time++) {
    const row = await workflow(material);
    if (row.next_check_at.getTime() > Date.now()) return row;
    await turn(material, outOfReach);
  }
  throw new Error("still at work");
}
/** The page readers are shown of the document; null when there is none. */
export async function shown(material: string) {
  const [{ public_id: id } = { public_id: "" }] = await sql<
    { public_id: string }[]
  >`SELECT public_id FROM publication.policy_ids WHERE kind='material' AND internal_id=${material}`;
  const { items } = await listPolicies({ page: 1, page_size: 100 });
  return items.some((card) => card.id === id) ? policyDetail(id, {}) : null;
}
export const state = async (material: string) => (await shown(material))?.interpretation_state ?? "not shown";

export const runOf = async (material: string) => (await workflow(material)).fulltext_run_id!;
/** Whose interpretation is stored, and what the page readers are shown says. */
export const by = async (material: string) =>
  (await sql`SELECT output->>'program' AS program FROM policy.interpretation_runs WHERE fulltext_run_id=${await runOf(material)}`)[0]?.program;
export const told = async (material: string) => /旧程序写的话|提交宣誓声明/u.exec(JSON.stringify(await shown(material)))?.[0];
export const recheckNow = (material: string) => sql`UPDATE policy.material_workflows SET next_check_at=now() WHERE material_id=${material}`;
/** Its look comes due and the queue of its site puts it off, which the worker writes down. */
export async function putOffByItsQueue(material: string) {
  const retryAt = new Date(Date.now() + 40 * 60_000);
  await recheckNow(material);
  await assert.rejects(
    turn(material, () => {
      throw new CrawlDeferred(retryAt, "synthetic", "host_pacing");
    }),
    CrawlDeferred,
  );
  await deferPolicyWorkflow({ lane: "policy", sourceId: SOURCE, materialId: material }, retryAt);
}
/** Today's program and its models pass the paper, as they do after every change; `by` is who lets the exam go on. */
export async function passed(by = "合成操作人") {
  await liftExam("AR", by, "从头再考");
  assert.equal(await sat(), "full passed issued");
}
/** The page in the hands of an earlier program: its words, its interpretation, and a release only it was examined for. */
export async function madeEarlier(material: string) {
  await sql`WITH made AS (UPDATE publication.policy_editions SET content_hash='earlier '||content_hash,
      complete_detail=replace(complete_detail::text,'提交宣誓声明','旧程序写的话')::jsonb WHERE native_expression_id=${(await workflow(material)).expression_id} RETURNING id)
    UPDATE publication.policy_ids named SET internal_id='earlier '||named.internal_id FROM made WHERE named.kind='edition' AND named.public_id=made.id`;
  await asAnotherProgram(await runOf(material));
  await examinedAnother();
}
