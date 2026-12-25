// 同一网址换附件 (TASK-1047): a periodic recheck of a policy original fetches its attachments again and compares their
// bytes, because the page can stay the same while the file behind the same link is replaced.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { readSourceDateContext } from "@amp/backend/sources/store";
import { CrawlDeferred } from "@amp/backend/acquisition/pacing";
import { crawlFetch, withSourceCrawl } from "@amp/backend/acquisition/crawl";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { readPolicyMetadataObservation } from "../modules/policy/backend/core/metadata.ts";
import { readPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { fixture } from "./policy-automation-fixture.ts";

after(closeDb);

type Reply = string | number | Error | { html: string };
/** The fixture's page with two attachments whose answers the test sets; `stamp` is page noise outside the body. */
async function withAttachments() {
  const f = await fixture(),
    answers: Record<string, Reply> = { "/annex-a.pdf": "annex A, comments until 20 January", "/annex-b.pdf": "annex B" },
    asked: string[] = [];
  let stamp = 0;
  const get = async (address: string) => {
    const { pathname } = new URL(address);
    asked.push(pathname);
    const answer = answers[pathname];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) {
      const page = await f.get(address);
      const links = '<a class="attachment" href="/annex-a.pdf">A</a><a class="attachment" href="/annex-b.pdf">B</a>';
      const body = Buffer.from(page.body.toString().replace("</article>", `${links}</article><footer>generated ${++stamp}</footer>`));
      return { ...page, body, text: () => body.toString() };
    }
    const body = Buffer.from(typeof answer === "number" ? "error page" : typeof answer === "string" ? answer : answer.html);
    return {
      status: typeof answer === "number" ? answer : 200,
      url: address,
      headers: new Headers({ "content-type": typeof answer === "object" ? "text/html" : "application/pdf" }),
      body,
      text: () => body.toString(),
    };
  };
  const capture = async () => {
    asked.length = 0;
    const result = await capturePolicyMaterial(f.sourceId, f.materialId, get);
    if (result.status !== "captured") assert.fail(result.status);
    return result;
  };
  return { ...f, answers, asked, get, capture };
}
const bodies = async (expressionId: string) => (await readPolicyOriginal(expressionId))!.resources.slice(1).map((r) => r.body?.toString() ?? null);
const check = async (expressionId: string) => (await readPolicyMetadataObservation(expressionId))?.provenance.attachmentCheck;

test("an attachment replaced behind the same link makes a new revision; the replaced file stays in the history", async () => {
  const f = await withAttachments(),
    first = await f.capture();
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January", "annex B"]);

  const same = await f.capture();
  assert.deepEqual([same.revisionId, same.unchanged], [first.revisionId, true]);
  assert.deepEqual(f.asked.slice(1).sort(), ["/annex-a.pdf", "/annex-b.pdf"], "the unchanged page is not taken as proof for its files");
  assert.deepEqual(await check(first.expressionId), { status: "unchanged", failed: [] });

  f.answers["/annex-a.pdf"] = "annex A, comments until 25 January";
  const changed = await f.capture();
  assert.notEqual(changed.revisionId, first.revisionId);
  assert.equal(changed.expressionId, first.expressionId);
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 25 January", "annex B"]);
  assert.equal(f.asked.filter((path) => path === "/annex-a.pdf").length, 1, "the file already read is not fetched twice");
  const [old] = await sql<{ body: Buffer }[]>`SELECT body FROM policy.original_resources WHERE revision_id=${first.revisionId} AND ordinal=1`;
  assert.equal(old!.body.toString(), "annex A, comments until 20 January");
});

test("an attachment that cannot be read now keeps the archived copy and is recorded as unchecked, not as unchanged", async () => {
  const f = await withAttachments(),
    first = await f.capture();
  for (const failure of [500, 404, new Error("socket hang up"), new Error("crawl_http_403"), { html: "<h1>Under maintenance</h1>" }]) {
    f.answers["/annex-a.pdf"] = failure;
    const kept = await f.capture();
    assert.equal(kept.revisionId, first.revisionId);
    assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January", "annex B"]);
    assert.deepEqual(await check(first.expressionId), { status: "incomplete", failed: ["https://source.invalid/annex-a.pdf"] });
  }
  // Another file really changed: recorded now, with the archived copy of the unreadable one named as unconfirmed.
  f.answers["/annex-b.pdf"] = "annex B, second edition";
  assert.notEqual((await f.capture()).revisionId, first.revisionId);
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January", "annex B, second edition"]);
  assert.deepEqual(await check(first.expressionId), { status: "changed", failed: ["https://source.invalid/annex-a.pdf"] });
  // Waiting for the host's turn is not a failure: the job comes back later and goes on.
  const paced = await withAttachments();
  await paced.capture();
  paced.answers["/annex-a.pdf"] = new CrawlDeferred(new Date(Date.now() + 2000), "r", "host_pacing");
  await assert.rejects(paced.capture(), CrawlDeferred);
});

test("a file generated anew on request is the same file; new text, or a file over the size limit, is another", async () => {
  const f = await withAttachments(),
    pdf = (stamp: string, text: string) => `%PDF-1.7\n/CreationDate (D:${stamp}) /ID [<${stamp}><${stamp}>]\n<xmp:ModifyDate>${stamp}</xmp:ModifyDate>${text}`,
    page = (nonce: string, text: string) => ({ html: `<script nonce="${nonce}">1</script><p>${text}</p>` });
  f.answers["/annex-a.pdf"] = pdf("20260101", "limit 10 kg");
  f.answers["/annex-b.pdf"] = page("one", "annex B");
  const first = await f.capture();
  f.answers["/annex-a.pdf"] = pdf("20260202", "limit 10 kg");
  f.answers["/annex-b.pdf"] = page("two", "annex B");
  assert.equal((await f.capture()).revisionId, first.revisionId);
  f.answers["/annex-b.pdf"] = page("three", "annex B, amended");
  const second = await f.capture();
  assert.notEqual(second.revisionId, first.revisionId);
  // The same answer whether the size error is fresh or remembered by the crawl session.
  for (const message of ["Response too large (more than 100000 bytes)", "crawl_response_too_large"]) {
    f.answers["/annex-a.pdf"] = new Error(message);
    await f.capture();
    const annex = (await readPolicyOriginal(first.expressionId))!.manifest.resources[1]!;
    assert.deepEqual([annex.state, annex.sha256], ["blocked_capacity", null]);
  }
});

let clock = Date.parse("2030-01-15T12:00:00Z");
/** One capture as the worker runs it, an hour after the last: every wait resumes the same session at its time. */
async function queued(f: Awaited<ReturnType<typeof withAttachments>>) {
  const source = (await readSourceDateContext(f.sourceId))!;
  f.asked.length = 0;
  clock += 3600_000;
  const scope = `attachments:${f.sourceId}:${clock}`,
    get = async (url: string) =>
      url.endsWith("/robots.txt") ? { status: 404, url, headers: new Headers(), body: Buffer.from("none"), text: () => "none" } : f.get(url);
  for (let turn = 1; turn <= 12; turn++) {
    try {
      const result = await withSourceCrawl(source, scope, () => capturePolicyMaterial(f.sourceId, f.materialId, crawlFetch), {
        get,
        now: () => new Date(clock),
      });
      if (result.status !== "captured") assert.fail(result.status);
      return result;
    } catch (error) {
      if (!(error instanceof CrawlDeferred)) throw error;
      clock = Math.max(clock + 1, error.retryAt.getTime());
    }
  }
  assert.fail("the capture never finished");
}

test("through the crawl queue, a file that never answers ends the check instead of repeating it, and the others are read next time", async () => {
  const f = await withAttachments(),
    first = await queued(f);
  f.answers["/annex-a.pdf"] = new Error("socket hang up");
  f.answers["/annex-b.pdf"] = "annex B, second edition";
  assert.equal((await queued(f)).revisionId, first.revisionId);
  assert.equal(f.asked.filter((path) => path === "/annex-a.pdf").length, 1, "asked once, not on every resume");
  assert.deepEqual(await check(first.expressionId), {
    status: "incomplete",
    failed: ["https://source.invalid/annex-b.pdf", "https://source.invalid/annex-a.pdf"],
  });
  assert.notEqual((await queued(f)).revisionId, first.revisionId);
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January", "annex B, second edition"]);
});

test("through the crawl queue, a first capture does not wait on a file that never answers either; the next one starts with the others", async () => {
  const f = await withAttachments();
  f.answers["/annex-a.pdf"] = new Error("socket hang up");
  const first = await queued(f);
  assert.equal(f.asked.filter((path) => path === "/annex-a.pdf").length, 1);
  assert.deepEqual(await bodies(first.expressionId), [null, null]);
  await queued(f);
  assert.deepEqual(f.asked.slice(1), ["/annex-a.pdf"]);
  await queued(f);
  assert.deepEqual(f.asked.slice(1), ["/annex-b.pdf", "/annex-a.pdf"]);
  assert.deepEqual(await bodies(first.expressionId), [null, "annex B"]);
});

test("through the crawl queue, an archived file that never answers and one the source has only now learned to find do not keep the job at it", async () => {
  const f = await withAttachments(),
    takes = (files: number) =>
      sql`UPDATE sources SET config=jsonb_set(config,'{policyProfile,extraction,maxResources}',${sql.json(files + 1)}) WHERE id=${f.sourceId}`;
  await takes(1);
  const first = await queued(f);
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January"]);
  await takes(2);
  f.answers["/annex-a.pdf"] = new Error("socket hang up");
  await queued(f);
  assert.equal(f.asked.filter((path) => path === "/annex-a.pdf").length, 1);
  await queued(f);
  assert.deepEqual(await bodies(first.expressionId), ["annex A, comments until 20 January", "annex B"]);
});
