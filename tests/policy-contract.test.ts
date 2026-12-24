import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { apiFetch } from "../apps/web/app/lib/http.ts";
import { Policy, PolicyCard, PolicyListQuery, PolicyDetailQuery, PolicyReadingQuery } from "@amp/contracts/http/public";
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));

test("policy contracts preserve unknown and date-only facts, complete reading metadata and document-based scope", () => {
  const basic = Policy.parse(fixture("basic-facts")),
    full = Policy.parse(fixture("complete"));
  assert.equal(basic.published_time.precision, "unknown");
  assert.equal(basic.published_time.utc, null);
  assert.equal(full.published_time.precision, "date");
  assert.equal(full.published_time.utc, null);
  assert.equal(full.legal_brief.in_force, "no");
  assert.equal(full.legal_state.enforcement.arrangements[0].occurrence, "conditional");
  assert.deepEqual(full.reading?.blocks, []);
  assert.equal(publicSchemas.PolicyListResponse.parse(fixture("list")).total, 2);
  const scope = publicSchemas.PolicyScopeList.parse(fixture("scope"));
  assert.equal(scope.items.filter((x) => x.jurisdiction.kind === "country").length, 33);
  assert.equal(scope.items.filter((x) => x.jurisdiction.kind === "organization").length, 3);
  assert.equal(publicSchemas.PolicyReadingPage.parse(fixture("reading")).blocks.length, 2);
  assert.equal(publicSchemas.PolicyHistoryPage.parse(fixture("history")).items[0].document_revision_id, "revision-zh");
});
test("unqualified interpretations, missing decisive attachments, invented time precision and private data are rejected", () => {
  const bad = (edit: (copy: ReturnType<typeof fixture>) => void, name = "complete") => {
    const copy = fixture(name);
    edit(copy);
    assert.equal(Policy.safeParse(copy).success, false);
  };
  bad((x) => {
    x.interpretation_state = "basic_facts";
  });
  bad((x) => {
    x.attachment_inventory[0].status = "missing";
  });
  bad((x) => {
    x.attachment_inventory[0].status = "blocked_capacity";
  });
  bad((x) => {
    x.published_time.utc = "2026-10-08T00:00:00Z";
  });
  bad((x) => {
    x.legal_brief.in_force = "yes";
  });
  bad((x) => {
    x.legal_state.publication.value = "unknown";
  });
  bad((x) => {
    x.impacts[0].evidence_ids = ["missing-evidence"];
  });
  bad((x) => {
    x.impacts[0].horizon = "potential";
  });
  bad((x) => {
    x.impacts[0].score = 99;
  });
  bad((x) => {
    x.reading.state = "in_progress";
  });
  bad((x) => {
    x.reading.completed_blocks = x.reading.total_blocks = 0;
  });
  bad((x) => {
    x.reading.completed_blocks = 1;
  });
  bad((x) => {
    x.reading.blocks = fixture("reading").blocks;
  });
  bad((x) => {
    x.selected_expression_id = "unavailable-language";
  });
  bad((x) => {
    x.expressions[0].kind = "official_translation";
  });
  for (const key of ["relevance", "qualityRelease", "modelExecutionIdentity", "sourceContract", "fetchReceipt", "catalogueScan", "coverageCell"])
    bad((x) => {
      x[key] = { internal: "must not escape" };
    }, "basic-facts");
});
test("what the redesigned pages read is optional, and only a complete interpretation carries what a model wrote", () => {
  const rule = {
    item: "申请截止",
    change: "changed",
    now: "2027 年 7 月 8 日",
    before: "2026 年 7 月 8 日",
    before_basis: "this_document",
    applies_to: "申请加入制度的单一项目公司",
    clause_ref: "第1条",
    target: { citation: "Decreto 749/2024", clause: "第3条" },
    evidence_ids: ["e1"],
    before_evidence_ids: ["e1"],
  };
  const project = { name: "合成铜矿", company: "合成矿业公司", minerals: ["cu", "au"], investment: "6.2 亿美元", invest_by: null, evidence_ids: ["e1"] };
  const full = () => {
    const value = fixture("complete");
    value.headline_zh = "申请期限延长一年，到 2027 年 7 月 8 日";
    value.instrument_label = "总统令";
    value.rules = [structuredClone(rule)];
    value.scope = { kind: "project", project: structuredClone(project) };
    value.applies = { minerals: ["cu"], stages: "all", evidence_ids: ["e1"] };
    value.open_points = [{ kind: "not_stated", text: "原文没写哪一天生效" }];
    value.evidence[0].place_zh = "正文第 1 条";
    Object.assign(value.impacts[0], { modality: "must", deadline_text: "登载后 15 个工作日内", consequence: null, clause_ref: "第1条" });
    Object.assign(value.legal_state.enforcement.arrangements[0], { kind: "effective", who: "参与指定融资活动的矿企" });
    value.relationships = [
      {
        relation: "updates",
        target_policy_id: null,
        target_citation: "Decreto 749/2024",
        target_title_zh: "大型投资激励制度实施细则",
        target_clause: null,
        evidence_ids: ["e1"],
      },
    ];
    return value;
  };
  const parsed = Policy.parse(full());
  assert.equal(parsed.rules?.[0]?.before_basis, "this_document");
  assert.equal(Policy.parse({ ...full(), reading: null }).interpretation_state, "complete", "a source may permit quotes and no full text");
  assert.equal(
    PolicyCard.parse(Object.fromEntries(Object.keys(PolicyCard.shape).map((key) => [key, parsed[key as keyof typeof parsed]]))).headline_zh,
    parsed.headline_zh,
  );

  const refused = (why: string, edit: (value: ReturnType<typeof full>) => void) => {
    const value = full();
    edit(value);
    assert.equal(Policy.safeParse(value).success, false, why);
  };
  refused("an earlier rule without its evidence", (x) => {
    x.rules[0].before_evidence_ids = [];
  });
  refused("an earlier rule nobody read", (x) => {
    x.rules[0].before_basis = "not_stated";
  });
  refused("a basis without the earlier rule", (x) => {
    Object.assign(x.rules[0], { before: null, before_evidence_ids: [] });
  });
  refused("something before a new rule", (x) => {
    x.rules[0].change = "new";
  });
  refused("a removed rule that still holds", (x) => {
    x.rules[0].change = "removed";
  });
  refused("evidence the record does not hold", (x) => {
    x.rules[0].before_evidence_ids = ["elsewhere"];
  });
  refused("a project's evidence the record does not hold", (x) => {
    x.scope.project.evidence_ids = ["elsewhere"];
  });
  refused("a project decision without its project", (x) => {
    x.scope.project = null;
  });
  refused("a mineral outside the list", (x) => {
    x.applies.minerals = ["铜"];
  });

  const basic = (edit: (value: ReturnType<typeof fixture>) => void) => {
    const value = fixture("basic-facts");
    edit(value);
    return Policy.safeParse(value).success;
  };
  // Read by the program, not written by a model.
  assert.ok(
    basic((x) => {
      x.instrument_label = "总统令";
      x.open_points = [{ kind: "not_obtained", text: "附件二没有取到" }];
    }),
  );
  for (const edit of [
    (x: ReturnType<typeof fixture>) => {
      x.headline_zh = "申请期限延长一年";
    },
    (x: ReturnType<typeof fixture>) => {
      x.scope = { kind: "general", project: null };
    },
    (x: ReturnType<typeof fixture>) => {
      x.applies = { minerals: "all", stages: "all", evidence_ids: [] };
    },
    (x: ReturnType<typeof fixture>) => {
      x.open_points = [{ kind: "not_stated", text: "原文没写哪一天生效" }];
    },
  ])
    assert.equal(basic(edit), false);
});
test("policy queries keep only frozen filters and bind history and reading to immutable identities", () => {
  assert.deepEqual(PolicyListQuery.parse({}), { page: 1, page_size: 20 });
  assert.equal(PolicyListQuery.parse({ page: "3", theme: "mineral_rights" }).page, 3);
  for (const input of [
    { q: "x".repeat(121) },
    { in_force: "yes" },
    { legal_status: "effective" },
    { theme: "mining_rights" },
    { page_size: 51 },
    { from: "2026-02-30" },
    { from: "2026-10-10", to: "2026-10-01" },
  ])
    assert.equal(PolicyListQuery.safeParse(input).success, false);
  assert.equal(PolicyDetailQuery.safeParse({ document_revision_id: "revision-zh" }).success, false);
  assert.ok(PolicyDetailQuery.parse({ policy_version_id: "version-fixture", expression_id: "expression-zh", document_revision_id: "revision-zh" }));
  assert.equal(PolicyReadingQuery.safeParse({ expression_id: "expression-zh" }).success, false);
  assert.equal(PolicyReadingQuery.parse({ expression_id: "expression-zh", document_revision_id: "revision-zh" }).limit, 20);
});
test("native HTTP preserves policy parameters, failure responses and cancellation without a live policy handler", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    request.signal.throwIfAborted();
    assert.equal(new URL(request.url).pathname, "/api/site/policies");
    assert.equal(new URL(request.url).searchParams.get("jurisdiction"), "AR");
    return Response.json(fixture("list"));
  });
  const options = { baseUrl: "https://fixture.invalid", params: { query: { jurisdiction: "AR" } }, signal: controller.signal };
  const response = await apiFetch("/api/site/policies", options);
  assert.equal(publicSchemas.PolicyListResponse.parse(await response.json()).items.length, 2);
  controller.abort();
  await assert.rejects(apiFetch("/api/site/policies", options), { name: "AbortError" });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { type: "about:blank", title: "unavailable", status: 503, detail: "暂时不可用", code: "temporarily_unavailable", requestId: "fixture" },
      { status: 503 },
    ),
  );
  const failure = await apiFetch("/api/site/policies", { baseUrl: "https://fixture.invalid" });
  assert.equal(failure.status, 503);
  assert.equal(publicSchemas.Problem.parse(await failure.json()).code, "temporarily_unavailable");
});
