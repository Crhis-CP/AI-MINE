// Document recognition as a paid request (TASK-1062): what is sent, what is booked, and which failures may be tried
// again. The provider is a stand-in that answers in its documented shape; no network, no key.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { config } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { sha256 } from "@amp/backend/lib/ids";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { modelSpendDays } from "@amp/backend/providers/account-balance";
import { recogniseDocument, recognisedPages, type RecognitionMode, RecognitionRefused, RecognitionUnusable } from "@amp/backend/providers/deepseek-ocr";
import { completeReceipt, paidRequest, ProviderRejectedError, ReceiptUnknownError } from "@amp/backend/providers/receipts";
import { evaluateUsageProtection } from "../packages/backend/src/providers/usage-protection.ts";
import { joinReadings } from "../modules/policy/backend/pipeline/reading/agreement.ts";
import { failure, recognition, recognitionService, sent } from "./policy-recognition-fixture.ts";
import { installUsageProtectionFixture } from "./usage-protection-fixture.ts";

config.modelCallsEnabled = true;
await installUsageProtectionFixture(sql);
const service = recognitionService((request) => recognition(request.mode, ["Primera página", "Segunda página"]));
after(async () => {
  service.close();
  await closeDb();
});

let sourceId: string;
beforeEach(async () => {
  service.asked.length = 0;
  service.answer = (request) => recognition(request.mode, ["Primera página", "Segunda página"]);
  // An open request holds back other paid work on the same source, so each test has its own.
  sourceId = `ocr-${tag()}`;
  await sql`INSERT INTO sources(id,name,kind,lane) VALUES(${sourceId},'Synthetic recognition','external','policy')`;
});
const file = (words = tag()) => ({ sha256: sha256(words), body: Buffer.from(words) });
async function recognise(document: ReturnType<typeof file>, mode: RecognitionMode = "text_recognition", beforeRequest = async () => {}) {
  return recogniseDocument(document, mode, {
    sourceId,
    policyId: "pver_synthetic",
    runtimeControl: await runtimeControlSnapshot("policy", ["processing"]),
    pagesAtMost: 200,
    mayBegin: async () => {},
    beforeRequest,
  });
}
const booked = (document: ReturnType<typeof file>) =>
  sql<{ status: string; attempt: string; cost: string | null; currency: string | null; basis: string | null; failure: string | null }[]>`
    SELECT r.status,a.status AS attempt,a.cost::text,a.currency,a.cost_basis AS basis,a.failure_kind AS failure FROM receipts r JOIN receipt_attempts a ON a.receipt_id=r.id
    WHERE r.subject=${`policy-file:${document.sha256}`} ORDER BY a.id`.then((rows) => rows.map((row) => ({ ...row })));

test("a file goes out with nothing about us, is booked at the provider's own price and never bought twice", async () => {
  const document = file("scan bytes");
  const answer = await recognise(document);
  assert.deepEqual(answer.pages, [
    { index: 0, text: "Primera página", finish_reason: "stop" },
    { index: 1, text: "Segunda página", finish_reason: "stop" },
  ]);
  assert.equal(answer.inputTokens, 1600);
  assert.deepEqual(service.asked, [
    { mode: "text_recognition", bytes: document.body, fields: ["file", "purpose"], fileName: "document", authorization: "Bearer synthetic-only" },
  ]);
  const [row] = await booked(document);
  assert.deepEqual({ cost: Number(row!.cost), currency: row!.currency, basis: row!.basis }, { cost: 0.003, currency: "CNY", basis: "actual" });
  const [usage] = await sql`SELECT lane,capability,source_ids FROM ai.usage_attempts WHERE attempt_id=${answer.attemptId}::bigint`;
  assert.deepEqual(
    { lane: usage!.lane, capability: usage!.capability, sources: usage!.source_ids },
    { lane: "policy", capability: "policy_ocr", sources: [sourceId] },
  );
  await sql.begin((tx) => completeReceipt(tx, answer.receiptId));
  const [today] = await modelSpendDays("deepseek", 1);
  assert.deepEqual([today!.ledger.calls, today!.ledger.spent], [1, 0], "what the models' account pays for besides models is in its books");

  assert.deepEqual((await recognise(document)).pages, answer.pages);
  assert.equal(service.asked.length, 1, "the same bytes in the same way are handed back");
  await recognise(document, "rich_layout_recognition");
  assert.equal(service.asked.length, 2, "the other way of reading them is a purchase of its own");
});

test("what no repetition can change is told apart from a bad hour; neither is charged", async () => {
  for (const [message, status, refusal] of [
    ["The file is password-protected and cannot be processed. Remove the password and upload it again.", 400, "protected"],
    ["Failed to recognize the file: the document has more than 1000 pages", 200, "too_many_pages"],
    ["file is too large: max 100 MiB", 413, "too_large"],
    ["Failed to recognize the file: the file format is not supported", 200, "unreadable"],
    ["OCR did not finish within 180 seconds", 200, "timeout"],
    ["purpose is not valid for this file", 422, "not_accepted"],
    // The work on it had begun when this came, in words the guide does not have: it counts as a try of this file.
    ["Internal error while rendering page 3", 200, "not_accepted"],
  ] as const) {
    service.answer = () => failure(message, status);
    const document = file();
    await assert.rejects(recognise(document), (error) => error instanceof RecognitionRefused && error.refusal === refusal, message);
    assert.deepEqual(
      (await booked(document)).map(({ attempt, cost, failure: kind }) => ({ attempt, cost: Number(cost ?? 0), kind })),
      [{ attempt: "failed", cost: 0, kind: "provider_unbilled" }],
    );
  }
  for (const [message, status, retryable] of [
    ["The OCR service is temporarily unavailable. Please try again later.", 200, true],
    ["Too many requests", 429, true],
    ["Insufficient Balance", 402, false],
  ] as const) {
    service.answer = () => failure(message, status);
    await assert.rejects(
      recognise(file()),
      (error) => error instanceof ProviderRejectedError && !(error instanceof RecognitionRefused) && error.retryable === retryable,
      message,
    );
  }
});

test("an answer in no known form is booked and asked for again; one that broke off leaves its payment open", async () => {
  service.answer = () => sent({ object: "ocr.result", page_count: 3, pages: [{ index: 0, text: "one", finish_reason: "stop" }] });
  const strange = file();
  await assert.rejects(recognise(strange), RecognitionUnusable);
  assert.equal(Number((await booked(strange))[0]!.cost), 0.0045);
  service.answer = (request) => recognition(request.mode, ["una", "dos", "tres"]);
  assert.equal((await recognise(strange)).pages.length, 3);

  const pages = await recognisedPages();
  service.answer = () => sent('{"object":"ocr.result","page_count":2,"pages":[');
  const broken = file();
  await assert.rejects(recognise(broken));
  assert.equal((await booked(broken))[0]!.attempt, "unknown");
  const before = service.asked.length;
  await assert.rejects(recognise(broken), ReceiptUnknownError);
  assert.equal(service.asked.length, before, "nothing is paid again before the open payment is settled");

  // The open payment counts with the most it can be, in the books and in the pages of the day, and holds back nothing else.
  assert.equal((await recognisedPages()) - pages, 200);
  const [open] =
    await sql`SELECT u.state,u.reserved_micros::int AS micros FROM ai.usage_attempts u JOIN receipts r ON r.id=u.receipt_id WHERE r.subject=${`policy-file:${broken.sha256}`}`;
  assert.deepEqual({ ...open }, { state: "unknown", micros: 300_000 });
  assert.deepEqual((await evaluateUsageProtection()).missing, []);
  const policy = {
    lane: "policy" as const,
    category: "policy_interpret" as const,
    sourceIds: [sourceId],
    manifestHash: broken.sha256,
    inputFingerprint: broken.sha256,
    permissionVersions: { [sourceId]: 1 },
    manifest: {},
  };
  const other = await paidRequest({ service: "synthetic", purpose: "policy_interpret", identity: { broken: broken.sha256 }, policy }, async () => ({
    response: { ok: true },
    requestId: null,
    usage: null,
    cost: { amount: 0, currency: "CNY", basis: "actual" },
  }));
  assert.deepEqual(other.response, { ok: true });
});

test("an answer with a sign no receipt can hold is kept, and a page that did not end by itself is not whole", async () => {
  service.answer = (request) =>
    sent({
      id: "ocr-synthetic",
      object: "ocr.result",
      purpose: request.mode,
      page_count: 2,
      pages: [
        { index: 0, text: "uno\0 \ud83d dos", finish_reason: "stop" },
        { index: 1, text: "tres", finish_reason: "repetition" },
      ],
      usage: { input_tokens: 1600 },
    });
  const { pages } = await recognise(file());
  assert.deepEqual(pages, [
    { index: 0, text: "uno \ufffd dos", finish_reason: "stop" },
    { index: 1, text: "tres", finish_reason: "repetition" },
  ]);
  assert.deepEqual(
    joinReadings(pages, pages).unread.map(({ page, why }) => [page, why]),
    [[2, "cut_off"]],
  );
});

test("nothing leaves when the original changed, the connection cannot be made or model calls are off", async () => {
  await assert.rejects(
    recognise(file(), "text_recognition", async () => {
      throw new Error("changed");
    }),
    (error) => error instanceof ProviderRejectedError && error.failureKind === "input_changed",
  );
  assert.equal(service.asked.length, 0);
  service.answer = () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  };
  const document = file();
  await assert.rejects(recognise(document), (error) => error instanceof ProviderRejectedError && error.failureKind === "connect_before_send");
  assert.equal((await booked(document))[0]!.attempt, "failed");
  config.modelCallsEnabled = false;
  try {
    const before = service.asked.length;
    await assert.rejects(recognise(file()), /disabled/);
    assert.equal(service.asked.length, before);
  } finally {
    config.modelCallsEnabled = true;
  }
});
