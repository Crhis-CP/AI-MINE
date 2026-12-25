import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { z } from "zod";
import { sql, closeDb } from "@amp/backend/db";
import { CAPABILITIES } from "@amp/backend/providers/capabilities";
import { modelsOverview } from "@amp/backend/admin/models";
import { chatJson } from "@amp/backend/providers/llm";
import { upsertMaterial } from "@amp/backend/content/materials";
import { prepareNewsFallback } from "../packages/backend/src/providers/news-fallback.ts";
import { evaluateUsageProtection } from "../packages/backend/src/providers/usage-protection.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";
import { grantDateFixture } from "./source-date-fixture.ts";

const provider = await stub(() => ({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
process.env.DEEPSEEK_BASE_URL = provider.url;
process.env.DEEPSEEK_API_KEY = "synthetic";
after(async () => {
  await provider.close();
  await closeDb();
});
test("a step's calls keep its lane, a current permit, the processing pause and accounted use", async () => {
  const sourceId = `calls-${tag()}`,
    url = `https://example.com/${sourceId}`;
  await sql`INSERT INTO sources(id,name,kind) VALUES(${sourceId},'合成来源','rss')`;
  await grantDateFixture(sourceId, [url]);
  const material = await upsertMaterial({ sourceId, url, title: "合成材料", bodyText: "仅用于本地许可回归", via: "fetch" });
  await installUsageFixtureForModel("deepseek-flash");
  const permit = await prepareNewsFallback({
    root: new AbortController().signal,
    expected: { id: material.articleId },
    current: async () => ({ id: material.articleId }),
    articles: [{ id: material.articleId, revision: 1 }],
  });
  assert.ok(permit);
  const request = {
    model: "deepseek-flash",
    purpose: "score_article",
    subject: `article:${material.articleId}@1`,
    promptVersion: "calls-test",
    system: "synthetic",
    user: "synthetic",
    schema: z.object({ ok: z.boolean() }),
  };
  const before = provider.hits();
  await assert.rejects(chatJson(request), /缺少当前材料许可/);
  await assert.rejects(chatJson({ ...request, lane: "policy" }), /lane mismatch/);
  await assert.rejects(chatJson({ ...request, purpose: "policy_verify" }), /policy gateway/);
  assert.equal(provider.hits(), before);
  const response = await chatJson({ ...request, fallbackPermit: permit(request) });
  const [usage] = await sql`SELECT lane,capability FROM ai.usage_attempts WHERE receipt_id=${response.receiptId}`;
  assert.deepEqual({ lane: usage.lane, capability: usage.capability }, { lane: "news", capability: request.purpose });
  await sql`UPDATE ops.lane_controls SET paused=true,reason='合成暂停',actor='test',expires_at=now()+interval '1 hour' WHERE lane='news' AND switch='processing' AND holder='owner'`;
  try {
    const next = { ...request, user: "different synthetic input" };
    await assert.rejects(chatJson({ ...next, fallbackPermit: permit(next) }), /暂停|paused/i);
    assert.equal(provider.hits(), before + 1);
  } finally {
    await sql`UPDATE ops.lane_controls SET paused=false WHERE lane='news' AND switch='processing' AND holder='owner'`;
  }
});

test("a probe purpose name or flag cannot impersonate a registered connection test", async () => {
  const before = provider.hits();
  const request = {
    model: "deepseek-flash",
    purpose: "model_connection_test",
    lane: "news" as const,
    subject: "synthetic-probe",
    promptVersion: "probe-boundary-test",
    system: "synthetic",
    user: "synthetic",
    schema: z.object({ ok: z.boolean() }),
  };
  await assert.rejects(chatJson(request), /probe/i);
  await assert.rejects(chatJson({ ...request, registeredProbe: { probeId: "synthetic-invalid", revision: 1 } }), /probe/i);
  await assert.rejects(chatJson({ ...request, purpose: "score_article", registeredProbe: { probeId: "synthetic-invalid", revision: 1 } }), /probe/i);
  assert.equal(provider.hits(), before);
});

test("recorded costs take their lane from the step's purpose and never invent a missing one", async () => {
  const purpose = "structure_article";
  for (const recorded of [purpose, "synthetic_unknown_purpose"]) {
    const [receipt] =
      await sql`INSERT INTO receipts(logical_key,service,purpose,status,request) VALUES(${tag()},'synthetic-costs',${recorded},'received','{}') RETURNING id`;
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,cost,cost_basis,currency,response) VALUES(${receipt.id},1,'synthetic-costs','synthetic','received',1,'actual','CNY','{}')`;
  }
  const [explicit] =
    await sql`INSERT INTO receipts(logical_key,service,purpose,status,request) VALUES(${tag()},'synthetic-costs',${purpose},'received','{"lane":"news"}') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,cost,cost_basis,currency,response) VALUES(${explicit.id},1,'synthetic-costs','synthetic','received',1,'actual','CNY','{}')`;
  await evaluateUsageProtection();
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE capability='synthetic_unknown_purpose'`)[0].n, 0);
  assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE capability=${purpose} AND settled_micros=1000000 AND lane='news'`)[0].n, 2);
  const before = await sql`SELECT attempt_id,settled_micros FROM ai.usage_attempts WHERE capability=${purpose} ORDER BY attempt_id`;
  await evaluateUsageProtection();
  assert.deepEqual(await sql`SELECT attempt_id,settled_micros FROM ai.usage_attempts WHERE capability=${purpose} ORDER BY attempt_id`, before);
  const usage = (await modelsOverview()).capabilities.find((c) => c.key === "structure")!.usage;
  assert.ok(usage.some((u) => u.service === "synthetic-costs" && u.actualCost === 2));
});

test("legacy accounting survives removal from the current directory without guessing malformed lane fields", async () => {
  const saved = [...CAPABILITIES.policy_verify.purposes];
  const ids: number[] = [];
  for (const request of [{}, { lane: "" }]) {
    const [receipt] =
      await sql`INSERT INTO receipts(logical_key,service,purpose,status,request) VALUES(${tag()},'synthetic-legacy','policy_verify','received',${sql.json(request)}) RETURNING id`;
    ids.push(Number(receipt.id));
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,cost,cost_basis,currency,response) VALUES(${receipt.id},1,'synthetic-legacy','synthetic','received',2,'actual','CNY','{}')`;
  }
  CAPABILITIES.policy_verify.purposes.length = 0;
  try {
    await evaluateUsageProtection();
    assert.equal((await sql`SELECT lane FROM ai.usage_attempts WHERE receipt_id=${ids[0]!}`)[0]?.lane, "policy");
    assert.equal((await sql`SELECT count(*)::int AS n FROM ai.usage_attempts WHERE receipt_id=${ids[1]!}`)[0].n, 0);
    await evaluateUsageProtection();
    assert.equal(
      (await sql`SELECT count(*)::int AS n,sum(settled_micros)::text AS total FROM ai.usage_attempts WHERE receipt_id=${ids[0]!}`)[0].total,
      "2000000",
    );
  } finally {
    CAPABILITIES.policy_verify.purposes.push(...saved);
  }
});
