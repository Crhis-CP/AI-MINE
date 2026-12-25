import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@amp/backend/db";
import { upsertMaterial, updateMaterialPresentation } from "@amp/backend/content/materials";
import { publishArticle } from "@amp/backend/publication/publish";
import { historyMaterial } from "./report-history-fixture.ts";
import { refuseWrites } from "./refused-write-fixture.ts";
import { stopBoss } from "@amp/backend/jobs/queue";
import { registerPublicationJobs, republishKey } from "@amp/backend/jobs/publication";
import type { PgBoss } from "pg-boss";

after(async () => {
  await stopBoss();
  await closeDb();
});

test("a failed late write takes the material revision and its presentation back; unchanged input adds no revision", async () => {
  const source = tag();
  await sql`INSERT INTO sources(id,name,kind) VALUES(${source},'Synthetic material source','rss')`;
  const input = {
    sourceId: source,
    url: `https://example.invalid/${source}`,
    title: "Initial",
    bodyText: "Same body",
    bodyHtml: "<p>Same body</p>",
    via: "fetch" as const,
  };
  const { articleId } = await upsertMaterial(input);
  const allowRevisions = await refuseWrites("BEFORE INSERT ON article_revisions", `NEW.article_id = '${articleId}'`);
  await assert.rejects(upsertMaterial({ ...input, title: "Changed" }), /synthetic write failure/);
  assert.deepEqual((await sql`SELECT revision,title FROM articles WHERE id=${articleId}`)[0], { revision: 1, title: "Initial" });
  await allowRevisions();
  for (let i = 0; i < 2; i++) await upsertMaterial({ ...input, title: "Changed" });
  assert.deepEqual(
    (await sql`SELECT revision,title FROM article_revisions WHERE article_id=${articleId} ORDER BY revision`).map((row) => [row.revision, row.title]),
    [
      [1, "Initial"],
      [2, "Changed"],
    ],
  );
  const allowAudit = await refuseWrites("BEFORE INSERT ON audit_log", "NEW.action = 'content.presentation.updated'");
  await assert.rejects(
    sql.begin((tx) => updateMaterialPresentation(articleId, { html: "<p><strong>Same body</strong></p>" }, tx)),
    /synthetic write failure/,
  );
  assert.equal((await sql`SELECT body_html FROM articles WHERE id=${articleId}`)[0].body_html, input.bodyHtml);
  await allowAudit();
});

test("a failed late write takes the projection back; stable republication changes nothing", async () => {
  const id = await historyMaterial("2020-07-02", "合成矿山项目");
  const projection = async () => (await sql`SELECT revision,visibility,title FROM publications WHERE article_id=${id}`)[0];
  const before = await projection();
  const allow = await refuseWrites("BEFORE INSERT ON pool_search", `NEW.article_id = '${id}'`);
  await assert.rejects(publishArticle(id), /synthetic write failure/);
  assert.deepEqual(await projection(), before);
  await allow();
  assert.equal((await publishArticle(id))!.changed, true);
  const published = await projection();
  assert.notEqual(published.revision, before.revision);
  assert.equal((await publishArticle(id))!.changed, false);
  assert.deepEqual(await projection(), published);
});

test("a source rebuild with a failed article stays unfinished until a later run recovers it", async () => {
  const id = await historyMaterial("2020-08-03", "合成来源重建");
  const [{ source_id: sourceId }] = await sql`SELECT source_id FROM articles WHERE id=${id}`;
  type Handler = (jobs: Array<{ data: { sourceId: string; lane: "news" } }>) => Promise<unknown>;
  let run: Handler | undefined;
  const boss = {
    work: async (_name: string, _options: unknown, handler: Handler) => {
      run = handler;
      return "fixture-worker";
    },
  } as unknown as PgBoss;
  await registerPublicationJobs(boss);
  assert.ok(run);
  await sql`UPDATE sources SET participation_mode='isolated' WHERE id=${sourceId}`;
  const allow = await refuseWrites("BEFORE INSERT ON publications", `NEW.article_id = '${id}'`);
  await assert.rejects(run([{ data: { sourceId, lane: "news" } }]), /republication incomplete/);
  const [failed] = await sql`SELECT value FROM settings WHERE key=${republishKey(sourceId)}`;
  assert.equal(failed.value.status, "failed");
  assert.equal(failed.value.failed, 1);
  assert.deepEqual(failed.value.failedIds, [id]);
  await allow();
  await run([{ data: { sourceId, lane: "news" } }]);
  const [recovered] = await sql`SELECT value FROM settings WHERE key=${republishKey(sourceId)}`;
  assert.equal(recovered.value.status, "done");
  assert.equal(recovered.value.failed, 0);
});
