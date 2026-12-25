import "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { POLICY_SOURCES, type PolicySource } from "@amp/industry/policy-sources";
import { createSource, saveSourcePolicy, updateSource } from "@amp/backend/admin/sources";
import { readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { config } from "@amp/backend/config";
import { stopBoss } from "@amp/backend/jobs/queue";
import { closeDb, sql } from "@amp/backend/db";
import { seedPolicySources } from "../scripts/seed.ts";
import {
  applyPolicySettings,
  disablePolicySources,
  enablePolicySources,
  listPolicySources,
  parsePolicySourceArgs,
  permitPolicyHosts,
  selectPolicySources,
} from "../scripts/policy-sources.ts";

let requests = 0;
const server = http.createServer((req, res) => {
  requests++;
  if (req.url === "/robots.txt") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("User-agent: *\nAllow: /\n");
    return;
  }
  if (req.url?.startsWith("/slow")) {
    res.writeHead(503, { "retry-after": "60", "content-type": "text/plain" });
    res.end("temporarily unavailable");
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  if (req.url?.startsWith("/doc/")) {
    res.end('<p class="kind">合成公报</p><h1>合成矿业管理办法</h1><p class="number">合成令第1号</p><p class="body">第一条 为了合成测试，制定本办法。</p>');
    return;
  }
  res.end(req.url?.startsWith("/empty") ? "<p>没有文书</p>" : '<ul><li><a href="/doc/1">合成矿业管理办法第一号</a></li></ul>');
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await stopBoss();
  await closeDb();
});
const entry = (n: number, overrides: Partial<PolicySource> = {}): PolicySource => ({
  ...POLICY_SOURCES[0]!,
  id: `CN-${900 + n}`,
  jurisdiction: "CN",
  authority: { zh: "合成机关", original: "Fixture" },
  name: { zh: `合成栏目${n}`, original: `Fixture ${n}` },
  entry: `${base}/ok/${n}`,
  listed_url: `${base}/ok/${n}`,
  status: "ready",
  terms: "open",
  hold: null,
  collect: { kind: "web_list", config: { url: `${base}/ok/${n}`, itemSelector: "li", linkSelector: "a[href]", language: "zh-CN" } },
  ...overrides,
});
const id = (e: PolicySource) => `policy-${e.id.toLowerCase()}`;
const createFixtureSource = (e: PolicySource, lane: "news" | "policy" = "news", prefix = "/") =>
  createSource(
    {
      id: id(e),
      name: e.name.zh,
      kind: e.collect!.kind,
      config: e.collect!.config,
      permission_scope: { hosts: ["127.0.0.1"], path_prefixes: [prefix], document_types: [], excluded_content: [] },
      attachments_in_scope: true,
    },
    "fixture",
    { lane },
  );
const source = async (e: PolicySource) => (await sql`SELECT * FROM sources WHERE id=${id(e)}`)[0]!;
const snapshot = async () => ({
  sources: await sql`SELECT * FROM sources ORDER BY id`,
  policies: await sql`SELECT * FROM sources.source_policy_versions ORDER BY source_id,permission_version`,
  audit: await sql`SELECT * FROM audit_log ORDER BY id`,
});

test("policy initialization grants reviewed uses, stays disabled, and preserves existing operator edits", async () => {
  const open = entry(1),
    restricted = entry(2, { status: "needs_overseas", terms: "restricted" });
  const entries = [open, restricted, entry(3, { status: "needs_reader" }), entry(4, { status: "reference_only", collect: null })];
  const result = await seedPolicySources(entries);
  assert.deepEqual(result.added, { ready: 1, needs_overseas: 1 });
  assert.equal(result.skipped.waitingReader, 1);
  assert.equal(result.skipped.noConfiguration, 1);
  for (const e of [open, restricted]) {
    const row = await source(e),
      p = await readCurrentSourcePolicy(id(e));
    assert.deepEqual(
      [row.lane, row.enabled, row.health, row.next_fetch_at, row.interval_minutes, row.tier, row.syndicate_fulltext],
      ["policy", false, "paused", null, 360, "T1", false],
    );
    assert.deepEqual(p?.scope.hosts, ["127.0.0.1"]);
    assert.equal(p?.evidence[0]?.kind, "owner_declared");
    assert.equal(p?.permission_version, 1);
    assert.equal(p?.attachments_in_scope, true);
    for (const [purpose, decision] of Object.entries(p!.permissions))
      assert.equal(decision, e.terms !== "open" && ["public_original_fulltext", "public_translation"].includes(purpose) ? "deny" : "allow");
  }
  await sql`UPDATE sources SET name='人工名称', enabled=true, next_fetch_at='2100-01-01', updated_at=now() WHERE id=${id(open)}`;
  const before = await snapshot();
  assert.deepEqual((await seedPolicySources(entries)).added, { ready: 0, needs_overseas: 0 });
  assert.deepEqual(await snapshot(), before, "reseeding writes neither sources nor permission/audit rows");
  assert.equal(requests, 0, "initialization never fetches");
});

test("same-address entries skip duplication and malformed batch config is rejected before the first insertion", async () => {
  const first = entry(5),
    duplicate = entry(6, { collect: first.collect, entry: first.entry });
  const result = await seedPolicySources([first, duplicate]);
  assert.deepEqual(result.duplicates, [{ id: id(duplicate), existingId: id(first) }]);
  const good = entry(7),
    bad = entry(8, { collect: { kind: "web_list", config: { url: `${base}/bad`, madeUpConfig: true } } });
  const before = await snapshot();
  await assert.rejects(() => seedPolicySources([good, bad]), /unsupported|不支持|配置/i);
  assert.deepEqual(await snapshot(), before);
});

test("selection is explicit and bounded; dry run previews without changing source, permission or audit state or enabling", async () => {
  const e = entry(9);
  assert.throws(() => selectPolicySources([e], {}), /请选择/);
  assert.throws(
    () =>
      selectPolicySources(
        Array.from({ length: 11 }, (_, i) => entry(20 + i)),
        { country: "CN" },
      ),
    /1至10/,
  );
  assert.throws(() => parsePolicySourceArgs(["enable", "--country", "CN", "--limit", "NaN"]), /整数/);
  await seedPolicySources([e]);
  const before = await snapshot(),
    beforeRequests = requests;
  const result = await enablePolicySources([e], { ids: [e.id], dryRun: true });
  assert.equal(result.ok, true);
  assert.equal(result.results[0]?.status, "would_enable");
  assert.equal(result.results[0]?.count, 1);
  assert.equal(requests, beforeRequests + 2, "the first preview checks robots and then the source list");
  assert.deepEqual(await snapshot(), before);
});

test("live fixture preview enables only eligible policy sources and writes separate preview/update audit", async () => {
  const ok = entry(10),
    empty = entry(11, { entry: `${base}/empty`, collect: { kind: "web_list", config: { url: `${base}/empty`, itemSelector: "li", linkSelector: "a[href]" } } });
  const held = entry(12, { hold: "等待同主机限速" }),
    overseas = entry(13, { status: "needs_overseas" }),
    news = entry(14);
  await seedPolicySources([ok, empty, held, overseas]);
  await createFixtureSource(news);
  const result = await enablePolicySources([ok, empty, held, overseas, news], { country: "CN", limit: 5 });
  assert.equal(result.ok, false);
  assert.equal(result.results.filter((r) => r.status === "enabled").length, 1);
  assert.equal((await source(ok)).enabled, true);
  assert.ok((await source(ok)).next_fetch_at);
  const [boundPreview] =
    await sql`SELECT status,config_hash,permission_version FROM sources.source_previews WHERE source_id=${id(ok)} ORDER BY id DESC LIMIT 1`;
  assert.equal(boundPreview?.status, "succeeded");
  assert.equal(boundPreview.permission_version, (await readCurrentSourcePolicy(id(ok)))!.permission_version);
  for (const e of [empty, held, overseas, news]) assert.equal((await source(e)).enabled, false);
  assert.equal((await source(news)).lane, "news");
  const actions = await sql`SELECT action FROM audit_log WHERE subject=${`source:${id(ok)}`} ORDER BY id`;
  assert.deepEqual(
    actions.map((r) => r.action),
    ["source.create", "source.preview", "source.update"],
  );
  const listed = await listPolicySources([ok, news]);
  assert.equal(listed[0]?.source?.enabled, true);
  assert.equal(listed[1]?.source, null, "news rows cannot enter the policy listing");
  const denied = entry(15, { entry: `${base}/landing` });
  await createFixtureSource(denied, "policy", "/landing");
  const callsBeforeDenied = requests;
  assert.equal((await enablePolicySources([denied], { ids: [denied.id] })).ok, false);
  assert.equal(requests, callsBeforeDenied, "permission must cover the actual collection URL, not only the catalogue page");
});

/** Settings that read the fixture's document page; `marker` is what the page has to say to be taken for one, `body` where its text stands. */
const reading = (n: number, marker = "^合成公报$", body = ".body"): PolicySource["collect"] => ({
  kind: "web_list",
  config: {
    ...entry(n).collect!.config,
    policyProfile: {
      version: 1,
      officialRole: {
        kind: "official_original",
        evidenceUrl: "https://gazette.example.org/",
        basis: "合成测试",
        singleObjectPattern: "^http://127\\.0\\.0\\.1:\\d+/doc/\\d+$",
      },
      identityMarker: { selector: ".kind", pattern: marker },
      titleSelector: "h1",
      numberSelector: ".number",
      originalLinkSelector: null,
      versionSelector: null,
      identity: {
        jurisdiction: { value: "CN", evidenceUrl: "https://gazette.example.org/", basis: "合成测试" },
        authority: { value: "合成机关", evidenceUrl: "https://gazette.example.org/", basis: "合成测试" },
        documentType: null,
      },
      language: "zh-CN",
      kind: "original",
      recheckMinutes: 10080,
      extraction: { bodySelector: body, attachmentSelector: null, maxBytes: 100_000, maxResources: 5, maxPages: 5, maxTextBytes: 100_000 },
    },
  },
});

test("a stored source gets the further hosts of its publisher in its permission, and nothing that is denied there", async () => {
  const before = entry(17, { terms: "restricted" }),
    e = { ...before, other_hosts: ["files.example.org"] },
    seeded = entry(18, { other_hosts: ["files.example.org"] });
  await seedPolicySources([before, seeded]);
  assert.deepEqual((await readCurrentSourcePolicy(id(seeded)))!.scope.hosts, ["127.0.0.1", "files.example.org"]);
  assert.deepEqual((await listPolicySources([e]))[0]!.behind, { settings: [], hosts: ["files.example.org"] });
  assert.deepEqual((await permitPolicyHosts([e], { ids: [e.id], dryRun: true })).results, [{ id: e.id, status: "would_permit", hosts: ["files.example.org"] }]);
  assert.equal((await readCurrentSourcePolicy(id(e)))!.permission_version, 1);
  assert.equal((await permitPolicyHosts([e], { ids: [e.id] })).results[0]!.status, "permitted");
  const permitted = (await readCurrentSourcePolicy(id(e)))!;
  assert.deepEqual([permitted.permission_version, permitted.scope.hosts], [2, ["127.0.0.1", "files.example.org"]]);
  const added = permitted.evidence.at(-1)!;
  assert.deepEqual([permitted.permissions.public_original_fulltext, permitted.permissions.fetch], ["deny", "allow"]);
  assert.deepEqual(
    [added.scope.hosts, added.capabilities.includes("fetch"), added.capabilities.includes("public_original_fulltext")],
    [["files.example.org"], true, false],
  );
  assert.equal((await permitPolicyHosts([e], { ids: [e.id] })).results[0]!.status, "unchanged");
  // What a person has decided since is not changed unasked.
  await saveSourcePolicy(
    id(e),
    { policy: { ...permitted, scope: { ...permitted.scope, hosts: ["127.0.0.1"] } }, expectedVersion: 2, reason: "人工收紧" },
    "owner@example",
  );
  const refused = await permitPolicyHosts([e], { ids: [e.id] });
  assert.equal(refused.ok, false);
  assert.match(refused.results[0]!.reason!, /owner@example/);
  assert.equal((await readCurrentSourcePolicy(id(e)))!.permission_version, 3);
  assert.equal((await permitPolicyHosts([e], { ids: [e.id], overManual: true })).results[0]!.status, "permitted");
});

test("the registry's settings replace a stored source's once its list and newest document read with them, and it is enabled only with those", async () => {
  const before = entry(19),
    e = { ...before, collect: reading(19) },
    wrong = { ...before, collect: reading(19, "^别的刊物$") },
    moved = { ...before, collect: reading(19, "^合成公报$", ".text") };
  await seedPolicySources([before]);
  const stored = async () => (await source(e)).config as Record<string, unknown>;
  assert.deepEqual((await listPolicySources([e]))[0]!.behind!.settings.slice(0, 2), ["policyProfile.extraction", "policyProfile.identity"]);
  const early = await enablePolicySources([e], { ids: [e.id] });
  assert.match(early.results[0]!.reason!, /先用 list 核对/);

  const unread = await applyPolicySettings([wrong], { ids: [wrong.id] });
  assert.equal(unread.ok, false, "the list reads, its newest document is not what the registry says");
  const empty = await applyPolicySettings([moved], { ids: [moved.id] });
  assert.match(empty.results[0]!.reason!, /正文没有读通/, "title and marker still read, the text stands somewhere else by now");
  assert.equal((await stored()).policyProfile, undefined);

  const planned = await applyPolicySettings([e], { ids: [e.id], dryRun: true });
  assert.equal(planned.results[0]!.status, "would_apply");
  assert.deepEqual(planned.results[0]!.newest, {
    url: `${base}/doc/1`,
    told: { title: "合成矿业管理办法", number: "合成令第1号", issuer: "合成机关", authority: "合成机关", type: null, link: `${base}/doc/1` },
    chars: 17,
    files: 0,
  });
  assert.equal((await stored()).policyProfile, undefined, "a dry run writes no settings");

  assert.equal((await applyPolicySettings([e], { ids: [e.id] })).results[0]!.status, "applied");
  assert.deepEqual(await stored(), e.collect!.config);
  assert.equal((await source(e)).enabled, false, "new settings do not switch a source on");
  assert.equal((await applyPolicySettings([e], { ids: [e.id] })).results[0]!.status, "unchanged");
  assert.equal((await enablePolicySources([e], { ids: [e.id] })).results[0]!.status, "enabled");

  // A person's settings stay unless the operator says otherwise.
  await sql`UPDATE sources.source_config_activations SET actor='owner@example' WHERE source_id=${id(e)}`;
  const kept = await applyPolicySettings([before], { ids: [before.id] });
  assert.match(kept.results[0]!.reason!, /owner@example/);
  assert.deepEqual(await stored(), e.collect!.config);
  assert.equal((await applyPolicySettings([before], { ids: [before.id], overManual: true })).results[0]!.status, "applied");
  assert.equal((await source(e)).enabled, true, "nor do they switch one off");

  // So does a source a person has switched off.
  const { updated_at } = await source(e);
  await updateSource(id(e), { patch: { enabled: false }, version: updated_at.toISOString(), reason: "人工停用" }, "owner@example");
  const off = await enablePolicySources([before], { ids: [before.id] });
  assert.match(off.results[0]!.reason!, /owner@example .*停用/);
  assert.equal((await source(e)).enabled, false);
  assert.equal((await enablePolicySources([before], { ids: [before.id], overManual: true })).results[0]!.status, "enabled");

  // One that was switched off by command, in its turn, comes back by command.
  assert.equal((await disablePolicySources([before], { ids: [before.id], dryRun: true })).results[0]!.status, "would_disable");
  assert.equal((await source(e)).enabled, true);
  assert.equal((await disablePolicySources([before], { ids: [before.id] })).results[0]!.status, "disabled");
  assert.equal((await source(e)).enabled, false);
  assert.equal((await disablePolicySources([before], { ids: [before.id] })).results[0]!.status, "unchanged");
  assert.equal((await enablePolicySources([before], { ids: [before.id] })).results[0]!.status, "enabled");
});

test("apply says when the stored documents that are no longer listed lose their date", async () => {
  const before = entry(20),
    dated = { ...before, collect: { ...before.collect!, config: { ...before.collect!.config, publishedAtSelector: "li" } } };
  await seedPolicySources([before]);
  assert.match(String((await applyPolicySettings([dated], { ids: [dated.id], dryRun: true })).results[0]!.dates), /日期待核实/);
  const renamed = { ...before, collect: { ...before.collect!, config: { ...before.collect!.config, maxItems: 5 } } };
  assert.equal((await applyPolicySettings([renamed], { ids: [renamed.id], dryRun: true })).results[0]!.dates, undefined);
});

test("each command takes only the options that mean something to it", () => {
  assert.deepEqual(parsePolicySourceArgs(["apply", "--ids", "CN-002,CN-004", "--over-manual", "--dry-run"]), {
    command: "apply",
    options: { ids: ["CN-002", "CN-004"], overManual: true, dryRun: true },
  });
  assert.throws(() => parsePolicySourceArgs(["disable", "--ids", "CN-002", "--over-manual"]), /未知参数/);
  assert.throws(() => parsePolicySourceArgs(["list", "--ids", "CN-002"]), /不接受/);
  assert.throws(() => parsePolicySourceArgs(["delete"]), /用法/);
});

// Last: the outage it plays rests the host for every test after it.
test("long transport delays stay deferred without an enable or a second preview sender", async () => {
  const e = entry(16, { entry: `${base}/slow`, collect: { kind: "web_list", config: { url: `${base}/slow`, itemSelector: "li", linkSelector: "a[href]" } } });
  await seedPolicySources([e]);
  const before = requests,
    started = Date.now();
  const result = await enablePolicySources([e], { ids: [e.id] });
  assert.equal(result.ok, false);
  assert.equal(result.results[0]?.status, "deferred");
  assert.equal((await source(e)).enabled, false);
  assert.equal(requests - before, 1, "inline execution does not enqueue a competing sender or retry a 60-second outage");
  assert.ok(Date.now() - started < 10_000);
  const [preview] = await sql`SELECT status FROM sources.source_previews WHERE source_id=${id(e)} ORDER BY id DESC LIMIT 1`;
  assert.equal(preview?.status, "failed", "a deferred sample is never recorded as a successful enable proof");
});
