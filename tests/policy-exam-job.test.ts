// The worker's policy exam (TASK-1061): an approved paper is loaded, sat in as many runs as it takes, and gives or takes
// back the place of the full interpretations. The paper, the pages and the model service are made up; the books, the
// receipts, the releases and what readers are shown under them are the real ones.
import { Reply, stub } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { config } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { ALL_POLICY_SOURCES } from "@amp/industry/policy-sources";
import { installPolicyQualityRelease, revokePolicyQualityRelease } from "../modules/policy/backend/domain/quality.ts";
import { examFindings } from "../modules/policy/backend/exam-alerts.ts";
import { type ExamJobOptions, examStandings, sitPolicyExams, spent } from "../modules/policy/backend/exam-job.ts";
import { examPorts } from "../modules/policy/backend/exam-page.ts";
import { Approval } from "../modules/policy/backend/pipeline/exam/approval.ts";
import { finishedSitting, loadPaper, type PaperInUse, papersInUse, sittingsOf, storedOriginal } from "../modules/policy/backend/pipeline/exam/books.ts";
import { type Paper, readPaper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { examinedProgram } from "../modules/policy/backend/pipeline/exam/program.ts";
import { holdExam, liftExam } from "../modules/policy/backend/pipeline/exam/releases.ts";
import type { ExamPage } from "../modules/policy/backend/pipeline/exam/sitting.ts";
import { ANOTHER_PROGRAM, examinedAnother, later, rewritten } from "./policy-another-program.ts";
import { type Asked, edited, FACTS, honest, NOISE, original, pagesOf, paperOf, type Source, source, textOf, written } from "./policy-exam-fixture.ts";
import { pauseLine } from "./policy-line-pause.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

let pages: ReadonlyMap<string, ExamPage>, invigilator: (payload: Asked) => unknown;
/** What the model service does before it answers: wait, or answer something else. */
let first: (words: string, hit: number) => unknown;
let asked: string[] = [];
const provider = await stub(async (_hit, request) => {
  const words = JSON.parse(request.body).messages.at(-1).content as string;
  asked.push(words);
  const instead = await first(words, asked.length);
  if (instead) return instead;
  const payload = JSON.parse(words);
  return {
    id: `synthetic-${asked.length}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(payload.questions ? { answers: invigilator(payload) } : {}) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
});
Object.assign(process.env, {
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  // The account that pays for the recognition of files; nothing here is sent to it.
  DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1",
  DEEPSEEK_API_KEY: "synthetic-only",
  COLLECT_ENABLED: "true",
  COLLECT_POLICY_ENABLED: "true",
  POLICY_PILOT_ENABLED: "true",
  POLICY_TRIAGE_ENFORCE: "true",
});
config.modelCallsEnabled = true;
await installUsageFixtureForModel("default", sql);
after(async () => {
  await provider.close();
  await closeDb();
});

const ORIGINALS = [...FACTS, null].map(original);
const approval = ({ fingerprint }: Paper) =>
  Approval.parse({
    approved_by: "owner",
    approved_at: "2026-12-22T23:09:00Z",
    card: "synthetic-card",
    question: "认可这份合成题卷吗？",
    choice: "认可",
    card_said: "合成的卡，不是 Owner 的认可",
    fingerprint,
  });
/** Puts the made-up paper into use, on the approval of `approved` or of itself. */
async function load(change: (source: Source) => void = () => {}, approved?: Paper) {
  const made = source();
  change(made);
  const content = textOf(made),
    paper = readPaper(content);
  return { paper, content, done: await loadPaper(content, approval(approved ?? paper), ORIGINALS) };
}
/** The page of a document costs one request each round, in place of the four or more of the site's own programs. */
const ports: NonNullable<ExamJobOptions["ports"]> = (paper, ask) => ({
  ...examPorts(paper, ask),
  page: async ({ document }, round) => {
    const user = JSON.stringify({ document, round });
    await ask({ purpose: "policy_interpret", prompt: "policy-interpret", system: "synthetic", user, maxTokens: 100 }, `r${round}/${document}`);
    return pages.get(document)!;
  },
});
const run = (options: ExamJobOptions = {}) => sitPolicyExams({ ports, pauseMs: 1, ...options });
/** What became of the only paper in use. */
async function did(options?: ExamJobOptions): Promise<string> {
  const done = await run(options);
  if ("waits" in done) return done.waits;
  return done.papers[0]!.did.replace(/pqs_[\w-]+ /u, "");
}
const RIGHT = new Set(source().items.map((item) => item.options.B!));
/** Every page gives a day that the original does not. */
const wrongDays = () => pagesOf(Object.fromEntries(FACTS.map(({ id }) => [id, edited(id, "文件信息", `生效 ${written("2026-12-31")}`)])));
/** An invigilator who answers what the paper wants to hear and not what the page says. */
const asleep = ({ questions }: Asked) =>
  questions.map(({ id, options }) => {
    const [option, words] = Object.entries(options).find(([, text]) => RIGHT.has(text))!;
    return { id, reading: "option", option, quotes: [words], says: "照抄" };
  });

/**
 * The releases of the exam, the newest first: for how many hours more, or that it was taken back. What the reader pages
 * go by, the window of each, has to say the same.
 */
async function releases(): Promise<(number | "revoked")[]> {
  const rows = await sql<{ id: string; hours: number; revoked: boolean; shown: boolean }[]>`SELECT given.id,given.revoked_at IS NOT NULL AS revoked,
      round(extract(epoch FROM given.valid_until-now())/3600)::int AS hours,
      (seen.issued_by='exam' AND seen.revoked=(given.revoked_at IS NOT NULL) AND seen.valid_until=date_trunc('milliseconds',given.valid_until)) AS shown
    FROM policy.exam_releases given LEFT JOIN publication.policy_quality_windows seen ON seen.id=given.id ORDER BY given.issued_at DESC`;
  return rows.map(({ id, hours, revoked, shown }) => {
    assert.ok(shown, `the window of ${id}`);
    return revoked ? "revoked" : hours;
  });
}
/** What these programs were given ends so many hours from now, and is for these models if they are named. */
const endsIn = (hours: number, program: string, models: string[] | null = null) =>
  rewritten(async (tx) => {
    await tx`UPDATE policy.exam_releases SET valid_until=now()+${`${hours} hours`}::interval,models=coalesce(${models}::text[],models) WHERE program=${program}`;
    await tx`UPDATE publication.policy_quality_windows seen SET valid_until=date_trunc('milliseconds',given.valid_until) FROM policy.exam_releases given WHERE given.id=seen.id`;
  });
const sittings = async () => sittingsOf((await papersInUse()).papers[0]!);
beforeEach(async () => {
  [pages, invigilator, first, asked] = [pagesOf(), honest, () => undefined, []];
  await sql`DELETE FROM publication.policy_quality_windows`;
  await sql`DELETE FROM policy.exam_releases`;
  await sql`DELETE FROM policy.exam_sittings`;
  await sql`DELETE FROM policy.exam_papers`;
  await sql`DELETE FROM policy.exam_files`;
  await sql`UPDATE budgets SET per_minute=100000,per_hour=100000,per_day=100000`;
});

test("without a paper nothing is asked; a loaded one is sat whole and gives thirty days, and then rests", async () => {
  assert.deepEqual(await run(), { waits: "还没有题卷" });
  const { paper } = await load();
  assert.equal(await did(), "full passed issued");
  assert.deepEqual(await releases(), [720]);
  const [row] = await sql`SELECT source_ids,languages,models,program,fingerprint FROM policy.exam_releases`;
  const registered = ALL_POLICY_SOURCES.filter((entry) => entry.jurisdiction === "AR" && entry.collect?.config.policyProfile);
  assert.deepEqual(row!.source_ids.sort(), registered.map((entry) => `policy-${entry.id.toLowerCase()}`).sort(), "every official source of the country");
  assert.deepEqual([row!.languages, row!.models.length, row!.program, row!.fingerprint], [["es"], 1, examinedProgram(), paper.fingerprint]);
  const [sitting] = await sittings();
  assert.deepEqual([sitting!.status, sitting!.critical, sitting!.other, sitting!.told, sitting!.documents.length], ["passed", 0, 0, 1, 6]);
  assert.equal((await finishedSitting(sitting!.id))!.result.rounds.length, 2, "both rounds, for the report");
  const paid = asked.length;
  assert.equal(await did(), "confirmed");
  assert.equal(asked.length, paid);
});

test("a sitting cut off in the middle goes on where it was, and no answer is paid for twice", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  const whole = asked.length;

  await sql`DELETE FROM publication.policy_quality_windows`;
  await sql`DELETE FROM policy.exam_releases`;
  await sql`DELETE FROM policy.exam_sittings`;
  asked = [];
  // The service is down after ten answers: a request is tried four times, and then the sitting waits for the next run.
  let refused = 0;
  first = (_words, hit) => {
    if (hit <= 10 || refused === 20) return undefined;
    refused++;
    return new Reply(503, { error: "synthetic outage" });
  };
  const waits = await did();
  assert.match(waits, /^模型服务没有接受请求/u);
  assert.deepEqual(
    (await sittings()).map((row) => [row.status, row.note]),
    [["running", waits]],
  );
  assert.deepEqual(await releases(), []);
  // The time of a run may end as well.
  first = () => new Promise((go) => setTimeout(go, 60));
  assert.equal(await did({ worksForMs: 40 }), "这一轮的时间用完了");
  first = () => undefined;
  assert.equal(await did(), "full passed issued");
  assert.equal((await sittings()).length, 1, "the same sitting");
  assert.deepEqual(await releases(), [720]);
  assert.equal(asked.length - refused, whole, "what was answered before is not asked again");
});

test("two workers at once sit one sitting, and one that has gone quiet loses it and settles nothing", async () => {
  await load();
  const both = await Promise.all([did(), did()]);
  assert.deepEqual(both.sort(), ["full passed issued", "另一个进程刚开考，或者题卷刚被停用"].sort());
  assert.deepEqual(await releases(), [720]);

  await later(8);
  asked = [];
  let goOn = () => {};
  first = (_words, hit) => (hit === 3 ? new Promise<void>((go) => (goOn = go)) : undefined);
  const quiet = did();
  while (asked.length < 3) await new Promise((go) => setTimeout(go, 5));
  assert.equal(await did(), "另一个进程正在考");
  await sql`UPDATE policy.exam_sittings SET lease_until=now()-interval '1 second' WHERE status='running'`;
  assert.equal(await did(), "同一道题正在别处问", "taken over, but one answer is still on its way");
  goOn();
  assert.equal(await quiet, "spot passed lost");
  assert.equal((await sittings())[0]!.status, "running");
  assert.equal(await did(), "spot passed renewed");
  assert.equal(new Set(asked).size, asked.length, "nobody bought an answer again");
});

test("a paper that fails gives nothing and is not sat again until something changes or a person says so", async () => {
  await load();
  pages = wrongDays();
  assert.equal(await did(), "full failed nothing");
  assert.deepEqual(await releases(), []);
  const [sitting] = await sittings();
  assert.deepEqual([sitting!.critical, sitting!.other], [5, 0]);
  assert.match(sitting!.note!, /关键题错 5 道/u);
  const paid = asked.length;
  pages = pagesOf();
  assert.equal(await did(), "failed", "the same program with the same models is not asked until it happens to pass");
  assert.equal(asked.length, paid);

  // Another model is another examinee; so is the paper after a person ordered it sat anew.
  process.env.LLM_MODEL = "synthetic-model-2";
  await installUsageFixtureForModel("default", sql);
  assert.equal(await did(), "full passed issued");
  process.env.LLM_MODEL = "synthetic-model";
  assert.equal(await did(), "failed", "what the first model came to stands");
  await liftExam("AR", "合成操作人", "核对过，是合成服务的毛病");
  assert.equal(await did(), "full passed issued");
});

test("a weekly check renews; one that fails leaves three days, and the whole paper decides", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  await later(6);
  assert.equal(await did(), "confirmed");
  await later(1);
  assert.equal(await did(), "spot passed renewed");
  const [check] = await sittings();
  assert.equal(check!.documents.length, 5, "four that are shown and the one that is not");
  assert.ok(check!.documents.includes(NOISE));
  assert.deepEqual(await releases(), [720]);

  // The invigilator of this week finds nothing on the pages; the whole paper, asked again at once, is fine.
  await later(7);
  invigilator = (payload) => honest(payload).map((row) => ({ ...row, reading: "silent", option: null, quotes: [], says: "没有说到" }));
  assert.equal(await did(), "spot failed shortened");
  assert.deepEqual(await releases(), [72]);
  invigilator = honest;
  assert.equal(await did(), "full passed issued");
  assert.deepEqual(await releases(), [720, 72]);
  assert.equal(await did(), "confirmed");

  await later(7);
  pages = wrongDays();
  assert.equal(await did(), "spot failed shortened");
  assert.deepEqual(await releases(), [72, -96]);
  assert.equal(await did(), "full failed withdrawn");
  assert.deepEqual(await releases(), ["revoked", "revoked"]);
  assert.equal(await did(), "failed");

  // The program is put right. On the site that is another program, examined by itself; here a person orders it.
  pages = pagesOf();
  await liftExam("AR", "合成操作人", "程序改好了");
  assert.equal(await did(), "full passed issued");
  assert.deepEqual(await releases(), [720, "revoked", "revoked"]);
});

test("once a program has passed, what an earlier one was given ends in three days, unless other models wrote it", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  await examinedAnother();
  assert.equal(await did(), "full passed issued", "today's program has to pass by itself");
  assert.deepEqual(await releases(), [720, 72]);

  const [given] = await sql<{ models: string[] }[]>`SELECT models FROM policy.exam_releases LIMIT 1`;
  /** Today's program passes once more: for how many hours what the earlier one was given stands then. */
  const afterAnother = async (models: string[]) => {
    await endsIn(700, ANOTHER_PROGRAM, models);
    await liftExam("AR", "合成操作人", "再考一次");
    assert.equal(await did(), "full passed issued");
    return (await releases()).at(-1);
  };
  assert.equal(await afterAnother([`policy-interpret=pmodel1:${"f".repeat(64)}`]), 700);
  // While something on the line stands in the way, nobody could tell anew what the earlier one told.
  const switched = (name: string) => (off: boolean) => Object.assign(process.env, { [name]: String(!off) });
  const inTheWay: [string, (there: boolean) => unknown][] = [
    ["the models of the line are switched off", switched("POLICY_MODEL_STAGES_ENABLED")],
    ["the 初筛 does not decide", switched("POLICY_TRIAGE_ENFORCE")],
    ["its sources are switched off", switched("COLLECT_POLICY_ENABLED")],
    ["its pilot is switched off", switched("POLICY_PILOT_ENABLED")],
    ["its collection is paused", (there) => pauseLine("collection", there)],
    ["its publication is paused", (there) => pauseLine("publication", there)],
  ];
  for (const [what, stands] of inTheWay) {
    await stands(true);
    assert.equal(await afterAnother(given!.models), 700, what);
    await stands(false);
  }
  assert.equal(await afterAnother(given!.models), 72);
});

test("a program that is back before what it was given has ended has its thirty days again after a check", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  await endsIn(72, examinedProgram());
  assert.equal(await did(), "spot passed renewed");
  assert.deepEqual(await releases(), [720]);
  assert.equal(await did(), "confirmed");
});

test("a program that fails and draws the pages of earlier ones otherwise than these did leaves them three days", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  pages = wrongDays();
  await examinedAnother();
  assert.equal(await did(), "full failed nothing");
  assert.deepEqual(await releases(), [720], "drawn as they were when that program was examined");
  await examinedAnother(true);
  assert.equal(await did(), "full failed shortened");
  assert.deepEqual(await releases(), [72], "the mistake may be in what draws them");
  await liftExam("AR", "合成操作人", "再考一次");
  assert.equal(await did(), "full failed nothing");
  assert.deepEqual(await releases(), [72]);
});

test("an invigilator who does not read the pages settles nothing; after three times a person has to look", async () => {
  await load();
  invigilator = asleep;
  for (let time = 0; time < 3; time++) assert.equal(await did(), "full void nothing");
  assert.equal(await did(), "void");
  assert.deepEqual(await releases(), []);
  assert.match((await sittings())[0]!.note!, /假卷有 \d+ 道没认出来/u);
  await later(7);
  invigilator = honest;
  assert.equal(await did(), "full passed issued");
});

test("a person's stop takes back what the exam gave at once, also from a sitting that is on its way, and gives nothing until lifted", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  await later(8);
  let goOn = () => {};
  asked = [];
  first = (_words, hit) => (hit === 3 ? new Promise<void>((go) => (goOn = go)) : undefined);
  const underWay = did();
  while (asked.length < 3) await new Promise((go) => setTimeout(go, 5));
  await assert.rejects(holdExam("AR", " ", "没写是谁"), /写明是谁/u);
  assert.deepEqual(await holdExam("AR", "合成操作人", "解读里有一条读错了"), { withdrawn: 1 });
  assert.deepEqual(await releases(), ["revoked"]);
  goOn();
  assert.equal(await underWay, "spot passed nothing");
  assert.deepEqual(await releases(), ["revoked"]);
  const paid = asked.length;
  assert.equal(await did(), "held");
  assert.equal(asked.length, paid);
  await assert.rejects(holdExam("AR", "合成操作人", "再停一次"), /已经停用/u);
  await assert.rejects(holdExam("CN", "合成操作人", "没有这份题卷"), /没有在用的题卷/u);
  // The Owner stops it as well, and then it goes on only in the Owner's name.
  assert.deepEqual(await holdExam("AR", "owner", "合成，不是 Owner 的原话"), { withdrawn: 0 });
  await assert.rejects(holdExam("AR", "owner", "再停一次"), /已经停用/u);
  await assert.rejects(liftExam("AR", "合成操作人", "改好了"), /是 Owner 停的/u);

  assert.match((await liftExam("AR", "owner", "合成，不是 Owner 的原话"))!, /解读里有一条读错了/u);
  first = async (_words, hit) => {
    if (hit === paid + 5) await holdExam("AR", "合成操作人", "还是不对");
  };
  assert.equal(await did({ looksEveryMs: 0 }), "题卷停用了，或者另一个进程接着考了");
  assert.ok(asked.length < paid + 5 + 4, "nothing is paid for beyond what was on its way");
  first = () => undefined;
  assert.equal(await did(), "held");

  await liftExam("AR", "合成操作人", "改好了");
  assert.equal(await did(), "full passed issued", "what was sat before does not count");
  assert.deepEqual(await releases(), [720, "revoked"]);
  const log = await sql`SELECT actor,action FROM audit_log WHERE subject='policy-exam:AR' ORDER BY id DESC LIMIT 3`;
  assert.deepEqual(
    log.map((row) => [row.actor, row.action]),
    [
      ["system:policy-exam", "policy.exam.issue"],
      ["合成操作人", "policy.exam.lift"],
      ["合成操作人", "policy.exam.hold"],
    ],
  );
});

test("nothing is asked while the line's processing is paused, models are off, or the provider is at its peak price", async (t) => {
  await load();
  await pauseLine("processing", true);
  assert.equal(await did(), "法规处理暂停着");
  await pauseLine("processing", false);
  config.modelCallsEnabled = false;
  assert.equal(await did(), "模型调用关着");
  config.modelCallsEnabled = true;

  // Ten in the morning in Beijing, on a Wednesday that is over.
  const now = new Date(Date.now() - 7 * 86_400_000);
  now.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 4) % 7));
  now.setUTCHours(2, 0, 0, 0);
  const peak = () => {
    process.env.OFF_PEAK_DEFERRAL = "on";
    t.mock.timers.enable({ apis: ["Date"], now });
  };
  t.after(() => {
    process.env.OFF_PEAK_DEFERRAL = "off";
  });
  peak();
  assert.equal(await did(), "模型的高峰时段，等半价");
  assert.deepEqual([asked.length, await sittings()], [0, []]);
  t.mock.timers.reset();
  process.env.OFF_PEAK_DEFERRAL = "off";
  // It begins while a sitting is under way.
  first = (_words, hit) => (hit === 5 ? peak() : undefined);
  assert.equal(await did(), "到了模型的高峰时段，等半价");
  t.mock.timers.reset();
  process.env.OFF_PEAK_DEFERRAL = "off";
  first = () => undefined;
  assert.equal(await did(), "full passed issued");
  assert.equal((await sittings()).length, 1);
});

test("a sitting stands for the models it was begun with", async () => {
  await load();
  first = (_words, hit) => {
    if (hit === 5) process.env.LLM_MODEL = "synthetic-model-2";
  };
  assert.equal(await did(), "模型的配置刚变过");
  first = () => undefined;
  assert.equal(await did(), "full passed issued", "begun anew with the model that is at work now");
  assert.deepEqual(
    (await sittings()).map((row) => row.status),
    ["passed", "dropped"],
  );
  // Changed and changed back: some of the answers are another model's.
  await sql`UPDATE policy.exam_papers SET counts_from=now()`;
  await sql`DELETE FROM publication.policy_quality_windows`;
  await sql`DELETE FROM policy.exam_releases`;
  asked = [];
  first = (_words, hit) => {
    process.env.LLM_MODEL = hit === 5 ? "synthetic-model" : "synthetic-model-2";
  };
  assert.equal(await did(), "考到一半换过模型的配置，这一场作废");
  assert.deepEqual([(await sittings())[0]!.status, await releases()], ["void", []]);
  process.env.LLM_MODEL = "synthetic-model";
});

test("a sitting whose service passes one step on to another model is void: neither was examined whole", async () => {
  await load();
  let since = 20;
  first = (words, hit) => {
    if (hit <= since) return undefined;
    const payload = JSON.parse(words);
    return {
      id: `synthetic-b-${hit}`,
      model: "synthetic-model-of-another-name",
      choices: [{ message: { content: JSON.stringify(payload.questions ? { answers: honest(payload) } : {}) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 50, completion_tokens: 20 },
    };
  };
  const mixed = "考到一半，模型服务把同一步换给了另一个版本的模型，这一场作废";
  assert.equal(await did(), mixed);
  assert.deepEqual([(await sittings())[0]!.status, await releases()], ["void", []]);
  // Found at the next look, and not only when the whole paper has been paid for.
  const paid = asked.length;
  since += paid;
  assert.equal(await did({ looksEveryMs: 0 }), mixed);
  assert.ok(asked.length - paid < paid);
});

test("a sitting that costs more than any should is void; a fault of the program is reported and settles nothing", async () => {
  await load();
  // Twenty tokens come back with every answer: one yuan each.
  await sql`UPDATE ai.usage_prices SET price=price || '{"output_per_million_micros":"50000000000"}'::jsonb`;
  first = (_words, hit) => (hit > 22 ? new Reply(503, { error: "synthetic outage" }) : undefined);
  await did();
  const [begun] = await sittings();
  assert.ok((await spent(begun!.id)) >= 20, String(await spent(begun!.id)));
  first = () => undefined;
  assert.equal(await did(), "这一场花到了 20 元的上限，作废");
  assert.equal((await sittings())[0]!.status, "void");
  await sql`UPDATE ai.usage_prices SET price=price || '{"output_per_million_micros":"0"}'::jsonb`;

  const broken = pagesOf();
  broken.delete("ley-1");
  pages = broken;
  await assert.rejects(run(), TypeError);
  const [sitting] = await sittings();
  assert.equal(sitting!.status, "running");
  assert.match(sitting!.note!, /^出错：TypeError/u);
  assert.deepEqual(await releases(), []);
  pages = pagesOf();
  assert.equal(await did(), "full passed issued");
});

test("a paper is loaded on the Owner's word alone, and replaced only by one that asks as much or more", async () => {
  const other = paperOf((made) => {
    made.items[0]!.ask = "另一道题";
  });
  await assert.rejects(load(undefined, other), /和 Owner 认可的不是同一份/u);
  assert.throws(() => Approval.parse({ ...approval(other), choice: "先不认可" }));
  assert.throws(() => Approval.parse({ ...approval(other), approved_by: "claude" }));
  const looser = [{ told: 0.7 }, { other_wrong: 2 }, { critical_wrong: 1 }, { rounds: 1 }];
  for (const line of looser)
    await assert.rejects(
      load((made) => Object.assign(made.set.line, line)),
      /合格线比 Owner 2026-12-22 认可的松/u,
      "whoever approved it: no sitting of it could be recorded as passed",
    );
  assert.deepEqual(await papersInUse(), { papers: [], unread: [] });

  const { paper, content, done } = await load();
  assert.equal(done, "loaded");
  assert.equal((await load()).done, "unchanged");
  assert.deepEqual(await storedOriginal({ sha256: paper.documents[0]!.files[0]!.sha256 }), ORIGINALS[0]);
  await assert.rejects(storedOriginal({ sha256: "0".repeat(64) }), /不在库里/u);

  // One question more, or a tighter line, on the same approval; and never back.
  const more = (made: Source) => {
    const [item, label] = [made.items[0]!, made.labels[0]!];
    made.items.push({ ...item, item: "ley-1/05" });
    made.labels.push({ ...label, item: "ley-1/05" });
  };
  await holdExam("AR", "合成操作人", "先停着");
  const second = await load(more, paper);
  assert.equal(second.done, "held");
  const [inUse] = (await papersInUse()).papers;
  assert.deepEqual([inUse!.paper.fingerprint, inUse!.held?.reason], [second.paper.fingerprint, "先停着"], "a person's stop holds for the paper that follows");
  await assert.rejects(load(), /已经被后来的一份换下/u);
  await assert.rejects(
    load((made) => {
      more(made);
      made.set.line.told = 0.9;
      made.items = made.items.filter((item) => item.item !== "ley-1/05");
      made.labels = made.labels.filter((label) => label.item !== "ley-1/05");
    }, paper),
    /比 Owner 认可的宽.*少了题目 ley-1\/05/u,
    "what was added since the approval may not go either",
  );
  const [row] = await sql`SELECT approved_by,approval_card,approval_words,extends FROM policy.exam_papers WHERE replaced_at IS NULL`;
  assert.deepEqual(
    { ...row },
    {
      approved_by: "owner",
      approval_card: "synthetic-card",
      approval_words: "认可这份合成题卷吗？ → 认可\n合成的卡，不是 Owner 的认可",
      extends: paper.fingerprint,
    },
  );

  // Only where the Owner approves exactly the earlier one, after it had been replaced, does it come back.
  const again = { ...approval(paper), approved_at: new Date().toISOString(), card: "another-card" };
  assert.equal(await loadPaper(content, again, ORIGINALS), "held");
  assert.deepEqual(
    (await papersInUse()).papers.map((row) => row.paper.fingerprint),
    [paper.fingerprint],
  );
  assert.equal(await loadPaper(content, again, ORIGINALS), "unchanged");
});

test("what the Owner takes back before a country has a paper holds the first one, unless they approve that later", async (t) => {
  t.after(() => sql`DELETE FROM policy.quality_releases`);
  const signed = async (source: string) =>
    installPolicyQualityRelease({
      sourceIds: [source],
      languages: ["es"],
      fulltextRecipe: "synthetic",
      interpretationRecipe: "synthetic",
      models: [`pmodel1:${"a".repeat(64)}`],
      reviewedBy: "owner",
      reviewEvidence: "合成，不是 Owner 的认可",
      evaluationHash: "a".repeat(64),
      reviewedAt: new Date(Date.now() - 1000).toISOString(),
      validUntil: new Date(Date.now() + 86_400_000).toISOString(),
    });
  const [ours, elsewhere] = [await signed("policy-ar-001"), await signed("policy-cn-002")];
  await signed("policy-ar-001");
  await revokePolicyQualityRelease(elsewhere);
  assert.equal((await load()).done, "loaded", "another country's, and one that stands");
  await sql`DELETE FROM policy.exam_papers`;

  await revokePolicyQualityRelease(ours);
  const { paper, content, done } = await load();
  assert.equal(done, "held");
  const [{ held }] = (await papersInUse()).papers as [PaperInUse];
  const why = `Owner 撤回了自己签的资格 ${ours}`;
  assert.deepEqual([held!.by, held!.reason], ["owner", why]);
  const [log] = await sql`SELECT after FROM audit_log WHERE action='policy.exam.load' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([log!.after.held_by, log!.after.held_reason], ["owner", why]);
  assert.equal(await did(), "held");
  assert.deepEqual(asked, []);
  await assert.rejects(liftExam("AR", "合成操作人", "接着考"), /是 Owner 停的/u);
  await sql`DELETE FROM policy.exam_papers`;

  assert.equal(await loadPaper(content, { ...approval(paper), approved_at: new Date().toISOString() }, ORIGINALS), "loaded", "their last word is the approval");
});

test("a paper the program does not read as it was approved is not sat, and what goes wrong with one keeps no other back", async (t) => {
  process.env.POLICY_EXAM_ENABLED = "true";
  t.after(() => {
    delete process.env.POLICY_EXAM_ENABLED;
  });
  await load();
  await load((made) => Object.assign(made.set, { country: "CN", batch: "synthetic-cn" }));
  const broken: typeof ports = (from, ask) => ({
    ...ports(from, ask),
    ...(from.paper.country === "AR" && {
      page: async () => {
        throw new TypeError("a fault of the program");
      },
    }),
  });
  await assert.rejects(run({ ports: broken }), /a fault of the program/u);
  const [first, second] = (await papersInUse()).papers;
  assert.deepEqual([(await sittingsOf(first!))[0]!.status, (await sittingsOf(second!))[0]!.status], ["running", "passed"]);
  assert.deepEqual(await releases(), [720]);

  await sql`UPDATE policy.exam_papers SET content=jsonb_set(content,'{set}',to_jsonb(replace(content->>'set','synthetic','renamed'))) WHERE country='AR'`;
  const done = await run();
  assert.ok("papers" in done);
  assert.deepEqual(
    done.papers.map((row) => [row.country, row.did.slice(0, 2)]),
    [
      ["AR", "题卷"],
      ["CN", "co"],
    ],
  );
  assert.deepEqual(
    (await examFindings(Date.now())).map((finding) => finding.key),
    ["policy-exam-unread:AR"],
  );
});

test("the operator hears of what the exam cannot settle by itself, and of nothing else", async (t) => {
  const told = async (at = Date.now()) => (await examFindings(at)).map((finding) => finding.key.replace("policy-exam-", ""));
  await load();
  assert.equal(await did(), "full passed issued");
  await later(24);
  assert.deepEqual(await told(), [], "the switch is off");
  process.env.POLICY_EXAM_ENABLED = "true";
  t.after(() => {
    delete process.env.POLICY_EXAM_ENABLED;
  });
  assert.deepEqual(await told(), ["ending:AR"]);
  assert.equal(await did(), "spot passed renewed");
  assert.deepEqual(await told(), []);

  await later(7);
  pages = wrongDays();
  assert.equal(await did(), "spot failed shortened");
  assert.equal(await did(), "full failed withdrawn");
  const [failed, ...rest] = await examFindings(Date.now());
  assert.deepEqual([failed!.key, failed!.level, rest], ["policy-exam-failed:AR", "today", []]);
  assert.equal(failed!.title, "阿根廷法规的考试没有过线");
  assert.match(failed!.impact ?? "", /只有基本信息/u);
  assert.match(failed!.detail ?? "", /^pqs_\S+：.*关键题错/u);

  await liftExam("AR", "合成操作人", "从头再考");
  invigilator = asleep;
  pages = pagesOf();
  for (let time = 0; time < 3; time++) await did();
  assert.deepEqual(await told(), ["void:AR"]);

  await liftExam("AR", "合成操作人", "从头再考");
  await did({ worksForMs: 1 });
  await later(1.5);
  assert.deepEqual(await told(), ["slow:AR"]);
  await holdExam("AR", "合成操作人", "先停着");
  assert.deepEqual(await told(), [], "a person stopped it and knows");
});

test("the operator hears of an exam that is due and cannot be sat, and of a release that ends, whatever is missing", async (t) => {
  const told = async () => (await examFindings(Date.now())).map((finding) => finding.key.replace("policy-exam-", ""));
  process.env.POLICY_EXAM_ENABLED = "true";
  t.after(() => {
    delete process.env.POLICY_EXAM_ENABLED;
    Object.assign(process.env, { LLM_MODEL: "synthetic-model", DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" });
  });
  await load();
  process.env.DEEPSEEK_BASE_URL = "https://another.invalid/v1";
  assert.equal(await did(), "文字识别还没有配置");
  assert.deepEqual(await told(), ["cannot:AR"]);
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";
  assert.equal(await did(), "full passed issued");

  delete process.env.LLM_MODEL;
  assert.equal(await did(), "有一步的模型还不能用");
  assert.deepEqual(await told(), [], "nothing is due within the week");
  await later(8);
  assert.deepEqual(await told(), ["cannot:AR"]);
  await later(16);
  assert.deepEqual(await told(), ["cannot:AR", "ending:AR"]);
});

test("the standing of a country, for the command that shows it", async () => {
  await load();
  assert.equal(await did(), "full passed issued");
  const { standings, lacks } = await examStandings(),
    [standing] = standings;
  assert.deepEqual([lacks, standing!.due, standing!.releases.length, standing!.release?.id], [null, { rest: "confirmed" }, 1, standing!.releases[0]!.id]);
  delete process.env.LLM_MODEL;
  const unknown = await examStandings();
  assert.deepEqual([unknown.lacks, unknown.standings[0]!.due, unknown.standings[0]!.releases.length], ["有一步的模型还不能用", null, 1]);
  assert.equal(await did(), "有一步的模型还不能用");
  process.env.LLM_MODEL = "synthetic-model";
});
