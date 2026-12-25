import "./setup.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { saveSourcePolicy } from "@amp/backend/admin/sources";
import { acquirePolicyOriginal } from "../modules/policy/backend/domain/acquire.ts";
import { extractPolicyOriginal } from "../modules/policy/backend/pipeline/reading/extraction.ts";
import { type ExtractionProfile, readingNotices } from "../modules/policy/backend/core/extraction-parse.ts";
import { readPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

const url = "https://source.invalid/rule",
  annex = "https://source.invalid/annex.pdf";
const pdf = readFileSync(new URL("./fixtures/policy/text.pdf", import.meta.url));
const html =
  '<article><h1>Rule</h1><table><tr><th>Threshold</th><th>Unit</th></tr><tr><td>10</td><td>mg</td></tr></table><p>Final exception: mining is not waived.</p><a data-annex href="/annex.pdf">Required annex</a></article>';
const profile: ExtractionProfile = {
  bodySelector: "article",
  attachmentSelector: "[data-annex]",
  maxBytes: 100000,
  maxResources: 10,
  maxPages: 10,
  maxTextBytes: 10000,
};
let sourceId: string,
  serial = 0;
after(closeDb);
beforeEach(async () => {
  sourceId = `extract-${++serial}`;
  await sql`INSERT INTO sources(id,name,kind,lane) VALUES(${sourceId},'Synthetic extraction','external','policy')`;
  await grantDateFixture(sourceId, [url]);
});
const input = () => ({
  sourceId,
  permissionVersion: 1,
  identity: { jurisdiction: "AR", authority: sourceId, documentType: "decree", documentNumber: null, officialUrl: url },
  versionKey: null,
  language: "en",
  kind: "original" as const,
  officialTitle: "Original rule",
  expectedHead: null,
});
function pages(main: string | Buffer = html, attachment = pdf) {
  const calls: string[] = [];
  const get: NonNullable<Parameters<typeof acquirePolicyOriginal>[2]> = async (target, options) => {
    calls.push(target);
    assert.equal(options.maxRedirects, 0);
    const body = target === annex ? attachment : Buffer.isBuffer(main) ? main : Buffer.from(main);
    const headers = new Headers({ "content-type": target === annex || Buffer.isBuffer(main) ? "application/pdf" : "text/html; charset=utf-8" });
    return { url: target, status: 200, headers, body, text: () => body.toString() };
  };
  return { get, calls };
}

test("acquire stores exact originals; HTML keeps table and tail; a PDF's text layer is read whole, page by page; results are durable and idempotent", async () => {
  const source = pages(),
    saved = await acquirePolicyOriginal(input(), profile, source.get);
  assert.deepEqual(source.calls, [url, annex]);
  const raw = await readPolicyOriginal(saved.expressionId);
  assert.deepEqual(raw!.resources[1].body, pdf);
  const result = await extractPolicyOriginal(saved.expressionId, profile);
  assert.match(result.resources[0]!.nodes.map((node) => node.html).join(""), /<td>\s*10<\/td><td>\s*mg<\/td>/);
  assert.match(result.resources[0]!.nodes.map((node) => node.text).join(""), /Final exception: mining is not waived/);
  assert.deepEqual([...new Set(result.resources[1]!.nodes.map((node) => node.page))], [1, 2]);
  assert.equal(result.resources[1]!.state, "extracted");
  assert.equal(result.resources[1]!.title, "Required annex");
  assert.equal(result.state, "extracted");
  assert.deepEqual(readingNotices(result), []);
  assert.deepEqual(await extractPolicyOriginal(saved.expressionId, profile), result);
  assert.equal((await sql`SELECT count(*)::int AS n FROM policy.document_extractions WHERE revision_id=${saved.revisionId}`)[0].n, 1);
});

test("fetch denied or out-of-scope attachment never reaches that address; official metadata and private persistence cannot bypass permission", async () => {
  const foreign = pages(html.replace("/annex.pdf", "https://other.invalid/annex.pdf")),
    without = await acquirePolicyOriginal(input(), profile, foreign.get);
  assert.deepEqual(foreign.calls, [url]);
  assert.deepEqual(readingNotices(await extractPolicyOriginal(without.expressionId, profile)), ["正文里链接的“Required annex”没有取回，没有读。"]);
  const current = (await readCurrentSourcePolicy(sourceId))!;
  await saveSourcePolicy(
    sourceId,
    {
      policy: { ...current, permission_version: 2, permissions: { ...current.permissions, fetch: "deny" } },
      expectedVersion: 1,
      reason: "synthetic narrowing",
    },
    "test",
  );
  const stopped = pages();
  await assert.rejects(acquirePolicyOriginal({ ...input(), permissionVersion: 2 }, profile, stopped.get), /fetch/);
  assert.deepEqual(stopped.calls, []);
  assert.equal((await sql`SELECT count(*)::int AS n FROM policy.document_revisions WHERE source_id=${sourceId}`)[0].n, 1);
});

test("no limit ever shortens a text: the document itself stops, an attachment is left out and named", async () => {
  const oversized = await acquirePolicyOriginal(input(), { ...profile, maxBytes: 5 }, pages().get);
  assert.equal(oversized.state, "blocked_capacity");
  const saved = await acquirePolicyOriginal({ ...input(), expectedHead: oversized.revisionId }, profile, pages().get);
  const onePage = await extractPolicyOriginal(saved.expressionId, { ...profile, maxPages: 1 });
  assert.equal(onePage.state, "extracted");
  assert.equal(onePage.resources[1]!.state, "left_out");
  assert.deepEqual(onePage.resources[1]!.nodes, []);
  assert.deepEqual(readingNotices(onePage), ["附件“Required annex”共 2 页，超过单份 1 页的上限，没有读。"]);
  const tinyText = await extractPolicyOriginal(saved.expressionId, { ...profile, maxTextBytes: 5 });
  assert.equal(tinyText.state, "blocked_capacity");
  assert.ok(tinyText.resources.every((resource) => !resource.nodes.length));
  const tooMany = await acquirePolicyOriginal({ ...input(), expectedHead: saved.revisionId }, { ...profile, maxResources: 1 }, pages().get);
  assert.deepEqual(readingNotices(await extractPolicyOriginal(tooMany.expressionId, profile)), ["正文里链接的“Required annex”没有取回，没有读。"]);
});

test("what cannot be read now holds the document or is told; bare text is read like a paragraph", async () => {
  const read = async (name: string, main: string | Buffer) => {
    const saved = await acquirePolicyOriginal({ ...input(), identity: { ...input().identity, documentNumber: name } }, profile, pages(main).get);
    return extractPolicyOriginal(saved.expressionId, profile);
  };
  // What pdf.js cannot open, and a page without a text layer, may still be recognised.
  for (const [name, main] of [
    ["damaged", Buffer.from("%PDF-invalid")],
    ["scanned", readFileSync(new URL("./fixtures/policy/scan.pdf", import.meta.url))],
  ] as const) {
    const result = await read(name, main);
    assert.equal(result.state, "incomplete");
    assert.equal(result.resources[0]!.waits, true);
    assert.deepEqual(result.resources[0]!.nodes, []);
  }
  const garbled = await read("garbled", "<article><p>Threshold \uFFFD10</p></article>");
  assert.equal(garbled.state, "incomplete");
  assert.match(garbled.resources[0]!.gaps.join(" "), /字符完整性/);
  const picture = await read("picture", '<article><p>Valid text</p><img src="/chart.png"></article>');
  assert.equal(picture.state, "extracted");
  assert.deepEqual(readingNotices(picture), ["正文里的图片打开是一个网页，不是文件，没有读。"]);
  const bare = await read("bare", "<article>Bare direct text<p>Valid text</p></article>");
  assert.equal(bare.state, "extracted");
  assert.deepEqual(
    bare.resources[0]!.nodes.map((node) => node.text),
    ["Bare direct text", "Valid text"],
  );
});

test("new originals get distinct extraction records and narrowed current permissions block cached processing", async () => {
  const first = await acquirePolicyOriginal(input(), profile, pages().get);
  await extractPolicyOriginal(first.expressionId, profile);
  const second = await acquirePolicyOriginal({ ...input(), expectedHead: first.revisionId }, profile, pages(html.replace("10</td>", "11</td>")).get);
  assert.notEqual(second.revisionId, first.revisionId);
  assert.equal((await extractPolicyOriginal(second.expressionId, profile)).revisionId, second.revisionId);
  const current = (await readCurrentSourcePolicy(sourceId))!;
  await saveSourcePolicy(
    sourceId,
    {
      policy: { ...current, permission_version: 2, permissions: { ...current.permissions, process_locally: "deny" } },
      expectedVersion: 1,
      reason: "synthetic narrowing",
    },
    "test",
  );
  await assert.rejects(extractPolicyOriginal(second.expressionId, profile), /permission version changed/i);
});

test("an empty response stays incomplete, a listed attachment without an address is told; a permission change during fetch prevents persistence", async () => {
  const empty = await acquirePolicyOriginal(input(), profile, pages("").get);
  assert.equal(empty.state, "incomplete");
  const missingLink = await acquirePolicyOriginal(
    { ...input(), expectedHead: empty.revisionId },
    profile,
    pages("<article><p>Body</p><a data-annex>Missing address</a></article>").get,
  );
  const result = await extractPolicyOriginal(missingLink.expressionId, profile);
  assert.equal(result.state, "extracted");
  assert.deepEqual(readingNotices(result), ["来源页面列出 1 份附件，本站只取到 0 份，其余没有读。"]);
  const source = pages("<article><p>New body</p></article>");
  await assert.rejects(
    acquirePolicyOriginal({ ...input(), expectedHead: missingLink.revisionId }, profile, async (target, options) => {
      const reply = await source.get(target, options),
        current = (await readCurrentSourcePolicy(sourceId))!;
      await saveSourcePolicy(
        sourceId,
        {
          policy: { ...current, permission_version: 2, permissions: { ...current.permissions, store_fulltext: "deny" } },
          expectedVersion: 1,
          reason: "synthetic race",
        },
        "test",
      );
      return reply;
    }),
    /permission version changed/i,
  );
  assert.equal((await sql`SELECT count(*)::int AS n FROM policy.document_revisions WHERE source_id=${sourceId}`)[0].n, 2);
});

test("explicit source attachment references cannot be closed by an empty or unrelated link selector", async () => {
  const reviewed = { ...profile, attachmentReferencePattern: "\\bAttachment\\s+(\\d+)\\b" };
  const missing = await acquirePolicyOriginal(input(), reviewed, pages("<article><p>Attachment 1 contains mandatory thresholds.</p></article>").get);
  assert.equal((await readPolicyOriginal(missing.expressionId))!.manifest.catalogueClosed, false);
  assert.deepEqual(readingNotices(await extractPolicyOriginal(missing.expressionId, reviewed)), ["正文提到的“Attachment 1”没有取到，没有读。"]);
  const mismatch = await acquirePolicyOriginal(
    { ...input(), expectedHead: missing.revisionId },
    reviewed,
    pages('<article><p>Attachment 1 applies.</p><a data-annex href="/annex.pdf">Attachment 2</a></article>').get,
  );
  assert.equal((await readPolicyOriginal(mismatch.expressionId))!.manifest.catalogueClosed, false);
  const linked = await acquirePolicyOriginal(
    { ...input(), expectedHead: mismatch.revisionId },
    reviewed,
    pages('<article><p>Attachment 1 applies.</p><a data-annex href="/annex.pdf">Attachment 1</a></article>').get,
  );
  assert.equal((await readPolicyOriginal(linked.expressionId))!.manifest.catalogueClosed, true);
  const noAnnex = await acquirePolicyOriginal(
    { ...input(), expectedHead: linked.revisionId },
    reviewed,
    pages("<article><p>This standalone rule has no attached schedules.</p></article>").get,
  );
  assert.equal((await readPolicyOriginal(noAnnex.expressionId))!.manifest.catalogueClosed, true);
});

test("source status/date attributes stay separate from body text with self, ancestor and descendant scope", async () => {
  const page = '<article data-status="prospective"><p data-in-force="2027-01-01">Article 5 <span data-status="exception">applies.</span></p></article>';
  const saved = await acquirePolicyOriginal(input(), profile, pages(page).get);
  const result = await extractPolicyOriginal(saved.expressionId, profile);
  const node = result.resources[0]!.nodes[0]!;
  assert.equal(node.text, "Article 5 applies.");
  assert.doesNotMatch(node.html!, /data-status|data-in-force|2027-01-01/);
  assert.deepEqual(
    node.annotations?.map((a) => [a.name, a.value, a.scope]),
    [
      ["data-in-force", "2027-01-01", "self"],
      ["data-status", "prospective", "ancestor"],
      ["data-status", "exception", "descendant"],
    ],
  );
});

test("declared XML body extraction preserves complete text, structural date evidence and rejects entity envelopes", async () => {
  for (const unsafe of [false, true]) {
    const xml = `${unsafe ? '<!DOCTYPE x [<!ENTITY external SYSTEM "file:///private">]>' : ""}<Legislation><Body RestrictStartDate="2027-01-01"><P1><Text>Mining obligation.</Text></P1></Body></Legislation>`;
    const xmlProfile = { ...profile, bodySelector: "Body", attachmentSelector: "Attachment" };
    const saved = await acquirePolicyOriginal(
      { ...input(), identity: { ...input().identity, documentNumber: unsafe ? "unsafe" : "xml" } },
      xmlProfile,
      async (address) => ({ status: 200, url: address, headers: new Headers({ "content-type": "application/xml" }), body: Buffer.from(xml), text: () => xml }),
    );
    const result = await extractPolicyOriginal(saved.expressionId, xmlProfile);
    assert.equal(result.state, unsafe ? "incomplete" : "extracted");
    if (!unsafe) {
      assert.equal(result.resources[0]!.nodes[0]!.text, "Mining obligation.");
      assert.equal(result.resources[0]!.nodes[0]!.annotations?.[0]?.value, "2027-01-01");
    }
  }
});

test("a real-byte GBK meta declaration works without a response charset, while a conflict stays incomplete", async () => {
  const body = Buffer.concat([
    Buffer.from('<html><meta charset="gbk"><article><p>'),
    Buffer.from("b2c9bff3b7a8b9e6d5fdcec4", "hex"),
    Buffer.from("</p></article></html>"),
  ]);
  for (const conflict of [false, true]) {
    const saved = await acquirePolicyOriginal(
      { ...input(), identity: { ...input().identity, documentNumber: conflict ? "encoding-conflict" : "encoding-meta" } },
      profile,
      async (address) => ({
        status: 200,
        url: address,
        headers: new Headers({ "content-type": conflict ? "text/html;charset=utf-8" : "text/html" }),
        body,
        text: () => {
          throw new Error("must decode original bytes");
        },
      }),
    );
    const result = await extractPolicyOriginal(saved.expressionId, profile);
    assert.equal(result.state, conflict ? "incomplete" : "extracted");
    if (conflict) {
      assert.deepEqual(result.resources[0]!.nodes, []);
      assert.match(result.resources[0]!.gaps.join(" "), /编码声明相互冲突/);
    } else assert.equal(result.resources[0]!.nodes[0]!.text, "采矿法规正文");
  }
});
