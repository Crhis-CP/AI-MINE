// The model side of scripts/policy-exam.ts (TASK-1060): an offline client that asks with production's own request bytes,
// keeps every answer it paid for on disk, and stops before the money runs out. No database, no receipts: nothing here
// touches the site, and an answer bought here is never used by it.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { chatRequestBody, type ModelSpec } from "@amp/backend/providers/llm";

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

/** Tries after a refusal that passes (too many at once, a fault of the provider, a broken line), and the wait before each. */
const WAITS_MS = [2_000, 5_000, 15_000, 40_000];
const PASSING = new Set([408, 425, 429, 500, 502, 503, 504]);
const REFUSED: Record<number, string> = { 401: "钥匙不对或没有放进环境", 402: "账户余额不足", 403: "没有权限" };
const TIMEOUT_MS = 300_000;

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
  sleep?: (ms: number) => Promise<unknown>;
}

export function examClient(options: ClientOptions) {
  const { spec, prices, yuanCap, dir } = options;
  const send = options.fetch ?? fetch;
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
  const kept = (name: string): Kept | null => {
    try {
      return JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8")) as Kept;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };

  /** Before every request that goes out: what is spent, what is on its way and this much more have to stay under the cap. */
  const withinCap = (more: number) => {
    if (spent + reserved + more > yuanCap) throw new ExamStopped(`到了花费上限：已花最多 ${spent.toFixed(2)} 元，上限 ${yuanCap} 元`);
  };

  /** `most` is reserved for one request; one that got lost is booked as spent, and the next one needs that much again. */
  async function buy(name: string, salt: string, body: string, most: number): Promise<unknown> {
    let lost = 0;
    for (const wait of [...WAITS_MS, null]) {
      let why: string;
      withinCap(0);
      try {
        const response = await send(`${options.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const text = await response.text();
        if (response.status === 200) {
          const answer = JSON.parse(text) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
          const { prompt_tokens: input, completion_tokens: output } = answer.usage ?? {};
          const yuan = input === undefined || output === undefined ? most : (input * prices.input + output * prices.output) / 1e6;
          keep(name, { salt, yuan, response: answer });
          bought++;
          return answer;
        }
        // What the provider writes into an error can quote the key, so only its number is passed on.
        if (!PASSING.has(response.status))
          throw new ExamStopped(`模型服务拒绝了请求：HTTP ${response.status}${REFUSED[response.status] ? `，${REFUSED[response.status]}` : ""}`);
        why = `HTTP ${response.status}`;
      } catch (error) {
        if (error instanceof ExamStopped) throw error;
        // The line broke after the request went out: it may have been answered and charged all the same.
        keep(`${name}-lost-${process.pid}-${lost++}`, { salt, yuan: most, response: null });
        why = error instanceof Error ? error.message : String(error);
      }
      if (wait === null) throw new ExamStopped(`模型服务连着 ${WAITS_MS.length + 1} 次没有给出回答：${why}`);
      await sleep(wait);
    }
    throw new ExamStopped("模型服务没有给出回答");
  }

  return {
    /** The provider's response to these words; asked before under the same salt in this directory, the same answer again. */
    async ask(request: Request, salt: string): Promise<unknown> {
      const body = JSON.stringify(chatRequestBody(spec, request));
      const name = sha256(stableJson([options.baseUrl, body, salt]));
      const before = kept(name);
      if (before) return before.response;
      const pending = waiting.get(name);
      if (pending) return pending;
      // The most it can come to: these texts run well over two bytes a token, and no answer is longer than what it is allowed.
      const most = ((Buffer.byteLength(body) / 2) * prices.input + (JSON.parse(body) as { max_tokens: number }).max_tokens * prices.output) / 1e6;
      withinCap(most);
      reserved += most;
      const asking = buy(name, salt, body, most).finally(() => {
        reserved -= most;
        waiting.delete(name);
      });
      waiting.set(name, asking);
      return asking;
    },
    /** Yuan spent in this directory, at the dearest price, and how many answers this run paid for. */
    spent: () => ({ yuan: spent, bought }),
  };
}
