import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { z } from "zod";
import { sql, closeDb } from "@amp/backend/db";
import { modelsOverview } from "@amp/backend/admin/models";
import { chatJson } from "@amp/backend/providers/llm";
import { upsertMaterial } from "@amp/backend/content/materials";
import { prepareNewsPermit } from "../packages/backend/src/providers/news-permit.ts";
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
  const permit = await prepareNewsPermit({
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
  const response = await chatJson({ ...request, materialPermit: permit(request) });
  const [usage] = await sql`SELECT lane,capability FROM ai.usage_attempts WHERE receipt_id=${response.receiptId}`;
  assert.deepEqual({ lane: usage.lane, capability: usage.capability }, { lane: "news", capability: request.purpose });
  await sql`UPDATE ops.lane_controls SET paused=true,reason='合成暂停',actor='test',expires_at=now()+interval '1 hour' WHERE lane='news' AND switch='processing' AND holder='owner'`;
  try {
    const next = { ...request, user: "different synthetic input" };
    await assert.rejects(chatJson({ ...next, materialPermit: permit(next) }), /暂停|paused/i);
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

test("the model page adds up the costs recorded for a step", async () => {
  const purpose = "structure_article";
  for (const recorded of [purpose, purpose, "synthetic_unknown_purpose"]) {
    const [receipt] =
      await sql`INSERT INTO receipts(logical_key,service,purpose,status,request) VALUES(${tag()},'synthetic-costs',${recorded},'received','{}') RETURNING id`;
    await sql`INSERT INTO receipt_attempts(receipt_id,attempt,service,model,status,cost,cost_basis,currency,response) VALUES(${receipt.id},1,'synthetic-costs','synthetic','received',1,'actual','CNY','{}')`;
  }
  const usage = (await modelsOverview()).capabilities.find((c) => c.key === "structure")!.usage;
  assert.ok(usage.some((u) => u.service === "synthetic-costs" && u.actualCost === 2));
});
