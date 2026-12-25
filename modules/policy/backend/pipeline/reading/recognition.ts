/**
 * The recognitions bought for archived files (TASK-1062). A file is sent twice, once in each way the provider reads it,
 * because only a number both readings have is used (agreement.ts). What comes back is stored as it came, by the hash of
 * the file: a better parser never needs a new payment, and an annex that two documents share is paid for once.
 */
import { config } from "@amp/backend/config";
import { type Db, sql } from "@amp/backend/db";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { RuntimeControlPaused, type RuntimeControlSnapshot, RuntimeControlStale, runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import {
  recogniseDocument,
  recognisedPages,
  recognitionConfigured,
  type RecognitionMode,
  RecognitionRefused,
  RecognitionUnusable,
} from "@amp/backend/providers/deepseek-ocr";
import { BudgetExceededError, completeReceipt, ProviderRejectedError, ReceiptBusyError, ReceiptUnknownError } from "@amp/backend/providers/receipts";
import { type ExtractionProfile, validateProfile } from "../../core/extraction-parse.ts";
import { readPolicyOriginal } from "../../core/originals.ts";
import { PolicyRunStaleError, processingControl, withCurrentPolicyOriginal } from "../../core/processing-control.ts";
import { readDocument } from "./document.ts";
import { type Answered, type FileRecognition, fileRecognition, readTwice, RECOGNITION_MAX_PAGES, type Refusal } from "./file.ts";
import { fileKind } from "./kind.ts";
import type { RecognisedPage } from "./recognised.ts";

/** Pages recognised in any 24 hours, counted in both readings: about 3 yuan a day. A file is sent only while the longest one there can be still fits. */
export const RECOGNISED_PAGES_PER_DAY = 2_000;
/**
 * A PDF has been counted, and a picture is one page. How long a Word or slides file is shows only in its first reading:
 * until that is known it counts with the whole day, so that nothing else is sent, and only the last file of a day can
 * go past the limit, by its own length.
 */
export const pagesAtMost = (body: Uint8Array, mode: RecognitionMode) =>
  mode === "text_recognition" && ["word", "slides"].includes(fileKind(body, null)) ? RECOGNISED_PAGES_PER_DAY : RECOGNITION_MAX_PAGES;
class DayIsFull extends Error {}
/** A time-out or an answer in no known form may be the provider's bad hour; after this many tries, hours apart, it is the file. */
export const RECOGNITION_TRIES = 3;
const HOURS_BETWEEN_TRIES = 6;
/**
 * That the provider is out of order or serves nobody (an empty account, too many requests) says nothing of the file. It
 * is the file when it goes on for so many tries, an hour apart, and other files were read around some of them.
 */
export const OUTAGES = 24;

type Row = {
  file: string;
  mode: RecognitionMode;
  attempt: string;
  outcome: "read" | "refused" | "failed";
  reason: Refusal | null;
  pages: RecognisedPage[] | null;
  input_tokens: number | null;
  recent: boolean;
  /** Within an hour of it the provider read something else. */
  at_work: boolean;
};
type Tried = {
  attemptId: string;
  receiptId: number;
  outcome: Row["outcome"];
  reason?: Refusal;
  pages?: RecognisedPage[];
  inputTokens?: number | null;
};
type Known = FileRecognition & { /** Names exactly these readings. */ proof: string };
/** Where one file stands: known, or the way it is to be read next; `later` after a try that failed just now. */
type Standing = { known: Known } | { next: RecognitionMode; later: boolean };

function standing(rows: readonly Row[]): Standing {
  const of = (mode: RecognitionMode): (Answered & { attempt: string }) | null => {
    const own = rows.filter((row) => row.mode === mode),
      outages = own.filter((row) => row.reason === "unavailable"),
      itsOwn = outages.length >= OUTAGES && outages.filter((row) => row.at_work).length >= RECOGNITION_TRIES,
      givenUp = itsOwn || own.length - outages.length >= RECOGNITION_TRIES;
    const final = own.find((row) => row.outcome === "read") ?? own.find((row) => row.outcome === "refused") ?? (givenUp ? own.at(-1) : undefined);
    if (!final) return null;
    return { attempt: final.attempt, ...(final.reason ? { refusal: final.reason } : { pages: final.pages!, inputTokens: final.input_tokens }) };
  };
  const next = (mode: RecognitionMode): Standing => ({ next: mode, later: rows.some((row) => row.mode === mode && row.recent) });
  const plain = of("text_recognition");
  if (!plain) return next("text_recognition");
  if (!readTwice(plain)) return { known: { ...fileRecognition(plain, null), proof: plain.attempt } };
  const layout = of("rich_layout_recognition");
  return layout ? { known: { ...fileRecognition(plain, layout), proof: `${plain.attempt}+${layout.attempt}` } } : next("rich_layout_recognition");
}
async function standings(hashes: readonly string[], db: Db = sql): Promise<Map<string, Standing>> {
  const rows = hashes.length
    ? await db<Row[]>`SELECT tried.file_sha256 AS file,tried.mode,tried.attempt_id AS attempt,tried.outcome,tried.reason,tried.pages,tried.input_tokens,
          tried.created_at>now()-CASE tried.reason WHEN 'unavailable' THEN 1 ELSE ${HOURS_BETWEEN_TRIES}::int END*interval '1 hour' AS recent,
          EXISTS(SELECT 1 FROM policy.file_recognitions other WHERE other.outcome='read'
            AND other.created_at BETWEEN tried.created_at-interval '1 hour' AND tried.created_at+interval '1 hour') AS at_work
        FROM policy.file_recognitions tried
        WHERE tried.file_sha256=ANY(${[...new Set(hashes)]}::text[]) ORDER BY tried.created_at,tried.attempt_id`
    : [];
  return new Map(hashes.map((hash) => [hash, standing(rows.filter((row) => row.file === hash))]));
}

/** What one request gave, or why it gave nothing. */
async function keep(db: Db, file: string, mode: RecognitionMode, tried: Tried): Promise<void> {
  const { attemptId, receiptId, outcome, reason, pages, inputTokens } = tried;
  await db`INSERT INTO policy.file_recognitions(file_sha256,mode,attempt_id,receipt_id,outcome,reason,page_count,pages,input_tokens)
    VALUES(${file},${mode},${attemptId},${receiptId},${outcome},${reason ?? null},${pages?.length ?? 0},${pages ? db.json(pages) : null},${inputTokens ?? null})
    ON CONFLICT DO NOTHING`;
}

/** The finished recognitions of these files, by hash; a file that is not there still has to be recognised or never was. */
export async function storedRecognitions(hashes: readonly string[]): Promise<Map<string, Known>> {
  return new Map([...(await standings(hashes))].flatMap(([hash, at]) => ("known" in at ? [[hash, at.known] as const] : [])));
}
/** Names the exact set of recognitions a reading was made with; empty for a reading without any. */
export const recognitionProof = (known: ReadonlyMap<string, Known>) =>
  known.size ? sha256(stableJson([...known].map(([hash, { proof }]) => [hash, proof]).sort())) : "";

/** What can keep one file waiting while the others go on, the one that takes longest to settle first. */
const HOLDS = ["blocked_unknown", "waiting_receipt", "provider_unavailable"] as const;
export type RecognitionRun = {
  status:
    | "recognised"
    /** More to do; the next turn goes on. */
    | "partial"
    | "not_required"
    | "daily_limit"
    | "paused"
    | "waiting_control"
    | (typeof HOLDS)[number]
    | "needs_configuration"
    | "stale";
  requests: number;
};
/**
 * Has the files recognised that a document waits for, as far as this turn goes. `mainOnly` leaves out the attachments:
 * whether a document is about mining at all is decided from its own text, before anything is paid for its annexes.
 */
export async function recogniseOriginal(
  expressionId: string,
  profile: ExtractionProfile,
  options: { root: AbortSignal; maxRequests: number; mainOnly?: boolean },
): Promise<RecognitionRun> {
  validateProfile(profile);
  const at = (status: RecognitionRun["status"]): RecognitionRun => ({ status, requests: 0 });
  if (!config.modelCallsEnabled || !(await recognitionConfigured())) return at("needs_configuration");
  const snapshot = await readPolicyOriginal(expressionId);
  if (!snapshot) return at("stale");
  const files = snapshot.resources.filter((file) => !options.mainOnly || !file.attachment);
  const known = await storedRecognitions(files.flatMap((file) => file.sha256 ?? []));
  const document = await readDocument(
    { revisionId: snapshot.revisionId, language: snapshot.language, title: snapshot.manifest.officialTitle, resources: files },
    profile,
    (file) => known.get(file.sha256) ?? null,
  );
  const waiting = document.resources.flatMap((resource) => {
    const file = resource.waits ? files.find(({ url }) => url === resource.url) : undefined;
    return file?.sha256 && file.body ? [{ hash: file.sha256, body: file.body }] : [];
  });
  if (!waiting.length) return at("not_required");
  const [control, runtimeControl] = [await processingControl(expressionId), await runtimeControlSnapshot("policy", ["processing"])];
  if (control.paused || runtimeControl.paused) return at("paused");
  const run = { snapshot, expressionId, controlVersion: control.version, runtimeControl };
  return recogniseFiles(waiting, {
    ...options,
    runtimeControl,
    of: { sourceId: snapshot.sourceId, policyId: snapshot.versionId },
    current: () => withCurrentPolicyOriginal(run, async () => {}),
  });
}

/**
 * Sends each file in the ways it is still to be read, within the pages of a day. The policy exam has its own originals
 * read here as well: they belong to no document of the site, so there is nothing that could change before one is sent.
 */
export async function recogniseFiles(
  files: readonly { hash: string; body: Uint8Array }[],
  options: {
    root: AbortSignal;
    maxRequests: number;
    runtimeControl: RuntimeControlSnapshot;
    of?: { sourceId: string; policyId: string };
    /** Throws when a file is no longer what it was, or may no longer be read. */
    current?: () => Promise<void>;
  },
): Promise<RecognitionRun> {
  const { runtimeControl } = options;
  let requests = 0;
  const at = (status: RecognitionRun["status"]): RecognitionRun => ({ status, requests });
  const held = new Set<(typeof HOLDS)[number]>();
  let outages = 0;
  try {
    for (const { hash, body } of files)
      for (;;) {
        const now = (await standings([hash])).get(hash)!;
        if ("known" in now) break;
        if (now.later) {
          held.add("provider_unavailable");
          break;
        }
        if (options.root.aborted) return at("stale");
        if (requests >= options.maxRequests) return at("partial");
        try {
          const { receiptId, attemptId, pages, inputTokens } = await recogniseDocument({ sha256: hash, body }, now.next, {
            ...options.of,
            runtimeControl,
            pagesAtMost: pagesAtMost(body, now.next),
            mayBegin: async (db) => {
              if ((await recognisedPages(db)) + RECOGNITION_MAX_PAGES > RECOGNISED_PAGES_PER_DAY) throw new DayIsFull();
            },
            beforeRequest: async () => {
              await options.current?.();
              requests++;
            },
          });
          outages = 0;
          await sql.begin(async (tx) => {
            await keep(tx, hash, now.next, { attemptId: attemptId ?? `receipt:${receiptId}`, receiptId, outcome: "read", pages, inputTokens });
            await completeReceipt(tx, receiptId);
          });
        } catch (error) {
          // A request for this very file is still open, or nobody knows how it ended. The next file does not wait for that.
          if (error instanceof ReceiptUnknownError || error instanceof ReceiptBusyError) {
            held.add(error instanceof ReceiptUnknownError ? "blocked_unknown" : "waiting_receipt");
            break;
          }
          // Whatever else the provider answers, "too many requests" or "not for legal reasons", may be about this file
          // or about all of them. It waits an hour, and the next file shows which.
          const outage = error instanceof ProviderRejectedError && !(error instanceof RecognitionRefused) && error.status !== null;
          if (!(outage || error instanceof RecognitionRefused || error instanceof RecognitionUnusable)) throw error;
          const { receiptId, attemptId } = error,
            reason = error instanceof RecognitionRefused ? error.refusal : outage ? "unavailable" : "unreadable";
          if (receiptId === null || attemptId === null) throw error;
          // What the provider says of the file itself stands; anything else may be its bad hour, and gets another one.
          const outcome = error instanceof RecognitionRefused && reason !== "timeout" && reason !== "not_accepted" ? "refused" : "failed";
          await keep(sql, hash, now.next, { attemptId, receiptId, outcome, reason });
          // After two in a row it is the provider.
          outages = outage ? outages + 1 : 0;
          if (outages > 1) return at("provider_unavailable");
        }
      }
    return at(HOLDS.find((status) => held.has(status)) ?? "recognised");
  } catch (error) {
    if (error instanceof DayIsFull) return at("daily_limit");
    if (error instanceof RuntimeControlPaused) return at("paused");
    if (error instanceof RuntimeControlStale) return at("waiting_control");
    if (error instanceof PolicyRunStaleError || (error instanceof ProviderRejectedError && error.failureKind === "input_changed")) return at("stale");
    if (error instanceof ProviderRejectedError || error instanceof BudgetExceededError) return at("provider_unavailable");
    throw error;
  }
}
