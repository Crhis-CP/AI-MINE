/**
 * DeepSeek's document recognition (TASK-1062): the words of a PDF, Word or slides file or of a picture, page by page.
 * https://api-docs.deepseek.com/zh-cn/guides/ocr, read 2026-12-22: 1.5 yuan per 1,000 pages recognised, no charge for a
 * recognition that fails or runs out of time, and a charge all the same when the client goes away. It is paid from the
 * account the site's DeepSeek models use, with the same key.
 */
import { z } from "zod";
import { config } from "../config.ts";
import { type Db, sql } from "../db.ts";
import type { RuntimeControlSnapshot } from "../operations/lane-controls.ts";
import { accountKey } from "./account-balance.ts";
import { redactModelSecret } from "./model-vault.ts";
import { isConnectFailure, providerRejection } from "./provider-errors.ts";
import { type CallOutcome, paidRequest, ProviderRejectedError, rejectReceivedResponse } from "./receipts.ts";

const SERVICE = "deepseek-ocr";
const PURPOSE = "policy_ocr";
const ADDRESS = "https://api.deepseek.com/v1/tools/ocr";
/** Millionths of a yuan for one page. */
export const RECOGNITION_PAGE_MICROS = 1_500;
/** The provider gives up after 180 seconds, the upload included; a request that is cut off earlier may still be charged. */
const TIMEOUT_MS = 200_000;

/** `text_recognition` reads the words, taken out of a Word or slides file without pictures; `rich_layout_recognition` reads the printed page. */
export type RecognitionMode = "text_recognition" | "rich_layout_recognition";
/**
 * Why a file will not be recognised, however often it is sent. A time-out, and a refusal in words not known here
 * (`not_accepted`), say so only after several tries.
 */
export type RecognitionRefusal = "protected" | "unreadable" | "too_many_pages" | "too_large" | "timeout" | "not_accepted";
export class RecognitionRefused extends ProviderRejectedError {
  readonly refusal: RecognitionRefusal;
  constructor(message: string, status: number, refusal: RecognitionRefusal) {
    super(message, status, false, "provider_unbilled");
    this.refusal = refusal;
  }
}
/** The provider answered and charged, but not in the form it documents. */
export class RecognitionUnusable extends Error {
  readonly receiptId: number;
  readonly attemptId: string | null;
  constructor(receiptId: number, attemptId: string | null) {
    super("文字识别的返回和官方文档写的格式不符");
    this.receiptId = receiptId;
    this.attemptId = attemptId;
  }
}

const Answer = z
  .object({
    object: z.literal("ocr.result"),
    page_count: z.number().int().nonnegative(),
    pages: z.array(z.object({ index: z.number().int().nonnegative(), text: z.string(), finish_reason: z.string() })),
    usage: z.object({ input_tokens: z.number().int().nonnegative() }).nullish(),
  })
  .refine((answer) => answer.pages.length === answer.page_count && answer.pages.every((page, i) => page.index === i));
export type RecognitionAnswer = {
  /** Only a page that ended with "stop" is whole. */
  pages: { index: number; text: string; finish_reason: string }[];
  /** Zero when the words were taken out of the file and no page of it was looked at; null when the provider does not say. */
  inputTokens: number | null;
};
/** The recognition in a stored or fresh response; null when it is not one. */
export function readAnswer(response: unknown): RecognitionAnswer | null {
  const answer = Answer.safeParse(response);
  return answer.success ? { pages: answer.data.pages, inputTokens: answer.data.usage?.input_tokens ?? null } : null;
}

function refusalOf(message: string): RecognitionRefusal | null {
  if (/password-protected/iu.test(message)) return "protected";
  if (/more than \d+ pages/iu.test(message)) return "too_many_pages";
  if (/file is too large/iu.test(message)) return "too_large";
  if (/did not finish/iu.test(message)) return "timeout";
  return /^Failed to recognize the file/iu.test(message) ? "unreadable" : null;
}
/** What the provider means by these is that this file, as it was sent, is not to its liking. */
const NOT_ACCEPTED = [400, 413, 415, 422];
/** And by this, that nothing is wrong with the file. */
const BAD_HOUR = /temporarily unavailable|try again later/iu;
/** A receipt cannot hold a NUL or half a character, and an answer that was paid for must not be lost over one. */
const storable = (_: string, value: unknown) => (typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value);
const parsed = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text, storable);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** One request, without any record of it: production goes through `recogniseDocument`, the policy exam keeps its own books. */
export async function requestRecognition(file: Uint8Array, mode: RecognitionMode, apiKey: string): Promise<CallOutcome> {
  const form = new FormData();
  form.set("purpose", mode);
  // The provider goes by the content. Its name for the file stays free of anything about us.
  form.set("file", new Blob([Uint8Array.from(file)]), "document");
  const response = await fetch(ADDRESS, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((error: unknown) => {
    throw isConnectFailure(error) ? new ProviderRejectedError(`connect failed: ${String(error)}`, null, true, "connect_before_send") : error;
  });
  const text = redactModelSecret(await response.text(), apiKey),
    answer = parsed(text);
  // While a page is read the connection is kept open with line breaks, so a failure can arrive under status 200.
  const error = answer?.error as { message?: unknown } | undefined;
  if (response.status !== 200 || error) {
    const message = typeof error?.message === "string" ? error.message : text;
    // Under status 200 the work on this very file had begun: what went wrong with it counts as a try, in whatever words.
    const ofTheFile = NOT_ACCEPTED.includes(response.status) || (response.status === 200 && !BAD_HOUR.test(message)),
      refusal = refusalOf(message) ?? (ofTheFile ? "not_accepted" : null);
    if (refusal) throw new RecognitionRefused(`${SERVICE}: ${message.slice(0, 300)}`, response.status, refusal);
    const status = response.status === 200 ? 503 : response.status;
    const failure = providerRejection("deepseek", status, text);
    throw new ProviderRejectedError(failure.message, status, failure.retryable, failure.failureKind);
  }
  if (!answer) throw new Error("文字识别的返回不完整，不知道有没有计费");
  const pages = Number.isSafeInteger(answer.page_count) && Number(answer.page_count) >= 0 ? Number(answer.page_count) : null;
  return {
    response: answer,
    requestId: typeof answer.id === "string" ? answer.id : null,
    usage: { pages, ...(answer.usage && typeof answer.usage === "object" ? (answer.usage as Record<string, unknown>) : {}) },
    // Price and number of pages are both the provider's own.
    cost: pages === null ? null : { amount: ((pages * RECOGNITION_PAGE_MICROS) / 1e6).toFixed(6), currency: "CNY", basis: "actual" },
  };
}

/** Whether the site has a DeepSeek account to pay with. */
export const recognitionConfigured = async () => (await accountKey("deepseek")) !== null;
/** Pages paid for in the last 24 hours. A request that is out, or that nobody knows the end of, counts with the most it can come to. */
export async function recognisedPages(db: Db = sql): Promise<number> {
  const [day] = await db<{ pages: number }[]>`
    SELECT coalesce(sum(CASE a.status WHEN 'failed' THEN 0
        ELSE coalesce((a.usage->>'pages')::int,(r.request->>'pages_at_most')::int) END),0)::int AS pages
    FROM receipt_attempts a JOIN receipts r ON r.id=a.receipt_id
    WHERE a.service=${SERVICE} AND a.origin='live' AND a.started_at>now()-interval '1 day'`;
  return day!.pages;
}

/** Recognises one file in one mode, or hands back what was paid for before: the same bytes are never bought twice. */
export async function recogniseDocument(
  file: { sha256: string; body: Uint8Array },
  mode: RecognitionMode,
  context: {
    /** The document it is read for; none when the policy exam reads one of its own originals. */
    sourceId?: string;
    policyId?: string;
    runtimeControl: RuntimeControlSnapshot;
    /** More pages than this the file is not taken to have; it counts with them, and with their price, while it is out. */
    pagesAtMost: number;
    /** Refuses the request by throwing. Nothing is on the books for it yet, and no other one can get there in the meantime. */
    mayBegin: (db: Db) => Promise<void>;
    /** Checks right before sending that the original, its permission and its processing are still what they were. */
    beforeRequest: () => Promise<void>;
  },
): Promise<RecognitionAnswer & { receiptId: number; attemptId: string | null }> {
  if (!config.modelCallsEnabled) throw new Error("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const apiKey = await accountKey("deepseek");
  if (!apiKey) throw new Error("No DeepSeek account is configured");
  const receipt = await paidRequest(
    {
      service: SERVICE,
      purpose: PURPOSE,
      lane: "policy",
      runtimeControl: context.runtimeControl,
      usageContext: {
        lane: "policy",
        capability: PURPOSE,
        sourceIds: context.sourceId ? [context.sourceId] : [],
        object: context.policyId ? { kind: "policy", id: context.policyId } : null,
      },
      costAtMostMicros: context.pagesAtMost * RECOGNITION_PAGE_MICROS,
      subject: `policy-file:${file.sha256}`,
      identity: { file: file.sha256, mode },
      requestSummary: { mode, bytes: file.body.byteLength, pages_at_most: context.pagesAtMost },
    },
    async () => {
      try {
        await context.beforeRequest();
      } catch {
        throw new ProviderRejectedError("The original, its permission or its processing changed before sending", null, false, "input_changed");
      }
      return requestRecognition(file.body, mode, apiKey);
    },
    context.mayBegin,
  );
  const answer = readAnswer(receipt.response);
  if (!answer) {
    await rejectReceivedResponse(receipt.receiptId, "unusable output: not a recognition", receipt.attemptId);
    throw new RecognitionUnusable(receipt.receiptId, receipt.attemptId);
  }
  return { ...answer, receiptId: receipt.receiptId, attemptId: receipt.attemptId };
}
