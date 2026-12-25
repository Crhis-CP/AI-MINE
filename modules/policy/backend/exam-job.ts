/**
 * The policy exam as the worker sits it (TASK-1061). Outside the provider's peak hours it looks at each paper in use
 * and goes on with what is due: the whole paper, or the weekly check of a few of its originals. A run works for so long
 * and then puts the sitting down; the next one goes through it again from the start and is handed every answer that was
 * bought. Two workers never have the same sitting, and if they did, the receipts would sell each answer only once.
 * What a finished sitting gives or takes is decided in pipeline/exam/releases.ts.
 *
 * It stands outside pipeline/ for the same reason as exam-chain.ts, through which its pages are made.
 */
import { setTimeout as delay } from "node:timers/promises";
import { audit } from "@amp/backend/identity/audit";
import { config } from "@amp/backend/config";
import { modelFor } from "@amp/backend/providers/capabilities";
import { promptVersion } from "@amp/backend/editorial/prompts";
import { shutdownSignal } from "@amp/backend/jobs/queue";
import { newUuid, sha256, stableJson } from "@amp/backend/lib/ids";
import { RuntimeControlPaused, type RuntimeControlSnapshot, RuntimeControlStale, runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { recognitionConfigured } from "@amp/backend/providers/deepseek-ocr";
import { chatJson, markReceiptsCompleted, ModelOutputError } from "@amp/backend/providers/llm";
import { modelConfiguration } from "@amp/backend/providers/model-presets";
import { offPeakWait } from "@amp/backend/providers/peak-hours";
import { ModelContentFiltered } from "@amp/backend/providers/model-fallback";
import {
  BudgetExceededError,
  evaluationAttempts,
  evaluationResponse,
  ProviderRejectedError,
  ReceiptAttemptSupersededError,
  ReceiptBusyError,
  ReceiptUnknownError,
  UsageProtectionError,
} from "@amp/backend/providers/receipts";
import { z } from "zod";
import { answeringModels, type ChainOptions, examinedRecipes } from "./exam-chain.ts";
import { examPorts, type ExamRequest } from "./exam-page.ts";
import {
  beginSitting,
  giveUpSitting,
  keepSitting,
  type PaperInUse,
  papersInUse,
  putDownSitting,
  type SittingRow,
  sittingsOf,
  spotChecks,
  storedOriginal,
  takeUpSitting,
  type UnreadPaper,
} from "./pipeline/exam/books.ts";
import { type Due, dueSitting, sameExaminee, spotDocuments } from "./pipeline/exam/plan.ts";
import { examinedProgram, showingProgram } from "./pipeline/exam/program.ts";
import { type ExamRelease, interpretAgain, projectAgain, settleSitting, standingReleases } from "./pipeline/exam/releases.ts";
import { sit } from "./pipeline/exam/sitting.ts";
import { recogniseFiles, storedRecognitions } from "./pipeline/reading/recognition.ts";
import { policyArchiveEnabled, policyModelStagesEnabled, policyTriageEnforced } from "./pilot.ts";
import { policyPublicationControl } from "./publication/policies-publish.ts";

/** One run of the job; it comes again every ten minutes. */
const WORKS_FOR_MS = 25 * 60_000;
/** Requests on their way at the same time, whatever they are for. */
const AT_ONCE = 4;
const LOOKS_EVERY_MS = 60_000;
/** What one sitting may cost. A whole paper takes five or six yuan; one that comes to this is not going as it should. */
const YUAN_A_SITTING = 20;
/** An answer whose price is not known counts with more than any answer costs. */
const YUAN_UNPRICED = 0.1;
/** Times one request is sent in a run when the provider or its limit per minute turns it away. */
const TRIES = 4;
const ANSWER_MS = 300_000;
const PURPOSE = "policy_exam";
/** The steps whose models a page is made with. The invigilator is the model that checks the site's own interpretations. */
const STEPS = ["policy_triage", "policy_fulltext", "policy_interpret", "policy_verify"] as const;

export interface ExamJobOptions {
  /** How a document becomes the page the questions are put to. */
  ports?: typeof examPorts;
  worksForMs?: number;
  pauseMs?: number;
  /** How often a sitting looks whether it still has its paper, its models and its money. */
  looksEveryMs?: number;
}
/** What a run did, for its record: why nothing was sat, or how each paper stands, and how many documents are brought up to date. */
export type ExamRun = ({ waits: string } | { papers: { country: string; did: string }[] }) & { woken?: Woken };
type Woken = { projected: number; interpreted: number };

/** The sitting is put down, and a later run goes on with it. */
class NotNow extends Error {}
/** The sitting counts for nothing, and the next one starts anew. */
class GivenUp extends Error {}

/** What a request has to wait for, in words for whoever looks at the sitting; null when the program is at fault. */
function waitsFor(error: unknown): string | null {
  if (error instanceof ReceiptUnknownError) return "有一次调用不知道结果，等系统核对";
  if (error instanceof ReceiptBusyError || error instanceof ReceiptAttemptSupersededError) return "同一道题正在别处问";
  if (error instanceof RuntimeControlPaused || error instanceof RuntimeControlStale) return "法规处理的开关刚变过";
  if (error instanceof BudgetExceededError) return `模型用量到了上限（${error.message}）`;
  if (error instanceof ProviderRejectedError) return `模型服务没有接受请求（${error.message.slice(0, 120)}）`;
  return (error as { code?: unknown } | null)?.code === "conflict" ? "模型的配置刚变过" : null;
}
/** Over in a little while: a full minute, or a provider that is out for a moment. */
const passing = (error: unknown) =>
  (error instanceof BudgetExceededError && !(error instanceof UsageProtectionError) && error.retryAfterSeconds <= 60) ||
  (error instanceof ProviderRejectedError && error.retryable);

/** So many at a time; whoever is done hands the place to the next one. */
function places(limit: number) {
  const waiting: (() => void)[] = [];
  let taken = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (taken < limit) taken++;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else taken--;
    }
  };
}

type Routes = { models: Record<(typeof STEPS)[number], string>; configurations: ReadonlySet<string | null>; hash: string };
/** The models the site's steps go to now, named with their settings; null while one of them cannot be asked. */
async function currentRoutes(): Promise<Routes | null> {
  try {
    const steps = [];
    for (const step of STEPS) {
      const model = await modelFor(step);
      steps.push({ step, model, configuration: await modelConfiguration(model) });
    }
    const configurations = new Set(steps.map(({ configuration }) => configuration));
    if (configurations.has(null)) return null;
    return { models: Object.fromEntries(steps.map(({ step, model }) => [step, model])) as Routes["models"], configurations, hash: sha256(stableJson(steps)) };
  } catch (error) {
    if (waitsFor(error) === null) throw error;
    return null;
  }
}

const subjectOf = (sitting: string) => `policy-exam:${sitting}`;
type Attempts = Awaited<ReturnType<typeof evaluationAttempts>>;
const yuanOf = (attempts: Attempts) => attempts.reduce((sum, { yuan }) => sum + (yuan ?? YUAN_UNPRICED), 0);
/** Yuan a sitting has cost so far, without the recognition of files, which is bought once for all sittings. */
export const spent = async (sitting: string): Promise<number> => yuanOf(await evaluationAttempts(PURPOSE, subjectOf(sitting)));
/** Why the answers of a sitting do not examine one set of models; null when they do. */
function notOneExaminee(attempts: Attempts, { configurations }: Routes): string | null {
  const answers = attempts.filter((row) => row.answered);
  if (answers.some((row) => !configurations.has(row.configuration_hash))) return "考到一半换过模型的配置，这一场作废";
  return answeringModels(answers).mixed ? "考到一半，模型服务把同一步换给了另一个版本的模型，这一场作废" : null;
}

type Examinee = { program: string; routes: string };
/** Where a paper stands with one program and its models, and what is due for it. */
async function standingOf(inUse: PaperInUse, examinee: Examinee) {
  const sittings = await sittingsOf(inUse),
    releases = await standingReleases(inUse.paper.country);
  const release = releases.find((row) => row.fingerprint === inUse.paper.fingerprint && sameExaminee(row, examinee)) ?? null;
  return { sittings, releases, release, due: dueSitting({ ...examinee, held: !!inUse.held, sittings, release }, new Date()) };
}
export interface ExamStanding {
  inUse: PaperInUse;
  sittings: SittingRow[];
  /** All that stand for the country, and the one of what is at work now. */
  releases: ExamRelease[];
  release: ExamRelease | null;
  /** Null while nobody can say which models are at work. */
  examinee: Examinee | null;
  due: Due | null;
}
/** What a sitting needs and does not have, in words for whoever looks after it. */
const lacking = async (routes: Routes | null) => (!routes ? "有一步的模型还不能用" : (await recognitionConfigured()) ? null : "文字识别还没有配置");
/** Every paper in use, as it stands with what is at work now, and what keeps all of them from being sat. */
export async function examStandings(): Promise<{ standings: ExamStanding[]; unread: UnreadPaper[]; lacks: string | null }> {
  const { papers, unread } = await papersInUse();
  if (!papers.length) return { standings: [], unread, lacks: null };
  const routes = await currentRoutes(),
    standings: ExamStanding[] = [];
  for (const inUse of papers) {
    const examinee = { program: examinedProgram(), routes: routes?.hash ?? "" },
      standing = await standingOf(inUse, examinee);
    standings.push({ inUse, ...standing, ...(routes ? { examinee } : { examinee: null, due: null }) });
  }
  return { standings, unread, lacks: await lacking(routes) };
}

type Run = { routes: Routes; program: string; control: RuntimeControlSnapshot; until: number; options: ExamJobOptions };
type Taken = { id: string; lease: string; documents: string[]; kind: "full" | "spot" };

/** Asks for one sitting: everything it sends goes through here, and stops here. */
function desk({ id, lease }: Taken, { routes, control, until, options }: Run) {
  const place = places(AT_ONCE),
    open = new Set<Promise<unknown>>();
  let stopped: unknown = null,
    looked = 0;
  /** The first reason stands, and nothing is sent after it. */
  const stop = (error: unknown) => {
    const why = waitsFor(error);
    stopped ??= why === null ? error : new NotNow(why);
    return stopped;
  };
  const goesOn = async () => {
    if (stopped) throw stopped;
    if (Date.now() >= until) throw new NotNow("这一轮的时间用完了");
    if (shutdownSignal.signal.aborted) throw new NotNow("服务在重启");
    if (offPeakWait()) throw new NotNow("到了模型的高峰时段，等半价");
    if (Date.now() - looked < (options.looksEveryMs ?? LOOKS_EVERY_MS)) return;
    looked = Date.now();
    if (!(await keepSitting(id, lease))) throw new NotNow("题卷停用了，或者另一个进程接着考了");
    const attempts = await evaluationAttempts(PURPOSE, subjectOf(id)),
      mixed = notOneExaminee(attempts, routes);
    if (mixed) throw new GivenUp(mixed);
    if (yuanOf(attempts) >= YUAN_A_SITTING) throw new GivenUp(`这一场花到了 ${YUAN_A_SITTING} 元的上限，作废`);
  };
  const atDesk = <T>(work: () => Promise<T>): Promise<T> => {
    const asked = place(async () => {
      try {
        await goesOn();
        return await work();
      } catch (error) {
        throw stop(error);
      }
    });
    open.add(asked);
    const done = () => void open.delete(asked);
    asked.then(done, done);
    return asked;
  };
  const answer = async ({ purpose, prompt, system, user, maxTokens }: ExamRequest, name: string): Promise<unknown> => {
    let receipt: number;
    try {
      const reply = await chatJson({
        model: routes.models[purpose === PURPOSE ? "policy_verify" : (purpose as (typeof STEPS)[number])],
        lane: "policy",
        usagePurpose: "evaluation",
        purpose: PURPOSE,
        subject: subjectOf(id),
        attemptTag: `${id}/${name}`,
        promptVersion: promptVersion(prompt),
        system,
        user,
        maxTokens,
        timeoutMs: ANSWER_MS,
        runtimeControl: control,
        // The words as they came: what they are worth is for the page-maker and the grading to find out.
        schema: z.string(),
        parse: (content) => content,
      });
      receipt = reply.receiptId;
    } catch (error) {
      // An answer that was cut off or refused is an answer: the page-maker does with it what the site does.
      const own = error instanceof ModelOutputError || error instanceof ModelContentFiltered ? error.receiptId : null;
      if (own === null) throw error;
      receipt = own;
    }
    await markReceiptsCompleted([receipt]);
    return evaluationResponse(receipt);
  };
  return {
    stop,
    /** Until everything that is on its way has come back: a paid answer is never left lying. */
    async cleared() {
      while (open.size) await Promise.allSettled([...open]);
    },
    ask: (request: ExamRequest, name: string) =>
      atDesk(async () => {
        for (let tries = 1; ; tries++)
          try {
            return await answer(request, name);
          } catch (error) {
            if (!passing(error) || tries === TRIES) throw error;
            await delay(options.pauseMs ?? 20_000, undefined, { signal: shutdownSignal.signal }).catch(() => {});
            await goesOn();
          }
      }),
    recognise: (async ({ sha256: hash, body }) => {
      const stored = async () => (await storedRecognitions([hash])).get(hash);
      return (
        (await stored()) ??
        atDesk(async () => {
          const { status } = await recogniseFiles([{ hash, body }], { root: shutdownSignal.signal, maxRequests: 2, runtimeControl: control });
          const read = await stored();
          if (!read) throw new NotNow(`有一份扫描件还没识别出来（${status}）`);
          return read;
        })
      );
    }) satisfies ChainOptions["recognise"],
  };
}

/** Whether what an earlier program interpreted can be interpreted again and shown now: nobody has paused that, and no switch is off. */
const canFollow = async () =>
  policyArchiveEnabled() &&
  policyModelStagesEnabled() &&
  policyTriageEnforced() &&
  !(await runtimeControlSnapshot("policy", ["collection"])).paused &&
  !(await policyPublicationControl()).paused;

/** Works on one paper, and says what came of it. */
async function attend(inUse: PaperInUse, run: Run): Promise<string> {
  const { paper } = inUse,
    { program, routes } = run,
    examinee = { program, routes: routes.hash };
  const { sittings, due } = await standingOf(inUse, examinee);
  if ("rest" in due) return due.rest;
  const lease = newUuid();
  let taken: Taken;
  if ("goOn" in due) {
    if (!(await takeUpSitting(due.goOn, lease))) return "另一个进程正在考";
    const { id, kind, documents } = sittings.find((row) => row.id === due.goOn)!;
    taken = { id, lease, kind, documents };
  } else {
    const documents = due.sit === "full" ? paper.documents.map((row) => row.document) : spotDocuments(paper, await spotChecks(paper.fingerprint));
    const id = await beginSitting(inUse, { kind: due.sit, documents, ...examinee }, lease);
    if (!id) return "另一个进程刚开考，或者题卷刚被停用";
    taken = { id, lease, kind: due.sit, documents };
  }
  const { stop, cleared, ask, recognise } = desk(taken, run);
  try {
    const source = { paper, read: storedOriginal, triageEnforced: true, recognise };
    const result = await sit(paper, (run.options.ports ?? examPorts)(source, ask), {
      documents: taken.documents,
      rounds: taken.kind === "spot" ? 1 : undefined,
      concurrency: AT_ONCE,
    });
    if ((await currentRoutes())?.hash !== routes.hash) throw new NotNow("模型的配置刚变过");
    const attempts = await evaluationAttempts(PURPOSE, subjectOf(taken.id)),
      mixed = notOneExaminee(attempts, routes);
    if (mixed) throw new GivenUp(mixed);
    const settled = await settleSitting({
      ...taken,
      ...examinee,
      paper,
      showing: showingProgram(),
      recipes: examinedRecipes(),
      result,
      answered: answeringModels(attempts.filter((row) => row.answered)),
      follows: await canFollow(),
    });
    return `${taken.id} ${taken.kind} ${result.verdict} ${settled}`;
  } catch (error) {
    stop(error);
    await cleared();
    if (error instanceof GivenUp) {
      await giveUpSitting(taken.id, lease, error.message);
      return `${taken.id} ${error.message}`;
    }
    const waits = error instanceof NotNow;
    await putDownSitting(taken.id, lease, waits ? error.message : `出错：${String(error).slice(0, 500)}`);
    if (!waits) throw error;
    return `${taken.id} ${error.message}`;
  }
}

/**
 * Brings documents up to date with the releases that stand: their pages at once, unless a person has stopped the
 * publication; what an earlier program interpreted, while the line may ask its models.
 */
async function bringUpToDate(mayAsk: boolean): Promise<Woken> {
  const recipes = examinedRecipes();
  return {
    projected: (await policyPublicationControl()).paused ? 0 : await projectAgain(recipes),
    interpreted: mayAsk && policyModelStagesEnabled() ? await interpretAgain(recipes) : 0,
  };
}

/** The scheduled job. It obeys the pause of the policy line's processing, not the switches the line itself runs by. */
export async function sitPolicyExams(options: ExamJobOptions = {}): Promise<ExamRun> {
  const { papers, unread } = await papersInUse();
  if (!papers.length && !unread.length) return { waits: "还没有题卷" };
  const control = await runtimeControlSnapshot("policy", ["processing"]);
  const stopped = control.paused ? "法规处理暂停着" : !config.modelCallsEnabled ? "模型调用关着" : offPeakWait() ? "模型的高峰时段，等半价" : null;
  const woken: Woken = { projected: 0, interpreted: 0 },
    follow = async () => {
      const now = await bringUpToDate(stopped === null);
      if (!now.projected && !now.interpreted) return;
      await audit("system:policy-exam", "policy.exam.follow", "policy-exam", "考试过线后把已有的法规跟上", null, now);
      woken.projected += now.projected;
      woken.interpreted += now.interpreted;
    };
  const did: { country: string; did: string }[] = unread.map(({ country, why }) => ({ country, did: why })),
    faults: unknown[] = [];
  await follow();
  const routes = stopped === null ? await currentRoutes() : null,
    waits = stopped ?? (await lacking(routes));
  if (waits === null) {
    const run: Run = { routes: routes!, control, options, program: examinedProgram(), until: Date.now() + (options.worksForMs ?? WORKS_FOR_MS) };
    for (const inUse of papers) {
      if (Date.now() >= run.until || shutdownSignal.signal.aborted) break;
      const { country } = inUse.paper;
      // What goes wrong with one paper is told at the end, and keeps no other from being sat.
      try {
        did.push({ country, did: await attend(inUse, run) });
        await follow();
      } catch (error) {
        faults.push(error);
      }
    }
  }
  if (faults.length) throw faults.length === 1 ? faults[0] : new AggregateError(faults, faults.map(String).join("；"));
  return { ...(waits === null ? { papers: did } : { waits }), ...(woken.projected + woken.interpreted ? { woken } : {}) };
}
