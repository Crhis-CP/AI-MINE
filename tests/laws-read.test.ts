// 法律法规读取侧接数据库（TASK-1070）：人工下架立即不见，同一份只留一份，官网换了内容要标出来，库读不通不拿底账顶。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createDatabaseAccess } from "@amp/backend/db";
import * as contract from "@amp/contracts/http/laws";
import { Policy, PolicyCard } from "@amp/contracts/http/public";
import { normalizeSourceTime } from "@amp/contracts/time-assertion";
import { LAW_REGISTER_PUBLIC, type LawDocument } from "@amp/industry/laws";
import { recordPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { POLICY_MODEL_BINDING_VERSION } from "../modules/policy/backend/core/quality-binding.ts";
import {
  lawBrief,
  lawChanges,
  lawDates,
  lawDocuments,
  lawFindings,
  lawLlms,
  lawProgress,
  lawRuleSet,
  lawRuleSets,
  lawSitemap,
} from "../modules/policy/backend/laws/read.ts";
import { LAW_REGISTER, type Register } from "../modules/policy/backend/laws/register.ts";
import { appendSourcePolicy } from "../packages/backend/src/sources/permission-store.ts";
import { installTestConnections } from "./direct-db-fixture.ts";
import { sourcePolicyExample } from "./permission-fixture.ts";

const access = createDatabaseAccess("test", { DATABASE_URL: process.env.DATABASE_URL, DATABASE_POOL_MAX: "4" }, () => {});
const db = access.dbFor("worker");
let unreachable = false;
/** 发给数据库的每一句。 */
let asked: string[] = [];
const dispose = installTestConnections(
  new Proxy(db, {
    apply(target, self, args) {
      // biome-ignore lint/suspicious/noThenProperty: 和真的驱动一样，等它回答时才报错
      if (unreachable) return { then: (_answer: unknown, fail: (error: Error) => void) => fail(new Error("connection refused")) };
      if (Object.hasOwn(args[0], "raw")) asked.push((args[0] as string[]).join("?"));
      return Reflect.apply(target, self, args);
    },
  }),
);
after(async () => {
  dispose();
  await access.close();
});

const HOST = "laws.gov.invalid";
const at = (path: string) => `https://${HOST}/${path}`;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));
const cardOf = (policy: Policy) => PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((key) => [key, policy[key as keyof Policy]])));

before(async () => {
  await db`INSERT INTO sources(id,name,kind,lane) VALUES('laws-source','laws-source','external','policy')`;
  const policy = { ...structuredClone(sourcePolicyExample), source_id: "laws-source" };
  policy.scope = { hosts: [HOST], path_prefixes: ["/"], document_types: [], excluded_content: [] };
  policy.evidence = policy.evidence.map((evidence) => ({ ...evidence, scope: policy.scope }));
  await db.begin((tx) => appendSourcePolicy(tx, null, policy));
});

const heads = new Map<string, string>();
/** 库里一份文书的一版：released 是取得的日子，text 是官方原文；给了 read 就另有一份合格的完整解读。 */
async function capture(id: string, released: string, text: string, more: object = {}, read: object | null = null) {
  const url = at(id);
  const record = await recordPolicyOriginal({
    sourceId: "laws-source",
    permissionVersion: 1,
    identity: { jurisdiction: "AR", authority: "示例机关", documentType: "decree", documentNumber: id, officialUrl: url },
    versionKey: "original",
    language: "es",
    kind: "original",
    officialTitle: `Decreto ${id}`,
    expectedHead: heads.get(id) ?? null,
    catalogueClosed: true,
    resources: [
      { url, mediaType: "text/html", attachment: false, required: true, state: "acquired", body: Buffer.from(`${text}<!-- ${released} -->`), reason: null },
    ],
  });
  heads.set(id, record.revisionId);
  const full = fixture("complete");
  const shared = {
    id,
    original_url: url,
    versions: full.versions,
    expressions: full.expressions,
    selected_policy_version_id: full.selected_policy_version_id,
    selected_expression_id: full.selected_expression_id,
    ...more,
  };
  const marked = (base: { ai_metadata: object; legal_brief: object }) => ({ ...base, ...shared, ai_metadata: { ...base.ai_metadata, content_id: id } });
  const facts = fixture("basic-facts");
  const basic = Policy.parse({
    ...marked(facts),
    versions: full.versions.map((version: object) => ({ ...version, legal_brief: facts.legal_brief })),
    reading: null,
  });
  const detail = read && Policy.parse({ ...marked(full), ...read });
  const quality = read && `quality-${id}`;
  if (quality)
    await db`INSERT INTO publication.policy_quality_windows(id,valid_until,binding_version) VALUES(${quality},now()+interval '1 day',${POLICY_MODEL_BINDING_VERSION})`;
  const reading = {
    original: {
      revision: record.revisionId,
      language: "es",
      mode: "original",
      blocks: [{ block_id: "b1", kind: "paragraph", text, table_rows: null, evidence_ids: [], links: [] }],
    },
  };
  await db`INSERT INTO publication.policy_documents(id,first_public_at) VALUES(${id},now()) ON CONFLICT DO NOTHING`;
  await db`INSERT INTO publication.policy_editions(id,content_hash,policy_id,native_expression_id,native_revision_id,source_id,permission_version,policy_version_id,source_language,preferred_source_language,
    expression_ids,revision_ids,public_resources,basic_card,basic_detail,complete_card,complete_detail,reading,quality_id,released_at,original_content_key)
    VALUES(${`${id}@${released}`},${`${id}@${released}`},${id},${record.expressionId},${record.revisionId},'laws-source',1,${full.selected_policy_version_id},'es','es',
    ${full.expressions.map((e: { id: string }) => e.id)},${full.expressions.map((e: { document_revision_id: string }) => e.document_revision_id)},
    ${db.json([{ url, document_type: "decree", attachment: false }])},${db.json(cardOf(basic))},${db.json(basic)},${detail && db.json(cardOf(detail))},${detail && db.json(detail)},
    ${db.json(reading)},${quality},${released}::timestamptz,${released})`;
}

const said = { clause: "第1条", quote: "texto oficial" };
const doc = (id: string, path: string, more: Partial<LawDocument> = {}): LawDocument => ({
  id,
  place: "AR",
  kind: "rule",
  instrument: "总统令",
  number: `${id}/2026`,
  authority: "总统府",
  title: `示例 ${id}`,
  original_title: null,
  language: "es",
  url: at(path),
  dates: { published: "2026-12-01" },
  checked: { on: "2026-12-10", sha256: "0".repeat(64) },
  importance: 3,
  themes: ["tax_finance"],
  headline: `结论 ${id}`,
  changes: [{ rule: "fee", change: "new", now: "每年交", from: `2026-12-0${id.length}`, ...said }],
  ...more,
});
const register: Register = {
  sets: [
    {
      id: "fees",
      place: "AR",
      name: "示例年费",
      name_en: "Sample fees",
      summary: "示例",
      groups: [{ title: "交多少", title_en: "How much", rules: [{ id: "fee", item: "交多少" }] }],
      facts: ["fee"],
    },
  ],
  coverage: [{ place: "AR", until: "2026-12-22", how: "示例" }],
  documents: [doc("a", "pol_kept"), doc("bb", "pol_gone"), doc("ccc", "pol_moved"), doc("dddd", "nowhere")],
};
const options = { register, now: new Date("2026-12-23T02:00:00Z") };
const documents = async (more = options) => contract.V3LawDocuments.parse(await lawDocuments(contract.LawDocumentsQuery.parse({ page_size: 100 }), more));

test("库里一份文书也没有，照常给底账；底账收起来以后，七种回答都是空的，站点地图和说明里也没有", async () => {
  assert.deepEqual((await documents()).items.map((row) => row.id).sort(), ["a", "bb", "ccc", "dddd"]);
  // 不给定底账时读公开的那一份：开关开着，读者看得到的就是整份底账。
  assert.equal(LAW_REGISTER_PUBLIC, true);
  assert.equal((await documents({ now: options.now } as typeof options)).total, LAW_REGISTER.documents.length);
  const none = { sets: [], documents: [], coverage: [] };
  const closed = { now: options.now, register: none };
  assert.equal((await documents(closed)).total, 0);
  const changes = contract.V3LawChanges.parse(await lawChanges(contract.LawChangesQuery.parse({}), closed));
  assert.deepEqual([changes.lead, changes.recent, changes.earlier, changes.coverage], [null, [], [], []]);
  assert.deepEqual(contract.V3LawRuleSets.parse(await lawRuleSets(contract.LawRuleSetsQuery.parse({}), closed)).items, []);
  assert.equal(await lawRuleSet({ id: "fees" }, closed), null);
  await assert.rejects(lawBrief("a", closed), { status: 404 });
  const progress = contract.V3LawProgress.parse(await lawProgress({ ids: "a,fees" }, closed));
  assert.deepEqual([progress.items, progress.unavailable_ids], [[], ["a", "fees"]]);
  assert.deepEqual([await lawSitemap(closed), lawLlms(none), await lawFindings(options.now.getTime(), none)], [[], {}, []]);
});

test("人工下架立即算数，官网换了内容标出来并报警，同一份只列一次", async () => {
  await capture("pol_kept", "2026-12-05T00:00:00Z", "Texto original");
  // 只动了排版的新一版，不算换内容。
  await capture("pol_kept", "2026-12-15T00:00:00Z", "Texto   original\n");
  await capture("pol_gone", "2026-12-05T00:00:00Z", "Texto");
  await capture("pol_moved", "2026-12-05T00:00:00Z", "Plazo: 30 días");
  await capture("pol_moved", "2026-12-15T00:00:00Z", "Plazo: 60 días");
  await capture("pol_plain", "2026-12-15T00:00:00Z", "Pesca deportiva");
  // 没有解读，生效日是程序按一般规则推算的。
  const effective = normalizeSourceTime(
    {
      meaning: "effective",
      raw: "x",
      local_date: "2026-12-20",
      local_time: null,
      timezone: null,
      utc: null,
      precision: "date",
      basis: "推算",
      condition_text: null,
    },
    { instantBasis: null, timezoneEvidence: null },
  );
  await capture("pol_mining", "2026-12-15T00:00:00Z", "Minería", {
    importance: 3,
    dates: [{ ...effective, event_kind: "entry_into_force", occurrence: "planned" }],
  });
  const amends = { relation: "updates", target_policy_id: null, target_citation: "Decreto pol_kept", evidence_ids: ["e1"] };
  await capture("pol_read", "2026-12-15T00:00:00Z", "Minería", {}, { headline_zh: "示例：自动解读", instrument_label: "总统令", relationships: [amends] });
  await db`INSERT INTO publication.policy_relations(source_edition_id,source_policy_id,target_edition_id,target_policy_id,target_original_key,relation,target_citation,evidence_ids)
    VALUES('pol_read@2026-12-15T00:00:00Z','pol_read','pol_kept@2026-12-15T00:00:00Z','pol_kept','2026-12-15T00:00:00Z','updates','Decreto pol_kept',${["e1"]})`;
  await db`INSERT INTO publication.policy_threads(id,anchor_policy_id) VALUES('laws-thread','pol_kept')`;

  const listed = async () => Object.fromEntries((await documents()).items.map((row) => [row.id, row]));
  const rows = await listed();
  assert.deepEqual(Object.keys(rows).sort(), ["a", "bb", "ccc", "dddd", "pol_mining", "pol_read"]);
  assert.deepEqual(
    ["a", "bb", "ccc", "dddd"].map((id) => rows[id]!.original_changed),
    [false, false, true, false],
  );
  assert.deepEqual([rows.pol_mining!.basis, rows.pol_read!.basis, rows.pol_read!.headline], ["basic", "automatic", "示例：自动解读"]);

  // 库里的编号和底账的编号打开的是同一份；没列进单子的也打得开。
  const kept = contract.V3LawBrief.parse(await lawBrief("pol_kept", options));
  assert.deepEqual([kept.id, kept.policy_id, kept.basis, kept.checked_on], ["a", "pol_kept", "register", "2026-12-10"]);
  assert.equal(kept.content_version, contract.V3LawBrief.parse(await lawBrief("a", options)).content_version);
  const plain = contract.V3LawBrief.parse(await lawBrief("pol_plain", options));
  assert.deepEqual([plain.id, plain.basis, plain.changes, plain.points], ["pol_plain", "basic", [], []]);
  assert.deepEqual([rows.pol_mining!.effective, rows.pol_mining!.status], ["2026-12-20", "unknown"]);
  assert.deepEqual(contract.V3LawBrief.parse(await lawBrief("pol_mining", options)).derived, [{ value: "2026-12-20", how: "推算" }]);
  // 改了哪份、前后有哪几份：并进底账的，指向底账那一份。
  const read = contract.V3LawBrief.parse(await lawBrief("pol_read", options));
  assert.deepEqual([read.basis, read.relations.map((one) => [one.relation, one.document?.id])], ["automatic", [["updates", "a"]]]);
  assert.deepEqual(read.path.map((step) => step.document.id).sort(), ["a", "pol_read"]);
  await assert.rejects(lawBrief("nothing", options), { status: 404 });

  // 链到这份官方原文的公开报道，底账的文件也有；报道撤下就不再列。
  const found = new Date("2026-12-20T08:00:00Z");
  await db`INSERT INTO sources(id,name,kind,config) VALUES('laws-news','laws-news','rss','{}')`;
  await db`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_html,body_text,raw)
    VALUES('laws-report','laws-news','laws-report','https://news.gov.invalid/1','报道','es',${found},${found},${found},${`<a href="${at("nowhere")}">x</a>`},'x','{}')`;
  await db`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
    VALUES('laws-report','示例报道','laws-news','news','https://news.gov.invalid/1',${found},${found},${found},${found},'public',true,false,${[]},'x')`;
  assert.deepEqual(contract.V3LawBrief.parse(await lawBrief("dddd", options)).reports, [{ id: "laws-report", title: "示例报道" }]);
  await db`UPDATE publications SET visibility='withdrawn' WHERE article_id='laws-report'`;
  assert.deepEqual(contract.V3LawBrief.parse(await lawBrief("dddd", options)).reports, []);

  const [finding, ...others] = await lawFindings(options.now.getTime(), register);
  assert.deepEqual([finding!.key, others], ["laws-original-changed:ccc:2026-12-10", []]);
  assert.ok((await lawSitemap(options)).some((entry) => entry.loc === "/policies/bb"));

  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id IN ('pol_gone','pol_read')`;
  assert.deepEqual(Object.keys(await listed()).sort(), ["a", "ccc", "dddd", "pol_mining"]);
  for (const id of ["bb", "pol_gone", "pol_read"]) await assert.rejects(lawBrief(id, options), { status: 410 }, id);
  const everywhere = JSON.stringify([
    await lawChanges(contract.LawChangesQuery.parse({}), options),
    await lawDates(contract.LawDatesQuery.parse({}), options),
    await lawRuleSets(contract.LawRuleSetsQuery.parse({ q: "交多少" }), options),
    await lawRuleSet({ id: "fees" }, options),
    await lawBrief("a", options),
    await lawProgress({ ids: "a,fees" }, options),
    await lawSitemap(options),
  ]);
  assert.ok(!/结论 bb|"bb"|\/bb"|pol_gone|bb\/2026/.test(everywhere), "下架的那份哪里都不出现");
  const asked = await lawProgress({ ids: "pol_kept,bb,pol_gone" }, options);
  assert.deepEqual([asked.items.map((item) => item.id), asked.moved, asked.unavailable_ids], [["a"], [{ from: "pol_kept", to: "a" }], ["bb", "pol_gone"]]);
});

test("一份解读读不出来，只有它自己少了日子，单子照常打开，并留下记录", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  await capture("pol_torn", "2026-12-15T00:00:00Z", "Minería", { importance: 3 }, { headline_zh: "示例：读不出来的", instrument_label: "总统令" });
  await db`UPDATE publication.policy_editions SET complete_detail='{}' WHERE policy_id='pol_torn'`;
  const rows = (await documents()).items;
  const torn = rows.find(({ id }) => id === "pol_torn")!;
  assert.deepEqual([torn.headline, torn.basis, torn.effective, torn.next], ["示例：读不出来的", "basic", null, null]);
  assert.ok(rows.some(({ id }) => id === "a"));
  assert.match(String(logged.mock.calls[0]?.arguments[0]), /unreadable in the law lists.*pol_torn@/);
});

test("没变过的正文信息不重读；换了一版、改了一行、过了一天，下一次就算数（TASK-1072）", async () => {
  const read = async (more?: typeof options) => {
    asked = [];
    const rows = Object.fromEntries((await documents(more)).items.map((row) => [row.id, row]));
    return { rows, texts: asked.filter((text) => /basic_detail->|'blocks'/.test(text)) };
  };
  await read();
  const again = await read();
  assert.deepEqual(again.texts, [], "一样也没变，正文一句也不问");
  assert.equal(again.rows.a!.original_changed, false);

  await capture("pol_kept", "2026-12-20T00:00:00Z", "Texto nuevo");
  const renewed = await read();
  assert.equal(renewed.rows.a!.original_changed, true, "官网换了内容");
  assert.equal(renewed.texts.length, 3, "新一版的日子，和要比的两版原文");
  assert.deepEqual((await read()).texts, [], "比过的两版不再比");
  await db`UPDATE publication.policy_editions SET basic_card=jsonb_set(basic_card,'{title}','"人工改过的标题"') WHERE policy_id='pol_mining'`;
  assert.equal((await read()).rows.pol_mining!.title, "人工改过的标题");
  await db`UPDATE publication.policy_editions SET source_language='pt' WHERE policy_id='pol_mining'`;
  assert.equal((await read()).rows.pol_mining!.language, "pt");

  const before = { ...options, now: new Date("2026-12-19T02:00:00Z") };
  assert.deepEqual([(await read(before)).rows.pol_mining!.status, (await read()).rows.pol_mining!.status], ["not_in_force", "unknown"]);
});

test("读者一页同时要的几样合着读一次，答的和分开读一样", async () => {
  const home = [
    () => lawChanges(contract.LawChangesQuery.parse({})),
    () => lawDates(contract.LawDatesQuery.parse({})),
    () => lawRuleSets(contract.LawRuleSetsQuery.parse({})),
  ];
  const readings = () => asked.filter((text) => text.includes("d.withdrawn AND")).length;
  asked = [];
  const together = await Promise.all(home.map((one) => one()));
  assert.equal(readings(), 1);
  const apart = [];
  for (const one of home) apart.push(await one());
  assert.equal(readings(), 4);
  const said = (answers: { content_version: string }[]) => answers.map((answer) => answer.content_version);
  assert.deepEqual(said(together), said(apart));
});

test("数据库读不通就报错，不拿底账假装完整", async () => {
  unreachable = true;
  try {
    await assert.rejects(documents(), /connection refused/);
    await assert.rejects(lawBrief("a", options), /connection refused/);
  } finally {
    unreachable = false;
  }
});
