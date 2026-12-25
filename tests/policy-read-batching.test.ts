import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createDatabaseAccess } from "@amp/backend/db";
import { newShortId } from "@amp/backend/lib/ids";
import { Policy, PolicyCard, PolicyListQuery } from "@amp/contracts/http/public";
import { installTestConnections } from "./direct-db-fixture.ts";
import { sourcePolicyExample } from "./permission-fixture.ts";
import { appendSourcePolicy } from "../packages/backend/src/sources/permission-store.ts";
import { recordPolicyOriginal } from "../modules/policy/backend/core/originals.ts";
import { POLICY_MODEL_BINDING_VERSION } from "../modules/policy/backend/core/quality-binding.ts";
import { listPolicies, policyDetail, policyScope } from "../modules/policy/backend/read.ts";
import { currentSnapshot, gathered, policyCurrentPublicRecords } from "../modules/policy/backend/current.ts";
import { relatedPoliciesForNews } from "../packages/backend/src/publication/news-related-policies.ts";
import { repairNewsLinks } from "../packages/backend/src/publication/news-link-index.ts";

const access = createDatabaseAccess("test", { DATABASE_URL: process.env.DATABASE_URL, DATABASE_POOL_MAX: "4" }, () => {});
const db = access.dbFor("worker");
// Every tagged statement (and fragment) the reads build through the shared driver handle.
let statements = 0;
/** The text of every tagged statement and fragment since the last reset. */
let texts: string[] = [];
/** The next statement whose text includes `text` waits for `gate`; `reached` fires when it starts waiting. */
let held: { text: string; reached: () => void; gate: Promise<void> } | null = null;
const counted = new Proxy(db, {
  apply(target, self, args) {
    if (Array.isArray(args[0]) && Object.hasOwn(args[0], "raw")) {
      statements++;
      texts.push((args[0] as string[]).join("?"));
      if (held && (args[0] as string[]).join("?").includes(held.text)) {
        const { reached, gate } = held;
        held = null;
        reached();
        return gate.then(() => Reflect.apply(target, self, args));
      }
    }
    return Reflect.apply(target, self, args);
  },
});
const dispose = installTestConnections(counted);
after(async () => {
  dispose();
  await access.close();
});

const complete = () => JSON.parse(readFileSync(new URL("./fixtures/policy-public/complete.json", import.meta.url), "utf8"));
const basicFacts = JSON.parse(readFileSync(new URL("./fixtures/policy-public/basic-facts.json", import.meta.url), "utf8"));
const card = (policy: unknown) => {
  const p = Policy.parse(policy);
  return PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((k) => [k, p[k as keyof typeof p]])));
};

/** A policy source with its permission and an applied catalogue, and `documents` current documents discovered in it. */
async function source(label: string, documents: number) {
  const sourceId = `policy-batch-${label}`,
    host = `${label}.gov.invalid`;
  await db`INSERT INTO sources(id,name,kind,lane) VALUES(${sourceId},${sourceId},'external','policy')`;
  const policy = structuredClone(sourcePolicyExample);
  policy.source_id = sourceId;
  policy.scope = { hosts: [host], path_prefixes: ["/"], document_types: [], excluded_content: [] };
  policy.evidence = policy.evidence.map((e) => ({ ...e, scope: policy.scope }));
  await db.begin((tx) => appendSourcePolicy(tx, null, policy));
  await db`INSERT INTO acquisition.directory_scans(id,source_id,contract_hash,permission_version,contract,state,next_page)
    VALUES(${`scan-${label}`},${sourceId},'h',1,'{}'::jsonb,'complete',1)`;
  const ids: string[] = [];
  for (let n = 0; n < documents; n++) {
    const id = `pol_${newShortId(12)}`,
      url = `https://${host}/decree/${n}`,
      material = `material-${label}-${n}`,
      dto = complete();
    dto.id = id;
    dto.ai_metadata.content_id = id;
    dto.original_url = url;
    await db`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at) VALUES(${material},${sourceId},${material},${url},'t',now(),now())`;
    await db`INSERT INTO article_revisions(article_id,revision,title) VALUES(${material},1,'t')`;
    await db`INSERT INTO acquisition.directory_records(scan_id,record_id,page_number,identity_key,role,url,metadata_hash,first_seen_at,metadata)
      VALUES(${`scan-${label}`},${`record-${n}`},1,${material},'current',${url},'m',now(),'{}'::jsonb)`;
    await db`INSERT INTO acquisition.directory_bindings(scan_id,record_id,material_id,material_revision,wake_hash) VALUES(${`scan-${label}`},${`record-${n}`},${material},1,'w')`;
    const record = await recordPolicyOriginal({
      sourceId,
      permissionVersion: 1,
      identity: { jurisdiction: "AR", authority: sourceId, documentType: "decree", documentNumber: `${label}-${n}`, officialUrl: url },
      versionKey: "original",
      language: "en",
      kind: "original",
      officialTitle: `${dto.original_title} ${label} ${n}`,
      expectedHead: null,
      catalogueClosed: true,
      resources: [
        {
          url,
          mediaType: "text/html",
          attachment: false,
          required: true,
          state: "acquired",
          body: Buffer.from(`<p>Synthetic ${label} ${n}</p>`),
          reason: null,
        },
      ],
    });
    await db`INSERT INTO policy.material_discoveries(expression_id,material_id,source_id,material_revision,discovered_at) VALUES(${record.expressionId},${material},${sourceId},1,now())`;
    const basic = Policy.parse({
      ...basicFacts,
      id,
      ai_metadata: { ...basicFacts.ai_metadata, content_id: id },
      original_url: url,
      summary: null,
      versions: dto.versions.map((v: Record<string, unknown>) => ({ ...v, legal_brief: basicFacts.legal_brief })),
      expressions: dto.expressions,
      selected_policy_version_id: dto.selected_policy_version_id,
      selected_expression_id: dto.selected_expression_id,
      reading: null,
    });
    const quality = `quality-${label}-${n}`;
    await db`INSERT INTO publication.policy_documents(id,first_public_at) VALUES(${id},now())`;
    await db`INSERT INTO publication.policy_quality_windows(id,valid_until,binding_version) VALUES(${quality},now()+interval '1 day',${POLICY_MODEL_BINDING_VERSION})`;
    await db`INSERT INTO publication.policy_editions(id,content_hash,policy_id,native_expression_id,native_revision_id,source_id,permission_version,policy_version_id,source_language,preferred_source_language,
      expression_ids,revision_ids,public_resources,basic_card,basic_detail,complete_card,complete_detail,reading,quality_id)
      VALUES(${`edition-${label}-${n}`},${`${label}-${n}`},${id},${record.expressionId},${record.revisionId},${sourceId},1,${dto.selected_policy_version_id},'en','en',
      ${dto.expressions.map((e: { id: string }) => e.id)},${dto.expressions.map((e: { document_revision_id: string }) => e.document_revision_id)},
      ${db.json([{ url, document_type: "decree", attachment: false }])},${db.json(card(basic))},${db.json(basic)},${db.json(card(dto))},${db.json(dto)},${db.json({})},${quality})`;
    ids.push(id);
  }
  await db`INSERT INTO acquisition.directory_heads(source_id,scan_id,applied_at) VALUES(${sourceId},${`scan-${label}`},now())`;
  return ids;
}

/** The page-numbered list the site asks for (not the cursor form of the open API). */
async function page(query: Record<string, unknown>) {
  const result = await listPolicies(PolicyListQuery.parse(query));
  assert.ok("total" in result);
  return result;
}
/** Readable documents of one policy jurisdiction, as the policy scope reports them. */
async function readable(code: string) {
  const result = await policyScope();
  assert.ok(!Array.isArray(result));
  return result.items.find((item) => item.jurisdiction.code === code)?.readable_count;
}

async function counting<T>(read: () => Promise<T>) {
  await read(); // prepared statements and module state
  statements = 0;
  texts = [];
  const value = await read();
  return { value, statements };
}

test("a policy detail reads its own document only: no scan of every current document and no stored reading text", async () => {
  const [mine] = await source("e", 1);
  const detail = () => policyDetail(mine!);
  const before = await counting(detail);
  assert.equal(before.value.id, mine);
  const read = texts.join("\n");
  // The current snapshot walks every document id; the relations of a document without links read no other document.
  assert.ok(!read.includes("SELECT DISTINCT policy_id FROM publication.policy_editions"), "the detail does not read every current document");
  // The page reads the text a block at a time; the detail only needs how many blocks there are.
  assert.ok(read.includes("jsonb_each(e.reading)"), "the reading text is summarised in the database");
  assert.ok(!/e\.complete_detail,e\.reading\b/.test(read), "no edition's whole reading text is carried through the detail");
  // Finding the reports that link the document reads every public article body; a repeat view re-checks the reports
  // found (none here) instead of scanning all bodies again.
  assert.ok(!read.includes("a.body_html LIKE"), "a repeat view does not scan every article body");
  // Five more documents elsewhere change nothing about one document's reads.
  await source("f", 5);
  const after = await counting(detail);
  assert.equal(after.statements, before.statements);
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id LIKE 'pol_%'`;
});

test("a report page reads only the policies its links cite, not every current document (TASK-0567)", async () => {
  const cited = await source("g", 3);
  const at = new Date("2026-11-01T08:00:00Z"),
    body = `<p>Under <a href="https://g.gov.invalid/decree/1#art-2">the decree</a>, not <a href="https://g.gov.invalid/other">this</a>.</p>`;
  await db`INSERT INTO sources(id,name,kind,config) VALUES('policy-links-news','News','rss','{}')`;
  await db`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_html,raw)
    VALUES('policy-links-report','policy-links-news','policy-links-report','https://news.example.invalid/r','r','en',${at},${at},${at},${body},'{}')`;
  await db`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
    VALUES('policy-links-report','r','policy-links-news','news','https://news.example.invalid/r',${at},${at},${at},${at},'public',true,false,${[]},'r')`;
  const related = () => relatedPoliciesForNews("policy-links-report");
  const unread = await counting(related);
  assert.deepEqual(
    unread.value.map((p) => p.id),
    [cited[1]],
  );
  const read = texts.join("\n");
  assert.ok(!read.includes("SELECT DISTINCT policy_id FROM publication.policy_editions WHERE policy_id>"), "no reading of every current document");
  assert.ok(read.includes("lower(split_part(basic_card->>'original_url'"), "the cited documents are looked up by their official URL");
  // Five more documents elsewhere change nothing about the reads; with the links read, the body is not read either.
  await source("h", 5);
  assert.equal((await counting(related)).statements, unread.statements);
  await repairNewsLinks();
  const indexed = await counting(related);
  assert.deepEqual(
    indexed.value.map((p) => p.id),
    [cited[1]],
  );
  assert.equal(indexed.statements, unread.statements);
  // A withdrawn document leaves the report page at once.
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id=${cited[1]!}`;
  assert.deepEqual(await related(), []);
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id LIKE 'pol_%'`;
});

test("a stored official URL in another spelling is still found by the report that cites it (Codex review #355)", async () => {
  const [doc] = await source("k", 1);
  // The source stored the official URL with an upper-case host and the default port; the report links the plain URL.
  await db`UPDATE publication.policy_editions SET basic_card=jsonb_set(basic_card,'{original_url}','"https://K.GOV.INVALID:443/decree/0"'),
    complete_card=jsonb_set(complete_card,'{original_url}','"https://K.GOV.INVALID:443/decree/0"') WHERE policy_id=${doc!}`;
  const at = new Date("2026-11-01T09:00:00Z"),
    body = `<p>See <a href="https://k.gov.invalid/decree/0">the decree</a>.</p>`;
  await db`INSERT INTO sources(id,name,kind,config) VALUES('policy-links-news-k','News','rss','{}') ON CONFLICT DO NOTHING`;
  await db`INSERT INTO articles(id,source_id,identity_key,url,title,language,published_at,discovered_at,timeline_at,body_html,raw)
    VALUES('policy-links-report-k','policy-links-news-k','policy-links-report-k','https://news.example.invalid/k','k','en',${at},${at},${at},${body},'{}')`;
  await db`INSERT INTO publications(article_id,title,source_id,channel,url,published_at,discovered_at,timeline_at,sort_at,visibility,eligible,selected,tags,search_text)
    VALUES('policy-links-report-k','k','policy-links-news-k','news','https://news.example.invalid/k',${at},${at},${at},${at},'public',true,false,${[]},'k')`;
  await repairNewsLinks();
  assert.deepEqual(
    (await relatedPoliciesForNews("policy-links-report-k")).map((p) => p.id),
    [doc],
  );
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id LIKE 'pol_%'`;
});

test("public policy lists read a page of documents with a fixed number of statements, shared by requests that arrive together", async () => {
  const first = [...(await source("a", 1)), ...(await source("b", 1))];
  const list = () => page({}),
    scope = () => policyScope(),
    records = () => policyCurrentPublicRecords();
  const small = { list: await counting(list), scope: await counting(scope), records: await counting(records) };
  assert.equal(small.list.value.total, 2);
  assert.equal(small.records.value.length, 2);
  // Three times the documents over twice the sources: permissions, heads and catalogue membership are read per page, not per document.
  const more = [...(await source("c", 2)), ...(await source("d", 2))];
  const large = { list: await counting(list), scope: await counting(scope), records: await counting(records) };
  assert.equal(large.list.value.total, 6);
  assert.deepEqual(new Set(large.list.value.items.map((item) => item.id)), new Set([...first, ...more]));
  // Pages of two, read in turn, give the one-page order; a page far past the end is empty (sorted once, not per insert).
  const paged = [];
  for (let n = 1; n <= 3; n++) paged.push(...(await page({ page: n, page_size: 2 })).items.map((item) => item.id));
  assert.deepEqual(
    paged,
    large.list.value.items.map((item) => item.id),
  );
  const beyond = await page({ page: 999_999, page_size: 50 });
  assert.deepEqual([beyond.items.length, beyond.total, beyond.has_more], [0, 6, false]);
  assert.equal(await readable("AR"), 6);
  assert.equal(large.list.statements, small.list.statements);
  assert.equal(large.scope.statements, small.scope.statements);
  assert.equal(large.records.statements, small.records.statements);
  // A jurisdiction page asks for several lists and the scope at once; they share one reading of every document.
  statements = 0;
  const together = await Promise.all([
    page({ jurisdiction: "AR", page_size: 3 }),
    page({ jurisdiction: "AR", theme: "mineral_rights", page_size: 1 }),
    scope(),
  ]);
  assert.equal(together[0].total, 6);
  assert.ok(statements < large.list.statements + large.scope.statements, `${statements} statements for three concurrent reads`);
  // Nothing is kept once a read settles: a withdrawal is gone from the next list, and so is a document dropped from its catalogue.
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id=${first[0]!}`;
  assert.equal((await list()).total, 5);
  await db`UPDATE acquisition.directory_records SET role='history' WHERE scan_id='scan-c' AND record_id='record-0'`;
  assert.equal((await list()).total, 4);
  assert.equal(await readable("AR"), 4);
  // A reading already under way never answers a request that arrives after a withdrawal commits: that request reads
  // again. The first reading is held after it has read the editions (withdrawn still false) and before its next statement.
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve)),
    holding = new Promise<void>((resolve) => (reached = resolve));
  held = { text: "FROM policy.expressions WHERE id=ANY", reached, gate };
  const underway = list();
  await holding;
  await db`UPDATE publication.policy_documents SET withdrawn=true WHERE id=${more[2]!}`;
  const arrived = list();
  release();
  const answer = await arrived;
  assert.equal(answer.total, 3);
  assert.ok(!answer.items.some((item) => item.id === more[2]));
  await underway;
  assert.equal(await readable("AR"), 3);
});

test("requests that arrive together share one read; one that arrives after it started gets a read of its own", async () => {
  let committed = "before",
    reads = 0,
    release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const read = gathered(async () => {
    const seen = committed;
    if (++reads === 1) await gate;
    if (reads === 3) throw new Error("synthetic read failure");
    return seen;
  });
  const [first, second] = [read(), read()];
  // Committed before the read starts: both answers have it.
  committed = "in time";
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  // Committed once it is under way: whoever asks from now on has it, without waiting for the first read.
  committed = "later";
  assert.equal(await read(), "later");
  release();
  assert.deepEqual(await Promise.all([first, second]), ["in time", "in time"]);
  assert.equal(reads, 2);
  // Nothing is kept, a failure neither.
  await assert.rejects(read(), /synthetic/);
  assert.equal(await read(), "later");
});

test("a stored card is checked once; one changed in place, by hand included, is shown at once (TASK-1072)", async () => {
  await db`UPDATE publication.policy_documents SET withdrawn=true`;
  const [mine, other] = (await source("m", 2)) as [string, string];
  const cards = async () => new Map((await currentSnapshot()).views.map(({ row, card }) => [row.policy_id, card]));
  const first = await cards(),
    again = await cards();
  assert.deepEqual([...first.keys()].sort(), [mine, other].sort());
  for (const id of [mine, other]) assert.equal(again.get(id), first.get(id), "nothing changed: the very card checked before");

  const title = (text: string) => db`UPDATE publication.policy_editions SET basic_card=jsonb_set(basic_card,'{title}',${db.json(text)}),
    complete_card=jsonb_set(complete_card,'{title}',${db.json(text)}) WHERE policy_id=${mine}`;
  await title("改过的标题");
  const corrected = await cards();
  assert.equal(corrected.get(mine)!.title, "改过的标题");
  assert.equal(corrected.get(other), first.get(other), "only the changed one is read again");

  // Who may read it is asked every time, whether or not its card was read before.
  const withdraw = (withdrawn: boolean) => db`UPDATE publication.policy_documents SET withdrawn=${withdrawn} WHERE id=${mine}`;
  await withdraw(true);
  assert.deepEqual([...(await cards()).keys()], [other]);
  await title("下架时改的标题");
  await withdraw(false);
  assert.equal((await cards()).get(mine)!.title, "下架时改的标题");
  await db`UPDATE publication.policy_documents SET withdrawn=true`;
});

test("a list page keeps only the entries up to the page asked for, in list order", async () => {
  const { firstListed } = await import("../modules/policy/backend/read.ts");
  type Entry = { key: string; card: { id: string } };
  const all: Entry[] = Array.from({ length: 500 }, (_, i) => ({ key: `1:2026-0${1 + ((i * 7) % 9)}`, card: { id: `p${(i * 37) % 500}` } }));
  const order = (a: Entry, b: Entry) => (a.key === b.key ? (a.card.id < b.card.id ? 1 : -1) : a.key < b.key ? 1 : -1);
  for (const keep of [1, 7, 21, 600]) {
    const first = firstListed<Entry>(keep);
    let peak = 0;
    for (const entry of all) {
      first.add(entry);
      peak = Math.max(peak, first.items.length);
    }
    assert.ok(peak <= 2 * keep + 64, `held ${peak} for a page bound of ${keep}`);
    assert.deepEqual(first.take(), [...all].sort(order).slice(0, keep));
  }
});

test("a page far past the end costs linear element writes, even with input in reverse list order", async () => {
  const { firstListed } = await import("../modules/policy/backend/read.ts");
  type Entry = { key: string; card: { id: string } };
  const n = 20_000;
  // Oldest first: every entry belongs before all the ones already held (the worst case for insertion at the front).
  const reversed: Entry[] = Array.from({ length: n }, (_, i) => ({ key: `1:${String(i).padStart(6, "0")}`, card: { id: `p${i}` } }));
  for (const keep of [n * 50, 21]) {
    // Count every element write into the buffer (push, sort write-back): shifting at the front would be quadratic.
    let writes = 0;
    const counted = new Proxy([] as Entry[], {
      set(target, property, value) {
        if (property !== "length") writes++;
        return Reflect.set(target, property, value);
      },
    });
    const first = firstListed<Entry>(keep, counted);
    for (const entry of reversed) first.add(entry);
    const page = first.take();
    assert.ok(writes <= 4 * n, `${writes} writes for ${n} entries (keep ${keep})`);
    assert.equal(page.length, Math.min(keep, n));
    assert.equal(page[0]!.card.id, `p${n - 1}`, "newest first");
  }
});
