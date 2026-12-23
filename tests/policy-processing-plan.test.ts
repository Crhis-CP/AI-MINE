import assert from "node:assert/strict";
import test from "node:test";
import * as cheerio from "cheerio";
import { buildPolicyFulltextPlan, POLICY_PLAN_LIMITS } from "../modules/policy/backend/domain/processing-plan.ts";
import type { PolicyExtraction } from "../modules/policy/backend/core/extraction-parse.ts";
import { tableHtml } from "../modules/policy/backend/pipeline/reading/layout.ts";

const context = { sourceId: "policy-fixture", expressionId: "expression-fixture", language: "es", identityHash: "1".repeat(64), recipeVersion: "test-1" };
const extraction = (texts: string[]): PolicyExtraction => ({
  revisionId: "revision-1",
  state: "extracted",
  gaps: [],
  resources: [
    {
      url: "https://official.example/law",
      sha256: "2".repeat(64),
      state: "extracted",
      gaps: [],
      nodes: texts.map((text, ordinal) => ({ text, ordinal, id: `node-${ordinal}`, selector: `article > p:nth-child(${ordinal + 1})` })),
    },
  ],
});

test("whole original including its tail and attachment is planned exactly once within byte and part limits", () => {
  const original = extraction(Array.from({ length: 25 }, (_, i) => `第${i + 1}条：` + "保留完整内容。".repeat(5)));
  original.resources.push({ ...extraction(["最后附件：仅在书面同意后适用。"]).resources[0]!, url: "https://official.example/annex", sha256: "3".repeat(64) });
  const plan = buildPolicyFulltextPlan(original, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.deepEqual(
    plan.requests.flatMap((request) => request.partIds),
    plan.parts.map((part) => part.partId),
  );
  assert.equal(plan.parts.map((part) => part.source).join(""), original.resources.flatMap((resource) => resource.nodes.map((node) => node.text)).join(""));
  for (const request of plan.requests) {
    assert.ok(request.partIds.length <= POLICY_PLAN_LIMITS.requestParts);
    assert.ok(request.sourceBytes <= POLICY_PLAN_LIMITS.requestBytes);
  }
  assert.equal(plan.semantic_verified, false);
  assert.equal(plan.runtime_authorization, "none");
  assert.equal(buildPolicyFulltextPlan(extraction(Array(13).fill("x")), context).status, "planned");
});

test("a request limit measures UTF8 bytes; an indivisible clause or table is never cut or partially sent", () => {
  const tooLong = buildPolicyFulltextPlan(extraction(["前言", "字".repeat(667), "后果及例外"]), context);
  assert.equal(tooLong.status, "blocked_capacity");
  assert.deepEqual(tooLong.requests, []);
  const table = extraction(["金额 10.5 USD"]);
  table.resources[0]!.nodes[0]!.html = "<table><tr><th>金额</th><td>10.5 USD</td></tr></table>";
  const plan = buildPolicyFulltextPlan(table, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.equal(plan.parts[0]!.source, table.resources[0]!.nodes[0]!.html);
  assert.equal(plan.parts[0]!.format, "html");
});

test("identical text under one body selector remains two independently covered original nodes", () => {
  const input = extraction(["不得违反本条规定。", "不得违反本条规定。"]);
  for (const node of input.resources[0]!.nodes) node.selector = "#body";
  const plan = buildPolicyFulltextPlan(input, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.equal(plan.parts.length, 2);
  assert.notEqual(plan.parts[0]!.partId, plan.parts[1]!.partId);
  assert.equal(plan.requests.flatMap((request) => request.partIds).length, 2);
});

test("long tables preserve all rows, merged cells, headers, units and decisive footnotes across requests", () => {
  const rows = Array.from(
    { length: 8 },
    (_, i) =>
      `<tr data-row="${i}">${i === 0 ? '<td rowspan="2">适用区域</td>' : i === 1 ? "" : "<td>其他区域</td>"}<td>${i}: ${"完整条文 ".repeat(50)}</td></tr>`,
  ).join("");
  const html = `<table><caption>金额：USD</caption><thead><tr><th>地区</th><th>义务</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="2">例外：经书面批准后不适用。</td></tr></tfoot></table>`;
  const input = extraction(["前言", "表格", "文末"]);
  input.resources[0]!.nodes[1]!.html = html;
  const plan = buildPolicyFulltextPlan(input, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  const fragments = plan.parts.filter((part) => part.nodeId === "node-1");
  assert.ok(fragments.length > 1);
  const covered: number[] = [];
  for (const part of fragments) {
    assert.ok(part.byteLength <= POLICY_PLAN_LIMITS.requestBytes);
    assert.match(part.source, /<caption>金额：USD<\/caption>/);
    assert.match(part.source, /<thead><tr><th>地区<\/th><th>义务<\/th><\/tr><\/thead>/);
    assert.match(part.source, /<tfoot><tr><td colspan="2">例外：经书面批准后不适用。/);
    const indexes = [...part.source.matchAll(/<tr data-row="(\d+)"/g)].map((match) => Number(match[1]));
    if (indexes.includes(0)) {
      assert.ok(indexes.includes(1));
      assert.match(part.source, /rowspan="2"/);
    }
    covered.push(...indexes);
  }
  assert.deepEqual(covered, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(plan.parts.at(-1)?.source, "文末");
  input.resources[0]!.nodes[1]!.html = html.replace('rowspan="2"', 'rowspan="0"');
  const blocked = buildPolicyFulltextPlan(input, context);
  assert.equal(blocked.status, "blocked_capacity");
  assert.deepEqual(blocked.requests, []);
});

test("the rows of a long table stay apart in every part it is cut into", () => {
  const rows = Array.from({ length: 80 }, (_, i) => [{ text: `${i + 1}. Concesión de ejemplo` }, { text: `$ 1.${500 + i}` }]);
  const input = extraction(["tabla"]);
  input.resources[0]!.nodes[0]!.html = tableHtml(rows);
  const plan = buildPolicyFulltextPlan(input, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.ok(plan.parts.length > 1);
  // "$ 1.500" and the "2." of the next row would read as one amount.
  assert.deepEqual(
    plan.parts.flatMap((part) => cheerio.load(part.source, null, false).root().text().split("\n")),
    rows.map((row) => row.map((cell) => cell.text).join("\t")),
  );
});

test("unclosed extraction, missing evidence, duplicate and unordered nodes yield no executable request", () => {
  const variants = [extraction(["正文"]), extraction(["正文"]), extraction(["正文", "末尾"]), extraction(["正文", "末尾"])];
  variants[0]!.resources[0]!.gaps.push("PDF 版面尚未核验");
  variants[1]!.resources[0]!.sha256 = null;
  variants[2]!.resources[0]!.nodes[1]!.id = "node-0";
  variants[3]!.resources[0]!.nodes.reverse();
  for (const input of variants) {
    const plan = buildPolicyFulltextPlan(input, context);
    assert.equal(plan.status, "incomplete");
    assert.deepEqual(plan.requests, []);
  }
});

test("new acquisition binds a new manifest while unchanged parts remain identifiable; identity and recipe alter requests", () => {
  const first = extraction(["第一条", "不得忽略的文末例外"]);
  const second = structuredClone(first);
  second.revisionId = "revision-2";
  second.resources[0]!.sha256 = "4".repeat(64);
  second.resources[0]!.nodes.forEach((node) => {
    node.id += "-reacquired";
  });
  second.resources[0]!.nodes[1]!.text += "补充";
  const a = buildPolicyFulltextPlan(first, context),
    b = buildPolicyFulltextPlan(second, context),
    c = buildPolicyFulltextPlan(first, { ...context, recipeVersion: "test-2" });
  assert.equal(a.status, "planned");
  assert.equal(b.status, "planned");
  assert.equal(c.status, "planned");
  if (a.status !== "planned" || b.status !== "planned" || c.status !== "planned") return;
  assert.equal(a.parts[0]!.partId, b.parts[0]!.partId);
  assert.notEqual(a.parts[1]!.partId, b.parts[1]!.partId);
  assert.notEqual(a.manifestHash, b.manifestHash);
  assert.notEqual(a.requests[0]!.id, c.requests[0]!.id);
  assert.deepEqual(
    a.parts.map((part) => part.partId),
    c.parts.map((part) => part.partId),
  );
});

test("long ordinary paragraphs split at boundaries with exact text offsets and preserved semantic tags", () => {
  const text = "适用全部采矿义务，但以下例外除外。".repeat(100);
  const input = extraction([text]);
  input.resources[0]!.nodes[0]!.html = `<p><del>旧义务。</del><strong>${text}</strong>最终单位 m<sup>2</sup>。</p>`;
  const plan = buildPolicyFulltextPlan(input, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.ok(plan.parts.length > 1);
  assert.equal(plan.parts.map((part) => part.source.replace(/<[^>]*>/g, "")).join(""), `旧义务。${text}最终单位 m2。`);
  assert.equal(plan.parts[0]!.sourceStart, 0);
  for (let i = 1; i < plan.parts.length; i++) assert.equal(plan.parts[i]!.sourceStart, plan.parts[i - 1]!.sourceEnd);
  assert.match(plan.parts[0]!.source, /<del>旧义务。<\/del>/);
  assert.match(plan.parts.at(-1)!.source, /<sup>2<\/sup>/);
  assert.ok(plan.requests.every((r) => r.sourceBytes <= POLICY_PLAN_LIMITS.requestBytes));
});

test("a cut never runs through a number or parts it from its word, and what the readings disagree on stays marked in the part that has it", () => {
  const sentence =
    "El titular pagará $ 1.500.000 dentro de treinta y un (31) días hábiles o 2 (dos) años desde el 1° de enero de 2027 conforme al Anexo II, art. 5, inciso b).";
  const together = ["$ 1.500.000", "treinta y un (31) días hábiles", "2 (dos) años", "1° de enero de 2027", "Anexo II", "art. 5"];
  const unsure = ["1.500.000", "treintayun", "31", "2", "dos", "1", "enero", "2027", "ii", "5"];
  const words = (length: number) => "obra ".repeat(Math.ceil(length / 5)).slice(0, length - 1);
  // The limit of a part falls on every place of the sentence in turn.
  for (let room = 0; room <= sentence.length + 4; room++) {
    const text = `${words(POLICY_PLAN_LIMITS.requestBytes - room)} ${sentence} ${words(300)}.`;
    const input = extraction([text]);
    Object.assign(input.resources[0]!.nodes[0]!, { recognised: true, unsure });
    const plan = buildPolicyFulltextPlan(input, context);
    assert.equal(plan.status, "planned");
    if (plan.status !== "planned") return;
    assert.equal(plan.parts.map((part) => part.source).join(""), text);
    for (const piece of together)
      assert.ok(
        plan.parts.some((part) => part.source.includes(piece)),
        `${piece} with room for ${room}`,
      );
    assert.deepEqual(plan.parts.flatMap((part) => part.unsure ?? []).sort(), [...unsure].sort(), `numbers with room for ${room}`);
    // The other reading has the sentence in other words: whichever part it stands in says so, and no other does.
    Object.assign(input.resources[0]!.nodes[0]!, { unsure: undefined, disputed: [sentence] });
    const other = buildPolicyFulltextPlan(input, context);
    assert.equal(other.status, "planned");
    if (other.status !== "planned") return;
    assert.deepEqual(
      other.parts.map((part) => [part.source.includes(sentence), part.disputed ?? []]),
      other.parts.map((part) => (part.source.includes(sentence) ? [true, [sentence]] : [false, []])),
      `sentence with room for ${room}`,
    );
    assert.ok(other.parts.some((part) => part.disputed));
  }
  // Longer than a request it has to be cut, and each part names its piece.
  const long = `${words(2400)}, sin perjuicio de lo anterior.`,
    input = extraction([`Primera oración. ${long} Última oración.`]);
  input.resources[0]!.nodes[0]!.disputed = [long];
  const plan = buildPolicyFulltextPlan(input, context);
  assert.equal(plan.status, "planned");
  if (plan.status !== "planned") return;
  assert.equal(plan.parts.flatMap((part) => part.disputed ?? []).join(" "), long);
  assert.ok(plan.parts.every((part) => part.disputed?.length !== 0));
});
