// 附件和图片跟着正文一起取 (TASK-1063): the files a page lists are fetched with it; one that nobody can fetch is waited
// for and then named; what a source learns later about its files reaches the documents archived before.
import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { load } from "cheerio";
import { closeDb, sql } from "@amp/backend/db";
import type { GuardedFetchOptions } from "@amp/backend/lib/http-fetch";
import { annexLinks } from "../modules/policy/backend/core/annex-links.ts";
import { type ExtractionProfile, readingNotices } from "../modules/policy/backend/core/extraction-parse.ts";
import { readPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import {
  advancePolicyMaterial,
  type PolicyAutomationPorts,
  policyWorkflowFailed,
  type PublishResult,
  readPolicyWorkflow,
} from "../modules/policy/backend/domain/automation.ts";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { extractPolicyOriginal } from "../modules/policy/backend/pipeline/reading/extraction.ts";
import { fixture } from "./policy-automation-fixture.ts";

after(closeDb);

const PDF = readFileSync(new URL("./fixtures/policy/text.pdf", import.meta.url));
const DAY = 86_400_000;
/** A string is a web page. */
type Answer = Buffer | number | string;

/** The fixture's page with `links` at the end of its text; `answers` are its files, by path, a posted form's fields as the query. */
async function document(links: string, settings: { extraction?: Partial<ExtractionProfile>; config?: object; foundDaysAgo?: number } = {}) {
  const f = await fixture(),
    answers: Record<string, Answer> = {},
    asked: string[] = [];
  let extraction: ExtractionProfile = f.profile.extraction,
    served = 0;
  const configure = async (changes: Partial<ExtractionProfile>) => {
    extraction = { ...extraction, ...changes };
    const policyProfile = { ...f.profile, recheckMinutes: 10_080, extraction };
    await sql`UPDATE sources SET config=${sql.json({ ...settings.config, policyProfile } as never)} WHERE id=${f.sourceId}`;
  };
  const found = async (daysAgo: number) => {
    await sql`UPDATE articles SET discovered_at=${new Date(Date.now() - daysAgo * DAY)} WHERE id=${f.materialId}`;
  };
  /** Everything archived of it so far was archived so many days earlier. */
  const earlier = async (days: number) => {
    await sql`UPDATE policy.document_revisions SET recorded_at=recorded_at-${days}*interval '1 day' WHERE source_id=${f.sourceId}`;
  };
  await configure(settings.extraction ?? {});
  await found(settings.foundDaysAgo ?? 0);
  const get = async (address: string, options: GuardedFetchOptions = {}) => {
    const { pathname } = new URL(address),
      path = options.method === "POST" ? `${pathname}?${options.body}` : pathname,
      answer = answers[address === f.url ? "/" : path];
    asked.push(address === f.url ? "/" : path);
    if (address === f.url && answer === undefined) {
      const page = await f.get(address),
        // The office stamps its pages anew each time; nothing of that is the document.
        body = Buffer.from(page.body.toString().replace("</article>", `${links}</article><footer>${++served}</footer>`));
      return { ...page, body, text: () => body.toString() };
    }
    const body = Buffer.from(typeof answer === "number" || !answer ? "no such file" : answer);
    const type = typeof answer === "string" ? "text/html" : body.subarray(0, 1).toString() === "{" ? "application/json" : "application/pdf";
    return {
      status: typeof answer === "number" ? answer : answer ? 200 : 404,
      url: address,
      headers: new Headers({ "content-type": type }),
      body,
      text: () => body.toString(),
    };
  };
  return {
    ...f,
    answers,
    asked,
    configure,
    found,
    earlier,
    get,
    capture: async () => {
      asked.length = 0;
      const result = await capturePolicyMaterial(f.sourceId, f.materialId, get);
      if (result.status !== "captured") assert.fail(result.status);
      return result;
    },
    read: (expressionId: string) => extractPolicyOriginal(expressionId, extraction),
  };
}
const archived = async (expressionId: string) => (await readPolicyOriginal(expressionId))!.resources;

test("a file nobody can fetch holds the document for three days; then it goes on without it and names it, until it arrives", async () => {
  const f = await document('<a class="attachment" href="/annex.pdf">Annex I</a>', { foundDaysAgo: 200 });
  f.answers["/annex.pdf"] = 500;
  const first = await f.capture();
  assert.equal((await f.read(first.expressionId)).state, "incomplete", "the days count from the first try, however long the document has been known");
  assert.equal((await f.capture()).revisionId, first.revisionId);
  assert.deepEqual(f.asked, ["/", "/annex.pdf"], "asked for once a visit");

  await f.earlier(4);
  const without = await f.capture(),
    reading = await f.read(without.expressionId);
  assert.notEqual(without.revisionId, first.revisionId);
  assert.equal(reading.state, "extracted");
  assert.deepEqual(readingNotices(reading), ["附件“Annex I”没有取到，没有读。"]);
  assert.equal((await f.capture()).revisionId, without.revisionId, "still missing is nothing new");

  f.answers["/annex.pdf"] = PDF;
  const whole = await f.capture(),
    all = await f.read(whole.expressionId);
  assert.deepEqual(readingNotices(all), []);
  assert.equal(all.resources[1]!.title, "Annex I");
  assert.ok(all.resources[1]!.nodes.length);
  const [page, annex] = await archived(whole.expressionId);
  assert.deepEqual(annex!.body, PDF);
  assert.deepEqual(page!.body, (await sql`SELECT body FROM policy.original_resources WHERE revision_id=${first.revisionId} AND ordinal=0`)[0]!.body);

  // Had once and missing again, for a page that has changed: a new wait.
  await f.earlier(4);
  f.setText("Permit applies at 20 kg.");
  f.answers["/annex.pdf"] = 500;
  assert.equal((await f.read((await f.capture()).expressionId)).state, "incomplete");
});

test("nothing waits for a file over the limit; a picture linked over http is asked for over https", async () => {
  const f = await document('<a class="attachment" href="/annex.pdf">Annex I</a><img src="http://source.invalid/plan.png">', {
    extraction: { maxBytes: 100_000 },
  });
  f.answers["/annex.pdf"] = Buffer.alloc(100_001, "x");
  f.answers["/plan.png"] = 404;
  const saved = await f.capture(),
    [, annex, picture] = await archived(saved.expressionId);
  assert.deepEqual([annex!.state, annex!.required, picture!.url], ["blocked_capacity", false, "https://source.invalid/plan.png"]);
  // The picture is there at last, after the document has gone on without it.
  await f.earlier(4);
  await f.capture();
  f.answers["/plan.png"] = PDF;
  const late = await f.capture(),
    reading = await f.read(late.expressionId);
  assert.deepEqual([reading.state, readingNotices(reading)[0]], ["extracted", "附件“Annex I”文件太大，没有取回，也没有读。"]);
  assert.equal((await f.capture()).revisionId, late.revisionId, "and nothing about it is new the next time");
});

test("the workflow asks daily for a missing file, and every few hours for a page that was never had", async () => {
  const f = await document('<a class="attachment" href="/annex.pdf">Annex I</a>'),
    root = new AbortController().signal,
    ports: PolicyAutomationPorts = {
      publish: async () => published,
      capture: async (sourceId, materialId) => {
        if (refused) throw new Error("crawl_http_403");
        return capturePolicyMaterial(sourceId, materialId, f.get);
      },
      triage: {
        needed: async () => false,
        run: async () => ({ status: "not_needed", triage: null, requestsAttempted: 0 }),
        wantsComplete: async () => complete,
      },
    },
    job = { lane: "policy" as const, sourceId: f.sourceId, materialId: f.materialId };
  let published: PublishResult = { status: "pending", reason: "stale" },
    complete = true,
    refused = false;
  await sql`INSERT INTO policy.material_workflows(source_id,material_id,material_revision) VALUES(${f.sourceId},${f.materialId},1)`;
  /** One turn of the worker at the document's present stage: what it comes to, and the hours until the next. */
  const turn = async () => {
    const { stage } = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
    await advancePolicyMaterial(job, stage, ports, { root, collectionEnabled: true }).catch(() => policyWorkflowFailed(job, stage));
    const { status, next_check_at } = (await readPolicyWorkflow(f.sourceId, f.materialId))!;
    return [status, Math.round(Math.max(0, next_check_at.getTime() - Date.now()) / 3_600_000)];
  };
  f.answers["/"] = 500;
  assert.deepEqual(await turn(), ["metadata_unavailable", 6]);
  delete f.answers["/"];
  assert.deepEqual(await turn(), ["pending", 0]);
  assert.deepEqual(await turn(), ["incomplete", 24]);
  assert.deepEqual(await turn(), ["incomplete", 24]);
  f.answers["/"] = 500;
  assert.deepEqual(await turn(), ["metadata_unavailable", 6]);
  await f.found(4);
  assert.deepEqual(await turn(), ["metadata_unavailable", 24], "the file is awaited while the page fails, too");
  refused = true;
  assert.deepEqual(await turn(), ["metadata_unavailable", 24]);
  refused = false;
  // Of a document that gets no more than its basic facts the file is awaited all the same, but not of one that is no law.
  delete f.answers["/"];
  complete = false;
  assert.deepEqual(await turn(), ["triaged", 24]);
  published = { status: "pending", reason: "not_instrument" };
  assert.deepEqual(await turn(), ["not_instrument", 168]);
  published = { status: "pending", reason: "stale" };
  await f.earlier(4);
  assert.deepEqual(await turn(), ["triaged", 168]);
  // Had once and waiting for nothing, it can wait for its page like any other.
  f.answers["/"] = 500;
  assert.deepEqual(await turn(), ["metadata_unavailable", 168]);
});

test("what a source learns later about its files reaches documents archived before, and their page stays as it was read", async () => {
  const f = await document('<a class="file" href="/annex.pdf">Annex I</a><a class="file" href="/annex-2">Annex II</a><img src="/table.png">', {
    extraction: { attachmentSelector: null, maxResources: 1 },
    foundDaysAgo: 200,
  });
  f.answers["/annex.pdf"] = PDF;
  f.answers["/annex-2"] = "<article><p>Fees: 10 per claim.</p></article>";
  f.answers["/table.png"] = 404;
  const before = await f.capture();
  assert.deepEqual(f.asked, ["/"]);
  const [page] = await archived(before.expressionId);
  await f.configure({ attachmentSelector: "a.file", maxResources: 10 });
  const whole = await f.capture(),
    files = await archived(whole.expressionId);
  assert.notEqual(whole.revisionId, before.revisionId);
  assert.deepEqual(
    files.map(({ url, state }) => [new URL(url).pathname, state]),
    [
      [new URL(f.url).pathname, "acquired"],
      ["/annex.pdf", "acquired"],
      ["/annex-2", "acquired"],
      ["/table.png", "failed"],
    ],
  );
  assert.equal(files[0]!.sha256, page!.sha256, "the page is the same: what was made of it is not made again");
  assert.equal((await f.capture()).revisionId, whole.revisionId);
});

test("an annex the page opens by a call is fetched from the source's form and archived under an address of its own", async () => {
  const f = await document(`<div class="annex" onclick='openAnnex("A&amp;1", "77")'>Annex I</div>`, {
    extraction: {
      attachmentSelector: "div.annex[onclick]",
      attachmentLink: { attribute: "onclick", pattern: '\\("([^"]+)", "(\\d+)"\\)', url: "https://source.invalid/download?kind=$1&id=$2" },
    },
    config: { forms: [{ url: "https://source.invalid/download", file: { field: "file", mediaType: "application/pdf" } }] },
  });
  f.answers["/download?kind=A%261&id=77"] = Buffer.from(JSON.stringify({ file: PDF.toString("base64") }));
  const saved = await f.capture();
  assert.deepEqual(f.asked, ["/", "/download?kind=A%261&id=77"]);
  const annex = (await archived(saved.expressionId))[1]!;
  assert.deepEqual([annex.url, annex.mediaType, annex.body], ["https://source.invalid/download?kind=A%261&id=77", "application/pdf", PDF]);
  const reading = await f.read(saved.expressionId);
  assert.deepEqual([reading.state, reading.resources[1]!.title, readingNotices(reading)], ["extracted", "Annex I", []]);
  assert.equal((await f.capture()).revisionId, saved.revisionId, "read again through the form, and the same");
});

test("where a source publishes on every subject, files are fetched only for the documents that name ours; the others say what was left", async () => {
  const links = '<a class="attachment" href="/annex.pdf">Annex I</a>',
    other = await document(links, { extraction: { filesOnlyIf: "(?i:lithium)" } });
  const saved = await other.capture();
  assert.deepEqual(other.asked, ["/"]);
  assert.deepEqual(readingNotices(await other.read(saved.expressionId)), ["正文里链接的“Annex I”没有取回，没有读。"]);
  const ours = await document(links, { extraction: { filesOnlyIf: "(?i:lithium)" } });
  ours.setText("Lithium permits apply at 10 kg.");
  ours.answers["/annex.pdf"] = PDF;
  await ours.capture();
  assert.deepEqual(ours.asked, ["/", "/annex.pdf"]);
});

test("the annexes a page lists: each once, by the words that say most, over https; pictures and the page itself are none; one without an address is told", () => {
  const profile: ExtractionProfile = {
      bodySelector: "main",
      attachmentSelector: ".files a, .files img, .files span[data-file]",
      maxBytes: 1,
      maxResources: 1,
      maxPages: 1,
      maxTextBytes: 1,
    },
    base = "https://office.invalid/2026/notice.html",
    $ = load(`<main>Text <a href="/elsewhere.pdf">not listed</a></main><ul class="files">
      <li><a href="./one.pdf"><img src="/icons/pdf.png"></a> <a href="./one.pdf">Annex 1.  Fees</a></li>
      <li><a href="http://office.invalid/two.doc">Annex 2</a></li>
      <li><a href="notice.html">This page</a><a href="mailto:office@office.invalid">Annex 3, on request</a></li>
      <li><a href="#">Annex 4</a></li></ul>`);
  assert.deepEqual(annexLinks($, profile, base), [
    { url: "https://office.invalid/2026/one.pdf", words: "Annex 1. Fees" },
    { url: "https://office.invalid/two.doc", words: "Annex 2" },
    { url: null, words: "Annex 3, on request" },
    { url: null, words: "Annex 4" },
  ]);
  assert.deepEqual(annexLinks($, { ...profile, attachmentSelector: null }, base), []);
});
