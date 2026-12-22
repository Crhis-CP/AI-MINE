// 同一网址换附件 (TASK-1047): a periodic recheck of a policy original fetches its attachments again and compares their
// bytes, because the page can stay the same while the file behind the same link is replaced.
import "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { CrawlDeferred } from "@amp/backend/acquisition/crawl";
import { capturePolicyMaterial } from "../modules/policy/backend/domain/capture.ts";
import { readPolicyMetadataObservation } from "../modules/policy/backend/core/metadata.ts";
import { readPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { fixture } from "./policy-automation-fixture.ts";

after(closeDb);

type Reply = string | number | Error;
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
    const body = Buffer.from(typeof answer === "number" ? "error page" : answer);
    return {
      status: typeof answer === "number" ? answer : 200,
      url: address,
      headers: new Headers({ "content-type": "application/pdf" }),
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
  return { ...f, answers, asked, capture };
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
  for (const failure of [500, 404, new Error("socket hang up"), new CrawlDeferred(new Date(Date.now() + 60_000), "r", "transport_unavailable")]) {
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
