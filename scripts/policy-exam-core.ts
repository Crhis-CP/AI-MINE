// The model side of scripts/policy-exam.ts (TASK-1060): an offline client that asks with production's own request bytes,
// keeps every answer and every recognition of a file it paid for on disk, and stops before the money runs out. No
// database, no receipts: nothing here touches the site, and what is bought here is never used by it.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { readAnswer, RECOGNITION_PAGE_MICROS, type RecognitionMode, RecognitionRefused, requestRecognition } from "@amp/backend/providers/deepseek-ocr";
import { chatRequestBody } from "@amp/backend/providers/llm";
import type { ModelSpec } from "@amp/backend/providers/model-presets";
import { ProviderRejectedError } from "@amp/backend/providers/receipts";
import { type Paper, type PaperText, readPaper } from "../modules/policy/backend/pipeline/exam/paper.ts";
import { recordedRows } from "../modules/policy/backend/pipeline/exam/report.ts";
import type { Sitting } from "../modules/policy/backend/pipeline/exam/sitting.ts";
import { type Answered, type FileRecognition, fileRecognition, readTwice, RECOGNITION_MAX_PAGES } from "../modules/policy/backend/pipeline/reading/file.ts";
import { pagesAtMost, RECOGNITION_TRIES } from "../modules/policy/backend/pipeline/reading/recognition.ts";

/** A paper as it lies in its own directory of the private repository, its files read as text. */
export function openPaper(dir: string): { paper: Paper; content: PaperText; read: (file: { path: string }) => Buffer | null } {
  const text = (name: string) => readFileSync(path.join(dir, name), "utf8");
  const labels = readdirSync(dir).flatMap((name) => {
    const judge = /^labels\.([a-z0-9-]+)\.jsonl$/.exec(name)?.[1];
    return judge ? [[judge, text(name)] as const] : [];
  });
  const content = { set: text("set.json"), documents: text("documents.jsonl"), items: text("items.jsonl"), labels: Object.fromEntries(labels) };
  return {
    paper: readPaper(content),
    content,
    read: (file) => {
      try {
        return readFileSync(path.join(dir, file.path));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
  };
}
/** The report of a sitting on the screen, or with its answers in a directory of the private repository. */
export function writeReport(report: string, sitting: Sitting, out: string | undefined): void {
  if (!out) return void process.stdout.write(report);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "report.md"), report, { mode: 0o600 });
  for (const round of sitting.rounds) writeFileSync(path.join(out, `answers-r${round.round}.jsonl`), recordedRows(round), { mode: 0o600 });
  console.log(`${report.split("\n").slice(0, 3).join("\n")}\n报告和作答在 ${out}`);
}

/** Yuan per million tokens at the hours the provider charges double, a prompt it has not seen before. */
export interface Prices {
  input: number;
  output: number;
}
export interface Request {
  system: string;
  user: string;
  maxTokens: number;
}
/** Nothing was decided: the money is used up, the provider refuses, or the network is gone. The same command goes on from here. */
export class ExamStopped extends Error {}

/** What is on disk for one answer. */
interface Kept {
  salt: string;
  yuan: number;
  response: unknown;
}
/** The provider did not answer and charged nothing; the same request may pass a little later. */
class Passing extends Error {}

/** Tries after a refusal that passes (too many at once, a fault of the provider, a broken line), and the wait before each. */
const WAITS_MS = [2_000, 5_000, 15_000, 40_000];
const PASSING = new Set([408, 425, 429, 500, 502, 503, 504]);
const REFUSED: Record<number, string> = { 401: "钥匙不对或没有放进环境", 402: "账户余额不足", 403: "没有权限" };
const TIMEOUT_MS = 300_000;
/** What the provider writes into an error can quote the key, so only its number is passed on. */
function refusedWith(status: number | null): Error {
  if (status === null || PASSING.has(status)) return new Passing(status === null ? "连不上" : `HTTP ${status}`);
  return new ExamStopped(`模型服务拒绝了请求：HTTP ${status}${REFUSED[status] ? `，${REFUSED[status]}` : ""}`);
}

function readKept(dir: string, name: string): Kept | null {
  try {
    return JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8")) as Kept;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
const recognitionName = (hash: string, mode: RecognitionMode) => `recognition-${hash}-${mode}`;
/** One stored recognition: the provider's own response, or why there is none. */
const answered = (response: unknown): Answered => {
  const refusal = (response as { refusal?: Extract<Answered, { refusal: unknown }>["refusal"] }).refusal;
  return refusal ? { refusal } : (readAnswer(response) ?? { refusal: "unreadable" });
};
/** A file's recognition as an earlier sitting bought it into this directory; null when it is not complete. */
export function keptRecognition(dir: string, hash: string): FileRecognition | null {
  const of = (mode: RecognitionMode) => {
    const kept = readKept(dir, recognitionName(hash, mode));
    return kept && answered(kept.response);
  };
  const plain = of("text_recognition"),
    layout = of("rich_layout_recognition");
  return plain && (layout || !readTwice(plain)) ? fileRecognition(plain, layout) : null;
}

export interface ClientOptions {
  spec: Pick<ModelSpec, "key" | "model" | "jsonMode" | "extra">;
  baseUrl: string;
  apiKey: string;
  prices: Prices;
  /** The most this directory's answers may have cost in all, whichever runs bought them. */
  yuanCap: number;
  /** Where the answers are kept: outside every repository. */
  dir: string;
  fetch?: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
  ) => Promise<{ status: number; text(): Promise<string> }>;
  recognise?: typeof requestRecognition;
  sleep?: (ms: number) => Promise<unknown>;
}

export function examClient(options: ClientOptions) {
  const { spec, prices, yuanCap, dir } = options;
  const send = options.fetch ?? fetch,
    recognition = options.recognise ?? requestRecognition;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let spent = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .reduce((sum, name) => sum + (JSON.parse(readFileSync(path.join(dir, name), "utf8")) as Kept).yuan, 0);
  let reserved = 0;
  let bought = 0;
  const waiting = new Map<string, Promise<unknown>>();

  const keep = (name: string, value: Kept) => {
    const file = path.join(dir, `${name}.json`);
    writeFileSync(`${file}.part`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.part`, file);
    spent += value.yuan;
  };
  type Bought = { response: unknown; yuan: number };
  /** Before every request that goes out: what is spent, what is on its way and this much more have to stay under the cap. */
  const withinCap = (more: number) => {
    if (spent + reserved + more > yuanCap) throw new ExamStopped(`到了花费上限：已花最多 ${spent.toFixed(2)} 元，上限 ${yuanCap} 元`);
  };

  /** `most` is reserved for one request; one that got lost is booked as spent, and the next one needs that much again. */
  async function buy(name: string, salt: string, most: number, request: () => Promise<Bought>): Promise<unknown> {
    let lost = 0;
    for (const wait of [...WAITS_MS, null]) {
      let why: string;
      withinCap(0);
      try {
        const { response, yuan } = await request();
        keep(name, { salt, yuan, response });
        bought++;
        return response;
      } catch (error) {
        if (error instanceof ExamStopped) throw error;
        // The line broke after the request went out: it may have been answered and charged all the same.
        if (!(error instanceof Passing)) keep(`${name}-lost-${process.pid}-${lost++}`, { salt, yuan: most, response: null });
        why = error instanceof Error ? error.message : String(error);
      }
      if (wait === null) throw new ExamStopped(`模型服务连着 ${WAITS_MS.length + 1} 次没有给出回答：${why}`);
      await sleep(wait);
    }
    throw new ExamStopped("模型服务没有给出回答");
  }
  /** `most` is the dearest it can come to: what does not fit under the cap any more is not sent. */
  async function once(name: string, salt: string, most: number, request: () => Promise<Bought>): Promise<unknown> {
    const before = readKept(dir, name);
    if (before) return before.response;
    const pending = waiting.get(name);
    if (pending) return pending;
    withinCap(most);
    reserved += most;
    const asking = buy(name, salt, most, request).finally(() => {
      reserved -= most;
      waiting.delete(name);
    });
    waiting.set(name, asking);
    return asking;
  }
  /** Of files whose number of pages only the provider can tell, one is out at a time: each needs room for a long one. */
  let unmeasured: Promise<unknown> = Promise.resolve();
  async function recogniseAs(mode: RecognitionMode, file: { sha256: string; body: Uint8Array }): Promise<Answered> {
    const pages = pagesAtMost(file.body, mode),
      most = (pages * RECOGNITION_PAGE_MICROS) / 1e6;
    let failures = 0;
    const ask = () =>
      once(recognitionName(file.sha256, mode), mode, most, async () => {
        try {
          const { response, cost } = await recognition(file.body, mode, options.apiKey);
          return { response, yuan: cost ? Number(cost.amount) : most };
        } catch (error) {
          if (error instanceof RecognitionRefused) {
            if (["timeout", "not_accepted"].includes(error.refusal) && ++failures < RECOGNITION_TRIES) throw new Passing("识别没有完成");
            return { response: { refusal: error.refusal }, yuan: 0 };
          }
          throw error instanceof ProviderRejectedError ? refusedWith(error.status) : error;
        }
      });
    if (pages <= RECOGNITION_MAX_PAGES) return answered(await ask());
    const turn = unmeasured.then(ask);
    unmeasured = turn.catch(() => {});
    return answered(await turn);
  }

  return {
    /** The provider's response to these words; asked before under the same salt in this directory, the same answer again. */
    async ask(request: Request, salt: string): Promise<unknown> {
      const body = JSON.stringify(chatRequestBody(spec, request));
      // These texts run well over two bytes a token, and no answer is longer than what it is allowed.
      const most = ((Buffer.byteLength(body) / 2) * prices.input + (JSON.parse(body) as { max_tokens: number }).max_tokens * prices.output) / 1e6;
      return once(sha256(stableJson([options.baseUrl, body, salt])), salt, most, async () => {
        const response = await send(`${options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const text = await response.text();
        if (response.status !== 200) throw refusedWith(response.status);
        const answer = JSON.parse(text) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
        const { prompt_tokens: input, completion_tokens: output } = answer.usage ?? {};
        return { response: answer, yuan: input === undefined || output === undefined ? most : (input * prices.input + output * prices.output) / 1e6 };
      });
    },
    /** A file's two recognitions, each bought once for all rounds: the page of a scan does not change between them. */
    async recognise(file: { sha256: string; body: Uint8Array }): Promise<FileRecognition> {
      const plain = await recogniseAs("text_recognition", file);
      return fileRecognition(plain, readTwice(plain) ? await recogniseAs("rich_layout_recognition", file) : null);
    },
    /** Yuan spent in this directory, at the dearest price, and how many answers this run paid for. */
    spent: () => ({ yuan: spent, bought }),
  };
}
