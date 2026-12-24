// DeepSeek's document recognition in place of the network (TASK-1062), for tests that go through the real request, its
// receipt and its storage. The answers have the documented shape (api-docs.deepseek.com/zh-cn/guides/ocr, read
// 2026-12-22); every word in them is made up.
import type { RecognitionMode } from "@amp/backend/providers/deepseek-ocr";

export type RecognitionRequest = { mode: RecognitionMode; bytes: Buffer; fields: string[]; fileName: string; authorization: string | null };
type Answer = (request: RecognitionRequest, count: number) => Response | Promise<Response>;

/** The connection is kept open with line breaks while pages are read, so they stand before what is sent. */
export const sent = (body: unknown, status = 200) =>
  new Response(`\n\n${typeof body === "string" ? body : JSON.stringify(body)}`, { status, headers: { "content-type": "application/json" } });
export const recognition = (mode: RecognitionMode, pages: readonly string[], inputTokens = 800 * pages.length) =>
  sent({
    id: "ocr-synthetic",
    object: "ocr.result",
    created: 1_790_000_000,
    purpose: mode,
    page_count: pages.length,
    pages: pages.map((text, index) => ({ index, text, finish_reason: "stop" })),
    usage: { input_tokens: inputTokens, output_tokens: 100, total_tokens: inputTokens + 100 },
  });
export const failure = (message: string, status = 200) => sent({ error: { message, type: "synthetic", param: null, code: "synthetic" } }, status);

/** Stands in for the provider until `close`; nothing else may reach its host from a test. */
export function recognitionService(first: Answer) {
  process.env.DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";
  process.env.DEEPSEEK_API_KEY = "synthetic-only";
  const network = globalThis.fetch,
    asked: RecognitionRequest[] = [];
  const service = {
    asked,
    answer: first,
    close: () => {
      globalThis.fetch = network;
    },
  };
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "api.deepseek.com") return network(input, init);
    if (url.pathname !== "/v1/tools/ocr" || init?.method !== "POST" || !(init.body instanceof FormData)) throw new Error(`No test may ask ${url}`);
    const file = init.body.get("file") as File;
    const request: RecognitionRequest = {
      mode: init.body.get("purpose") as RecognitionMode,
      bytes: Buffer.from(await file.arrayBuffer()),
      fields: [...init.body.keys()].sort(),
      fileName: file.name,
      authorization: new Headers(init.headers).get("authorization"),
    };
    asked.push(request);
    return service.answer(request, asked.length);
  };
  return service;
}
