// Scans of an archived original recognised through the real request, its receipt and the stored result (TASK-1062):
// each file is read in both ways and paid for once, whichever document it belongs to; what fails is tried again a few
// times and then told. The provider is a stand-in; every page of text is made up.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, beforeEach, test } from "node:test";
import { config } from "@amp/backend/config";
import { closeDb, sql } from "@amp/backend/db";
import { recognisedPages } from "@amp/backend/providers/deepseek-ocr";
import { acquirePolicyOriginal } from "../modules/policy/backend/domain/acquire.ts";
import { type ExtractionProfile, readingNotices } from "../modules/policy/backend/core/extraction-parse.ts";
import { extractPolicyOriginal } from "../modules/policy/backend/pipeline/reading/extraction.ts";
import { OUTAGES, RECOGNISED_PAGES_PER_DAY, recogniseOriginal } from "../modules/policy/backend/pipeline/reading/recognition.ts";
import { RECOGNITION_MAX_PAGES } from "../modules/policy/backend/pipeline/reading/file.ts";
import { failure, recognition, recognitionService, sent } from "./policy-recognition-fixture.ts";
import { grantDateFixture } from "./source-date-fixture.ts";
import { installUsageProtectionFixture } from "./usage-protection-fixture.ts";

config.modelCallsEnabled = true;
await installUsageProtectionFixture(sql);
const PAGES = [
  "ARTÍCULO 1°.- El canon minero de ejemplo se fija en $ 1.500 por hectárea.",
  "ARTÍCULO 2°.- La presente norma rige desde el 1 de marzo de 2027.",
];
const service = recognitionService((request) => recognition(request.mode, PAGES));
after(async () => {
  service.close();
  await closeDb();
});
beforeEach(() => {
  service.asked.length = 0;
  service.answer = (request) => recognition(request.mode, PAGES);
});

const profile: ExtractionProfile = {
  bodySelector: "article",
  attachmentSelector: "a.annex",
  maxBytes: 100_000,
  maxResources: 10,
  maxPages: 10,
  maxTextBytes: 100_000,
};
const fixture = readFileSync(new URL("./fixtures/policy/scan.pdf", import.meta.url));
/** A scan of its own: the same two pages under another hash. */
const scan = () => Buffer.concat([fixture, Buffer.from(`\n% ${tag()}\n`)]);
/** As much of a Word file as says that it is one; what is in it only the provider sees. */
const wordFile = () => Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.from(`word/document.xml ${tag()}`)]);
/** An archived original: the scan itself, or a page with the scans attached. */
async function original(files: { main?: Buffer; annexes?: Buffer[] }) {
  const sourceId = `recognition-${tag()}`,
    url = `https://source.invalid/${sourceId}`,
    annexes = files.annexes ?? [];
  await sql`INSERT INTO sources(id,name,kind,lane) VALUES(${sourceId},'Synthetic recognition','external','policy')`;
  await grantDateFixture(sourceId, [url]);
  const html = `<article><p>La norma de ejemplo aprueba lo siguiente.</p>${annexes.map((_, i) => `<p><a class="annex" href="/${sourceId}-${i}.pdf">Anexo ${i + 1}</a></p>`).join("")}</article>`;
  const saved = await acquirePolicyOriginal(
    {
      sourceId,
      permissionVersion: 1,
      identity: { jurisdiction: "AR", authority: sourceId, documentType: "decree", documentNumber: null, officialUrl: url },
      versionKey: null,
      language: "es",
      kind: "original",
      officialTitle: "Norma de ejemplo",
      expectedHead: null,
    },
    profile,
    async (target) => {
      const annex = /-(\d+)\.pdf$/u.exec(target),
        body = annex ? annexes[Number(annex[1])]! : (files.main ?? Buffer.from(html));
      const type = annex || files.main ? "application/pdf" : "text/html; charset=utf-8";
      return { url: target, status: 200, headers: new Headers({ "content-type": type }), body, text: () => body.toString() };
    },
  );
  return saved.expressionId;
}
const hoursLater = () => sql`UPDATE policy.file_recognitions SET created_at=created_at-interval '7 hours'`;
const root = new AbortController().signal;
const recognise = (id: string, options: { maxRequests?: number; mainOnly?: boolean } = {}) =>
  recogniseOriginal(id, profile, { root, maxRequests: 10, ...options });

test("a scan is read in both ways, once for every document that has it, and its text goes the way of any other", async () => {
  const file = scan(),
    id = await original({ main: file });
  assert.equal((await extractPolicyOriginal(id, profile)).state, "incomplete");
  assert.deepEqual(await recognise(id, { maxRequests: 1 }), { status: "partial", requests: 1 });
  assert.deepEqual(await recognise(id), { status: "recognised", requests: 1 });
  assert.deepEqual(
    service.asked.map((request) => request.mode),
    ["text_recognition", "rich_layout_recognition"],
  );
  const read = await extractPolicyOriginal(id, profile);
  assert.equal(read.state, "extracted");
  assert.deepEqual(
    read.resources[0]!.nodes.map((node) => [node.page, node.text, node.recognised, node.unsure ?? []]),
    PAGES.map((text, i) => [i + 1, text, true, []]),
  );
  assert.deepEqual(readingNotices(read), ["正文的文字由机器识别，可能有错，请以官方原件为准。"]);
  assert.deepEqual(await recognise(id), { status: "not_required", requests: 0 });

  const other = await original({ annexes: [file] });
  assert.equal((await extractPolicyOriginal(other, profile)).state, "extracted", "another document has the same annex: nothing is paid again");
  assert.equal(service.asked.length, 2);
});

test("before the triage the annexes stay unread", async () => {
  const id = await original({ annexes: [scan()] });
  assert.deepEqual(await recognise(id, { mainOnly: true }), { status: "not_required", requests: 0 });
  assert.equal(service.asked.length, 0);
  assert.equal((await recognise(id)).status, "recognised");
});

test("a file the provider cannot read is asked about once, a time-out three times; the document then goes on without it", async () => {
  service.answer = () => failure("The file is password-protected and cannot be processed. Remove the password and upload it again.", 400);
  const closed = await original({ annexes: [scan()] });
  assert.deepEqual(await recognise(closed), { status: "recognised", requests: 1 });
  assert.deepEqual(readingNotices(await extractPolicyOriginal(closed, profile)), ["附件“Anexo 1”第 1–2 页是扫描件或图片，设有打开密码，读不了。"]);

  service.asked.length = 0;
  service.answer = () => failure("OCR did not finish within 180 seconds");
  const slow = await original({ annexes: [scan()] });
  assert.deepEqual(await recognise(slow), { status: "provider_unavailable", requests: 1 });
  // Not again within hours: a bad hour of the provider's does not use up the tries.
  assert.deepEqual(await recognise(slow), { status: "provider_unavailable", requests: 0 });
  await hoursLater();
  assert.deepEqual(await recognise(slow), { status: "provider_unavailable", requests: 1 });
  await hoursLater();
  assert.deepEqual(await recognise(slow), { status: "recognised", requests: 1 });
  assert.equal(service.asked.length, 3);
  const read = await extractPolicyOriginal(slow, profile);
  assert.equal(read.state, "extracted");
  assert.deepEqual(readingNotices(read), ["附件“Anexo 1”第 1–2 页是扫描件或图片，太长，文字识别没能完成，没有读。"]);
  assert.equal((await recognise(slow)).status, "not_required");
});

test("a refusal in unknown words is not asked for ever, and one stuck file does not keep the others waiting", async () => {
  const strange = scan(),
    good = scan();
  service.answer = (request) => (request.bytes.equals(strange) ? failure("purpose is not valid for this file", 422) : recognition(request.mode, PAGES));
  const id = await original({ annexes: [strange, good] });
  assert.deepEqual(await recognise(id), { status: "provider_unavailable", requests: 3 });
  for (const expected of ["provider_unavailable", "recognised"]) {
    await hoursLater();
    assert.deepEqual(await recognise(id), { status: expected, requests: 1 });
  }
  assert.deepEqual(readingNotices(await extractPolicyOriginal(id, profile)), [
    "附件“Anexo 1”第 1–2 页是扫描件或图片，文字识别服务不收，没有读。",
    "附件“Anexo 2”的文字由机器识别，可能有错，请以官方原件为准。",
  ]);
});

test("one reading alone gives the words, but none of its numbers counts as confirmed", async () => {
  service.answer = (request) =>
    request.mode === "text_recognition" ? recognition(request.mode, PAGES) : failure("Failed to recognize the file: the image could not be decoded");
  const id = await original({ main: scan() });
  assert.equal((await recognise(id)).status, "recognised");
  const [first, second] = (await extractPolicyOriginal(id, profile)).resources[0]!.nodes;
  // The number a clause begins with counts the text and is no quantity.
  assert.deepEqual(first!.unsure, ["1.500"]);
  assert.deepEqual(second!.unsure, ["1", "marzo", "2027"]);
});

test("an answer that broke off holds its file until the payment is settled, and no other file", async () => {
  const broken = scan(),
    good = scan();
  service.answer = (request) => (request.bytes.equals(broken) ? sent('{"object":"ocr.result","page_count":2,') : recognition(request.mode, PAGES));
  const id = await original({ annexes: [broken, good] });
  assert.deepEqual(await recognise(id), { status: "blocked_unknown", requests: 3 });
  // Nothing is sent for it again, and what is not sent uses up no turn.
  assert.deepEqual(await recognise(id, { maxRequests: 1 }), { status: "blocked_unknown", requests: 0 });
  assert.equal(service.asked.length, 3);
  const read = await extractPolicyOriginal(id, profile);
  assert.deepEqual([read.state, read.resources[1]!.waits, read.resources[2]!.state], ["incomplete", true, "extracted"]);
});

/** Runs with a day on whose books so many pages stand. */
async function full(run: (today: (pages: number) => Promise<unknown>) => Promise<void>) {
  const [paid] = await sql`SELECT id,usage FROM receipt_attempts WHERE service='deepseek-ocr' AND status='received' ORDER BY id DESC LIMIT 1`;
  const others = (await recognisedPages()) - Number(paid!.usage.pages);
  try {
    await run(async (pages) => sql`UPDATE receipt_attempts SET usage=${sql.json({ ...paid!.usage, pages: pages - others })} WHERE id=${paid!.id}`);
  } finally {
    await sql`UPDATE receipt_attempts SET usage=${sql.json(paid!.usage)} WHERE id=${paid!.id}`;
  }
}

test("the day's limit counts what a file can have before it is sent; the limit and a pause hold everything", async () => {
  const waiting = await original({ main: scan() });
  await full(async (today) => {
    // One page more than leaves room for the longest file there is.
    await today(RECOGNISED_PAGES_PER_DAY - RECOGNITION_MAX_PAGES + 1);
    assert.deepEqual(await recognise(waiting), { status: "daily_limit", requests: 0 });
  });
  config.modelCallsEnabled = false;
  try {
    assert.equal((await recognise(waiting)).status, "needs_configuration");
  } finally {
    config.modelCallsEnabled = true;
  }
  assert.equal(service.asked.length, 0);
  assert.equal((await recognise(waiting)).status, "recognised");
});

test("two requests at one moment do not both take the last pages of the day", async () => {
  const files = [await original({ main: scan() }), await original({ main: scan() })];
  await full(async (today) => {
    // Neither is answered before both have been asked for.
    service.answer = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return recognition(request.mode, PAGES);
    };
    await today(RECOGNISED_PAGES_PER_DAY - RECOGNITION_MAX_PAGES);
    const both = await Promise.all(files.map((id) => recognise(id, { maxRequests: 1 })));
    assert.deepEqual(both.map(({ status }) => status).sort(), ["daily_limit", "partial"]);
    assert.equal(service.asked.length, 1);
  });
  for (const id of files) assert.equal((await recognise(id)).status, "recognised");
});

test("how long a Word file is shows when it is read: nothing else is sent before", async () => {
  const [word, scanned] = [await original({ main: wordFile() }), await original({ main: scan() })];
  let meanwhile: Awaited<ReturnType<typeof recognise>> | null = null;
  service.answer = async (request, count) => {
    if (count === 1) meanwhile = await recognise(scanned);
    return recognition(request.mode, count === 1 ? Array(RECOGNITION_MAX_PAGES + 1).fill("Texto.") : PAGES, 0);
  };
  const before = await recognisedPages();
  // Longer than a file is looked at page by page, so one reading is all it gets.
  assert.deepEqual(await recognise(word), { status: "recognised", requests: 1 });
  assert.deepEqual(meanwhile, { status: "daily_limit", requests: 0 });
  assert.equal(await recognisedPages(), before + RECOGNITION_MAX_PAGES + 1);
  assert.equal((await recognise(scanned)).status, "recognised");
});

test("a Word file whose answer broke off takes the rest of the day: nobody knows how long it is", async () => {
  service.answer = () => sent('{"object":"ocr.result","page_count":2,');
  const [word, scanned] = [await original({ main: wordFile() }), await original({ main: scan() })];
  assert.equal((await recognise(word)).status, "blocked_unknown");
  service.answer = (request) => recognition(request.mode, PAGES);
  assert.deepEqual(await recognise(scanned), { status: "daily_limit", requests: 0 });
  await sql`UPDATE receipt_attempts SET started_at=started_at-interval '25 hours' WHERE service='deepseek-ocr'`;
  assert.equal((await recognise(scanned)).status, "recognised");
});

test("a file the provider will not read keeps no other one waiting, and is given up after a day in which others were read; two in a row are the provider", async () => {
  const stuck = scan();
  let refusal: Parameters<typeof failure> = ["The service is temporarily unavailable, try again later"];
  service.answer = (request) => (request.bytes.equals(stuck) ? failure(...refusal) : recognition(request.mode, PAGES));
  const id = await original({ annexes: [stuck, scan()] });
  assert.deepEqual(await recognise(id), { status: "provider_unavailable", requests: 3 });
  assert.deepEqual(await recognise(id), { status: "provider_unavailable", requests: 0 });
  const hourLater = () => sql`UPDATE policy.file_recognitions SET created_at=created_at-interval '61 minutes'`;
  // Refusals that are as likely about the account: they say something of the file only where others are read meanwhile.
  const statuses = [401, 402, 403, 404, 408, 409, 429, 451, 500];
  for (let hour = 1; hour < OUTAGES + 5; hour++) {
    await hourLater();
    refusal = ["Not now", statuses[hour % statuses.length]];
    assert.deepEqual(await recognise(id), { status: "provider_unavailable", requests: 1 });
  }
  for (const expected of ["provider_unavailable", "recognised"]) {
    await hourLater();
    assert.equal((await recognise(await original({ main: scan() }))).status, "recognised");
    assert.deepEqual(await recognise(id), { status: expected, requests: 1 });
  }
  assert.deepEqual(readingNotices(await extractPolicyOriginal(id, profile)), [
    "附件“Anexo 1”第 1–2 页是扫描件或图片，文字识别服务一直没能读出来，没有读。",
    "附件“Anexo 2”的文字由机器识别，可能有错，请以官方原件为准。",
  ]);

  service.answer = () => failure("Bad gateway", 502);
  const down = await original({ annexes: [scan(), scan(), scan()] });
  assert.deepEqual(await recognise(down), { status: "provider_unavailable", requests: 2 });
});
