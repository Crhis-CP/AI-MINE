// The web server's use of kept answers (packages/contracts/src/kept-answers.ts): a reader page that a shared cache may
// hold (server.ts, pageCache) is rendered once and given again while nothing public has changed. A page reads no cookie
// and names its own scripts by hash, so it is the same for everyone who opens the address.
import type { ServerResponse } from "node:http";
import { type Answer, keptAnswers } from "@amp/contracts/kept-answers";
import { apiBaseFor } from "./api-target.ts";

/** At most this long, for what the version does not count. */
const SECONDS = 15;

/** What everything public stands at, or null when the API does not say: then every page is rendered anew. */
async function publicVersion(): Promise<string | null> {
  const response = await fetch(`${apiBaseFor()}/api/v3/version`, {
    headers: { accept: "application/json", "x-amp-ssr": "1" },
    signal: AbortSignal.timeout(2_000),
  });
  const { content_version: version } = response.ok ? await response.json() : { content_version: null };
  return typeof version === "string" ? version : null;
}

const ask = keptAnswers({ version: publicVersion, ms: SECONDS * 1000, bytes: 16 * 1024 * 1024 });

/** Answers with the page kept for this address and says so; or notes the page about to be sent, to keep it. */
export async function giveKeptPage(address: string, res: ServerResponse): Promise<boolean> {
  const asked = await ask(address);
  if ("answer" in asked) {
    res.writeHead(200, { ...asked.answer.headers, Age: asked.age });
    res.end(asked.answer.body);
    return true;
  }
  const chunks: Buffer[] = [];
  const [write, end] = [res.write.bind(res), res.end.bind(res)] as Array<(...said: unknown[]) => never>;
  const note = (chunk: unknown) => {
    if (typeof chunk === "string" || chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk as Uint8Array));
  };
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    note(chunk);
    return write!(chunk, ...rest);
  }) as typeof res.write;
  res.end = ((chunk: unknown, ...rest: unknown[]) => {
    note(chunk);
    const { date: _, ...headers } = res.getHeaders() as Answer["headers"];
    const shared = Number(/^public,.*\bs-maxage=(\d+)/.exec(String(headers["cache-control"]))?.[1] ?? 0);
    asked.keep(res.statusCode === 200 && shared >= SECONDS ? { body: Buffer.concat(chunks), headers } : null);
    return end!(chunk, ...rest);
  }) as typeof res.end;
  // The reader left before the page was whole.
  res.once("close", () => asked.keep(null));
  return false;
}
