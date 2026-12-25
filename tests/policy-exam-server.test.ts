// The policy exam as it stands on a server (TASK-1061): the commands of the person who looks after it, and the worker's
// sitting, each logged in as the database role it runs under there. The paper and the model service are made up.
import { stub } from "./setup.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { closeDb, type Database } from "@amp/backend/db";
import { provisionRoles } from "../scripts/db-roles.ts";
import { type Asked, FACTS, honest, NOISE, original, paperOf, source, textOf } from "./policy-exam-fixture.ts";
import { roleFixture } from "./role-db-fixture.ts";
import { installUsageFixtureForModel } from "./usage-protection-fixture.ts";

const provider = await stub(async (hit, request) => {
  const payload = JSON.parse(JSON.parse(request.body).messages.at(-1).content) as Partial<Asked>;
  return {
    id: `synthetic-${hit}`,
    model: "synthetic-model",
    choices: [{ message: { content: JSON.stringify(payload.questions ? { answers: honest(payload as Asked) } : {}) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 50, completion_tokens: 20 },
  };
});
const MODEL = {
  MODEL_CALLS_ENABLED: "true",
  OFF_PEAK_DEFERRAL: "off",
  LLM_BASE_URL: `${provider.url}/v1`,
  LLM_API_KEY: "synthetic-only",
  LLM_MODEL: "synthetic-model",
  DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1",
  DEEPSEEK_API_KEY: "synthetic-only",
};
Object.assign(process.env, MODEL);
after(async () => {
  await provider.close();
  await closeDb();
});

/** One run of the scheduled job; the pages come ready made, each for one request, as in policy-exam-job.test.ts. */
const RUN = `
  const { closeDb, initializeDb } = await import("@amp/backend/db");
  await initializeDb("worker");
  const { sitPolicyExams } = await import("./modules/policy/backend/exam-job.ts");
  const { examPorts } = await import("./modules/policy/backend/exam-page.ts");
  const { pagesOf } = await import("./tests/policy-exam-fixture.ts");
  const ports = (paper, ask) => ({ ...examPorts(paper, ask), page: async ({ document }, round) => {
    await ask({ purpose: "policy_interpret", prompt: "policy-interpret", system: "synthetic", user: JSON.stringify({ document, round }), maxTokens: 100 }, "r" + round + "/" + document);
    return pagesOf().get(document);
  } });
  console.log(JSON.stringify(await sitPolicyExams({ ports })));
  await closeDb();`;
const refused = (sql: Database, statement: string, code = "42501") =>
  assert.rejects(sql.unsafe(statement), (error: { code?: string }) => error.code === code, statement);

test("the setup role loads and stops, the worker sits and gives, and neither can do the other's part", async (t) => {
  const f = await roleFixture(t);
  await provisionRoles(f.admin, { prefix: f.prefix, publicConnections: 2, apply: true });
  const sessions = await f.login();
  await installUsageFixtureForModel("default", f.admin);
  const setup = { DATABASE_URL_MIGRATE: f.urlFor("migrate") },
    worker = { DATABASE_URL_WORKER: f.urlFor("worker"), DATABASE_URL_BACKUP: f.urlFor("backup"), ...MODEL };
  const command = async (args: string[], env: Record<string, string>) =>
    (await f.run(process.execPath, ["scripts/policy-exam.ts", ...args], env)).stdout.trim();
  const status = () => command(["status"], worker);

  // The paper as the private repository keeps it.
  const dir = path.join(f.dir, "paper"),
    paper = paperOf(),
    { set, documents, items, labels } = textOf(source());
  mkdirSync(path.join(dir, "originals"), { recursive: true });
  const approval = {
    approved_by: "owner",
    approved_at: "2026-12-22T23:09:00Z",
    card: "synthetic",
    question: "认可吗？",
    choice: "认可",
    card_said: "合成的卡",
  };
  const files: Record<string, string | Buffer> = {
    "set.json": set,
    "documents.jsonl": documents,
    "items.jsonl": items,
    "labels.claude.jsonl": labels.claude!,
    "approval.json": JSON.stringify({ ...approval, fingerprint: paper.fingerprint }),
    ...Object.fromEntries([...FACTS, null].map((facts) => [`originals/${facts?.id ?? NOISE}.html`, original(facts)])),
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);

  await assert.rejects(command(["load"], setup), /用法/u);
  await assert.rejects(command(["hold", "--country", "AR"], setup), /用法/u);
  await assert.rejects(command(["report"], worker), /用法/u);
  assert.equal(await status(), "还没有题卷。");
  await assert.rejects(command(["load", "--paper", dir], { DATABASE_URL_MIGRATE: f.urlFor("worker") }), /permission denied/u);
  writeFileSync(path.join(dir, "originals/ley-1.html"), "<html>another file</html>");
  await assert.rejects(command(["load", "--paper", dir], setup), /ley-1.*is not the file the paper was written from/u);
  writeFileSync(path.join(dir, "originals/ley-1.html"), files["originals/ley-1.html"]!);
  assert.match(await command(["load", "--paper", dir], setup), new RegExp(`^合成题卷：已导入，下一次轮到就开考。指纹 ${paper.fingerprint}$`, "u"));
  assert.match(await command(["load", "--paper", dir], setup), /已经在用，没有变化/u);
  assert.match(await status(), /现在：该考全卷\n.*\n {2}没有有效的资格$/u);

  const { papers } = JSON.parse((await f.run(process.execPath, ["--input-type=module", "-e", RUN], worker)).stdout.trim().split("\n").at(-1)!);
  assert.match(papers[0].did, /^pqs_\S+ full passed issued$/u);
  const sitting = papers[0].did.split(" ")[0] as string;
  const stands = await status();
  assert.match(stands, /^阿根廷（AR） 题卷 synthetic，6 份原件，/u);
  assert.match(stands, /现在：资格有效，还没到下一次抽查/u);
  assert.match(stands, /资格 pqx_\S+：.*过线，到 .*，管 \d+ 个信源；就是现在这一套/u);
  assert.match(stands, new RegExp(`${sitting} 全卷 过线，.*关键题错 0，其他题错 0，讲到 100\\.0%，0\\.00 元`, "u"));
  const out = path.join(f.dir, "report");
  assert.match(await command(["report", sitting, "--out", out], worker), /报告和作答在/u);
  assert.match(readFileSync(path.join(out, "report.md"), "utf8"), /\*\*过线\*\*/u);
  assert.equal(readFileSync(path.join(out, "answers-r2.jsonl"), "utf8").trim().split("\n").length, paper.items.length);
  await assert.rejects(command(["report", "pqs_none"], worker), /没有考完的场次/u);

  // What the worker cannot do: write a paper, sign for the Owner, open a window the exam did not give.
  const sql = sessions.worker,
    [given] = await sql`SELECT id,valid_until FROM policy.exam_releases`;
  await refused(sql, "UPDATE policy.exam_papers SET held_at=NULL");
  await refused(sql, "INSERT INTO policy.exam_files(sha256,body) VALUES(encode(sha256('x'::bytea),'hex'),'x')");
  await refused(sql, "DELETE FROM policy.exam_sittings");
  await refused(sql, "DELETE FROM policy.exam_releases");
  await refused(sql, "INSERT INTO publication.policy_quality_windows(id,valid_until,revoked) VALUES('pq_forged',now()+interval '1 day',false)", "P0001");
  await refused(sql, "INSERT INTO publication.policy_quality_windows(id,valid_until,revoked,issued_by) VALUES('pqx_forged',now(),false,'exam')", "P0001");
  await refused(sql, `UPDATE publication.policy_quality_windows SET valid_until=valid_until+interval '1 day' WHERE id='${given!.id}'`, "P0001");
  // What was given stays as it was given, and nothing but another sitting adds days to it.
  const change = (columns: string) => refused(sql, `UPDATE policy.exam_releases SET ${columns} WHERE id='${given!.id}'`, "P0001");
  await change("valid_until=valid_until+interval '1 minute'");
  await change("checked_at=now(),valid_until=now()+interval '1 day'");
  for (const columns of [
    "program=repeat('0',64)",
    "models=models||'policy-verify=another'::text",
    "source_ids=source_ids||'policy-cn-002'::text",
    "sat='spot'",
  ])
    await change(columns);
  await sessions.migrate`INSERT INTO publication.policy_quality_windows(id,valid_until,revoked,binding_version) VALUES('pq_signed',now()+interval '1 day',false,'v')`;
  await refused(sql, "UPDATE publication.policy_quality_windows SET revoked=true WHERE id='pq_signed'", "P0001");
  await refused(sql, "UPDATE publication.policy_quality_windows SET issued_by='exam' WHERE id='pq_signed'", "P0001");
  // A release rests on a whole paper that passed, and only one on each: it is for that paper's country, and names the models that sat it.
  const release = (id: string, from: string, { checkedBy = from, checkedAt = "checked_at", country = "country", models = "models" } = {}) =>
    `INSERT INTO policy.exam_releases(id,sitting_id,checked_by,fingerprint,country,program,showing,routes,source_ids,languages,fulltext_recipe,interpretation_recipe,models,checked_at,valid_until)
     SELECT '${id}','${from}','${checkedBy}',fingerprint,${country},program,showing,routes,source_ids,languages,fulltext_recipe,interpretation_recipe,${models},${checkedAt},now()
     FROM policy.exam_releases LIMIT 1`;
  await refused(sql, release("pqx_again", sitting), "23505");
  await refused(sql, release("pqx_later", sitting, { checkedAt: "now()" }), "P0001");
  for (const models of ["'{policy-verify=another}'::text[]", "models||'policy-verify=another'::text", "models[2:]"])
    await refused(sql, release("pqx_other", sitting, { models }), "P0001");
  await refused(sql, release("pqx_cn", sitting, { country: "'CN'" }), "P0001");
  await sql`INSERT INTO policy.exam_sittings(id,fingerprint,kind,documents,program,routes) SELECT 'pqs_open',fingerprint,'full',documents,program,routes FROM policy.exam_sittings`;
  await refused(sql, release("pqx_early", "pqs_open"), "P0001");
  await change("checked_by='pqs_open'");
  await refused(sql, "UPDATE policy.exam_sittings SET status='passed',finished_at=now() WHERE id='pqs_open'", "23514");
  await sql`UPDATE policy.exam_sittings SET status='dropped',finished_at=now() WHERE id='pqs_open'`;

  // The site reads the windows and nothing else of the exam.
  const site = sessions.public_read;
  assert.equal((await site`SELECT id FROM publication.policy_quality_windows WHERE id=${given!.id}`).length, 1);
  await refused(site, "UPDATE publication.policy_quality_windows SET revoked=false");
  for (const table of ["exam_papers", "exam_files", "exam_sittings", "exam_releases"]) await refused(site, `SELECT 1 FROM policy.${table}`);

  await assert.rejects(
    command(["hold", "--country", "AR", "--by", "合成操作人", "--reason", "试一试"], { DATABASE_URL_MIGRATE: f.urlFor("worker") }),
    /permission denied/u,
  );
  assert.equal(await command(["hold", "--country", "AR", "--by", "合成操作人", "--reason", "读错了"], setup), "阿根廷的法规考试已停用，收回 1 张资格。");
  assert.match(await status(), /现在：停用着\n {2}停用：合成操作人，.*，读错了\n.*\n {2}没有有效的资格/u);
  assert.equal((await site`SELECT revoked FROM publication.policy_quality_windows WHERE id=${given!.id}`)[0]!.revoked, true);
  await change("revoked_at=NULL,revoked_reason=NULL");
  const lift = () => command(["lift", "--country", "AR", "--by", "合成操作人", "--reason", "改好了"], setup);
  assert.equal(await lift(), "阿根廷的法规考试已恢复，从全卷重新考起。原来停着它的：合成操作人：读错了。");
  assert.equal(await lift(), "阿根廷的法规考试已恢复，从全卷重新考起。原来没有停用。");
  assert.match(await status(), /现在：该考全卷/u);
  rmSync(out, { recursive: true });
});
