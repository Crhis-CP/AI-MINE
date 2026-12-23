// The exam (TASK-1040; packages/backend/src/pipeline/accuracy/exam.ts and scripts/exam.ts): who settles a case, the
// provisional reading that never carries a verdict, splits and wrong merges of a grouping held against one or two
// judges' event labels, answers held against the one standard answer (TASK-1060), and the files of an evaluation
// repository read into one report.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { latestAnswers, readFacts, readPartition, readYesNo, settle, settleFact } from "../packages/backend/src/pipeline/accuracy/exam.ts";
import { parseCandidate, readSets, readWeekly, renderReport } from "../scripts/exam.ts";

const answers = (rows: Record<string, Record<string, boolean>>) =>
  Object.entries(rows).flatMap(([id, byJudge]) => Object.entries(byJudge).map(([judge, answer]) => ({ case: id, judge, answer })));

test("the Owner settles a case alone, two judges settle it together, one judge leaves it single", () => {
  assert.deepEqual(settle(undefined), { kind: "open" });
  assert.deepEqual(settle(new Map([["claude", false]])), { kind: "single", judge: "claude", answer: false });
  assert.deepEqual(settle(new Map(Object.entries({ claude: true, codex: true }))), { kind: "decided", judges: [true, true] });
  // Two judges who disagree decide it too: the case is "either", which is never an error.
  assert.deepEqual(settle(new Map(Object.entries({ claude: true, codex: false }))), { kind: "decided", judges: [true, false] });
  assert.deepEqual(settle(new Map(Object.entries({ claude: false, codex: false, owner: true }))), { kind: "decided", judges: [true, true] });
  assert.deepEqual(settle(new Map([["owner", false]])), { kind: "decided", judges: [false, false] });
});

test("a judge's later row replaces the earlier one", () => {
  const rows = [
    { case: "a", judge: "claude", answer: true },
    { case: "a", judge: "codex", answer: true },
    { case: "a", judge: "claude", answer: false },
  ];
  const latest = latestAnswers(rows, (row) => row.case).get("a")!;
  assert.equal(latest.get("claude")!.answer, false);
  assert.equal(latest.get("codex")!.answer, true);
});

test("decided cases back the verdict; single-judge cases only the provisional reading, which has none", () => {
  const cases = ["c1", "c2", "c3", "c4", "c5"].map((id) => ({ case: id, stratum: "featured", population: 40, system: true }));
  const reading = readYesNo(
    cases,
    answers({ c1: { claude: true, codex: true }, c2: { claude: false, codex: false }, c3: { claude: true, codex: false }, c4: { claude: false } }),
    0.02,
  );
  assert.deepEqual([reading.cases, reading.open, reading.single, reading.judges], [5, 1, 1, ["claude", "codex"]]);
  // c1 is right, c2 is an error, c3 is "either"; c4 and c5 are not decided.
  assert.deepEqual([reading.decided!.clear, reading.decided!.either, reading.decided!.strata[0]!.errors], [2, 1, 1]);
  assert.equal(reading.decided!.verdict, "not_met");
  // Read as if the single judge were right, c4 is one more error.
  assert.deepEqual([reading.provisional!.clear, reading.provisional!.either, reading.provisional!.strata[0]!.errors], [3, 1, 2]);
  assert.equal("verdict" in reading.provisional!, false);

  const settled = readYesNo(cases.slice(0, 2), answers({ c1: { owner: true }, c2: { claude: true, codex: true } }), 0.02);
  assert.equal(settled.provisional, null);
  assert.equal(settled.decided!.clear, 2);
  const untouched = readYesNo(cases, [], 0.02);
  assert.deepEqual([untouched.decided, untouched.provisional, untouched.open], [null, null, 5]);
});

test("an answer to a case the sample does not hold is refused, and so is a stratum with two sizes", () => {
  const cases = [{ case: "c1", stratum: "s", population: 10, system: true }];
  assert.throws(() => readYesNo(cases, answers({ c9: { claude: true } }), 0.02), /c9/);
  assert.throws(() => readYesNo([...cases, { case: "c2", stratum: "s", population: 11, system: true }], [], 0.02), /two sizes/);
  assert.throws(() => readYesNo([...cases, ...cases], [], 0.02), /twice/);
});

const labelled = (byJudge: Record<string, Record<string, string>>) =>
  new Map(Object.entries(byJudge).map(([judge, labels]) => [judge, new Map(Object.entries(labels))]));

test("a split is charged where every judge says one event, a wrong merge where no judge ties the cards together", () => {
  const items = ["a", "b", "c", "d", "e"];
  // One judge puts c with a and b, the other with d: {a, b} is one event for both, and only e is apart for both.
  const labels = labelled({ claude: { a: "X", b: "X", c: "X", d: "Y", e: "Z" }, codex: { a: "P", b: "P", c: "Q", d: "Q", e: "R" } });
  const alone = readPartition(items, labels, new Map());
  assert.deepEqual([alone.events, alone.eventsAtLeast, alone.rows, alone.provisional], [4, 2, 5, false]);
  assert.deepEqual([alone.split.missed, alone.split.chances, alone.split.events, alone.split.multi], [1, 1, 1, 1]);
  assert.deepEqual([alone.merged.wrong, alone.merged.chances, alone.merged.multi], [0, 0, 0]);
  assert.deepEqual(alone.split.worst, [{ items: ["a", "b"], rows: 2 }]);

  const mixed = readPartition(items, labels, new Map(Object.entries({ a: "g1", b: "g1", e: "g1", c: "g2", d: "g3" })));
  assert.deepEqual([mixed.rows, mixed.split.missed, mixed.merged.wrong, mixed.merged.chances, mixed.merged.groups, mixed.merged.multi], [3, 0, 1, 2, 1, 1]);
  assert.deepEqual(mixed.merged.worst, [{ items: ["a", "b", "e"], events: 2 }]);

  // What the judges disagree on is charged to nobody: c with a, or d with b, is a merge one judge makes too.
  const between = readPartition(items, labels, new Map(Object.entries({ a: "g1", c: "g1", b: "g2", d: "g2" })));
  assert.deepEqual([between.rows, between.split.missed, between.merged.wrong], [3, 1, 0]);
});

test("one judge gives a provisional reading; an item without a group stands alone; an unlabelled item is refused", () => {
  const labels = labelled({ claude: { a: "X", b: "X", c: "Y" } });
  const reading = readPartition(
    ["a", "b", "c"],
    labels,
    new Map<string, string | null>([
      ["a", "g"],
      ["b", null],
    ]),
  );
  assert.deepEqual([reading.provisional, reading.judges, reading.events, reading.eventsAtLeast, reading.rows], [true, ["claude"], 2, 2, 3]);
  assert.deepEqual([reading.split.missed, reading.split.chances], [1, 1]);
  assert.throws(() => readPartition(["a", "b", "c", "d"], labels, new Map()), /unlabelled: d/);
  assert.throws(() => readPartition(["a", "b"], labels, new Map()), /does not hold/);
  assert.throws(() => readPartition(["a"], new Map(), new Map()), /nobody/);
});

test("a question has a standard answer once two judges give the same one, or the Owner gives his", () => {
  assert.deepEqual(settleFact(undefined), { kind: "open" });
  assert.deepEqual(settleFact(new Map([["claude", "B"]])), { kind: "single", judge: "claude", answer: "B" });
  assert.deepEqual(settleFact(new Map(Object.entries({ claude: "B", codex: "B" }))), { kind: "decided", answer: "B" });
  assert.deepEqual(settleFact(new Map(Object.entries({ claude: "B", codex: "C" }))), { kind: "either" });
  assert.deepEqual(settleFact(new Map(Object.entries({ claude: "B", codex: "C", owner: "A" }))), { kind: "decided", answer: "A" });
});

test("right, wrong and untold are counted apart, critical questions on their own, and one judge alone settles nothing", () => {
  const items = ["date", "amount", "duty", "scope", "disputed", "unanswered"].map((item) => ({ item, critical: item === "date" || item === "amount" }));
  const label = (item: string, judge: string, answer: string) => ({ item, judge, answer });
  const reading = readFacts(
    items,
    [
      label("date", "claude", "A"),
      label("date", "codex", "A"),
      label("amount", "claude", "B"),
      label("amount", "codex", "B"),
      label("duty", "claude", "C"),
      label("scope", "claude", "D"),
      label("disputed", "claude", "A"),
      label("disputed", "codex", "B"),
    ],
    new Map([
      ["date", "A"],
      ["amount", "C"],
      ["duty", null],
      ["disputed", "C"],
    ]),
  );
  assert.deepEqual([reading.items, reading.judges, reading.open, reading.single, reading.either], [6, ["claude", "codex"], 1, 2, 1]);
  assert.deepEqual(reading.decided, { critical: { right: 1, wrong: ["amount"], untold: [] }, other: { right: 0, wrong: [], untold: [] } });
  // The question the sitting left out is untold like the one it answered null.
  assert.deepEqual(reading.provisional, { critical: { right: 1, wrong: ["amount"], untold: [] }, other: { right: 0, wrong: [], untold: ["duty", "scope"] } });
  assert.throws(() => readFacts(items, [label("elsewhere", "claude", "A")], new Map()), /does not hold/);
  assert.throws(() => readFacts([...items, items[0]!], [], new Map()), /twice/);
});

const jsonl = (rows: unknown[]) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

function evaluationRepository(): string {
  const root = mkdtempSync(path.join(tmpdir(), "exam-"));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  // The Beijing week ending on Sunday 2026-12-06: its window ends at Monday 00:00 Beijing time.
  const sample = (id: string) => ({ case: id, metric: "E3", stratum: "featured", population: 3, system_answer: true, window_end: "2026-12-06T16:00:00.000Z" });
  write("samples/2026W49/E3.jsonl", jsonl(["E3-1", "E3-2", "E3-3"].map(sample)));
  write("judgements/2026W49/E3.claude.jsonl", jsonl(answers({ "E3-1": { claude: true }, "E3-2": { claude: false }, "E3-3": { claude: false } })));
  write("judgements/2026W49/E3.codex.jsonl", jsonl(answers({ "E3-1": { codex: true } })));
  // The Owner's monthly batch names a case of this sample and one of another: only the first counts here.
  write("gold/2026-12/batch1.owner.jsonl", jsonl(answers({ "E3-2": { owner: true }, "R-9": { owner: false } })));
  write("exams/grouping/b1/set.json", JSON.stringify({ set: "grouping", batch: "b1", kind: "partition", title: "三张卡" }));
  write("exams/grouping/b1/items.jsonl", jsonl([{ item: "a", title: "未发布稿件的标题" }, { item: "b" }, { item: "c" }]));
  write(
    "exams/grouping/b1/labels.claude.jsonl",
    jsonl(["a", "b"].map((item) => ({ item, judge: "claude", event: "spill" })).concat({ item: "c", judge: "claude", event: "deal" })),
  );
  write(
    "exams/grouping/b1/recorded.story.jsonl",
    jsonl([
      { item: "a", group: "s1" },
      { item: "b", group: null },
      { item: "c", group: "s2" },
    ]),
  );
  write(
    "candidate.jsonl",
    jsonl([
      { item: "a", group: "k" },
      { item: "b", group: "k" },
    ]),
  );
  return root;
}

test("the command reads the weekly samples and the partition sets of an evaluation repository into one report", () => {
  const root = evaluationRepository();
  const weekly = readWeekly(root);
  assert.deepEqual([weekly.length, weekly[0]!.month, weekly[0]!.weeks], [1, "2026-12", ["2026W49"]]);
  const e3 = weekly[0]!.measures[0]!;
  assert.equal(e3.measure, "E3");
  // E3-1: two judges agree; E3-2: the Owner says yes whatever Claude said; E3-3: Claude alone.
  assert.deepEqual(
    [e3.reading.judges, e3.reading.single, e3.reading.decided!.clear, e3.reading.decided!.strata[0]!.errors],
    [["claude", "codex", "owner"], 1, 2, 0],
  );
  assert.equal(e3.reading.provisional!.strata[0]!.errors, 1);

  const sets = readSets(root, [parseCandidate(`grouping/b1:key@1=${path.join(root, "candidate.jsonl")}`)]);
  assert.deepEqual(
    sets.partitions[0]!.groupings.map(({ name, reading }) => [name, reading.rows, reading.split.missed]),
    [
      ["card", 3, 1],
      ["story", 3, 1],
      ["key@1", 2, 0],
    ],
  );
  const report = renderReport(weekly, sets, "2026-12-22T00:00:00.000Z");
  assert.match(report, /\| E3 精选错选 \| 3 \| claude、codex、owner \| 2 \| 0 \| 0 \| .* \| 样本不足 \| 1 \| 3 \| 1 \|/);
  assert.match(report, /3 张卡，实际 2 件事；判定方：claude（只有一方，临时读数）/);
  assert.match(report, /系统的事件编号：“spill”2 张卡排成 2 行/);
  // The report names events by the judges' labels, never by a title.
  assert.doesNotMatch(report, /未发布稿件的标题/);
});

test("a week belongs to the month its window ends in; a file signed by another judge and an unknown candidate are refused", () => {
  const root = evaluationRepository();
  const sample = { case: "E1-1", metric: "E1", stratum: "blocked", population: 9, system_answer: false, window_end: "2026-11-30T16:00:00.000Z" };
  mkdirSync(path.join(root, "samples/2026W48"), { recursive: true });
  writeFileSync(path.join(root, "samples/2026W48/E1.jsonl"), jsonl([sample]));
  assert.deepEqual(
    readWeekly(root).map((month) => [month.month, month.weeks]),
    [
      ["2026-11", ["2026W48"]],
      ["2026-12", ["2026W49"]],
    ],
  );
  assert.throws(() => readSets(root, [parseCandidate("grouping/b2:key@1=x.jsonl")]), /no such labelled set/);
  assert.throws(() => parseCandidate("grouping:key@1"), /expected/);
  writeFileSync(path.join(root, "judgements/2026W49/E3.codex.jsonl"), jsonl(answers({ "E3-1": { claude: true } })));
  assert.throws(() => readWeekly(root), /signed claude, the file is codex's/);
  // The Owner's batch is held to the same rule: a row there signed by someone else is refused, not left out.
  writeFileSync(path.join(root, "judgements/2026W49/E3.codex.jsonl"), jsonl(answers({ "E3-1": { codex: true } })));
  assert.equal(readWeekly(root).length, 2);
  writeFileSync(path.join(root, "gold/2026-12/batch1.owner.jsonl"), jsonl(answers({ "E3-2": { owner: true }, "E3-3": { codex: false } })));
  assert.throws(() => readWeekly(root), /batch1\.owner\.jsonl: a row is signed codex, the file is the owner's/);
});

test("a set of questions with standard answers is read beside the others; a kind without a reading is named, a bad row refused", () => {
  const root = evaluationRepository();
  const dir = path.join(root, "exams/policy/p1");
  mkdirSync(dir, { recursive: true });
  const write = (name: string, text: string) => writeFileSync(path.join(dir, name), text);
  write("set.json", JSON.stringify({ set: "policy", batch: "p1", kind: "facts", title: "两道题" }));
  write(
    "items.jsonl",
    jsonl([
      { item: "d/01", critical: true, options: { A: "6 月 1 日", B: "7 月 1 日" } },
      { item: "d/02", critical: false },
    ]),
  );
  // Nobody has answered it: there is nothing to hold a sitting against.
  assert.deepEqual(readSets(root).facts, []);
  write(
    "labels.claude.jsonl",
    jsonl([
      { item: "d/01", judge: "claude", answer: "A" },
      { item: "d/02", judge: "claude", answer: "5000" },
    ]),
  );
  assert.match(renderReport([], readSets(root), "now"), /policy\/p1[\s\S]*2 道题，其中关键题 1 道。\n\n还没有考过。/);
  write(
    "recorded.first.jsonl",
    jsonl([
      { item: "d/01", answer: "B" },
      { item: "d/02", answer: null },
    ]),
  );
  writeFileSync(path.join(root, "second.jsonl"), jsonl([{ item: "d/01", answer: "A" }]));
  mkdirSync(path.join(root, "exams/numbers/n1"), { recursive: true });
  writeFileSync(path.join(root, "exams/numbers/n1/set.json"), JSON.stringify({ set: "numbers", batch: "n1", kind: "figures", title: "数字" }));
  const sets = readSets(root, [parseCandidate(`policy/p1:second=${path.join(root, "second.jsonl")}`)]);
  assert.deepEqual(
    sets.facts[0]!.sittings.map(({ name, reading }) => [name, reading.decided, reading.provisional!.critical, reading.provisional!.other.untold]),
    [
      ["first", null, { right: 0, wrong: ["d/01"], untold: [] }, ["d/02"]],
      ["second", null, { right: 1, wrong: [], untold: [] }, ["d/02"]],
    ],
  );
  const report = renderReport([], sets, "now");
  assert.match(report, /\| first \| 临时 \| 0 \| 1 \| 0 \| 0 \| 0 \| 1 \| 0 \|/);
  assert.match(report, /first 答错：d\/01/);
  assert.match(report, /numbers\/n1：题型 figures 的读法还没有/);
  assert.throws(() => readSets(root, [parseCandidate("numbers/n1:x=x.jsonl")]), /no such labelled set/);

  write("recorded.first.jsonl", jsonl([{ item: "d/01", answer: "C" }]));
  assert.throws(() => readSets(root), /recorded\.first\.jsonl: d\/01 has no option C/);
  write("recorded.first.jsonl", jsonl([{ item: "d/01", answer: "A" }, { item: "d/02" }]));
  assert.throws(() => readSets(root), /recorded\.first\.jsonl:2: /);
});
