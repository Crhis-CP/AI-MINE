// The laws' reports: what the service says in set Chinese sentences reads as English on the English interface, a
// sentence every report says is said once, and a report that comes in parts is put together as one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schemas } from "@amp/contracts/http/public";
import { readerCoverageNote } from "../../../modules/policy/backend/reader-copy.ts";
import { joinReport, reportRows, reportView } from "../reader/policy-reports/view.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../tests/fixtures/policy-public/${name}.json`, import.meta.url), "utf8"));
const NOTE = readerCoverageNote(
  "本报告引用当前仍可公开的固定文书版本；未取得完整检查回执不代表没有新法规。另有3个版本缺少首次发现依据，未推测归期。另有2个已登记来源尚未归入既定法域，未猜测归属。",
);

test("an English reader is told of a report's coverage and its period in English", () => {
  const limitation = /limitation: "([^"]+)"/.exec(readFileSync(new URL("../../../modules/policy/backend/reports.ts", import.meta.url), "utf8"))![1]!;
  const report = schemas.PolicyReport.parse({ ...fixture("report"), title: "法规政策周报 · 2026-W41", coverage_note: NOTE, limitation });
  const english = reportView(report, "en");
  assert.equal(english.about.length, 4);
  for (const said of [...english.about, english.title, english.period, english.issued]) assert.doesNotMatch(said, /\p{Script=Han}/u);
  assert.match(english.about[1]!, /^3 more documents/);
  assert.equal(english.period, "Oct 5 – Oct 11, 2026");
  const chinese = reportView(report, "zh");
  assert.equal(chinese.about.slice(0, 3).join(""), NOTE);
  assert.equal(chinese.period, "2026年10月5日至10月11日");
});

test("what every report says of its coverage stands under the list, and only the rest in its row", () => {
  const list = schemas.PolicyReportList.parse(fixture("report-list"));
  const [first] = list.items;
  const items = [
    { ...first!, coverage_note: "资料覆盖可能不完整。另有1份文书暂无法确定所属刊期。" },
    { ...first!, id: "other", coverage_note: "资料覆盖可能不完整。" },
  ];
  const { note, rows } = reportRows({ ...list, items }, "zh");
  assert.equal(note, "资料覆盖可能不完整。");
  assert.deepEqual(
    rows.map((row) => row.note),
    ["另有1份文书暂无法确定所属刊期。", ""],
  );
});

test("the parts of a report make one: a document that goes on gets its further versions, and nothing stands twice", () => {
  const raw = fixture("report");
  const document = raw.groups[0].documents[0];
  const part = (documents: unknown[], next_cursor: string | null) =>
    reportView(schemas.PolicyReport.parse({ ...raw, next_cursor, groups: [{ ...raw.groups[0], documents }] }), "zh");
  const second = { ...document, versions: [document.versions[0], { ...document.versions[0], document_revision_id: "another" }] };
  const added = { ...document, policy: { ...document.policy, id: "added" } };
  const whole = joinReport(part([document], "1"), part([second, added], null));
  assert.equal(whole.next, null);
  const documents = whole.groups.flatMap((group) => group.documents);
  assert.deepEqual(
    documents.map(({ id, versions }) => [id, versions.length]),
    [
      [document.policy.id, 2],
      ["added", 1],
    ],
  );
  assert.equal(whole.pending.length, raw.pending_interpretations.length);
});
